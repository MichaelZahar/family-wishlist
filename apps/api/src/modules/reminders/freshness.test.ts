import type { Event, Reminder, RemindersResponse, Wishlist } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createEvent,
  createFamily,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestEvent,
  type TestFamily,
  type TestUser,
  type TestWishlist,
} from '../../test/factories.js';

// F15 T039, RM-1: напоминание следует за доступом, привязкой и событием. Источник:
// specs/008-event-reminders/tasks.md T039; spec.md US4 (сценарии 1–5), FR-005…FR-007, FR-018,
// SC-003; N-SEC-06; AC-6…AC-8; ✅ Q-77. Изменения — только через роуты продукта: L-4, L-5, L-12,
// L-13, EV-2, EV-4, EV-5, E-3. Исходное состояние создают фабрики.
// Каждый тест читает RM-1 до и после изменения одной сессией и с тем же `today`.
// Реализация уже есть: падение подтверждает временная поломка продукта, T041 (P-8, P-10).

// EV-2 и EV-4 отклоняют прошедшие даты по часам сервера (D-16), поэтому даты — далеко в будущем.
const TODAY = '2099-03-05';
const EVENT_DATE = '2099-03-15'; // через 10 дней

type Setup = {
  family: TestFamily;
  owner: TestUser;
  boris: TestUser;
  vera: TestUser;
  cookies: { owner: string; boris: string; vera: string };
};
type Opened = { event: TestEvent; list: TestWishlist };

