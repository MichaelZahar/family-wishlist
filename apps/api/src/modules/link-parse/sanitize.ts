import { domainToUnicode } from 'node:url';

import {
  CURRENCY_CODES,
  type CurrencyCode,
  isAllowedImageUrl,
  stripInvisible,
  WISH_STORE_MAX_LENGTH,
  wishPriceSchema,
  wishStoreSchema,
  wishTitleSchema,
} from '@family-wishlist/shared';
import { Parser } from 'htmlparser2';

import type { PageMetadata, PriceCandidate } from './extract.js';

// F3: санитизация и границы полей (specs/004-link-parsing/research.md, R-15, R-16; spec.md
// FR-022…FR-025; находки L-5, M-3). Из кандидатов каждого поля берётся первый, прошедший проверки.

const TITLE_MAX_LENGTH = 200;

// Текст этих элементов отбрасывается (R-15, шаг 2).
const SKIPPED_ELEMENTS = new Set(['script', 'style', 'noscript', 'template']);

// R-15, шаг 3: управляющие символы C0 и C1 (L-5). Пробельные управляющие символы `\t`, `\n`,
// `\v`, `\f`, `\r` не склеивают слова: шаг 4 сводит их к пробелу. Невидимые символы — затем
// `stripInvisible`, набор FR-043 вместо класса `\p{Cf}` F3: U+200C, U+200D, U+00AD и прочие `Cf`
// вне набора сохраняются, как при ручном вводе (specs/006-wishlist-access/spec.md, FR-046;
// research.md, R-16).
// eslint-disable-next-line no-control-regex -- удаляются именно управляющие символы
const CONTROL = /[\u0000-\u0008\u000E-\u001F\u007F-\u009F]/g;
const WHITESPACE = /\s+/g;

const CURRENCIES: ReadonlySet<string> = new Set(CURRENCY_CODES);

const isCurrencyCode = (value: string): value is CurrencyCode => CURRENCIES.has(value);

export interface ParsedFields {
  title: string | null;
  price: string | null;
  currency: CurrencyCode | null;
  imageUrl: string | null;
  siteName: string | null;
  store: string;
}

// Шаг 2: текст фрагмента HTML; сущности второй раз не декодируются (L-5).
function textOf(value: string): string {
  const parts: string[] = [];
  let skipped = 0;

  const parser = new Parser(
    {
      onopentag(name) {
        if (SKIPPED_ELEMENTS.has(name)) skipped += 1;
      },
      onclosetag(name) {
        if (SKIPPED_ELEMENTS.has(name) && skipped > 0) skipped -= 1;
      },
      ontext(text) {
        if (skipped === 0) parts.push(text);
      },
    },
    { decodeEntities: false },
  );
  parser.write(value);
  parser.end();

  return parts.join('');
}

// Шаг 5: обрезка по единицам UTF-16; одиночный старший суррогат в конце отбрасывается.
function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  const cut = value.slice(0, maxLength);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** Текст без разметки и невидимых символов, не длиннее `maxLength`; пусто → `null` (R-15). */
export function toPlainText(value: string, maxLength: number): string | null {
  const text = truncate(
    stripInvisible(textOf(value).replace(CONTROL, '')).replace(WHITESPACE, ' ').trim(),
    maxLength,
  ).trim();

  return text === '' ? null : text;
}

function pickTitle(titles: string[]): string | null {
  for (const candidate of titles) {
    const title = toPlainText(candidate, TITLE_MAX_LENGTH);
    if (title !== null && wishTitleSchema.safeParse(title).success) return title;
  }
  return null;
}

// Цена — строка после обрезки пробелов или число JSON (`String(n)`): без округления и замены
// запятой; экспонента и лишние знаки формат `WishPrice` не проходят (FR-024).
function priceOf(candidate: PriceCandidate): string | null {
  const price =
    typeof candidate.price === 'number' ? String(candidate.price) : candidate.price.trim();
  if (price === '') return null;
  return wishPriceSchema.safeParse(price).success ? price : null;
}

function pickPrice(prices: PriceCandidate[]): Pick<ParsedFields, 'price' | 'currency'> {
  for (const candidate of prices) {
    const price = priceOf(candidate);
    const currency = candidate.currency.trim().toUpperCase();
    if (price !== null && isCurrencyCode(currency)) return { price, currency };
  }
  return { price: null, currency: null };
}

// Относительный адрес — от итогового адреса страницы; не прошёл `isAllowedImageUrl` — следующий
// источник (FR-025, M-3).
function pickImage(images: string[], pageUrl: URL): string | null {
  for (const candidate of images) {
    let resolved: string;
    try {
      resolved = new URL(candidate.trim(), pageUrl).href;
    } catch {
      continue;
    }
    if (isAllowedImageUrl(resolved)) return resolved;
  }
  return null;
}

function pickSiteName(siteNames: string[]): string | null {
  for (const candidate of siteNames) {
    const siteName = toPlainText(candidate, WISH_STORE_MAX_LENGTH);
    if (siteName !== null && wishStoreSchema.safeParse(siteName).success) return siteName;
  }
  return null;
}

// R-16: домен итогового адреса — без скобок IPv6, завершающей точки и ведущего `www.`, в Unicode.
function domainOf(pageUrl: URL): string {
  const hostname = pageUrl.hostname;
  if (hostname.startsWith('[') && hostname.endsWith(']')) {
    return truncate(hostname.slice(1, -1), WISH_STORE_MAX_LENGTH);
  }
  const ascii = hostname.endsWith('.') ? hostname.slice(0, -1) : hostname;
  // Метку с символами FR-043 `domainToUnicode` по UTS #46 оставляет в punycode без изменений;
  // `|| ascii` — страховка на случай пустой строки: имя остаётся в punycode.
  const unicode = domainToUnicode(ascii) || ascii;
  const name = unicode.startsWith('www.') ? unicode.slice('www.'.length) : unicode;
  return truncate(name, WISH_STORE_MAX_LENGTH);
}

/** Поля ответа W-6 из кандидатов страницы; `pageUrl` — итоговый адрес после редиректов. */
export function sanitize(metadata: PageMetadata, pageUrl: URL): ParsedFields {
  const siteName = pickSiteName(metadata.siteNames);

  return {
    title: pickTitle(metadata.titles),
    ...pickPrice(metadata.prices),
    imageUrl: pickImage(metadata.images, pageUrl),
    siteName,
    store: siteName ?? domainOf(pageUrl),
  };
}
