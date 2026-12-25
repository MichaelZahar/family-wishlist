import type { FeedEntry } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  ageFeed,
  createFamily,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestUser,
  type TestWishlist,
} from '../../test/factories.js';
import {
  closeTo,
  excludeWish,
  expectStatus,
  feedCount,
  feedEntries,
  HOUR_MS,
  longAgo,
  newEntries,
  openTo,
  requestFeed,
  updateWish,
} from '../../test/feed-requests.js';

// F14 T075 · отзыв одного из вишлистов объединённой записи. Источник: specs/009-updates-feed/tasks.md
// T075; spec.md Edge Cases, FR-012, FR-017, FR-038, SC-005, ✅ Q-98; research.md R-4 («Частичный отзыв
// после разделения записей», «Две открытые записи после отзыва»), RK-1. Время сдвигает `ageFeed`.
// Данные вымышленные (C14).

describe('F14 T075: частичный отзыв (US5, FR-038)', () => {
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

  // Желание давно в вишлистах 1 и 2; вишлист 1 давно открыт Б и В, вишлист 2 закрыт.
  async function setup() {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const b = await addMember(ctx, family);
    const c = await addMember(ctx, family);
    const list = (title: string) =>
      createWishlist(ctx, { family, profileId: owner.profileId, title });
    const list1 = await list('Книги');
    const list2 = await list('Игры');
    const wish = await createWish(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Атлас',
      // Правка цены меняет одно поле, если цена и валюта уже заданы (F2).
      price: '5.00',
      currency: 'RUB',
    });
    for (const { id } of [list1, list2]) {
      await addToWishlist(ctx, { wishlistId: id, wishId: wish.id, familyId: family.id });
    }
    const openLongAgo = ({ id }: TestWishlist, { profileId }: TestUser) =>
      shareWishlist(ctx, { family, wishlistId: id, profileId, createdAt: longAgo() });
    await openLongAgo(list1, b);
    await openLongAgo(list1, c);

    const ownerCookie = await sessionCookie(ctx, owner);
    // W-4 заменяет поля целиком: прежние правки сценария сохраняются.
    let current: Parameters<typeof updateWish>[3] = {};

    return {
      b,
      c,
      list1,
      list2,
      cookie: await sessionCookie(ctx, b),
      cCookie: await sessionCookie(ctx, c),
      openLongAgo,
      edit(changes: Parameters<typeof updateWish>[3]) {
        current = { ...current, ...changes };
        return expectStatus(updateWish(ctx, ownerCookie, wish, current), 200);
      },
      exclude: ({ id }: TestWishlist) =>
        expectStatus(excludeWish(ctx, ownerCookie, id, wish.id), 204),
      open: ({ id }: TestWishlist) =>
        expectStatus(openTo(ctx, ownerCookie, id, [b.profileId]), 204),
      close: ({ id }: TestWishlist) =>
        expectStatus(closeTo(ctx, ownerCookie, id, b.profileId), 204),
    };
  }

  const hoursPass = (hours: number) => ageFeed(ctx, hours * HOUR_MS);
  const shifted = (time: string, hours: number) =>
    new Date(new Date(time).getTime() - hours * HOUR_MS).toISOString();

  async function updates(cookie: string): Promise<FeedEntry[]> {
    return (await feedEntries(ctx, cookie)).filter(({ type }) => type === 'wish_updated');
  }

  const listIds = (entry: FeedEntry | undefined) => entry?.wishlists.map(({ id }) => id).sort();

  // Ответ FD-1 о закрытом вишлисте ничего не содержит; счётчик равен числу новых записей.
  async function expectNoTrace(cookie: string, closed: TestWishlist): Promise<void> {
    const { body } = await requestFeed(ctx, cookie);
    expect(body).not.toContain(closed.id);
    expect(body).not.toContain(closed.title);
    expect(await feedCount(ctx, cookie)).toBe((await newEntries(ctx, cookie)).length);
  }

  it('F14 T075 FR-012, FR-017, FR-038: цена видна только по вишлисту 1, ссылка — по обоим; отозван вишлист 1 → та же запись о вишлисте 2, «изменена ссылка»', async () => {
    const s = await setup();
    await s.edit({ price: '10' });
    await hoursPass(1);
    await s.open(s.list2);
    await hoursPass(1);
    await s.edit({ url: 'https://shop.example.test/atlas' });
    const [before] = await updates(s.cookie);
    expect(before).toMatchObject({ changedFields: ['url', 'price'] });
    expect(listIds(before)).toEqual([s.list1.id, s.list2.id].sort());

    await s.close(s.list1);

    expect(await updates(s.cookie)).toEqual([
      { ...before, changedFields: ['url'], wishlists: [{ id: s.list2.id, title: 'Игры' }] },
    ]);
    await expectNoTrace(s.cookie, s.list1);
  });

  it('F14 T075 FR-017, FR-038, R-8: последняя правка видна только по вишлисту 1; отозван вишлист 1 → поля и время — первой правки', async () => {
    const s = await setup();
    await s.openLongAgo(s.list2, s.b);
    await s.edit({ price: '10' });
    const [first] = await updates(s.cookie);
    await hoursPass(2);
    await s.exclude(s.list2);
    await s.edit({ url: 'https://shop.example.test/atlas' });
    const [merged] = await updates(s.cookie);
    expect(merged).toMatchObject({ id: first!.id, changedFields: ['url', 'price'] });
    expect(new Date(merged!.time).getTime()).toBeGreaterThan(
      new Date(shifted(first!.time, 2)).getTime(),
    );

    await s.close(s.list1);

    expect(await updates(s.cookie)).toEqual([
      {
        ...first,
        time: shifted(first!.time, 2),
        wishlists: [{ id: s.list2.id, title: 'Игры' }],
      },
    ]);
    await expectNoTrace(s.cookie, s.list1);
  });

  it('F14 T075 FR-012, FR-017: отзыв у Б запись В не меняет', async () => {
    const s = await setup();
    await s.openLongAgo(s.list2, s.b);
    await s.openLongAgo(s.list2, s.c);
    await s.edit({ price: '10' });
    const before = await updates(s.cCookie);
    expect(listIds(before[0])).toEqual([s.list1.id, s.list2.id].sort());

    await s.close(s.list1);

    expect(await updates(s.cCookie)).toEqual(before);
    expect(listIds((await updates(s.cookie))[0])).toEqual([s.list2.id]);
  });

  describe('правки в 0, 20 и 30 часов; вишлист 2 открыт после первой (✅ Q-98)', () => {
    // Правка 0 ч видна по вишлисту 1, 20 ч — по обоим; прошло 30 ч.
    async function untilThird() {
      const s = await setup();
      await s.edit({ price: '10' });
      await hoursPass(10);
      await s.open(s.list2);
      await hoursPass(10);
      await s.edit({ url: 'https://shop.example.test/atlas' });
      await hoursPass(10);

      return s;
    }

    it('F14 T075 FR-038, Q-98, RK-1: записи уже разделились, затем отозван вишлист 1 → по-прежнему две записи; правка в 40 ч дополняет более позднюю', async () => {
      const s = await untilThird();
      await s.edit({ store: 'Книжный' });
      const before = await updates(s.cookie);
      expect(before).toMatchObject([
        { changedFields: ['store'] },
        { changedFields: ['url', 'price'] },
      ]);

      await s.close(s.list1);

      const only2 = [{ id: s.list2.id, title: 'Игры' }];
      const after = [
        { ...before[0], wishlists: only2 },
        { ...before[1], changedFields: ['url'], wishlists: only2 },
      ];
      expect(await updates(s.cookie)).toEqual(after);
      await expectNoTrace(s.cookie, s.list1);

      await hoursPass(10);
      await s.edit({ description: 'Твёрдая' });

      const [later, earlier, ...rest] = await updates(s.cookie);
      expect(rest).toEqual([]);
      expect(later).toMatchObject({
        id: before[0]!.id,
        changedFields: ['description', 'store'],
      });
      expect(earlier).toEqual({ ...after[1], time: shifted(before[1]!.time, 10) });
    });

    it('F14 T075 FR-038, R-4: вишлист 1 отозван до правки 30 ч → одна запись: окно — от правки 20 ч', async () => {
      const s = await untilThird();
      await s.close(s.list1);
      const [before] = await updates(s.cookie);
      expect(before).toMatchObject({ changedFields: ['url'] });

      await s.edit({ store: 'Книжный' });

      const entries = await updates(s.cookie);
      expect(entries).toMatchObject([{ id: before!.id, changedFields: ['url', 'store'] }]);
      expect(listIds(entries[0])).toEqual([s.list2.id]);
      await expectNoTrace(s.cookie, s.list1);
    });
  });
});
