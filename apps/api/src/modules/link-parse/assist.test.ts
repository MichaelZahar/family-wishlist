import { linkParseResultSchema } from '@family-wishlist/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type PageReader, PageReaderError, type PageReading } from '../../outbound/page-reader.js';
import type * as SafeFetchModule from '../../outbound/safe-fetch.js';
import {
  type FetchFailureReason,
  safeFetch,
  type SafeFetchResult,
} from '../../outbound/safe-fetch.js';
import {
  ASSISTS_MAX_CONCURRENT,
  ASSISTS_PER_DAY,
  ASSISTS_PER_USER_PER_DAY,
  createLinkAssist,
} from './assist.js';
import { LINK_PARSE_MAX_CONCURRENT, type LinkParseRecord, parseLink } from './parse.js';

// F3 T110: запасной разбор через Claude (spec.md FR-050…FR-055, US6; ADR-020). `safeFetch` и
// чтение страницы подменены, сети нет. Данные вымышленные (C14).

vi.mock('../../outbound/safe-fetch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof SafeFetchModule>()),
  safeFetch: vi.fn(),
}));

const fetchMock = vi.mocked(safeFetch);
const LINK = 'https://www.shop.test/item/1';
const IMAGE = 'https://img.shop.test/a.jpg';
const READING: PageReading = {
  title: 'Табурет',
  price: '145.00',
  currency: 'EUR',
  imageUrl: IMAGE,
  fetched: true,
  usage: { inputTokens: 12_000, outputTokens: 90 },
};

const failure = (reason: FetchFailureReason, status?: number): SafeFetchResult => ({
  ok: false,
  reason,
  redirects: 0,
  ...(status === undefined ? {} : { status }),
});

function page(meta: Record<string, string>, url = LINK): SafeFetchResult {
  const tags = Object.entries(meta).map(
    ([key, value]) => `<meta property="${key}" content="${value}">`,
  );
  return {
    ok: true,
    url: new URL(url),
    redirects: 0,
    contentType: 'text/html; charset=utf-8',
    body: Buffer.from(`<!doctype html><html><head>${tags.join('')}</head></html>`),
  };
}

// Ответ `safeFetch`; адрес страницы проверен, если не сказано иное.
function respond(result: SafeFetchResult, verified = true): void {
  fetchMock.mockImplementation((_url, options) => {
    if (verified) options.onVerified?.();
    return Promise.resolve(result);
  });
}

function setup(answer: () => Promise<PageReading> = () => Promise.resolve(READING)) {
  const read = vi.fn<PageReader['read']>(answer);
  const service = createLinkAssist({ read });
  const records: LinkParseRecord[] = [];
  const push = (record: LinkParseRecord) => void records.push(record);
  return {
    read,
    records,
    parse: async (url = LINK, userId = 'user-1') => {
      const { result } = await parseLink(url, {
        allowLoopback: false,
        log: { info: push, error: push },
        assist: { service, userId },
      });
      expect(linkParseResultSchema.safeParse(result).success).toBe(true);
      return result;
    },
  };
}

