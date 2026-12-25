import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { inArray } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import { wish as wishTable } from '../../db/schema/index.js';
import { AppError, buildLoggerOptions } from '../../plugins/errors.js';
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
  shareWishlist,
  type TestFamily,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import {
  addWishes,
  closeTo,
  deleteWish,
  deleteWishlist,
  excludeWish,
  type FeedRequestOptions,
  feedRows,
  longAgo,
  markViewed,
  openTo,
  updateWish,
  wishBody,
} from '../../test/feed-requests.js';
import { send } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { pauseTransaction, type TxGate } from '../../test/tx-gate.js';
import type * as ChangeQueue from './change-queue.js';
import type { FeedLimits } from './record.js';

// F14 T103-9, T103-14 · очередь изменений через роуты W-4, W-5, L-7, L-8 (T103-9) и L-5, L-12, L-13 (T103-14,
// решение пользователя 2026-12-25, QR-1). Источник: specs/009-updates-feed/tasks.md T103-9, T103-14;
// spec.md FR-045, US2.15; research.md R-3, R-20, SR-2, QR-1; contracts/api.md, «Общие правила», «Порядок
// отказов», «Уточнения». Сама очередь без БД — `change-queue.test.ts`. Данные вымышленные (C14).
//
// Места занимают изменения, которые ждут строк желания, вишлиста или доступа: их держит отдельное
// соединение (`holdRows`). Третье изменение берёт свободные строки: без очереди оно прошло бы сразу. Ожидание — по состоянию:
// вызовы `run` и начатые задачи считает обёртка модуля очереди, ожидающих блокировку —
// `pg_stat_activity`, занятые соединения — счётчики пула. `ANSWER_LIMIT_MS` — только защита от
// зависшего теста.

const TIMEOUT_MS = 30_000;
const ANSWER_LIMIT_MS = 5_000;

const queueCalls = vi.hoisted(() => ({ entered: 0, started: 0 }));

vi.mock('./change-queue.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ChangeQueue>();

  return {
    ...actual,
    createChangeQueue: (...args: Parameters<typeof actual.createChangeQueue>) => {
      const queue = actual.createChangeQueue(...args);
      const run = queue.run.bind(queue);
      const counted = <T>(userId: string, task: () => Promise<T>): Promise<T> => {
        queueCalls.entered += 1;
        return run(userId, () => {
          queueCalls.started += 1;
          return task();
        });
      };
      return Object.assign(queue, { run: counted });
    },
  };
});

vi.mock('../../authz/policy.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Policy>()),
  assertCan: vi.fn(),
}));

const actualPolicy = await vi.importActual<typeof Policy>('../../authz/policy.js');
const assertCan = vi.mocked(policy.assertCan);

// Цели изменений одного набора: у каждого изменения своя.
type Targets = {
  toUpdate: TestWish;
  toDelete: TestWish;
  toAdd: TestWish;
  toExclude: TestWish;
  // Вишлисты без желаний: L-5 удаляет, L-12 открывает получателю, L-13 закрывает.
  toDrop: TestWishlist;
  toOpen: TestWishlist;
  toClose: TestWishlist;
};
type Pool = {
  cookie: string;
  // Заголовок `X-Profile-Id` для пула ребёнка.
  options: FeedRequestOptions;
  list: TestWishlist;
  recipientId: string;
  held: Targets;
  free: Targets;
};
type Change = {
  status: number;
  // Новых строк ленты.
  rows: number;
  send: (app: TestApp, pool: Pool, targets: Targets) => Promise<TestResponse>;
};

