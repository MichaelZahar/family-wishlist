import { asc } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { feedMark } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createFamily,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  setFeedMark,
  shareWishlist,
  type TestFamily,
  type TestFeedEntry,
  type TestUser,
  type TestWishlist,
} from '../../test/factories.js';
import { removeMember, send } from '../../test/family-requests.js';
import {
  addWishes,
  closeTo,
  deleteWish,
  deleteWishlist,
  expectStatus,
  feedEntries,
  feedRows,
  longAgo,
  openTo,
  updateWish,
} from '../../test/feed-requests.js';

// F14 T044 · отзыв доступа и удаления убирают записи. Источник: specs/009-updates-feed/tasks.md T044;
// spec.md US2 (сценарии 5–7), FR-011…FR-013, SC-004; D-28, D-29; N-SEC-06, N-PRV-06. Записи создают и
// удаляют роуты продукта. Доступ открыт 100 дней назад: «вам открыли вишлист» (US4) в ленте нет, после
// повторного открытия записи отобраны по виду. Данные вымышленные (C14).

type Setup = {
  family: TestFamily;
  adminCookie: string;
  // А — владелец вишлистов 1 и 2; управляет ребёнком Р.
  owner: TestUser;
  ownerCookie: string;
  // Г — владелец ещё одного вишлиста.
  other: TestUser;
  // Б и В — получатели всех вишлистов.
  r1: TestUser;
  r2: TestUser;
  r1Cookie: string;
  childId: string;
  list1: TestWishlist;
  list2: TestWishlist;
  otherList: TestWishlist;
  childList: TestWishlist;
};

