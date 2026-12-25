import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { profile, wishlist, wishlistShare } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createFamily,
  createFeedEntry,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestChildProfile,
  type TestFamily,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import { send } from '../../test/family-requests.js';
import {
  addWishes,
  closeTo,
  databaseNow,
  deleteWish,
  deleteWishlist,
  excludeWish,
  expectStatus,
  feedCount,
  feedEntries,
  feedPage,
  feedRows,
  HOUR_MS,
  longAgo,
  markOf,
  markViewed,
  openTo,
  requestCount,
  requestFeed,
  updateWish,
} from '../../test/feed-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import { createRace } from '../../test/race.js';

// F14 T047, T059 · детский профиль и лента. Источник: specs/009-updates-feed/tasks.md T047, T059; spec.md US2
// (сценарии 11, 12), FR-014, FR-016; research.md R-3 (S-5, ✅ Q-101), R-13, R-20; AC-12, D-25. L-5 —
// находка QS-1 (T103-17). Доступ открыт
// 100 дней назад: «вам открыли вишлист» US4 в ленте нет. Гонки — шаги `test/race.ts`.
// Данные вымышленные (C14).

const TIMEOUT_MS = 20_000;
const MANAGER_NAME = 'Управляющий Зорин';
const CHILD_NAME = 'Маша';

const UPDATE_WISH = /^update "wish"/i;
const UPDATE_PROFILE = /^update "profile"/i;

type Setup = {
  family: TestFamily;
  // Без управления и без доступов; меняет управляющего и удаляет ребёнка.
  admin: TestUser;
  adminCookie: string;
  // Б — управляющий «Маши».
  manager: TestUser;
  managerCookie: string;
  // В и Г — получатели вишлиста «Маши».
  recipient: TestUser;
  recipientCookie: string;
  second: TestUser;
  child: TestChildProfile;
  // Вишлист «Маши» с желанием и ссылкой.
  list: TestWishlist;
  wish: TestWish;
  // В пуле «Маши», вне вишлиста.
  outside: TestWish;
};

