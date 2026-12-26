import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
  isAllowedHostName,
  isAllowedImageUrl,
  PARSE_STATUSES,
  parseStatusSchema,
  WISH_POOL_PAGE_SIZE,
  WISH_STORE_MAX_LENGTH,
  wishDescriptionSchema,
  wishImageUrlSchema,
  wishInputSchema,
  wishPoolQuerySchema,
  wishPoolResponseSchema,
  wishPriceSchema,
  wishSchema,
  wishStoreSchema,
  wishTitleSchema,
  wishUrlSchema,
} from './schemas.js';
import { linkParseResultSchema } from './link-parse.js';

// T003: contracts/api.md, «Типы» и «Примеры ошибок валидации»; Edge Cases spec.md;
// research.md, R-5, R-8, R-9, R-13. Значения фиктивные (C14): домен example.test.

const WISH_ID = '55555555-5555-4555-8555-555555555555';
const CREATED_AT = '2026-01-01T10:00:00.000Z';

const wish = {
  id: WISH_ID,
  title: 'Настольная игра',
  description: null,
  url: null,
  price: '1500.00',
  currency: 'RUB',
  imageUrl: null,
  store: null,
  parseStatus: 'not_parsed',
  createdAt: CREATED_AT,
  // F9 FR-016: обязательное поле ответа.
  gifted: false,
};

type Field = { path: string; code: string };

/** `fields` конверта: путь через точку и код каждого нарушения. */
function fieldsOf(result: z.ZodSafeParseResult<unknown>): Field[] {
  if (result.success) return [];
  return result.error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    code: issue.code,
  }));
}

function codesOf(result: z.ZodSafeParseResult<unknown>): string[] {
  return fieldsOf(result).map((field) => field.code);
}

/** Валидная ссылка заданной длины. */
function urlOfLength(length: number): string {
  const prefix = 'https://example.test/';
  const url = prefix + 'a'.repeat(length - prefix.length);
  expect(url).toHaveLength(length);
  return url;
}

describe('T003 WISH_POOL_PAGE_SIZE (R-3)', () => {
  it('T003, R-3: размер страницы — 50', () => {
    expect(WISH_POOL_PAGE_SIZE).toBe(50);
  });
});

describe('T003 WishTitle (FR-006)', () => {
  it('T003, FR-006: пробелы по краям обрезаются', () => {
    expect(wishTitleSchema.parse('  Книга  ')).toBe('Книга');
  });

  it('T003, FR-006: "   " → too_small', () => {
    expect(codesOf(wishTitleSchema.safeParse('   '))).toEqual(['too_small']);
  });

  it('T003, FR-006: 200 символов после обрезки принимается', () => {
    const title = 'н'.repeat(200);

    expect(wishTitleSchema.parse(`  ${title}  `)).toBe(title);
  });

  it('T003, FR-006: 201 символ → too_big', () => {
    expect(codesOf(wishTitleSchema.safeParse('н'.repeat(201)))).toEqual(['too_big']);
  });

  it('T003, FR-006: отсутствующее название отклоняется', () => {
    expect(wishInputSchema.safeParse({}).success).toBe(false);
  });
});

describe('T003 WishDescription (FR-007, R-9)', () => {
  it('T003, FR-007: пробелы по краям обрезаются', () => {
    expect(wishDescriptionSchema.parse('  Синяя  ')).toBe('Синяя');
  });

  it('T003, FR-007: 2000 символов принимается', () => {
    const description = 'о'.repeat(2000);

    expect(wishDescriptionSchema.parse(description)).toBe(description);
  });

  it('T003, FR-007: 2001 символ → too_big', () => {
    expect(codesOf(wishDescriptionSchema.safeParse('о'.repeat(2001)))).toEqual(['too_big']);
  });

  it.each(['', '  ', null, undefined])('T003, R-9: %j → null', (value) => {
    expect(wishDescriptionSchema.parse(value)).toBeNull();
  });
});

