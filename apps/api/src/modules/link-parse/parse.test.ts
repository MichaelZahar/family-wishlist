import { linkParseResultSchema } from '@family-wishlist/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as SafeFetchModule from '../../outbound/safe-fetch.js';
import { type ResolveHost, safeFetch, type SafeFetchResult } from '../../outbound/safe-fetch.js';
import type * as ExtractModule from './extract.js';
import { extract } from './extract.js';
import { LINK_PARSE_MAX_CONCURRENT, parseLink, type ParseLinkOutcome } from './parse.js';

// F3 T032: исход разбора (specs/004-link-parsing/research.md, R-3, R-4; spec.md FR-026, FR-027,
// FR-045; находки H-1, L-6).
//
// Интерфейс модуля (реализует T044):
//   LINK_PARSE_MAX_CONCURRENT = 16
//   type ParseFailureReason = FetchFailureReason | 'no_metadata' | 'busy' | 'internal'
//   interface ParseLinkOptions {
//     allowLoopback: boolean;
//     resolveHost?: ResolveHost;            // передаётся в safeFetch как есть
//     acceptLanguage?: string | undefined;  // передаётся в safeFetch как есть
//   }
//   interface ParseLinkOutcome {
//     result: LinkParseResult;              // ответ W-6
//     reason: ParseFailureReason | null;    // причина сбоя для журнала; null — не сбой
//   }
//   parseLink(url: string, options: ParseLinkOptions): Promise<ParseLinkOutcome>
//     — safeFetch → charset → extract → sanitize → исход; не отклоняется: исключение → `failed`,
//       причина `internal`. Сверх LINK_PARSE_MAX_CONCURRENT одновременных разборов — сразу
//       `failed`, причина `busy`, safeFetch не вызывается.
//
// safeFetch подменён: страница — тело в тесте, сети нет. Данные вымышленные (C14).

vi.mock('../../outbound/safe-fetch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof SafeFetchModule>()),
  safeFetch: vi.fn(),
}));

vi.mock('./extract.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ExtractModule>();
  return { ...actual, extract: vi.fn(actual.extract) };
});

const actualExtract = (await vi.importActual<typeof ExtractModule>('./extract.js')).extract;
const fetchMock = vi.mocked(safeFetch);
const extractMock = vi.mocked(extract);

const PAGE_URL = 'https://www.shop.test/item/1';
const OPTIONS = { allowLoopback: false } as const;
const IMAGE = 'https://img.shop.test/a.jpg';

const meta = (property: string, content: string): string =>
  `<meta property="${property}" content="${content}">`;

const html = (...tags: string[]): string =>
  `<!doctype html><html><head><meta charset="utf-8">${tags.join('')}</head><body></body></html>`;

function page(body: string | Buffer, contentType = 'text/html; charset=utf-8'): SafeFetchResult {
  return {
    ok: true,
    url: new URL(PAGE_URL),
    redirects: 0,
    contentType,
    body: Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'),
  };
}

function servePage(body: string | Buffer, contentType?: string) {
  fetchMock.mockResolvedValue(page(body, contentType));
}

function expectContract(outcome: ParseLinkOutcome) {
  expect(linkParseResultSchema.safeParse(outcome.result).success, JSON.stringify(outcome)).toBe(
    true,
  );
}

beforeEach(() => {
  fetchMock.mockReset();
  extractMock.mockReset();
  extractMock.mockImplementation(actualExtract);
});