describe('F14 T047: лента и детский профиль (US2.11, US2.12, S-5, Q-101)', () => {
  let ctx: TestApp;
  const race = createRace(() => ctx);
  const {
    start,
    pausedAtCommit,
    resume,
    hold,
    holdShareLink,
    releaseHolder,
    waitersOrSettled,
    expectStatuses,
  } = race;

  beforeAll(async () => {
    ctx = await createTestApp(race.appOptions);
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(race.cleanup);

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const manager = await addMember(ctx, family, { displayName: MANAGER_NAME });
    const recipient = await addMember(ctx, family);
    const second = await addMember(ctx, family);
    const child = await createChildProfile(ctx, family, manager, CHILD_NAME);
    const { profileId } = child;
    const list = await createWishlist(ctx, { family, profileId });
    const wish = await createWish(ctx, { family, profileId, price: '10.00', currency: 'RUB' });
    const outside = await createWish(ctx, { family, profileId });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    for (const user of [recipient, second]) {
      await shareWishlist(ctx, {
        family,
        wishlistId: list.id,
        profileId: user.profileId,
        createdAt: longAgo(),
      });
    }
    await createShareLink(ctx, { family, wishlistId: list.id });

    return {
      family,
      admin,
      adminCookie: await sessionCookie(ctx, admin),
      manager,
      managerCookie: await sessionCookie(ctx, manager),
      recipient,
      recipientCookie: await sessionCookie(ctx, recipient),
      second,
      child,
      list,
      wish,
      outside,
    };
  }

  // Запись об изменении желания «Маши» двухчасовой давности у обоих получателей.
  async function priorEntries(s: Setup): Promise<void> {
    for (const { profileId } of [s.recipient, s.second]) {
      await createFeedEntry(ctx, {
        family: s.family,
        wishlistId: s.list.id,
        wishId: s.wish.id,
        profileId,
        createdAt: new Date(Date.now() - 2 * HOUR_MS),
      });
    }
  }

  // Вишлист `owner`, открытый `reader`, с записью в ленте `reader`; возвращает id записи.
  async function entryFrom(s: Setup, owner: TestUser, reader: TestUser): Promise<string> {
    const { family } = s;
    const list = await createWishlist(ctx, { family, profileId: owner.profileId });
    const wish = await createWish(ctx, { family, profileId: owner.profileId });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    const { profileId } = reader;
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId, createdAt: longAgo() });
    const row = await createFeedEntry(ctx, {
      family,
      wishlistId: list.id,
      wishId: wish.id,
      profileId,
    });

    return row.entryId;
  }

  // CH-4: новый управляющий «Маши».
  function changeManager(s: Setup, to: TestUser): Promise<TestResponse> {
    return send(
      ctx,
      'PUT',
      `/api/family/children/${s.child.profileId}/manager`,
      { managerProfileId: to.profileId },
      { cookie: s.adminCookie },
    );
  }

  // CH-5.
  function deleteChild(s: Setup): Promise<TestResponse> {
    return send(ctx, 'DELETE', `/api/family/children/${s.child.profileId}`, undefined, {
      cookie: s.adminCookie,
    });
  }

  const asChild = (s: Setup) => ({ profileId: s.child.profileId });

  function priceUpdate(s: Setup): Promise<TestResponse> {
    return updateWish(ctx, s.managerCookie, s.wish, { price: '20' }, asChild(s));
  }

  // L-5 вишлиста «Маши» от её имени.
  function dropList(s: Setup): Promise<TestResponse> {
    return deleteWishlist(ctx, s.managerCookie, s.list.id, asChild(s));
  }

  async function listIds(): Promise<string[]> {
    return (await ctx.db.select({ id: wishlist.id }).from(wishlist)).map(({ id }) => id);
  }

  async function sharesOf(wishlistId: string): Promise<string[]> {
    const rows = await ctx.db
      .select({ profileId: wishlistShare.recipientProfileId })
      .from(wishlistShare)
      .where(eq(wishlistShare.wishlistId, wishlistId));

    return rows.map(({ profileId }) => profileId).sort();
  }

  describe('чья лента', () => {
    it('F14 T047 US2.11, FR-014, FR-016, AC-12: Б от имени «Маши» добавил и изменил желания → у В записи с владельцем «Маша» без данных Б; у Б записей нет', async () => {
      const s = await setup();

      await expectStatus(
        addWishes(ctx, s.managerCookie, s.list.id, [s.outside.id], asChild(s)),
        204,
      );
      await expectStatus(priceUpdate(s), 200);

      const { body } = await expectStatus(requestFeed(ctx, s.recipientCookie), 200);
      const entries = await feedEntries(ctx, s.recipientCookie);
      expect(entries.map(({ type }) => type).sort()).toEqual(['wish_added', 'wish_updated']);
      for (const entry of entries) expect(entry.ownerDisplayName).toBe(CHILD_NAME);
      for (const value of [MANAGER_NAME, s.manager.profileId, s.manager.userId]) {
        expect(body).not.toContain(value);
      }
      expect(await feedEntries(ctx, s.managerCookie)).toEqual([]);
      expect(await feedRows(ctx, s.manager.profileId)).toEqual([]);
    });

    it('F14 T047 US2.12, FR-016, R-13, Q-68: X-Profile-Id «Маши», чужого профиля и не-UUID не меняет ответ FD-1 — лента Б своя', async () => {
      const s = await setup();
      const entryId = await entryFrom(s, s.admin, s.manager);
      await priorEntries(s);
      const own = await feedPage(ctx, s.managerCookie);
      expect(own.entries.map(({ id }) => id)).toEqual([entryId]);

      for (const profileId of [s.child.profileId, s.recipient.profileId, 'not-a-uuid']) {
        const response = await requestFeed(ctx, s.managerCookie, undefined, { profileId });

        expect(response.statusCode, profileId).toBe(200);
        // `asOf` — момент загрузки: у каждого запроса свой.
        expect(response.json<unknown>()).toEqual({ ...own, asOf: expect.any(String) as unknown });
      }
    });

    it('F14 T059 US2.12, FR-016, R-13: X-Profile-Id «Маши», чужого профиля и не-UUID не меняет FD-2 и FD-3 — счётчик и отметка Б свои, у «Маши» и В отметок нет', async () => {
      const s = await setup();
      await entryFrom(s, s.admin, s.manager);
      // У В две записи: число другое.
      await priorEntries(s);
      await entryFrom(s, s.admin, s.recipient);
      expect(await feedCount(ctx, s.recipientCookie)).toBe(2);
      const start = (await databaseNow(ctx)).getTime() - HOUR_MS;
      const selected = [s.child.profileId, s.recipient.profileId, 'not-a-uuid'];

      for (const [index, profileId] of selected.entries()) {
        const counted = await requestCount(ctx, s.managerCookie, { profileId });
        expect(counted.statusCode, profileId).toBe(200);
        expect(counted.json<unknown>(), profileId).toEqual({ count: 1 });

        const asOf = new Date(start + index);
        await expectStatus(
          markViewed(ctx, s.managerCookie, { asOf: asOf.toISOString() }, { profileId }),
          204,
        );
        expect(await markOf(ctx, s.manager.profileId), profileId).toEqual(asOf);
      }

      expect(await markOf(ctx, s.child.profileId)).toBeNull();
      expect(await markOf(ctx, s.recipient.profileId)).toBeNull();
      expect(await feedCount(ctx, s.recipientCookie)).toBe(2);
    });

    it('F14 T047 FR-014, D-25: CH-4 на получателя В → его записей о вишлисте «Маши» нет, прочие его записи и записи Г целы', async () => {
      const s = await setup();
      const kept = await entryFrom(s, s.admin, s.recipient);
      await priorEntries(s);
      const others = await feedRows(ctx, s.second.profileId);
      expect(others).toHaveLength(1);
      expect(await feedRows(ctx, s.recipient.profileId)).toHaveLength(2);

      await expectStatus(changeManager(s, s.recipient), 200);

      const entries = await feedEntries(ctx, s.recipientCookie);
      expect(entries.map(({ id }) => id)).toEqual([kept]);
      const rows = await feedRows(ctx, s.recipient.profileId);
      expect(rows.map((row) => row.entryId)).toEqual([kept]);
      expect(await feedRows(ctx, s.second.profileId)).toEqual(others);
    });
  });

  describe('S-5: управляющий сменился, пока изменение ждало', () => {
    it.each<[string, number, (s: Setup) => Promise<TestResponse>]>([
      ['W-4', 200, priceUpdate],
      ['W-5', 204, (s) => deleteWish(ctx, s.managerCookie, s.wish.id, asChild(s))],
      ['L-7', 204, (s) => addWishes(ctx, s.managerCookie, s.list.id, [s.outside.id], asChild(s))],
      ['L-8', 204, (s) => excludeWish(ctx, s.managerCookie, s.list.id, s.wish.id, asChild(s))],
      [
        'L-12',
        204,
        (s) => openTo(ctx, s.managerCookie, s.list.id, [s.admin.profileId], asChild(s)),
      ],
      ['L-5 (QS-1)', 204, (s) => dropList(s)],
    ])(
      'F14 T047 S-5, FR-014, FR-016: CH-4 перед COMMIT, %s прежнего управляющего ждёт → 200 и 404, данные прежние; без CH-4 тот же запрос → %i',
      async (_route, status, run) => {
        const s = await setup();
        await priorEntries(s);
        const newManager = await addMember(ctx, s.family);
        const before = await dbSnapshot(ctx.db);
        const { pending: changing, client } = await pausedAtCommit(UPDATE_PROFILE, () =>
          changeManager(s, newManager),
        );

        const change = start(run(s));
        await waitUntilBlockedBy(ctx, client);
        resume();

        const [changed, response] = await Promise.all([changing, change]);
        expectStatuses([changed, response], [200, 404]);
        expectEnvelope(response, 404, 'NOT_FOUND');
        // Изменилась только строка «Маши» — её меняет CH-4.
        const after = await dbSnapshot(ctx.db);
        expect({ ...after, profile: [] }).toEqual({ ...before, profile: [] });

        // Контроль: `404` дал не сам запрос, а снятое управление.
        await ctx.db
          .update(profile)
          .set({ managedByProfileId: s.manager.profileId })
          .where(eq(profile.id, s.child.profileId));
        await expectStatus(run(s), status);
      },
      TIMEOUT_MS,
    );
  });

  describe('QS-1: L-5 от имени ребёнка и строка владельца', () => {
    it(
      'F14 QS-1 S-5, R-3: смена управляющего «Маши» не зафиксирована, L-5 ждёт её; откат → 204, вишлиста нет',
      async () => {
        const s = await setup();
        const newManager = await addMember(ctx, s.family);
        // Запись CH-4 без COMMIT.
        await hold('UPDATE profile SET managed_by_profile_id = $2 WHERE id = $1', [
          s.child.profileId,
          newManager.profileId,
        ]);

        const removing = start(dropList(s));
        expect(await waitersOrSettled(1, removing), 'L-5 ждёт строку владельца').toBe('waiting');
        expect(await listIds()).toEqual([s.list.id]);
        await releaseHolder();

        expectStatuses([await removing], [204]);
        expect(await listIds()).toEqual([]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 QS-1 S-5, R-3 (порядок «профиль владельца → вишлист»): L-5 ждёт строку вишлиста, CH-4 ждёт L-5 → 204 и 200, без 40P01',
      async () => {
        const s = await setup();
        const newManager = await addMember(ctx, s.family);
        const client = await hold('SELECT id FROM wishlist WHERE id = $1 FOR KEY SHARE', [
          s.list.id,
        ]);
        const removing = start(dropList(s));
        await waitUntilBlockedBy(ctx, client);

        // Иначе CH-4 завершилась бы, а вишлист удалил бы прежний управляющий.
        const changing = start(changeManager(s, newManager));
        expect(await waitersOrSettled(2, changing), 'CH-4 ждёт L-5').toBe('waiting');
        await releaseHolder();

        expectStatuses(await Promise.all([removing, changing]), [204, 200]);
        expect(await listIds()).toEqual([]);
      },
      TIMEOUT_MS,
    );
  });

  describe('CH-4 и CH-5 против W-4', () => {
    it(
      'F14 T047 R-3, D-25: W-4 перед COMMIT, CH-4 на получателя В ждёт → 200 и 200, без 40P01; строк и доступа В нет, у Г правка есть',
      async () => {
        const s = await setup();
        await priorEntries(s);
        const { pending: update, client } = await pausedAtCommit(UPDATE_WISH, () => priceUpdate(s));

        const changing = start(changeManager(s, s.recipient));
        await waitUntilBlockedBy(ctx, client);
        resume();

        expectStatuses(await Promise.all([update, changing]), [200, 200]);
        expect(await feedRows(ctx, s.recipient.profileId)).toEqual([]);
        expect(await sharesOf(s.list.id)).toEqual([s.second.profileId]);
        const [row] = await feedRows(ctx, s.second.profileId);
        // Запись дополнена правкой.
        expect(row!.occurredAt.getTime()).toBeGreaterThan(row!.createdAt.getTime());
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T047 R-3, S-5, D-25: CH-4 на получателя В перед COMMIT, W-4 ждёт → 200 и 404, без 40P01 и 23503; строк В нет, строки Г прежние',
      async () => {
        const s = await setup();
        await priorEntries(s);
        const others = await feedRows(ctx, s.second.profileId);
        const { pending: changing, client } = await pausedAtCommit(UPDATE_PROFILE, () =>
          changeManager(s, s.recipient),
        );

        const update = start(priceUpdate(s));
        await waitUntilBlockedBy(ctx, client);
        resume();

        expectStatuses(await Promise.all([changing, update]), [200, 404]);
        expect(await feedRows(ctx, s.recipient.profileId)).toEqual([]);
        expect(await feedRows(ctx, s.second.profileId)).toEqual(others);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T047 R-3, D-29: W-4 перед COMMIT, CH-5 ждёт → 200 и 204, без 40P01; строк ленты и доступов нет',
      async () => {
        const s = await setup();
        await priorEntries(s);
        const { pending: update, client } = await pausedAtCommit(UPDATE_WISH, () => priceUpdate(s));

        const removing = start(deleteChild(s));
        await waitUntilBlockedBy(ctx, client);
        resume();

        expectStatuses(await Promise.all([update, removing]), [200, 204]);
        expect(await feedRows(ctx)).toEqual([]);
        expect(await sharesOf(s.list.id)).toEqual([]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T047 R-3, D-29: CH-5 посреди каскада, W-4 ждёт → 204 и 404, без 40P01 и 23503; строк ленты нет',
      async () => {
        const s = await setup();
        await priorEntries(s);
        const client = await holdShareLink(s.list.id);
        const removing = start(deleteChild(s));
        await waitUntilBlockedBy(ctx, client);

        const update = start(priceUpdate(s));
        expect(await waitersOrSettled(2, update), 'W-4 ждёт CH-5').toBe('waiting');
        await releaseHolder();

        expectStatuses(await Promise.all([removing, update]), [204, 404]);
        expect(await feedRows(ctx)).toEqual([]);
      },
      TIMEOUT_MS,
    );
  });

  it(
    'F14 T047 Q-101, R-3: CH-5 удалила строки ленты и ждёт share_link, следом L-13 от имени «Маши» → CH-5 204, L-13 404, без 40P01',
    async () => {
      const s = await setup();
      await priorEntries(s);
      const client = await holdShareLink(s.list.id);
      const removing = start(deleteChild(s));
      await waitUntilBlockedBy(ctx, client);

      const closing = start(
        closeTo(ctx, s.managerCookie, s.list.id, s.recipient.profileId, asChild(s)),
      );
      // L-13 ждёт строку владельца. На прежнем порядке — строки ленты, удерживая доступ.
      expect(await waitersOrSettled(2, closing), 'L-13 ждёт CH-5').toBe('waiting');
      await releaseHolder();

      const [removed, closed] = await Promise.all([removing, closing]);
      expectStatuses([removed, closed], [204, 404]);
      expectEnvelope(closed, 404, 'NOT_FOUND');
      expect(await feedRows(ctx)).toEqual([]);
      expect(await sharesOf(s.list.id)).toEqual([]);
    },
    TIMEOUT_MS,
  );
});
