import type { FastifyServerOptions } from 'fastify';
import pg from 'pg';
import { expect } from 'vitest';

import { buildLoggerOptions } from '../plugins/errors.js';
import type { TestApp } from './app.js';
import type { TestResponse } from './http.js';
import { pauseTransaction, type TxGate, type TxGatePoint } from './tx-gate.js';

// Общие шаги тестов гонок ленты F14 (T024, T047) поверх `tx-gate.ts`. Первая операция
// останавливается перед COMMIT (`pausedAtCommit`) или на строке, которую держит отдельное соединение
// (`hold`, `holdShareLink`); вторая запускается, пока первая стоит. `expectStatuses` вместе с ответами
// проверяет журнал: `40P01` — взаимная блокировка, `23503` — нарушение FK.
//
// Приложение создаётся с `appOptions`, `cleanup` вызывается в `afterEach`.

const WAIT_LIMIT_MS = 3_000;

export function createRace(getCtx: () => TestApp) {
  let gate: TxGate | undefined;
  let holder: pg.Client | undefined;
  let started: Promise<TestResponse>[] = [];
  const chunks: string[] = [];

  const appOptions: FastifyServerOptions = {
    logger: {
      ...buildLoggerOptions(),
      stream: {
        write(chunk: string) {
          chunks.push(chunk);
        },
      },
    },
  };

  // Запрос, окончания которого `cleanup` дождётся и после упавшего теста.
  function start(pending: Promise<TestResponse>): Promise<TestResponse> {
    started.push(pending);
    return pending;
  }

  function pause(at: TxGatePoint, match: RegExp): TxGate {
    gate = pauseTransaction(getCtx().db, { at, match });
    return gate;
  }

  // Продолжить остановленную транзакцию.
  function resume(): void {
    gate?.release();
  }

  // Запускает операцию и останавливает её перед COMMIT.
  async function pausedAtCommit(
    match: RegExp,
    run: () => Promise<TestResponse>,
  ): Promise<{ pending: Promise<TestResponse>; client: pg.PoolClient }> {
    const paused = pause('commit', match);
    const pending = start(run());
    const first = await Promise.race([
      paused.paused.then(() => 'paused' as const),
      pending.then(() => 'finished' as const),
    ]);
    expect(first, 'операция не дошла до COMMIT своей транзакции').toBe('paused');

    return { pending, client: await paused.client };
  }

  // Отдельное соединение держит одну строку: `query` — SELECT … FOR ….
  async function hold(query: string, values: unknown[]): Promise<pg.Client> {
    holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await holder.connect();
    await holder.query('BEGIN');
    const { rowCount } = await holder.query(query, values);
    expect(rowCount, 'строка для держателя').toBe(1);

    return holder;
  }

  // Отдельное соединение держит ссылку вишлиста: каскад от вишлиста останавливается на ней.
  function holdShareLink(wishlistId: string): Promise<pg.Client> {
    return hold('SELECT id FROM share_link WHERE wishlist_id = $1 FOR UPDATE', [wishlistId]);
  }

  async function releaseHolder(): Promise<void> {
    const held = holder;
    holder = undefined;
    if (!held) return;
    await held.query('ROLLBACK');
    await held.end();
  }

  // Ждёт, пока блокировку ждут `count` сеансов или пока завершится `pending`.
  async function waitersOrSettled(
    count: number,
    pending: Promise<unknown>,
  ): Promise<'waiting' | 'settled'> {
    let settled = false;
    void pending.finally(() => {
      settled = true;
    });
    const deadline = performance.now() + WAIT_LIMIT_MS;

    while (performance.now() < deadline) {
      if (settled) return 'settled';
      const { rows } = await getCtx().db.$client.query<{ waiting: number }>(
        `SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if ((rows[0]?.waiting ?? 0) >= count) return 'waiting';
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Нет ${String(count)} ожидающих блокировку, и запрос не завершился`);
  }

  // Коды ошибок БД, попавших в журнал: `40P01`, `23503`, `57014`.
  function loggedErrorCodes(): unknown[] {
    return chunks
      .join('')
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => JSON.parse(line) as { err?: { code?: unknown; type?: unknown } })
      .filter(({ err }) => err !== undefined)
      .map(({ err }) => err?.code ?? err?.type);
  }

  // Сначала журнал: при падении виден код ошибки БД, а не только статус 500.
  function expectStatuses(responses: TestResponse[], statuses: number[]): void {
    expect(loggedErrorCodes(), 'ошибки в журнале').toEqual([]);
    expect(responses.map(({ statusCode }) => statusCode)).toEqual(statuses);
  }

  // Держатель отпускает строки и запросы завершаются и после упавшего теста: иначе TRUNCATE ждал бы их.
  async function cleanup(): Promise<void> {
    gate?.restore();
    gate = undefined;
    await releaseHolder();
    await Promise.allSettled(started);
    started = [];
    chunks.length = 0;
  }

  return {
    appOptions,
    start,
    pause,
    pausedAtCommit,
    resume,
    hold,
    holdShareLink,
    releaseHolder,
    waitersOrSettled,
    expectStatuses,
    cleanup,
  };
}