describe('F3 T032 R-4: исход разбора', () => {
  it('R-4: найдены название и картинка → success, store из og:site_name', async () => {
    servePage(
      html(meta('og:title', 'Наушники'), meta('og:image', IMAGE), meta('og:site_name', 'Shop')),
    );

    const outcome = await parseLink(PAGE_URL, OPTIONS);

    expect(outcome).toEqual({
      result: {
        status: 'success',
        title: 'Наушники',
        price: null,
        currency: null,
        imageUrl: IMAGE,
        store: 'Shop',
      },
      reason: null,
    });
    expectContract(outcome);
  });

  it('R-4: найдены все три поля → success', async () => {
    servePage(
      html(
        meta('og:title', 'Наушники'),
        meta('og:image', IMAGE),
        meta('product:price:amount', '34990'),
        meta('product:price:currency', 'RUB'),
      ),
    );

    const outcome = await parseLink(PAGE_URL, OPTIONS);

    expect(outcome.result).toEqual({
      status: 'success',
      title: 'Наушники',
      price: '34990',
      currency: 'RUB',
      imageUrl: IMAGE,
      store: 'shop.test',
    });
    expect(outcome.reason).toBeNull();
    expectContract(outcome);
  });

  it.each([
    ['только название', [meta('og:title', 'Наушники')], { title: 'Наушники' }],
    ['только картинка', [meta('og:image', IMAGE)], { imageUrl: IMAGE }],
    [
      'только цена с валютой',
      [meta('product:price:amount', '100'), meta('product:price:currency', 'USD')],
      { price: '100', currency: 'USD' },
    ],
    [
      'название и цена',
      [
        meta('og:title', 'Наушники'),
        meta('og:price:amount', '100'),
        meta('og:price:currency', 'USD'),
      ],
      { title: 'Наушники', price: '100', currency: 'USD' },
    ],
    [
      'цена и картинка',
      [meta('og:image', IMAGE), meta('og:price:amount', '100'), meta('og:price:currency', 'USD')],
      { imageUrl: IMAGE, price: '100', currency: 'USD' },
    ],
  ])('R-4: %s → partial, ненайденные поля null, store задан (FR-013)', async (_t, tags, found) => {
    servePage(html(...tags));

    const outcome = await parseLink(PAGE_URL, OPTIONS);

    expect(outcome.result).toEqual({
      status: 'partial',
      title: null,
      price: null,
      currency: null,
      imageUrl: null,
      store: 'shop.test',
      ...found,
    });
    expect(outcome.reason).toBeNull();
    expectContract(outcome);
  });

  it.each([
    ['без метаданных', html()],
    ['только og:site_name — магазин на исход не влияет', html(meta('og:site_name', 'Shop'))],
    ['только <title> (✅ Q-F3-1)', html('<title>Наушники</title>')],
    [
      'цена без валюты и негодная картинка',
      html(meta('product:price:amount', '100'), meta('og:image', 'http://img.shop.test/a.jpg')),
    ],
  ])('FR-026: %s → ровно { status: "failed" }, причина no_metadata', async (_t, body) => {
    servePage(body);

    const outcome = await parseLink(PAGE_URL, OPTIONS);

    expect(outcome).toEqual({ result: { status: 'failed' }, reason: 'no_metadata' });
    expect(JSON.stringify(outcome.result)).toBe('{"status":"failed"}');
    expectContract(outcome);
  });

  it.each(['timeout', 'blocked_address', 'not_html', 'too_large', 'dns_error'] as const)(
    'FR-027: сбой safeFetch %s → ровно { status: "failed" }, причина как есть',
    async (reason) => {
      fetchMock.mockResolvedValue({ ok: false, reason, redirects: 0 });

      const outcome = await parseLink(PAGE_URL, OPTIONS);

      expect(outcome).toEqual({ result: { status: 'failed' }, reason });
      expectContract(outcome);
    },
  );

  it('R-13: тело windows-1251 по charset из Content-Type — название без искажений', async () => {
    const title = 'Чайник';
    // «Чайник» в windows-1251.
    const encoded = Buffer.from([0xd7, 0xe0, 0xe9, 0xed, 0xe8, 0xea]);
    const body = Buffer.concat([
      Buffer.from('<html><head><meta property="og:title" content="'),
      encoded,
      Buffer.from('"></head></html>'),
    ]);
    fetchMock.mockResolvedValue(page(body, 'text/html; charset=windows-1251'));

    const outcome = await parseLink(PAGE_URL, OPTIONS);

    expect(outcome.result).toMatchObject({ status: 'partial', title });
  });

  it('R-16: относительная картинка и магазин — от итогового адреса safeFetch, не от исходной ссылки', async () => {
    fetchMock.mockResolvedValue({
      ...page(html(meta('og:title', 'Товар'), meta('og:image', '/img/a.jpg'))),
      url: new URL('https://www.final.test/p/2'),
      redirects: 2,
    } as SafeFetchResult);

    const outcome = await parseLink('https://short.test/x', OPTIONS);

    expect(outcome.result).toMatchObject({
      status: 'success',
      imageUrl: 'https://www.final.test/img/a.jpg',
      store: 'final.test',
    });
  });
});

