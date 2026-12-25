import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../../db/client.js';
import { wish as wishTable, wishlist, wishlistItem, wishlistShare } from '../../db/schema/index.js';
import { buildLoggerOptions } from '../../plugins/errors.js';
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
  type TestFamily,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import {
  addWishes,
  closeTo,
  databaseNow,
  deleteWish,
  deleteWishlist,
  excludeWish,
  feedEntries,
  feedRows,
  HOUR_MS,
  longAgo,
  markOf,
  markViewed,
  openTo,
  updateWish,
} from '../../test/feed-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import { sessionSettings, withSettingsProbe } from '../../test/settings-probe.js';

// F14 T025, T103-14 · пределы записи ленты и предел L-5 (QR-1). Источник: specs/009-updates-feed/tasks.md T025, T103-14; research.md R-3,
// «Предел ожидания» (S-7, N-3, N-5, N-8, ✅ Q-101); contracts/api.md, «Уточнения» (500 по пределу);
// spec.md SC-002; data-model.md I-9. Пределы уменьшены через `overrides.feedLimits`; ожидания
// 30 с нет, ожидание 5 с — одно, у FD-3: его предел — константа `LOCK_TIMEOUT`. Данные вымышленные (C14).
//
// Держатель — отдельное соединение. Запрос, который ДОЛЖЕН прерваться по пределу, ждётся не дольше
// `ANSWER_LIMIT_MS`: без предела он ждал бы держателя до конца теста.

const TIMEOUT_MS = 30_000;
const ANSWER_LIMIT_MS = 3_000;
// Предел FD-3 (`LOCK_TIMEOUT`, 5 с) и запас на медленную машину.
const VIEWED_LIMIT_MS = 5_000;
const VIEWED_ANSWER_LIMIT_MS = 7_000;
const RECIPIENTS = 29;
const WISHES = 50;

type FeedLimits = { lockBudgetMs?: number; recordMaxAgeMs?: number };

type Setup = {
  family: TestFamily;
  owner: TestUser;
  recipient: TestUser;
  cookie: string;
  list: TestWishlist;
  // Давно в вишлисте.
  wish: TestWish;
};

const DELAY_TRIGGER = 'f14_insert_trigger';

// `run` выполняется с триггером `BEFORE INSERT` на `table`; `body` — тело функции plpgsql до
// `RETURN`. Триггер существует только внутри вызова.
async function withInsertTrigger<T>(
  db: Db,
  body: string,
  run: () => Promise<T>,
  table: 'feed_entry' | 'wishlist_share' = 'feed_entry',
): Promise<T> {
  const drop = async () => {
    await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${DELAY_TRIGGER} ON ${table}`));
    await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${DELAY_TRIGGER}_fn()`));
  };

  await drop();
  try {
    await db.execute(
      sql.raw(`CREATE FUNCTION ${DELAY_TRIGGER}_fn() RETURNS trigger LANGUAGE plpgsql AS $body$
        BEGIN
          ${body}
          RETURN NULL;
        END
      $body$`),
    );
    await db.execute(
      sql.raw(`CREATE TRIGGER ${DELAY_TRIGGER} BEFORE INSERT ON ${table}
        FOR EACH STATEMENT EXECUTE FUNCTION ${DELAY_TRIGGER}_fn()`),
    );

    return await run();
  } finally {
    await drop();
  }
}

// Задерживает только первую вставку транзакции: признак — параметр до конца транзакции.
function delayFirstInsert(seconds: number): string {
  return `IF current_setting('f14.delayed', true) IS DISTINCT FROM 'yes' THEN
            PERFORM set_config('f14.delayed', 'yes', true);
            PERFORM pg_sleep(${String(seconds)});
          END IF;`;
}

// `current_setting('statement_timeout')` в миллисекундах: `0`, `1998ms`, `5s`, `1min`.
function toMs(setting: string): number {
  const match = /^(\d+)(ms|s|min)?$/.exec(setting);
  if (!match) throw new Error(`Неизвестный формат statement_timeout: ${setting}`);
  return Number(match[1]) * { ms: 1, s: 1_000, min: 60_000 }[match[2] ?? 'ms']!;
}

