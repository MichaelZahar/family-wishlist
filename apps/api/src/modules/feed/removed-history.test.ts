import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
  shareWishlist,
  type TestFeedEntry,
  type TestUser,
  type TestWishlist,
} from '../../test/factories.js';
import {
  deleteWish,
  excludeWish,
  expectStatus,
  feedRows,
  HOUR_MS,
  longAgo,
} from '../../test/feed-requests.js';

// F14 T055-5 · исчезновение желания с долгой историей. Источник: specs/009-updates-feed/tasks.md T055-5;
// research.md SR-5, R-3 («Исчезновение читает только нужное»), R-7; FR-007, FR-033, FR-037. Прочитанное
// операцией проверяется по строкам, которые вернул Postgres, а не по тексту SQL.
// Данные вымышленные (C14).

const HISTORY = 40;
const TITLE = 'Атлас мира';
const FROZEN_TITLE = 'Прежнее название';

describe('F14 T055-5: W-5 и L-8 при долгой истории желания (SR-5, R-3, R-7)', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Желание в вишлистах 1 и 2, оба открыты Б и В. У каждой пары «получатель, вишлист» — HISTORY правок
  // от 1 часа до 40 суток назад, «добавлено» 25 часов назад и зафиксированная запись. «Добавлено» час
  // назад — у Б в обоих вишлистах, у В только в вишлисте 1.
  async function setup() {
    const { family, admin: owner } = await createFamily(ctx);
    const [b, c] = [await addMember(ctx, family), await addMember(ctx, family)];
    const { profileId } = owner;
    const wish = await createWish(ctx, { family, profileId, title: TITLE });
    const neighbour = await createWish(ctx, { family, profileId });
    const lists: TestWishlist[] = [];
    for (let index = 0; index < 2; index += 1) {
      const list = await createWishlist(ctx, { family, profileId });
      for (const { id } of [wish, neighbour]) {
        await addToWishlist(ctx, { wishlistId: list.id, wishId: id, familyId: family.id });
      }
      lists.push(list);
    }
    const [list1, list2] = lists as [TestWishlist, TestWishlist];
    const ago = (ms: number) => new Date(Date.now() - ms);
    const fresh: string[] = [];

    for (const recipient of [b, c]) {
      for (const list of lists) {
        const row = { family, wishlistId: list.id, profileId: recipient.profileId };
        await shareWishlist(ctx, { ...row, createdAt: longAgo() });
        for (let index = 0; index < HISTORY; index += 1) {
          const createdAt = ago(HOUR_MS + index * 24 * HOUR_MS);
          await createFeedEntry(ctx, { ...row, wishId: wish.id, createdAt });
        }
        const added = { ...row, wishId: wish.id, type: 'wish_added' as const };
        await createFeedEntry(ctx, { ...added, createdAt: ago(25 * HOUR_MS) });
        await createFeedEntry(ctx, {
          ...row,
          wishId: wish.id,
          createdAt: ago(50 * HOUR_MS),
          wishTitle: FROZEN_TITLE,
        });
        // Другое желание: его «добавлено» моложе 24 часов остаётся.
        await createFeedEntry(ctx, {
          ...added,
          wishId: neighbour.id,
          createdAt: ago(HOUR_MS),
        });
        if (recipient === b || list === list1) {
          const { entryId } = await createFeedEntry(ctx, { ...added, createdAt: ago(HOUR_MS) });
          fresh.push(entryId);
        }
      }
    }

    return { b, c, wish, list1, list2, fresh, cookie: await sessionCookie(ctx, owner) };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  const ROUTES: [string, (s: Setup) => ReturnType<typeof deleteWish>, (s: Setup) => string[]][] = [
    ['W-5', (s) => deleteWish(ctx, s.cookie, s.wish.id), (s) => [s.list1.id, s.list2.id]],
    ['L-8', (s) => excludeWish(ctx, s.cookie, s.list2.id, s.wish.id), (s) => [s.list2.id]],
  ];

  const byKey = (rows: TestFeedEntry[]) =>
    rows.toSorted((a, b) => (a.entryId < b.entryId ? -1 : 1));

  it.each(ROUTES)(
    'F14 T055-5 SR-5, R-7, FR-007, FR-033: %s → удалено только «добавлено» моложе 24 часов, прочие живые строки зафиксированы с названием, остальные прежние; «больше нет» — одна запись у В, у Б её нет',
    async (_route, run, listsOf) => {
      const s = await setup();
      const affected = listsOf(s);
      const before = await feedRows(ctx);
      const isLive = (row: TestFeedEntry) =>
        row.liveWishId === s.wish.id && affected.includes(row.wishlistId);
      const isGone = (row: TestFeedEntry) => isLive(row) && s.fresh.includes(row.entryId);

      await expectStatus(run(s), 204);

      const after = await feedRows(ctx);
      const isRemoved = ({ type }: TestFeedEntry) => type === 'wish_removed';
      // У В «добавлено» моложе 24 часов есть только в вишлисте 1: запись — о вишлисте 2.
      const removed = after.filter(isRemoved);
      expect(removed).toMatchObject([
        {
          recipientProfileId: s.c.profileId,
          wishlistId: s.list2.id,
          wishId: s.wish.id,
          wishTitle: TITLE,
        },
      ]);
      const frozenAt = removed[0]!.occurredAt;
      const expected = before
        .filter((row) => !isGone(row))
        .map((row) =>
          isLive(row)
            ? { ...row, liveWishId: null, wishTitle: TITLE, titleFrozenAt: frozenAt }
            : row,
        );
      expect(byKey(after.filter((row) => !isRemoved(row)))).toEqual(byKey(expected));
    },
  );

  it.each(ROUTES)(
    'F14 T055-5 SR-5, R-3: %s — запросы операции возвращают из истории только «добавлено» моложе 24 часов',
    async (_route, run) => {
      const s = await setup();
      const history = (await feedRows(ctx))
        .map(({ entryId }) => entryId)
        .filter((entryId) => !s.fresh.includes(entryId));
      const query = vi.spyOn(pg.Client.prototype, 'query');

      await expectStatus(run(s), 204);

      const results = await Promise.all(query.mock.results.map(({ value }) => value as unknown));
      query.mockRestore();
      const returned = JSON.stringify(
        results.map((result) => (result as { rows?: unknown[] } | undefined)?.rows ?? []),
      );
      // Контроль: перехват видит строки ленты.
      expect(s.fresh.filter((entryId) => returned.includes(entryId)).length).toBeGreaterThan(0);
      expect(
        history.filter((entryId) => returned.includes(entryId)).length,
        'строк истории прочитано в память',
      ).toBe(0);
    },
  );

  it('F14 T055-5 FR-037: W-5, у получателя нет «добавлено» моложе 24 часов → одна запись «больше нет» об обоих вишлистах', async () => {
    const s = await setup();
    const { b, c } = s;
    // «Добавлено» Б и В в прошлом: окно 24 часов закончилось.
    await ctx.db.$client.query(
      `UPDATE feed_entry SET created_at = created_at - interval '24 hours'
        WHERE type = 'wish_added' AND wish_id = $1`,
      [s.wish.id],
    );

    await expectStatus(deleteWish(ctx, s.cookie, s.wish.id), 204);

    for (const { profileId } of [b, c] satisfies Pick<TestUser, 'profileId'>[]) {
      const removed = (await feedRows(ctx, profileId)).filter(
        ({ type }) => type === 'wish_removed',
      );
      expect(new Set(removed.map(({ entryId }) => entryId)).size).toBe(1);
      expect(removed.map(({ wishlistId }) => wishlistId).sort()).toEqual(
        [s.list1.id, s.list2.id].sort(),
      );
    }
  });
});
