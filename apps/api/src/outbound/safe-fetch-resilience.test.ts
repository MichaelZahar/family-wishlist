import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { FULL_HTML, type LinkPages, startLinkPages } from '../test/link-pages.js';
import { type ResolveHost, safeFetch, type SafeFetchResult } from './safe-fetch.js';

// F3 T021: устойчивость `safeFetch` к битым и оборванным ответам (specs/004-link-parsing/
// research.md, R-10; находка M-2). Цепочка «ответ → распаковка → счётчик» собирается только
// `stream.pipeline` с общим сигналом: ошибка любого потока — сбой разбора, а не
// `uncaughtException` и падение единственного процесса API.
//
// Интерфейс `safeFetch` — `apps/api/src/outbound/safe-fetch.test.ts` (T020).

const HOST = 'www.shop.test';
const SLOW_TEST = { timeout: 20_000 } as const;

const resolveHost: ResolveHost = () => Promise.resolve(['127.0.0.1']);

let pages: LinkPages;
const unhandled: unknown[] = [];
const uncaught: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);
const onUncaught = (error: unknown) => uncaught.push(error);

beforeAll(async () => {
  pages = await startLinkPages();
  process.on('unhandledRejection', onUnhandled);
  process.on('uncaughtException', onUncaught);
});

afterAll(async () => {
  process.off('unhandledRejection', onUnhandled);
  process.off('uncaughtException', onUncaught);
  await pages.close();
});

beforeEach(() => {
  pages.reset();
  unhandled.length = 0;
  uncaught.length = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
});

const fetchPage = (path: string): Promise<SafeFetchResult> =>
  safeFetch(pages.url(path, HOST), { allowLoopback: true, resolveHost });

// Ошибки потоков всплывают на следующих тиках: пауза перед проверкой обработчиков процесса.
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

async function expectSurvived(result: SafeFetchResult): Promise<void> {
  expect(result.ok, 'ожидался сбой').toBe(false);
  await settle();
  expect(unhandled).toEqual([]);
  expect(uncaught).toEqual([]);

  // Процесс жив, клиент работает: повторная загрузка после сбоя.
  const again = await fetchPage('/full');
  expect(again).toMatchObject({ ok: true });
  if (again.ok) expect(Buffer.from(again.body).toString('utf8')).toBe(FULL_HTML);
}

describe('F3 T021 M-2, R-10: битые и оборванные ответы — сбой, процесс жив', () => {
  // T028 M-2: причина сбоя закреплена (R-20), а не «любой сбой». Битое сжатое тело —
  // `bad_encoding` (FR-034); обрыв соединения посреди тела — `connect_error`.
  it.each([
    ['/broken/gzip', 'bad_encoding'],
    ['/broken/br', 'bad_encoding'],
    ['/broken/chunked', 'connect_error'],
    ['/broken/rst', 'connect_error'],
  ] as const)('T021 M-2, T028 M-2: %s → сбой %s, процесс жив', async (path, reason) => {
    const result = await fetchPage(path);

    expect(result).toEqual({ ok: false, reason, redirects: 0 });
    await expectSurvived(result);
  });

  it(
    'T021 M-2: отмена во время распаковки (срок истёк посреди сжатого тела) → timeout',
    SLOW_TEST,
    async () => {
      const result = await fetchPage('/gzip-stall');

      expect(result).toMatchObject({ ok: false, reason: 'timeout' });
      await expectSurvived(result);
    },
  );

  it('T021 M-2: предел размера посреди распаковки → too_large', async () => {
    const result = await fetchPage('/gzip-bomb');

    expect(result).toMatchObject({ ok: false, reason: 'too_large' });
    await expectSurvived(result);
  });

  it('T021 M-2: несколько битых ответов одновременно — каждый сбой, процесс жив', async () => {
    const results = await Promise.all(
      ['/broken/gzip', '/broken/br', '/broken/chunked', '/broken/rst', '/gzip-bomb'].map(fetchPage),
    );

    expect(results.map((result) => (result.ok ? 'ok' : result.reason))).toEqual([
      'bad_encoding',
      'bad_encoding',
      'connect_error',
      'connect_error',
      'too_large',
    ]);
    await expectSurvived(results[0] as SafeFetchResult);
  });
});
