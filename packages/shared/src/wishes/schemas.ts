import { z } from 'zod';

import { stripInvisible } from '../text/invisible.js';
import { CURRENCY_CODES, currencyCodeSchema } from './currencies.js';
import { checkPrice, CONTROL_CHAR_PATTERN, isWishUrl, parseUrl, rejectPattern } from './rules.js';

// Контракт F2: specs/002-wish-pool/contracts/api.md, «Типы» и «Схемы `packages/shared`».

// W-1: желаний на странице пула (research.md, R-3).
export const WISH_POOL_PAGE_SIZE = 50;

// Цена ответа — как отдаёт numeric(11, 2): ровно два знака после точки.
const PRICE_RESPONSE_PATTERN = /^(0|[1-9][0-9]*)\.[0-9]{2}$/;
// Описание: управляющие символы ASCII, кроме \t, \n, \r (R-20).
// eslint-disable-next-line no-control-regex -- проверяются именно управляющие символы
const TEXT_CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

const URL_MAX_LENGTH = 2048;

type Empty = '' | null | undefined;

/** «Значения нет»: пустая строка, `null` или отсутствующее поле → `null` (R-9). */
function emptyToNull<T>(value: T | Empty): Exclude<T, ''> | null {
  return value === '' || value === null || value === undefined ? null : (value as Exclude<T, ''>);
}

function isEmpty(value: unknown): boolean {
  return value === '' || value === null || value === undefined;
}

// --- Поля WishInput ---

// FR-006: обрезка пробелов по краям; 1…200 после обрезки.
// F5 R-16, FR-043…FR-045: удаление символов FR-043 → обрезка → длина.
// R-20, S-1: управляющие символы ASCII (U+0000…U+001F, U+007F) → invalid_format.
export const wishTitleSchema = z
  .string()
  .overwrite(stripInvisible)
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
  .max(URL_MAX_LENGTH)
  .superRefine((url, ctx) => {
    if (url !== '' && !isWishUrl(url)) {
      ctx.addIssue({ code: 'invalid_format', format: 'url', input: url });
    }
  })
  .nullish()
  .transform(emptyToNull);

// FR-009, R-5: сначала формат (invalid_format), затем максимум (too_big); одна ошибка.
// Без обрезки; пустое → null (R-9).
export const wishPriceSchema = z
  .string()
  .superRefine((price, ctx) => {
    if (price !== '') checkPrice(price, ctx);
  })
  .nullish()
  .transform(emptyToNull);

// FR-011, R-6: код вне списка и нижний регистр — invalid_value; пустое → null (R-9).
const wishCurrencySchema = z
  .enum(['', ...CURRENCY_CODES])
  .nullish()
  .transform(emptyToNull);

// --- F3 «Разбор ссылок»: specs/004-link-parsing/contracts/api.md, «Типы» ---

// Состояние разбора желания (research.md F3, R-5).
export const PARSE_STATUSES = ['not_parsed', 'success', 'partial', 'failed'] as const;
export const parseStatusSchema = z.enum(PARSE_STATUSES);
export type ParseStatus = z.infer<typeof parseStatusSchema>;

// Магазин: 1…100 после обрезки (F3 R-16).
export const WISH_STORE_MAX_LENGTH = 100;

const IMAGE_URL_PREFIX = /^https:\/\//i;
const LOCAL_HOST_SUFFIXES = ['.localhost', '.local', '.internal'];
// IPv4 после приведения WHATWG: `URL.hostname` с числовой последней меткой — всегда
// четыре десятичных числа (`0x7f000001`, `2130706433`, `127.1` → `127.0.0.1`).
const IPV4_HOSTNAME = /^[0-9]{1,3}(\.[0-9]{1,3}){3}$/;

/**
 * Правила имени хоста (F3 R-6): без завершающей точки, есть точка, не `localhost`,
 * не `*.localhost`, `*.local`, `*.internal`. Регистр не важен. Адрес IP правилами имени
 * не отклоняется: его проверяют SSRF-клиент (R-7) и `isAllowedImageUrl` (R-17).
 */
export function isAllowedHostName(hostname: string): boolean {
  const name = hostname.toLowerCase();
  if (name.endsWith('.') || !name.includes('.')) return false;
  if (name === 'localhost') return false;
  return !LOCAL_HOST_SUFFIXES.some((suffix) => name.endsWith(suffix));
}

/** Хост — имя, а не адрес IPv4/IPv6 (`URL.hostname` IPv6 — в квадратных скобках). */
function isIpHostname(hostname: string): boolean {
  return hostname.startsWith('[') || IPV4_HOSTNAME.test(hostname);
}

/** Формат `WishImageUrl` без длины (F3 R-17). Значение не меняется. */
function isImageUrlFormat(value: string): boolean {
  if (value !== value.trim() || CONTROL_CHAR_PATTERN.test(value)) return false;
  // Префикс `https://` — как проверка БД `wish_image_url_check` (data-model.md F3):
  // `https:img.test` и `https:\\img.test` new URL() принимает, а браузер разрешает иначе.
  if (!IMAGE_URL_PREFIX.test(value)) return false;
  const url = parseUrl(value);
  if (url === null) return false;
  return (
    url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    url.port === '' &&
    !isIpHostname(url.hostname) &&
    isAllowedHostName(url.hostname)
  );
}

