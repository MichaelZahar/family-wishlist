import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { createDb, Db } from '../../db/client.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createFamily,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import { send } from '../../test/family-requests.js';
import { countRows, fillFeed, withDeleteProbe } from '../../test/feed-cleanup.js';
import { createMaintainedApp, type MaintainedApp } from '../../test/feed-maintenance.js';
import {
  addWishes,
  DAY_MS,
  deleteWish,
  excludeWish,
  expectStatus,
  HOUR_MS,
  longAgo,
  markViewed,
  updateWish,
} from '../../test/feed-requests.js';
import type { TestResponse } from '../../test/http.js';
import { pauseTransaction, type TxGate } from '../../test/tx-gate.js';
import type * as MaintenanceModule from './maintenance.js';
import type * as PurgeModule from './purge.js';
import { purgeExpiredFeed, trimRecipientFeed } from './purge.js';

type FeedMaintenance = MaintenanceModule.FeedMaintenance;

// F14 T084 · запуск и остановка очистки. Источник: specs/009-updates-feed/tasks.md T084; research.md
// R-11 («Когда», «Старт», «Остановка»; N-4). `server.ts` выполняется целиком в процессе теста:
// настоящие `buildApp`, пул и порт 0; подменены только наблюдатели (`createDb`, `registerShutdown`,
// `stop`, функции очистки) — они записывают порядок. Пауз по времени нет: пачку останавливает
// `tx-gate.ts`. Данные вымышленные (C14).

type ServerApp = Pick<FastifyInstance, 'close' | 'inject' | 'server'>;

type WatchedServer = {
  // Включено: следующий `createDb` — пул server.ts, пачка на нём остановится перед COMMIT.
  watching: boolean;
  onCreateDb?: ((created: ReturnType<typeof createDb>) => void) | undefined;
  // Вызывается в начале каждой очистки по пределу.
  onTrim?: (() => void) | undefined;
  app?: ServerApp | undefined;
  // Порядок событий; `onEvent` — уведомление теста.
  events: string[];
  onEvent?: ((event: string) => void) | undefined;
  record(event: string): void;
};

const server = vi.hoisted<WatchedServer>(() => ({
  watching: false,
  events: [],
  record(event) {
    this.events.push(event);
    this.onEvent?.(event);
  },
}));

vi.mock('../../db/client.js', async (importOriginal) => {
  const actual = await importOriginal<{ createDb: typeof createDb }>();
  return {
    ...actual,
    createDb(connectionString: string) {
      const created = actual.createDb(connectionString);
      if (server.watching) {
        const end = created.pool.end.bind(created.pool);
        Reflect.set(created.pool, 'end', () => {
          server.record('pool.end');
          return end();
        });
        server.onCreateDb?.(created);
      }
      return created;
    },
  };
});

vi.mock('../../shutdown.js', () => ({
  registerShutdown(app: ServerApp) {
    server.app = app;
  },
}));

vi.mock('./purge.js', async (importOriginal) => {
  const actual = await importOriginal<typeof PurgeModule>();
  return {
    ...actual,
    purgeExpiredFeed: vi.fn(async (...args: Parameters<typeof actual.purgeExpiredFeed>) => {
      server.record(server.app?.server.listening ? 'purge: порт открыт' : 'purge: порт закрыт');
      try {
        return await actual.purgeExpiredFeed(...args);
      } finally {
        server.record('purge: конец');
      }
    }),
    trimRecipientFeed: vi.fn((...args: Parameters<typeof actual.trimRecipientFeed>) => {
      server.onTrim?.();
      return actual.trimRecipientFeed(...args);
    }),
  };
});

vi.mock('./maintenance.js', async (importOriginal) => {
  const actual = await importOriginal<typeof MaintenanceModule>();
  return {
    ...actual,
    createFeedMaintenance(...args: Parameters<typeof actual.createFeedMaintenance>) {
      const maintenance = actual.createFeedMaintenance(...args);
      return {
        ...maintenance,
        stop() {
          server.record('stop');
          return maintenance.stop();
        },
      };
    },
  };
});

const TIMEOUT_MS = 30_000;
const EXPIRED = 2_500;

