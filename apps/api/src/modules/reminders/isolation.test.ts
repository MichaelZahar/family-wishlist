import type { RemindersResponse } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  createEvent,
  createTwoFamilies,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import type { TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';

// F15 T028, RM-1: изоляция семей. Источник: specs/008-event-reminders/tasks.md T028; spec.md US2
// (сценарий 4 в части чтения), SC-004; contracts/api.md, «Изоляция»; research.md R-6, R-13 (S-4);
// AC-14, D-01, C5, N-SEC-02. Параметра пути у RM-1 нет: `route-coverage.test.ts` отсутствие этого
// файла не заметит. Скрытие чужого напоминания (RM-2) — US5, T043.
// Реализация уже есть: падение подтверждает временная поломка продукта, T032 (P-8, P-10).

const TODAY = '2027-02-14';
const EVENT_DATE = '2027-02-17';

type Side = { family: TestFamily; admin: TestUser; member: TestUser };

describe('F15 T028 RM-1: изоляция семей', () => {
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

  // Владелец — member семьи, получатель — её admin.
  async function openedEvent({ family, admin, member }: Side, label: string) {
    const event = await createEvent(ctx, {
      family,
      profileId: member.profileId,
      title: `Событие ${label}`,
      date: EVENT_DATE,
      yearly: false,
    });
    const list = await createWishlist(ctx, {
      family,
      profileId: member.profileId,
      eventId: event.id,
      title: `Вишлист ${label}`,
    });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: admin.profileId });

    return {
      event,
      list,
      reminder: {
        eventId: event.id,
        eventTitle: event.title,
        yearly: false,
        occurrenceDate: EVENT_DATE,
        daysLeft: 3,
        ownerDisplayName: member.displayName,
        wishlists: [{ id: list.id, title: list.title }],
      },
    };
  }

  async function getReminders(user: TestUser): Promise<TestResponse> {
    const cookie = await sessionCookie(ctx, user);
    // Снимок — после входа: сессию создаёт тест, а не RM-1.
    const before = await dbSnapshot(ctx.db);
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/reminders?today=${TODAY}`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(await dbSnapshot(ctx.db)).toEqual(before);

    return response;
  }

  it('F15 T028 US2.4, AC-14, D-01, SC-004, N-SEC-02: близкие события и открытые вишлисты в обеих семьях → получатель видит только свою семью, владельцы — ничего; БД без изменений', async () => {
    const { a, b } = await createTwoFamilies(ctx);
    const inA = await openedEvent(a, 'семьи А');
    const inB = await openedEvent(b, 'семьи Б');

    for (const [side, own, other, otherSide] of [
      [a, inA, inB, b],
      [b, inB, inA, a],
    ] as const) {
      const response = await getReminders(side.admin);

      expect(response.json<RemindersResponse>()).toEqual({ reminders: [own.reminder] });
      for (const secret of [
        other.event.id,
        other.event.title,
        other.list.id,
        other.list.title,
        otherSide.member.displayName,
      ]) {
        expect(response.body).not.toContain(secret);
      }

      expect((await getReminders(side.member)).json<unknown>()).toEqual({ reminders: [] });
    }
  });

  it('F15 T028 US2.4, AC-14, N-SEC-02: в семье А напоминание есть, в семье Б данных нет → у обоих пользователей семьи Б пусто', async () => {
    const { a, b } = await createTwoFamilies(ctx);
    const inA = await openedEvent(a, 'семьи А');

    for (const user of [b.admin, b.member]) {
      expect((await getReminders(user)).json<unknown>()).toEqual({ reminders: [] });
    }

    // Контроль: в семье А напоминание действует.
    expect((await getReminders(a.admin)).json<unknown>()).toEqual({ reminders: [inA.reminder] });
  });

  // Строки, которых путь записи не создаёт: `wishlist.event_id` и `wishlist.owner_profile_id` —
  // простые FK, равенство family_id держит условие выборки (R-6, C5).
  describe('условия family_id на нарушенных данных', () => {
    it('F15 T028 R-6, C5, D-01: вишлист семьи А привязан к событию с family_id семьи Б → напоминания о нём нет; о событии семьи А — есть', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const inA = await openedEvent(a, 'семьи А');
      const foreignEvent = await createEvent(ctx, {
        family: b.family,
        profileId: a.member.profileId,
        title: 'Событие чужой семьи',
        date: EVENT_DATE,
        yearly: false,
      });
      const broken = await createWishlist(ctx, {
        family: a.family,
        profileId: a.member.profileId,
        eventId: foreignEvent.id,
      });
      await shareWishlist(ctx, {
        family: a.family,
        wishlistId: broken.id,
        profileId: a.admin.profileId,
      });

      const response = await getReminders(a.admin);

      expect(response.json<unknown>()).toEqual({ reminders: [inA.reminder] });
    });

    it('F15 T028 R-6, C5, D-01: владелец вишлиста семьи А — профиль семьи Б → его имени и события в ответе нет; напоминание о событии семьи А — есть', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const inA = await openedEvent(a, 'семьи А');
      const foreignEvent = await createEvent(ctx, {
        family: a.family,
        profileId: b.member.profileId,
        title: 'Событие чужого профиля',
        date: EVENT_DATE,
        yearly: false,
      });
      const broken = await createWishlist(ctx, {
        family: a.family,
        profileId: b.member.profileId,
        eventId: foreignEvent.id,
      });
      await shareWishlist(ctx, {
        family: a.family,
        wishlistId: broken.id,
        profileId: a.admin.profileId,
      });

      const response = await getReminders(a.admin);

      expect(response.json<unknown>()).toEqual({ reminders: [inA.reminder] });
      expect(response.body).not.toContain(b.member.displayName);
    });
  });
});
