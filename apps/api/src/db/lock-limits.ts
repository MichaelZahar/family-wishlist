import { sql } from 'drizzle-orm';

import type { Db } from './client.js';

// Пределы ожидания блокировки строки в транзакции (specs/005-admin-panel/research.md, R-4, R-7;
// ревью плана S-6, ревью T035 I-1). Общие для
// `lockFamily` (modules/family/lock-limits.ts), RM-2 (modules/reminders/repository.ts) и FD-3
// (modules/feed/repository.ts). `lockBudget` (modules/feed/lock-budget.ts) ставит свой предел и берёт
// отсюда только `restoreStatementTimeout`.
// Истечение — `55P03` или `57014`, ответ `500 INTERNAL_ERROR` штатного обработчика; транзакция
// откатывается, ничего не изменено.

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const LOCK_TIMEOUT = '5s';

// `lock_timeout` действует на каждую попытку взять блокировку отдельно. Второй ожидающий сначала
// ждёт блокировку кортежа у первого ожидающего, а получив её после его `55P03`, заново ждёт
// удерживающую транзакцию: без предела на сам запрос блокировки ожидание доходит до 2 × 5 с.
// Предел запроса чуть больше `lock_timeout`, чтобы одиночное ожидание кончалось `55P03`; после
// блокировки он снимается — долгий каскад E-12 не обрывается (R-4, «Alternatives»).
export const LOCK_STATEMENT_TIMEOUT = '5500ms';

// Первый запрос транзакции `lockFamily`, RM-2, FD-3 (P-23). Значения — константы модуля: `SET` не
// принимает параметров запроса.
export async function applyLockLimits(tx: Tx): Promise<void> {
  await tx.execute(
    sql.raw(
      `SELECT set_config('lock_timeout', '${LOCK_TIMEOUT}', true), ` +
        `set_config('statement_timeout', '${LOCK_STATEMENT_TIMEOUT}', true)`,
    ),
  );
}

// Сразу после запроса, взявшего последнюю блокировку (`lockFamily`, RM-2, `lockBudget`):
// `statement_timeout` — значение соединения, `lock_timeout` остаётся до конца транзакции.
export async function restoreStatementTimeout(tx: Tx): Promise<void> {
  await tx.execute(sql.raw('SET LOCAL statement_timeout = DEFAULT'));
}
