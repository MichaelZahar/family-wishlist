import {
  costOf,
  type PageReader,
  PageReaderError,
  type PageReading,
  readableAddress,
  type TokenUsage,
} from '../../outbound/page-reader.js';

// Запасной разбор через Claude (docs/adr.md, ADR-020; specs/004-link-parsing/spec.md,
// FR-050…FR-055): пределы и сведения для записи `link_parse`.

const DAY_MS = 24 * 60 * 60 * 1000;

export const ASSISTS_PER_DAY = 60;
// Регистрация открыта: один аккаунт не должен занять весь предел.
export const ASSISTS_PER_USER_PER_DAY = 20;
export const ASSISTS_MAX_CONCURRENT = 4;
// $0,32 × 31 день = $9,9. Число ссылок расход не удерживает: PDF не попадает под предел текста.
export const ASSIST_DOLLARS_PER_DAY = 0.32;
// Страница на 30 000 токенов и полный ответ; так считается и запрос, расход которого неизвестен.
const FULL_REQUEST_DOLLARS = costOf({ inputTokens: 33_000, outputTokens: 2_000 });

/** Часть записи `link_parse`: адреса и значений страницы нет (FR-044). */
export interface AssistRecord extends Partial<TokenUsage> {
  outcome: 'answered' | 'limit' | 'busy' | 'error';
  // Страница загружена сервисом Anthropic.
  fetched?: boolean;
  // Claude вернул цену с загруженной страницы. `true` при `found.price: false` — цена или валюта
  // не прошла проверку.
  price?: boolean;
  code?: string;
}

export interface AssistOutcome {
  reading: PageReading | null;
  record: AssistRecord;
}

export interface LinkAssist {
  /** Не отклоняется. `null` — адрес передавать нельзя, запроса и расхода предела нет. */
  read(url: URL, userId: string): Promise<AssistOutcome | null>;
}

export function createLinkAssist(reader: PageReader): LinkAssist {
  // В памяти процесса, как лимиты запросов (R-7 F1) и писем (F10).
  let taken: { at: number; userId: string; dollars: number }[] = [];
  let active = 0;

  // `undefined` — предел исчерпан. До ответа запрос учтён по полной стоимости.
  function take(userId: string) {
    const now = Date.now();
    taken = taken.filter(({ at }) => now - at < DAY_MS);
    const spent = taken.reduce((sum, { dollars }) => sum + dollars, 0);
    if (
      taken.length >= ASSISTS_PER_DAY ||
      taken.filter((entry) => entry.userId === userId).length >= ASSISTS_PER_USER_PER_DAY ||
      spent + FULL_REQUEST_DOLLARS > ASSIST_DOLLARS_PER_DAY
    ) {
      return undefined;
    }
    const entry = { at: now, userId, dollars: FULL_REQUEST_DOLLARS };
    taken.push(entry);
    return entry;
  }

  return {
    async read(url, userId) {
      const address = readableAddress(url);
      if (address === null) return null;
      if (active >= ASSISTS_MAX_CONCURRENT) return { reading: null, record: { outcome: 'busy' } };
      const entry = take(userId);
      if (entry === undefined) return { reading: null, record: { outcome: 'limit' } };

      active += 1;
      try {
        const reading = await reader.read(address);
        entry.dollars = costOf(reading.usage);
        return {
          reading,
          record: {
            outcome: 'answered',
            fetched: reading.fetched,
            price: reading.price !== null,
            ...reading.usage,
          },
        };
      } catch (error) {
        const { code, usage } =
          error instanceof PageReaderError ? error : { code: 'unknown', usage: undefined };
        if (usage !== undefined) entry.dollars = costOf(usage);
        return { reading: null, record: { outcome: 'error', code, ...usage } };
      } finally {
        active -= 1;
      }
    },
  };
}