describe('F14 T084: запуск и остановка очистки ленты (R-11, N-4)', () => {
  let cleaner: TestApp;
  let ctx: TestApp | undefined;
  let gate: TxGate | undefined;

  beforeAll(async () => {
    cleaner = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(cleaner.db);
    vi.mocked(purgeExpiredFeed).mockClear();
    vi.mocked(trimRecipientFeed).mockClear();
    server.events.length = 0;
  });

  // Очистка и приложение завершаются и после упавшего теста: иначе TRUNCATE ждал бы пачку.
  afterEach(async () => {
    gate?.restore();
    gate = undefined;
    await server.app?.close();
    server.app = undefined;
    server.watching = false;
    server.onCreateDb = undefined;
    server.onTrim = undefined;
    server.onEvent = undefined;
    vi.unstubAllEnvs();
    await ctx?.close();
    ctx = undefined;
  });

  afterAll(async () => {
    await resetDb(cleaner.db);
    await cleaner.close();
  });

  // А — владелец двух вишлистов, давно открытых Б; второй открыт и В. Желание давно в первом.
  async function setup(app: TestApp) {
    const { family } = await createFamily(app);
    const owner = await addMember(app, family);
    const b = await addMember(app, family);
    const c = await addMember(app, family);
    const lists: TestWishlist[] = [];
    for (const recipients of [[b], [b, c]]) {
      const list = await createWishlist(app, { family, profileId: owner.profileId });
      for (const { profileId } of recipients) {
        await shareWishlist(app, {
          family,
          wishlistId: list.id,
          profileId,
          createdAt: longAgo(),
        });
      }
      lists.push(list);
    }
    const newWish = () => createWish(app, { family, profileId: owner.profileId });
    const longIn = async (...targets: TestWishlist[]): Promise<TestWish> => {
      const wish = await newWish();
      for (const { id } of targets) {
        await addToWishlist(app, { wishlistId: id, wishId: wish.id, familyId: family.id });
      }
      return wish;
    };

    return {
      family,
      b,
      c,
      list1: lists[0]!,
      list2: lists[1]!,
      newWish,
      longIn,
      ownerCookie: await sessionCookie(app, owner),
      cookie: await sessionCookie(app, b),
    };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  async function fillExpired(s: Setup, entries = EXPIRED, daysAgo = 91): Promise<void> {
    const wish = await s.longIn(s.list1);
    await fillFeed(cleaner, {
      family: s.family,
      recipient: s.b,
      lists: [s.list1],
      wishId: wish.id,
      entries,
      newestAt: new Date(Date.now() - daysAgo * DAY_MS),
    });
  }

  const batchOf = (db: Db) =>
    pauseTransaction(db, { at: 'commit', match: /delete from "?feed_entry/i });

  describe('server.ts', () => {
    // Выполняет server.ts; первая пачка очистки остановлена перед COMMIT.
    async function startServer(): Promise<ServerApp> {
      vi.stubEnv('DATABASE_URL', process.env.DATABASE_URL_TEST);
      vi.stubEnv('API_PORT', '0');
      vi.stubEnv('API_HOST', '127.0.0.1');
      server.watching = true;
      server.onCreateDb = ({ db }) => {
        gate = batchOf(db);
      };
      vi.resetModules();
      await import('../../server.js');
      server.watching = false;

      return server.app!;
    }

    it(
      'F14 T084 N-4, R-11: старт → очистка по сроку запущена после listen; запуск сервера её не ждёт, приложение отвечает во время пачки',
      async () => {
        await fillExpired(await setup(cleaner));

        // Пачка стоит до `release`: если бы старт её ждал, `startServer` не завершился бы.
        const app = await startServer();
        await gate!.paused;

        expect(server.events).toEqual(['purge: порт открыт']);
        expect((await app.inject({ method: 'GET', url: '/api/health' })).statusCode).toBe(200);
        expect(await countRows(cleaner), 'пачка ещё не зафиксирована').toBe(EXPIRED);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T084 N-4, R-11: закрытие приложения во время пачки → ждёт её, затем закрывает пул; новых пачек нет',
      async () => {
        await fillExpired(await setup(cleaner));

        const { batches } = await withDeleteProbe(cleaner.db, async () => {
          const app = await startServer();
          await gate!.paused;
          const closingStarted = new Promise<void>((resolve) => {
            server.onEvent = (event) => {
              if (event === 'stop' || event === 'pool.end') resolve();
            };
          });
          const closing = app.close();
          await closingStarted;
          gate!.release();
          await closing;
        });

        expect(server.events).toEqual(['purge: порт открыт', 'stop', 'purge: конец', 'pool.end']);
        expect(batches).toHaveLength(1);
        expect(await countRows(cleaner)).toBe(EXPIRED - batches[0]!.rows);
      },
      TIMEOUT_MS,
    );
  });

  describe('stop', () => {
    let app: MaintainedApp;

    beforeEach(async () => {
      app = await createMaintainedApp();
      ctx = app;
    });

    it(
      'F14 T084 N-4: остановка во время пачки срока → очередь получателей и повторный срок отменены; запуск после остановки ничего не делает',
      async () => {
        const s = await setup(cleaner);
        await fillExpired(s);
        const target = { familyId: s.family.id, profileId: s.b.profileId };
        gate = batchOf(app.cleanupDb);
        app.maintenance.run();
        await gate.paused;
        app.maintenance.run([target]);

        const stopping = app.maintenance.stop();
        gate.release();
        await stopping;
        const left = await countRows(cleaner);
        app.maintenance.run([target]);
        await app.maintenance.idle();

        expect(left).toBeGreaterThan(0);
        expect(left).toBeLessThan(EXPIRED);
        expect(await countRows(cleaner)).toBe(left);
        expect(purgeExpiredFeed).toHaveBeenCalledTimes(1);
        expect(trimRecipientFeed).not.toHaveBeenCalled();
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T084 N-4: остановка во время пачки предела → новых пачек нет',
      async () => {
        const s = await setup(cleaner);
        await fillExpired(s, 20_000 + EXPIRED, 10);
        const trimming = new Promise<TxGate>((resolve) => {
          server.onTrim = () => {
            gate = batchOf(app.cleanupDb);
            resolve(gate);
          };
        });
        app.maintenance.run([{ familyId: s.family.id, profileId: s.b.profileId }]);
        const paused = await trimming;
        await paused.paused;

        const stopping = app.maintenance.stop();
        paused.release();
        await stopping;

        const left = await countRows(cleaner);
        expect(left).toBeGreaterThan(20_000);
        expect(left).toBeLessThan(20_000 + EXPIRED);
      },
      TIMEOUT_MS,
    );

    it('F14 T084 N-4: очистка не идёт → остановка завершается сразу, повторная — тоже', async () => {
      await app.maintenance.stop();
      await app.maintenance.stop();

      expect(purgeExpiredFeed).not.toHaveBeenCalled();
    });
  });

  describe('роуты', () => {
    const run = vi.fn<FeedMaintenance['run']>();

    async function appWith(
      feedLimits: { recordMaxAgeMs?: number } = {},
    ): Promise<{ app: TestApp; s: Setup }> {
      run.mockReset();
      const feedMaintenance: FeedMaintenance = {
        run,
        idle: () => Promise.resolve(),
        stop: () => Promise.resolve(),
      };
      const app = await createTestApp({}, { feedMaintenance, feedLimits });
      ctx = app;

      return { app, s: await setup(app) };
    }

    // Получатели единственного запуска; `[]` — только срок.
    function recipientsOfRun(): string[] {
      expect(run).toHaveBeenCalledTimes(1);
      const [recipients = []] = run.mock.calls[0]!;
      return recipients.map(({ profileId }) => profileId).sort();
    }

    const ids = (...users: { profileId: string }[]) =>
      users.map(({ profileId }) => profileId).sort();

    // Изменение и статус успеха.
    const CHANGES: Record<
      'W-4' | 'W-5' | 'L-7' | 'L-8',
      { status: number; run: (app: TestApp, s: Setup, wish: TestWish) => Promise<TestResponse> }
    > = {
      'W-4': {
        status: 200,
        run: (app, s, wish) => updateWish(app, s.ownerCookie, wish, { description: 'Твёрдая' }),
      },
      'W-5': { status: 204, run: (app, s, wish) => deleteWish(app, s.ownerCookie, wish.id) },
      'L-7': {
        status: 204,
        run: async (app, s) => addWishes(app, s.ownerCookie, s.list2.id, [(await s.newWish()).id]),
      },
      'L-8': {
        status: 204,
        run: (app, s, wish) => excludeWish(app, s.ownerCookie, s.list2.id, wish.id),
      },
    };
    const names = Object.keys(CHANGES) as (keyof typeof CHANGES)[];

    it.each(names)(
      'F14 T084 R-11: %s → один запуск после COMMIT, со всеми получателями, которым добавлены строки, и их семьёй',
      async (name) => {
        const { app, s } = await appWith();
        const wish = await s.longIn(s.list2);
        gate = pauseTransaction(app.db, { at: 'commit', match: /insert into "feed_entry"/i });

        const pending = CHANGES[name].run(app, s, wish);
        await gate.paused;
        expect(run, 'до COMMIT').not.toHaveBeenCalled();
        gate.release();
        await expectStatus(pending, CHANGES[name].status);

        expect(recipientsOfRun()).toEqual(ids(s.b, s.c));
        const [recipients = []] = run.mock.calls[0]!;
        expect(new Set(recipients.map(({ familyId }) => familyId))).toEqual(new Set([s.family.id]));
      },
    );

    it.each(['W-4', 'W-5'] as const)(
      'F14 T084 R-11: %s желания, добавленного в вишлист 2 час назад и давно в вишлисте 1 → получатель без новых строк в запуск не входит',
      async (name) => {
        const { app, s } = await appWith();
        const wish = await s.longIn(s.list1);
        await expectStatus(addWishes(app, s.ownerCookie, s.list2.id, [wish.id]), 204);
        run.mockClear();

        await expectStatus(CHANGES[name].run(app, s, wish), CHANGES[name].status);

        expect(recipientsOfRun()).toEqual(ids(s.b));
      },
    );

    it('F14 T084 R-11, FR-031: W-4 только дополнила запись, новых строк нет → один запуск после COMMIT: срок — да, предел — ни для кого', async () => {
      const { app, s } = await appWith();
      const wish = await s.longIn(s.list2);
      await expectStatus(updateWish(app, s.ownerCookie, wish, { description: 'Твёрдая' }), 200);
      const before = await countRows(app);
      run.mockClear();
      gate = pauseTransaction(app.db, { at: 'commit', match: /insert into "feed_entry"/i });

      const pending = updateWish(app, s.ownerCookie, wish, { description: 'Мягкая' });
      await gate.paused;
      expect(run, 'до COMMIT').not.toHaveBeenCalled();
      gate.release();
      await expectStatus(pending, 200);

      expect(before, 'строки Б и В').toBe(2);
      expect(await countRows(app), 'запись дополнена, а не создана').toBe(before);
      expect(recipientsOfRun()).toEqual([]);
    });

    it('F14 T084 R-11: FD-3 → один запуск, только срок', async () => {
      const { app, s } = await appWith();
      const asOf = new Date(Date.now() - HOUR_MS).toISOString();

      await expectStatus(markViewed(app, s.cookie, { asOf }), 204);

      expect(recipientsOfRun()).toEqual([]);
    });

    it('F14 T084 R-11: FD-1 и FD-2 очистку не запускают: GET данные не меняет', async () => {
      const { app, s } = await appWith();

      for (const url of ['/api/feed', '/api/feed/count']) {
        await expectStatus(send(app, 'GET', url, undefined, { cookie: s.cookie }), 200);
      }

      expect(run).not.toHaveBeenCalled();
    });

    it.each(names)(
      'F14 T084 R-11: %s не сохранено (запись ленты откатила транзакцию, 500) → запуска нет',
      async (name) => {
        // Любой возраст записи больше предела.
        const { app, s } = await appWith({ recordMaxAgeMs: -1 });
        const wish = await s.longIn(s.list2);

        await expectStatus(CHANGES[name].run(app, s, wish), 500);

        expect(run).not.toHaveBeenCalled();
      },
    );

    it('F14 T084 R-11: пачка очистки стоит → W-4, L-7, L-8, W-5 и FD-3 отвечают, не дожидаясь её', async () => {
      const app = await createMaintainedApp();
      ctx = app;
      const s = await setup(app);
      await fillExpired(s, 1);
      gate = batchOf(app.cleanupDb);
      app.maintenance.run();
      await gate.paused;

      const [first, second] = [await s.longIn(s.list2), await s.longIn(s.list2)];
      await expectStatus(CHANGES['W-4'].run(app, s, first), 200);
      await expectStatus(CHANGES['L-7'].run(app, s, first), 204);
      await expectStatus(CHANGES['L-8'].run(app, s, first), 204);
      await expectStatus(CHANGES['W-5'].run(app, s, second), 204);
      const asOf = new Date().toISOString();
      await expectStatus(markViewed(app, s.cookie, { asOf }), 204);

      expect(purgeExpiredFeed).toHaveBeenCalledTimes(1);
      gate.release();
      await app.maintenance.idle();
      expect(purgeExpiredFeed).toHaveBeenCalledTimes(2);
    });
  });
});