// S-1: Postgres отклоняет U+0000 в text (22021) — без проверки схемы W-2 отвечал 500.
describe('WishTitle, WishDescription: управляющие символы (R-20, S-1)', () => {
  it.each([
    ['U+0000', 'a\u0000b'],
    ['U+0001', 'a\u0001b'],
    ['U+001F', 'a\u001Fb'],
    ['U+007F', 'a\u007Fb'],
    ['\\t внутри', 'a\tb'],
    ['\\n внутри', 'a\nb'],
    ['\\r внутри', 'a\rb'],
    ['только U+0000', '\u0000'],
  ])('R-20: название с %s → invalid_format', (_case, title) => {
    expect(codesOf(wishTitleSchema.safeParse(title))).toEqual(['invalid_format']);
  });

  it('R-20: \\t, \\n по краям названия обрезаются, а не отклоняются', () => {
    expect(wishTitleSchema.parse('\t\nКнига\n')).toBe('Книга');
  });

  it.each([
    ['U+0000', 'a\u0000b'],
    ['U+0001', 'a\u0001b'],
    ['U+001F', 'a\u001Fb'],
    ['U+007F', 'a\u007Fb'],
  ])('R-20: описание с %s → invalid_format', (_case, description) => {
    expect(codesOf(wishDescriptionSchema.safeParse(description))).toEqual(['invalid_format']);
  });

  it('R-20: \\t, \\n, \\r внутри описания принимаются', () => {
    const description = 'Строка 1\r\nСтрока 2\n\tпункт';

    expect(wishDescriptionSchema.parse(description)).toBe(description);
  });

  it.each([
    [{ title: 'A\u0000' }, [{ path: 'title', code: 'invalid_format' }]],
    [{ title: 'A', description: 'B\u0000' }, [{ path: 'description', code: 'invalid_format' }]],
  ])('R-20: WishInput %j → %j', (body, fields) => {
    expect(fieldsOf(wishInputSchema.safeParse(body))).toEqual(fields);
  });
});

describe('T003 WishUrl (FR-008, R-8)', () => {
  it('T003, FR-008: 2048 символов принимается', () => {
    const url = urlOfLength(2048);

    expect(wishUrlSchema.parse(url)).toBe(url);
  });

  it('T003, FR-008: 2049 символов → too_big', () => {
    expect(codesOf(wishUrlSchema.safeParse(urlOfLength(2049)))).toEqual(['too_big']);
  });

  it.each([
    'http://localhost:3000',
    'https://example.test/a?b=1#c',
    'HTTPS://Example.TEST/Path/',
    'https://example.test/a%20b/',
  ])('T003, FR-002, R-8: "%s" принимается без изменений', (url) => {
    expect(wishUrlSchema.parse(url)).toBe(url);
  });

  it.each([
    ['ftp://', 'ftp://example.test'],
    ['javascript:', 'javascript:alert(1)'],
    ['mailto:', 'mailto:anna@example.test'],
    ['без схемы', 'example.test/a'],
    ['без "//"', 'https:example.com'],
    ['пробел в начале', ' https://example.test'],
    ['пробел в конце', 'https://example.test '],
    ['\\t внутри', 'https://example.test/a\tb'],
    ['\\n внутри', 'https://example.test/a\nb'],
    ['\\r внутри', 'https://example.test/a\rb'],
    ['U+0000 внутри', 'https://example.test/a\u0000b'],
    ['U+007F внутри', 'https://example.test/a\u007Fb'],
  ])('T003, FR-008, R-8: %s → invalid_format', (_case, url) => {
    expect(codesOf(wishUrlSchema.safeParse(url))).toEqual(['invalid_format']);
  });

  it.each(['', null, undefined])('T003, R-9: %j → null', (value) => {
    expect(wishUrlSchema.parse(value)).toBeNull();
  });
});

describe('T003 WishPrice (FR-009, R-5)', () => {
  it.each(['0', '1500', '1500.5', '999999999'])('T003, FR-009: "%s" принимается', (price) => {
    expect(wishPriceSchema.parse(price)).toBe(price);
  });

  it.each(['999999999.01', '1000000000', '9999999999'])(
    'T003, R-5: "%s" → ровно одна ошибка too_big',
    (price) => {
      expect(codesOf(wishPriceSchema.safeParse(price))).toEqual(['too_big']);
    },
  );

  it.each(['-1', '1.005', '1,5', '1e3', '01', '1 000'])(
    'T003, R-5: "%s" → ровно одна ошибка invalid_format',
    (price) => {
      expect(codesOf(wishPriceSchema.safeParse(price))).toEqual(['invalid_format']);
    },
  );

  it.each(['', null, undefined])('T003, R-9: %j → null', (value) => {
    expect(wishPriceSchema.parse(value)).toBeNull();
  });
});