describe('F14 T044: отзыв доступа и удаления (US2, FR-011…FR-013)', () => {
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

  // Вишлист, открытый Б и В, и по записи каждого вида о нём у обоих.
  async function listWithEntries(
    family: TestFamily,
    ownerId: string,
    recipients: TestUser[],
    cookie: string,
    profileId?: string,
  ): Promise<TestWishlist> {
    const options = profileId === undefined ? {} : { profileId };
    const list = await createWishlist(ctx, { family, profileId: ownerId });
    for (const recipient of recipients) {
      await shareWishlist(ctx, {
        family,
        wishlistId: list.id,
        profileId: recipient.profileId,
        createdAt: longAgo(),
      });
    }
    const [updated, removed, added] = [
      await createWish(ctx, { family, profileId: ownerId }),
      await createWish(ctx, { family, profileId: ownerId }),
      await createWish(ctx, { family, profileId: ownerId }),
    ];
    for (const { id } of [updated, removed]) {
      await addToWishlist(ctx, { wishlistId: list.id, wishId: id, familyId: family.id });
    }
    await expectStatus(updateWish(ctx, cookie, updated, { description: 'Твёрдая' }, options), 200);
    await expectStatus(deleteWish(ctx, cookie, removed.id, options), 204);
    await expectStatus(addWishes(ctx, cookie, list.id, [added.id], options), 204);

    return list;
  }

  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const other = await addMember(ctx, family);
    const r1 = await addMember(ctx, family);
    const r2 = await addMember(ctx, family);
    const { profileId: childId } = await createChildProfile(ctx, family, owner);
    const ownerCookie = await sessionCookie(ctx, owner);
    const recipients = [r1, r2];
    const s: Setup = {
      family,
      adminCookie: await sessionCookie(ctx, admin),
      owner,
      ownerCookie,
      other,
      r1,
      r2,
      r1Cookie: await sessionCookie(ctx, r1),
      childId,
      list1: await listWithEntries(family, owner.profileId, recipients, ownerCookie),
      list2: await listWithEntries(family, owner.profileId, recipients, ownerCookie),
      otherList: await listWithEntries(
        family,
        other.profileId,
        recipients,
        await sessionCookie(ctx, other),
      ),
      childList: await listWithEntries(family, childId, recipients, ownerCookie, childId),
    };
    for (const { profileId } of [owner, other, r1, r2]) {
      await setFeedMark(ctx, { family, profileId });
    }
    // Четыре вишлиста × два получателя × три вида.
    expect(await feedRows(ctx)).toHaveLength(24);

    return s;
  }

  async function markedProfiles(): Promise<string[]> {
    const rows = await ctx.db
      .select({ profileId: feedMark.recipientProfileId })
      .from(feedMark)
      .orderBy(asc(feedMark.recipientProfileId));

    return rows.map(({ profileId }) => profileId);
  }

  const ids = (...users: TestUser[]) => users.map(({ profileId }) => profileId).sort();

  // Удаление убирает из `feed_entry` ровно строки `gone`; прочие не изменились, новых нет.
  async function expectOnlyGone(
    gone: (row: TestFeedEntry) => boolean,
    remove: () => Promise<unknown>,
  ): Promise<void> {
    const before = await feedRows(ctx);
    expect(before.some(gone), 'удалять есть что').toBe(true);
    const key = ({ entryId, wishlistId, wishId }: TestFeedEntry) =>
      `${entryId} ${wishlistId} ${wishId}`;
    const sorted = (rows: TestFeedEntry[]) => rows.toSorted((a, b) => (key(a) < key(b) ? -1 : 1));

    await remove();

    expect(sorted(await feedRows(ctx))).toEqual(sorted(before.filter((row) => !gone(row))));
  }

  // Вишлисты записей ленты Б — в той же сессии.
  async function listsInFeed(s: Setup): Promise<string[]> {
    const entries = await feedEntries(ctx, s.r1Cookie);
    return [...new Set(entries.flatMap(({ wishlists }) => wishlists.map(({ id }) => id)))].sort();
  }

  const listIds = (...lists: TestWishlist[]) => lists.map(({ id }) => id).sort();

  it('F14 T044 US2.5, FR-012, SC-004, N-SEC-06: L-13 → на следующем запросе той же сессии записей вишлиста нет, записи об отзыве нет, остальная лента прежняя; строки В целы', async () => {
    const s = await setup();
    const before = await feedEntries(ctx, s.r1Cookie);

    await expectOnlyGone(
      (row) => row.wishlistId === s.list1.id && row.recipientProfileId === s.r1.profileId,
      () => expectStatus(closeTo(ctx, s.ownerCookie, s.list1.id, s.r1.profileId), 204),
    );

    // Сравнение с прежней лентой целиком: запись об отзыве была бы лишней.
    expect(await feedEntries(ctx, s.r1Cookie)).toEqual(
      before.filter(({ wishlists }) => wishlists[0]?.id !== s.list1.id),
    );
    expect(await listsInFeed(s)).toEqual(listIds(s.list2, s.otherList, s.childList));
    expect(await markedProfiles()).toEqual(ids(s.owner, s.other, s.r1, s.r2));
  });

  it('F14 T044 US2.6, FR-011, D-28: доступ отозван и открыт снова через L-12 → прежние записи о желаниях не возвращаются', async () => {
    const s = await setup();
    await expectStatus(closeTo(ctx, s.ownerCookie, s.list1.id, s.r1.profileId), 204);

    await expectStatus(openTo(ctx, s.ownerCookie, s.list1.id, [s.r1.profileId]), 204);

    const reopened = (await feedEntries(ctx, s.r1Cookie)).filter(
      ({ type, wishlists }) =>
        type !== 'wishlist_opened' && wishlists.some(({ id }) => id === s.list1.id),
    );
    expect(reopened).toEqual([]);
    expect(
      (await feedRows(ctx, s.r1.profileId)).filter(({ wishlistId }) => wishlistId === s.list1.id),
    ).toEqual([]);
  });

  it('F14 T044 US2.7, FR-013, D-29: L-5 → строк вишлиста нет ни у Б, ни у В; строки других вишлистов целы', async () => {
    const s = await setup();

    await expectOnlyGone(
      ({ wishlistId }) => wishlistId === s.list1.id,
      () => expectStatus(deleteWishlist(ctx, s.ownerCookie, s.list1.id), 204),
    );

    expect(await listsInFeed(s)).toEqual(listIds(s.list2, s.otherList, s.childList));
  });

  it('F14 T044 US2.7, FR-013, D-29, N-PRV-06: E-12 владельца → строк его вишлистов и его feed_mark нет; строки других владельцев и чужие отметки целы', async () => {
    const s = await setup();

    await expectOnlyGone(
      ({ wishlistId }) => wishlistId === s.otherList.id,
      () => expectStatus(removeMember(ctx, s.other.profileId, { cookie: s.adminCookie }), 204),
    );

    expect(await listsInFeed(s)).toEqual(listIds(s.list1, s.list2, s.childList));
    expect(await markedProfiles()).toEqual(ids(s.owner, s.r1, s.r2));
  });

  it('F14 T044 FR-013, D-29, N-PRV-06: E-12 получателя → его строк и его feed_mark нет; строки и отметка второго получателя целы', async () => {
    const s = await setup();

    await expectOnlyGone(
      ({ recipientProfileId }) => recipientProfileId === s.r1.profileId,
      () => expectStatus(removeMember(ctx, s.r1.profileId, { cookie: s.adminCookie }), 204),
    );

    expect(await markedProfiles()).toEqual(ids(s.owner, s.other, s.r2));
  });

  it('F14 T044 FR-013, D-24, D-29: CH-5 → строк вишлистов ребёнка нет; строки вишлистов управляющего и отметки целы', async () => {
    const s = await setup();

    await expectOnlyGone(
      ({ wishlistId }) => wishlistId === s.childList.id,
      () =>
        expectStatus(
          send(ctx, 'DELETE', `/api/family/children/${s.childId}`, undefined, {
            cookie: s.adminCookie,
          }),
          204,
        ),
    );

    expect(await listsInFeed(s)).toEqual(listIds(s.list1, s.list2, s.otherList));
    expect(await markedProfiles()).toEqual(ids(s.owner, s.other, s.r1, s.r2));
  });
});