const CHANGES = {
  'W-4': {
    status: 200,
    rows: 1,
    send: (app, p, w) => updateWish(app, p.cookie, w.toUpdate, { price: '20' }, p.options),
  },
  'W-5': {
    status: 204,
    rows: 1,
    send: (app, p, w) => deleteWish(app, p.cookie, w.toDelete.id, p.options),
  },
  'L-7': {
    status: 204,
    rows: 1,
    send: (app, p, w) => addWishes(app, p.cookie, p.list.id, [w.toAdd.id], p.options),
  },
  'L-8': {
    status: 204,
    rows: 1,
    send: (app, p, w) => excludeWish(app, p.cookie, p.list.id, w.toExclude.id, p.options),
  },
  'L-5': {
    status: 204,
    rows: 0,
    send: (app, p, w) => deleteWishlist(app, p.cookie, w.toDrop.id, p.options),
  },
  'L-12': {
    status: 204,
    rows: 0,
    send: (app, p, w) => openTo(app, p.cookie, w.toOpen.id, [p.recipientId], p.options),
  },
  'L-13': {
    status: 204,
    rows: 0,
    send: (app, p, w) => closeTo(app, p.cookie, w.toClose.id, p.recipientId, p.options),
  },
} satisfies Record<string, Change>;
type ChangeName = keyof typeof CHANGES;
const NAMES = Object.keys(CHANGES) as ChangeName[];
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