describe('T003 WishInput (FR-010, R-9)', () => {
  it('T003, R-9: необязательные поля отсутствуют → null', () => {
    expect(wishInputSchema.parse({ title: 'A' })).toEqual({
      title: 'A',
      description: null,
      url: null,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
    });
  });

  it('T003, R-9: пустые строки → null', () => {
    expect(
      wishInputSchema.parse({ title: 'A', description: '', url: '', price: '', currency: '' }),
    ).toEqual({
      title: 'A',
      description: null,
      url: null,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
    });
  });

  it('T003, FR-010: цена и валюта вместе принимаются', () => {
    expect(wishInputSchema.parse({ title: 'A', price: '10', currency: 'USD' })).toMatchObject({
      price: '10',
      currency: 'USD',
    });
  });

  it('T003, FR-010: цена без валюты → { path: "currency", code: "custom" }', () => {
    expect(fieldsOf(wishInputSchema.safeParse({ title: 'A', price: '10', currency: '' }))).toEqual([
      { path: 'currency', code: 'custom' },
    ]);
  });

  it('T003, FR-010: валюта без цены → { path: "price", code: "custom" }', () => {
    expect(
      fieldsOf(wishInputSchema.safeParse({ title: 'A', price: null, currency: 'USD' })),
    ).toEqual([{ path: 'price', code: 'custom' }]);
  });

  it('T003: поля вне схемы отбрасываются', () => {
    const parsed = wishInputSchema.parse({
      title: 'A',
      familyId: WISH_ID,
      ownerProfileId: WISH_ID,
    });

    expect(Object.keys(parsed).sort()).toEqual(
      [
        'currency',
        'description',
        'imageUrl',
        'parseStatus',
        'price',
        'store',
        'title',
        'url',
      ].sort(),
    );
  });

  it.each([
    [{ title: '   ' }, [{ path: 'title', code: 'too_small' }]],
    [{ title: 'A', url: 'ftp://example.test' }, [{ path: 'url', code: 'invalid_format' }]],
    [{ title: 'A', price: '10' }, [{ path: 'currency', code: 'custom' }]],
    [{ title: 'A', price: '10', currency: 'usd' }, [{ path: 'currency', code: 'invalid_value' }]],
    [{ title: 'A', price: '1.005', currency: 'USD' }, [{ path: 'price', code: 'invalid_format' }]],
    [{ title: 'A', price: '1000000000', currency: 'USD' }, [{ path: 'price', code: 'too_big' }]],
  ])('T003, «Примеры ошибок валидации»: %j → %j', (body, fields) => {
    expect(fieldsOf(wishInputSchema.safeParse(body))).toEqual(fields);
  });
});

describe('T003 Wish (R-13)', () => {
  // F3 T004: набор полей обновлён по specs/004-link-parsing/contracts/api.md, «Типы».
  // F9 T003: gifted — specs/011-gift-history/contracts/api.md, «Типы» (FR-016).
  it('T003, T004, F9 T003: ключи — ровно id, title, description, url, price, currency, imageUrl, store, parseStatus, createdAt, gifted', () => {
    expect(Object.keys(wishSchema.shape).sort()).toEqual(
      [
        'createdAt',
        'currency',
        'description',
        'gifted',
        'id',
        'imageUrl',
        'parseStatus',
        'price',
        'store',
        'title',
        'url',
      ].sort(),
    );
  });

  it('T003: желание из контракта принимается', () => {
    expect(wishSchema.parse(wish)).toEqual(wish);
  });

  it('T003, R-13: .encode отбрасывает familyId, ownerProfileId, deletedAt', () => {
    const encoded = wishSchema.encode({
      ...wish,
      familyId: WISH_ID,
      ownerProfileId: WISH_ID,
      deletedAt: null,
    } as z.input<typeof wishSchema>);

    expect(encoded).toEqual(wish);
  });

  it('T003: цена ответа — ровно два знака после точки', () => {
    expect(wishSchema.safeParse({ ...wish, price: '1500' }).success).toBe(false);
  });
});

