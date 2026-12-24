import { SELECTED_PROFILE_HEADER, type SharedWishlistsResponse } from '@family-wishlist/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  hideReminder,
  resetDb,
  sessionCookie,
  type TestEvent,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { get, removeMember, send } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import {
  createOpenedEvent,
  hiddenKeys,
  hide,
  type OpenedEvent,
  remindersAt,
  shown,
} from '../../test/reminder-requests.js';
import { pauseTransaction, type TxGate } from '../../test/tx-gate.js';

// F15 T042, RM-2 POST /api/reminders/:eventId/hide. Источник: specs/008-event-reminders/tasks.md
// T042; spec.md US5 (сценарии 1–4, 6), US2 (сценарий 5), Edge Cases; FR-003, FR-019, FR-020, FR-022,
// FR-024, FR-025, FR-027, FR-033, SC-005; contracts/api.md, «Уточнения», «Ошибки валидации»;
// research.md R-2, R-4…R-6; docs/permissions.md, «Скрыть своё напоминание» (N-SEC-01).
// Роута нет — ответ тоже 404: у каждой проверки отказа рядом 204 получателю тем же телом.

// EV-4 отклоняет прошедшие даты по часам сервера (D-16), поэтому даты — далеко в будущем.
const EVENT_DATE = '2099-03-19';
const DAY_15 = '2099-03-04';
const DAY_14 = '2099-03-05';
const DAY_4 = '2099-03-15';
const DAY_3 = '2099-03-16';
const DAY_AFTER = '2099-03-20';
const MOVED_DATE = '2099-03-17'; // за 12 дней от DAY_14

const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const FOREIGN_ORIGIN = 'https://evil.example.com';

// А — владелец, Б — получатель, В — участник без доступа, admin — без доступа, пока не открыт.
type Who = 'owner' | 'recipient' | 'outsider' | 'admin';
type Setup = {
  family: TestFamily;
  users: Record<Who, TestUser>;
  cookies: Record<Who, string>;
};

