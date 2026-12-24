import type { RemindersResponse } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createEvent,
  createFamily,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
} from '../../test/factories.js';
import type { TestResponse } from '../../test/http.js';

// F15 T029, RM-1: состав ответа. Источник: specs/008-event-reminders/tasks.md T029; spec.md US2
// (сценарий 6), FR-029, FR-030, SC-007; contracts/api.md, «Типы», «Общие правила»; ✅ Q-59, ✅ Q-64;
// AC-15, C13, N-PRV-01, N-PRV-02.
// F6: броней ещё нет, поэтому здесь проверяется состав ответа. F6 ДОЛЖЕН повторить этот файл с
// забронированным желанием: ответ RM-1 до и после брони одинаков (FR-030, AC-15, R-13).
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
});