describe('T003 WishPoolQuery (R-3)', () => {
  it('T003, R-3: без cursor принимается', () => {
    expect(wishPoolQuerySchema.parse({})).toEqual({});
  });

  it.each([1, 128])('T003, R-3: cursor длиной %i принимается', (length) => {
    const cursor = 'c'.repeat(length);

    expect(wishPoolQuerySchema.parse({ cursor })).toEqual({ cursor });
  });

  it.each([
    ['', 'too_small'],
    ['c'.repeat(129), 'too_big'],
  ])('T003, R-3: cursor %j → %s', (cursor, code) => {
    expect(codesOf(wishPoolQuerySchema.safeParse({ cursor }))).toEqual([code]);
  });

  it('T003, R-3: содержимое курсора не проверяется', () => {
    expect(wishPoolQuerySchema.safeParse({ cursor: 'не base64url|!' }).success).toBe(true);
  });
});

describe('T003 WishPoolResponse', () => {
  it('T003: страница с курсором принимается', () => {
    const response = { wishes: [wish], nextCursor: 'c'.repeat(128) };

    expect(wishPoolResponseSchema.parse(response)).toEqual(response);
  });

  it('T003: последняя страница — nextCursor null', () => {
    expect(wishPoolResponseSchema.parse({ wishes: [], nextCursor: null })).toEqual({
      wishes: [],
      nextCursor: null,
    });
  });
});

// --- F3 «Разбор ссылок» ---
// T004: specs/004-link-parsing/contracts/api.md, «Типы» и «Примеры ошибок валидации»;
// research.md, R-6, R-16…R-18; FR-011…FR-015, FR-023, FR-025. Домены — *.test (C14).

const SHOP_URL = 'https://shop.test/1';
const IMAGE_URL = 'https://img.test/a.png';

/** Валидный адрес картинки заданной длины. */
function imageUrlOfLength(length: number): string {
  const prefix = 'https://img.test/';
  const url = prefix + 'a'.repeat(length - prefix.length);
  expect(url).toHaveLength(length);
  return url;
}

describe('T004 ParseStatus (R-5)', () => {
  it('T004, R-5: PARSE_STATUSES — ровно not_parsed, success, partial, failed', () => {
    expect([...PARSE_STATUSES]).toEqual(['not_parsed', 'success', 'partial', 'failed']);
  });

  it.each(['not_parsed', 'success', 'partial', 'failed'])('T004, R-5: "%s" принимается', (s) => {
    expect(parseStatusSchema.parse(s)).toBe(s);
  });

  it.each(['', 'ok', 'SUCCESS'])('T004, R-5: %j → invalid_value', (s) => {
    expect(codesOf(parseStatusSchema.safeParse(s))).toEqual(['invalid_value']);
  });
});

describe('T004 WishStore (R-16, FR-023)', () => {
  it('T004, R-16: WISH_STORE_MAX_LENGTH — 100', () => {
    expect(WISH_STORE_MAX_LENGTH).toBe(100);
  });

  it('T004, R-16: пробелы по краям обрезаются', () => {
    expect(wishStoreSchema.parse('  Shop  ')).toBe('Shop');
  });

  it('T004, R-16: 100 символов после обрезки принимается', () => {
    const store = 'м'.repeat(100);

    expect(wishStoreSchema.parse(`  ${store}  `)).toBe(store);
  });

  it('T004, R-16: 101 символ → too_big', () => {
    expect(codesOf(wishStoreSchema.safeParse('м'.repeat(101)))).toEqual(['too_big']);
  });

  it('T004, R-16: "   " → too_small', () => {
    expect(codesOf(wishStoreSchema.safeParse('   '))).toEqual(['too_small']);
  });

  it.each([
    ['\\t внутри', 'a\tb'],
    ['U+0000 внутри', 'a\u0000b'],
    ['U+007F внутри', 'a\u007Fb'],
  ])('T004, R-16: %s → invalid_format', (_case, store) => {
    expect(codesOf(wishStoreSchema.safeParse(store))).toEqual(['invalid_format']);
  });
});

