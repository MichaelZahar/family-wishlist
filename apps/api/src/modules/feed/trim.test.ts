import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import { countRows, fillFeed, withDeleteProbe } from '../../test/feed-cleanup.js';
import { createMaintainedApp, type MaintainedApp } from '../../test/feed-maintenance.js';
import {
  addWishes,
  excludeWish,
  expectStatus,
  feedCount,
  feedEntries,
  feedRows,
  HOUR_MS,
  longAgo,
  newEntries,
  updateWish,
} from '../../test/feed-requests.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import { pauseTransaction, type TxGate } from '../../test/tx-gate.js';
import { trimRecipientFeed } from './purge.js';

// F14 T083 · предел строк на получателя. Источник: specs/009-updates-feed/tasks.md T083; spec.md US6
// (сценарий 4), Edge Cases, FR-029, FR-041, SC-006; research.md R-11 («Предел», N-9), RK-3;
// data-model.md I-7, I-8. Предел в тестах мал: последний аргумент `trimRecipientFeed`. Очередь очистки
// продукта с пределом по умолчанию эти наборы не трогает. Пауз по времени нет. Данные вымышленные (C14).

const TIMEOUT_MS = 60_000;
const DEFAULT_LIMIT = 20_000;
const BATCH_MAX = 1_100;

