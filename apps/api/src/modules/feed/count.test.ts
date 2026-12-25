import { randomUUID } from 'node:crypto';

import { FEED_PAGE_SIZE } from '@family-wishlist/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wishlistItem } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createFamily,
  createFeedEntry,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  setFeedMark,
  shareWishlist,
  type TestFamily,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import {
  addWishes,
  closeTo,
  excludeWish,
  expectStatus,
  feedCount,
  HOUR_MS,
  longAgo,
  newEntries,
  openFeed,
  requestCount,
  updateWish,
  wholeFeed,
} from '../../test/feed-requests.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';

// F14 T056 · FD-2 `GET /api/feed/count`. Источник: specs/009-updates-feed/tasks.md T056;
// contracts/api.md, «Уточнения»; spec.md US3 (сценарии 4–6), FR-025, FR-026, FR-029, SC-006;
// research.md R-7 (S-1), R-9. Счётчик сверяется с FD-1: число записей всех страниц с
// `time > viewedAt`. Доступ открыт 100 дней назад: «вам открыли вишлист» US4 в число не входит.
// Данные вымышленные (C14).

type Setup = {
  family: TestFamily;
  owner: TestUser;
  recipient: TestUser;
  ownerCookie: string;
  cookie: string;
  list: TestWishlist;
};

