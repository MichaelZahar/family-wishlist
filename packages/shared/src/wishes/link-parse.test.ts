import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { linkParseRequestSchema, linkParseResultSchema } from './link-parse.js';

// T005: specs/004-link-parsing/contracts/api.md, «Типы», «Уточнения», «Примеры ошибок валидации»;
// research.md, R-1, R-4, R-15, R-16; FR-022…FR-025, FR-027, FR-041. Домены — *.test (C14).

type Field = { path: string; code: string };

/** `fields` конверта: путь через точку и код каждого нарушения. */
function fieldsOf(result: z.ZodSafeParseResult<unknown>): Field[] {
  if (result.success) return [];
  return result.error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    code: issue.code,
  }));
}

/** Валидная ссылка заданной длины. */
function urlOfLength(length: number): string {
  const prefix = 'https://shop.test/';
  const url = prefix + 'a'.repeat(length - prefix.length);
  expect(url).toHaveLength(length);
  return url;
}

const found = {
  status: 'success',
  title: 'Наушники',
  price: '34990',
  currency: 'RUB',
  imageUrl: 'https://cdn.shop.test/img/a.jpg',
  store: 'Shop',
} as const;

const titleOnly = {
  status: 'partial',
  title: 'Наушники',
  price: null,
  currency: null,
  imageUrl: null,
  store: 'shop.test',
} as const;

describe('T005 LinkParseRequest (R-1)', () => {
  it('T005, R-1: ссылка принимается без изменений', () => {
    expect(linkParseRequestSchema.parse({ url: 'HTTPS://Shop.test/A?b=1' })).toEqual({
      url: 'HTTPS://Shop.test/A?b=1',
    });
  });

  it('T005: 2048 символов принимается', () => {
    const url = urlOfLength(2048);

    expect(linkParseRequestSchema.parse({ url })).toEqual({ url });
  });

  it.each([
    [{ url: '' }, [{ path: 'url', code: 'too_small' }]],
    [{ url: 'ftp://example.test' }, [{ path: 'url', code: 'invalid_format' }]],
    [{ url: ' https://shop.test/' }, [{ path: 'url', code: 'invalid_format' }]],
    [{ url: 'https://shop.test/a\u0000b' }, [{ path: 'url', code: 'invalid_format' }]],
    [{}, [{ path: 'url', code: 'invalid_type' }]],
    [{ url: null }, [{ path: 'url', code: 'invalid_type' }]],
    [{ url: 42 }, [{ path: 'url', code: 'invalid_type' }]],
    [{ url: urlOfLength(2049) }, [{ path: 'url', code: 'too_big' }]],
  ])('T005, «Уточнения» W-6: %j → %j', (body, fields) => {
    expect(fieldsOf(linkParseRequestSchema.safeParse(body))).toEqual(fields);
  });

  it.each(['https://user:pass@shop.test/', 'https://shop.test:8080/', 'http://10.0.0.1/'])(
    'T005, FR-027…FR-029: "%s" проходит схему — сбой определяет разбор',
    (url) => {
      expect(linkParseRequestSchema.parse({ url })).toEqual({ url });
    },
  );

  it('T005: поля вне схемы игнорируются', () => {
    expect(
      linkParseRequestSchema.parse({ url: 'https://shop.test/', cookie: 'x', familyId: 'y' }),
    ).toEqual({ url: 'https://shop.test/' });
  });
});

describe('T005 LinkParseResult: LinkParseFailed (R-4, FR-027)', () => {
  it('T005, R-4: { status: "failed" } принимается', () => {
    expect(linkParseResultSchema.parse({ status: 'failed' })).toEqual({ status: 'failed' });
  });

  it('T005, FR-027: .encode с лишними полями даёт ровно { status: "failed" }', () => {
    const encoded = linkParseResultSchema.encode({
      status: 'failed',
      reason: 'blocked_address',
      title: 'A',
      store: 'Shop',
    } as z.input<typeof linkParseResultSchema>);

    expect(encoded).toEqual({ status: 'failed' });
    expect(JSON.stringify(encoded)).toBe('{"status":"failed"}');
  });

  it.each(['', 'ok', 'not_parsed', null])('T005, R-4: status %j → отказ', (status) => {
    expect(linkParseResultSchema.safeParse({ ...found, status }).success).toBe(false);
  });
});

