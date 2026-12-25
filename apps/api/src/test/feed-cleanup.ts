import { sql } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import type { TestApp } from './app.js';
import type { TestFamily, TestUser, TestWishlist } from './factories.js';

// Помощники тестов очистки ленты F14 (specs/009-updates-feed/research.md, R-11): большие наборы строк
// одним запросом, учёт пачек удаления, приложение с журналом в памяти. Данные вымышленные (C14).

// `entries` записей «изменена цена» одного желания у одного получателя, по строке на вишлист. Первая
// запись — `newestAt`, каждая следующая раньше на `stepMs`, по умолчанию 1 мс. Желание уже в вишлистах,
// доступ открыт.
export async function fillFeed(
  ctx: Pick<TestApp, 'db'>,
  opts: {
    family: TestFamily;
    recipient: Pick<TestUser, 'profileId'>;
    lists: readonly Pick<TestWishlist, 'id'>[];
    wishId: string;
    entries: number;
    newestAt: Date;
    stepMs?: number;
  },
): Promise<void> {
  const { family, recipient, lists, wishId, entries, newestAt, stepMs = 1 } = opts;
  const listIds = sql.join(
    lists.map(({ id }) => sql`(${id}::uuid)`),
    sql`, `,
  );

  await ctx.db.execute(sql`
    INSERT INTO feed_entry (entry_id, wishlist_id, wish_id, recipient_profile_id, family_id, type,
                            created_at, occurred_at, changed_fields, live_wish_id)
    SELECT e.id, l.id, ${wishId}::uuid, ${recipient.profileId}::uuid, ${family.id}::uuid,
           'wish_updated', e.at, e.at, ARRAY['price'], ${wishId}::uuid
      FROM (SELECT gen_random_uuid() AS id,
                   ${newestAt.toISOString()}::timestamptz - n * ${stepMs}::float8 * interval '1 millisecond' AS at
              FROM generate_series(0, ${entries}::int - 1) AS n) AS e
     CROSS JOIN (VALUES ${listIds}) AS l(id)`);
}

// Число строк ленты; `profileId` — только этого получателя.
export async function countRows(ctx: Pick<TestApp, 'db'>, profileId?: string): Promise<number> {
  const { rows } = await ctx.db.execute<{ total: number }>(
    sql`SELECT count(*)::int AS total FROM feed_entry
         WHERE ${profileId === undefined ? sql`true` : sql`recipient_profile_id = ${profileId}`}`,
  );

  return rows[0]!.total;
}

// Транзакция, которая удаляла строки ленты.
export type DeleteBatch = { rows: number; statementTimeout: string };

const PROBE = 'f14_delete_probe';

// `run` выполняется с триггером на удаление из `feed_entry`: по элементу на каждую зафиксированную
// транзакцию с удалёнными строками. Таблица и триггер существуют только внутри вызова.
export async function withDeleteProbe<T>(
  db: Db,
  run: () => Promise<T>,
): Promise<{ result: T; batches: DeleteBatch[] }> {
  const drop = async () => {
    await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${PROBE} ON feed_entry`));
    await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${PROBE}_fn()`));
    await db.execute(sql.raw(`DROP TABLE IF EXISTS ${PROBE}`));
  };

  await drop();
  try {
    await db.execute(
      sql.raw(`CREATE TABLE ${PROBE} (tx xid8 NOT NULL, rows int NOT NULL, timeout text NOT NULL)`),
    );
    await db.execute(
      sql.raw(`CREATE FUNCTION ${PROBE}_fn() RETURNS trigger LANGUAGE plpgsql AS $probe$
        BEGIN
          INSERT INTO ${PROBE}
            SELECT pg_current_xact_id(), count(*), current_setting('statement_timeout') FROM gone;
          RETURN NULL;
        END
      $probe$`),
    );
    await db.execute(
      sql.raw(`CREATE TRIGGER ${PROBE} AFTER DELETE ON feed_entry
        REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION ${PROBE}_fn()`),
    );

    const result = await run();
    const { rows } = await db.execute<{ rows: number; timeout: string }>(
      sql.raw(`SELECT sum(rows)::int AS rows, max(timeout) AS timeout FROM ${PROBE}
        GROUP BY tx HAVING sum(rows) > 0`),
    );

    return {
      result,
      batches: rows.map((row) => ({ rows: row.rows, statementTimeout: row.timeout })),
    };
  } finally {
    await drop();
  }
}

// `run` выполняется с триггером, который отклоняет любое удаление строки ленты ошибкой с текстом
// `message` и названием желания в DETAIL.
export async function withFailingDelete<T>(
  db: Db,
  message: string,
  run: () => Promise<T>,
): Promise<T> {
  const name = 'f14_failing_delete';
  const drop = async () => {
    await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${name} ON feed_entry`));
    await db.execute(sql.raw(`DROP FUNCTION IF EXISTS ${name}_fn()`));
  };

  await drop();
  try {
    await db.execute(
      sql.raw(`CREATE FUNCTION ${name}_fn() RETURNS trigger LANGUAGE plpgsql AS $failing$
        BEGIN
          RAISE EXCEPTION '${message}'
            USING DETAIL = (SELECT title FROM wish WHERE id = OLD.wish_id);
        END
      $failing$`),
    );
    await db.execute(
      sql.raw(`CREATE TRIGGER ${name} BEFORE DELETE ON feed_entry
        FOR EACH ROW EXECUTE FUNCTION ${name}_fn()`),
    );

    return await run();
  } finally {
    await drop();
  }
}

// Журнал в памяти: строки JSON, как их пишет приложение.
export type LogLine = Record<string, unknown> & { level: number };

export function memoryLog() {
  const chunks: string[] = [];
  const text = () => chunks.join('');

  return {
    stream: {
      write(chunk: string) {
        chunks.push(chunk);
      },
    },
    text,
    // Записи уровня `error` и выше.
    errors: () =>
      text()
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as LogLine)
        .filter(({ level }) => level >= 50),
    clear: () => {
      chunks.length = 0;
    },
  };
}
