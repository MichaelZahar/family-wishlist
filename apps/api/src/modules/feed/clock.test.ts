import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDb, type Db } from '../../db/client.js';
import type { Tx } from '../../db/lock-limits.js';
import { createTestDb } from '../../test/db.js';
import {
  assertRecordAge,
  readAsOf,
  RECORD_MAX_AGE_MS,
  RecordTooOldError,
  stampRecordTime,
} from './clock.js';

// F14 T018: время записи, метка «лента пишется» и `asOf` (specs/009-updates-feed/research.md, R-5,
// R-3; N-1, N-3, N-6, I-9; FR-028). Таблицы не нужны: метка — advisory-блокировка семьи.
//
// Возраст держателя подменяется, минуты тест не ждёт: `readAsOf` идёт через соединения с
// `search_path = <схема пробы>, pg_catalog, public`, где лежит своё представление
// `pg_stat_activity`. Продукт ДОЛЖЕН обращаться к `pg_stat_activity` без имени схемы, как в R-5.

const PROBE_SCHEMA = 'f14_clock_probe';
const FAMILY_A = '00000000-0000-4000-8000-0000000000a1';
const FAMILY_B = '00000000-0000-4000-8000-0000000000b1';
const MINUTE_MS = 60_000;

type Holder = {
  recordedAt: Date;
  pid: number;
  // Начало транзакции, миллисекунды эпохи, вниз.
  startedMs: number;
  // Завершить транзакцию держателя; `rollback` — откатом.
  finish(outcome?: 'commit' | 'rollback'): Promise<void>;
};

// Время БД в миллисекундах эпохи, вниз.
async function dbNowMs(db: Db | Tx): Promise<number> {
  const { rows } = await db.execute<{ ms: number }>(
    sql`SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms`,
  );
  return rows[0]!.ms;
}

