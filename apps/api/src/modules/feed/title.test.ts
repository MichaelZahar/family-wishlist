import type { FeedEntry } from '@family-wishlist/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wish as wishTable, wishlistItem } from '../../db/schema/index.js';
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
  type TestFamily,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import {
  addWishes,
  deleteWish,
  excludeWish,
  expectStatus,
  feedEntries,
  HOUR_MS,
  longAgo,
  requestFeed,
  updateWish,
} from '../../test/feed-requests.js';

// F14 T022 · название желания после исчезновения. Источник: specs/009-updates-feed/tasks.md T022;
// spec.md US1 (сценарий 5), FR-007, SC-005; research.md R-7 (S-1, S-2); D-09; data-model.md I-3.
// Желание «давно в вишлисте» создаётся фабрикой; доступ открыт 100 дней назад. Данные вымышленные (C14).

type Setup = {
  family: TestFamily;
  owner: TestUser;
  recipient: TestUser;
  ownerCookie: string;
  cookie: string;
  list: TestWishlist;
  wish: TestWish;
};

// Записи о желании: вид, название и вишлисты, новые первыми.
function summary(entries: FeedEntry[]) {
  return entries.map((entry) => ({
    type: entry.type,
    title: 'wishTitle' in entry ? entry.wishTitle : undefined,
    wishlistIds: entry.wishlists.map(({ id }) => id).sort(),
  }));
}