describe('T004 WishImageUrl (R-6, R-17, FR-025)', () => {
  it('T004, R-17: 2048 символов принимается', () => {
    const url = imageUrlOfLength(2048);

    expect(wishImageUrlSchema.parse(url)).toBe(url);
  });

  it('T004, R-17: 2049 символов → too_big', () => {
    expect(codesOf(wishImageUrlSchema.safeParse(imageUrlOfLength(2049)))).toEqual(['too_big']);
  });

  it.each([
    'https://img.test/a.png',
    'HTTPS://Img.test/A.png',
    'https://cdn.shop.test/img/a.jpg?w=200#x',
    'https://xn--80aswg.xn--p1ai/a.png',
  ])('T004, R-17: "%s" принимается без изменений', (url) => {
    expect(wishImageUrlSchema.parse(url)).toBe(url);
  });

  const rejected: [string, string][] = [
    ['http:', 'http://img.test/a'],
    ['ftp:', 'ftp://img.test/a'],
    ['data:', 'data:image/png;base64,AAAA'],
    ['не URL', 'img.test/a'],
    ['https: без "//"', 'https:img.test/a'],
    ['https: с обратной косой', 'https:\\img.test/a'],
    ['пустая строка', ''],
    ['имя и пароль', 'https://u:p@img.test/a'],
    ['имя пользователя', 'https://u@img.test/a'],
    ['порт', 'https://img.test:8443/a'],
    ['IPv4', 'https://10.0.0.1/a'],
    ['IPv6', 'https://[2001:db8::1]/a'],
    ['IPv4-mapped IPv6', 'https://[::ffff:127.0.0.1]/a'],
    ['IPv4 hex (M-3)', 'https://0x7f000001/a'],
    ['IPv4 десятичное число (M-3)', 'https://2130706433/a'],
    ['IPv4 сокращённый (M-3)', 'https://127.1/a'],
    ['localhost', 'https://localhost/a'],
    ['localhost.', 'https://localhost./a'],
    ['router.local.', 'https://router.local./a'],
    ['foo.localhost.', 'https://foo.localhost./a'],
    ['img.test.', 'https://img.test./a'],
    ['*.localhost', 'https://foo.localhost/a'],
    ['*.local', 'https://router.local/a'],
    ['*.internal', 'https://api.internal/a'],
    ['*.INTERNAL', 'https://API.INTERNAL/a'],
    ['без точки', 'https://intranet/a'],
    ['пробел в начале', ' https://img.test/a'],
    ['пробел в конце', 'https://img.test/a '],
    ['\\t внутри', 'https://img.test/a\tb'],
    ['\\n внутри', 'https://img.test/a\nb'],
    ['U+0000 внутри', 'https://img.test/a\u0000b'],
    ['U+007F внутри', 'https://img.test/a\u007Fb'],
  ];

  it.each(rejected)('T004, R-17: %s → invalid_format', (_case, url) => {
    expect(codesOf(wishImageUrlSchema.safeParse(url))).toEqual(['invalid_format']);
  });

  it.each(rejected)('T004, R-17: isAllowedImageUrl — %s → false', (_case, url) => {
    expect(isAllowedImageUrl(url)).toBe(false);
  });

  it('T004, R-17: isAllowedImageUrl — 2049 символов → false, 2048 → true', () => {
    expect(isAllowedImageUrl(imageUrlOfLength(2049))).toBe(false);
    expect(isAllowedImageUrl(imageUrlOfLength(2048))).toBe(true);
  });

  it.each(['https://img.test/a.png', 'HTTPS://Img.test/A.png'])(
    'T004, R-17: isAllowedImageUrl — "%s" → true',
    (url) => {
      expect(isAllowedImageUrl(url)).toBe(true);
    },
  );
});

describe('T004 isAllowedHostName (R-6)', () => {
  it.each(['shop.test', 'cdn.shop.test', 'xn--80aswg.xn--p1ai', 'localhost.test'])(
    'T004, R-6: "%s" → true',
    (host) => {
      expect(isAllowedHostName(host)).toBe(true);
    },
  );

  it.each([
    'localhost',
    'LOCALHOST',
    'localhost.',
    'router.local.',
    'foo.localhost.',
    'shop.test.',
    'foo.localhost',
    'router.local',
    'api.internal',
    'Router.Local',
    'intranet',
    'postgres',
    '',
  ])('T004, R-6: "%s" → false', (host) => {
    expect(isAllowedHostName(host)).toBe(false);
  });
});

