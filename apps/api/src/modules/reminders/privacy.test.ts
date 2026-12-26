import type { RemindersResponse } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { reservation, wishlistShare } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createEvent,
  createFamily,
  createGuestReservation,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
} from '../../test/factories.js';
import type { TestResponse } from '../../test/http.js';
import { comparable } from '../../test/owner-privacy.js';
import {
  cancelReservation,
  expectNoContent,
  reservationRows,
  reserve,
  expectRefusal,
} from '../../test/reservation-requests.js';
import { createArchivedList } from '../../test/archive.js';
import { hiddenKeys, hide, shown } from '../../test/reminder-requests.js';

// F15 T029, RM-1: состав ответа. Источник: specs/008-event-reminders/tasks.md T029; spec.md US2
// (сценарий 6), FR-029, FR-030, SC-007; contracts/api.md, «Типы», «Общие правила»; ✅ Q-59, ✅ Q-64;
// AC-15, C13, N-PRV-01, N-PRV-02.
// Повтор с забронированным желанием (FR-030, AC-15, R-13) — случай «F6 T037» в конце файла:
// specs/010-reservations/tasks.md T037; spec.md F6 US2 (сценарий 5), FR-015, AC-16.
// Реализация уже есть: падение подтверждает временная поломка продукта, T032 (P-8, P-10).

const TODAY = '2027-02-14';
const EVENT_DATE = '2027-02-17';

// Тип `Reminder` контракта: ключи перечислены здесь, а не взяты из схемы — лишнее поле схемы
// тоже уронит тест.
const REMINDER_KEYS = [
  'daysLeft',
  'eventId',
  'eventTitle',
  'occurrenceDate',
  'ownerDisplayName',
  'wishlists',
  'yearly',
];
const RESERVATION_KEY = /reserv|book|claim|бронь|занят/i;

