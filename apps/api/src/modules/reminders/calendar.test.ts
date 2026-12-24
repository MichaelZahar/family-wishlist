import type { Reminder, RemindersResponse } from '@family-wishlist/shared';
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
} from '../../test/factories.js';

// F15 T036, RM-1: наступление ежегодного события и календарь получателя. Источник:
// specs/008-event-reminders/tasks.md T036; spec.md US3 (сценарии 1–6, Independent Test),
// FR-008…FR-011, SC-002; AC-11, AC-12, AC-17, AC-18; research.md R-3, R-4, R-13.
// Каждый день серии проверяет occurrence.test.ts (T005); здесь — границы через роут.
// Реализация уже есть: падение подтверждает временная поломка продукта, T038 (P-8, P-10).
// У каждой проверки «напоминания нет» рядом контроль: то же событие напоминает в другой день.

type Setup = { family: TestFamily; owner: TestUser; recipients: TestUser[]; cookies: string[] };

describe('F15 T036 RM-1: ежегодные события и календарь получателя', () => {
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

  async function setup(recipientCount = 1): Promise<Setup> {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const recipients: TestUser[] = [];
    const cookies: string[] = [];
    for (let index = 0; index < recipientCount; index += 1) {
      const recipient = await addMember(ctx, family);
      recipients.push(recipient);
      cookies.push(await sessionCookie(ctx, recipient));
    }

    return { family, owner, recipients, cookies };
  }

  // Событие владельца с вишлистом, открытым всем получателям.
  async function openedEvent(
    { family, owner, recipients }: Setup,
    date: string,
    yearly = true,
  ): Promise<TestEvent> {
    const event = await createEvent(ctx, { family, profileId: owner.profileId, date, yearly });
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      eventId: event.id,
    });
    for (const { profileId } of recipients) {
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId });
    }

    return event;
  }

  async function remindersOn(today: string, cookie: string): Promise<Reminder[]> {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/reminders?today=${today}`,
      headers: { cookie },
    });
    expect(response.statusCode, today).toBe(200);

    return response.json<RemindersResponse>().reminders;
  }

  // [сегодня, наступление, осталось дней]; наступление null — напоминания нет.
  type Day = readonly [today: string, occurrenceDate: string | null, daysLeft?: number];

  async function expectDays(event: TestEvent, cookie: string, days: readonly Day[]) {
    for (const [today, occurrenceDate, daysLeft] of days) {
      const actual = (await remindersOn(today, cookie)).map((reminder) => ({
        eventId: reminder.eventId,
        occurrenceDate: reminder.occurrenceDate,
        daysLeft: reminder.daysLeft,
      }));
      expect(actual, `today=${today}`).toEqual(
        occurrenceDate === null ? [] : [{ eventId: event.id, occurrenceDate, daysLeft }],
      );
    }
  }

  it.each<[title: string, date: string, days: Day[]]>([
    [
      'US3.1, FR-008, AC-11: 1990-01-05 — через границу года и снова через год',
      '1990-01-05',
      [
        ['2026-12-21', null],
        ['2026-12-22', '2027-01-05', 14],
        ['2026-12-31', '2027-01-05', 5],
        ['2027-01-01', '2027-01-05', 4],
        ['2027-01-05', '2027-01-05', 0],
        ['2027-12-21', null],
        ['2027-12-22', '2028-01-05', 14],
      ],
    ],
    [
      'US3.2, FR-009, AC-12: 2000-02-29 в невисокосном 2027 — наступление 28 февраля',
      '2000-02-29',
      [
        ['2027-02-13', null],
        ['2027-02-14', '2027-02-28', 14],
        ['2027-02-28', '2027-02-28', 0],
        ['2027-03-01', null],
      ],
    ],
    [
      'US3.3, FR-009, AC-12: 2000-02-29 в високосном 2028 — наступление 29 февраля',
      '2000-02-29',
      [
        ['2028-02-14', null],
        ['2028-02-15', '2028-02-29', 14],
        ['2028-02-28', '2028-02-29', 1],
        ['2028-02-29', '2028-02-29', 0],
        ['2028-03-01', null],
      ],
    ],
    [
      'US3.4, FR-010, AC-17: 2028-06-01 — в 2027 году напоминания нет, в 2028 есть',
      '2028-06-01',
      [
        ['2027-05-18', null],
        ['2027-06-01', null],
        ['2028-05-18', '2028-06-01', 14],
      ],
    ],
    [
      'US3.6, FR-008: 1990-06-15 — назавтра после наступления нет до следующего года',
      '1990-06-15',
      [
        ['2027-06-15', '2027-06-15', 0],
        ['2027-06-16', null],
        ['2028-05-31', null],
        ['2028-06-01', '2028-06-15', 14],
      ],
    ],
  ])('F15 T036 %s', async (_title, date, days) => {
    const fixture = await setup();
    const event = await openedEvent(fixture, date);

    await expectDays(event, fixture.cookies[0]!, days);
  });

  it('F15 T036 US3.5, FR-011, AC-18: в один момент у Б 2027-03-01, у В 2027-02-28 → у Б «14 дней», у В напоминания нет; назавтра есть и у В', async () => {
    const fixture = await setup(2);
    const event = await openedEvent(fixture, '2027-03-15', false);
    const [boris, vera] = fixture.cookies as [string, string];

    const [atBoris, atVera] = await Promise.all([
      remindersOn('2027-03-01', boris),
      remindersOn('2027-02-28', vera),
    ]);

    expect(atBoris).toHaveLength(1);
    expect(atBoris[0]).toMatchObject({
      eventId: event.id,
      occurrenceDate: '2027-03-15',
      daysLeft: 14,
    });
    expect(atVera).toEqual([]);
    await expectDays(event, vera, [['2027-03-01', '2027-03-15', 14]]);
  });

  it('F15 T036 US3 Independent Test, SC-002: четыре ежегодных события вместе — каждое напоминает за 14 дней до своего наступления и только тогда', async () => {
    const fixture = await setup();
    const january = await openedEvent(fixture, '1990-01-05');
    const february = await openedEvent(fixture, '2000-02-29');
    const future = await openedEvent(fixture, '2028-06-01');
    const june = await openedEvent(fixture, '1990-06-15');

    const expected: [today: string, events: TestEvent[]][] = [
      ['2026-12-21', []],
      ['2026-12-22', [january]],
      ['2027-01-06', []],
      ['2027-02-14', [february]],
      ['2027-03-01', []],
      ['2027-05-31', []],
      ['2027-06-01', [june]],
      ['2027-06-16', []],
      ['2028-05-17', []],
      ['2028-05-18', [future]],
      ['2028-06-01', [future, june]],
      ['2028-06-02', [june]],
      ['2028-06-16', []],
    ];
    for (const [today, events] of expected) {
      const ids = (await remindersOn(today, fixture.cookies[0]!)).map(({ eventId }) => eventId);
      expect(ids, `today=${today}`).toEqual(events.map(({ id }) => id));
    }
  });

  // Границы today — eventDateSchema; наступление 2101 года — «Известное ограничение» контракта.
  it.each<{ date: string; yearly: boolean; days: Day[] }>([
    {
      date: '1900-01-12',
      yearly: false,
      days: [
        ['1900-01-01', '1900-01-12', 11],
        ['1900-01-13', null],
      ],
    },
    {
      date: '1990-01-05',
      yearly: true,
      days: [
        ['2100-12-21', null],
        ['2100-12-31', '2101-01-05', 5],
      ],
    },
  ])(
    'F15 T036 R-4, FR-011: today далеко от часов сервера принимается, дни — от today; событие $date',
    async ({ date, yearly, days }) => {
      const fixture = await setup();
      const event = await openedEvent(fixture, date, yearly);

      await expectDays(event, fixture.cookies[0]!, days);
    },
  );
});