describe('T004 WishInput: поля F3 (R-18, FR-011…FR-015)', () => {
  it('T004, F2 R-9: store из одних пробелов → null', () => {
    expect(wishInputSchema.parse({ title: 'A', url: SHOP_URL, store: '   ' })).toMatchObject({
      store: null,
    });
  });

  it.each(['', null, undefined])('T004, R-18: imageUrl, store %j → null', (value) => {
    expect(
      wishInputSchema.parse({ title: 'A', url: SHOP_URL, imageUrl: value, store: value }),
    ).toMatchObject({ imageUrl: null, store: null });
  });

  it.each([null, undefined])('T004, R-18: parseStatus %j → not_parsed', (value) => {
    expect(wishInputSchema.parse({ title: 'A', parseStatus: value })).toMatchObject({
      parseStatus: 'not_parsed',
    });
  });

  it.each(['', 'ok'])('T004, R-18: parseStatus %j → invalid_value', (value) => {
    expect(
      fieldsOf(wishInputSchema.safeParse({ title: 'A', url: SHOP_URL, parseStatus: value })),
    ).toEqual([{ path: 'parseStatus', code: 'invalid_value' }]);
  });

  it('T004, R-17: значения из разбора принимаются; imageUrl не меняется, store обрезается', () => {
    expect(
      wishInputSchema.parse({
        title: 'A',
        url: SHOP_URL,
        imageUrl: 'HTTPS://Img.test/A.png',
        store: '  Shop  ',
        parseStatus: 'success',
      }),
    ).toMatchObject({
      url: SHOP_URL,
      imageUrl: 'HTTPS://Img.test/A.png',
      store: 'Shop',
      parseStatus: 'success',
    });
  });

  it.each(['success', 'partial'])('T004, R-18: imageUrl с parseStatus "%s" принимается', (s) => {
    expect(
      wishInputSchema.safeParse({ title: 'A', url: SHOP_URL, imageUrl: IMAGE_URL, parseStatus: s })
        .success,
    ).toBe(true);
  });

  it.each(['not_parsed', 'success', 'partial', 'failed'])(
    'T004, R-18: ссылка без картинки, parseStatus "%s" принимается',
    (s) => {
      expect(
        wishInputSchema.safeParse({ title: 'A', url: SHOP_URL, store: 'Shop', parseStatus: s })
          .success,
      ).toBe(true);
    },
  );

  it.each([
    [
      'url пуст, imageUrl задан',
      { title: 'A', imageUrl: IMAGE_URL, parseStatus: 'success' },
      [
        { path: 'imageUrl', code: 'custom' },
        { path: 'parseStatus', code: 'custom' },
      ],
    ],
    [
      'url пуст, store задан',
      { title: 'A', url: '', store: 'Shop' },
      [{ path: 'store', code: 'custom' }],
    ],
    [
      'url пуст, parseStatus failed',
      { title: 'A', url: null, parseStatus: 'failed' },
      [{ path: 'parseStatus', code: 'custom' }],
    ],
    [
      'imageUrl задан, parseStatus not_parsed',
      { title: 'A', url: SHOP_URL, imageUrl: IMAGE_URL, parseStatus: 'not_parsed' },
      [{ path: 'parseStatus', code: 'custom' }],
    ],
    [
      'imageUrl задан, parseStatus failed',
      { title: 'A', url: SHOP_URL, imageUrl: IMAGE_URL, parseStatus: 'failed' },
      [{ path: 'parseStatus', code: 'custom' }],
    ],
  ])('T004, R-18: %s → %j', (_case, body, fields) => {
    expect(fieldsOf(wishInputSchema.safeParse(body))).toEqual(fields);
  });

  it.each([
    [
      { title: 'A', url: SHOP_URL, imageUrl: 'http://img.test/a.png', parseStatus: 'success' },
      [{ path: 'imageUrl', code: 'invalid_format' }],
    ],
    [
      { title: 'A', url: SHOP_URL, imageUrl: 'https://10.0.0.1/a.png', parseStatus: 'success' },
      [{ path: 'imageUrl', code: 'invalid_format' }],
    ],
    [
      { title: 'A', url: SHOP_URL, imageUrl: 'https://0x7f000001/a.png', parseStatus: 'success' },
      [{ path: 'imageUrl', code: 'invalid_format' }],
    ],
    [
      { title: 'A', url: SHOP_URL, imageUrl: 'https://localhost./a.png', parseStatus: 'success' },
      [{ path: 'imageUrl', code: 'invalid_format' }],
    ],
    [
      {
        title: 'A',
        url: SHOP_URL,
        imageUrl: 'https://router.local./a.png',
        parseStatus: 'success',
      },
      [{ path: 'imageUrl', code: 'invalid_format' }],
    ],
    [
      { title: 'A', imageUrl: IMAGE_URL, parseStatus: 'success' },
      [
        { path: 'imageUrl', code: 'custom' },
        { path: 'parseStatus', code: 'custom' },
      ],
    ],
    [{ title: 'A', store: 'Shop' }, [{ path: 'store', code: 'custom' }]],
    [{ title: 'A', url: SHOP_URL, imageUrl: IMAGE_URL }, [{ path: 'parseStatus', code: 'custom' }]],
    [
      { title: 'A', url: SHOP_URL, parseStatus: 'ok' },
      [{ path: 'parseStatus', code: 'invalid_value' }],
    ],
    [{ title: 'A', url: SHOP_URL, store: 'м'.repeat(101) }, [{ path: 'store', code: 'too_big' }]],
  ])('T004, «Примеры ошибок валидации» W-2: %j → %j', (body, fields) => {
    expect(fieldsOf(wishInputSchema.safeParse(body))).toEqual(fields);
  });
});