describe('F3 T032 R-4: исключение в коде разбора → failed, причина internal', () => {
  it('R-4: safeFetch отклонился исключением → failed/internal, parseLink не отклоняется', async () => {
    fetchMock.mockRejectedValue(new TypeError(`Invalid URL ${PAGE_URL}`));

    const outcome = await parseLink(PAGE_URL, OPTIONS);

    expect(outcome).toEqual({ result: { status: 'failed' }, reason: 'internal' });
  });

  it('R-4: extract бросил исключение → failed/internal, parseLink не отклоняется', async () => {
    servePage(html(meta('og:title', 'Наушники')));
    extractMock.mockImplementation(() => {
      throw new RangeError('boom');
    });

    const outcome = await parseLink(PAGE_URL, OPTIONS);

    expect(outcome).toEqual({ result: { status: 'failed' }, reason: 'internal' });
  });
});

describe('F3 T032 R-11, R-12: параметры safeFetch', () => {
  it('R-11, R-12: ссылка, allowLoopback, resolveHost и acceptLanguage передаются в safeFetch', async () => {
    servePage(html(meta('og:title', 'Наушники')));
    const resolveHost = vi.fn<ResolveHost>(() => Promise.resolve(['127.0.0.1']));

    await parseLink(PAGE_URL, {
      allowLoopback: true,
      resolveHost,
      acceptLanguage: 'ru-RU,ru;q=0.9',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      PAGE_URL,
      expect.objectContaining({
        allowLoopback: true,
        resolveHost,
        acceptLanguage: 'ru-RU,ru;q=0.9',
      }),
    );
  });
});

describe('F3 T032 FR-045, R-3, H-1, L-6: предел одновременных разборов', () => {
  it('FR-045: LINK_PARSE_MAX_CONCURRENT = 16', () => {
    expect(LINK_PARSE_MAX_CONCURRENT).toBe(16);
  });

  it('FR-045: 16 висящих разборов — 17-й сразу failed/busy без safeFetch; после завершения место освобождается', async () => {
    const releases: (() => void)[] = [];
    fetchMock.mockImplementation(
      () =>
        new Promise<SafeFetchResult>((resolve) => {
          releases.push(() => {
            resolve(page(html(meta('og:title', 'Наушники'))));
          });
        }),
    );

    const hanging = Array.from({ length: LINK_PARSE_MAX_CONCURRENT }, () =>
      parseLink(PAGE_URL, OPTIONS),
    );
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(LINK_PARSE_MAX_CONCURRENT);
    });

    const over = await parseLink(PAGE_URL, OPTIONS);

    expect(over).toEqual({ result: { status: 'failed' }, reason: 'busy' });
    expect(fetchMock).toHaveBeenCalledTimes(LINK_PARSE_MAX_CONCURRENT);

    for (const release of releases) release();
    for (const outcome of await Promise.all(hanging)) {
      expect(outcome.result.status).toBe('partial');
    }

    servePage(html(meta('og:title', 'Наушники')));
    const after = await parseLink(PAGE_URL, OPTIONS);

    expect(after.result.status).toBe('partial');
    expect(fetchMock).toHaveBeenCalledTimes(LINK_PARSE_MAX_CONCURRENT + 1);
  });

  it('FR-045: разбор, завершившийся исключением, освобождает место', async () => {
    fetchMock.mockRejectedValue(new Error('boom'));
    const failed = await Promise.all(
      Array.from({ length: LINK_PARSE_MAX_CONCURRENT + 4 }, () => parseLink(PAGE_URL, OPTIONS)),
    );
    // Серия сверх предела: часть разборов — busy, остальные — internal; все — сбой.
    expect(failed.every((outcome: ParseLinkOutcome) => outcome.result.status === 'failed')).toBe(
      true,
    );

    fetchMock.mockReset();
    servePage(html(meta('og:title', 'Наушники')));
    const after = await Promise.all(
      Array.from({ length: LINK_PARSE_MAX_CONCURRENT }, () => parseLink(PAGE_URL, OPTIONS)),
    );

    expect(after.map((outcome: ParseLinkOutcome) => outcome.reason)).toEqual(
      Array.from({ length: LINK_PARSE_MAX_CONCURRENT }, () => null),
    );
    expect(fetchMock).toHaveBeenCalledTimes(LINK_PARSE_MAX_CONCURRENT);
  });
});
