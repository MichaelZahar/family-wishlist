import { sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';

// Проба настроек транзакции (F7, находка I-1 ревью безопасности T035; research.md R-4, R-7):
// триггер `BEFORE` на таблице, которую пишет действие, записывает `current_setting` того же
// соединения в отдельную таблицу. Так тест видит `statement_timeout` и `lock_timeout` внутри
// транзакции продукта после блокировки семьи, без точки внедрения в код продукта.
// Таблица, функция и триггер существуют только внутри `withSettingsProbe`: `dbSnapshot` других
// тестов их не видит.

// `hidden_reminder`, `INSERT` — F15 RM-2 (specs/008-event-reminders/research.md, R-5).
// `wish`, `feed_entry` — F14 W-4 и запись ленты (specs/009-updates-feed/research.md, R-3, N-5).
// `reservation` — F6 (specs/010-reservations/tasks.md, T011).
export type ProbedTable =
  'organization' | 'member' | 'user' | 'hidden_reminder' | 'wish' | 'feed_entry' | 'reservation';
export type ProbedEvent = 'INSERT' | 'UPDATE' | 'DELETE';

export type ProbedSettings = { statementTimeout: string; lockTimeout: string };

const PROBE_TABLE = 'f7_settings_probe';
const PROBE_FUNCTION = 'f7_settings_probe_fn';
const PROBE_TRIGGER = 'f7_settings_probe_trigger';

async function dropProbe(db: Db, table: ProbedTable): Promise<void> {
  await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${PROBE_TRIGGER} ON "${table}"`));
  await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${PROBE_FUNCTION}()`));
  await db.execute(sql.raw(`DROP TABLE IF EXISTS ${PROBE_TABLE}`));
}

// Значения настроек соединения пула вне транзакции — «до транзакции».
export async function sessionSettings(db: Db): Promise<ProbedSettings> {
  const { rows } = await db.execute<{ statement_timeout: string; lock_timeout: string }>(
    sql`SELECT current_setting('statement_timeout') AS statement_timeout,
               current_setting('lock_timeout') AS lock_timeout`,
  );
  const row = rows[0];
  if (!row) throw new Error('Проба: нет настроек соединения');

  return { statementTimeout: row.statement_timeout, lockTimeout: row.lock_timeout };
}

// `run` выполняется с триггером на `table` по `event`; результат — значения настроек в момент
// каждой записанной строки.
export async function withSettingsProbe<T>(
  db: Db,
  table: ProbedTable,
  event: ProbedEvent,
  run: () => Promise<T>,
): Promise<{ result: T; settings: ProbedSettings[] }> {
  await dropProbe(db, table);
  try {
    await db.execute(
      sql.raw(
        `CREATE TABLE ${PROBE_TABLE} (statement_timeout text NOT NULL, lock_timeout text NOT NULL)`,
      ),
    );
    await db.execute(
      sql.raw(`CREATE FUNCTION ${PROBE_FUNCTION}() RETURNS trigger LANGUAGE plpgsql AS $probe$
        BEGIN
          INSERT INTO ${PROBE_TABLE}
            VALUES (current_setting('statement_timeout'), current_setting('lock_timeout'));
          RETURN COALESCE(NEW, OLD);
        END
      $probe$`),
    );
    await db.execute(
      sql.raw(
        `CREATE TRIGGER ${PROBE_TRIGGER} BEFORE ${event} ON "${table}" ` +
          `FOR EACH ROW EXECUTE FUNCTION ${PROBE_FUNCTION}()`,
      ),
    );

    const result = await run();
    const { rows } = await db.execute<{ statement_timeout: string; lock_timeout: string }>(
      sql.raw(`SELECT statement_timeout, lock_timeout FROM ${PROBE_TABLE}`),
    );

    return {
      result,
      settings: rows.map((row) => ({
        statementTimeout: row.statement_timeout,
        lockTimeout: row.lock_timeout,
      })),
    };
  } finally {
    await dropProbe(db, table);
  }
}
