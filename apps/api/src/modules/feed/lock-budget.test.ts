import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDb } from '../../db/client.js';
import type { Tx } from '../../db/lock-limits.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { createFamily, resetDb } from '../../test/factories.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import { sessionSettings } from '../../test/settings-probe.js';
import { LOCK_BUDGET_MS, lockBudget, LockBudgetExceededError } from './lock-budget.js';

// F14 T016: один бюджет ожидания блокировок на операцию (specs/009-updates-feed/research.md, R-3,
// «Предел ожидания»; S-7, N-5, P-23). Бюджет и часы — аргументы: реальных 5 с тест не ждёт.
//   beforeLock() — перед каждым запросом, который может ждать: `statement_timeout` = остаток;
//   restore()    — после последней блокировки: предел соединения.

const CONNECTION_LIMIT_MS = 45_000;
const HOLD_MS = 300;

// Предел в мс: `current_setting` округляет единицы («1min»), `pg_settings.setting` — нет.
async function statementTimeoutMs(tx: Tx): Promise<number> {
  const { rows } = await tx.execute<{ ms: number }>(
    sql`SELECT setting::int AS ms FROM pg_settings WHERE name = 'statement_timeout'`,
  );
  return rows[0]!.ms;
}

function codeOf(error: unknown): string | undefined {
  // Drizzle оборачивает ошибку драйвера: исходная лежит в cause.
  const source = error instanceof Error && error.cause ? error.cause : error;
  return (source as { code?: string }).code;
}

// Часы теста: стоят, пока тест их не переведёт.
function fakeClock() {
  let time = 1_000_000;
  return {
    now: () => time,
    advance(ms: number) {
      time += ms;
    },
  };
}