describe('T005 LinkParseResult: LinkParseFound (R-4, FR-022…FR-025)', () => {
  it('T005: пример ответа W-6 принимается и кодируется без изменений', () => {
    expect(linkParseResultSchema.parse(found)).toEqual(found);
    expect(linkParseResultSchema.encode(found)).toEqual(found);
  });

  it('T005, FR-041: .encode отбрасывает поля вне схемы, в том числе поле брони', () => {
    const encoded = linkParseResultSchema.encode({
      ...found,
      html: '<p>x</p>',
      reservedByProfileId: '55555555-5555-4555-8555-555555555555',
    } as z.input<typeof linkParseResultSchema>);

    expect(Object.keys(encoded).sort()).toEqual(
      ['currency', 'imageUrl', 'price', 'status', 'store', 'title'].sort(),
    );
  });

  it.each([
    ['success: title и imageUrl', found],
    ['partial: только title', titleOnly],
    [
      'partial: только цена с валютой',
      { ...titleOnly, title: null, price: '1999', currency: 'USD' },
    ],
    [
      'partial: только imageUrl',
      { ...titleOnly, title: null, imageUrl: 'https://cdn.shop.test/a.png' },
    ],
    ['partial: title и цена', { ...titleOnly, price: '1999.9', currency: 'EUR' }],
  ])('T005, R-4: %s принимается', (_case, value) => {
    expect(linkParseResultSchema.parse(value)).toEqual(value);
  });

  it.each([
    ['success без title', { ...found, title: null }],
    ['success без imageUrl', { ...found, imageUrl: null }],
    [
      'success только с ценой',
      { ...titleOnly, status: 'success', title: null, price: '1', currency: 'USD' },
    ],
    ['partial с title и imageUrl', { ...found, status: 'partial' }],
    ['partial без title, цены и imageUrl', { ...titleOnly, title: null }],
  ])('T005, R-4: %s → custom на status', (_case, value) => {
    expect(fieldsOf(linkParseResultSchema.safeParse(value))).toEqual([
      { path: 'status', code: 'custom' },
    ]);
  });

  it('T005, FR-023: title 200 символов принимается, 201 → отказ', () => {
    expect(linkParseResultSchema.safeParse({ ...titleOnly, title: 'н'.repeat(200) }).success).toBe(
      true,
    );
    expect(linkParseResultSchema.safeParse({ ...titleOnly, title: 'н'.repeat(201) }).success).toBe(
      false,
    );
  });

  it.each([
    ['цена без валюты', { ...titleOnly, price: '1999' }],
    ['валюта без цены', { ...titleOnly, currency: 'USD' }],
  ])('T005, FR-024: %s → отказ', (_case, value) => {
    expect(linkParseResultSchema.safeParse(value).success).toBe(false);
  });

  it.each(['1999', '1999.9', '1999.99', '0'])(
    'T005, FR-024: цена "%s" принимается без нормализации',
    (price) => {
      const value = { ...titleOnly, price, currency: 'USD' };

      expect(linkParseResultSchema.parse(value)).toEqual(value);
    },
  );

  it.each(['1,5', '1.005', '-1', '1e3', '', '1000000000'])(
    'T005, FR-024: цена "%s" → отказ',
    (price) => {
      expect(
        linkParseResultSchema.safeParse({ ...titleOnly, price, currency: 'USD' }).success,
      ).toBe(false);
    },
  );

  it.each(['usd', 'XXX', ''])('T005, FR-024: валюта "%s" → отказ', (currency) => {
    expect(linkParseResultSchema.safeParse({ ...titleOnly, price: '1', currency }).success).toBe(
      false,
    );
  });

  it.each([
    'http://cdn.shop.test/a.png',
    'https://10.0.0.1/a.png',
    'https://0x7f000001/a.png',
    'https://router.local/a.png',
    '',
  ])('T005, FR-025: imageUrl "%s" → отказ', (imageUrl) => {
    expect(linkParseResultSchema.safeParse({ ...found, imageUrl }).success).toBe(false);
  });

  it.each([
    ['store отсутствует', { ...titleOnly, store: undefined }],
    ['store null', { ...titleOnly, store: null }],
    ['store пуст', { ...titleOnly, store: '' }],
    ['store 101 символ', { ...titleOnly, store: 'м'.repeat(101) }],
    ['store с управляющим символом', { ...titleOnly, store: 'a\u0000b' }],
  ])('T005, R-16: %s → отказ', (_case, value) => {
    expect(linkParseResultSchema.safeParse(value).success).toBe(false);
  });

  it.each(['title', 'price', 'currency', 'imageUrl'])(
    'T005, R-4: поле %s отсутствует → отказ (ненайденное поле — null)',
    (key) => {
      const value: Record<string, unknown> = { ...found };
      delete value[key];

      expect(linkParseResultSchema.safeParse(value).success).toBe(false);
    },
  );
});