describe('F3 T110 запасной разбор', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('US6 сценарий 1: сайт отказал нашему серверу — поля от Claude, магазин — домен', async () => {
    respond(failure('http_status', 403));
    const { parse, read, records } = setup();

    await expect(parse()).resolves.toEqual({
      status: 'success',
      title: 'Табурет',
      price: '145.00',
      currency: 'EUR',
      imageUrl: IMAGE,
      store: 'shop.test',
    });
    expect(read).toHaveBeenCalledExactlyOnceWith(LINK);
    expect(records).toMatchObject([
      {
        outcome: 'success',
        host: 'www.shop.test',
        httpStatus: 403,
        assist: {
          outcome: 'answered',
          fetched: true,
          price: true,
          inputTokens: 12_000,
          outputTokens: 90,
        },
      },
    ]);
    expect(JSON.stringify(records)).not.toContain('/item/1');
  });

  it('US6 сценарий 2: на странице нет цены — от Claude только цена', async () => {
    respond(
      page({
        'og:title': 'Кофе',
        'og:image': 'https://img.shop.test/own.jpg',
        'og:site_name': 'Shop',
      }),
    );
    const { parse } = setup();

    await expect(parse()).resolves.toEqual({
      status: 'success',
      title: 'Кофе',
      price: '145.00',
      currency: 'EUR',
      imageUrl: 'https://img.shop.test/own.jpg',
      store: 'Shop',
    });
  });

  it('FR-050: всё найдено на странице — Claude не вызывается', async () => {
    respond(
      page({
        'og:title': 'Кофе',
        'og:image': IMAGE,
        'product:price:amount': '4.45',
        'product:price:currency': 'EUR',
      }),
    );
    const { parse, read, records } = setup();

    await parse();
    expect(read).not.toHaveBeenCalled();
    expect(records[0]).not.toHaveProperty('assist');
  });

  it.each<FetchFailureReason>([
    'invalid_url',
    'blocked_scheme_port',
    'credentials',
    'blocked_host',
    'blocked_address',
    'dns_error',
    'bad_redirect',
    'not_html',
    'internal',
  ])('FR-051: %s — ссылка не передаётся, разбор — сбой', async (reason) => {
    respond(failure(reason));
    const { parse, read } = setup();

    await expect(parse()).resolves.toEqual({ status: 'failed' });
    expect(read).not.toHaveBeenCalled();
  });

  it('FR-053: ответ Claude проходит санитизацию', async () => {
    respond(failure('timeout'));
    const { parse } = setup(() =>
      Promise.resolve({
        ...READING,
        title: '<b>Табурет</b><script>alert(1)</script>',
        price: '145,00 €',
        imageUrl: 'http://127.0.0.1/a.jpg',
      }),
    );

    await expect(parse()).resolves.toMatchObject({
      status: 'partial',
      title: 'Табурет',
      price: null,
      currency: null,
      imageUrl: null,
    });
  });

  it('US6 сценарий 3: Claude ничего не нашёл или дал ошибку — обычный сбой, код в журнале', async () => {
    respond(failure('http_status'));
    const empty = { title: null, price: null, currency: null, imageUrl: null };
    const nothing = setup(() => Promise.resolve({ ...READING, ...empty }));
    await expect(nothing.parse()).resolves.toEqual({ status: 'failed' });
    expect(nothing.records).toMatchObject([{ assist: { outcome: 'answered', price: false } }]);

    const { parse, records } = setup(() => Promise.reject(new PageReaderError('http_400')));
    await expect(parse()).resolves.toEqual({ status: 'failed' });
    expect(records).toMatchObject([
      { reason: 'http_status', assist: { outcome: 'error', code: 'http_400' } },
    ]);
  });

  it('FR-054: не больше 20 ссылок в день на пользователя и 60 на сервис; через сутки — снова', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    respond(failure('http_status'));
    const { parse, read, records } = setup();
    const times = async (count: number, userId: string) => {
      for (let index = 0; index < count; index += 1) await parse(LINK, userId);
    };

    await times(ASSISTS_PER_USER_PER_DAY + 1, 'user-1');
    expect(read).toHaveBeenCalledTimes(ASSISTS_PER_USER_PER_DAY);
    expect(records.at(-1)?.assist).toEqual({ outcome: 'limit' });

    await times(ASSISTS_PER_USER_PER_DAY, 'user-2');
    await times(ASSISTS_PER_USER_PER_DAY, 'user-3');
    await times(1, 'user-4');
    expect(read).toHaveBeenCalledTimes(ASSISTS_PER_DAY);

    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000);
    await times(1, 'user-1');
    expect(read).toHaveBeenCalledTimes(ASSISTS_PER_DAY + 1);
  });

  it('FR-051: срок вышел до проверки адреса — ссылка не передаётся', async () => {
    respond(failure('timeout'), false);
    const { parse, read } = setup();

    await expect(parse()).resolves.toEqual({ status: 'failed' });
    expect(read).not.toHaveBeenCalled();
  });

  it.each(['https://203.0.113.5/p', `https://www.shop.test/${'a'.repeat(250)}`])(
    'FR-051: %s — ссылка не передаётся, записи assist нет',
    async (url) => {
      respond(failure('http_status'));
      const { parse, read, records } = setup();

      await expect(parse(url)).resolves.toEqual({ status: 'failed' });
      expect(read).not.toHaveBeenCalled();
      expect(records[0]).not.toHaveProperty('assist');
    },
  );

  it('R-30: после редиректа передаётся итоговый адрес', async () => {
    respond(page({ 'og:title': 'Кофе' }, 'https://new.shop.test/2'));
    const { parse, read } = setup();

    await parse();
    expect(read).toHaveBeenCalledExactlyOnceWith('https://new.shop.test/2');
  });

  it('US6 сценарий 3: ошибка Claude — найденное на странице остаётся', async () => {
    respond(page({ 'og:title': 'Кофе' }));
    const { parse } = setup(() => Promise.reject(new PageReaderError('timeout')));

    await expect(parse()).resolves.toMatchObject({ status: 'partial', title: 'Кофе', price: null });
  });

  it('FR-054: дорогие ответы, в том числе с ошибкой, закрывают расход раньше числа ссылок', async () => {
    respond(failure('http_status'));
    const usage = { inputTokens: 900_000, outputTokens: 100 };
    for (const answer of [
      () => Promise.resolve({ ...READING, usage }),
      () => Promise.reject(new PageReaderError('stop_max_tokens', usage)),
    ]) {
      const { parse, read, records } = setup(answer);
      await parse();
      await parse(LINK, 'user-2');
      expect(read).toHaveBeenCalledTimes(1);
      expect(records.map(({ assist }) => assist)).toMatchObject([usage, { outcome: 'limit' }]);
    }
  });

  it('FR-054: пятое одновременное обращение — без запроса; место обычного разбора свободно', async () => {
    respond(failure('http_status'));
    const waiting: (() => void)[] = [];
    const { parse, read, records } = setup(
      () =>
        new Promise((resolve) => {
          waiting.push(() => resolve(READING));
        }),
    );

    const first = Array.from({ length: ASSISTS_MAX_CONCURRENT }, () => parse());
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(ASSISTS_MAX_CONCURRENT));
    await Promise.all(Array.from({ length: LINK_PARSE_MAX_CONCURRENT }, () => parse()));
    expect(records).toHaveLength(LINK_PARSE_MAX_CONCURRENT);
    for (const record of records) {
      expect(record).toMatchObject({ reason: 'http_status', assist: { outcome: 'busy' } });
    }

    for (const release of waiting) release();
    await expect(Promise.all(first)).resolves.toHaveLength(ASSISTS_MAX_CONCURRENT);
  });
});
