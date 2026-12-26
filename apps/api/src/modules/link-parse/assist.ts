import { type PageReader, type PageReading, readableAddress } from '../../outbound/page-reader.js';

// Запасной разбор через Claude (docs/adr.md, ADR-020; specs/004-link-parsing/spec.md,
// FR-050…FR-055): суточный предел и сведения для записи `link_parse`.

const DAY_MS = 24 * 60 * 60 * 1000;

// ≤ $0,0044 за страницу × 60 × 31 день ≈ $8,1 в месяц: меньше 10% кредита (ADR-020).
export const ASSISTS_PER_DAY = 60;
// Регистрация открыта: один аккаунт не должен занять весь предел.
export const ASSISTS_PER_USER_PER_DAY = 20;

/** Часть записи `link_parse`: адреса и значений страницы нет (FR-044). */
export interface AssistRecord {
  outcome: 'answered' | 'limit' | 'error';
  // Страница загружена сервисом Anthropic.
  fetched?: boolean;
  code?: string;
  inputTokens?: number;
  outputTokens?: number;
}

export interface AssistOutcome {
  reading: PageReading | null;
  record: AssistRecord;
}

export interface LinkAssist {
  /** Не отклоняется. `null` — адрес сервису не подходит, запроса и расхода предела нет. */
  read(url: URL, userId: string): Promise<AssistOutcome | null>;
}

export function createLinkAssist(reader: PageReader): LinkAssist {
  // В памяти процесса, как лимиты запросов (R-7 F1) и писем (F10).
  let taken: { at: number; userId: string }[] = [];

  function take(userId: string): boolean {
    const now = Date.now();
    taken = taken.filter(({ at }) => now - at < DAY_MS);
    if (taken.length >= ASSISTS_PER_DAY) return false;
    if (taken.filter((entry) => entry.userId === userId).length >= ASSISTS_PER_USER_PER_DAY) {
      return false;
    }
    taken.push({ at: now, userId });
    return true;
  }

  return {
    async read(url, userId) {
      const address = readableAddress(url);
      if (address === null) return null;
      if (!take(userId)) return { reading: null, record: { outcome: 'limit' } };

      try {
        const reading = await reader.read(address);
        const { fetched, inputTokens, outputTokens } = reading;
        return {
          reading,
          record: { outcome: 'answered', fetched, inputTokens, outputTokens },
        };
      } catch (error) {
        const code =
          error instanceof Error && 'code' in error && typeof error.code === 'string'
            ? error.code
            : 'unknown';
        return { reading: null, record: { outcome: 'error', code } };
      }
    },
  };
}
