// Суточный предел писем одного вида на весь сервис (specs/012-emails/spec.md, FR-004): регистрация
// открыта, поэтому предела на аккаунт мало. В памяти процесса, как и лимиты запросов (R-7 F1).

const DAY_MS = 24 * 60 * 60 * 1000;

// Из 100 писем в день остаётся запас для писем дня.
export const CONFIRM_LETTERS_PER_DAY = 20;
export const RESET_LETTERS_PER_DAY = 40;

export interface DailyBudget {
  // `false` — предел за последние 24 часа исчерпан.
  take(): boolean;
}

export function createDailyBudget(max: number): DailyBudget {
  let sent: number[] = [];

  return {
    take() {
      const now = Date.now();
      sent = sent.filter((time) => now - time < DAY_MS);
      if (sent.length >= max) return false;
      sent.push(now);
      return true;
    },
  };
}