describe('F15 T042 RM-2: скрытие напоминания', () => {
  let ctx: TestApp;
  let gate: TxGate | undefined;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    gate?.restore();
    gate = undefined;
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const recipient = await addMember(ctx, family, { displayName: 'Борис' });
    const outsider = await addMember(ctx, family, { displayName: 'Вера' });

    return {
      family,
      users: { owner, recipient, outsider, admin },
      cookies: {
        owner: await sessionCookie(ctx, owner),
        recipient: await sessionCookie(ctx, recipient),
        outsider: await sessionCookie(ctx, outsider),
        admin: await sessionCookie(ctx, admin),
      },
    };
  }

  function open(
    { family, users }: Setup,
    recipients: Who[] = ['recipient'],
    opts: { date?: string; yearly?: boolean; title?: string } = {},
  ): Promise<OpenedEvent> {
    return createOpenedEvent(ctx, {
      family,
      ownerProfileId: users.owner.profileId,
      recipients: recipients.map((who) => users[who]),
      date: EVENT_DATE,
      ...opts,
    });
  }

  async function shownIds(cookie: string, today: string): Promise<string[]> {
    return (await remindersAt(ctx, cookie, today)).map(({ eventId }) => eventId);
  }

  function key(
    { family, users }: Setup,
    { id }: TestEvent,
    offsetDays: 14 | 3,
    occurrenceDate = EVENT_DATE,
    who: Who = 'recipient',
  ) {
    return {
      eventId: id,
      occurrenceDate,
      recipientProfileId: users[who].profileId,
      offsetDays,
      familyId: family.id,
    };
  }

  function expectHidden(response: TestResponse): void {
    expect(response.statusCode, response.body).toBe(204);
    expect(response.body).toBe('');
  }

  // Изменение владельцем через роут продукта; отказ роута — падение теста.
  async function change(
    { cookies }: Setup,
    method: 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: unknown,
  ): Promise<void> {
    const response = await send(ctx, method, url, payload, { cookie: cookies.owner });
    expect(response.statusCode, `${method} ${url}: ${response.body}`).toBeLessThan(300);
  }

  // Тело EV-4: полная замена, прочие поля — прежние.
  function putEvent(
    fixture: Setup,
    { id, type, title, date, yearly }: TestEvent,
    fields: Partial<Pick<TestEvent, 'title' | 'date' | 'yearly'>>,
  ): Promise<void> {
    return change(fixture, 'PUT', `/api/events/${id}`, { type, title, date, yearly, ...fields });
  }

  describe('US5.1–US5.3, US5.6: скрыт показанный срок', () => {
    it('F15 T042 US5.1, US5.2, US5.6, FR-019, SC-005: RM-2 → 204 без тела, одна строка; напоминания нет в RM-1 из двух сессий, второе напоминание осталось; вишлист остаётся в SH-1 и открывается', async () => {
      const fixture = await setup();
      const { users, cookies } = fixture;
      const { event, list } = await open(fixture);
      const other = await open(fixture, ['recipient'], { title: 'Юбилей' });
      const secondDevice = await sessionCookie(ctx, users.recipient);
      expect((await shownIds(cookies.recipient, DAY_14)).sort()).toEqual(
        [event.id, other.event.id].sort(),
      );

      expectHidden(
        await hide(ctx, event.id, shown(DAY_14, EVENT_DATE), { cookie: cookies.recipient }),
      );

      expect(await hiddenKeys(ctx)).toEqual([key(fixture, event, 14)]);
      for (const cookie of [cookies.recipient, secondDevice]) {
        expect(await shownIds(cookie, DAY_14)).toEqual([other.event.id]);
      }
      const sharedList = await get(ctx, '/api/shared-wishlists', cookies.recipient);
      expect(sharedList.json<SharedWishlistsResponse>().wishlists.map(({ id }) => id)).toContain(
        list.id,
      );
      expect(
        (await get(ctx, `/api/shared-wishlists/${list.id}`, cookies.recipient)).statusCode,
      ).toBe(200);
    });

    it.each([
      ['14 дней', DAY_14, 14],
      ['4 дня', DAY_4, 14],
      ['3 дня', DAY_3, 3],
      ['0 дней', EVENT_DATE, 3],
    ] as const)(
      'F15 T042 FR-003, FR-020, R-5: до наступления %s → скрыт вычисленный сервером срок',
      async (_title, today, offsetDays) => {
        const fixture = await setup();
        const { cookies } = fixture;
        const { event } = await open(fixture);
        expect(await shownIds(cookies.recipient, today)).toEqual([event.id]);

        expectHidden(
          await hide(ctx, event.id, shown(today, EVENT_DATE), { cookie: cookies.recipient }),
        );

        expect(await hiddenKeys(ctx)).toEqual([key(fixture, event, offsetDays)]);
        expect(await shownIds(cookies.recipient, today)).toEqual([]);
      },
    );

    it('F15 T042 US5.3, FR-003, FR-020, SC-005, AC-9: скрыт срок 14 → нет до 4 дней включительно, за 3 дня показан; скрыт и срок 3 → нет до дня события', async () => {
      const fixture = await setup();
      const { cookies } = fixture;
      const { event } = await open(fixture);
      const options = { cookie: cookies.recipient };

      expectHidden(await hide(ctx, event.id, shown(DAY_14, EVENT_DATE), options));
      expect(await shownIds(cookies.recipient, DAY_4)).toEqual([]);
      expect(await remindersAt(ctx, cookies.recipient, DAY_3)).toMatchObject([
        { eventId: event.id, daysLeft: 3 },
      ]);

      expectHidden(await hide(ctx, event.id, shown(DAY_3, EVENT_DATE), options));
      for (const today of [DAY_14, DAY_3, EVENT_DATE]) {
        expect(await shownIds(cookies.recipient, today), today).toEqual([]);
      }
      expect(await hiddenKeys(ctx)).toEqual([key(fixture, event, 3), key(fixture, event, 14)]);
    });

    it('F15 T042 Edge Cases «Полночь», «Два устройства с разной датой», R-5: показано за 4 дня, нажато после полуночи с today показанного списка → скрыт срок 14, срок 3 показан', async () => {
      const fixture = await setup();
      const { cookies } = fixture;
      const { event } = await open(fixture);
      // Полночь наступила: другое устройство уже видит срок 3.
      expect(await remindersAt(ctx, cookies.recipient, DAY_3)).toMatchObject([{ daysLeft: 3 }]);

      expectHidden(
        await hide(ctx, event.id, shown(DAY_4, EVENT_DATE), { cookie: cookies.recipient }),
      );

      expect(await hiddenKeys(ctx)).toEqual([key(fixture, event, 14)]);
      expect(await shownIds(cookies.recipient, DAY_3)).toEqual([event.id]);
      expect(await shownIds(cookies.recipient, DAY_4)).toEqual([]);
    });
  });

  describe('FR-022, D-26: повтор', () => {
    it('F15 T042 FR-022, D-26: повторное скрытие с другого устройства → 204, строка одна и прежняя', async () => {
      const fixture = await setup();
      const { users, cookies } = fixture;
      const { event } = await open(fixture);
      const body = shown(DAY_14, EVENT_DATE);

      expectHidden(await hide(ctx, event.id, body, { cookie: cookies.recipient }));
      const secondDevice = await sessionCookie(ctx, users.recipient);
      const before = await dbSnapshot(ctx.db);
      expectHidden(await hide(ctx, event.id, body, { cookie: secondDevice }));

      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await hiddenKeys(ctx)).toEqual([key(fixture, event, 14)]);
    });

    it('F15 T042 FR-022, D-26: два одновременных — второй ждёт вставку первого до COMMIT → оба 204, строка одна', async () => {
      const fixture = await setup();
      const { cookies } = fixture;
      const { event } = await open(fixture);
      const request = () =>
        hide(ctx, event.id, shown(DAY_14, EVENT_DATE), { cookie: cookies.recipient });
      gate = pauseTransaction(ctx.db, { at: 'commit', match: /^insert into "hidden_reminder"/i });

      const first = request();
      let second: Promise<TestResponse> | undefined;
      try {
        const reached = await Promise.race([
          gate.paused.then(() => 'paused' as const),
          first.then((response) => response.statusCode),
        ]);
        expect(reached, 'первый RM-2 не дошёл до COMMIT вставки').toBe('paused');

        second = request();
        await waitUntilBlockedBy(ctx, await gate.client);
        gate.release();

        for (const response of await Promise.all([first, second])) expectHidden(response);
        expect(await hiddenKeys(ctx)).toEqual([key(fixture, event, 14)]);
      } finally {
        gate.release();
        await Promise.allSettled([first, second]);
      }
    }, 15_000);
  });

  describe('US5.4, FR-020, FR-021: другое наступление и прежнее', () => {
    it('F15 T042 US5.4, FR-020, ✅ Q-79, Edge Cases: перенос внутри срока → напоминание о новой дате; возврат на прежнюю дату → скрытое остаётся скрытым', async () => {
      const fixture = await setup();
      const { cookies } = fixture;
      const { event } = await open(fixture);
      expectHidden(
        await hide(ctx, event.id, shown(DAY_14, EVENT_DATE), { cookie: cookies.recipient }),
      );

      await putEvent(fixture, event, { date: MOVED_DATE });
      expect(await remindersAt(ctx, cookies.recipient, DAY_14)).toMatchObject([
        { eventId: event.id, occurrenceDate: MOVED_DATE, daysLeft: 12 },
      ]);

      await putEvent(fixture, event, { date: EVENT_DATE });
      expect(await shownIds(cookies.recipient, DAY_14)).toEqual([]);
      // Срок 3 прежней даты не скрыт: возврат даты вернул и событие, а не только пустой ответ.
      expect(await shownIds(cookies.recipient, DAY_3)).toEqual([event.id]);
    });

    it('F15 T042 FR-020, Edge Cases: ежегодное событие → скрыто одно наступление, через год напоминание показано', async () => {
      const fixture = await setup();
      const { cookies } = fixture;
      const { event } = await open(fixture, ['recipient'], { date: '1990-03-19', yearly: true });

      expectHidden(
        await hide(ctx, event.id, shown(DAY_14, EVENT_DATE), { cookie: cookies.recipient }),
      );

      expect(await hiddenKeys(ctx)).toEqual([key(fixture, event, 14)]);
      expect(await shownIds(cookies.recipient, DAY_14)).toEqual([]);
      expect(await remindersAt(ctx, cookies.recipient, '2100-03-05')).toMatchObject([
        { eventId: event.id, occurrenceDate: '2100-03-19', daysLeft: 14 },
      ]);
    });

    it('F15 T042 Edge Cases, FR-021: изменено только название события → скрытое не возвращается; за 3 дня — новое название', async () => {
      const fixture = await setup();
      const { cookies } = fixture;
      const { event } = await open(fixture);
      expectHidden(
        await hide(ctx, event.id, shown(DAY_14, EVENT_DATE), { cookie: cookies.recipient }),
      );

      await putEvent(fixture, event, { title: 'Переезд' });

      expect(await shownIds(cookies.recipient, DAY_14)).toEqual([]);
      expect(await remindersAt(ctx, cookies.recipient, DAY_3)).toMatchObject([
        { eventId: event.id, eventTitle: 'Переезд' },
      ]);
    });

    it('F15 T042 Edge Cases, R-2, FR-027: доступ отозван (L-13) → RM-2 404; открыт снова (L-12) → скрытый срок 14 не возвращается, срок 3 показан', async () => {
      const fixture = await setup();
      const { users, cookies } = fixture;
      const { event, list } = await open(fixture);
      const options = { cookie: cookies.recipient };
      expectHidden(await hide(ctx, event.id, shown(DAY_14, EVENT_DATE), options));

      await change(
        fixture,
        'DELETE',
        `/api/wishlists/${list.id}/shares/${users.recipient.profileId}`,
      );
      const revoked = await hide(ctx, event.id, shown(DAY_3, EVENT_DATE), options);
      expectEnvelope(revoked, 404, 'NOT_FOUND');
      expect(revoked.json<unknown>()).toEqual(NOT_FOUND_BODY);

      await change(fixture, 'POST', `/api/wishlists/${list.id}/shares`, {
        profileIds: [users.recipient.profileId],
      });
      expect(await hiddenKeys(ctx)).toEqual([key(fixture, event, 14)]);
      expect(await shownIds(cookies.recipient, DAY_14)).toEqual([]);
      expect(await shownIds(cookies.recipient, DAY_3)).toEqual([event.id]);
      // Контроль к 404: то же тело после возврата доступа — 204.
      expectHidden(await hide(ctx, event.id, shown(DAY_3, EVENT_DATE), options));
      expect(await shownIds(cookies.recipient, DAY_3)).toEqual([]);
    });
  });

  describe('FR-024: каскад удаления', () => {
    it('F15 T042 FR-024, N-PRV-06: EV-5 удаляет скрытия события; скрытие другого события остаётся', async () => {
      const fixture = await setup();
      const { cookies } = fixture;
      const { event } = await open(fixture);
      const other = await open(fixture);
      for (const { id } of [event, other.event]) {
        expectHidden(await hide(ctx, id, shown(DAY_14, EVENT_DATE), { cookie: cookies.recipient }));
      }

      await change(fixture, 'DELETE', `/api/events/${event.id}`);

      expect(await hiddenKeys(ctx)).toEqual([key(fixture, other.event, 14)]);
    });

    it('F15 T042 FR-024, D-20, N-PRV-06: E-12 получателя удаляет его скрытия; скрытие другого получателя остаётся', async () => {
      const fixture = await setup();
      const { users, cookies } = fixture;
      const { event } = await open(fixture, ['recipient', 'outsider']);
      for (const cookie of [cookies.recipient, cookies.outsider]) {
        expectHidden(await hide(ctx, event.id, shown(DAY_14, EVENT_DATE), { cookie }));
      }
      expect(await hiddenKeys(ctx)).toHaveLength(2);

      const removed = await removeMember(ctx, users.recipient.profileId, {
        cookie: cookies.admin,
      });

      expect(removed.statusCode).toBe(204);
      expect(await hiddenKeys(ctx)).toEqual([key(fixture, event, 14, EVENT_DATE, 'outsider')]);
    });
  });

  // `404` с одинаковым телом и без изменений в БД; контроль — Б скрывает своё с 204.
  async function expectRefusedThenHidden(
    fixture: Setup,
    { event }: OpenedEvent,
    refused: { eventId?: string; cookie: string; body?: unknown },
  ): Promise<void> {
    const { cookies } = fixture;
    const rows = await hiddenKeys(ctx);
    const before = await dbSnapshot(ctx.db);

    const response = await hide(
      ctx,
      refused.eventId ?? event.id,
      refused.body ?? shown(DAY_14, EVENT_DATE),
      { cookie: refused.cookie },
    );

    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
    expect(await dbSnapshot(ctx.db)).toEqual(before);

    expect(await shownIds(cookies.recipient, DAY_14)).toEqual([event.id]);
    expectHidden(
      await hide(ctx, event.id, shown(DAY_14, EVENT_DATE), { cookie: cookies.recipient }),
    );
    expect(await hiddenKeys(ctx)).toEqual([...rows, key(fixture, event, 14)]);
  }

  describe('FR-025, N-SEC-01: права, docs/permissions.md «Скрыть своё напоминание»', () => {
    it.each([
      ['«Владелец» —', 'owner'],
      ['«Член семьи» ❌', 'outsider'],
      ['«admin» без доступа ❌', 'admin'],
    ] as const)(
      'F15 T042 US2.5, FR-025, FR-027, permissions.md «Скрыть своё напоминание» × %s → 404, БД без изменений; «Получатель» ✅ → напоминание осталось, 204',
      async (_cell, who) => {
        const fixture = await setup();
        const opened = await open(fixture);

        await expectRefusedThenHidden(fixture, opened, { cookie: fixture.cookies[who] });
      },
    );

    it('F15 T042 FR-025, AC-5, ✅ Q-12, permissions.md «Скрыть своё напоминание» × «admin» «только если вишлист открыт ему»: вишлист открыт admin → 204, скрыто только его напоминание', async () => {
      const fixture = await setup();
      const { cookies } = fixture;
      const { event } = await open(fixture, ['recipient', 'admin']);

      expectHidden(await hide(ctx, event.id, shown(DAY_14, EVENT_DATE), { cookie: cookies.admin }));

      expect(await hiddenKeys(ctx)).toEqual([key(fixture, event, 14, EVENT_DATE, 'admin')]);
      expect(await shownIds(cookies.admin, DAY_14)).toEqual([]);
      expect(await shownIds(cookies.recipient, DAY_14)).toEqual([event.id]);
    });

    it('F15 T042 FR-025, FR-026, ✅ Q-81, permissions.md «Скрыть своё напоминание» × «Управляющий» ❌: событие ребёнка — управляющий без заголовка и с X-Profile-Id ребёнка → 404; получатель с чужим X-Profile-Id → 204, скрыто своё', async () => {
      const fixture = await setup();
      const { family, users, cookies } = fixture;
      const child = await createChildProfile(ctx, family, users.outsider, 'Маша');
      const { event } = await createOpenedEvent(ctx, {
        family,
        ownerProfileId: child.profileId,
        recipients: [users.recipient],
        date: EVENT_DATE,
      });
      const request = (cookie: string, profileId?: string) =>
        ctx.app.inject({
          method: 'POST',
          url: `/api/reminders/${event.id}/hide`,
          headers: {
            cookie,
            origin: ctx.config.appUrl,
            ...(profileId === undefined ? {} : { [SELECTED_PROFILE_HEADER]: profileId }),
          },
          payload: shown(DAY_14, EVENT_DATE),
        });
      const before = await dbSnapshot(ctx.db);

      for (const profileId of [undefined, child.profileId]) {
        const response = await request(cookies.outsider, profileId);
        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);

      expectHidden(await request(cookies.recipient, child.profileId));
      expect(await hiddenKeys(ctx)).toEqual([key(fixture, event, 14)]);
    });
  });

  describe('FR-027: одинаковый 404 получателю', () => {
    it.each([
      ['несуществующее событие', { eventId: UNKNOWN_ID }],
      ['неверный формат :eventId', { eventId: 'not-a-uuid' }],
      ['неверный формат :eventId — число', { eventId: '42' }],
      ['today за 15 дней: вне срока', { body: shown(DAY_15, EVENT_DATE) }],
      ['today после события: вне срока', { body: shown(DAY_AFTER, EVENT_DATE) }],
      ['occurrenceDate не равна вычисленной', { body: shown(DAY_14, MOVED_DATE) }],
    ] as const)(
      'F15 T042 FR-027, R-5, R-6: %s → 404, БД без изменений; верный запрос → 204',
      async (_title, refused) => {
        const fixture = await setup();
        const opened = await open(fixture);

        await expectRefusedThenHidden(fixture, opened, {
          cookie: fixture.cookies.recipient,
          ...refused,
        });
      },
    );

    it('F15 T042 FR-027, ✅ Q-59: событие того же владельца с неоткрытым вишлистом → 404; открытое → 204', async () => {
      const fixture = await setup();
      const opened = await open(fixture);
      const closed = await open(fixture, ['outsider']);

      await expectRefusedThenHidden(fixture, opened, {
        cookie: fixture.cookies.recipient,
        eventId: closed.event.id,
      });
    });

    it('F15 T042 FR-027, R-5: событие перенесено (EV-4) после показа → прежняя occurrenceDate 404, новое напоминание не скрыто; новая → 204', async () => {
      const fixture = await setup();
      const { cookies } = fixture;
      const { event } = await open(fixture);
      const options = { cookie: cookies.recipient };
      expect(await shownIds(cookies.recipient, DAY_14)).toEqual([event.id]);
      await putEvent(fixture, event, { date: MOVED_DATE });
      const before = await dbSnapshot(ctx.db);

      const stale = await hide(ctx, event.id, shown(DAY_14, EVENT_DATE), options);

      expectEnvelope(stale, 404, 'NOT_FOUND');
      expect(stale.json<unknown>()).toEqual(NOT_FOUND_BODY);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await shownIds(cookies.recipient, DAY_14)).toEqual([event.id]);
      expectHidden(await hide(ctx, event.id, shown(DAY_14, MOVED_DATE), options));
      expect(await hiddenKeys(ctx)).toEqual([key(fixture, event, 14, MOVED_DATE)]);
    });
  });

  describe('400: contracts/api.md, «Ошибки валидации»', () => {
    it.each([
      ['нет occurrenceDate', { today: '2027-02-14' }, 'occurrenceDate', 'invalid_type'],
      ['нет today', { occurrenceDate: '2027-02-28' }, 'today', 'invalid_type'],
      ['today = x', { today: 'x', occurrenceDate: '2027-02-28' }, 'today', 'invalid_format'],
      [
        'today = 2027-02-29',
        { today: '2027-02-29', occurrenceDate: '2027-03-01' },
        'today',
        'invalid_format',
      ],
      [
        'today после 2100-12-31',
        { today: '2101-01-01', occurrenceDate: '2100-12-31' },
        'today',
        'too_big',
      ],
      [
        'today до 1900-01-01',
        { today: '1899-12-31', occurrenceDate: '1900-01-01' },
        'today',
        'too_small',
      ],
      [
        'occurrenceDate после 2100-12-31',
        { today: '2100-12-31', occurrenceDate: '2101-01-01' },
        'occurrenceDate',
        'too_big',
      ],
    ] as const)(
      'F15 T042 R-4: %s → 400 VALIDATION_ERROR с полем и кодом, БД без изменений',
      async (_title, body, path, code) => {
        const fixture = await setup();
        const { event } = await open(fixture);
        const before = await dbSnapshot(ctx.db);

        const response = await hide(ctx, event.id, body, { cookie: fixture.cookies.recipient });

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        const { fields } = response.json<{ error: { fields: unknown[] } }>().error;
        expect(fields).toHaveLength(1);
        expect(fields[0]).toMatchObject({ path, code });
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    it('F15 T042 R-4: без тела → 400 VALIDATION_ERROR', async () => {
      const fixture = await setup();
      const { event } = await open(fixture);

      expectEnvelope(
        await hide(ctx, event.id, undefined, { cookie: fixture.cookies.recipient }),
        400,
        'VALIDATION_ERROR',
      );
    });
  });

  it.each([
    ['чужой Origin', FOREIGN_ORIGIN],
    ['без Origin', null],
  ] as const)(
    'F15 T042 FR-033, N-SEC-13: %s → 403 ORIGIN_NOT_ALLOWED, БД без изменений; с Origin приложения → 204',
    async (_title, origin) => {
      const fixture = await setup();
      const { cookies } = fixture;
      const { event } = await open(fixture);
      const body = shown(DAY_14, EVENT_DATE);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(
        await hide(ctx, event.id, body, { cookie: cookies.recipient, origin }),
        403,
        'ORIGIN_NOT_ALLOWED',
      );

      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectHidden(await hide(ctx, event.id, body, { cookie: cookies.recipient }));
    },
  );

  // Скрытие прошлого наступления фабрикой: чтение сравнивает наступление, а не только событие.
  it('F15 T042 FR-020, D-26: строка скрытия прошлогоднего наступления и другого получателя → напоминание показано; своё скрытие → нет', async () => {
    const fixture = await setup();
    const { users, cookies } = fixture;
    const { event } = await open(fixture, ['recipient', 'outsider'], {
      date: '1990-03-19',
      yearly: true,
    });
    await hideReminder(ctx, {
      event,
      recipient: users.recipient,
      occurrenceDate: '2098-03-19',
      offsetDays: 14,
    });
    await hideReminder(ctx, {
      event,
      recipient: users.outsider,
      occurrenceDate: EVENT_DATE,
      offsetDays: 14,
    });
    expect(await shownIds(cookies.recipient, DAY_14)).toEqual([event.id]);

    expectHidden(
      await hide(ctx, event.id, shown(DAY_14, EVENT_DATE), { cookie: cookies.recipient }),
    );

    expect(await shownIds(cookies.recipient, DAY_14)).toEqual([]);
  });
});