describe('F15 T029 RM-1: состав ответа', () => {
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

  async function getReminders(cookie: string): Promise<TestResponse> {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/reminders?today=${TODAY}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);

    return response;
  }

  function keysDeep(value: unknown): string[] {
    if (Array.isArray(value)) return value.flatMap(keysDeep);
    if (typeof value !== 'object' || value === null) return [];
    return Object.entries(value).flatMap(([key, nested]) => [key, ...keysDeep(nested)]);
  }

  // Событие А с вишлистом, открытым Б; в вишлисте — желание.
  async function setup() {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const recipient = await addMember(ctx, family, { displayName: 'Борис' });
    const other = await addMember(ctx, family, { displayName: 'Вера' });
    const event = await createEvent(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Новоселье',
      date: EVENT_DATE,
      yearly: false,
    });
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      eventId: event.id,
      title: 'Для дома',
    });
    const wish = await createWish(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Наушники',
    });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });

    return {
      family,
      owner,
      recipient,
      other,
      event,
      list,
      wish,
      cookie: await sessionCookie(ctx, recipient),
    };
  }

  it('F15 T029 US2.6, FR-029, FR-030, SC-007, AC-15, C13: набор ключей ответа равен типу Reminder, полей брони нет', async () => {
    const { cookie } = await setup();

    const body = (await getReminders(cookie)).json<RemindersResponse>();

    expect(Object.keys(body)).toEqual(['reminders']);
    expect(body.reminders).toHaveLength(1);
    const [reminder] = body.reminders;
    expect(Object.keys(reminder!).sort()).toEqual(REMINDER_KEYS);
    expect(reminder!.wishlists).toHaveLength(1);
    expect(Object.keys(reminder!.wishlists[0]!).sort()).toEqual(['id', 'title']);
    expect(keysDeep(body).filter((key) => RESERVATION_KEY.test(key))).toEqual([]);
  });

  it('F15 T029 FR-029, SC-007: в ответе нет профиля, аккаунта и email владельца и получателя, желаний вишлиста', async () => {
    const { owner, recipient, wish, event, cookie } = await setup();

    const { body } = await getReminders(cookie);

    // Контроль: напоминание в ответе есть.
    expect(body).toContain(event.id);
    for (const secret of [
      owner.profileId,
      owner.userId,
      owner.email,
      recipient.profileId,
      recipient.userId,
      recipient.email,
      recipient.displayName,
      wish.id,
      wish.title,
    ]) {
      expect(body).not.toContain(secret);
    }
  });

  it('F15 T029 US2.6, FR-029, ✅ Q-59, ✅ Q-64, AC-15: другой получатель, ссылка, неоткрытые вишлисты события и другие события владельца не меняют ответ Б; контроль: В видит открытое ему', async () => {
    const { family, owner, other, event, list, cookie } = await setup();
    const before = await getReminders(cookie);
    expect(before.json<RemindersResponse>().reminders).toHaveLength(1);

    // Тот же вишлист открыт В и по ссылке.
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: other.profileId });
    const link = await createShareLink(ctx, { family, wishlistId: list.id });
    // Вишлисты того же события: личный и открытый только В.
    const personal = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      eventId: event.id,
      title: 'Личный список',
    });
    const openedToOther = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      eventId: event.id,
      title: 'Список для Веры',
    });
    // Другие близкие события владельца: без вишлиста и с вишлистом, открытым только В.
    const lonelyEvent = await createEvent(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Тайный юбилей',
      date: EVENT_DATE,
      yearly: false,
    });
    const otherEvent = await createEvent(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Годовщина',
      date: EVENT_DATE,
      yearly: false,
    });
    const otherEventList = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      eventId: otherEvent.id,
      title: 'К годовщине',
    });
    for (const { id } of [openedToOther, otherEventList]) {
      await shareWishlist(ctx, { family, wishlistId: id, profileId: other.profileId });
    }

    const after = await getReminders(cookie);

    expect(after.json<unknown>()).toEqual(before.json<unknown>());
    for (const secret of [
      other.profileId,
      other.displayName,
      link.id,
      link.token,
      personal.id,
      personal.title,
      openedToOther.id,
      openedToOther.title,
      lonelyEvent.id,
      lonelyEvent.title,
      otherEvent.id,
      otherEvent.title,
      otherEventList.id,
      otherEventList.title,
    ]) {
      expect(after.body.includes(secret)).toBe(false);
    }

    // Контроль: эти же данные напоминают тому, кому открыты; личного вишлиста и события без
    // вишлиста нет и у него.
    const seenByOther = (
      await getReminders(await sessionCookie(ctx, other))
    ).json<RemindersResponse>().reminders;
    const wishlistsByEvent = Object.fromEntries(
      seenByOther.map(({ eventId, wishlists }) => [eventId, wishlists.map(({ id }) => id).sort()]),
    );
    expect(wishlistsByEvent).toEqual({
      [event.id]: [list.id, openedToOther.id].sort(),
      [otherEvent.id]: [otherEventList.id],
    });
  });

  it('F6 T037 US2.5, FR-015, AC-16 (F15 AC-15, FR-030, SC-007): ответ RM-1 получателя до брони, после его брони, брони другого участника, брони гостя и после каждой отмены одинаков', async () => {
    const { family, other, list, wish, cookie } = await setup();
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: other.profileId });
    const link = await createShareLink(ctx, { family, wishlistId: list.id });
    const seen = async () => comparable(await getReminders(cookie), {});
    const expectRows = async (count: number) =>
      expect(await reservationRows(ctx)).toHaveLength(count);

    const free = await seen();
    // Контроль: напоминание с вишлистом желания в ответе есть.
    expect((await getReminders(cookie)).json<RemindersResponse>().reminders).toHaveLength(1);

    for (const reserverCookie of [cookie, await sessionCookie(ctx, other)]) {
      expectNoContent(await reserve(ctx, wish.id, { cookie: reserverCookie }));
      await expectRows(1);
      expect(await seen(), 'бронь участника').toEqual(free);

      const [row] = await reservationRows(ctx);
      expectNoContent(await cancelReservation(ctx, row!.id, { cookie: reserverCookie }));
      await expectRows(0);
      expect(await seen(), 'отмена участника').toEqual(free);
    }

    await createGuestReservation(ctx, { wish, link, guestName: 'Тётя Зоя' });
    await expectRows(1);
    expect(await seen(), 'бронь гостя').toEqual(free);

    // Отмена гостя через API — G-5, T074…T077; здесь строка удаляется напрямую.
    await ctx.db.delete(reservation);
    await expectRows(0);
    expect(await seen(), 'отмена гостя').toEqual(free);
  });

  // F9 T048. Источник: specs/011-gift-history/tasks.md T048; spec.md US6.3, FR-040; research.md R-12, R-13;
  // AC-10. `event_id` мог остаться у архивного вишлиста после отката и повторного выпуска.
  it('F9 T048 AC-10, FR-040, R-12, R-13: архивный вишлист с непустым event_id — не основание: RM-1 пуст, RM-2 → 404, скрытия нет; рядом с активным в ссылках его нет', async () => {
    const { family, other, list, event, cookie } = await setup();
    const otherCookie = await sessionCookie(ctx, other);
    const { list: archive } = await createArchivedList(ctx, {
      family,
      profileId: list.ownerProfileId,
      title: 'Прошлый год',
      eventId: event.id,
      recipients: [other],
    });
    // Получателю `setup` открыт и активный вишлист события.
    const recipientId = (await ctx.db.select().from(wishlistShare)).find(
      ({ wishlistId }) => wishlistId === list.id,
    )!.recipientProfileId;
    await shareWishlist(ctx, { family, wishlistId: archive.id, profileId: recipientId });

    expect((await getReminders(otherCookie)).json<unknown>()).toEqual({ reminders: [] });
    const body = shown(TODAY, EVENT_DATE);
    expectRefusal(await hide(ctx, event.id, body, { cookie: otherCookie }), 404, 'NOT_FOUND');
    expect(await hiddenKeys(ctx)).toEqual([]);

    const response = await getReminders(cookie);
    expect(response.json<RemindersResponse>().reminders.map(({ wishlists }) => wishlists)).toEqual([
      [{ id: list.id, title: list.title }],
    ]);
    for (const value of [archive.id, archive.title, 'Именины']) {
      expect(response.body).not.toContain(value);
    }
    expect((await hide(ctx, event.id, body, { cookie })).statusCode).toBe(204);
  });
});
