import { Parser } from 'htmlparser2';

// F3: извлечение метаданных страницы (specs/004-link-parsing/research.md, R-14; spec.md FR-021,
// ✅ Q-F3-1). Потоковый `Parser` `htmlparser2` без DOM: читаются только `<meta>` `og:*`,
// `product:price:*` и текст `<script type="application/ld+json">`. `<title>`, `twitter:*`,
// `itemprop` не читаются. Значения — сырые после декодирования сущностей; проверки — sanitize.ts.

/** Пара цены и валюты из одного источника (FR-024); `price` — строка или число JSON как есть. */
export type PriceCandidate = { price: string | number; currency: string };

/** Кандидаты полей в порядке приоритета R-14; внутри источника — в порядке документа. */
export interface PageMetadata {
  titles: string[];
  prices: PriceCandidate[];
  images: string[];
  siteNames: string[];
}

// Пределы JSON-LD (R-14).
const JSON_LD_MAX_BLOCKS = 20;
const JSON_LD_MAX_LENGTH = 512 * 1024;
const JSON_LD_MAX_DEPTH = 8;
const JSON_LD_MAX_NODES = 10_000;

const SCHEMA_PREFIXES = ['schema:', 'https://schema.org/', 'http://schema.org/'];

type JsonObject = Record<string, unknown>;

interface MetaSources {
  ogTitle: string[];
  productAmount: string[];
  productCurrency: string[];
  ogAmount: string[];
  ogCurrency: string[];
  ogImageSecure: string[];
  ogImage: string[];
  ogImageUrl: string[];
  ogSiteName: string[];
}

const META_KEYS: Record<string, keyof MetaSources> = {
  'og:title': 'ogTitle',
  'product:price:amount': 'productAmount',
  'product:price:currency': 'productCurrency',
  'og:price:amount': 'ogAmount',
  'og:price:currency': 'ogCurrency',
  'og:image:secure_url': 'ogImageSecure',
  'og:image': 'ogImage',
  'og:image:url': 'ogImageUrl',
  'og:site_name': 'ogSiteName',
};

interface JsonLdFields {
  titles: string[];
  prices: PriceCandidate[];
  // Нижние цены диапазонов `AggregateOffer`: только если точной цены на странице нет (FR-056).
  lowPrices: PriceCandidate[];
  images: string[];
}

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);

function hasType(type: unknown, name: string): boolean {
  return asList(type).some((item) => {
    if (typeof item !== 'string') return false;
    const prefix = SCHEMA_PREFIXES.find((candidate) => item.startsWith(candidate)) ?? '';
    return item.slice(prefix.length) === name;
  });
}

function pairOf(price: unknown, priceCurrency: unknown): PriceCandidate | undefined {
  if ((typeof price !== 'string' && typeof price !== 'number') || typeof priceCurrency !== 'string')
    return undefined;
  return { price, currency: priceCurrency };
}

// `Offer.price` + `priceCurrency`; без них — `priceSpecification`. `AggregateOffer.lowPrice` —
// отдельным списком (FR-056).
function collectOffers(offers: unknown, fields: JsonLdFields): void {
  for (const offer of asList(offers)) {
    if (!isObject(offer)) continue;
    if (hasType(offer['@type'], 'AggregateOffer')) {
      const lowest = pairOf(offer.lowPrice, offer.priceCurrency);
      if (lowest !== undefined) fields.lowPrices.push(lowest);
    }
    const direct = pairOf(offer.price, offer.priceCurrency);
    if (direct !== undefined) {
      fields.prices.push(direct);
      continue;
    }
    for (const specification of asList(offer.priceSpecification)) {
      const pair = isObject(specification)
        ? pairOf(specification.price, specification.priceCurrency)
        : undefined;
      if (pair !== undefined) fields.prices.push(pair);
    }
  }
}

// `Product.image`: строка, массив, `ImageObject.url` / `contentUrl`.
function productImages(image: unknown): string[] {
  const images: string[] = [];
  for (const item of asList(image)) {
    if (typeof item === 'string') {
      images.push(item);
    } else if (isObject(item)) {
      const url = typeof item.url === 'string' ? item.url : item.contentUrl;
      if (typeof url === 'string') images.push(url);
    }
  }
  return images;
}

