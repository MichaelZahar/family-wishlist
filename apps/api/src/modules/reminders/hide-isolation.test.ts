import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  createEvent,
  createTwoFamilies,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
} from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';
import {
  createOpenedEvent,
  hiddenKeys,
  hide,
  remindersAt,
  shown,
} from '../../test/reminder-requests.js';

// F15 T043, RM-2: изоляция семей. Источник: specs/008-event-reminders/tasks.md T043; spec.md US2
// (сценарий 4), FR-027; contracts/api.md, «Изоляция»; research.md R-6; AC-14, D-01, C5, N-SEC-02.
// `expectIsolated` не отличает чужой ресурс от отсутствующего роута: рядом получатель скрывает то же
// напоминание с 204.

const TODAY = '2027-02-14';
const EVENT_DATE = '2027-02-28';
const BODY = shown(TODAY, EVENT_DATE);

describe('F15 T043 RM-2: изоляция семей', () => {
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

  // В каждой семье владелец — member, получатель — admin; событие напоминает.
  async function setup() {
    const { a, b } = await createTwoFamilies(ctx);
    const opened = async ({ family, admin, member }: typeof a) =>
      createOpenedEvent(ctx, {
        family,
        ownerProfileId: member.profileId,
        recipients: [admin],
        date: EVENT_DATE,
      });

    return {
      a,
      b,
      inA: await opened(a),
      inB: await opened(b),
      cookies: {
        recipientA: await sessionCookie(ctx, a.admin),
        ownerB: await sessionCookie(ctx, b.member),
        recipientB: await sessionCookie(ctx, b.admin),
      },
    };
  }

  it.each([
    ['admin, у него есть своё напоминание', 'recipientB'],
    ['member', 'ownerB'],
  ] as const)(
    'F15 T043 US2.4, FR-027, AC-14, D-01, N-SEC-02: %s семьи Б скрывает напоминание семьи А → 404, БД без изменений; у получателя семьи А оно осталось, сам он скрывает его с 204',
    async (_title, who) => {
      const { a, inA, inB, cookies } = await setup();

      await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: cookies[who],
        request: {
          method: 'POST',
          url: `/api/reminders/${inA.event.id}/hide`,
          headers: { origin: ctx.config.appUrl },
          payload: BODY,
        },
      });
      expect(await remindersAt(ctx, cookies.recipientA, TODAY)).toMatchObject([
        { eventId: inA.event.id },
      ]);

      const own = await hide(ctx, inA.event.id, BODY, { cookie: cookies.recipientA });

      expect(own.statusCode).toBe(204);
      expect(await hiddenKeys(ctx)).toEqual([
        {
          eventId: inA.event.id,
          occurrenceDate: EVENT_DATE,
          recipientProfileId: a.admin.profileId,
          offsetDays: 14,
          familyId: a.family.id,
        },
      ]);
      expect(await remindersAt(ctx, cookies.recipientA, TODAY)).toEqual([]);
      expect(await remindersAt(ctx, cookies.recipientB, TODAY)).toMatchObject([
        { eventId: inB.event.id },
      ]);
    },
  );

  // Строки, которых путь записи не создаёт: условия основания R-6 — второй рубеж, как у RM-1
  // (`isolation.test.ts`, `access.test.ts`).
  it.each([
    ['событие с family_id семьи Б', 'event-family'],
    ['владелец вишлиста и события — профиль семьи Б', 'owner-family'],
    ['событие другого профиля той же семьи', 'event-owner'],
    ['строка доступа выдана самому владельцу', 'self-share'],
  ] as const)(
    'F15 T043 R-6, C5, D-01, D-13: нарушенные данные — %s → 404, БД без изменений; своё напоминание → 204',
    async (_title, broken) => {
      const { a, b, inA, cookies } = await setup();
      const recipient = a.admin;
      const ownerProfileId = {
        'event-family': a.member.profileId,
        'owner-family': b.member.profileId,
        'event-owner': a.member.profileId,
        'self-share': recipient.profileId,
      }[broken];
      const event = await createEvent(ctx, {
        family: broken === 'event-family' ? b.family : a.family,
        profileId: broken === 'event-owner' ? recipient.profileId : ownerProfileId,
        date: EVENT_DATE,
        yearly: false,
      });
      const list = await createWishlist(ctx, {
        family: a.family,
        profileId: ownerProfileId,
        eventId: event.id,
      });
      await shareWishlist(ctx, {
        family: a.family,
        wishlistId: list.id,
        profileId: recipient.profileId,
      });
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(
        await hide(ctx, event.id, BODY, { cookie: cookies.recipientA }),
        404,
        'NOT_FOUND',
      );
      expect(await dbSnapshot(ctx.db)).toEqual(before);

      const own = await hide(ctx, inA.event.id, BODY, { cookie: cookies.recipientA });
      expect(own.statusCode).toBe(204);
    },
  );
});