describe('T004 Wish: поля F3 (R-18, FR-020, FR-041)', () => {
  const parsedWish = {
    ...wish,
    url: SHOP_URL,
    imageUrl: 'HTTPS://Img.test/A.png',
    store: 'Shop',
    parseStatus: 'success',
  };

  it('T004, FR-020: желание F2 после миграции принимается', () => {
    expect(wishSchema.parse(wish)).toEqual(wish);
  });

  it('T004: желание с картинкой и магазином принимается без изменений', () => {
    expect(wishSchema.parse(parsedWish)).toEqual(parsedWish);
  });

  it.each([
    ['parseStatus отсутствует', { ...wish, parseStatus: undefined }],
    ['parseStatus null', { ...wish, parseStatus: null }],
    ['parseStatus вне списка', { ...wish, parseStatus: 'ok' }],
    ['store пуст', { ...wish, store: '' }],
    ['imageUrl пуст', { ...wish, imageUrl: '' }],
  ])('T004, R-18: %s → отказ', (_case, value) => {
    expect(wishSchema.safeParse(value).success).toBe(false);
  });

  it('T004, C13, I-8: .encode отбрасывает familyId, ownerProfileId, deletedAt и поле брони', () => {
    const encoded = wishSchema.encode({
      ...parsedWish,
      familyId: WISH_ID,
      ownerProfileId: WISH_ID,
      deletedAt: null,
      reservedByProfileId: WISH_ID,
    } as z.input<typeof wishSchema>);

    expect(encoded).toEqual(parsedWish);
  });
});

// F5 T004: specs/006-wishlist-access/contracts/api.md, «Невидимые символы», «Примеры ошибок
// валидации»; research.md F5, R-16; FR-043…FR-045; AC-18. Символы — escape-последовательности.

describe('F5 T004 WishTitle: невидимые символы (FR-043…FR-045)', () => {
  it('F5 T004, AC-18: "А\\u202EБ\\u200BВ" → "АБВ"', () => {
    expect(wishTitleSchema.parse('А\u202EБ\u200BВ')).toBe('АБВ');
  });

  it('F5 T004, R-16: удаление до обрезки — "\\u200B a" → "a"', () => {
    expect(wishTitleSchema.parse('\u200B a')).toBe('a');
  });

  it('F5 T004, FR-045: 200 видимых символов с U+200B внутри принимаются', () => {
    const title = 'н'.repeat(200);

    expect(wishTitleSchema.parse(`${title.slice(0, 100)}\u200B${title.slice(100)}`)).toBe(title);
  });

  it('F5 T004, FR-045: 201 видимый символ с U+200B → too_big', () => {
    expect(codesOf(wishTitleSchema.safeParse(`${'н'.repeat(201)}\u200B`))).toEqual(['too_big']);
  });

  it.each([
    ['\u200B\u202E', 'U+200B U+202E'],
    ['\uFEFF ', 'U+FEFF и пробел'],
  ])('F5 T004, FR-045: %j (%s) → too_small', (value) => {
    expect(codesOf(wishTitleSchema.safeParse(value))).toEqual(['too_small']);
  });

  it.each(['a\u0000b', 'a\u007Fb'])(
    'F5 T004, Edge Cases: управляющий символ ASCII в %j → invalid_format',
    (value) => {
      expect(codesOf(wishTitleSchema.safeParse(value))).toEqual(['invalid_format']);
    },
  );

  it.each(['a\u200Cb', 'a\u200Db', 'a\u00ADb', '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'])(
    'F5 T004, FR-044: %j сохраняется',
    (value) => {
      expect(wishTitleSchema.parse(value)).toBe(value);
    },
  );

  it('F5 T004, «Примеры ошибок валидации» W-2: { title: "\\u200B\\u202E" } → too_small', () => {
    expect(fieldsOf(wishInputSchema.safeParse({ title: '\u200B\u202E' }))).toEqual([
      { path: 'title', code: 'too_small' },
    ]);
  });
});