/** Проверка `WishImageUrl` без zod (F3 R-17): длина ≤ 2048 и формат. */
export function isAllowedImageUrl(value: string): boolean {
  return value.length <= URL_MAX_LENGTH && isImageUrlFormat(value);
}

function checkImageUrl(value: string, ctx: z.RefinementCtx<string>): void {
  if (!isImageUrlFormat(value)) {
    ctx.addIssue({ code: 'invalid_format', format: 'url', input: value });
  }
}

// FR-025, R-17: ≤ 2048 (too_big); https, без учётных данных и порта, хост — имя по R-6,
// не адрес IP (invalid_format). Без .transform(): схема ответа W-6 и Wish.
export const wishImageUrlSchema = z.string().max(URL_MAX_LENGTH).superRefine(checkImageUrl);

// R-16, FR-023: обрезка пробелов по краям; 1…100; управляющие символы ASCII → invalid_format.
export const wishStoreSchema = z
  .string()
  .trim()
  .min(1)
  .max(WISH_STORE_MAX_LENGTH)
  .superRefine(rejectPattern(CONTROL_CHAR_PATTERN));

// Поля WishInput F3 (R-18): пустая строка, null, нет поля → null.
const wishInputImageUrlSchema = z
  .string()
  .max(URL_MAX_LENGTH)
  .superRefine((value, ctx) => {
    if (value !== '') checkImageUrl(value, ctx);
  })
  .nullish()
  .transform(emptyToNull);

// Как описание F2 (R-9): после обрезки пустая строка — «значения нет».
// F5 R-16: удаление символов FR-043 → обрезка → ≤ 100.
const wishInputStoreSchema = z
  .string()
  .overwrite(stripInvisible)
  .trim()
  .max(WISH_STORE_MAX_LENGTH)
  .superRefine(rejectPattern(CONTROL_CHAR_PATTERN))
  .nullish()
  .transform(emptyToNull);

// null, нет поля → not_parsed; "" и значение вне списка — invalid_value.
const wishInputParseStatusSchema = parseStatusSchema
  .nullish()
  .transform((value): ParseStatus => value ?? 'not_parsed');

// --- Тела запросов ---

// W-2 · POST /wishes, W-4 · PUT /wishes/:wishId. Поля вне схемы отбрасываются.
// FR-010: цена и валюта заданы вместе или обе пусты; ошибка — на пустом поле.
// F3 R-18: согласованность imageUrl, store, parseStatus — custom на поле с лишним значением.
export const wishInputSchema = z
  .object({
    title: wishTitleSchema,
    description: wishDescriptionSchema,
    url: wishUrlSchema,
    price: wishPriceSchema,
    currency: wishCurrencySchema,
    imageUrl: wishInputImageUrlSchema,
    store: wishInputStoreSchema,
    parseStatus: wishInputParseStatusSchema,
  })
  .superRefine(({ price, currency, url, imageUrl, store, parseStatus }, ctx) => {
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
    if (isEmpty(url) && !isEmpty(imageUrl)) {
      ctx.addIssue({ code: 'custom', path: ['imageUrl'], message: 'Image requires a link' });
    }
    if (isEmpty(url) && !isEmpty(store)) {
      ctx.addIssue({ code: 'custom', path: ['store'], message: 'Store requires a link' });
    }
    // Одна ошибка на parseStatus, даже если нарушены оба правила.
    if (isEmpty(url) && parseStatus !== 'not_parsed') {
      ctx.addIssue({
        code: 'custom',
        path: ['parseStatus'],
        message: 'Parse status requires a link',
      });
    } else if (!isEmpty(imageUrl) && parseStatus !== 'success' && parseStatus !== 'partial') {
      ctx.addIssue({
        code: 'custom',
        path: ['parseStatus'],
        message: 'Image requires a successful parse',
      });
    }
  });
// Входной тип — тело запроса; результат разбора — z.output<typeof wishInputSchema>.
export type WishInput = z.input<typeof wishInputSchema>;

// --- Ответы ---

// W-2…W-4. Без .transform(): сериализатор вызывает encode (R-13).
// Полей брони, familyId, ownerProfileId, deletedAt нет (FR-031, N-PRV-01, C13).
// F3: imageUrl, store — значение или null; parseStatus задан всегда (R-18, FR-020).
// F9 FR-016: gifted — «Подарено», единственные данные о брони в ответе владельцу (C13);
// источник — gifted_wish (specs/011-gift-history/research.md, R-8). В W-2 — всегда false.
export const wishSchema = z.object({
  id: z.uuid(),
  title: z.string().min(1).max(200),
  description: z.string().min(1).max(2000).nullable(),
  url: z.string().min(1).max(2048).nullable(),
  price: z.string().regex(PRICE_RESPONSE_PATTERN).nullable(),
  currency: currencyCodeSchema.nullable(),
  imageUrl: wishImageUrlSchema.nullable(),
  store: z.string().min(1).max(WISH_STORE_MAX_LENGTH).nullable(),
  parseStatus: parseStatusSchema,
  createdAt: z.iso.datetime({ precision: 3 }),
  gifted: z.boolean(),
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