describe('F14 T025: пределы записи ленты (R-3)', () => {
  let ctx: TestApp | undefined;
  let cleaner: TestApp;
  const holders: pg.Client[] = [];
  let started: Promise<unknown>[] = [];
  const chunks: string[] = [];

  beforeAll(async () => {
    cleaner = await createTestApp();
  });

  beforeEach(async () => {
    chunks.length = 0;
    await resetDb(cleaner.db);
  });

  // Держатели отпускают строки и запросы завершаются и после упавшего теста: иначе TRUNCATE ждал бы.
  afterEach(async () => {
    for (const holder of holders.splice(0)) await holder.end();
    await Promise.allSettled(started);
    started = [];
    await ctx?.close();
    ctx = undefined;
  });

  afterAll(async () => {
    await resetDb(cleaner.db);
    await cleaner.close();
  });

  // Приложение с пределами теста; без `feedLimits` — пределы по умолчанию.
  async function appWith(feedLimits?: FeedLimits): Promise<TestApp> {
    ctx = await createTestApp(
      {
        logger: {
          ...buildLoggerOptions(),
          stream: {
            write(chunk: string) {
              chunks.push(chunk);
            },
          },
        },
      },
      feedLimits === undefined ? {} : { feedLimits },
    );
    return ctx;
  }

  async function setup(app: TestApp): Promise<Setup> {
    const { family } = await createFamily(app);
    const owner = await addMember(app, family);
    const recipient = await addMember(app, family);
    const list = await createWishlist(app, { family, profileId: owner.profileId });
    const wish = await createWish(app, {
      family,
      profileId: owner.profileId,
      title: 'Прежнее название',
    });
    await addToWishlist(app, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    await open(app, family, list, recipient);

    return { family, owner, recipient, cookie: await sessionCookie(app, owner), list, wish };
  }

  async function open(app: TestApp, family: TestFamily, list: TestWishlist, user: TestUser) {
    const { profileId } = user;
    await shareWishlist(app, { family, wishlistId: list.id, profileId, createdAt: longAgo() });
  }

  function start<T>(pending: Promise<T>): Promise<T> {
    started.push(pending);
    return pending;
  }

  // Отдельное соединение с открытой транзакцией, в которой выполнен `text`.
  async function hold(text: string, values: string[]): Promise<pg.Client> {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await client.connect();
    holders.push(client);
    await client.query('BEGIN');
    const { rowCount } = await client.query(text, values);
    expect(rowCount, 'строка держателя').toBe(1);

    return client;
  }

  const holdOwner = (s: Setup) =>
    hold('SELECT id FROM profile WHERE id = $1 FOR UPDATE', [s.owner.profileId]);

  function pause(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Ответ, пока держатель ещё держит строку.
  async function answered(
    pending: Promise<TestResponse>,
    limitMs = ANSWER_LIMIT_MS,
  ): Promise<TestResponse> {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Нет ответа ${String(limitMs)} мс: ожидание не ограничено`)),
        limitMs,
      );
    });
    try {
      return await Promise.race([pending, limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  function expectInternalError(response: TestResponse): void {
    expect(response.statusCode, response.body).toBe(500);
    expectEnvelope(response, 500, 'INTERNAL_ERROR');
  }

  async function titleOf(app: TestApp, wishId: string): Promise<string | undefined> {
    const [row] = await app.db
      .select({ title: wishTable.title })
      .from(wishTable)
      .where(eq(wishTable.id, wishId));
    return row?.title;
  }

  async function sharesOf(app: TestApp, wishlistId: string): Promise<string[]> {
    const rows = await app.db
      .select({ profileId: wishlistShare.recipientProfileId })
      .from(wishlistShare)
      .where(eq(wishlistShare.wishlistId, wishlistId));
    return rows.map(({ profileId }) => profileId);
  }

  // Всё, что меняют W-5, L-7 и L-8: желания, состав, лента; доступ — для полноты.
  const storedOf = async (app: TestApp) => ({
    wishes: await app.db.select().from(wishTable).orderBy(wishTable.id),
    items: await app.db.select().from(wishlistItem).orderBy(wishlistItem.wishId),
    shares: await app.db.select().from(wishlistShare),
    feed: await feedRows(app),
  });

  // Запись «изменено» часовой давности о желании `s.wish`: W-5 и L-8 фиксируют в ней название.
  const recorded = (app: TestApp, s: Setup) =>
    createFeedEntry(app, {
      family: s.family,
      wishlistId: s.list.id,
      wishId: s.wish.id,
      profileId: s.recipient.profileId,
      occurredAt: new Date(Date.now() - HOUR_MS),
    });

  const rename = (app: TestApp, s: Setup) =>
    updateWish(app, s.cookie, s.wish, { title: 'Новое название' });

  it(
    'F14 T025 SC-002, R-3: ошибка записи ленты → W-4 500, желание прежнее, строк ленты нет; без ошибки тот же запрос → 200',
    async () => {
      const app = await appWith();
      const s = await setup(app);

      const failed = await withInsertTrigger(app.db, `RAISE EXCEPTION 'f14 test failure';`, () =>
        rename(app, s),
      );

      expectInternalError(failed);
      expect(await titleOf(app, s.wish.id)).toBe('Прежнее название');
      expect(await feedRows(app)).toEqual([]);

      expect((await rename(app, s)).statusCode).toBe(200);
      expect(await feedRows(app)).toHaveLength(1);
    },
    TIMEOUT_MS,
  );

  describe('бюджет ожидания (S-7, N-5, N-8, Q-101)', () => {
    it(
      'F14 T025 S-7: бюджет 2 с, W-4 ждёт строку владельца, затем строку желания, каждую ≥ 1,2 с → 500, изменение не сохранено',
      async () => {
        const app = await appWith({ lockBudgetMs: 2_000 });
        const s = await setup(app);
        const ownerHolder = await holdOwner(s);
        const wishHolder = await hold('SELECT id FROM wish WHERE id = $1 FOR UPDATE', [s.wish.id]);

        const pending = start(rename(app, s));
        await waitUntilBlockedBy(app, ownerHolder);
        await pause(1_200);
        await ownerHolder.query('ROLLBACK');
        // Медленная машина могла исчерпать бюджет ещё на первой строке: ответ — тоже 500.
        await Promise.race([waitUntilBlockedBy(app, wishHolder), pending]);
        await pause(1_200);
        await wishHolder.query('ROLLBACK');

        expectInternalError(await pending);
        expect(await titleOf(app, s.wish.id)).toBe('Прежнее название');
        expect(await feedRows(app)).toEqual([]);
      },
      TIMEOUT_MS,
    );

    it('F14 T025 N-5: бюджет 2 с, ожидание 0,3 с, затем первая вставка L-7 длится 2,5 с → 204, строк ленты 1 450', async () => {
      const app = await appWith({ lockBudgetMs: 2_000 });
      const s = await setup(app);
      for (let index = 1; index < RECIPIENTS; index += 1) {
        await open(app, s.family, s.list, await addMember(app, s.family));
      }
      const wishIds: string[] = [];
      for (let index = 0; index < WISHES; index += 1) {
        const { id } = await createWish(app, {
          family: s.family,
          profileId: s.owner.profileId,
        });
        wishIds.push(id);
      }

      await withInsertTrigger(app.db, delayFirstInsert(2.5), async () => {
        const holder = await holdOwner(s);
        const pending = start(addWishes(app, s.cookie, s.list.id, wishIds));
        await waitUntilBlockedBy(app, holder);
        await pause(300);
        await holder.query('ROLLBACK');

        const response = await pending;
        expect(response.statusCode, response.body).toBe(204);
      });

      const rows = await feedRows(app);
      expect(rows).toHaveLength(RECIPIENTS * WISHES);
      // FR-035, FR-017: одна запись у каждого получателя.
      expect(new Set(rows.map(({ entryId }) => entryId)).size).toBe(RECIPIENTS);
    }, 60_000);

    it.each<[string, (app: TestApp, s: Setup, added: TestWish) => Promise<TestResponse>, number]>([
      ['W-4', (app, s) => rename(app, s), 200],
      ['W-5', (app, s) => deleteWish(app, s.cookie, s.wish.id), 204],
      ['L-7', (app, s, added) => addWishes(app, s.cookie, s.list.id, [added.id]), 204],
      ['L-8', (app, s) => excludeWish(app, s.cookie, s.list.id, s.wish.id), 204],
    ])(
      'F14 T025 N-5: %s — при вставке в feed_entry statement_timeout равен пределу соединения',
      async (_route, run, status) => {
        const app = await appWith({ lockBudgetMs: 2_000 });
        const s = await setup(app);
        const added = await createWish(app, { family: s.family, profileId: s.owner.profileId });
        const { statementTimeout } = await sessionSettings(app.db);

        const { result, settings } = await withSettingsProbe(app.db, 'feed_entry', 'INSERT', () =>
          run(app, s, added),
        );

        expect(result.statusCode).toBe(status);
        expect(settings.map((row) => row.statementTimeout)).toEqual([statementTimeout]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T025 N-8: бюджет 0,5 с, L-12 ждёт незавершённый отзыв того же доступа → 500 при ещё открытом отзыве, доступ не создан',
      async () => {
        const app = await appWith({ lockBudgetMs: 500 });
        const s = await setup(app);
        const { profileId } = s.recipient;
        // Блокировки L-13 по таблице R-3: строка владельца, затем строка доступа.
        const holder = await hold('SELECT id FROM profile WHERE id = $1 FOR KEY SHARE', [
          s.owner.profileId,
        ]);
        await holder.query(
          'DELETE FROM wishlist_share WHERE wishlist_id = $1 AND recipient_profile_id = $2',
          [s.list.id, profileId],
        );

        const response = await answered(start(openTo(app, s.cookie, s.list.id, [profileId])));
        await holder.query('COMMIT');

        expectInternalError(response);
        expect(chunks.join('')).toContain('57014');
        expect(await sharesOf(app, s.list.id)).toEqual([]);
        expect((await openTo(app, s.cookie, s.list.id, [profileId])).statusCode).toBe(204);
        expect(await sharesOf(app, s.list.id)).toEqual([profileId]);
      },
      TIMEOUT_MS,
    );

    // Держатель — на последней блокировке операции: у L-7 строка состава к этому времени вставлена.
    const holdShare = (s: Setup) =>
      hold(
        `SELECT wishlist_id FROM wishlist_share
          WHERE wishlist_id = $1 AND recipient_profile_id = $2 FOR UPDATE`,
        [s.list.id, s.recipient.profileId],
      );
    const holdEntry = (s: Setup) =>
      hold('SELECT entry_id FROM feed_entry WHERE wish_id = $1 FOR UPDATE', [s.wish.id]);

    it.each<
      [
        string,
        string,
        (s: Setup) => Promise<pg.Client>,
        (app: TestApp, s: Setup, added: TestWish) => Promise<TestResponse>,
      ]
    >([
      ['W-5', 'строку ленты', holdEntry, (app, s) => deleteWish(app, s.cookie, s.wish.id)],
      [
        'L-7',
        'строку доступа',
        holdShare,
        (app, s, added) => addWishes(app, s.cookie, s.list.id, [added.id]),
      ],
      [
        'L-8',
        'строку ленты',
        holdEntry,
        (app, s) => excludeWish(app, s.cookie, s.list.id, s.wish.id),
      ],
    ])(
      'F14 R-3, contracts «Уточнения»: бюджет 0,5 с, %s ждёт %s → 500, желания, состав и лента прежние; после отпускания повтор → 204',
      async (_route, _row, holdRow, run) => {
        const app = await appWith({ lockBudgetMs: 500 });
        const s = await setup(app);
        const added = await createWish(app, { family: s.family, profileId: s.owner.profileId });
        await recorded(app, s);
        const before = await storedOf(app);
        expect(Object.values(before).map((rows) => rows.length)).toEqual([2, 1, 1, 1]);
        const holder = await holdRow(s);

        const response = await answered(start(run(app, s, added)));
        await holder.query('ROLLBACK');

        expectInternalError(response);
        expect(chunks.join('')).toContain('57014');
        expect(await storedOf(app)).toEqual(before);

        expect((await run(app, s, added)).statusCode).toBe(204);
        expect(await feedRows(app)).toHaveLength(2);
      },
      TIMEOUT_MS,
    );

    it.each<[string, (s: Setup) => Promise<pg.Client>]>([
      ['строку владельца', holdOwner],
      [
        'строку доступа',
        (s) =>
          hold(
            `SELECT wishlist_id FROM wishlist_share
              WHERE wishlist_id = $1 AND recipient_profile_id = $2 FOR KEY SHARE`,
            [s.list.id, s.recipient.profileId],
          ),
      ],
    ])(
      'F14 T025 Q-101: бюджет 0,5 с, L-13 ждёт %s → 500, доступ на месте; после отпускания повтор → 204',
      async (_title, holdRow) => {
        const app = await appWith({ lockBudgetMs: 500 });
        const s = await setup(app);
        const { profileId } = s.recipient;
        const holder = await holdRow(s);

        const response = await answered(start(closeTo(app, s.cookie, s.list.id, profileId)));
        await holder.query('ROLLBACK');

        expectInternalError(response);
        expect(chunks.join('')).toContain('57014');
        expect(await sharesOf(app, s.list.id)).toEqual([profileId]);

        expect((await closeTo(app, s.cookie, s.list.id, profileId)).statusCode).toBe(204);
        expect(await sharesOf(app, s.list.id)).toEqual([]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T103-14 QR-1, R-3: бюджет 0,5 с, L-5 ждёт строку вишлиста → 500, вишлист, состав, доступ и лента на месте; после отпускания повтор → 204',
      async () => {
        const app = await appWith({ lockBudgetMs: 500 });
        const s = await setup(app);
        expect((await rename(app, s)).statusCode).toBe(200);
        const stored = async () => ({
          lists: await app.db.select().from(wishlist),
          items: await app.db.select().from(wishlistItem),
          shares: await app.db.select().from(wishlistShare),
          feed: await feedRows(app),
        });
        const before = await stored();
        expect(Object.values(before).map((rows) => rows.length)).toEqual([1, 1, 1, 1]);
        // Так строку вишлиста держат W-4, W-5 и L-8 (R-3).
        const holder = await hold('SELECT id FROM wishlist WHERE id = $1 FOR KEY SHARE', [
          s.list.id,
        ]);

        const response = await answered(start(deleteWishlist(app, s.cookie, s.list.id)));
        await holder.query('ROLLBACK');

        expectInternalError(response);
        expect(chunks.join('')).toContain('57014');
        expect(await stored()).toEqual(before);

        expect((await deleteWishlist(app, s.cookie, s.list.id)).statusCode).toBe(204);
        expect(await stored()).toEqual({ lists: [], items: [], shares: [], feed: [] });
      },
      TIMEOUT_MS,
    );

    it(
      'F14 QS-1 R-3: бюджет 0,5 с, L-5 ждёт строку владельца → 500, вишлист, доступ и лента на месте; после отпускания повтор → 204',
      async () => {
        const app = await appWith({ lockBudgetMs: 500 });
        const s = await setup(app);
        expect((await rename(app, s)).statusCode).toBe(200);
        const stored = async () => ({
          lists: await app.db.select().from(wishlist),
          shares: await sharesOf(app, s.list.id),
          feed: await feedRows(app),
        });
        const before = await stored();
        expect(Object.values(before).map((rows) => rows.length)).toEqual([1, 1, 1]);
        // Так строку профиля держат CH-4 и L-12 (R-3).
        const holder = await hold('SELECT id FROM profile WHERE id = $1 FOR NO KEY UPDATE', [
          s.owner.profileId,
        ]);

        const response = await answered(start(deleteWishlist(app, s.cookie, s.list.id)));
        await holder.query('ROLLBACK');

        expectInternalError(response);
        expect(chunks.join('')).toContain('57014');
        expect(await stored()).toEqual(before);

        expect((await deleteWishlist(app, s.cookie, s.list.id)).statusCode).toBe(204);
        expect(await stored()).toEqual({ lists: [], shares: [], feed: [] });
      },
      TIMEOUT_MS,
    );

    it(
      'F14 QS-1 S-7: бюджет 2 с, L-5 ждёт строку владельца, затем строку вишлиста, каждую ≥ 1,2 с → 500, вишлист на месте',
      async () => {
        const app = await appWith({ lockBudgetMs: 2_000 });
        const s = await setup(app);
        const ownerHolder = await holdOwner(s);
        const listHolder = await hold('SELECT id FROM wishlist WHERE id = $1 FOR KEY SHARE', [
          s.list.id,
        ]);

        const pending = start(deleteWishlist(app, s.cookie, s.list.id));
        await waitUntilBlockedBy(app, ownerHolder);
        await pause(1_200);
        await ownerHolder.query('ROLLBACK');
        // Медленная машина могла исчерпать бюджет ещё на первой строке: ответ — тоже 500.
        await Promise.race([waitUntilBlockedBy(app, listHolder), pending]);
        await pause(1_200);
        await listHolder.query('ROLLBACK');

        expectInternalError(await pending);
        expect(await app.db.select({ id: wishlist.id }).from(wishlist)).toEqual([
          { id: s.list.id },
        ]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T103-14 QR-1, R-3: предел L-5 снят до DELETE — при каскадном удалении строк ленты statement_timeout равен пределу соединения',
      async () => {
        const app = await appWith({ lockBudgetMs: 2_000 });
        const s = await setup(app);
        expect((await rename(app, s)).statusCode).toBe(200);
        const { statementTimeout } = await sessionSettings(app.db);

        const { result, settings } = await withSettingsProbe(app.db, 'feed_entry', 'DELETE', () =>
          deleteWishlist(app, s.cookie, s.list.id),
        );

        expect(result.statusCode).toBe(204);
        expect(settings.map((row) => row.statementTimeout)).toEqual([statementTimeout]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T025 R-3: без feedLimits бюджет — 5 с: при UPDATE желания в W-4 statement_timeout больше 0 и ≤ 5 000 мс',
      async () => {
        const app = await appWith();
        const s = await setup(app);

        const { result, settings } = await withSettingsProbe(app.db, 'wish', 'UPDATE', () =>
          rename(app, s),
        );

        expect(result.statusCode).toBe(200);
        expect(settings).toHaveLength(1);
        const limitMs = toMs(settings[0]!.statementTimeout);
        expect(limitMs).toBeGreaterThan(0);
        expect(limitMs).toBeLessThanOrEqual(5_000);
      },
      TIMEOUT_MS,
    );
  });

  describe('возраст записи перед COMMIT (N-3, I-9)', () => {
    it(
      'F14 T025 N-3: предел 100 мс, вставка длится 300 мс → W-4 500, откат',
      async () => {
        const app = await appWith({ recordMaxAgeMs: 100 });
        const s = await setup(app);

        const response = await withInsertTrigger(app.db, delayFirstInsert(0.3), () =>
          rename(app, s),
        );

        expectInternalError(response);
        expect(chunks.join('')).toContain('RecordTooOldError');
        expect(await titleOf(app, s.wish.id)).toBe('Прежнее название');
        expect(await feedRows(app)).toEqual([]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T025 N-3: предел 100 мс, вставка L-7 длится 300 мс → 500, желание в вишлист не добавлено',
      async () => {
        const app = await appWith({ recordMaxAgeMs: 100 });
        const s = await setup(app);
        const added = await createWish(app, { family: s.family, profileId: s.owner.profileId });

        const response = await withInsertTrigger(app.db, delayFirstInsert(0.3), () =>
          addWishes(app, s.cookie, s.list.id, [added.id]),
        );

        expectInternalError(response);
        expect(
          await app.db.select().from(wishlistItem).where(eq(wishlistItem.wishId, added.id)),
        ).toEqual([]);
        expect(await feedRows(app)).toEqual([]);
      },
      TIMEOUT_MS,
    );

    it.each<[string, (app: TestApp, s: Setup) => Promise<TestResponse>]>([
      ['W-5', (app, s) => deleteWish(app, s.cookie, s.wish.id)],
      ['L-8', (app, s) => excludeWish(app, s.cookie, s.list.id, s.wish.id)],
    ])(
      'F14 N-3, contracts «Уточнения»: предел 100 мс, вставка %s длится 300 мс → 500, желание, состав и лента прежние',
      async (_route, run) => {
        const app = await appWith({ recordMaxAgeMs: 100 });
        const s = await setup(app);
        await recorded(app, s);
        const before = await storedOf(app);
        expect(Object.values(before).map((rows) => rows.length)).toEqual([1, 1, 1, 1]);

        const response = await withInsertTrigger(app.db, delayFirstInsert(0.3), () => run(app, s));

        expectInternalError(response);
        expect(chunks.join('')).toContain('RecordTooOldError');
        expect(await storedOf(app)).toEqual(before);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 N-3, contracts «Уточнения»: предел 1 с, вставка доступа L-12 длится 1,5 с → 500, доступа и записи ленты нет; повтор без задержки → 204',
      async () => {
        const app = await appWith({ recordMaxAgeMs: 1_000 });
        const s = await setup(app);
        const { profileId } = s.recipient;
        const list = await createWishlist(app, {
          family: s.family,
          profileId: s.owner.profileId,
        });
        const recipientCookie = await sessionCookie(app, s.recipient);

        const response = await withInsertTrigger(
          app.db,
          delayFirstInsert(1.5),
          () => openTo(app, s.cookie, list.id, [profileId]),
          'wishlist_share',
        );

        expectInternalError(response);
        expect(chunks.join('')).toContain('RecordTooOldError');
        expect(await sharesOf(app, list.id)).toEqual([]);
        expect(await feedRows(app)).toEqual([]);
        expect(await feedEntries(app, recipientCookie)).toEqual([]);

        expect((await openTo(app, s.cookie, list.id, [profileId])).statusCode).toBe(204);
        expect(await sharesOf(app, list.id)).toEqual([profileId]);
        expect(await feedEntries(app, recipientCookie)).toMatchObject([
          { type: 'wishlist_opened', id: list.id },
        ]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T025 N-3: предел по умолчанию, та же задержка 300 мс → W-4 200, запись есть',
      async () => {
        const app = await appWith();
        const s = await setup(app);

        const response = await withInsertTrigger(app.db, delayFirstInsert(0.3), () =>
          rename(app, s),
        );

        expect(response.statusCode, response.body).toBe(200);
        expect(await feedRows(app)).toHaveLength(1);
      },
      TIMEOUT_MS,
    );
  });

  describe('предел ожидания FD-3 (R-13)', () => {
    it(
      'F14 R-13, contracts «Уточнения»: строку профиля одного получателя и отметку другого держат дольше 5 с → оба FD-3 500 через 5…7 с, отметки прежние; после отпускания повтор → 204',
      async () => {
        const app = await appWith();
        const s = await setup(app);
        // Два получателя ждут одновременно: ожидание 5 с в тесте одно.
        const users = [s.recipient, await addMember(app, s.family)];
        const now = (await databaseNow(app)).getTime();
        const earlier = new Date(now - 2 * HOUR_MS);
        const later = new Date(now - HOUR_MS);
        const cookies: string[] = [];
        for (const user of users) {
          const cookie = await sessionCookie(app, user);
          cookies.push(cookie);
          const marked = await markViewed(app, cookie, { asOf: earlier.toISOString() });
          expect(marked.statusCode).toBe(204);
        }
        const marks = () => Promise.all(users.map(({ profileId }) => markOf(app, profileId)));
        // Так строку профиля держит незавершённая E-12.
        const holdersOfRows = [
          await hold('SELECT id FROM profile WHERE id = $1 FOR UPDATE', [users[0]!.profileId]),
          await hold(
            'SELECT recipient_profile_id FROM feed_mark WHERE recipient_profile_id = $1 FOR UPDATE',
            [users[1]!.profileId],
          ),
        ];
        const view = async (cookie: string) => {
          const startedAt = performance.now();
          const response = await answered(
            start(markViewed(app, cookie, { asOf: later.toISOString() })),
            VIEWED_ANSWER_LIMIT_MS,
          );
          return { response, elapsed: performance.now() - startedAt };
        };

        const results = await Promise.all(cookies.map(view));
        for (const holder of holdersOfRows) await holder.query('ROLLBACK');

        for (const { response, elapsed } of results) {
          expectInternalError(response);
          expect(elapsed).toBeGreaterThanOrEqual(VIEWED_LIMIT_MS - 100);
        }
        expect(await marks()).toEqual([earlier, earlier]);

        for (const cookie of cookies) expect((await view(cookie)).response.statusCode).toBe(204);
        expect(await marks()).toEqual([later, later]);
      },
      TIMEOUT_MS,
    );
  });
});
