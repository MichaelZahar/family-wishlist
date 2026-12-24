import {
  remindersResponseSchema,
  SHARED_WISHLISTS_PAGE_SIZE,
  type RemindersResponse,
  type SharedWishlistsResponse,
} from '@family-wishlist/shared';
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
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';

// F15 T013, RM-1. Источник: specs/008-event-reminders/tasks.md T013; spec.md US1 (сценарии 1–5), Edge
// Cases («до события 4 дня», «вишлист события пуст», «дальше первых 50»), FR-001, FR-003, FR-004,
// FR-012, FR-013, FR-016, FR-032; contracts/api.md RM-1, «Ошибки валидации», «Порядок отказов»;
// research.md R-4, R-7. `today` — параметр запроса, часы не подменяются (R-13).
// Права, изоляция и состав ответа — US2; календарь ежегодных событий — US3.

const TODAY = '2027-02-14';

type Setup = { family: TestFamily; owner: TestUser; recipient: TestUser; cookie: string };

describe('F15 T013 RM-1 GET /api/reminders', () => {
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

  function getReminders(query: string, cookie?: string) {
    return ctx.app.inject({
      method: 'GET',
      url: `/api/reminders${query}`,
      headers: cookie ? { cookie } : {},
    });
  }

  async function setup(): Promise<Setup> {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const recipient = await addMember(ctx, family, { displayName: 'Борис' });

    return { family, owner, recipient, cookie: await sessionCookie(ctx, recipient) };
  }

  // Событие владельца с вишлистом без желаний, открытым получателю.
  async function openedEvent(
    { family, owner, recipient }: Setup,
    opts: { date: string; yearly?: boolean; title?: string; sharedAt?: Date },
  ) {
    const event = await createEvent(ctx, {
      family,
      profileId: owner.profileId,
      title: opts.title ?? 'Новоселье',
      date: opts.date,
      yearly: opts.yearly ?? false,
    });
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      eventId: event.id,
      title: 'Книги',
    });
    await shareWishlist(ctx, {
      family,
      wishlistId: list.id,
      profileId: recipient.profileId,
      ...(opts.sharedAt ? { createdAt: opts.sharedAt } : {}),
    });

    return { event, list };
  }

  function remindersOf(response: TestResponse): RemindersResponse['reminders'] {
    expect(response.statusCode).toBe(200);
    const body = response.json<RemindersResponse>();
    expect(remindersResponseSchema.safeParse(body).success).toBe(true);

    return body.reminders;
  }

  it('F15 T013 US1.1, US1.2, FR-012: 14 дней → одно напоминание: событие, дата наступления, дни, имя владельца, вишлист; Cache-Control: no-store', async () => {
    const fixture = await setup();
    const { event, list } = await openedEvent(fixture, {
      title: 'День рождения',
      date: '1990-02-28',
      yearly: true,
    });

    const response = await getReminders(`?today=${TODAY}`, fixture.cookie);

    expect(response.statusCode).toBe(200);
    expect(response.json<unknown>()).toEqual({
      reminders: [
        {
          eventId: event.id,
          eventTitle: 'День рождения',
          yearly: true,
          occurrenceDate: '2027-02-28',
          daysLeft: 14,
          ownerDisplayName: 'Анна',
          wishlists: [{ id: list.id, title: 'Книги' }],
        },
      ],
    });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it.each([
    [14, '2027-02-28'],
    [4, '2027-02-18'],
    [3, '2027-02-17'],
    [0, '2027-02-14'],
  ])(
    'F15 T013 US1.2–US1.4, FR-001, FR-003, FR-013: разовое событие, осталось дней: %i → одно напоминание с этим daysLeft',
    async (daysLeft, date) => {
      const fixture = await setup();
      const { event } = await openedEvent(fixture, { date });

      const reminders = remindersOf(await getReminders(`?today=${TODAY}`, fixture.cookie));

      expect(reminders).toHaveLength(1);
      expect(reminders[0]).toMatchObject({
        eventId: event.id,
        yearly: false,
        occurrenceDate: date,
        daysLeft,
      });
    },
  );

  it.each([
    ['до события 15 дней', '2027-03-01'],
    ['разовое событие прошло вчера', '2027-02-13'],
  ])('F15 T013 US1.5, FR-004: %s → { reminders: [] }', async (_title, date) => {
    const fixture = await setup();
    await openedEvent(fixture, { date });

    const response = await getReminders(`?today=${TODAY}`, fixture.cookie);

    expect(response.statusCode).toBe(200);
    expect(response.json<unknown>()).toEqual({ reminders: [] });
  });

  it('F15 T013 FR-016, R-7: ближайшее наступление первым, при равной дате — eventId по возрастанию; порядок открытия не влияет', async () => {
    const fixture = await setup();
    const { family, owner, recipient } = fixture;
    const later = await openedEvent(fixture, {
      date: '2027-02-27',
      sharedAt: new Date('2027-01-09T00:00:00Z'),
    });
    // Месяц и день ежегодного события раньше даты разового: сортировка идёт по наступлению.
    const nearest = await openedEvent(fixture, {
      date: '1990-02-15',
      yearly: true,
      sharedAt: new Date('2027-01-01T00:00:00Z'),
    });
    const sameDay = [];
    for (let index = 0; index < 4; index += 1) {
      sameDay.push(
        await createEvent(ctx, {
          family,
          profileId: owner.profileId,
          date: '2027-02-20',
          yearly: false,
        }),
      );
    }
    const sortedIds = sameDay.map((event) => event.id).sort();
    // Порядок открытия не совпадает ни с возрастанием, ни с убыванием eventId.
    for (const [step, index] of [2, 0, 3, 1].entries()) {
      const list = await createWishlist(ctx, {
        family,
        profileId: owner.profileId,
        eventId: sortedIds[index]!,
      });
      await shareWishlist(ctx, {
        family,
        wishlistId: list.id,
        profileId: recipient.profileId,
        createdAt: new Date(Date.UTC(2027, 0, 2 + step)),
      });
    }

    const reminders = remindersOf(await getReminders(`?today=${TODAY}`, fixture.cookie));

    expect(reminders.map((reminder) => reminder.eventId)).toEqual([
      nearest.event.id,
      ...sortedIds,
      later.event.id,
    ]);
  });

  it('F15 T013 FR-001, FR-012, Edge Cases: вишлист дальше первых 50 SH-1 → напоминание есть', async () => {
    const fixture = await setup();
    const { family, owner, recipient } = fixture;
    const { event, list } = await openedEvent(fixture, {
      date: '2027-02-24',
      sharedAt: new Date('2027-01-01T00:00:00Z'),
    });
    for (let index = 0; index < SHARED_WISHLISTS_PAGE_SIZE; index += 1) {
      const other = await createWishlist(ctx, { family, profileId: owner.profileId });
      await shareWishlist(ctx, {
        family,
        wishlistId: other.id,
        profileId: recipient.profileId,
        createdAt: new Date(Date.UTC(2027, 0, 2, 0, index)),
      });
    }

    const firstPage = await ctx.app.inject({
      method: 'GET',
      url: '/api/shared-wishlists',
      headers: { cookie: fixture.cookie },
    });
    const reminders = remindersOf(await getReminders(`?today=${TODAY}`, fixture.cookie));

    // Условие теста: на первой странице SH-1 этого вишлиста нет.
    const { wishlists } = firstPage.json<SharedWishlistsResponse>();
    expect(wishlists).toHaveLength(SHARED_WISHLISTS_PAGE_SIZE);
    expect(wishlists.map((item) => item.id)).not.toContain(list.id);
    expect(reminders).toHaveLength(1);
    expect(reminders[0]).toMatchObject({
      eventId: event.id,
      daysLeft: 10,
      wishlists: [{ id: list.id, title: 'Книги' }],
    });
  });

  // contracts/api.md, «Ошибки валидации»; нижняя граница — «Уточнения», R-4.
  const INVALID = [
    ['без today', '', 'invalid_type'],
    ['today=2027-02-29', '?today=2027-02-29', 'invalid_format'],
    ['today=2101-01-01', '?today=2101-01-01', 'too_big'],
    ['today=1899-12-31', '?today=1899-12-31', 'too_small'],
  ] as const;

  it.each(INVALID)(
    'F15 T013 R-4: %s → 400 VALIDATION_ERROR, поле today, код контракта; без сессии — тоже 400 (порядок отказов)',
    async (_title, query, code) => {
      const { cookie } = await setup();

      for (const response of [await getReminders(query, cookie), await getReminders(query)]) {
        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(response.json<unknown>()).toMatchObject({
          error: { fields: [{ path: 'today', code }] },
        });
        expect(response.json<{ error: { fields: unknown[] } }>().error.fields).toHaveLength(1);
      }
    },
  );

  it('F15 T013 FR-032: без сессии → 401 UNAUTHENTICATED без данных', async () => {
    const fixture = await setup();
    const { event } = await openedEvent(fixture, { date: '2027-02-28' });

    const response = await getReminders(`?today=${TODAY}`);

    expectEnvelope(response, 401, 'UNAUTHENTICATED');
    expect(response.body).not.toContain(event.id);
  });
});
