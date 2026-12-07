import { z } from 'zod';

// Внутренние правила полей желания: общие для schemas.ts (F2, F3) и link-parse.ts (F3).
// Из packages/shared/src/index.ts не реэкспортируются: не контракт.

export const PRICE_MAX_INTEGER = '999999999';
// Формат цены (F2 R-5): число цифр целой части не ограничено, превышение — отдельная проверка.
export const PRICE_PATTERN = /^(0|[1-9][0-9]*)(\.[0-9]{1,2})?$/;
// Управляющие символы ASCII: U+0000…U+001F, U+007F (F2 R-8).
// eslint-disable-next-line no-control-regex -- проверяются именно управляющие символы
export const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;

// z.url() обрезает пробелы и удаляет \t, \n, \r (zod 4.6.7): строку с ними отклоняет
// isWishUrl до этой проверки, значение берётся из входа без изменений (F2 R-8).
const httpUrlSchema = z.url({ protocol: z.regexes.httpProtocol });

/** Отказ `invalid_format` при совпадении с `pattern` (F2 R-20). Проверка — после обрезки. */
export function rejectPattern(pattern: RegExp) {
  return (value: string, ctx: z.RefinementCtx<string>): void => {
    if (pattern.test(value)) {
      ctx.addIssue({
        code: 'invalid_format',
        format: 'regex',
        pattern: pattern.source,
        input: value,
      });
    }
  };
}

/** Цена > 999 999 999 без перевода в число (F2 R-5). Формат уже проверен. */
function isPriceTooBig(price: string): boolean {
  const [integer = '', fraction = ''] = price.split('.');
  if (integer.length !== PRICE_MAX_INTEGER.length) return integer.length > PRICE_MAX_INTEGER.length;
  return integer === PRICE_MAX_INTEGER && /[1-9]/.test(fraction);
}

/** Формат `WishPrice` (F2 R-5): сначала формат (`invalid_format`), затем максимум (`too_big`). */
export function checkPrice(price: string, ctx: z.RefinementCtx<string>): void {
  if (!PRICE_PATTERN.test(price)) {
    ctx.addIssue({
      code: 'invalid_format',
      format: 'regex',
      pattern: PRICE_PATTERN.source,
      input: price,
    });
  } else if (isPriceTooBig(price)) {
    ctx.addIssue({
      code: 'too_big',
      origin: 'number',
      maximum: Number(PRICE_MAX_INTEGER),
      inclusive: true,
      input: price,
    });
  }
}

/** Формат `WishUrl` без длины (F2 R-8): http/https с «://», без пробелов по краям и управляющих символов. */
export function isWishUrl(url: string): boolean {
  return (
    url === url.trim() && !CONTROL_CHAR_PATTERN.test(url) && httpUrlSchema.safeParse(url).success
  );
}

// URL — глобал WHATWG в Node и браузере; lib ES2024 его не описывает, а модули Node
// (node:url, node:net) в пакете запрещены: функции вызывает web (contracts/api.md F3).
interface WhatwgUrl {
  readonly protocol: string;
  readonly username: string;
  readonly password: string;
  readonly hostname: string;
  readonly port: string;
}
declare const URL: new (input: string) => WhatwgUrl;

/** Разбор `new URL()` (WHATWG); `null`, если адрес не разбирается. */
export function parseUrl(value: string): WhatwgUrl | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}