describe('F14 T022: название в записях после исчезновения желания (FR-007, R-7)', () => {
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

  async function openedWishlist(s: Pick<Setup, 'family' | 'owner' | 'recipient'>) {
    const list = await createWishlist(ctx, { family: s.family, profileId: s.owner.profileId });
    await shareWishlist(ctx, {
      family: s.family,
      wishlistId: list.id,
      profileId: s.recipient.profileId,
      createdAt: longAgo(),
    });
    return list;
  }

  async function setup(): Promise<Setup> {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const recipient = await addMember(ctx, family);
    const list = await openedWishlist({ family, owner, recipient });
    const wish = await createWish(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Первое название',
      price: '10.00',
      currency: 'RUB',
    });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });

    return {
      family,
      owner,
      recipient,
      ownerCookie: await sessionCookie(ctx, owner),
      cookie: await sessionCookie(ctx, recipient),
      list,
      wish,
    };
  }

  // Цена остаётся изменённой: переименование меняет только название.
  async function rename(s: Setup, title: string): Promise<void> {
    await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, { price: '20', title }), 200);
  }

  // «Изменена цена», затем «больше нет»: обе записи — с названием на момент исчезновения.
  async function changedThenExcluded(s: Setup): Promise<FeedEntry[]> {
    await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, { price: '20' }), 200);
    await expectStatus(excludeWish(ctx, s.ownerCookie, s.list.id, s.wish.id), 204);
    const entries = await feedEntries(ctx, s.cookie);
    expect(summary(entries)).toEqual([
      { type: 'wish_removed', title: 'Первое название', wishlistIds: [s.list.id] },
      { type: 'wish_updated', title: 'Первое название', wishlistIds: [s.list.id] },
    ]);

    return entries;
  }

  it('F14 T022 US1.5, FR-007, SC-005, S-2, AC-4: изменение → исключение → переименование → W-5 → во всех записях прежнее название, новых записей нет', async () => {
    const s = await setup();
    const before = await changedThenExcluded(s);

    await rename(s, 'Второе название');
    expect(await feedEntries(ctx, s.cookie)).toEqual(before);

    await expectStatus(deleteWish(ctx, s.ownerCookie, s.wish.id), 204);
    expect(await feedEntries(ctx, s.cookie)).toEqual(before);
    expect((await requestFeed(ctx, s.cookie)).body).not.toContain('Второе название');
  });

  it.each([
    ['L-8', (s: Setup) => excludeWish(ctx, s.ownerCookie, s.list.id, s.wish.id)],
    ['W-5', (s: Setup) => deleteWish(ctx, s.ownerCookie, s.wish.id)],
  ])(
    'F14 T022 FR-007, S-2: исключение → переименование → возврат → переименование → новое исчезновение (%s) → прежние записи хранят прежнее название, новые — последнее',
    async (_route, disappear) => {
      const s = await setup();
      const before = await changedThenExcluded(s);
      await rename(s, 'Второе название');
      await expectStatus(addWishes(ctx, s.ownerCookie, s.list.id, [s.wish.id]), 204);
      // «Добавлено» старше 24 часов: правка и исчезновение дают свои записи (FR-034).
      await ageFeed(ctx, 25 * HOUR_MS);
      await rename(s, 'Третье название');

      await expectStatus(disappear(s), 204);

      const entries = await feedEntries(ctx, s.cookie);
      expect(entries.map(({ type }) => type)).toEqual([
        'wish_removed',
        'wish_updated',
        'wish_added',
        'wish_removed',
        'wish_updated',
      ]);
      expect(summary(entries.slice(0, 2)).map(({ title }) => title)).toEqual([
        'Третье название',
        'Третье название',
      ]);
      expect(entries[2]).toMatchObject({ wishTitles: ['Третье название'] });
      // Кроме времени, сдвинутого `ageFeed`, прежние записи не изменились.
      const withoutTime = (entry: FeedEntry) => ({ ...entry, time: undefined });
      expect(entries.slice(3).map(withoutTime)).toEqual(before.map(withoutTime));
    },
  );

  it('F14 T022 FR-007, R-7: желание исключено из вишлиста 1 и осталось в вишлисте 2 → «больше нет» о вишлисте 1 хранит название; общая запись показывает текущее, пока желание в вишлисте 2', async () => {
    const s = await setup();
    const list2 = await openedWishlist(s);
    await addToWishlist(ctx, {
      wishlistId: list2.id,
      wishId: s.wish.id,
      familyId: s.family.id,
    });
    const both = [s.list.id, list2.id].sort();
    const removedFromFirst = {
      type: 'wish_removed',
      title: 'Первое название',
      wishlistIds: [s.list.id],
    };
    await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, { price: '20' }), 200);
    await expectStatus(excludeWish(ctx, s.ownerCookie, s.list.id, s.wish.id), 204);
    expect(summary(await feedEntries(ctx, s.cookie))).toEqual([
      removedFromFirst,
      { type: 'wish_updated', title: 'Первое название', wishlistIds: both },
    ]);

    await rename(s, 'Второе название');
    // Правка дополнила общую запись: она стала новее.
    expect(summary(await feedEntries(ctx, s.cookie))).toEqual([
      { type: 'wish_updated', title: 'Второе название', wishlistIds: both },
      removedFromFirst,
    ]);

    await expectStatus(excludeWish(ctx, s.ownerCookie, list2.id, s.wish.id), 204);
    await rename(s, 'Третье название');
    expect(summary(await feedEntries(ctx, s.cookie))).toEqual([
      { type: 'wish_removed', title: 'Второе название', wishlistIds: [list2.id] },
      { type: 'wish_updated', title: 'Второе название', wishlistIds: both },
      removedFromFirst,
    ]);
  });

  it('F14 T022 S-1, I-3, SC-005: строка состава удалена прямым SQL → переименование → нового названия в FD-1 нет', async () => {
    const s = await setup();
    await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, { price: '20' }), 200);
    expect(await feedEntries(ctx, s.cookie)).toHaveLength(1);

    // Как L-8 версии без F14: название не зафиксировано.
    await ctx.db
      .delete(wishlistItem)
      .where(and(eq(wishlistItem.wishlistId, s.list.id), eq(wishlistItem.wishId, s.wish.id)));
    await rename(s, 'Второе название');

    const response = await requestFeed(ctx, s.cookie);
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('Второе название');
  });

  it('F14 T022 D-09, R-7: deleted_at задан прямым SQL → W-4 404, название в ленте прежнее', async () => {
    const s = await setup();
    await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, { price: '20' }), 200);
    const before = await feedEntries(ctx, s.cookie);
    expect(summary(before)).toEqual([
      { type: 'wish_updated', title: 'Первое название', wishlistIds: [s.list.id] },
    ]);

    // Как W-5 версии без F14: название не зафиксировано, строка состава на месте.
    await ctx.db
      .update(wishTable)
      .set({ deletedAt: new Date() })
      .where(eq(wishTable.id, s.wish.id));

    await expectStatus(
      updateWish(ctx, s.ownerCookie, s.wish, { price: '20', title: 'Второе название' }),
      404,
    );
    expect(await feedEntries(ctx, s.cookie)).toEqual(before);
  });
});