describe('F14 T103-9, T103-14: не больше двух изменений пользователя одновременно (FR-045, US2.15, R-20)', () => {
  let ctx: TestApp | undefined;
  let cleaner: TestApp;
  // Наблюдатель — вне пула приложения: счётчики пула относятся только к запросам теста.
  let monitor: pg.Client;
  let holder: pg.Client | undefined;
  let gates: TxGate[] = [];
  let pending: Promise<unknown>[] = [];
  const chunks: string[] = [];

  beforeAll(async () => {
    cleaner = await createTestApp();
    monitor = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await monitor.connect();
  });

  beforeEach(async () => {
    chunks.length = 0;
    queueCalls.entered = 0;
    queueCalls.started = 0;
    assertCan.mockImplementation(actualPolicy.assertCan);
    await resetDb(cleaner.db);
  });

  // Держатель и паузы снимаются и после упавшего теста: иначе запросы и TRUNCATE ждали бы их.
  afterEach(async () => {
    for (const gate of gates.reverse()) gate.restore();
    gates = [];
    await releaseRows();
    await Promise.allSettled(pending);
    pending = [];
    await ctx?.close();
    ctx = undefined;
    assertCan.mockReset();
  });

  afterAll(async () => {
    await monitor.end();
    await resetDb(cleaner.db);
    await cleaner.close();
  });

  async function start(feedLimits: FeedLimits = {}, poolMax?: number): Promise<TestApp> {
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
      { feedLimits },
    );
    if (poolMax !== undefined) ctx.db.$client.options.max = poolMax;

    return ctx;
  }

  async function targets(
    app: TestApp,
    family: TestFamily,
    profileId: string,
    list: TestWishlist,
    recipientId: string,
  ): Promise<Targets> {
    const wish = () => createWish(app, { family, profileId, price: '10.00', currency: 'RUB' });
    const wishes = {
      toUpdate: await wish(),
      toDelete: await wish(),
      toAdd: await wish(),
      toExclude: await wish(),
    };
    for (const { id } of [wishes.toUpdate, wishes.toDelete, wishes.toExclude]) {
      await addToWishlist(app, { wishlistId: list.id, wishId: id, familyId: family.id });
    }
    const lists = {
      toDrop: await createWishlist(app, { family, profileId }),
      toOpen: await createWishlist(app, { family, profileId }),
      toClose: await createWishlist(app, { family, profileId }),
    };
    await shareWishlist(app, { family, wishlistId: lists.toClose.id, profileId: recipientId });

    return { ...wishes, ...lists };
  }

  // А — управляющий ребёнка, Б — другой участник; вишлисты всех троих открыты получателю.
  async function setup(app: TestApp) {
    const { family, admin: recipient } = await createFamily(app);
    const owner = await addMember(app, family);
    const neighbour = await addMember(app, family);
    const child = await createChildProfile(app, family, owner);
    const cookie = await sessionCookie(app, owner);

    async function pool(
      { profileId }: { profileId: string },
      poolCookie: string,
      options: FeedRequestOptions = {},
    ): Promise<Pool> {
      const list = await createWishlist(app, { family, profileId });
      await shareWishlist(app, {
        family,
        wishlistId: list.id,
        profileId: recipient.profileId,
        createdAt: longAgo(),
      });

      return {
        cookie: poolCookie,
        options,
        list,
        recipientId: recipient.profileId,
        held: await targets(app, family, profileId, list, recipient.profileId),
        free: await targets(app, family, profileId, list, recipient.profileId),
      };
    }

    return {
      owner,
      recipient,
      own: await pool(owner, cookie),
      child: await pool(child, cookie, { profileId: child.profileId }),
      other: await pool(neighbour, await sessionCookie(app, neighbour)),
    };
  }

  function track<T>(promise: Promise<T>): Promise<T> {
    pending.push(promise);
    return promise;
  }

  // Отдельное соединение держит строки, которые нужны изменениям `held` перечисленных пулов: желания,
  // вишлисты L-5 и L-12, доступ L-13.
  async function holdRows(...pools: Pool[]): Promise<void> {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    holder = client;
    await client.connect();
    await client.query('BEGIN');
    const lock = async (table: 'wish' | 'wishlist' | 'wishlist_share', ids: string[]) => {
      const column = table === 'wishlist_share' ? 'wishlist_id' : 'id';
      const { rowCount } = await client.query(
        `SELECT 1 FROM ${table} WHERE ${column} = ANY($1::uuid[]) ORDER BY ${column} FOR UPDATE`,
        [ids],
      );
      expect(rowCount, table).toBe(ids.length);
    };
    const held = pools.map((pool) => pool.held);
    await lock(
      'wish',
      held.flatMap((t) => [t.toUpdate.id, t.toDelete.id, t.toAdd.id, t.toExclude.id]),
    );
    await lock(
      'wishlist',
      held.flatMap((t) => [t.toDrop.id, t.toOpen.id]),
    );
    await lock(
      'wishlist_share',
      held.map((t) => t.toClose.id),
    );
  }

  async function releaseRows(): Promise<void> {
    const held = holder;
    holder = undefined;
    if (!held) return;
    await held.query('ROLLBACK');
    await held.end();
  }

  async function lockWaiters(): Promise<number> {
    const { rows } = await monitor.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    return rows[0]!.waiting;
  }

  const until = (check: () => void | Promise<void>) =>
    vi.waitFor(check, { timeout: ANSWER_LIMIT_MS, interval: 10 });

  const entered = (count: number) =>
    until(() => {
      expect(queueCalls.entered, 'изменений дошло до очереди').toBe(count);
    });

  const blocked = (count: number) =>
    until(async () => {
      expect(await lockWaiters(), 'изменений ждёт блокировку').toBe(count);
    });

  const busyConnections = (app: TestApp) => app.db.$client.totalCount - app.db.$client.idleCount;

  // Ответ, пока места заняты: без него тест падает, а не ждёт держателя.
  async function answered<T>(promise: Promise<T>, what = 'запрос'): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Нет ответа ${String(ANSWER_LIMIT_MS)} мс: ${what} ждёт`));
      }, ANSWER_LIMIT_MS);
    });
    try {
      return await Promise.race([promise, limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  // Изменение удерживаемых строк: занимает место и ждёт блокировку.
  const block = (app: TestApp, pool: Pool, name: ChangeName) =>
    track(CHANGES[name].send(app, pool, pool.held));
  // Изменение свободных строк: занятых мест нет — проходит сразу.
  const change = (app: TestApp, pool: Pool, name: ChangeName) =>
    track(CHANGES[name].send(app, pool, pool.free));

  // Две операции заняли места и ждут блокировку.
  async function occupy(
    app: TestApp,
    first: [Pool, ChangeName],
    second: [Pool, ChangeName],
  ): Promise<Promise<TestResponse>[]> {
    await holdRows(...new Set([first[0], second[0]]));
    const running = [block(app, ...first), block(app, ...second)];
    await blocked(2);

    return running;
  }

  // Очередь не пропустила никого сверх двух: задач начато две, соединений занято два, пула никто не ждёт.
  // Запросы соседа к БД дают ошибочно пропущенному изменению время дойти до БД.
  async function expectOnlyTwoRunning(app: TestApp, neighbour: Pool): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await answered(
        track(send(app, 'GET', '/api/wishes', undefined, { cookie: neighbour.cookie })),
        'сосед',
      );
      expect(response.statusCode).toBe(200);
    }
    expect(queueCalls.started, 'начатых изменений').toBe(2);
    expect(busyConnections(app), 'занятых соединений').toBe(2);
    expect(app.db.$client.waitingCount, 'ожидающих соединения').toBe(0);
    expect(await lockWaiters(), 'ожидающих блокировку').toBe(2);
  }

  const statusesOf = async (responses: Promise<TestResponse>[]) =>
    (await Promise.all(responses.map((response) => answered(response)))).map(
      ({ statusCode }) => statusCode,
    );

  function expectInternalError(response: TestResponse): void {
    expect(response.statusCode, response.body).toBe(500);
    expectEnvelope(response, 500, 'INTERNAL_ERROR');
  }

  describe('две операции заняли места', () => {
    it.each<[ChangeName, ChangeName, ChangeName]>([
      ['W-4', 'W-5', 'L-7'],
      ['W-5', 'L-7', 'L-8'],
      ['L-7', 'L-8', 'W-4'],
      ['L-8', 'W-4', 'W-5'],
      ['W-4', 'W-5', 'L-5'],
      ['W-4', 'W-5', 'L-12'],
      ['L-7', 'L-8', 'L-13'],
      ['L-12', 'L-5', 'W-4'],
      ['L-5', 'L-13', 'L-7'],
      ['L-13', 'L-12', 'L-5'],
    ])(
      'F14 T103-9, T103-14 FR-045, R-20: %s и %s ждут блокировку — %s того же пользователя не начинается и соединения не берёт; место освободилось — успех',
      async (first, second, third) => {
        const app = await start();
        const { own, other } = await setup(app);
        const running = await occupy(app, [own, first], [own, second]);

        const waiting = change(app, own, third);
        await entered(3);
        await expectOnlyTwoRunning(app, other);

        await releaseRows();
        expect(await statusesOf([...running, waiting])).toEqual(
          [first, second, third].map((name) => CHANGES[name].status),
        );
        expect(queueCalls.started).toBe(3);
        const rows = [first, second, third].reduce((sum, name) => sum + CHANGES[name].rows, 0);
        expect(await feedRows(app), 'записи ленты об изменениях').toHaveLength(rows);
      },
      TIMEOUT_MS,
    );

    it.each<[string, 'own' | 'child', 'own' | 'child', 'own' | 'child', ChangeName]>([
      ['два своих, третье — от имени ребёнка', 'own', 'own', 'child', 'W-4'],
      ['своё и от имени ребёнка, третье — своё', 'own', 'child', 'own', 'W-4'],
      ['два от имени ребёнка, третье — своё', 'child', 'child', 'own', 'W-4'],
      ['два своих, третье — от имени ребёнка', 'own', 'own', 'child', 'L-5'],
      ['два своих, третье — от имени ребёнка', 'own', 'own', 'child', 'L-12'],
      ['два своих, третье — от имени ребёнка', 'own', 'own', 'child', 'L-13'],
      ['два от имени ребёнка, третье — своё', 'child', 'child', 'own', 'L-5'],
      ['два от имени ребёнка, третье — своё', 'child', 'child', 'own', 'L-12'],
      ['два от имени ребёнка, третье — своё', 'child', 'child', 'own', 'L-13'],
    ])(
      'F14 T103-9, T103-14 FR-045, R-20: X-Profile-Id очередь не обходит — %s (%s, %s, %s: %s): ждёт',
      async (_name, first, second, third, name) => {
        const app = await start();
        const s = await setup(app);
        const running = await occupy(app, [s[first], 'W-4'], [s[second], 'W-5']);

        const waiting = change(app, s[third], name);
        await entered(3);
        await expectOnlyTwoRunning(app, s.other);

        await releaseRows();
        expect(await statusesOf([...running, waiting])).toEqual([200, 204, CHANGES[name].status]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T103-9 R-20: чужой X-Profile-Id и неверный путь — тоже после очереди; место освободилось — 404',
      async () => {
        const app = await start();
        const { own, other } = await setup(app);
        const running = await occupy(app, [own, 'W-4'], [own, 'L-8']);

        const foreign = track(
          deleteWish(app, own.cookie, own.free.toDelete.id, { profileId: UNKNOWN_ID }),
        );
        const badPath = track(deleteWish(app, own.cookie, 'not-a-uuid'));
        await entered(4);
        await expectOnlyTwoRunning(app, other);

        await releaseRows();
        expect(await statusesOf([...running, foreign, badPath])).toEqual([200, 204, 404, 404]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T103-9, T103-14 FR-045, US2.15: вне очереди — изменения другого пользователя и FD-3 того же',
      async () => {
        const app = await start();
        const { own, other } = await setup(app);
        const running = await occupy(app, [own, 'W-4'], [own, 'W-5']);
        const waiting = change(app, own, 'L-7');
        await entered(3);

        for (const name of NAMES) {
          const response = await answered(change(app, other, name), `${name} другого пользователя`);
          expect(response.statusCode, name).toBe(CHANGES[name].status);
        }
        const viewed = track(markViewed(app, own.cookie, { asOf: new Date().toISOString() }));
        expect((await answered(viewed, 'FD-3')).statusCode).toBe(204);

        // Третье изменение А всё ещё ждёт: начаты два его и все изменения Б.
        expect(queueCalls.started).toBe(2 + NAMES.length);
        await releaseRows();
        expect(await statusesOf([...running, waiting])).toEqual([200, 204, 204]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T103-9, T103-14 US2.15, SR-2, QR-1: пул из 3 соединений — 2 изменения идут и 14 ждут, а третье соединение свободно: другой пользователь читает и меняет',
      async () => {
        const app = await start({}, 3);
        const { own, child, other } = await setup(app);
        const running = await occupy(app, [own, 'W-4'], [own, 'W-5']);

        const waiting = [own, child].flatMap((pool) =>
          NAMES.map((name) => change(app, pool, name)),
        );
        await entered(2 + 2 * NAMES.length);
        await expectOnlyTwoRunning(app, other);
        expect((await answered(change(app, other, 'W-4'), 'W-4 соседа')).statusCode).toBe(200);
        expect(busyConnections(app)).toBe(2);

        await releaseRows();
        const expected = NAMES.map((name) => CHANGES[name].status);
        expect(await statusesOf([...running, ...waiting])).toEqual([
          200,
          204,
          ...expected,
          ...expected,
        ]);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T103-9, T103-14 R-20, C19, contracts «Порядок отказов»: 401 и 403 FORBIDDEN — без ожидания и до очереди',
      async () => {
        const app = await start();
        const { own } = await setup(app);
        const running = await occupy(app, [own, 'W-4'], [own, 'W-5']);
        const waiting = change(app, own, 'L-7');
        await entered(3);

        for (const name of NAMES) {
          const response = await answered(change(app, { ...own, cookie: '' }, name), `${name} 401`);
          expectEnvelope(response, 401, 'UNAUTHENTICATED');
        }
        assertCan.mockImplementation(() => {
          throw new AppError('FORBIDDEN');
        });
        for (const name of NAMES) {
          const response = await answered(change(app, own, name), `${name} 403`);
          expectEnvelope(response, 403, 'FORBIDDEN');
        }
        assertCan.mockImplementation(actualPolicy.assertCan);

        expect(queueCalls.entered, 'отказы до очереди не дошли').toBe(3);
        await releaseRows();
        expect(await statusesOf([...running, waiting])).toEqual([200, 204, 204]);
      },
      TIMEOUT_MS,
    );
  });

  describe('срок ожидания', () => {
    it.each(NAMES)(
      'F14 T103-9, T103-14 FR-045, C14: %s ждёт дольше срока — 500, данные и лента прежние, в журнале нет данных пользователя; повтор — успех',
      async (name) => {
        const app = await start({ queueWaitMs: 150 });
        const { own, owner } = await setup(app);
        const running = await occupy(app, [own, 'W-4'], [own, 'W-5']);
        const before = await dbSnapshot(cleaner.db);
        chunks.length = 0;

        // Места ещё заняты: держатель строки не отпускал.
        expectInternalError(await answered(change(app, own, name), name));

        expect(await dbSnapshot(cleaner.db)).toEqual(before);
        expect(queueCalls.started).toBe(2);
        expectSafeLog(owner, own);

        await releaseRows();
        expect(await statusesOf(running)).toEqual([200, 204]);
        const retry = await answered(change(app, own, name), 'повтор');
        expect(retry.statusCode).toBe(CHANGES[name].status);
        expect(await feedRows(app)).toHaveLength(2 + CHANGES[name].rows);
      },
      TIMEOUT_MS,
    );

    // Ошибка очереди записана в журнал одна и без данных пользователя.
    function expectSafeLog(owner: TestUser, own: Pool): void {
      const errors = chunks
        .join('')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => (JSON.parse(line) as { err?: { message?: string } }).err)
        .filter((err) => err !== undefined);
      expect(errors).toHaveLength(1);
      expect(errors[0]?.message, 'ошибка очереди, а не БД').toEqual(expect.any(String));
      const text = JSON.stringify(errors);
      const { userId, profileId, email, displayName } = owner;
      for (const value of [userId, profileId, email, displayName, own.cookie, own.list.title]) {
        expect(text).not.toContain(value);
      }
      for (const { id, title } of Object.values(own.free)) {
        expect(text).not.toContain(id);
        expect(text).not.toContain(title);
      }
    }

    it(
      'F14 T103-9 R-3, R-20: ожидание в очереди дольше предела блокировок — успех: предел отсчитывается после очереди',
      async () => {
        const lockBudgetMs = 1_000;
        const app = await start({ lockBudgetMs });
        const { own } = await setup(app);
        // Места заняты перед COMMIT: предел блокировок там уже снят, а строк желаний он не пережил бы.
        const first = await pausedAtCommit(app, /^update "wish"/i, () => change(app, own, 'W-4'));
        const second = await pausedAtCommit(app, /^insert into "wishlist_item"/i, () =>
          change(app, own, 'L-7'),
        );

        const waiting = track(updateWish(app, own.cookie, own.held.toUpdate, { price: '30' }));
        await entered(3);
        // Здесь ожидание по времени — сам предмет проверки.
        await new Promise((resolve) => setTimeout(resolve, lockBudgetMs + 100));
        expect(queueCalls.started).toBe(2);

        for (const gate of gates) gate.release();
        expect(await statusesOf([first.response, second.response, waiting])).toEqual([
          200, 204, 200,
        ]);
      },
      TIMEOUT_MS,
    );

    // Изменение остановлено перед COMMIT своей транзакции. `match` у каждой паузы свой.
    async function pausedAtCommit(
      app: TestApp,
      match: RegExp,
      run: () => Promise<TestResponse>,
    ): Promise<{ response: Promise<TestResponse> }> {
      const gate = pauseTransaction(app.db, { at: 'commit', match });
      gates.push(gate);
      const response = run();
      await answered(gate.paused, 'пауза перед COMMIT');

      return { response };
    }
  });

  describe('место освобождается', () => {
    // Срок короткий: неосвобождённые места дали бы 500 вместо успеха. Попыток больше, чем мест.
    const LEAK_WAIT_MS = 500;
    const ATTEMPTS = 3;

    const MISSES: [string, (app: TestApp, own: Pool) => Promise<TestResponse>][] = [
      [
        'W-4 желания нет',
        (app, p) => updateWish(app, p.cookie, { ...p.free.toUpdate, id: UNKNOWN_ID }, {}),
      ],
      ['W-5 желания нет', (app, p) => deleteWish(app, p.cookie, UNKNOWN_ID)],
      ['L-7 вишлиста нет', (app, p) => addWishes(app, p.cookie, UNKNOWN_ID, [p.free.toAdd.id])],
      ['L-8 желания в вишлисте нет', (app, p) => excludeWish(app, p.cookie, p.list.id, UNKNOWN_ID)],
      ['L-5 вишлиста нет', (app, p) => deleteWishlist(app, p.cookie, UNKNOWN_ID)],
      ['L-12 вишлиста нет', (app, p) => openTo(app, p.cookie, UNKNOWN_ID, [p.recipientId])],
      ['L-13 доступа нет', (app, p) => closeTo(app, p.cookie, p.free.toOpen.id, p.recipientId)],
      ['W-5 неверный путь', (app, p) => deleteWish(app, p.cookie, 'not-a-uuid')],
      [
        'W-5 чужой X-Profile-Id',
        (app, p) => deleteWish(app, p.cookie, p.free.toDelete.id, { profileId: UNKNOWN_ID }),
      ],
    ];

    it.each(MISSES)(
      'F14 T103-9, T103-14 R-20: после 404 (%s) — следующее изменение проходит',
      async (_name, miss) => {
        const app = await start({ queueWaitMs: LEAK_WAIT_MS });
        const { own } = await setup(app);
        for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
          expectEnvelope(await answered(track(miss(app, own))), 404, 'NOT_FOUND');
        }
        // `404` получен внутри очереди, места были заняты.
        expect(queueCalls.started).toBe(ATTEMPTS);

        expect((await answered(change(app, own, 'W-4'))).statusCode).toBe(200);
      },
      TIMEOUT_MS,
    );

    it.each(NAMES)(
      'F14 T103-9, T103-14 R-20: после успеха и после ошибки БД (57014) в %s — следующее изменение проходит',
      async (name) => {
        const app = await start({ queueWaitMs: LEAK_WAIT_MS, lockBudgetMs: 100 });
        const { own } = await setup(app);
        await holdRows(own);
        for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
          expectInternalError(await answered(block(app, own, name)));
        }
        // Ошибка — из БД: до задачи дошли все три изменения.
        expect(queueCalls.started).toBe(ATTEMPTS);
        await releaseRows();

        for (const next of NAMES) {
          const response = await answered(change(app, own, next), next);
          expect(response.statusCode, next).toBe(CHANGES[next].status);
        }
      },
      TIMEOUT_MS,
    );
  });

  describe('сервер слушает порт', () => {
    type Answer = { status: number; body: string };
    type Sent = { answer: Promise<Answer>; abort: () => void };

    async function listen(app: TestApp): Promise<{ port: number; closed: () => number }> {
      let closed = 0;
      app.app.server.on('connection', (socket) => {
        socket.once('close', () => {
          closed += 1;
        });
      });
      await app.app.listen({ port: 0, host: '127.0.0.1' });

      return {
        port: (app.app.server.address() as AddressInfo).port,
        closed: () => closed,
      };
    }

    // Настоящий запрос на своём соединении: обрыв и остановку `inject` не показывает.
    function request(
      app: TestApp,
      port: number,
      method: 'PUT' | 'DELETE',
      path: string,
      cookie: string,
      body?: object,
    ): Sent {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const outgoing = http.request({
        host: '127.0.0.1',
        port,
        method,
        path,
        agent: false,
        headers: {
          cookie,
          origin: app.config.appUrl,
          ...(payload === undefined
            ? {}
            : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }),
        },
      });
      const answer = track(
        (async () => {
          const [incoming] = (await once(outgoing, 'response')) as [http.IncomingMessage];
          let text = '';
          for await (const chunk of incoming) text += String(chunk);
          return { status: incoming.statusCode ?? 0, body: text };
        })(),
      );
      // Обрыв — часть сценария: ошибку получает тот, кто ждёт ответ.
      answer.catch(() => undefined);
      outgoing.end(payload);

      return {
        answer,
        abort: () => {
          outgoing.destroy();
        },
      };
    }

    const edit = (app: TestApp, port: number, own: Pool, target: TestWish, price: string) =>
      request(
        app,
        port,
        'PUT',
        `/api/wishes/${target.id}`,
        own.cookie,
        wishBody(target, { price }),
      );
    const remove = (app: TestApp, port: number, own: Pool, target: TestWish) =>
      request(app, port, 'DELETE', `/api/wishes/${target.id}`, own.cookie);

    it(
      'F14 T103-9 R-20: клиент оборвал запросы — два начатых и ожидающий — места освобождаются, следующие изменения проходят',
      async () => {
        const app = await start({ queueWaitMs: 2_000 });
        const { own } = await setup(app);
        const { port, closed } = await listen(app);
        await holdRows(own);
        const sent = [
          edit(app, port, own, own.held.toUpdate, '20'),
          remove(app, port, own, own.held.toDelete),
        ];
        await blocked(2);
        sent.push(edit(app, port, own, own.held.toExclude, '20'));
        await entered(3);

        for (const { abort } of sent) abort();
        // Сервер увидел обрыв всех трёх соединений, пока места ещё заняты.
        await until(() => {
          expect(closed()).toBe(3);
        });
        for (const { answer } of sent) await expect(answer).rejects.toThrow();
        await releaseRows();

        for (const name of NAMES) {
          const response = await answered(change(app, own, name), name);
          expect(response.statusCode, name).toBe(CHANGES[name].status);
        }
        expect(busyConnections(app)).toBe(0);
      },
      TIMEOUT_MS,
    );

    it(
      'F14 T103-9 R-20: остановка — ожидающий получает 500, пока начатые изменения ещё идут; они сохранены; хук onClose, где закрывается пул, — после всех ответов',
      async () => {
        const app = await start();
        // События сервера: клиент в том же процессе видит ответ позже хука `onClose`.
        const events: string[] = [];
        app.app.server.on('request', (_request, response) => {
          response.once('finish', () => {
            events.push(`ответ ${String(response.statusCode)}`);
          });
        });
        // Как в `server.ts`: хук добавлен после `buildApp`.
        app.app.addHook('onClose', () => {
          events.push(`onClose, занято соединений ${String(busyConnections(app))}`);
        });
        const { own } = await setup(app);
        const { port } = await listen(app);
        await holdRows(own);
        const running = [
          edit(app, port, own, own.held.toUpdate, '20'),
          edit(app, port, own, own.held.toDelete, '20'),
        ];
        await blocked(2);
        const waiting = edit(app, port, own, own.free.toUpdate, '20');
        await entered(3);

        const closing = track(app.app.close());

        const refused = await answered(waiting.answer, 'ожидающий при остановке');
        expect(refused.status, refused.body).toBe(500);
        expect(JSON.parse(refused.body)).toEqual({
          error: { code: 'INTERNAL_ERROR', message: expect.any(String) as string },
        });
        expect(events).toEqual(['ответ 500']);
        expect(queueCalls.started).toBe(2);

        await releaseRows();
        for (const { answer } of running) expect((await answered(answer)).status).toBe(200);
        await answered(closing, 'остановка');
        expect(events).toEqual([
          'ответ 500',
          'ответ 200',
          'ответ 200',
          'onClose, занято соединений 0',
        ]);
        expect(await pricesOf([own.held.toUpdate, own.held.toDelete])).toEqual(['20.00', '20.00']);
        expect(await pricesOf([own.free.toUpdate])).toEqual(['10.00']);
      },
      TIMEOUT_MS,
    );

    // Чтение — вне остановленного приложения.
    async function pricesOf(wishes: TestWish[]): Promise<(string | null)[]> {
      const rows = await cleaner.db
        .select({ price: wishTable.price })
        .from(wishTable)
        .where(
          inArray(
            wishTable.id,
            wishes.map(({ id }) => id),
          ),
        );
      return rows.map(({ price }) => price);
    }
  });
});