describe('F5 T004 WishInput.store, description: невидимые символы (FR-043, ✅ Q-63)', () => {
  it('F5 T004, FR-043: U+FEFF в store удаляется', () => {
    expect(
      wishInputSchema.parse({ title: 'A', url: SHOP_URL, store: 'Sh\uFEFFop\u200B' }),
    ).toMatchObject({
      store: 'Shop',
    });
  });

  it('F5 T004, FR-045: store из одних символов FR-043 → null', () => {
    expect(
      wishInputSchema.parse({ title: 'A', url: SHOP_URL, store: '\u200B\uFEFF\u202E' }),
    ).toMatchObject({
      store: null,
    });
  });

  it('F5 T004, ✅ Q-63: description с символами FR-043 не меняется', () => {
    const description = 'Опи\u200Bсание\u202E';

    expect(wishInputSchema.parse({ title: 'A', description })).toMatchObject({ description });
  });
});

describe('F5 T004 LinkParseFound: очищенные значения (R-16)', () => {
  it('F5 T004, R-16: очищенные title и store принимаются и кодируются без изменений', () => {
    const found = {
      status: 'partial',
      title: 'Наушники \u200D',
      price: null,
      currency: null,
      imageUrl: null,
      store: 'Shop\u00AD',
    } as const;

    expect(linkParseResultSchema.parse(found)).toEqual(found);
    expect(linkParseResultSchema.encode(found)).toEqual(found);
  });
});

// F9 T003: specs/011-gift-history/contracts/api.md, «Типы»; FR-016, FR-022; C13.
describe('F9 T003 Wish.gifted (FR-016)', () => {
  it.each([true, false])('F9 T003 FR-016: gifted %s принимается и кодируется', (gifted) => {
    const value = { ...wish, gifted };

    expect(wishSchema.parse(value)).toEqual(value);
    expect(wishSchema.encode(value as z.input<typeof wishSchema>)).toEqual(value);
  });

  it.each([undefined, null, 'true', 1])('F9 T003 FR-016: gifted %j отклоняется', (gifted) => {
    expect(wishSchema.safeParse({ ...wish, gifted: true }).success).toBe(true);
    expect(fieldsOf(wishSchema.safeParse({ ...wish, gifted }))).toEqual([
      { path: 'gifted', code: 'invalid_type' },
    ]);
  });

  it('F9 T003 FR-016, C13: .encode отбрасывает имя дарящего, время брони и дату перевода', () => {
    const encoded = wishSchema.encode({
      ...wish,
      gifted: true,
      reserverName: 'Борис',
      guestName: 'Вера',
      reserverProfileId: WISH_ID,
      reservationId: WISH_ID,
      reservedAt: CREATED_AT,
      giftedAt: CREATED_AT,
      archivedAt: CREATED_AT,
      status: 'gifted',
    } as z.input<typeof wishSchema>);

    expect(encoded).toEqual({ ...wish, gifted: true });
  });

  it('F9 T003 FR-016: W-1 — страница без gifted у желания отклоняется', () => {
    const page = { wishes: [wish], nextCursor: null };
    const withoutGifted = Object.fromEntries(
      Object.entries(wish).filter(([key]) => key !== 'gifted'),
    );

    expect(wishPoolResponseSchema.safeParse(page).success).toBe(true);
    expect(
      wishPoolResponseSchema.safeParse({ wishes: [withoutGifted], nextCursor: null }).success,
    ).toBe(false);
  });
});