describe('F14 T056 FD-2: число новых записей (US3)', () => {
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

  async function openedList(s: Pick<Setup, 'family' | 'owner' | 'recipient'>) {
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
    const { family, admin: owner } = await createFamily(ctx);
    const recipient = await addMember(ctx, family);

    return {
      family,
      owner,
      recipient,
      ownerCookie: await sessionCookie(ctx, owner),
      cookie: await sessionCookie(ctx, recipient),
      list: await openedList({ family, owner, recipient }),
    };
  }

  // Желание, давно добавленное в `lists`.
  async function wishIn(s: Setup, ...lists: TestWishlist[]): Promise<TestWish> {
    const wish = await createWish(ctx, { family: s.family, profileId: s.owner.profileId });
    for (const { id } of lists) {
      await addToWishlist(ctx, { wishlistId: id, wishId: wish.id, familyId: s.family.id });
    }

    return wish;
  }

  // Запись «изменена цена» с заданным временем: по строке на вишлист.
  async function entryAt(s: Setup, ...rows: [TestWishlist, Date][]): Promise<string> {
    const wish = await wishIn(s, ...rows.map(([list]) => list));
    const entryId = randomUUID();
    for (const [list, occurredAt] of rows) {
      await createFeedEntry(ctx, {
        family: s.family,
        wishlistId: list.id,
        wishId: wish.id,
        profileId: s.recipient.profileId,
        entryId,
        occurredAt,
      });
    }

    return entryId;
  }

  function edit(s: Setup, wish: TestWish, description: string) {
    return expectStatus(updateWish(ctx, s.ownerCookie, wish, { description }), 200);
  }

  // FD-2 равен ожидаемому и числу новых записей FD-1 (SC-006).
  async function expectCount(cookie: string, expected: number): Promise<void> {
    expect(await feedCount(ctx, cookie), 'FD-2').toBe(expected);
    expect(await newEntries(ctx, cookie), 'новые записи FD-1').toHaveLength(expected);
  }

  it('F14 T056 US3.5, FR-025, contracts «Типы»: записей нет → 200 { count: 0 }, Cache-Control: no-store', async () => {
    const s = await setup();

    const response = await requestCount(ctx, s.cookie);

    expect(response.statusCode).toBe(200);
    expect(response.json<unknown>()).toEqual({ count: 0 });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('F14 T056 FR-026, SC-006, R-9: отметка между записями → посчитаны только позже неё; равное отметке время — не новое, на 1 мс позже — новое', async () => {
    const s = await setup();
    const viewedAt = new Date(Date.now() - 3 * HOUR_MS);
    for (const offset of [-HOUR_MS, -1, 0, 1, HOUR_MS]) {
      await entryAt(s, [s.list, new Date(viewedAt.getTime() + offset)]);
    }
    await setFeedMark(ctx, { family: s.family, profileId: s.recipient.profileId, viewedAt });

    await expectCount(s.cookie, 2);
    expect((await wholeFeed(ctx, s.cookie)).entries).toHaveLength(5);
  });

  it('F14 T056 FR-026, SC-006: отметки нет → новые все, в том числе за первой страницей; число точное', async () => {
    const s = await setup();
    const total = FEED_PAGE_SIZE + 10;
    const base = Date.now() - 48 * HOUR_MS;
    for (let index = 0; index < total; index += 1) {
      await entryAt(s, [s.list, new Date(base + index)]);
    }

    await expectCount(s.cookie, total);
  });

  it('F14 T056 US3.4, FR-026: лента просмотрена → 0; владелец меняет давно добавленное желание → 1; счётчик ничего не меняет в БД', async () => {
    const s = await setup();
    const wish = await wishIn(s, s.list);
    await entryAt(s, [s.list, new Date(Date.now() - HOUR_MS)]);
    await expectCount(s.cookie, 1);
    await openFeed(ctx, s.cookie);
    await expectCount(s.cookie, 0);

    await edit(s, wish, 'Твёрдая');

    const before = await dbSnapshot(ctx.db);
    await expectCount(s.cookie, 1);
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  });

  it('F14 T056 FR-029, SC-006: объединённые записи — по одной: две правки желания из двух вишлистов и три желания одним L-7 → 2', async () => {
    const s = await setup();
    const list2 = await openedList(s);
    const both = await wishIn(s, s.list, list2);
    const added = [await wishIn(s), await wishIn(s), await wishIn(s)];

    await edit(s, both, 'Твёрдая');
    await edit(s, both, 'Мягкая');
    await expectStatus(
      addWishes(
        ctx,
        s.ownerCookie,
        s.list.id,
        added.map(({ id }) => id),
      ),
      204,
    );

    await expectCount(s.cookie, 2);
  });

  it('F14 T056 FR-026, FR-031: просмотренная запись дополнена правкой → снова новая, 1; у записи со строками до и после отметки — тоже 1', async () => {
    const s = await setup();
    const list2 = await openedList(s);
    const wish = await wishIn(s, s.list);
    await edit(s, wish, 'Твёрдая');
    await openFeed(ctx, s.cookie);
    await expectCount(s.cookie, 0);

    await edit(s, wish, 'Мягкая');
    expect((await wholeFeed(ctx, s.cookie)).entries).toHaveLength(1);
    await expectCount(s.cookie, 1);

    const viewedAt = new Date(Date.now() - 3 * HOUR_MS);
    await setFeedMark(ctx, { family: s.family, profileId: s.recipient.profileId, viewedAt });
    await entryAt(
      s,
      [s.list, new Date(viewedAt.getTime() - HOUR_MS)],
      [list2, new Date(viewedAt.getTime() + HOUR_MS)],
    );
    await expectCount(s.cookie, 2);
  });

  it('F14 T056 US3.6, FR-012, FR-029: L-13 → записи вишлиста уходят из счётчика вместе с лентой; запись о двух вишлистах остаётся, пока открыт второй', async () => {
    const s = await setup();
    const list2 = await openedList(s);
    const at = new Date(Date.now() - HOUR_MS);
    await entryAt(s, [s.list, at]);
    const shared = await entryAt(s, [s.list, at], [list2, at]);
    await expectCount(s.cookie, 2);

    await expectStatus(closeTo(ctx, s.ownerCookie, s.list.id, s.recipient.profileId), 204);
    await expectCount(s.cookie, 1);
    expect((await newEntries(ctx, s.cookie)).map(({ id }) => id)).toEqual([shared]);

    await expectStatus(closeTo(ctx, s.ownerCookie, list2.id, s.recipient.profileId), 204);
    await expectCount(s.cookie, 0);
  });

  it('F14 T056 FR-029, FR-033: «добавлено» исчезло за 24 часа → счётчик уменьшился', async () => {
    const s = await setup();
    const wish = await wishIn(s);
    await expectStatus(addWishes(ctx, s.ownerCookie, s.list.id, [wish.id]), 204);
    await expectCount(s.cookie, 1);

    await expectStatus(excludeWish(ctx, s.ownerCookie, s.list.id, wish.id), 204);

    await expectCount(s.cookie, 0);
  });

  it('F14 T056 S-1, FR-029, SC-006: состав удалён прямым SQL → счётчик уменьшился вместе с лентой', async () => {
    const s = await setup();
    const [gone, kept] = [await wishIn(s, s.list), await wishIn(s, s.list)];
    await edit(s, gone, 'Твёрдая');
    await edit(s, kept, 'Твёрдая');
    await expectCount(s.cookie, 2);

    await ctx.db
      .delete(wishlistItem)
      .where(and(eq(wishlistItem.wishlistId, s.list.id), eq(wishlistItem.wishId, gone.id)));

    await expectCount(s.cookie, 1);
  });

  it('F14 T056 FR-014, FR-015: у владельца — 0; без сессии → 401 UNAUTHENTICATED', async () => {
    const s = await setup();
    await edit(s, await wishIn(s, s.list), 'Твёрдая');

    expect(await feedCount(ctx, s.cookie)).toBe(1);
    expect(await feedCount(ctx, s.ownerCookie)).toBe(0);
    expectEnvelope(await requestCount(ctx, ''), 401, 'UNAUTHENTICATED');
  });
});
