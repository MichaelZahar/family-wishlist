import { FEED_PAGE_SIZE } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
  type TestWish,
} from '../../test/factories.js';
import {
  expectStatus,
  feedCount,
  feedPage,
  feedRows,
  HOUR_MS,
  longAgo,
  markOf,
  markViewed,
  openFeed,
  requestFeed,
  updateWish,
} from '../../test/feed-requests.js';

// F14 T045, T059 · изоляция семей для FD-1…FD-3. Источник: specs/009-updates-feed/tasks.md T045, T059; spec.md US2
// (сценарий 8), FR-014, SC-003; contracts/api.md, «Изоляция»; research.md R-8; N-SEC-02, AC-10, D-01.
// Параметров пути у FD-1 нет: `ISOLATION_COVERED_ROUTES` её не содержит. Доступ открыт 100 дней назад.
// Данные вымышленные (C14).

const HALF_HOUR_MS = HOUR_MS / 2;

describe('F14 T045 FD-1: данные другой семьи недоступны (US2.8, N-SEC-02)', () => {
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

  // Семья с вишлистом, открытым получателю, и записями «изменена цена» с заданным временем.
  async function familyWithEntries(name: string, times: Date[]) {
    const { family, admin: owner } = await createFamily(ctx, {
      familyName: name,
      admin: { displayName: `Владелец ${name}` },
    });
    const recipient = await addMember(ctx, family);
    const { profileId } = recipient;
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      title: `Вишлист ${name}`,
    });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId, createdAt: longAgo() });
    const wishes: TestWish[] = [];
    const entryIds: string[] = [];
    for (const [index, occurredAt] of times.entries()) {
      const wish = await createWish(ctx, {
        family,
        profileId: owner.profileId,
        title: `Желание ${name} ${String(index)}`,
      });
      await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
      const { entryId } = await createFeedEntry(ctx, {
        family,
        wishlistId: list.id,
        wishId: wish.id,
        profileId,
        occurredAt,
      });
      wishes.push(wish);
      entryIds.push(entryId);
    }
    const viewedAt = new Date(times[0]!.getTime() - HOUR_MS);
    await setFeedMark(ctx, { family, profileId, viewedAt });

    return {
      family,
      recipient,
      owner,
      list,
      wishes,
      entryIds,
      viewedAt,
      ownerCookie: await sessionCookie(ctx, owner),
      cookie: await sessionCookie(ctx, recipient),
    };
  }

  type Seeded = Awaited<ReturnType<typeof familyWithEntries>>;

  function expectNothingOf(body: string, foreign: Seeded): void {
    for (const value of [
      foreign.owner.displayName,
      foreign.list.id,
      foreign.list.title,
      ...foreign.entryIds,
      ...foreign.wishes.flatMap(({ id, title }) => [id, title]),
    ]) {
      expect(body).not.toContain(value);
    }
  }

  it('F14 T045 US2.8, FR-014, SC-003, AC-10: у обеих семей есть записи → каждый получатель видит только свои записи и свою отметку', async () => {
    const now = Date.now();
    const a = await familyWithEntries('Альфа', [new Date(now - HOUR_MS), new Date(now - 1_000)]);
    const b = await familyWithEntries('Бета', [new Date(now - HALF_HOUR_MS)]);

    for (const [own, foreign] of [
      [a, b],
      [b, a],
    ] as const) {
      const response = await requestFeed(ctx, own.cookie);
      const page = await feedPage(ctx, own.cookie);

      expect(response.statusCode).toBe(200);
      expectNothingOf(response.body, foreign);
      expect(page.entries.map(({ id }) => id)).toEqual(own.entryIds.toReversed());
      expect(page.viewedAt).toBe(own.viewedAt.toISOString());
    }
  });

  it('F14 T045 US2.8, R-8, N-SEC-02: курсор ленты семьи А у получателя семьи Б → только записи Б старше места курсора, данных А нет; у получателя А по нему есть продолжение', async () => {
    const newest = Date.now() - 3 * HOUR_MS;
    const a = await familyWithEntries(
      'Альфа',
      Array.from({ length: FEED_PAGE_SIZE + 1 }, (_, index) => new Date(newest - index * 1_000)),
    );
    const b = await familyWithEntries('Бета', [
      new Date(newest + HALF_HOUR_MS),
      new Date(newest - HOUR_MS),
    ]);
    const { nextCursor } = await feedPage(ctx, a.cookie);
    expect(nextCursor).not.toBeNull();
    // Контроль: дальше по курсору у семьи А есть запись, и Б её не получает.
    expect((await feedPage(ctx, a.cookie, nextCursor!)).entries.map(({ id }) => id)).toEqual([
      a.entryIds.at(-1),
    ]);

    const response = await requestFeed(ctx, b.cookie, nextCursor!);

    expect(response.statusCode).toBe(200);
    expectNothingOf(response.body, a);
    const page = await feedPage(ctx, b.cookie, nextCursor!);
    expect(page.entries.map(({ id }) => id)).toEqual([b.entryIds[1]]);
    expect(page.nextCursor).toBeNull();
    expect(page.viewedAt).toBe(b.viewedAt.toISOString());
  });

  it('F14 T045 FR-014, D-01: правка желания в семье А → запись только у получателя А, строки и лента семьи Б прежние', async () => {
    const at = new Date(Date.now() - HOUR_MS);
    const a = await familyWithEntries('Альфа', [at]);
    const b = await familyWithEntries('Бета', [at]);
    const before = {
      rows: (await feedRows(ctx)).filter(({ wishlistId }) => wishlistId === b.list.id),
      entries: (await feedPage(ctx, b.cookie)).entries,
    };

    await expectStatus(
      updateWish(ctx, a.ownerCookie, a.wishes[0]!, { description: 'Твёрдая' }),
      200,
    );

    expect((await feedPage(ctx, a.cookie)).entries).toMatchObject([
      { changedFields: ['description', 'price'] },
    ]);
    const rows = await feedRows(ctx);
    expect(rows).toHaveLength(2);
    expect(rows.filter(({ wishlistId }) => wishlistId === b.list.id)).toEqual(before.rows);
    expect((await feedPage(ctx, b.cookie)).entries).toEqual(before.entries);
  });

  it('F14 T059 FD-2 FR-014, SC-003, N-SEC-02, AC-10: у семей разное число новых записей → каждый получает своё; правка в семье А счётчик Б не меняет', async () => {
    const now = Date.now();
    const a = await familyWithEntries('Альфа', [
      new Date(now - 3 * HOUR_MS),
      new Date(now - 2 * HOUR_MS),
    ]);
    const b = await familyWithEntries('Бета', [new Date(now - HOUR_MS)]);
    expect([await feedCount(ctx, a.cookie), await feedCount(ctx, b.cookie)]).toEqual([2, 1]);

    const changed = await createWish(ctx, { family: a.family, profileId: a.owner.profileId });
    await addToWishlist(ctx, { wishlistId: a.list.id, wishId: changed.id, familyId: a.family.id });
    await expectStatus(updateWish(ctx, a.ownerCookie, changed, { description: 'Твёрдая' }), 200);

    expect([await feedCount(ctx, a.cookie), await feedCount(ctx, b.cookie)]).toEqual([3, 1]);
  });

  it('F14 T059 FD-3 FR-014, N-SEC-02, AC-10: получатель А открыл ленту, в том числе с профилем и семьёй Б в теле → счётчик и отметка Б прежние', async () => {
    const at = new Date(Date.now() - HOUR_MS);
    const a = await familyWithEntries('Альфа', [at]);
    const b = await familyWithEntries('Бета', [at]);

    const { asOf } = await openFeed(ctx, a.cookie);
    await expectStatus(
      markViewed(ctx, a.cookie, {
        asOf,
        profileId: b.recipient.profileId,
        recipientProfileId: b.recipient.profileId,
        familyId: b.family.id,
      }),
      204,
    );

    expect(await markOf(ctx, a.recipient.profileId)).toEqual(new Date(asOf!));
    expect(await markOf(ctx, b.recipient.profileId)).toEqual(b.viewedAt);
    expect([await feedCount(ctx, a.cookie), await feedCount(ctx, b.cookie)]).toEqual([0, 1]);
  });
});
