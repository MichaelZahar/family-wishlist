import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import { giftState, reservationOf, wishIdsOf } from '../../test/archive.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createFamily,
  createGuestReservation,
  createReservation,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
} from '../../test/factories.js';
import { addWishes } from '../../test/feed-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { cancelReservation, expectNoContent } from '../../test/reservation-requests.js';

// F9 T022, L-7 с подаренным желанием. Источник: specs/011-gift-history/tasks.md T022; spec.md FR-020,
// FR-022, FR-024, US2.7; contracts/api.md, L-7, «Уточнения» («порядок — вишлист → WISHLIST_ARCHIVED →
// желания → WISH_GIFTED»); AC-5; R-HIS-06.

const GIFTED_BODY = { error: { code: 'WISH_GIFTED', message: 'WISH_GIFTED' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

describe('F9 T022: L-7 и подаренное желание', () => {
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

  async function setup() {
    const { family, admin } = await createFamily(ctx);
    const giver = await addMember(ctx, family, { displayName: 'Борис' });
    const by = { family, profileId: admin.profileId };
    const gift = async (profileId = admin.profileId) => {
      const wish = await createWish(ctx, { family, profileId });
      const row = await createReservation(ctx, { wish, reserver: giver, status: 'gifted' });
      return { wish, row };
    };
    const list = await createWishlist(ctx, by);
    const inside = await createWish(ctx, by);
    await put(list.id, inside.id, family.id);

    return {
      family,
      admin,
      giver,
      by,
      gift,
      list,
      inside,
      cookie: await sessionCookie(ctx, admin),
    };
  }

  function put(wishlistId: string, wishId: string, familyId: string) {
    return addToWishlist(ctx, { wishlistId, wishId, familyId });
  }

  function expectGifted(response: TestResponse): void {
    expectEnvelope(response, 409, 'WISH_GIFTED');
    expect(response.json<unknown>()).toEqual(GIFTED_BODY);
  }

  it('F9 T022 US2.7, FR-020, AC-5: подаренное желание, одно и среди новых, на любом месте → 409 WISH_GIFTED без имени и желания; БД без изменений', async () => {
    const { by, gift, list, inside, cookie } = await setup();
    const gifted = (await gift()).wish;
    const free = [await createWish(ctx, by), await createWish(ctx, by)] as const;
    const before = await dbSnapshot(ctx.db);

    for (const ids of [
      [gifted.id],
      [gifted.id, free[0].id, free[1].id],
      [free[0].id, gifted.id, free[1].id],
      [inside.id, free[0].id, gifted.id],
    ]) {
      expectGifted(await addWishes(ctx, cookie, list.id, ids));
    }

    expect(await dbSnapshot(ctx.db)).toEqual(before);
    expect(await wishIdsOf(ctx, list.id)).toEqual([inside.id]);
  });

  it('F9 T022 FR-020, contracts L-7: подаренное желание уже в вишлисте → 204; новое рядом с ним добавлено', async () => {
    const { family, by, gift, list, inside, cookie } = await setup();
    const { wish } = await gift();
    await put(list.id, wish.id, family.id);
    const free = await createWish(ctx, by);

    expectNoContent(await addWishes(ctx, cookie, list.id, [wish.id]));
    expect(await wishIdsOf(ctx, list.id)).toEqual([inside.id, wish.id]);
    expectNoContent(await addWishes(ctx, cookie, list.id, [free.id, wish.id]));
    expect(await wishIdsOf(ctx, list.id)).toEqual([inside.id, wish.id, free.id]);
  });

  it('F9 T022 FR-020: подаренное желание в одном вишлисте в другой не добавляется', async () => {
    const { family, by, gift, list, cookie } = await setup();
    const { wish } = await gift();
    await put(list.id, wish.id, family.id);
    const second = await createWishlist(ctx, by);

    expectGifted(await addWishes(ctx, cookie, second.id, [wish.id]));
    expect(await wishIdsOf(ctx, second.id)).toEqual([]);
  });

  it('F9 T022 FR-022, AC-7: забронированное и не подаренное желание добавляется как свободное', async () => {
    const { family, giver, by, list, inside, cookie } = await setup();
    const reserved = await createWish(ctx, by);
    await createReservation(ctx, { wish: reserved, reserver: giver });
    const byGuest = await createWish(ctx, by);
    const link = await createShareLink(ctx, { family, wishlistId: list.id });
    await createGuestReservation(ctx, { wish: byGuest, link, guestName: 'Тётя Оля' });

    expectNoContent(await addWishes(ctx, cookie, list.id, [reserved.id, byGuest.id]));

    expect((await wishIdsOf(ctx, list.id)).sort()).toEqual(
      [inside.id, reserved.id, byGuest.id].sort(),
    );
    expect(await giftState(ctx, reserved.id)).toBe('active');
  });

  it('F9 T022 FR-020: подаренное гостем и обезличенное (без дарящего) → тот же 409', async () => {
    const { family, by, list, cookie } = await setup();
    const link = await createShareLink(ctx, { family, wishlistId: list.id });
    const byGuest = await createWish(ctx, by);
    await createGuestReservation(ctx, {
      wish: byGuest,
      link,
      guestName: 'Тётя Оля',
      status: 'gifted',
    });
    const anonymous = await createWish(ctx, by);
    await createReservation(ctx, { wish: anonymous, reserver: null, status: 'gifted' });

    for (const { id } of [byGuest, anonymous]) {
      expectGifted(await addWishes(ctx, cookie, list.id, [id]));
    }
  });

  it('F9 T022 FR-020, AC-6: после «Не подарил(а)» то же желание добавляется', async () => {
    const { giver, gift, list, inside, cookie } = await setup();
    const { wish, row } = await gift();
    expectGifted(await addWishes(ctx, cookie, list.id, [wish.id]));

    expectNoContent(
      await cancelReservation(ctx, row.id, { cookie: await sessionCookie(ctx, giver) }),
    );

    expect(await reservationOf(ctx, wish.id)).toBeUndefined();
    expectNoContent(await addWishes(ctx, cookie, list.id, [wish.id]));
    expect(await wishIdsOf(ctx, list.id)).toEqual([inside.id, wish.id]);
  });

  it('F9 T022 contracts, порядок отказов L-7: вишлист (404) → WISHLIST_ARCHIVED → желания (404) → WISH_GIFTED', async () => {
    const { by, giver, gift, list, cookie } = await setup();
    const { wish } = await gift();
    const foreignGift = (await gift(giver.profileId)).wish;
    const archived = await createWishlist(ctx, {
      ...by,
      archived: { eventTitle: 'Именины', eventDate: '2026-03-15' },
    });
    const before = await dbSnapshot(ctx.db);
    const run = (id: string, ...ids: string[]) => addWishes(ctx, cookie, id, ids);

    expectEnvelope(await run(UNKNOWN_ID, wish.id), 404, 'NOT_FOUND');
    expectEnvelope(await run(archived.id, wish.id), 409, 'WISHLIST_ARCHIVED');
    expectEnvelope(await run(archived.id, UNKNOWN_ID), 409, 'WISHLIST_ARCHIVED');
    // Чужое подаренное — «не найдено», в том числе рядом со своим подаренным.
    expectEnvelope(await run(list.id, foreignGift.id), 404, 'NOT_FOUND');
    expectEnvelope(await run(list.id, wish.id, UNKNOWN_ID), 404, 'NOT_FOUND');
    expectEnvelope(await run(list.id, wish.id, foreignGift.id), 404, 'NOT_FOUND');
    expectGifted(await run(list.id, wish.id));
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  });

  it('F9 T022 FR-020: управляющий с выбранным ребёнком получает тот же 409', async () => {
    const { family, admin, gift, cookie } = await setup();
    const child = await createChildProfile(ctx, family, admin, 'Маша');
    const { wish } = await gift(child.profileId);
    const list = await createWishlist(ctx, { family, profileId: child.profileId });

    expectGifted(await addWishes(ctx, cookie, list.id, [wish.id], { profileId: child.profileId }));
    expect(await wishIdsOf(ctx, list.id)).toEqual([]);
  });
});
