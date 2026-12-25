import { randomUUID } from 'node:crypto';

import { eq, inArray } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { feedEntry, feedMark, wish as wishTable, wishlistShare } from '../../db/schema/index.js';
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
  type TestWishlist,
} from '../../test/factories.js';
import {
  countRows,
  fillFeed,
  withDeleteProbe,
  withFailingDelete,
} from '../../test/feed-cleanup.js';
import { createMaintainedApp, type MaintainedApp } from '../../test/feed-maintenance.js';
import {
  DAY_MS,
  expectStatus,
  feedEntries,
  feedRows,
  longAgo,
  updateWish,
} from '../../test/feed-requests.js';
import { pauseTransaction, type TxGate } from '../../test/tx-gate.js';
import type * as PurgeModule from './purge.js';
import { purgeExpiredFeed, trimRecipientFeed } from './purge.js';

// F14 T082 · очистка по сроку. Источник: specs/009-updates-feed/tasks.md T082; research.md R-11 (S-3,
// N-9); docs/adr.md ADR-010 (исключение из фильтра по family_id); N-PRV-08; data-model.md I-8; C14,
// C20. Пауз по времени нет: пачку останавливает `tx-gate.ts`, строки занимает отдельное соединение.
// Данные вымышленные (C14).

// Настоящие функции под наблюдением: число запусков и одновременных запусков.
const running = vi.hoisted(() => ({ now: 0, max: 0 }));

vi.mock('./purge.js', async (importOriginal) => {
  const actual = await importOriginal<typeof PurgeModule>();
  const watched = <Args extends unknown[]>(run: (...args: Args) => Promise<number>) =>
    vi.fn(async (...args: Args) => {
      running.now += 1;
      running.max = Math.max(running.max, running.now);
      try {
        return await run(...args);
      } finally {
        running.now -= 1;
      }
    });

  return {
    ...actual,
    purgeExpiredFeed: watched(actual.purgeExpiredFeed),
    trimRecipientFeed: watched(actual.trimRecipientFeed),
  };
});

const TIMEOUT_MS = 30_000;
const MINUTE_MS = 60_000;
// «Около 1 000 строк» (R-11).
const BATCH_MAX = 1_100;