describe('F14 T018 время записи и asOf (R-5)', () => {
  let db: Db;
  let pool: pg.Pool;
  let probed: ReturnType<typeof createDb>;
  let holders: Holder[] = [];

  beforeAll(async () => {
    ({ db, pool } = createTestDb());
    await db.execute(sql.raw(`DROP SCHEMA IF EXISTS ${PROBE_SCHEMA} CASCADE`));
    await db.execute(sql.raw(`CREATE SCHEMA ${PROBE_SCHEMA}`));
    // Держателя нет в таблице — строка без изменений; `hidden` — строки нет; иначе — свой `xact_start`.
    await db.execute(
      sql.raw(`CREATE TABLE ${PROBE_SCHEMA}.override
        (pid int PRIMARY KEY, hidden boolean NOT NULL, xact_start timestamptz)`),
    );
    await db.execute(
      sql.raw(`CREATE VIEW ${PROBE_SCHEMA}.pg_stat_activity AS
        SELECT a.datid, a.datname, a.pid, a.usename, a.application_name, a.backend_start,
               CASE WHEN o.pid IS NULL THEN a.xact_start ELSE o.xact_start END AS xact_start,
               a.state, a.backend_type
        FROM pg_catalog.pg_stat_activity a
        LEFT JOIN ${PROBE_SCHEMA}.override o ON o.pid = a.pid
        WHERE o.hidden IS NOT TRUE`),
    );

    const url = new URL(process.env.DATABASE_URL_TEST!);
    url.searchParams.set('options', `-c search_path=${PROBE_SCHEMA},pg_catalog,public`);
    probed = createDb(url.toString());
  });

  beforeEach(async () => {
    await Promise.all(holders.map((holder) => holder.finish()));
    holders = [];
    await db.execute(sql.raw(`TRUNCATE ${PROBE_SCHEMA}.override`));
  });

  afterAll(async () => {
    await Promise.all(holders.map((holder) => holder.finish()));
    await probed.pool.end();
    await db.execute(sql.raw(`DROP SCHEMA IF EXISTS ${PROBE_SCHEMA} CASCADE`));
    await pool.end();
  });

  // Незавершённое изменение семьи: транзакция поставила метку и держит её до `finish`.
  async function holdMark(familyId: string): Promise<Holder> {
    let open!: (value: Omit<Holder, 'finish'>) => void;
    let fail!: (reason: unknown) => void;
    let end!: (outcome: 'commit' | 'rollback') => void;
    const opened = new Promise<Omit<Holder, 'finish'>>((resolve, reject) => {
      open = resolve;
      fail = reject;
    });
    const ended = new Promise<'commit' | 'rollback'>((resolve) => {
      end = resolve;
    });

    const done = db
      .transaction(async (tx) => {
        // Метка никого не ждёт: иначе — `55P03`, а не зависший тест.
        await tx.execute(sql`SET LOCAL lock_timeout = '1s'`);
        const { rows } = await tx.execute<{ pid: number; started: number }>(
          sql`SELECT pg_backend_pid() AS pid,
                     floor(extract(epoch FROM now()) * 1000)::float8 AS started`,
        );
        const recordedAt = await stampRecordTime(tx, familyId);
        open({ recordedAt, pid: rows[0]!.pid, startedMs: rows[0]!.started });

        if ((await ended) === 'rollback') throw new Error('откат держателя');
      })
      .catch(fail);

    const holder: Holder = {
      ...(await opened),
      finish: async (outcome = 'commit') => {
        end(outcome);
        await done;
      },
    };
    holders.push(holder);
    return holder;
  }

  async function overrideStart(holder: Holder, xactStart: Date | string | null): Promise<void> {
    const value = xactStart instanceof Date ? xactStart.toISOString() : xactStart;
    await db.execute(
      sql`INSERT INTO ${sql.identifier(PROBE_SCHEMA)}.override (pid, hidden, xact_start)
          VALUES (${holder.pid}, false, ${value})`,
    );
  }

  async function hideActivity(holder: Holder): Promise<void> {
    await db.execute(
      sql`INSERT INTO ${sql.identifier(PROBE_SCHEMA)}.override (pid, hidden) VALUES (${holder.pid}, true)`,
    );
  }

  // `asOf` между двумя чтениями времени БД: «время БД − lag» с точностью до 1 мс.
  async function expectLag(familyId: string, lagMs: number): Promise<void> {
    const before = await dbNowMs(db);
    const asOf = await readAsOf(probed.db, familyId);
    const after = await dbNowMs(db);

    expect(asOf).toBeInstanceOf(Date);
    expect(asOf.getTime()).toBeGreaterThanOrEqual(before - lagMs - 1);
    expect(asOf.getTime()).toBeLessThanOrEqual(after - lagMs - 1);
  }

  describe('время записи: stampRecordTime', () => {
    it('F14 T018 R-5: время записи — clock_timestamp() БД, а не начало транзакции', async () => {
      const { started, before, recordedAt, after } = await db.transaction(async (tx) => {
        const { rows } = await tx.execute<{ started: number }>(
          sql`SELECT floor(extract(epoch FROM now()) * 1000)::float8 AS started, pg_sleep(0.05)`,
        );
        const from = await dbNowMs(tx);
        const time = await stampRecordTime(tx, FAMILY_A);
        return {
          started: rows[0]!.started,
          before: from,
          recordedAt: time,
          after: await dbNowMs(tx),
        };
      });

      expect(recordedAt).toBeInstanceOf(Date);
      expect(recordedAt.getTime()).toBeGreaterThanOrEqual(started + 50);
      expect(recordedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(recordedAt.getTime()).toBeLessThanOrEqual(after);
    });

    it('F14 T018 R-5: метка никого не ждёт — вторая операция той же семьи ставит её при незавершённой первой', async () => {
      const first = await holdMark(FAMILY_A);

      // `holdMark` ждёт не дольше `lock_timeout` 1 с и отклоняется с 55P03.
      const second = await holdMark(FAMILY_A);

      expect(second.pid).not.toBe(first.pid);
      expect(second.recordedAt.getTime()).toBeGreaterThanOrEqual(first.recordedAt.getTime());
    });
  });

  describe('момент загрузки: readAsOf', () => {
    it('F14 T018 FR-028: держателей нет — время БД − 1 мс, до миллисекунды', async () => {
      await expectLag(FAMILY_A, 0);
    });

    it('F14 T018 FR-028: держатель метки семьи — начало его транзакции − 1 мс; время записи позже asOf', async () => {
      const holder = await holdMark(FAMILY_A);

      const asOf = await readAsOf(probed.db, FAMILY_A);

      expect(asOf.getTime()).toBe(holder.startedMs - 1);
      expect(holder.recordedAt.getTime()).toBeGreaterThan(asOf.getTime());
    });

    it('F14 T018 R-5: без подмены pg_stat_activity — тот же результат', async () => {
      const holder = await holdMark(FAMILY_A);

      const asOf = await readAsOf(db, FAMILY_A);

      expect(asOf.getTime()).toBe(holder.startedMs - 1);
    });

    it('F14 T018 R-5: доли миллисекунды отбрасываются вниз, затем вычитается 1 мс', async () => {
      const holder = await holdMark(FAMILY_A);
      const startMs = (await dbNowMs(db)) - 10_000;
      // Микросекунды 900 внутри миллисекунды `startMs`: округление вверх дало бы другой результат.
      const start = new Date(startMs).toISOString().replace('Z', '900Z');
      await overrideStart(holder, start);

      const asOf = await readAsOf(probed.db, FAMILY_A);

      expect(asOf.getTime()).toBe(startMs - 1);
    });

    it('F14 T018 R-5: два держателя — начало самой старой транзакции', async () => {
      const first = await holdMark(FAMILY_A);
      const second = await holdMark(FAMILY_A);
      const now = await dbNowMs(db);
      await overrideStart(first, new Date(now - 5_000));
      await overrideStart(second, new Date(now - 20_000));

      const asOf = await readAsOf(probed.db, FAMILY_A);

      expect(asOf.getTime()).toBe(now - 20_000 - 1);
    });

    it('F14 T018 N-3: держатель моложе минуты — начало его транзакции, нижняя граница не действует', async () => {
      const holder = await holdMark(FAMILY_A);
      const start = (await dbNowMs(db)) - 45_000;
      await overrideStart(holder, new Date(start));

      const asOf = await readAsOf(probed.db, FAMILY_A);

      expect(asOf.getTime()).toBe(start - 1);
    });

    it('F14 T018 N-3: держатель старше минуты — время БД − 1 минута', async () => {
      const holder = await holdMark(FAMILY_A);
      await overrideStart(holder, new Date((await dbNowMs(db)) - 10 * MINUTE_MS));

      await expectLag(FAMILY_A, MINUTE_MS);
    });

    it('F14 T018 N-6: держатель без xact_start — время БД − 1 минута', async () => {
      await overrideStart(await holdMark(FAMILY_A), null);

      await expectLag(FAMILY_A, MINUTE_MS);
    });

    it('F14 T018 N-1: держатель без строки в pg_stat_activity — время БД − 1 минута', async () => {
      await hideActivity(await holdMark(FAMILY_A));

      await expectLag(FAMILY_A, MINUTE_MS);
    });

    it('F14 T018 N-6: у одного держателя xact_start нет, у второго есть — время БД − 1 минута', async () => {
      await overrideStart(await holdMark(FAMILY_A), null);
      await holdMark(FAMILY_A);

      await expectLag(FAMILY_A, MINUTE_MS);
    });

    it('F14 T018 N-6: один держатель без строки в pg_stat_activity, второй обычный — время БД − 1 минута', async () => {
      await hideActivity(await holdMark(FAMILY_A));
      await holdMark(FAMILY_A);

      await expectLag(FAMILY_A, MINUTE_MS);
    });

    it('F14 T018 D-01: метка другой семьи не влияет', async () => {
      const other = await holdMark(FAMILY_B);
      await overrideStart(other, new Date((await dbNowMs(db)) - 30_000));

      await expectLag(FAMILY_A, 0);
    });

    it.each(['commit', 'rollback'] as const)(
      'F14 T018 R-5: транзакция держателя завершена (%s) — метки нет',
      async (outcome) => {
        const holder = await holdMark(FAMILY_A);
        await overrideStart(holder, new Date((await dbNowMs(db)) - 30_000));
        await holder.finish(outcome);

        await expectLag(FAMILY_A, 0);
      },
    );

    it('F14 T018 N-1: один запрос вне транзакции', async () => {
      const query = vi.spyOn(pg.Client.prototype, 'query');
      let texts: string[];
      try {
        await readAsOf(db, FAMILY_A);
        texts = query.mock.calls.map(([config]: unknown[]) =>
          typeof config === 'string' ? config : (config as { text: string }).text,
        );
      } finally {
        query.mockRestore();
      }

      expect(texts).toHaveLength(1);
      expect(texts[0]).toMatch(/pg_locks/i);
    });
  });

  describe('возраст записи перед COMMIT: assertRecordAge (I-9, N-3)', () => {
    async function check(ageMs: number, maxAgeMs?: number): Promise<void> {
      await db.transaction(async (tx) => {
        const recordedAt = new Date((await dbNowMs(tx)) - ageMs);
        await (maxAgeMs === undefined
          ? assertRecordAge(tx, recordedAt)
          : assertRecordAge(tx, recordedAt, maxAgeMs));
      });
    }

    it('F14 T018 I-9: RECORD_MAX_AGE_MS — 30 000', () => {
      expect(RECORD_MAX_AGE_MS).toBe(30_000);
    });

    it('F14 T018 I-9: время записи на 31 с раньше времени БД — ошибка, предел по умолчанию', async () => {
      await expect(check(31_000)).rejects.toBeInstanceOf(RecordTooOldError);
    });

    it('F14 T018 I-9: время записи на 20 с раньше времени БД — ошибки нет', async () => {
      await expect(check(20_000)).resolves.toBeUndefined();
    });

    it('F14 T018 I-9: предел — аргумент', async () => {
      await expect(check(20_000, 10_000)).rejects.toBeInstanceOf(RecordTooOldError);
      await expect(check(31_000, 60_000)).resolves.toBeUndefined();
    });

    it('F14 T018 I-9: возраст считается по текущему времени БД, а не по началу транзакции', async () => {
      const run = db.transaction(async (tx) => {
        const recordedAt = await stampRecordTime(tx, FAMILY_A);
        await tx.execute(sql`SELECT pg_sleep(0.15)`);
        await assertRecordAge(tx, recordedAt, 100);
      });

      await expect(run).rejects.toBeInstanceOf(RecordTooOldError);
    });
  });
});
