import { eq, sql } from 'drizzle-orm';

import type { Db } from '../../db/client.js';
import { organization } from '../../db/schema/index.js';

// Пределы ожидания блокировки строки семьи для E-11, E-12, E-13 (specs/005-admin-panel/research.md,
// R-4, R-7; ревью плана S-6, ревью T035 I-1). Истечение — `55P03` или `57014`, ответ
// `500 INTERNAL_ERROR` штатного обработчика; транзакция откатывается, ничего не изменено.

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const LOCK_TIMEOUT = '5s';

// `lock_timeout` действует на каждую попытку взять блокировку отдельно. Второй ожидающий сначала
// ждёт блокировку кортежа у первого ожидающего, а получив её после его `55P03`, заново ждёт
// удерживающую транзакцию: без предела на сам запрос блокировки ожидание доходит до 2 × 5 с.
// Предел запроса чуть больше `lock_timeout`, чтобы одиночное ожидание кончалось `55P03`; после
// блокировки он снимается — долгий каскад E-12 не обрывается (R-4, «Alternatives»).
export const LOCK_STATEMENT_TIMEOUT = '5500ms';

// Первый запрос транзакции. Значения — константы модуля: `SET` не принимает параметров запроса.
export async function applyLockLimits(tx: Tx): Promise<void> {
  await tx.execute(
    sql.raw(
      `SELECT set_config('lock_timeout', '${LOCK_TIMEOUT}', true), ` +
        `set_config('statement_timeout', '${LOCK_STATEMENT_TIMEOUT}', true)`,
    ),
  );
}

// Сразу после запроса, взявшего блокировку семьи: `statement_timeout` — значение соединения,
// `lock_timeout` остаётся до конца транзакции.
export async function restoreStatementTimeout(tx: Tx): Promise<void> {
  await tx.execute(sql.raw('SET LOCAL statement_timeout = DEFAULT'));
}

// Первые запросы транзакции E-11, E-12, E-13 (R-4, R-7): пределы, блокировка строки семьи, снятие
// предела запроса. `FOR NO KEY UPDATE`, а не `FOR UPDATE`: вставки с FK на `organization`
// (`FOR KEY SHARE`) её не ждут; `UPDATE organization` без изменения ключа берёт ту же блокировку.
// `false` — строки семьи нет.
export async function lockFamily(tx: Tx, familyId: string): Promise<boolean> {
  await applyLockLimits(tx);

  const [family] = await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, familyId))
    .for('no key update');

  await restoreStatementTimeout(tx);

  return family !== undefined;
}