describe('F14 T083: предел строк на получателя (R-11)', () => {
  let ctx: MaintainedApp;
  let gate: TxGate | undefined;
  let holder: pg.Client | undefined;
  let started: Promise<unknown>[] = [];

  beforeAll(async () => {
    ctx = await createMaintainedApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(async () => {
    gate?.restore();
    gate = undefined;
    await holder?.end();
    holder = undefined;
    await Promise.allSettled(started);
    started = [];
    await ctx.maintenance.idle();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function start<T>(pending: Promise<T>): Promise<T> {
    started.push(pending);
    return pending;
  }

  // Время записи: чем больше `age`, тем старше.
  const at = (age: number) => new Date(Date.now() - 48 * HOUR_MS - age * HOUR_MS);

  async function setup() {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const recipient = await addMember(ctx, family);
    const lists: TestWishlist[] = [];
    for (let index = 0; index < 3; index += 1) {
      lists.push(await createWishlist(ctx, { family, profileId: owner.profileId }));
    }
    const openAll = async ({ profileId }: TestUser) => {
      for (const { id } of lists) {
        await shareWishlist(ctx, { family, wishlistId: id, profileId, createdAt: longAgo() });
      }
    };
    await openAll(recipient);

    // Желание давно в первых `count` вишлистах.
    async function wishIn(count: number): Promise<TestWish> {
      const wish = await createWish(ctx, { family, profileId: owner.profileId });
      for (const { id } of lists.slice(0, count)) {
        await addToWishlist(ctx, { wishlistId: id, wishId: wish.id, familyId: family.id });
      }
      return wish;
    }

    // «Изменена цена» о желании в первых `count` вишлистах.
    async function updated(
      time: Date,
      { count = 1, user = recipient, id }: { count?: number; user?: TestUser; id?: string } = {},
    ): Promise<{ id: string; wish: TestWish }> {
      const entryId = id ?? randomUUID();
      const wish = await wishIn(count);
      for (const { id: wishlistId } of lists.slice(0, count)) {
        await createFeedEntry(ctx, {
          family,
          wishlistId,
          wishId: wish.id,
          profileId: user.profileId,
          entryId,
          occurredAt: time,
        });
      }
      return { id: entryId, wish };
    }

    // «Добавлено `count` желаний».
    async function added(time: Date, count: number): Promise<string> {
      const entryId = randomUUID();
      for (let position = 1; position <= count; position += 1) {
        const wish = await wishIn(1);
        await createFeedEntry(ctx, {
          family,
          wishlistId: lists[0]!.id,
          wishId: wish.id,
          profileId: recipient.profileId,
          type: 'wish_added',
          entryId,
          occurredAt: time,
          position,
        });
      }
      return entryId;
    }

    const target = { familyId: family.id, profileId: recipient.profileId };

    return {
      family,
      owner,
      recipient,
      lists,
      target,
      openAll,
      wishIn,
      updated,
      added,
      ownerCookie: await sessionCookie(ctx, owner),
      cookie: await sessionCookie(ctx, recipient),
      trim: (limit?: number) =>
        limit === undefined
          ? trimRecipientFeed(ctx.cleanupDb, target)
          : trimRecipientFeed(ctx.cleanupDb, target, limit),
    };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  // Число строк по записям получателя.
  async function sizes(user: Pick<TestUser, 'profileId'>): Promise<Record<string, number>> {
    const rows = Map.groupBy(await feedRows(ctx, user.profileId), ({ entryId }) => entryId);
    return Object.fromEntries([...rows].map(([id, group]) => [id, group.length]));
  }

  async function holdRow(entryId: string, wishlistId: string): Promise<void> {
    holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await holder.connect();
    await holder.query('BEGIN');
    const { rowCount } = await holder.query(
      'SELECT 1 FROM feed_entry WHERE entry_id = $1 AND wishlist_id = $2 FOR UPDATE',
      [entryId, wishlistId],
    );
    expect(rowCount, 'строка держателя').toBe(1);
  }

  describe('что удаляется', () => {
    it('F14 T083 FR-041, I-7: ровно предел → ничего не удалено; ещё одна строка → удалена самая старая запись целиком', async () => {
      const s = await setup();
      const oldest = await s.updated(at(9), { count: 2 });
      const middle = await s.updated(at(5), { count: 2 });
      expect(await s.trim(4)).toBe(0);
      expect(await sizes(s.recipient)).toEqual({ [oldest.id]: 2, [middle.id]: 2 });

      const newest = await s.updated(at(1));

      expect(await s.trim(4)).toBe(2);
      expect(await sizes(s.recipient)).toEqual({ [middle.id]: 2, [newest.id]: 1 });
    });

    it.each<[string, (s: Setup) => Promise<string>, number]>([
      ['из 12 желаний', (s) => s.added(at(5), 12), 12],
      ['из 3 вишлистов', async (s) => (await s.updated(at(5), { count: 3 })).id, 3],
    ])(
      'F14 T083 I-8, FR-041: граница внутри записи %s → удалена она вся и всё, что старше, даже если поместилось бы',
      async (_title, create, size) => {
        const s = await setup();
        const newer = [await s.updated(at(1)), await s.updated(at(2))];
        const boundary = await create(s);
        await s.updated(at(9));
        expect((await sizes(s.recipient))[boundary]).toBe(size);

        // Помещаются две новые записи и все строки пограничной, кроме одной.
        expect(await s.trim(2 + size - 1)).toBe(size + 1);

        expect(await sizes(s.recipient)).toEqual(
          Object.fromEntries(newer.map(({ id }) => [id, 1])),
        );
      },
    );

    it('F14 T083 R-11: порядок — как в FD-1: время записи — самое позднее из её строк, при равенстве — больший id новее', async () => {
      const s = await setup();
      const low = '10000000-0000-4000-8000-000000000000';
      const high = 'f0000000-0000-4000-8000-000000000000';
      const same = at(3);
      await s.updated(same, { id: low });
      await s.updated(same, { id: high });
      // Одна строка старше всех, другая — новее всех.
      const mixed = await s.updated(at(9));
      await addToWishlist(ctx, {
        wishlistId: s.lists[1]!.id,
        wishId: mixed.wish.id,
        familyId: s.family.id,
      });
      await createFeedEntry(ctx, {
        family: s.family,
        wishlistId: s.lists[1]!.id,
        wishId: mixed.wish.id,
        profileId: s.recipient.profileId,
        entryId: mixed.id,
        occurredAt: at(1),
      });

      expect(await s.trim(3)).toBe(1);

      expect(await sizes(s.recipient)).toEqual({ [mixed.id]: 2, [high]: 1 });
    });

    it('F14 T083 FR-041, C5: другой получатель, другая семья и открытия не затронуты', async () => {
      const [s, foreign] = [await setup(), await setup()];
      const other = await addMember(ctx, s.family);
      await s.openAll(other);
      const opened = await createWishlist(ctx, {
        family: s.family,
        profileId: s.owner.profileId,
      });
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: opened.id,
        profileId: s.recipient.profileId,
        // Старше всех записей о желаниях.
        createdAt: at(20),
      });
      const own: string[] = [];
      for (const age of [1, 2, 3]) {
        own.push((await s.updated(at(age))).id);
        await s.updated(at(age), { user: other });
        await foreign.updated(at(age));
      }
      const untouched = async () => [await sizes(other), await sizes(foreign.recipient)];
      const before = await untouched();

      expect(await s.trim(1)).toBe(2);

      expect(await sizes(s.recipient)).toEqual({ [own[0]!]: 1 });
      expect(await untouched()).toEqual(before);
      expect((await feedEntries(ctx, s.cookie)).map(({ id }) => id)).toEqual([own[0], opened.id]);
      // Семья и получатель проверяются вместе.
      expect(
        await trimRecipientFeed(ctx.cleanupDb, { ...foreign.target, familyId: s.family.id }, 1),
      ).toBe(0);
      expect(await untouched()).toEqual(before);
    });

    it('F14 T083 FR-029, SC-006, Edge Cases: непросмотренная удалённая запись уходит из счётчика; FD-2 равен числу новых записей FD-1 до и после', async () => {
      const s = await setup();
      for (const age of [1, 2, 3, 4, 5]) await s.updated(at(age), { count: 2 });
      // Просмотрена только самая старая.
      await setFeedMark(ctx, {
        family: s.family,
        profileId: s.recipient.profileId,
        viewedAt: at(4.5),
      });
      const counts = async () => [
        await feedCount(ctx, s.cookie),
        (await newEntries(ctx, s.cookie)).length,
      ];
      expect(await counts()).toEqual([4, 4]);

      expect(await s.trim(8)).toBe(2);
      expect(await counts()).toEqual([4, 4]);

      expect(await s.trim(4)).toBe(4);
      expect(await counts()).toEqual([2, 2]);
    });

    it(
      'F14 T083 R-11: 2 500 лишних строк удаляет один запуск пачками около 1 000 — отдельные транзакции со statement_timeout 5 с',
      async () => {
        const s = await setup();
        const wish = await s.wishIn(1);
        await fillFeed(ctx, {
          ...s,
          lists: s.lists.slice(0, 1),
          wishId: wish.id,
          entries: 2_510,
          newestAt: at(1),
        });

        const { result, batches } = await withDeleteProbe(ctx.db, () => s.trim(10));

        expect(result).toBe(2_500);
        expect(await countRows(ctx, s.recipient.profileId)).toBe(10);
        expect(batches.length).toBeGreaterThanOrEqual(3);
        expect(Math.max(...batches.map(({ rows }) => rows))).toBeLessThanOrEqual(BATCH_MAX);
        expect(new Set(batches.map(({ statementTimeout }) => statementTimeout))).toEqual(
          new Set(['5s']),
        );
      },
      TIMEOUT_MS,
    );
  });

  describe('одновременно с изменениями (I-8, N-9)', () => {
    // Самая старая запись — о желании в двух вишлистах, начата 2 часа назад; предел 1 её не вмещает.
    async function extendable() {
      const s = await setup();
      const oldest = await s.updated(new Date(Date.now() - 2 * HOUR_MS), { count: 2 });
      const newer = await s.updated(new Date(Date.now() - HOUR_MS));

      return { s, oldest, newer };
    }

    const extend = (s: Setup, wish: TestWish) =>
      updateWish(ctx, s.ownerCookie, wish, { description: 'Твёрдая' });

    it('F14 T083 I-8, R-11: W-4 дополнила запись и стоит перед COMMIT → очистка её пропускает без ожидания; после COMMIT запись цела и новее, лишняя — другая', async () => {
      const { s, oldest, newer } = await extendable();
      gate = pauseTransaction(ctx.db, { at: 'commit', match: /insert into "feed_entry"/i });
      const update = start(extend(s, oldest.wish));
      await gate.paused;

      expect(await s.trim(2)).toBe(0);
      gate.release();
      await expectStatus(update, 200);
      await ctx.maintenance.idle();

      expect(await sizes(s.recipient)).toEqual({ [oldest.id]: 2, [newer.id]: 1 });
      expect(await s.trim(2)).toBe(1);
      expect(await sizes(s.recipient)).toEqual({ [oldest.id]: 2 });
    });

    it('F14 T083 I-8, R-11: W-4 добавила в запись строку третьего вишлиста, пока очистка шла к блокировке → запись не удалена частично', async () => {
      const { s, oldest, newer } = await extendable();
      await addToWishlist(ctx, {
        wishlistId: s.lists[2]!.id,
        wishId: oldest.wish.id,
        familyId: s.family.id,
      });
      gate = pauseTransaction(ctx.cleanupDb, { at: 'first-query', match: /for update/i });
      const trimming = start(s.trim(2));
      await gate.paused;

      // У W-4 своя очистка того же пула: пауза одна, её запросы идут без остановки.
      await expectStatus(extend(s, oldest.wish), 200);
      gate.release();
      await trimming;
      await ctx.maintenance.idle();

      const left = await sizes(s.recipient);
      expect(left[oldest.id], 'дополненная запись — самая новая').toBe(3);
      expect([undefined, 1]).toContain(left[newer.id]);
    });

    it('F14 T083 I-8, FR-031, SC-007: очистка удалила запись и стоит перед COMMIT, W-4 ждёт её → 200, правка — новая запись обо всех вишлистах', async () => {
      const { s, oldest, newer } = await extendable();
      gate = pauseTransaction(ctx.cleanupDb, { at: 'commit', match: /delete from "?feed_entry/i });
      const trimming = start(s.trim(1));
      const client = await gate.client;

      const update = start(extend(s, oldest.wish));
      await waitUntilBlockedBy(ctx, client);
      gate.release();

      expect(await trimming).toBe(2);
      await expectStatus(update, 200);
      const { [newer.id]: kept, ...created } = await sizes(s.recipient);
      expect(kept).toBe(1);
      expect(Object.values(created)).toEqual([2]);
      expect(created[oldest.id]).toBeUndefined();
    });

    it('F14 T083 N-9, I-8: одну строку лишней записи держит другая транзакция → запуск завершается, запись цела, прочие лишние удалены; следующий запуск её удаляет', async () => {
      const s = await setup();
      const newest = await s.updated(at(1));
      const busy = await s.updated(at(5), { count: 3 });
      await s.updated(at(9), { count: 2 });
      await holdRow(busy.id, s.lists[1]!.id);

      expect(await s.trim(1)).toBe(2);
      expect(await sizes(s.recipient)).toEqual({ [newest.id]: 1, [busy.id]: 3 });

      await holder!.query('ROLLBACK');
      expect(await s.trim(1)).toBe(3);
      expect(await sizes(s.recipient)).toEqual({ [newest.id]: 1 });
    });
  });

  it.each<[string, (s: Setup, wish: TestWish) => Promise<unknown>, string]>([
    [
      'W-4 → «изменено»',
      (s, wish) =>
        expectStatus(updateWish(ctx, s.ownerCookie, wish, { description: 'Твёрдая' }), 200),
      'wish_updated',
    ],
    [
      'L-8 → «больше нет»',
      (s, wish) => expectStatus(excludeWish(ctx, s.ownerCookie, s.lists[0]!.id, wish.id), 204),
      'wish_removed',
    ],
  ])(
    'F14 T083 Edge Cases, FR-034, R-11: «добавлено» моложе 24 часов удалено по пределу → желание как давно добавленное: %s',
    async (_title, change, type) => {
      const s = await setup();
      const wish = await s.wishIn(0);
      await expectStatus(addWishes(ctx, s.ownerCookie, s.lists[0]!.id, [wish.id]), 204);
      await ctx.maintenance.idle();
      expect(await s.trim(0)).toBe(1);
      expect(await feedEntries(ctx, s.cookie)).toEqual([]);

      await change(s, wish);

      expect((await feedEntries(ctx, s.cookie)).map((entry) => entry.type)).toEqual([type]);
    },
  );

  describe('предел по умолчанию', () => {
    it(
      'F14 T083 FR-041, I-7, Edge Cases: 20 000 строк — в пределах; 20 001-я → удалена одна самая старая',
      async () => {
        const s = await setup();
        const wish = await s.wishIn(1);
        const options = { ...s, lists: s.lists.slice(0, 1), wishId: wish.id };
        await fillFeed(ctx, { ...options, entries: DEFAULT_LIMIT, newestAt: at(1) });
        expect(await s.trim()).toBe(0);

        const oldest = await s.updated(at(9));

        expect(await s.trim()).toBe(1);
        expect(await countRows(ctx, s.recipient.profileId)).toBe(DEFAULT_LIMIT);
        const { rows } = await ctx.db.execute(
          sql`SELECT 1 FROM feed_entry WHERE entry_id = ${oldest.id}`,
        );
        expect(rows).toEqual([]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T083 US6.4, FR-029, FR-041, SC-006, AC-23: у Б 20 000 строк, L-7 добавляет 12 желаний → запись о 12 есть, самые старые удалены целиком, строк не больше 20 000, счётчик равен числу оставшихся записей',
      async () => {
        const s = await setup();
        const wish = await s.wishIn(3);
        const entries = 6_666;
        // Самая старая запись — одна строка, над ней 6 666 записей по три, новее всех ещё одна строка:
        // всего 20 000.
        await fillFeed(ctx, { ...s, wishId: wish.id, entries, newestAt: at(1) });
        await s.updated(at(9));
        await s.updated(at(0));
        expect(await countRows(ctx, s.recipient.profileId)).toBe(DEFAULT_LIMIT);
        expect(await feedCount(ctx, s.cookie)).toBe(entries + 2);
        const added: TestWish[] = [];
        for (let index = 0; index < 12; index += 1) added.push(await s.wishIn(0));

        await expectStatus(
          addWishes(
            ctx,
            s.ownerCookie,
            s.lists[0]!.id,
            added.map(({ id }) => id),
          ),
          204,
        );
        await ctx.maintenance.idle();

        const [first] = await feedEntries(ctx, s.cookie);
        expect(first).toMatchObject({ type: 'wish_added', wishCount: 12 });
        // 12 лишних строк: одна строка самой старой записи и четыре записи по три.
        const left = entries + 2 + 1 - 5;
        expect(await countRows(ctx, s.recipient.profileId)).toBe(DEFAULT_LIMIT - 1);
        const { rows } = await ctx.db.execute<{ total: number; partial: number }>(
          sql`SELECT count(*)::int AS total,
                     count(*) FILTER (WHERE size NOT IN (1, 3, 12))::int AS partial
                FROM (SELECT count(*) AS size FROM feed_entry
                       WHERE recipient_profile_id = ${s.recipient.profileId}
                       GROUP BY entry_id) AS e`,
        );
        expect(rows[0]).toEqual({ total: left, partial: 0 });
        expect(await feedCount(ctx, s.cookie)).toBe(left);
        expect(ctx.log.errors()).toEqual([]);
      },
      TIMEOUT_MS,
    );
  });
});
