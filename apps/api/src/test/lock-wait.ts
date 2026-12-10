import type pg from 'pg';

import type { TestApp } from './app.js';

// Ожидание блокировки строки семьи в детерминированных тестах R-4, S-3 (E-11, E-12 —
// `last-admin.test.ts`) и S-1 T062 (E-13 — `rename.test.ts`): второе соединение `holder` — отдельный
// клиент `pg` вне пула приложения — держит `FOR NO KEY UPDATE`. Гонки E-12 с F5 (`remove-race.test.ts`):
// держатель — соединение транзакции приложения, остановленной `pauseTransaction` (`tx-gate.ts`).
export const LOCK_WAIT_LIMIT_MS = 2000;
export const LOCK_POLL_MS = 20;

// Запрос приложения ждёт блокировку, которую держит `holder`: `pg_blocking_pids` ожидающего
// содержит процесс `holder`. Опрос — через пул приложения, не через `holder`: внутри транзакции
// `pg_stat_activity` читается из снимка, взятого первым обращением. Предел — 2 с.
export async function waitUntilBlockedBy(ctx: TestApp, holder: pg.ClientBase): Promise<void> {
  const { rows: pids } = await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  const holderPid = pids[0]?.pid;
  const started = performance.now();

  for (;;) {
    const { rows } = await ctx.db.$client.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database()
          AND state = 'active'
          AND wait_event_type = 'Lock'
          AND $1::int = ANY (pg_blocking_pids(pid))`,
      [holderPid],
    );

    if ((rows[0]?.waiting ?? 0) > 0) return;
    if (performance.now() - started > LOCK_WAIT_LIMIT_MS) {
      throw new Error(`Запрос не ждёт блокировку, которую держит holder, ${LOCK_WAIT_LIMIT_MS} мс`);
    }
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }
}
