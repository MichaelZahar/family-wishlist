import { sql } from 'drizzle-orm';

import { restoreStatementTimeout, type Tx } from '../../db/lock-limits.js';

// Предел ожидания блокировок — один на операцию, а не на каждую блокировку
// (specs/009-updates-feed/research.md, R-3, «Предел ожидания»; S-7, N-5, P-23).

export const LOCK_BUDGET_MS = 5_000;

// Бюджет исчерпан до запроса. Ответ — `500 INTERNAL_ERROR`, как у `57014`; транзакция откатывается.
export class LockBudgetExceededError extends Error {
  constructor() {
    super('Исчерпан предел ожидания блокировок операции');
    this.name = 'LockBudgetExceededError';
  }
}

export type LockBudget = {
  // Перед каждым запросом, который может ждать блокировку: `statement_timeout` = остаток бюджета.
  beforeLock(): Promise<void>;
  // После последней блокировки: `statement_timeout` — значение соединения (N-5).
  restore(): Promise<void>;
};

type LockBudgetOptions = {
  budgetMs?: number | undefined;
  // Часы в миллисекундах; по умолчанию — монотонные часы процесса.
  now?: (() => number) | undefined;
};

// Отсчёт начинается с вызова.
export function lockBudget(
  tx: Tx,
  { budgetMs = LOCK_BUDGET_MS, now = () => performance.now() }: LockBudgetOptions = {},
): LockBudget {
  const startedAt = now();

  return {
    async beforeLock() {
      const remainingMs = budgetMs - (now() - startedAt);
      if (remainingMs <= 0) throw new LockBudgetExceededError();

      // Не меньше 1 мс: `0` выключает предел.
      const limitMs = Math.max(1, Math.floor(remainingMs));
      await tx.execute(sql`SELECT set_config('statement_timeout', ${String(limitMs)}, true)`);
    },
    restore: () => restoreStatementTimeout(tx),
  };
}