describe('F14 T082: очистка просроченного (R-11, ADR-010)', () => {
  let ctx: MaintainedApp;
  let gate: TxGate | undefined;
  let holder: pg.Client | undefined;

  beforeAll(async () => {
    ctx = await createMaintainedApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    ctx.log.clear();
    vi.mocked(purgeExpiredFeed).mockClear();
    vi.mocked(trimRecipientFeed).mockClear();
    running.max = 0;
  });

  // Очистка заканчивается и после упавшего теста: иначе TRUNCATE ждал бы её.
  afterEach(async () => {
    gate?.restore();
    gate = undefined;
    await holder?.end();
    holder = undefined;
    await ctx.maintenance.idle();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

  // Семья: владелец, получатель, два вишлиста, открытые 100 дней назад.
  async function setup() {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const recipient = await addMember(ctx, family);
    const lists: TestWishlist[] = [];
    for (let index = 0; index < 2; index += 1) {
      const list = await createWishlist(ctx, { family, profileId: owner.profileId });
      await shareWishlist(ctx, {
        family,
        wishlistId: list.id,
        profileId: recipient.profileId,
        createdAt: longAgo(),
      });
      lists.push(list);
    }
    const wishInLists = async (title: string) => {
      const wish = await createWish(ctx, { family, profileId: owner.profileId, title });
      for (const { id } of lists) {
        await addToWishlist(ctx, { wishlistId: id, wishId: wish.id, familyId: family.id });
      }
      return wish;
    };
    const wish = await wishInLists('Атлас просроченный');

    return {
      family,
      owner,
      recipient,
      lists,
      wish,
      wishInLists,
      ownerCookie: await sessionCookie(ctx, owner),
      cookie: await sessionCookie(ctx, recipient),
      // Запись о желании: i-е время — строка i-го вишлиста.
      async entry(...times: Date[]): Promise<string> {
        const entryId = randomUUID();
        for (const [index, occurredAt] of times.entries()) {
          await createFeedEntry(ctx, {
            family,
            wishlistId: lists[index]!.id,
            wishId: wish.id,
            profileId: recipient.profileId,
            entryId,
            occurredAt,
          });
        }

        return entryId;
      },
      fill: (entries: number, newestAt: Date) =>
        fillFeed(ctx, {
          family,
          recipient,
          lists: lists.slice(0, 1),
          wishId: wish.id,
          entries,
          newestAt,
        }),
    };
  }

  const entryIds = async () => (await feedRows(ctx)).map(({ entryId }) => entryId).sort();

  // Отдельное соединение держит `count` самых старых строк.
  async function holdOldest(count: number): Promise<void> {
    holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await holder.connect();
    await holder.query('BEGIN');
    const { rowCount } = await holder.query(
      'SELECT 1 FROM feed_entry ORDER BY occurred_at, entry_id LIMIT $1 FOR UPDATE',
      [count],
    );
    expect(rowCount, 'строки держателя').toBe(count);
  }

  describe('purgeExpiredFeed', () => {
    it('F14 T082 S-3, N-PRV-08, ADR-010: просроченные строки двух семей удалены, непросроченные, доступы и отметки целы; результат — только число строк', async () => {
      const [a, b] = [await setup(), await setup()];
      const kept: string[] = [];
      for (const s of [a, b]) {
        await s.entry(daysAgo(91), daysAgo(91));
        await s.entry(daysAgo(200));
        kept.push(await s.entry(daysAgo(89), daysAgo(89)), await s.entry(new Date()));
        await setFeedMark(ctx, {
          family: s.family,
          profileId: s.recipient.profileId,
          viewedAt: daysAgo(120),
        });
      }
      const others = async () => ({
        shares: await ctx.db.select().from(wishlistShare).orderBy(wishlistShare.wishlistId),
        marks: await ctx.db.select().from(feedMark).orderBy(feedMark.recipientProfileId),
      });
      const before = await others();

      expect(await purgeExpiredFeed(ctx.cleanupDb)).toBe(6);

      expect([...new Set(await entryIds())]).toEqual(kept.sort());
      expect(await countRows(ctx)).toBe(6);
      expect(await others()).toEqual(before);
      expect(await purgeExpiredFeed(ctx.cleanupDb)).toBe(0);
    });

    it('F14 T082 FR-041, N-PRV-08: на минуту моложе 90 дней — цела, на минуту старше — удалена', async () => {
      const s = await setup();
      const kept = await s.entry(new Date(daysAgo(90).getTime() + MINUTE_MS));
      await s.entry(new Date(daysAgo(90).getTime() - MINUTE_MS));

      expect(await purgeExpiredFeed(ctx.cleanupDb)).toBe(1);

      expect(await entryIds()).toEqual([kept]);
    });

    it('F14 T082 S-3, R-11: у объединённой записи строки 91 и 89 дней → просрочена не вся запись, остаётся целиком', async () => {
      const s = await setup();
      const merged = await s.entry(daysAgo(91), daysAgo(89));

      expect(await purgeExpiredFeed(ctx.cleanupDb)).toBe(0);

      expect(await entryIds()).toEqual([merged, merged]);
    });

    it(
      'F14 T082 S-3, R-11: 2 500 просроченных удаляет один запуск пачками около 1 000 — отдельные транзакции со statement_timeout 5 с',
      async () => {
        const s = await setup();
        await s.fill(2_500, daysAgo(91));
        const kept = await s.entry(daysAgo(1));

        const { result, batches } = await withDeleteProbe(ctx.db, () =>
          purgeExpiredFeed(ctx.cleanupDb),
        );

        expect(result).toBe(2_500);
        expect(await entryIds()).toEqual([kept]);
        expect(batches.length).toBeGreaterThanOrEqual(3);
        expect(Math.max(...batches.map(({ rows }) => rows))).toBeLessThanOrEqual(BATCH_MAX);
        expect(new Set(batches.map(({ statementTimeout }) => statementTimeout))).toEqual(
          new Set(['5s']),
        );
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T082 N-9, R-11: 1 200 самых старых строк держит другая транзакция → пропущены без ожидания, прочие 300 удалены, запуск завершается; следующий удаляет оставшиеся',
      async () => {
        const s = await setup();
        await s.fill(1_500, daysAgo(91));
        await holdOldest(1_200);

        expect(await purgeExpiredFeed(ctx.cleanupDb)).toBe(300);
        expect(await countRows(ctx)).toBe(1_200);

        await holder!.query('ROLLBACK');
        expect(await purgeExpiredFeed(ctx.cleanupDb)).toBe(1_200);
        expect(await countRows(ctx)).toBe(0);
      },
      TIMEOUT_MS,
    );
  });

  describe('запуск после изменения', () => {
    it('F14 T082 S-3, N-PRV-08: W-4 одной семьи → просроченные строки другой семьи удалены, непросроченные целы', async () => {
      const [a, b] = [await setup(), await setup()];
      await a.entry(daysAgo(91));
      const kept = await a.entry(daysAgo(89));

      await expectStatus(updateWish(ctx, b.ownerCookie, b.wish, { description: 'Твёрдая' }), 200);
      await ctx.maintenance.idle();

      const rows = await feedRows(ctx, a.recipient.profileId);
      expect(rows.map(({ entryId }) => entryId)).toEqual([kept]);
      expect(await feedEntries(ctx, b.cookie)).toHaveLength(1);
      expect(ctx.log.errors()).toEqual([]);
    });

    it('F14 T082 S-3, C14, C20: удаление падает → W-4 другой семьи и её запись сохранены; в журнале ошибка без текста БД, названий и email; следующий запуск удаляет', async () => {
      const [a, b] = [await setup(), await setup()];
      await a.entry(daysAgo(91));

      await withFailingDelete(ctx.db, 'Сбой удаления', async () => {
        await expectStatus(updateWish(ctx, b.ownerCookie, b.wish, { description: 'Твёрдая' }), 200);
        await ctx.maintenance.idle();
      });

      const [saved] = await ctx.db
        .select({ description: wishTable.description })
        .from(wishTable)
        .where(eq(wishTable.id, b.wish.id));
      expect(saved).toEqual({ description: 'Твёрдая' });
      expect(await feedEntries(ctx, b.cookie)).toHaveLength(1);

      expect(ctx.log.errors()).toMatchObject([{ err: { db: true, code: 'P0001' } }]);
      const secrets = [a, b].flatMap(({ owner, recipient, wish }) => [
        owner.email,
        recipient.email,
        owner.displayName,
        recipient.displayName,
        wish.title,
      ]);
      for (const value of [...secrets, 'Сбой удаления']) {
        expect(ctx.log.text()).not.toContain(value);
      }

      ctx.maintenance.run();
      await ctx.maintenance.idle();
      expect(await feedRows(ctx, a.recipient.profileId)).toEqual([]);
    });

    it('F14 T082 R-11: сбой очистки по сроку не отменяет предел, сбой предела — предел следующего получателя и повторный срок', async () => {
      const s = await setup();
      const second = await addMember(ctx, s.family);
      const recipients = [s.recipient, second].map(({ profileId }) => ({
        familyId: s.family.id,
        profileId,
      }));
      vi.mocked(purgeExpiredFeed).mockRejectedValueOnce(new Error('сбой срока'));
      vi.mocked(trimRecipientFeed).mockRejectedValueOnce(new Error('сбой предела'));

      ctx.maintenance.run(recipients);
      await ctx.maintenance.idle();
      ctx.maintenance.run();
      await ctx.maintenance.idle();

      expect(purgeExpiredFeed).toHaveBeenCalledTimes(2);
      expect(trimRecipientFeed).toHaveBeenCalledTimes(2);
      expect(ctx.log.errors()).toHaveLength(2);
    });

    it('F14 T082 R-11: одновременно работает одна очистка; три запуска во время работы дают одну повторную, получатели накапливаются', async () => {
      const s = await setup();
      const second = await addMember(ctx, s.family);
      await s.entry(daysAgo(91));
      const [r1, r2] = [s.recipient, second].map(({ profileId }) => ({
        familyId: s.family.id,
        profileId,
      }));
      gate = pauseTransaction(ctx.cleanupDb, { at: 'commit', match: /feed_entry/i });

      ctx.maintenance.run();
      await gate.paused;
      ctx.maintenance.run([r1!]);
      ctx.maintenance.run([r1!, r2!]);
      ctx.maintenance.run();
      expect(purgeExpiredFeed).toHaveBeenCalledTimes(1);
      expect(trimRecipientFeed).not.toHaveBeenCalled();
      gate.release();
      await ctx.maintenance.idle();

      expect(running.max).toBe(1);
      expect(purgeExpiredFeed).toHaveBeenCalledTimes(2);
      expect(
        new Set(vi.mocked(trimRecipientFeed).mock.calls.map(([, { profileId }]) => profileId)),
      ).toEqual(new Set([r1!.profileId, r2!.profileId]));
      const left = await ctx.db
        .select()
        .from(feedEntry)
        .where(inArray(feedEntry.recipientProfileId, [r1!.profileId, r2!.profileId]));
      expect(left).toEqual([]);
    });
  });
});
