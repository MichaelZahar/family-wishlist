import { z } from 'zod';

import { CURRENCY_CODES, currencyCodeSchema } from './currencies.js';

// Контракт F2: specs/002-wish-pool/contracts/api.md, «Типы» и «Схемы `packages/shared`».

// W-1: желаний на странице пула (research.md, R-3).
export const WISH_POOL_PAGE_SIZE = 50;

const PRICE_MAX_INTEGER = '999999999';
// Формат цены (R-5): число цифр целой части не ограничено, превышение — отдельная проверка.
const PRICE_PATTERN = /^(0|[1-9][0-9]*)(\.[0-9]{1,2})?$/;
// Цена ответа — как отдаёт numeric(11, 2): ровно два знака после точки.
const PRICE_RESPONSE_PATTERN = /^(0|[1-9][0-9]*)\.[0-9]{2}$/;
// Управляющие символы ASCII: U+0000…U+001F, U+007F (R-8).
// eslint-disable-next-line no-control-regex -- проверяются именно управляющие символы
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
// Описание: управляющие символы ASCII, кроме \t, \n, \r (R-20).
// eslint-disable-next-line no-control-regex -- проверяются именно управляющие символы
const TEXT_CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

// z.url() обрезает пробелы и удаляет \t, \n, \r (zod 4.6.7): строку с ними отклоняет
// wishUrlSchema до этой проверки, значение берётся из входа без изменений (R-8).
const httpUrlSchema = z.url({ protocol: z.regexes.httpProtocol });

type Empty = '' | null | undefined;

/** «Значения нет»: пустая строка, `null` или отсутствующее поле → `null` (R-9). */
function emptyToNull<T>(value: T | Empty): Exclude<T, ''> | null {
  return value === '' || value === null || value === undefined ? null : (value as Exclude<T, ''>);
}

function isEmpty(value: unknown): boolean {
  return value === '' || value === null || value === undefined;
}

/** Цена > 999 999 999 без перевода в число (R-5). Формат уже проверен. */
function isPriceTooBig(price: string): boolean {
  const [integer = '', fraction = ''] = price.split('.');
  if (integer.length !== PRICE_MAX_INTEGER.length) return integer.length > PRICE_MAX_INTEGER.length;
  return integer === PRICE_MAX_INTEGER && /[1-9]/.test(fraction);
}

/** Отказ `invalid_format` при совпадении с `pattern` (R-20). Проверка — после обрезки. */
function rejectPattern(pattern: RegExp) {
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

// --- Поля WishInput ---

// FR-006: обрезка пробелов по краям; 1…200 после обрезки.
// R-20, S-1: управляющие символы ASCII (U+0000…U+001F, U+007F) → invalid_format.
export const wishTitleSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .superRefine(rejectPattern(CONTROL_CHAR_PATTERN));

// FR-007, R-9: обрезка пробелов по краям; ≤ 2000; пустое → null.
// R-20, S-1: управляющие символы ASCII, кроме \t, \n, \r → invalid_format.
export const wishDescriptionSchema = z
  .string()
  .trim()
  .max(2000)
  .superRefine(rejectPattern(TEXT_CONTROL_CHAR_PATTERN))
  .nullish()
  .transform(emptyToNull);

// FR-008, R-8: ≤ 2048; http/https с «://»; без пробелов по краям и управляющих символов;
// значение не меняется. Пустое → null (R-9).
export const wishUrlSchema = z
  .string()
  .max(2048)
  .superRefine((url, ctx) => {
    if (url === '') return;
    const valid =
      url === url.trim() && !CONTROL_CHAR_PATTERN.test(url) && httpUrlSchema.safeParse(url).success;
    if (!valid) ctx.addIssue({ code: 'invalid_format', format: 'url', input: url });
  })
  .nullish()
  .transform(emptyToNull);

// FR-009, R-5: сначала формат (invalid_format), затем максимум (too_big); одна ошибка.
// Без обрезки; пустое → null (R-9).
export const wishPriceSchema = z
  .string()
  .superRefine((price, ctx) => {
    if (price === '') return;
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
  })
  .nullish()
  .transform(emptyToNull);

// FR-011, R-6: код вне списка и нижний регистр — invalid_value; пустое → null (R-9).
const wishCurrencySchema = z
  .enum(['', ...CURRENCY_CODES])
  .nullish()
  .transform(emptyToNull);

// --- Тела запросов ---

// W-2 · POST /wishes, W-4 · PUT /wishes/:wishId. Поля вне схемы отбрасываются.
// FR-010: цена и валюта заданы вместе или обе пусты; ошибка — на пустом поле.
export const wishInputSchema = z
  .object({
    title: wishTitleSchema,
    description: wishDescriptionSchema,
    url: wishUrlSchema,
    price: wishPriceSchema,
    currency: wishCurrencySchema,
  })
  .superRefine(({ price, currency }, ctx) => {
    if (isEmpty(price) && !isEmpty(currency)) {
      ctx.addIssue({ code: 'custom', path: ['price'], message: 'Price is required with currency' });
    }
    if (!isEmpty(price) && isEmpty(currency)) {
      ctx.addIssue({
        code: 'custom',
        path: ['currency'],
        message: 'Currency is required with price',
      });
    }
  });
// Входной тип — тело запроса; результат разбора — z.output<typeof wishInputSchema>.
export type WishInput = z.input<typeof wishInputSchema>;

// --- Ответы ---

// W-2…W-4. Без .transform(): сериализатор вызывает encode (R-13).
// Полей брони, familyId, ownerProfileId, deletedAt нет (FR-031, N-PRV-01, C13).
export const wishSchema = z.object({
  id: z.uuid(),
  title: z.string().min(1).max(200),
  description: z.string().min(1).max(2000).nullable(),
  url: z.string().min(1).max(2048).nullable(),
  price: z.string().regex(PRICE_RESPONSE_PATTERN).nullable(),
  currency: currencyCodeSchema.nullable(),
  createdAt: z.iso.datetime({ precision: 3 }),
});
export type Wish = z.infer<typeof wishSchema>;

// W-1 · GET /wishes. Содержимое курсора проверяет API (R-3).
export const wishPoolQuerySchema = z.object({
  cursor: z.string().min(1).max(128).optional(),
});
export type WishPoolQuery = z.infer<typeof wishPoolQuerySchema>;

// W-1: createdAt по убыванию, при равенстве — id по убыванию.
export const wishPoolResponseSchema = z.object({
  wishes: z.array(wishSchema).max(WISH_POOL_PAGE_SIZE),
  nextCursor: z.string().min(1).max(128).nullable(),
});
export type WishPoolResponse = z.infer<typeof wishPoolResponseSchema>;