describe('F15 T039 RM-1: актуальность напоминания', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function setup(): Promise<Setup> {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const boris = await addMember(ctx, family, { displayName: 'Борис' });
    const vera = await addMember(ctx, family, { displayName: 'Вера' });

    return {
      family,
      owner,
      boris,
      vera,
      cookies: {
        owner: await sessionCookie(ctx, owner),
        boris: await sessionCookie(ctx, boris),
        vera: await sessionCookie(ctx, vera),
      },
    };
  }

  async function eventWithWishlist(
    { family, owner }: Setup,
    recipients: TestUser[],
    opts: { date?: string; yearly?: boolean; title?: string } = {},
  ): Promise<Opened> {
    const event = await createEvent(ctx, {
      family,
      profileId: owner.profileId,
      type: 'custom',
      title: opts.title ?? 'Новоселье',
      date: opts.date ?? EVENT_DATE,
      yearly: opts.yearly ?? false,
    });
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      eventId: event.id,
      title: 'Книги',
    });
    for (const { profileId } of recipients) {
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId });
    }

    return { event, list };
  }

  async function reminders(cookie: string, today = TODAY): Promise<Reminder[]> {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/reminders?today=${today}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);

    return response.json<RemindersResponse>().reminders;
  }

  async function eventIds(cookie: string, today = TODAY): Promise<string[]> {
    return (await reminders(cookie, today)).map(({ eventId }) => eventId);
  }

  // Изменение владельцем через роут продукта; отказ роута — падение теста.
  async function change(
    { cookies }: Setup,
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    payload?: object,
  ) {
    const response = await ctx.app.inject({
      method,
      url,
      headers: { cookie: cookies.owner, origin: ctx.config.appUrl },
      ...(payload === undefined ? {} : { payload }),
    });
    expect(response.statusCode, `${method} ${url}`).toBeGreaterThanOrEqual(200);
    expect(response.statusCode, `${method} ${url}`).toBeLessThan(300);

    return response;
  }

  // Тело EV-4: полная замена, прочие поля — прежние.
  function putEvent(
    fixture: Setup,
    event: TestEvent,
    fields: Partial<Pick<TestEvent, 'title' | 'date' | 'yearly'>>,
  ) {
    const { type, title, date, yearly } = event;

    return change(fixture, 'PUT', `/api/events/${event.id}`, {
      type,
      title,
      date,
      yearly,
      ...fields,
    });
  }

  function expected({ event, list }: Opened, fields: Partial<Reminder> = {}): Reminder {
    return {
      eventId: event.id,
      eventTitle: event.title,
      yearly: event.yearly,
      occurrenceDate: event.date,
      daysLeft: 10,
      ownerDisplayName: 'Анна',
      wishlists: [{ id: list.id, title: list.title }],
      ...fields,
    };
  }

  describe('основание появилось внутри срока (FR-005)', () => {
    it('F15 T039 US4.1, FR-005, AC-7, ✅ Q-77: за 10 дней А открывает вишлист Б (L-12) → «через 10 дней»; когда остаётся 3 дня — одно напоминание, 3 дня', async () => {
      const fixture = await setup();
      const { boris, cookies } = fixture;
      const opened = await eventWithWishlist(fixture, []);
      expect(await reminders(cookies.boris)).toEqual([]);

      await change(fixture, 'POST', `/api/wishlists/${opened.list.id}/shares`, {
        profileIds: [boris.profileId],
      });

      expect(await reminders(cookies.boris)).toEqual([expected(opened)]);
      expect(await reminders(cookies.boris, '2099-03-12')).toEqual([
        expected(opened, { daysLeft: 3 }),
      ]);
    });

    it.each([
      ['EV-2, затем L-4 с eventId', 'existing'],
      ['L-4 с newEvent', 'inline'],
    ] as const)(
      'F15 T039 US4.2, FR-005, ✅ Q-77: вишлист открыт Б и без события, А привязывает новое событие через 2 дня (%s) → «через 2 дня»',
      async (_title, way) => {
        const fixture = await setup();
        const { family, owner, boris, cookies } = fixture;
        const list = await createWishlist(ctx, {
          family,
          profileId: owner.profileId,
          title: 'Книги',
        });
        await shareWishlist(ctx, { family, wishlistId: list.id, profileId: boris.profileId });
        expect(await reminders(cookies.boris)).toEqual([]);

        const input = { type: 'custom', title: 'Новоселье', date: '2099-03-07', yearly: false };
        const binding =
          way === 'inline'
            ? { newEvent: input }
            : {
                eventId: (await change(fixture, 'POST', '/api/events', input)).json<Event>().id,
              };
        const bound = await change(fixture, 'PUT', `/api/wishlists/${list.id}`, {
          title: list.title,
          ...binding,
        });

        expect(await reminders(cookies.boris)).toEqual([
          {
            eventId: bound.json<Wishlist>().event?.id,
            eventTitle: 'Новоселье',
            yearly: false,
            occurrenceDate: '2099-03-07',
            daysLeft: 2,
            ownerDisplayName: 'Анна',
            wishlists: [{ id: list.id, title: 'Книги' }],
          },
        ]);
      },
    );
  });

  describe('основание пропало (FR-006)', () => {
    type Removal = (fixture: Setup, opened: Opened) => Promise<unknown>;

    // У В тот же вишлист: L-13 отзывает доступ только Б, остальное убирает основание у обоих.
    it.each<{ title: string; remove: Removal; veraKeeps: boolean }>([
      {
        title: 'отзыв доступа Б, L-13',
        remove: (fixture, { list }) =>
          change(fixture, 'DELETE', `/api/wishlists/${list.id}/shares/${fixture.boris.profileId}`),
        veraKeeps: true,
      },
      {
        title: 'удаление вишлиста, L-5',
        remove: (fixture, { list }) => change(fixture, 'DELETE', `/api/wishlists/${list.id}`),
        veraKeeps: false,
      },
      {
        title: 'отвязка события, L-4',
        remove: (fixture, { list }) =>
          change(fixture, 'PUT', `/api/wishlists/${list.id}`, { title: list.title, eventId: null }),
        veraKeeps: false,
      },
      {
        title: 'удаление события, EV-5',
        remove: (fixture, { event }) => change(fixture, 'DELETE', `/api/events/${event.id}`),
        veraKeeps: false,
      },
    ])(
      'F15 T039 US4.3, FR-006, SC-003, N-SEC-06, AC-6, R-EVT-02: $title → на следующем запросе той же сессии напоминания нет; напоминание о другом событии остаётся',
      async ({ remove, veraKeeps }) => {
        const fixture = await setup();
        const { boris, vera, cookies } = fixture;
        const opened = await eventWithWishlist(fixture, [boris, vera]);
        const other = await eventWithWishlist(fixture, [boris, vera], {
          title: 'Юбилей',
          date: '2099-03-17',
        });
        const both = [opened.event.id, other.event.id];
        expect(await eventIds(cookies.boris)).toEqual(both);
        expect(await eventIds(cookies.vera)).toEqual(both);

        await remove(fixture, opened);

        expect(await eventIds(cookies.boris)).toEqual([other.event.id]);
        expect(await eventIds(cookies.vera)).toEqual(veraKeeps ? both : [other.event.id]);
      },
    );
  });

  describe('изменилась дата или признак «ежегодное» (FR-007)', () => {
    it('F15 T039 US4.4, FR-007, AC-8: до события 3 дня, EV-4 переносит его на 30 дней → напоминания нет; за 15 дней до новой даты нет, за 14 — есть', async () => {
      const fixture = await setup();
      const { boris, cookies } = fixture;
      const opened = await eventWithWishlist(fixture, [boris]);
      const today = '2099-03-12';
      expect(await reminders(cookies.boris, today)).toEqual([expected(opened, { daysLeft: 3 })]);

      await putEvent(fixture, opened.event, { date: '2099-04-14' });

      expect(await reminders(cookies.boris, today)).toEqual([]);
      expect(await reminders(cookies.boris, '2099-03-30')).toEqual([]);
      expect(await reminders(cookies.boris, '2099-03-31')).toEqual([
        expected(opened, { occurrenceDate: '2099-04-14', daysLeft: 14 }),
      ]);
    });

    it.each([
      ['разовое → ежегодное: через год напоминание появляется', false],
      ['ежегодное → разовое: через год напоминания больше нет', true],
    ])('F15 T039 FR-007: EV-4 меняет признак, %s; в год события есть', async (_title, yearly) => {
      const fixture = await setup();
      const { boris, cookies } = fixture;
      const opened = await eventWithWishlist(fixture, [boris], { yearly });
      const nextYear = '2100-03-05';
      const inNextYear = [expected(opened, { yearly: true, occurrenceDate: '2100-03-15' })];
      expect(await reminders(cookies.boris, nextYear)).toEqual(yearly ? inNextYear : []);

      await putEvent(fixture, opened.event, { yearly: !yearly });

      expect(await reminders(cookies.boris, nextYear)).toEqual(yearly ? [] : inNextYear);
      expect(await reminders(cookies.boris)).toEqual([expected(opened, { yearly: !yearly })]);
    });
  });

  describe('изменились названия и имя (FR-018)', () => {
    type Rename = (fixture: Setup, opened: Opened) => Promise<unknown>;

    it.each<{ title: string; rename: Rename; fields: (opened: Opened) => Partial<Reminder> }>([
      {
        title: 'название события, EV-4',
        rename: (fixture, { event }) => putEvent(fixture, event, { title: 'Переезд' }),
        fields: () => ({ eventTitle: 'Переезд' }),
      },
      {
        title: 'название вишлиста, L-4',
        rename: (fixture, { event, list }) =>
          change(fixture, 'PUT', `/api/wishlists/${list.id}`, {
            title: 'Для дома',
            eventId: event.id,
          }),
        fields: ({ list }) => ({ wishlists: [{ id: list.id, title: 'Для дома' }] }),
      },
      {
        title: 'отображаемое имя владельца, E-3',
        rename: (fixture) => change(fixture, 'PATCH', '/api/me', { displayName: 'Анна Мария' }),
        fields: () => ({ ownerDisplayName: 'Анна Мария' }),
      },
    ])(
      'F15 T039 US4.5, FR-018: $title → на следующем запросе новое значение, остальное прежнее',
      async ({ rename, fields }) => {
        const fixture = await setup();
        const { boris, cookies } = fixture;
        const opened = await eventWithWishlist(fixture, [boris]);
        expect(await reminders(cookies.boris)).toEqual([expected(opened)]);

        await rename(fixture, opened);

        expect(await reminders(cookies.boris)).toEqual([expected(opened, fields(opened))]);
      },
    );
  });
});
