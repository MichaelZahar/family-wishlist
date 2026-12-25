import { sql, type SQL } from 'drizzle-orm';

import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/lock-limits.js';

// Время записи ленты и момент загрузки `asOf` (specs/009-updates-feed/research.md, R-5, R-3).

// I-9, N-3: предел от времени записи до проверки перед `COMMIT`. Нижняя граница `asOf` — 1 минута:
// запас 30 с.
export const RECORD_MAX_AGE_MS = 30_000;

// FR-041: срок записи.
const FEED_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

// Граница срока, включительно: одна для чтения (R-8, R-9) и очистки (R-11).
export function retainedSince(now: Date): Date {
  return new Date(now.getTime() - FEED_RETENTION_MS);
}

// Класс advisory-блокировок «лента пишется»; других advisory-блокировок в проекте нет.
const FEED_LOCK_CLASS = 0xf14;

// Ответ — `500 INTERNAL_ERROR`; транзакция откатывается.
export class RecordTooOldError extends Error {
  constructor() {
    super('Превышен предел от времени записи ленты до фиксации');
    this.name = 'RecordTooOldError';
  }
}

// Миллисекунды эпохи, вниз. Drizzle отдаёт timestamptz прямого запроса строкой.
function epochMs(time: SQL): SQL {
  return sql`floor(extract(epoch FROM ${time}) * 1000)::float8`;
}

async function databaseNowMs(tx: Tx): Promise<number> {
  const { rows } = await tx.execute<{ ms: number }>(
    sql`SELECT ${epochMs(sql`clock_timestamp()`)} AS ms`,
  );
  return rows[0]!.ms;
}

// Ставит метку семьи до конца транзакции и возвращает время записи — одно на операцию.
// Метка разделяемая, исключительно её не берёт никто: она никого не ждёт.
// Два запроса: время ДОЛЖНО быть взято после метки, порядок вычислений внутри одного `SELECT`
// PostgreSQL не гарантирует. Иначе `readAsOf` между ними не увидел бы метку, а запись получила бы
// время раньше `asOf` (FR-028).
export async function stampRecordTime(tx: Tx, familyId: string): Promise<Date> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock_shared(${FEED_LOCK_CLASS}::int, hashtext(${familyId}))`,
  );
  return new Date(await databaseNowMs(tx));
}

// Момент загрузки ленты: всё, что запишется позже, останется новым (FR-028).
// Вызывается ДО транзакции чтения страницы и вне её (N-1), поэтому принимает `Db`, а не `Tx`.
// `COALESCE` — внутри `min()` (N-6): держатель без `xact_start` считается самым старым.
// `objsubid = 2` — ключ из двух int4. `hashtext` двух семей может совпасть: `asOf` станет раньше,
// записи не теряются.
export async function readAsOf(db: Db, familyId: string): Promise<Date> {
  const { rows } = await db.execute<{ ms: number }>(sql`
    SELECT ${epochMs(sql`GREATEST(
             statement_timestamp() - interval '1 minute',
             LEAST(statement_timestamp(), min(COALESCE(a.xact_start, '-infinity')))
           )`)} - 1 AS ms
    FROM pg_locks l
    LEFT JOIN pg_stat_activity a ON a.pid = l.pid
    WHERE l.locktype = 'advisory'
      AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND l.classid = ${FEED_LOCK_CLASS}::int::oid
      AND l.objid = hashtext(${familyId})::oid
      AND l.objsubid = 2
      AND l.granted`);
  return new Date(rows[0]!.ms);
}

// Последний запрос перед `COMMIT` (R-3, I-9): изменение старше предела откатывается.
export async function assertRecordAge(
  tx: Tx,
  recordedAt: Date,
  maxAgeMs: number = RECORD_MAX_AGE_MS,
): Promise<void> {
  if ((await databaseNowMs(tx)) - recordedAt.getTime() > maxAgeMs) {
    throw new RecordTooOldError();
  }
}