describe('F14 T016 lockBudget (R-3, S-7, N-5)', () => {
  let ctx: TestApp;
  let familyId: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    familyId = (await createFamily(ctx)).family.id;
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function lockFamilyRow(tx: Tx) {
    return tx.execute(sql`SELECT id FROM organization WHERE id = ${familyId} FOR UPDATE`);
  }

  // Второе соединение держит строку семьи, пока `run` не вызовет `release`.
  async function withHolder<T>(
    run: (holder: { client: pg.Client; release(): Promise<void> }) => Promise<T>,
  ): Promise<T> {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT id FROM organization WHERE id = $1 FOR UPDATE', [familyId]);
      return await run({
        client,
        release: async () => {
          await client.query('COMMIT');
        },
      });
    } finally {
      await client.end();
    }
  }

  describe('остаток бюджета (часы — аргумент)', () => {
    it('F14 T016 S-7: предел каждого следующего запроса — бюджет минус прошедшее время, а не бюджет заново', async () => {
      const clock = fakeClock();

      const limits = await ctx.db.transaction(async (tx) => {
        const budget = lockBudget(tx, { budgetMs: 60_000, now: clock.now });
        const seen: number[] = [];

        await budget.beforeLock();
        seen.push(await statementTimeoutMs(tx));
        clock.advance(20_000);
        await budget.beforeLock();
        seen.push(await statementTimeoutMs(tx));
        clock.advance(30_000);
        await budget.beforeLock();
        seen.push(await statementTimeoutMs(tx));

        return seen;
      });

      expect(limits).toEqual([60_000, 40_000, 10_000]);
    });

    it('F14 T016 S-7: отсчёт — от создания бюджета, а не от первой блокировки', async () => {
      const clock = fakeClock();

      const limit = await ctx.db.transaction(async (tx) => {
        const budget = lockBudget(tx, { budgetMs: 60_000, now: clock.now });
        clock.advance(15_000);
        await budget.beforeLock();
        return statementTimeoutMs(tx);
      });

      expect(limit).toBe(45_000);
    });

    it.each([
      ['остаток 0', 60_000],
      ['бюджет превышен', 60_001],
    ])('F14 T016 S-7: %s — ошибка без запроса к БД', async (_name, elapsed) => {
      const clock = fakeClock();
      let queries: number | undefined;

      const run = ctx.db.transaction(async (tx) => {
        const budget = lockBudget(tx, { budgetMs: 60_000, now: clock.now });
        await budget.beforeLock();
        clock.advance(elapsed);

        const query = vi.spyOn(pg.Client.prototype, 'query');
        try {
          await budget.beforeLock();
        } finally {
          queries = query.mock.calls.length;
          query.mockRestore();
        }
      });

      await expect(run).rejects.toBeInstanceOf(LockBudgetExceededError);
      expect(queries).toBe(0);
    });

    it('F14 T016 S-7: остаток меньше 1 мс — предел 1 мс, а не 0 (0 выключает предел)', async () => {
      const clock = fakeClock();

      // Чтение предела само не уложилось бы в 1 мс: проверяется действие. С пределом 0 запрос
      // завершился бы успешно.
      const run = ctx.db.transaction(async (tx) => {
        const budget = lockBudget(tx, { budgetMs: 60_000, now: clock.now });
        clock.advance(59_999.6);
        await budget.beforeLock();
        await tx.execute(sql`SELECT pg_sleep(0.5)`);
      });

      const error: unknown = await run.then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(codeOf(error)).toBe('57014');
    });
  });

  describe('настоящее ожидание блокировки', () => {
    it('F14 T016 S-7: после ожидания предел следующего запроса уменьшен не меньше чем на время удержания', async () => {
      const budgetMs = 60_000;

      const { limit, heldMs } = await withHolder(async (holder) => {
        const operation = ctx.db.transaction(async (tx) => {
          const budget = lockBudget(tx, { budgetMs, now: () => performance.now() });
          await budget.beforeLock();
          await lockFamilyRow(tx);
          await budget.beforeLock();
          return statementTimeoutMs(tx);
        });
        // Ошибка до ожидания не остаётся необработанной: её вернёт `await operation`.
        operation.catch(() => undefined);

        await waitUntilBlockedBy(ctx, holder.client);
        // Операция уже ждёт: отрезок целиком входит в её ожидание.
        const from = performance.now();
        await new Promise((resolve) => setTimeout(resolve, HOLD_MS));
        const held = performance.now() - from;
        await holder.release();

        return { limit: await operation, heldMs: held };
      });

      expect(limit).toBeGreaterThan(0);
      // 1 мс — округление остатка до целых.
      expect(limit).toBeLessThanOrEqual(Math.ceil(budgetMs - heldMs) + 1);
    });

    it('F14 T016 S-7 P-23: блокировка дольше остатка — 57014', async () => {
      const error = await withHolder(async () =>
        ctx.db
          .transaction(async (tx) => {
            const budget = lockBudget(tx, { budgetMs: 200, now: () => performance.now() });
            await budget.beforeLock();
            await lockFamilyRow(tx);
          })
          .then(
            () => undefined,
            (reason: unknown) => reason,
          ),
      );

      expect(codeOf(error)).toBe('57014');
    });
  });

  describe('предел соединения', () => {
    it('F14 T016 N-5: после последней блокировки statement_timeout равен пределу соединения', async () => {
      const url = new URL(process.env.DATABASE_URL_TEST!);
      url.searchParams.set('options', `-c statement_timeout=${CONNECTION_LIMIT_MS}`);
      const limited = createDb(url.toString());

      try {
        const seen = await limited.db.transaction(async (tx) => {
          const before = await statementTimeoutMs(tx);
          const budget = lockBudget(tx, { budgetMs: 60_000, now: fakeClock().now });
          await budget.beforeLock();
          const during = await statementTimeoutMs(tx);
          await budget.restore();
          return { before, during, after: await statementTimeoutMs(tx) };
        });

        expect(seen).toEqual({
          before: CONNECTION_LIMIT_MS,
          during: 60_000,
          after: CONNECTION_LIMIT_MS,
        });
      } finally {
        await limited.pool.end();
      }
    });

    it('F14 T016 N-5: restore() действует и после исчерпания бюджета', async () => {
      const clock = fakeClock();
      const session = await ctx.db.transaction((tx) => statementTimeoutMs(tx));

      const after = await ctx.db.transaction(async (tx) => {
        const budget = lockBudget(tx, { budgetMs: 60_000, now: clock.now });
        await budget.beforeLock();
        clock.advance(70_000);
        await budget.restore();
        return statementTimeoutMs(tx);
      });

      expect(after).toBe(session);
    });

    it('F14 T016 R-3: предел действует только в своей транзакции', async () => {
      // Пул из одного соединения: вторая проверка идёт через то же соединение.
      const single = createDb(process.env.DATABASE_URL_TEST!);
      single.pool.options.max = 1;

      try {
        const before = await sessionSettings(single.db);
        await single.db.transaction(async (tx) => {
          await lockBudget(tx, { budgetMs: 60_000, now: fakeClock().now }).beforeLock();
        });

        await expect(sessionSettings(single.db)).resolves.toEqual(before);
      } finally {
        await single.pool.end();
      }
    });
  });

  describe('значения по умолчанию', () => {
    it('F14 T016 S-7: LOCK_BUDGET_MS — 5 000', () => {
      expect(LOCK_BUDGET_MS).toBe(5_000);
    });

    it('F14 T016 S-7: без аргумента — предел ≤ 5 000 мс и часы процесса: остаток убывает', async () => {
      const [first, second] = await ctx.db.transaction(async (tx) => {
        const budget = lockBudget(tx);
        await budget.beforeLock();
        const initial = await statementTimeoutMs(tx);
        await new Promise((resolve) => setTimeout(resolve, 60));
        await budget.beforeLock();
        return [initial, await statementTimeoutMs(tx)] as const;
      });

      expect(first).toBeGreaterThan(0);
      expect(first).toBeLessThanOrEqual(5_000);
      expect(second).toBeGreaterThan(0);
      // Таймер Node может сработать на 1 мс раньше, остаток округляется до целых.
      expect(second).toBeLessThanOrEqual(5_000 - 50);
    });
  });
});