function collectProduct(product: JsonObject, fields: JsonLdFields): void {
  if (typeof product.name === 'string') fields.titles.push(product.name);
  collectOffers(product.offers, fields);
  fields.images.push(...productImages(product.image));
}

// Обход блока JSON-LD в порядке документа: `@graph`, массивы, вложенные объекты. Глубина ≤ 8,
// узлов ≤ 10 000: `JSON.parse` принимает и сотни тысяч уровней, предел ставит обход (R-14).
function walkJsonLd(root: unknown, fields: JsonLdFields): void {
  let nodes = 0;

  const visit = (value: unknown, depth: number): void => {
    if (depth > JSON_LD_MAX_DEPTH || typeof value !== 'object' || value === null) return;
    nodes += 1;
    if (nodes > JSON_LD_MAX_NODES) return;

    if (Array.isArray(value)) {
      for (const item of value) {
        if (nodes > JSON_LD_MAX_NODES) return;
        visit(item, depth + 1);
      }
      return;
    }

    const object = value as JsonObject;
    if (hasType(object['@type'], 'Product')) collectProduct(object, fields);
    for (const child of Object.values(object)) {
      if (nodes > JSON_LD_MAX_NODES) return;
      visit(child, depth + 1);
    }
  };

  visit(root, 0);
}

function parseJsonLd(text: string, fields: JsonLdFields): void {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // Блок с ошибкой JSON пропускается (R-14).
    return;
  }
  walkJsonLd(value, fields);
}

// Пары цены из `<meta>` одного источника: i-я цена с i-й валютой.
function metaPairs(amounts: string[], currencies: string[]): PriceCandidate[] {
  const count = Math.min(amounts.length, currencies.length);
  const pairs: PriceCandidate[] = [];
  for (let index = 0; index < count; index += 1) {
    pairs.push({ price: amounts[index] ?? '', currency: currencies[index] ?? '' });
  }
  return pairs;
}

/** Кандидаты полей страницы; текст подаётся кусками (`write` на кусок, затем `end`). */
export function extract(chunks: Iterable<string>): PageMetadata {
  const meta: MetaSources = {
    ogTitle: [],
    productAmount: [],
    productCurrency: [],
    ogAmount: [],
    ogCurrency: [],
    ogImageSecure: [],
    ogImage: [],
    ogImageUrl: [],
    ogSiteName: [],
  };
  const jsonLd: JsonLdFields = { titles: [], prices: [], lowPrices: [], images: [] };

  let blocks = 0;
  // Текст текущего блока JSON-LD; `undefined` — вне блока или блок пропускается.
  let block: string[] | undefined;
  let blockLength = 0;
  let inScript = false;

  const parser = new Parser({
    onopentag(name, attribs) {
      if (name === 'meta') {
        const key = (attribs.property ?? attribs.name ?? '').trim().toLowerCase();
        const source = META_KEYS[key];
        const content = attribs.content;
        if (source !== undefined && content !== undefined) meta[source].push(content);
        return;
      }
      if (name === 'script') {
        inScript = true;
        const type = (attribs.type ?? '').trim().toLowerCase();
        if (type === 'application/ld+json') {
          blocks += 1;
          block = blocks <= JSON_LD_MAX_BLOCKS ? [] : undefined;
          blockLength = 0;
        }
      }
    },
    ontext(text) {
      if (!inScript || block === undefined) return;
      blockLength += text.length;
      if (blockLength > JSON_LD_MAX_LENGTH) {
        // Блок больше 512 КБ пропускается; текст дальше не копится.
        block = undefined;
        return;
      }
      block.push(text);
    },
    onclosetag(name) {
      if (name !== 'script') return;
      if (block !== undefined) parseJsonLd(block.join(''), jsonLd);
      block = undefined;
      inScript = false;
    },
  });

  for (const chunk of chunks) parser.write(chunk);
  parser.end();

  return {
    titles: [...jsonLd.titles, ...meta.ogTitle],
    prices: [
      ...jsonLd.prices,
      ...metaPairs(meta.productAmount, meta.productCurrency),
      ...metaPairs(meta.ogAmount, meta.ogCurrency),
      ...jsonLd.lowPrices,
    ],
    images: [...meta.ogImageSecure, ...meta.ogImage, ...meta.ogImageUrl, ...jsonLd.images],
    siteNames: meta.ogSiteName,
  };
}
