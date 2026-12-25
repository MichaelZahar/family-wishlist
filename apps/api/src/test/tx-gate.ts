import type pg from 'pg';

import type { Db } from '../db/client.js';

// Пауза транзакции приложения для тестов гонок (specs/006-wishlist-access/tasks.md T037 S-2,
// T038 S-3). Транзакции Drizzle на пуле `pg` идут через `pool.connect()` и `BEGIN`; помощник
// подменяет `connect` пула и останавливает первую подходящую транзакцию в выбранной точке до
// `release()`. Остальные запросы и транзакции идут без изменений. Продуктовый код не меняется.
//
//   'first-query' — перед первым запросом транзакции, текст которого подходит под `match`:
//                   транзакция уже начата (`BEGIN` выполнен, `now()` зафиксирован), строки ещё
//                   не заблокированы;
//   'commit'      — перед `COMMIT` транзакции, в которой был запрос под `match`: изменения
//                   сделаны, блокировки держатся.

export type TxGatePoint = 'first-query' | 'commit';

export type TxGate = {
  // Транзакция остановлена в точке.
  readonly paused: Promise<void>;
  // Соединение остановленной транзакции: держатель блокировок для `waitUntilBlockedBy`
  // (`lock-wait.ts`). Запрос через него идёт внутри остановленной транзакции, мимо паузы.
  readonly client: Promise<pg.PoolClient>;
  // Продолжить остановленную транзакцию.
  release(): void;
  // Снять подмену: `connect` пула и `query` обёрнутых соединений — исходные.
  restore(): void;
};

type Query = (...args: unknown[]) => unknown;

function textOf(config: unknown): string {
  if (typeof config === 'string') return config;
  if (typeof config === 'object' && config !== null) {
    const text: unknown = (config as { text?: unknown }).text;
    if (typeof text === 'string') return text;
  }
  return '';
}

export function pauseTransaction(
  db: Db,
  { at, match }: { at: TxGatePoint; match: RegExp },
): TxGate {
  const pool = db.$client;
  const connect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
  const wrapped: { client: pg.PoolClient; query: Query }[] = [];

  let armed = true;
  let markPaused!: (client: pg.PoolClient) => void;
  let release!: () => void;
  const pausedClient = new Promise<pg.PoolClient>((resolve) => {
    markPaused = resolve;
  });
  const paused = pausedClient.then(() => undefined);
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  function wrap(client: pg.PoolClient): pg.PoolClient {
    const query = Reflect.get(client, 'query') as Query;
    let inTx = false;
    let matched = false;

    wrapped.push({ client, query });
    (client as unknown as { query: Query }).query = (...args: unknown[]) => {
      const text = textOf(args[0]).trim();
      const run = () => query.apply(client, args);

      if (/^begin\b/i.test(text)) {
        inTx = true;
        matched = false;
        return run();
      }
      if (/^(commit|rollback)\b/i.test(text)) {
        const pause = armed && inTx && matched && at === 'commit' && /^commit\b/i.test(text);
        inTx = false;
        if (pause) {
          armed = false;
          markPaused(client);
          return gate.then(run);
        }
        return run();
      }
      if (armed && inTx && match.test(text)) {
        const first = !matched;
        matched = true;
        if (at === 'first-query' && first) {
          armed = false;
          markPaused(client);
          return gate.then(run);
        }
      }
      return run();
    };

    return client;
  }

  const originalConnect: unknown = Reflect.get(pool, 'connect');
  Reflect.set(pool, 'connect', (...args: unknown[]) => {
    // Колбэк-форма — внутренний вызов `pool.query`: без подмены.
    if (typeof args[0] === 'function' || !armed) return connect(...args);
    return (connect() as Promise<pg.PoolClient>).then(wrap);
  });

  return {
    paused,
    client: pausedClient,
    release,
    restore() {
      release();
      Reflect.set(pool, 'connect', originalConnect);
      for (const { client, query } of wrapped.splice(0)) {
        (client as unknown as { query: Query }).query = query;
      }
    },
  };
}

// Отсрочка запросов приложения для гонок без транзакции (F6 T044, S-6): каждый следующий запрос пула
// ждёт завершения `change`. `change` ДОЛЖЕН идти через другой пул, иначе он ждёт сам себя.
// Возвращает функцию отмены подмены.
export function delayQueriesUntil(db: Db, change: () => Promise<unknown>): () => void {
  const pool = db.$client;
  const connect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
  const original: unknown = Reflect.get(pool, 'connect');
  const ready = change();

  Reflect.set(pool, 'connect', (...args: unknown[]) => {
    const [callback] = args;
    // Колбэк-форма — внутренний вызов `pool.query`.
    if (typeof callback === 'function') {
      ready.then(
        () => connect(callback),
        (error: unknown) => (callback as (error: unknown) => void)(error),
      );
      return undefined;
    }
    return ready.then(() => connect());
  });

  return () => {
    Reflect.set(pool, 'connect', original);
  };
}

// Ждёт, пока в БД появится сеанс, ожидающий блокировку, или пока завершится `settled`.
// Тест гонки так отличает «второй запрос ждёт блокировку» от «второй запрос прошёл мимо неё».
export async function waitForLockWaitOrSettle(
  db: Db,
  settled: Promise<unknown>,
  timeoutMs = 5_000,
): Promise<'lock-wait' | 'settled'> {
  let done = false;
  void settled.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  const pool = db.$client;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (done) return 'settled';
    const { rows } = await pool.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
       WHERE datname = current_database() AND wait_event_type = 'Lock'`,
    );
    if ((rows[0]?.waiting ?? 0) > 0) return 'lock-wait';
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('waitForLockWaitOrSettle: нет ожидания блокировки и запрос не завершился');
}
