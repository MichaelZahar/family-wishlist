import { sql } from 'drizzle-orm';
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
} from '../../test/factories.js';
import {
  databaseNow,
  expectStatus,
  feedCount,
  feedPage,
  HOUR_MS,
  longAgo,
  markViewed,
  newEntries,
  requestFeed,
  updateWish,
} from '../../test/feed-requests.js';
import { createRace } from '../../test/race.js';

// F14 T058 · просмотр ленты одновременно с изменением. Источник: specs/009-updates-feed/tasks.md T058;
// research.md R-5 (N-1, N-3); FR-028; spec.md, «Assumptions». Открытие ленты — FD-1, затем FD-3 с его
// `asOf`. Доступ открыт 100 дней назад: «вам открыли вишлист» US4 в число не входит.
// Данные вымышленные (C14).

const TIMEOUT_MS = 20_000;
const MINUTE_MS = 60_000;
// Первый запрос транзакции чтения страницы; запрос `asOf` к таблице ленты не обращается.
const PAGE_QUERY = /"feed_entry"/;
const FEED_LABEL = /pg_advisory_xact_lock_shared/;
const UPDATE_WISH = /^update "wish"/i;
const PROBE_SCHEMA = 'f14_viewed_race_probe';

describe('F14 T058: FD-1 и FD-3 одновременно с W-4 (FR-028, R-5)', () => {
  let ctx: TestApp;
  const race = createRace(() => ctx);

  beforeAll(async () => {
    ctx = await createTestApp(race.appOptions);
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(race.cleanup);

  afterAll(async () => {
    await ctx.db.execute(sql.raw(`DROP SCHEMA IF EXISTS ${PROBE_SCHEMA} CASCADE`));
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Вишлист с тремя желаниями; о первом у получателя есть запись часовой давности.
  async function setup() {
    const { family, admin: owner } = await createFamily(ctx);
    const recipient = await addMember(ctx, family);
    const { profileId } = recipient;
    const list = await createWishlist(ctx, { family, profileId: owner.profileId });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId, createdAt: longAgo() });
    const poolWish = async (title: string) => {
      const wish = await createWish(ctx, { family, profileId: owner.profileId, title });
      await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
      return wish;
    };
    const [seen, recent, changed] = [
      await poolWish('Атлас'),
      await poolWish('Глобус'),
      await poolWish('Компас'),
    ];
    const entryFor = (wishId: string, occurredAt: Date) =>
      createFeedEntry(ctx, { family, wishlistId: list.id, wishId, profileId, occurredAt });
    await entryFor(seen.id, new Date((await databaseNow(ctx)).getTime() - HOUR_MS));
    const ownerCookie = await sessionCookie(ctx, owner);

    return {
      recent,
      entryFor,
      cookie: await sessionCookie(ctx, recipient),
      change: () => updateWish(ctx, ownerCookie, changed, { description: 'Твёрдая' }),
    };
  }

  const titles = (entries: { type: string }[]) =>
    entries.map((entry) => ('wishTitle' in entry ? entry.wishTitle : entry.type));

  it(
    'F14 T058 N-1, FR-028: W-4 завершилась между запросом asOf и чтением страницы → запись видна на странице и после FD-3 остаётся новой',
    async () => {
      const s = await setup();
      const gate = race.pause('first-query', PAGE_QUERY);
      const loading = race.start(requestFeed(ctx, s.cookie));
      await gate.paused;

      await expectStatus(s.change(), 200);
      race.resume();

      const page = (await expectStatus(loading, 200)).json<{
        entries: { type: string; wishTitle: string }[];
        asOf: string;
      }>();
      expect(titles(page.entries)).toEqual(['Компас', 'Атлас']);
      await expectStatus(markViewed(ctx, s.cookie, { asOf: page.asOf }), 204);
      expect(await feedCount(ctx, s.cookie)).toBe(1);
      expect(titles(await newEntries(ctx, s.cookie))).toEqual(['Компас']);
    },
    TIMEOUT_MS,
  );

  it(
    'F14 T058 R-5, FR-028: W-4 начата до загрузки ленты и ставит метку после запроса asOf → записи на странице нет, после FD-3 она новая',
    async () => {
      const s = await setup();
      const gate = race.pause('first-query', FEED_LABEL);
      const changing = race.start(s.change());
      await gate.paused;

      const page = await feedPage(ctx, s.cookie);
      race.resume();
      await expectStatus(changing, 200);

      expect(titles(page.entries)).toEqual(['Атлас']);
      await expectStatus(markViewed(ctx, s.cookie, { asOf: page.asOf }), 204);
      expect(await feedCount(ctx, s.cookie)).toBe(1);
      expect(titles(await newEntries(ctx, s.cookie))).toEqual(['Компас']);
    },
    TIMEOUT_MS,
  );

  it(
    'F14 T058 R-5, FR-028: W-4 не завершена → FD-1 и FD-3 её не ждут, прежняя запись просмотрена; после COMMIT запись W-4 новая',
    async () => {
      const s = await setup();
      const { pending: changing } = await race.pausedAtCommit(UPDATE_WISH, s.change);

      const page = await feedPage(ctx, s.cookie);
      await expectStatus(markViewed(ctx, s.cookie, { asOf: page.asOf }), 204);
      expect(titles(page.entries)).toEqual(['Атлас']);
      expect(await feedCount(ctx, s.cookie)).toBe(0);

      race.resume();
      await expectStatus(changing, 200);
      expect(await feedCount(ctx, s.cookie)).toBe(1);
      expect(titles(await newEntries(ctx, s.cookie))).toEqual(['Компас']);
    },
    TIMEOUT_MS,
  );

  it(
    'F14 T058 N-3: держатель метки старше минуты → записи старше минуты просмотрены, более поздняя остаётся новой',
    async () => {
      // Минуту тест не ждёт: приложение читает `pg_stat_activity` из схемы пробы, где каждая
      // транзакция начата на две минуты раньше (как `clock.test.ts`).
      await ctx.db.execute(sql.raw(`DROP SCHEMA IF EXISTS ${PROBE_SCHEMA} CASCADE`));
      await ctx.db.execute(sql.raw(`CREATE SCHEMA ${PROBE_SCHEMA}`));
      await ctx.db.execute(
        sql.raw(`CREATE VIEW ${PROBE_SCHEMA}.pg_stat_activity AS
          SELECT pid, xact_start - interval '2 minutes' AS xact_start
          FROM pg_catalog.pg_stat_activity`),
      );
      const url = new URL(process.env.DATABASE_URL_TEST!);
      url.searchParams.set('options', `-c search_path=${PROBE_SCHEMA},pg_catalog,public`);
      vi.stubEnv('DATABASE_URL_TEST', url.toString());
      const probed = await createTestApp().finally(() => vi.unstubAllEnvs());

      try {
        const s = await setup();
        const now = (await databaseNow(ctx)).getTime();
        await s.entryFor(s.recent.id, new Date(now - MINUTE_MS / 2));
        const { pending: changing } = await race.pausedAtCommit(UPDATE_WISH, s.change);

        const page = await feedPage(probed, s.cookie);
        // Нижняя граница, а не начало транзакции держателя две минуты назад.
        expect(new Date(page.asOf!).getTime()).toBeGreaterThanOrEqual(now - MINUTE_MS - 1);
        expect(new Date(page.asOf!).getTime()).toBeLessThan(now - MINUTE_MS / 2);
        await expectStatus(markViewed(probed, s.cookie, { asOf: page.asOf }), 204);

        expect(titles(await newEntries(ctx, s.cookie))).toEqual(['Глобус']);
        expect(await feedCount(ctx, s.cookie)).toBe(1);

        race.resume();
        await expectStatus(changing, 200);
        expect(await feedCount(ctx, s.cookie)).toBe(2);
      } finally {
        await probed.close();
      }
    },
    TIMEOUT_MS,
  );
});
