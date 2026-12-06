import { execFile, execFileSync } from 'node:child_process';
import { scrypt } from 'node:crypto';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net, { type AddressInfo } from 'node:net';
import tls from 'node:tls';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  FULL_HTML,
  LINK_PAGE_BODY_LIMIT,
  type LinkPages,
  startLinkPages,
} from '../test/link-pages.js';
import {
  createLookup,
  createResolveHost,
  createSafeAgent,
  type ResolveHost,
  safeFetch,
  type SafeFetchResult,
} from './safe-fetch.js';

// F3 T020: SSRF-клиент `safeFetch` (specs/004-link-parsing/research.md, R-8…R-12, R-20;
// spec.md FR-028…FR-036, SC-004; находки H-1, M-6, L-4).
//
// Интерфейс модуля (реализует T025):
//   safeFetch(url: string, options: SafeFetchOptions): Promise<SafeFetchResult> — не отклоняется:
//     любой сбой — результат с причиной R-20, без текста ошибок Node (M-4).
//   SafeFetchOptions = {
//     allowLoopback: boolean;               // обход R-12
//     resolveHost?: ResolveHost;            // по умолчанию — createResolveHost() (c-ares)
//     acceptLanguage?: string | undefined;  // Accept-Language запроса W-6 (R-11)
//   }
//   SafeFetchResult =
//     | { ok: true; url: URL; redirects: number; contentType: string; body: Buffer }
//     | { ok: false; reason: FetchFailureReason; redirects: number }
//     url — итоговый адрес после редиректов; contentType — заголовок ответа как есть;
//     body — тело после распаковки, ≤ 2 097 152 байт.
//   ResolveHost = (hostname: string, signal: AbortSignal) => Promise<string[]>
//     — адреса без скобок; вызывается один раз на переход и только для имени (R-8, FR-030).
//   createResolveHost(options?: { servers?: readonly string[] }): ResolveHost
//     — `dns.promises.Resolver({ timeout, tries: 1 })`, серверы — `setServers(servers)`,
//       `resolve4` + `resolve6` параллельно, `cancel()` по сигналу (H-1).
//   createLookup(addresses: readonly string[]): LookupFunction — без DNS, поддерживает `all: true`.
//   createSafeAgent(protocol: 'http:' | 'https:', { lookup, allowLoopback }): http.Agent
//     — без keepAlive; `createConnection(options)` бросает исключение до открытия сокета, если
//       `options.lookup !== lookup` или `options.host` — адрес IP вне R-7 (M-6).
//
// Сети нет: страницы — `link-pages` на 127.0.0.1, DNS — подменённый `resolveHost` или локальный
// `dgram`-сервер. Обход R-12 включён там, где нужен сервер страниц на 127.0.0.1.

const HOST = 'www.shop.test';
const LOOPBACK = { allowLoopback: true } as const;
const TIMEOUT_MS = 5_000;
// M4: срок — не позже 5 с от начала, допуск ≤ 250 мс.
const TIMEOUT_TOLERANCE_MS = 250;
const SLOW_TEST = { timeout: 20_000 } as const;

const USER_AGENT = 'Mozilla/5.0 (compatible; FamilyWishlistBot/1.0)';
const ACCEPT = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1';
const ACCEPT_ENCODING = 'gzip, deflate, br';

const API_DIR = fileURLToPath(new URL('../..', import.meta.url));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// `resolveHost`, который отвечает адресами по имени и считает вызовы.
function fakeDns(table: Record<string, string[]> = { [HOST]: ['127.0.0.1'] }) {
  return vi.fn<ResolveHost>((hostname) => {
    const addresses = table[hostname];
    return addresses === undefined
      ? Promise.reject(
          Object.assign(new Error(`queryA ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }),
        )
      : Promise.resolve([...addresses]);
  });
}

// `resolveHost`, который нельзя вызывать: адрес в ссылке разрешается без DNS.
const noDns = () => vi.fn<ResolveHost>(() => Promise.reject(new Error('DNS не должен вызываться')));

function failure(result: SafeFetchResult) {
  expect(result.ok, 'ожидался сбой').toBe(false);
  return result as Extract<SafeFetchResult, { ok: false }>;
}

function success(result: SafeFetchResult) {
  expect(result, 'ожидалась загрузка').toMatchObject({ ok: true });
  return result as Extract<SafeFetchResult, { ok: true }>;
}

// Попытки соединения из процесса: `net.Socket.prototype.connect` вызывают и `net.connect`,
// и `tls.connect`. Счётчик 0 — ни TCP, ни TLS ClientHello не уходили.
// Исходный метод — из дескриптора: вызывается с `this` сокета через `apply`.
const originalConnect = Object.getOwnPropertyDescriptor(net.Socket.prototype, 'connect')?.value as (
  ...args: unknown[]
) => net.Socket;

function watchConnects(afterConnect?: (socket: net.Socket) => void) {
  const impl = function (this: net.Socket, ...args: unknown[]) {
    const socket = originalConnect.apply(this, args);
    afterConnect?.(this);
    return socket;
  } as unknown as typeof net.Socket.prototype.connect;

  return vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(impl);
}

async function timed<T>(action: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const started = performance.now();
  const value = await action();
  return { value, ms: performance.now() - started };
}

function expectDeadline(ms: number) {
  expect(ms).toBeGreaterThanOrEqual(TIMEOUT_MS - 100);
  expect(ms).toBeLessThanOrEqual(TIMEOUT_MS + TIMEOUT_TOLERANCE_MS);
}

async function closedPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

let pages: LinkPages;

beforeAll(async () => {
  pages = await startLinkPages();
});

afterAll(() => pages.close());

beforeEach(() => pages.reset());

afterEach(() => {
  vi.restoreAllMocks();
});

describe('F3 T020 R-8: загрузка страницы', () => {
  it('T020 R-8: имя → resolveHost(hostname, signal) один раз → страница; итоговый адрес, тип, тело', async () => {
    const resolveHost = fakeDns();
    const connects = watchConnects();

    const result = success(await safeFetch(pages.url('/full', HOST), { ...LOOPBACK, resolveHost }));

    expect(result.url).toBeInstanceOf(URL);
    expect(result.url.href).toBe(pages.url('/full', HOST));
    expect(result.redirects).toBe(0);
    expect(result.contentType).toBe('text/html; charset=utf-8');
    expect(Buffer.from(result.body).toString('utf8')).toBe(FULL_HTML);
    expect(resolveHost).toHaveBeenCalledTimes(1);
    expect(resolveHost).toHaveBeenCalledWith(HOST, expect.any(AbortSignal));
    expect(connects).toHaveBeenCalledTimes(1);
    expect(pages.requests).toHaveLength(1);
    expect(pages.requests[0]).toMatchObject({
      method: 'GET',
      path: '/full',
      localAddress: '127.0.0.1',
    });
  });

  it('T020 R-8: адрес IP в ссылке — без DNS-запроса', async () => {
    const resolveHost = noDns();

    success(await safeFetch(pages.url('/full'), { ...LOOPBACK, resolveHost }));

    expect(resolveHost).not.toHaveBeenCalled();
    expect(pages.count('/full')).toBe(1);
  });

  it('T020 FR-035: ресурсы страницы (<img>, <link>, <script>) не загружаются', async () => {
    success(await safeFetch(pages.url('/full', HOST), { ...LOOPBACK, resolveHost: fakeDns() }));

    expect(pages.requests.map((request) => request.path)).toEqual(['/full']);
  });

  it.each(['gzip', 'x-gzip', 'deflate', 'br', 'identity'])(
    'T020 R-10: Content-Encoding %s распаковывается',
    async (encoding) => {
      const result = success(
        await safeFetch(pages.url(`/encoded/${encoding}`, HOST), {
          ...LOOPBACK,
          resolveHost: fakeDns(),
        }),
      );

      expect(Buffer.from(result.body).toString('utf8')).toBe(FULL_HTML);
    },
  );

  it('T020 M-4: safeFetch не отклоняется; результат сбоя — только ok, reason, redirects, без текста ошибок Node', async () => {
    const resolveHost = fakeDns({});

    const promise = safeFetch(pages.url('/full', 'missing.shop.test'), {
      ...LOOPBACK,
      resolveHost,
    });

    await expect(promise).resolves.toEqual({ ok: false, reason: 'dns_error', redirects: 0 });
    expect(JSON.stringify(await promise)).not.toContain('missing.shop.test');
  });

  it('T020 R-8: DNS без адресов → dns_error', async () => {
    const resolveHost = vi.fn<ResolveHost>(() => Promise.resolve([]));
    const connects = watchConnects();

    expect(
      failure(await safeFetch(pages.url('/full', HOST), { ...LOOPBACK, resolveHost })).reason,
    ).toBe('dns_error');
    expect(connects).not.toHaveBeenCalled();
  });

  it('T020 R-8: соединение отклонено → connect_error', async () => {
    const port = await closedPort();

    const result = await safeFetch(`http://${HOST}:${port}/full`, {
      ...LOOPBACK,
      resolveHost: fakeDns(),
    });

    expect(failure(result).reason).toBe('connect_error');
  });
});

describe('F3 T020 R-6, R-7 FR-028…FR-031, AC-5, SC-004: запрещённые адреса — соединения нет', () => {
  // Внутренний адрес каждой группы FR-031 и таблицы R-7, который вернул DNS.
  const INTERNAL = [
    '127.0.0.2',
    '0.0.0.0',
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '100.64.0.1',
    '169.254.169.254',
    '168.63.129.16',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:7f00:1',
    '::ffff:a00:1',
    '64:ff9b::a00:1',
  ];

  it.each(INTERNAL)('T020 AC-5: DNS даёт %s → blocked_address, соединения нет', async (address) => {
    const resolveHost = fakeDns({ [HOST]: [address] });
    const connects = watchConnects();

    const result = await safeFetch(pages.url('/full', HOST), { ...LOOPBACK, resolveHost });

    expect(failure(result).reason).toBe('blocked_address');
    expect(resolveHost).toHaveBeenCalledTimes(1);
    expect(connects).not.toHaveBeenCalled();
    expect(pages.connections).toBe(0);
    expect(pages.requests).toEqual([]);
  });

  it.each([
    ['127.0.0.1', '10.0.0.1'],
    ['10.0.0.1', '127.0.0.1'],
    ['127.0.0.1', 'fd00::1'],
  ])(
    'T020 Edge Cases: несколько адресов, один внутренний (%s, %s) → сбой без соединения',
    async (...addresses) => {
      const connects = watchConnects();

      const result = await safeFetch(pages.url('/full', HOST), {
        ...LOOPBACK,
        resolveHost: fakeDns({ [HOST]: addresses }),
      });

      expect(failure(result).reason).toBe('blocked_address');
      expect(connects).not.toHaveBeenCalled();
      expect(pages.requests).toEqual([]);
    },
  );

  // Формы 127.0.0.1 — без обхода (R-12 разрешает ровно 127.0.0.1); остальные — с обходом и без.
  it.each([
    ['http://10.0.0.1/', true],
    ['http://169.254.169.254/latest/meta-data/', true],
    ['http://[::1]/', true],
    ['http://[fd00::1]/', true],
    ['http://127.0.0.2/', true],
    ['http://[::ffff:127.0.0.1]/', true],
    ['http://0x7f.1/', false],
    ['http://2130706433/', false],
    ['http://127.1/', false],
  ])(
    'T020 AC-5: адрес в ссылке %s → blocked_address, DNS и соединения нет (обход: %s)',
    async (url, withLoopback) => {
      const modes = withLoopback ? [false, true] : [false];

      for (const allowLoopback of modes) {
        const resolveHost = noDns();
        const connects = watchConnects();

        expect(failure(await safeFetch(url, { allowLoopback, resolveHost })).reason).toBe(
          'blocked_address',
        );
        expect(resolveHost).not.toHaveBeenCalled();
        expect(connects).not.toHaveBeenCalled();
        connects.mockRestore();
      }
    },
  );

  it('T020 R-12: без обхода 127.0.0.1 запрещён — и после DNS, и в ссылке', async () => {
    const resolveHost = fakeDns();
    const connects = watchConnects();

    expect(
      failure(await safeFetch(`http://${HOST}/full`, { allowLoopback: false, resolveHost })).reason,
    ).toBe('blocked_address');
    expect(
      failure(await safeFetch('http://127.0.0.1/full', { allowLoopback: false, resolveHost }))
        .reason,
    ).toBe('blocked_address');
    expect(connects).not.toHaveBeenCalled();
  });

  it.each([
    [`http://user:pass@${HOST}/full`, 'credentials'],
    [`https://user@${HOST}/full`, 'credentials'],
    [`http://${HOST}:8080/full`, 'blocked_scheme_port'],
    [`https://${HOST}:80/full`, 'blocked_scheme_port'],
    [`ftp://${HOST}/full`, 'blocked_scheme_port'],
    ['http://localhost/full', 'blocked_host'],
    ['http://router.local./full', 'blocked_host'],
    ['http://postgres/full', 'blocked_host'],
    ['not a url', 'invalid_url'],
  ])('T020 FR-028, FR-029, FR-031: %s → %s до DNS-запроса', async (url, reason) => {
    const resolveHost = noDns();
    const connects = watchConnects();

    expect(failure(await safeFetch(url, { allowLoopback: false, resolveHost })).reason).toBe(
      reason,
    );
    expect(resolveHost).not.toHaveBeenCalled();
    expect(connects).not.toHaveBeenCalled();
  });

  it('T020 R-12: при обходе порт вне 80/443 — только если все адреса 127.0.0.1', async () => {
    const connects = watchConnects();

    const result = await safeFetch(pages.url('/full', HOST), {
      ...LOOPBACK,
      resolveHost: fakeDns({ [HOST]: ['127.0.0.1', '2001:4860::8888'] }),
    });

    expect(failure(result).reason).toBe('blocked_scheme_port');
    expect(connects).not.toHaveBeenCalled();
  });
});

describe('F3 T020 FR-030: DNS rebinding — одно разрешение имени на переход', () => {
  it('T020 FR-030: второй ответ DNS (внутренний адрес) не используется; resolveHost вызван ровно один раз', async () => {
    const answers = [['127.0.0.1'], ['10.0.0.1']];
    const resolveHost = vi.fn<ResolveHost>(() => Promise.resolve(answers.shift() ?? ['10.0.0.1']));
    const connects = watchConnects();

    success(await safeFetch(pages.url('/full', HOST), { ...LOOPBACK, resolveHost }));

    expect(resolveHost).toHaveBeenCalledTimes(1);
    expect(connects).toHaveBeenCalledTimes(1);
    expect(pages.requests).toHaveLength(1);
    expect(pages.requests[0]?.localAddress).toBe('127.0.0.1');
  });

  it('T020 FR-030, R-9: на каждый переход цепочки — ровно один вызов resolveHost', async () => {
    const resolveHost = fakeDns();

    const result = success(
      await safeFetch(pages.url('/redirect/3', HOST), { ...LOOPBACK, resolveHost }),
    );

    expect(result.redirects).toBe(3);
    expect(resolveHost).toHaveBeenCalledTimes(4);
  });

  it('T020 R-20 (ревью T066): onTarget — на каждом переходе по порядку; результат без лишних полей', async () => {
    const onTarget = vi.fn<(url: URL) => void>();

    const result = success(
      await safeFetch(pages.url('/redirect/3', HOST), {
        ...LOOPBACK,
        resolveHost: fakeDns(),
        onTarget,
      }),
    );

    expect(onTarget).toHaveBeenCalledTimes(4);
    expect(onTarget.mock.calls.map(([url]) => url.href)).toEqual([
      pages.url('/redirect/3', HOST),
      pages.url('/redirect/2', HOST),
      pages.url('/redirect/1', HOST),
      pages.url('/full', HOST),
    ]);
    expect(Object.keys(result).sort()).toEqual(['body', 'contentType', 'ok', 'redirects', 'url']);
  });
});

describe('F3 T020 R-9 FR-032: редиректы', () => {
  it('T020 FR-032: 3 перехода проходят; итоговый адрес — /full', async () => {
    const result = success(
      await safeFetch(pages.url('/redirect/3', HOST), { ...LOOPBACK, resolveHost: fakeDns() }),
    );

    expect(result.url.href).toBe(pages.url('/full', HOST));
    expect(pages.requests.map((request) => request.path)).toEqual([
      '/redirect/3',
      '/redirect/2',
      '/redirect/1',
      '/full',
    ]);
  });

  it('T020 FR-032: 4-й редирект → too_many_redirects, по нему не переходит', async () => {
    const result = failure(
      await safeFetch(pages.url('/redirect/4', HOST), { ...LOOPBACK, resolveHost: fakeDns() }),
    );

    expect(result.reason).toBe('too_many_redirects');
    expect(result.redirects).toBe(3);
    expect(pages.requests.map((request) => request.path)).toEqual([
      '/redirect/4',
      '/redirect/3',
      '/redirect/2',
      '/redirect/1',
    ]);
    expect(pages.count('/full')).toBe(0);
  });

  it('T020 FR-032: /redirect-internal → http://10.0.0.1/ → blocked_address, соединения с 10.0.0.1 нет', async () => {
    const connects = watchConnects();

    const result = failure(
      await safeFetch(pages.url('/redirect-internal', HOST), {
        ...LOOPBACK,
        resolveHost: fakeDns(),
      }),
    );

    expect(result.reason).toBe('blocked_address');
    expect(result.redirects).toBe(1);
    // Единственное соединение — с сервером страниц.
    expect(connects).toHaveBeenCalledTimes(1);
    expect(pages.count('/redirect-internal')).toBe(1);
  });

  it('T020 FR-032: редирект на имя с внутренним адресом → blocked_address, соединения нет', async () => {
    const resolveHost = fakeDns({ [HOST]: ['127.0.0.1'], 'evil.shop.test': ['169.254.169.254'] });
    const connects = watchConnects();
    const location = encodeURIComponent('http://evil.shop.test/latest/meta-data/');

    const result = await safeFetch(pages.url(`/redirect-to?location=${location}`, HOST), {
      ...LOOPBACK,
      resolveHost,
    });

    expect(failure(result).reason).toBe('blocked_address');
    expect(resolveHost).toHaveBeenNthCalledWith(2, 'evil.shop.test', expect.any(AbortSignal));
    expect(connects).toHaveBeenCalledTimes(1);
  });

  it('T020 Edge Cases: переход http: → https: 443 разрешён и проверяется заново (DNS и R-7)', async () => {
    const answers = [['127.0.0.1'], ['10.0.0.1']];
    const resolveHost = vi.fn<ResolveHost>(() => Promise.resolve(answers.shift() ?? []));
    const connects = watchConnects();
    const location = encodeURIComponent(`https://${HOST}/secure`);

    const result = await safeFetch(pages.url(`/redirect-to?location=${location}`, HOST), {
      ...LOOPBACK,
      resolveHost,
    });

    // Не bad_redirect: пара https + 443 допустима; сбой — по адресу второго разрешения.
    expect(failure(result).reason).toBe('blocked_address');
    expect(resolveHost).toHaveBeenCalledTimes(2);
    expect(connects).toHaveBeenCalledTimes(1);
  });

  it.each([
    `https://${HOST}:80/x`,
    `http://${HOST}:443/x`,
    `ftp://${HOST}/x`,
    'javascript:alert(1)',
    'data:text/html,hi',
  ])('T020 Edge Cases: редирект на %s → bad_redirect, перехода нет', async (target) => {
    const resolveHost = fakeDns();
    const connects = watchConnects();

    const result = await safeFetch(
      pages.url(`/redirect-to?location=${encodeURIComponent(target)}`, HOST),
      {
        ...LOOPBACK,
        resolveHost,
      },
    );

    expect(failure(result).reason).toBe('bad_redirect');
    expect(resolveHost).toHaveBeenCalledTimes(1);
    expect(connects).toHaveBeenCalledTimes(1);
  });

  it('T020 FR-029, FR-032: редирект на ссылку с учётными данными → сбой, перехода нет', async () => {
    const resolveHost = fakeDns();
    const location = encodeURIComponent(`http://user:pass@${HOST}/x`);

    const result = failure(
      await safeFetch(pages.url(`/redirect-to?location=${location}`, HOST), {
        ...LOOPBACK,
        resolveHost,
      }),
    );

    // T028 M-2: причина закреплена — `credentials` (R-20), а не любая из двух.
    expect(result.reason).toBe('credentials');
    expect(result.redirects).toBe(1);
    expect(resolveHost).toHaveBeenCalledTimes(1);
  });

  it.each(['/redirect-no-location', '/status/300', '/status/304'])(
    'T020 R-9, T028 M-2: %s (3xx без Location, 300, 304) → bad_redirect без перехода',
    async (path) => {
      const result = failure(
        await safeFetch(pages.url(path, HOST), { ...LOOPBACK, resolveHost: fakeDns() }),
      );

      expect(result.reason).toBe('bad_redirect');
      expect(pages.requests).toHaveLength(1);
    },
  );

  it.each(['301', '302', '303', '307', '308'])(
    'T020 R-9: код %s — переход методом GET без тела',
    async (status) => {
      success(
        await safeFetch(pages.url(`/redirect-to?status=${status}&location=%2Ffull`, HOST), {
          ...LOOPBACK,
          resolveHost: fakeDns(),
        }),
      );

      expect(pages.requests).toHaveLength(2);
      for (const request of pages.requests) {
        expect(request.method).toBe('GET');
        expect(request.bodyBytes).toBe(0);
        expect(request.headers['content-length'] ?? '0').toBe('0');
        expect(request.headers['transfer-encoding']).toBeUndefined();
      }
    },
  );

  it('T020 FR-036: Set-Cookie редиректа не отправляется дальше', async () => {
    success(
      await safeFetch(pages.url('/redirect-cookie', HOST), { ...LOOPBACK, resolveHost: fakeDns() }),
    );

    expect(pages.requests.map((request) => request.path)).toEqual(['/redirect-cookie', '/full']);
    expect(pages.requests[1]?.headers.cookie).toBeUndefined();
  });
});

describe('F3 T020 R-10 FR-033: срок 5 с на весь разбор', () => {
  it('T020 AC-6: /slow → timeout не позже 5 с от начала (допуск ≤ 250 мс)', SLOW_TEST, async () => {
    const { value, ms } = await timed(() =>
      safeFetch(pages.url('/slow', HOST), { ...LOOPBACK, resolveHost: fakeDns() }),
    );

    expect(failure(value).reason).toBe('timeout');
    expectDeadline(ms);
  });

  it(
    'T020 FR-033: срок общий для DNS, соединения, редиректов и тела — не 5 с на каждый шаг',
    SLOW_TEST,
    async () => {
      // DNS 1,5 с на переход; редирект через 1,5 с; тело `/slow-body` идёт 7 с.
      const resolveHost = vi.fn<ResolveHost>(async () => {
        await sleep(1_500);
        return ['127.0.0.1'];
      });
      const location = encodeURIComponent('/slow-body');

      const { value, ms } = await timed(() =>
        safeFetch(pages.url(`/redirect-to?delay=1500&location=${location}`, HOST), {
          ...LOOPBACK,
          resolveHost,
        }),
      );

      expect(failure(value).reason).toBe('timeout');
      expectDeadline(ms);
      // Срок истёк на чтении тела второго перехода.
      expect(pages.count('/slow-body')).toBe(1);
    },
  );

  it(
    'T020 L-4: resolveHost, ответивший после срока, — timeout без соединения (signal.aborted после DNS)',
    SLOW_TEST,
    async () => {
      let answered = false;
      // Не слушает сигнал: отвечает через 5,4 с.
      const resolveHost = vi.fn<ResolveHost>(async () => {
        await sleep(TIMEOUT_MS + 400);
        answered = true;
        return ['127.0.0.1'];
      });
      const connects = watchConnects();

      const { value, ms } = await timed(() =>
        safeFetch(pages.url('/full', HOST), { ...LOOPBACK, resolveHost }),
      );

      expect(failure(value).reason).toBe('timeout');
      expect(ms).toBeLessThanOrEqual(TIMEOUT_MS + 400 + TIMEOUT_TOLERANCE_MS);
      await vi.waitFor(() => expect(answered).toBe(true), { timeout: 2_000 });
      await sleep(100);
      expect(connects).not.toHaveBeenCalled();
      expect(pages.connections).toBe(0);
    },
  );

  it('T020 L-4: resolveHost получает сигнал срока — AbortSignal, ещё не отменённый', async () => {
    const resolveHost = fakeDns();

    success(await safeFetch(pages.url('/full', HOST), { ...LOOPBACK, resolveHost }));

    const signal = resolveHost.mock.calls[0]?.[1];
    expect(signal).toBeInstanceOf(AbortSignal);
  });
});

describe('F3 T020 R-10 FR-034, FR-035: размер, тип, код ответа, распаковка', () => {
  it('T020 FR-034: /large (3 МБ) → too_large', async () => {
    expect(
      failure(await safeFetch(pages.url('/large', HOST), { ...LOOPBACK, resolveHost: fakeDns() }))
        .reason,
    ).toBe('too_large');
  });

  it('T020 FR-034: ровно 2 097 152 байт — загружается; на байт больше → too_large', async () => {
    const limit = success(
      await safeFetch(pages.url(`/size/${LINK_PAGE_BODY_LIMIT}`, HOST), {
        ...LOOPBACK,
        resolveHost: fakeDns(),
      }),
    );
    expect(limit.body.length).toBe(LINK_PAGE_BODY_LIMIT);

    const over = await safeFetch(pages.url(`/size/${LINK_PAGE_BODY_LIMIT + 1}`, HOST), {
      ...LOOPBACK,
      resolveHost: fakeDns(),
    });
    expect(failure(over).reason).toBe('too_large');
  });

  it('T020 Edge Cases: сжатое тело < 2 МБ с распакованным > 2 МБ → too_large', async () => {
    expect(
      failure(
        await safeFetch(pages.url('/gzip-bomb', HOST), { ...LOOPBACK, resolveHost: fakeDns() }),
      ).reason,
    ).toBe('too_large');
  });

  it('T020 FR-035: /not-html → not_html', async () => {
    expect(
      failure(
        await safeFetch(pages.url('/not-html', HOST), { ...LOOPBACK, resolveHost: fakeDns() }),
      ).reason,
    ).toBe('not_html');
  });

  it('T020 FR-035: не-HTML — тело не читается: ответ без ожидания конца тела', async () => {
    const { value, ms } = await timed(() =>
      safeFetch(pages.url('/not-html-stream', HOST), { ...LOOPBACK, resolveHost: fakeDns() }),
    );

    expect(failure(value).reason).toBe('not_html');
    expect(ms).toBeLessThan(1_000);
  });

  it.each([
    ['text/html', true],
    ['TEXT/HTML; Charset=UTF-8', true],
    ['text/html;charset=windows-1251', true],
    ['application/xhtml+xml', false],
    ['text/plain', false],
    ['text/html-foo', false],
    ['', false],
  ])('T020 R-10: Content-Type %j → HTML: %s', async (value, isHtml) => {
    const result = await safeFetch(
      pages.url(`/content-type?value=${encodeURIComponent(value)}`, HOST),
      {
        ...LOOPBACK,
        resolveHost: fakeDns(),
      },
    );

    if (isHtml) success(result);
    else expect(failure(result).reason).toBe('not_html');
  });

  it.each(['404', '500'])('T020 R-10: код %s → http_status', async (status) => {
    expect(
      failure(
        await safeFetch(pages.url(`/status/${status}`, HOST), {
          ...LOOPBACK,
          resolveHost: fakeDns(),
        }),
      ).reason,
    ).toBe('http_status');
  });

  it.each(['/encoding/unknown', '/encoding/chain'])(
    'T020 FR-034: %s (Content-Encoding вне списка или цепочка) → bad_encoding',
    async (path) => {
      expect(
        failure(await safeFetch(pages.url(path, HOST), { ...LOOPBACK, resolveHost: fakeDns() }))
          .reason,
      ).toBe('bad_encoding');
    },
  );
});

describe('F3 T020 R-11 FR-036: заголовки запроса', () => {
  const ALLOWED_HEADERS = [
    'host',
    'user-agent',
    'accept',
    'accept-encoding',
    'accept-language',
    'connection',
  ];

  it('T020 R-11: User-Agent, Accept, Accept-Encoding; Cookie, Authorization, Referer, Origin и прочие не отправляются', async () => {
    success(
      await safeFetch(pages.url('/full', HOST), {
        ...LOOPBACK,
        resolveHost: fakeDns(),
        acceptLanguage: 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
      }),
    );

    const headers = pages.requests[0]?.headers ?? {};
    expect(headers['user-agent']).toBe(USER_AGENT);
    expect(headers.accept).toBe(ACCEPT);
    expect(headers['accept-encoding']).toBe(ACCEPT_ENCODING);
    expect(headers['accept-language']).toBe('ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7');
    expect(headers.host).toBe(`${HOST}:${pages.port}`);
    for (const name of [
      'cookie',
      'authorization',
      'referer',
      'origin',
      'sentry-trace',
      'baggage',
      'traceparent',
    ]) {
      expect(headers, name).not.toHaveProperty(name);
    }
    expect(Object.keys(headers).filter((name) => !ALLOWED_HEADERS.includes(name))).toEqual([]);
  });

  it.each(['en', 'zh-Hant-TW,zh;q=0.8', 'de-CH;q=1, de;q=0.9'])(
    'T020 R-11: Accept-Language %j из языковых тегов и q передаётся',
    async (value) => {
      success(
        await safeFetch(pages.url('/full', HOST), {
          ...LOOPBACK,
          resolveHost: fakeDns(),
          acceptLanguage: value,
        }),
      );

      expect(pages.requests[0]?.headers['accept-language']).toBe(value);
    },
  );

  it.each([
    ['длиннее 256 символов', Array.from({ length: 60 }, () => 'en-US').join(',')],
    ['параметр не q', 'ru;foo=bar'],
    ['разметка', '<script>alert(1)</script>'],
    ['перевод строки', 'ru\r\nX-Injected: 1'],
    ['cookie', 'ru; sid=fake-session-value'],
  ])('T020 R-11: Accept-Language — %s — не отправляется', async (_title, value) => {
    success(
      await safeFetch(pages.url('/full', HOST), {
        ...LOOPBACK,
        resolveHost: fakeDns(),
        acceptLanguage: value,
      }),
    );

    expect(pages.requests[0]?.headers).not.toHaveProperty('accept-language');
    expect(pages.requests[0]?.headers).not.toHaveProperty('x-injected');
  });

  it('T020 R-11: без acceptLanguage заголовка нет', async () => {
    success(await safeFetch(pages.url('/full', HOST), { ...LOOPBACK, resolveHost: fakeDns() }));

    expect(pages.requests[0]?.headers).not.toHaveProperty('accept-language');
  });

  it(
    'T020 R-8: собственный агент не идёт через HTTP_PROXY при NODE_USE_ENV_PROXY=1 (дочерний процесс)',
    SLOW_TEST,
    async () => {
      const proxied: string[] = [];
      const proxy = http.createServer((request, response) => {
        proxied.push(request.url ?? '');
        response.end('via-proxy');
      });
      await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
      const proxyPort = (proxy.address() as AddressInfo).port;

      // Переменные прокси читаются при старте процесса.
      const script = `
        import http from 'node:http';
        import { safeFetch } from './src/outbound/safe-fetch.ts';
        const result = await safeFetch(process.env.T020_TARGET, {
          allowLoopback: true,
          resolveHost: async () => ['127.0.0.1'],
        });
        const control = await new Promise((resolve, reject) => {
          http.get(process.env.T020_CONTROL, (response) => {
            let body = '';
            response.on('data', (chunk) => (body += chunk));
            response.on('end', () => resolve(body));
          }).on('error', reject);
        });
        console.log(JSON.stringify({ ok: result.ok, control }));
      `;
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_USE_ENV_PROXY: '1',
        HTTP_PROXY: `http://127.0.0.1:${proxyPort}`,
        T020_TARGET: pages.url('/full', HOST),
        T020_CONTROL: pages.url('/no-meta'),
      };
      for (const name of ['NO_PROXY', 'no_proxy', 'HTTPS_PROXY', 'https_proxy', 'http_proxy']) {
        delete env[name];
      }

      try {
        const output = await new Promise<string>((resolve, reject) => {
          execFile(
            process.execPath,
            [
              '--import',
              'tsx',
              '--conditions=@family-wishlist/source',
              '--input-type=module',
              '-e',
              script,
            ],
            { cwd: API_DIR, env, timeout: 20_000 },
            (error, stdout, stderr) =>
              error
                ? reject(
                    new Error(`дочерний процесс завершился с ошибкой: ${stderr}`, { cause: error }),
                  )
                : resolve(stdout),
          );
        });

        // Контроль: глобальный агент пошёл через прокси — переменные действуют.
        expect(JSON.parse(output.trim().split('\n').at(-1) ?? '')).toEqual({
          ok: true,
          control: 'via-proxy',
        });
        expect(proxied).toEqual([pages.url('/no-meta')]);
        expect(pages.count('/full')).toBe(1);
      } finally {
        await new Promise<void>((resolve) => proxy.close(() => resolve()));
      }
    },
  );
});

describe('F3 T020 L-4: опции TLS и разборщика HTTP заданы явно', () => {
  let certDir: string;
  let tlsServer: https.Server;
  let tlsPort: number;
  let tlsRequests = 0;

  beforeAll(async () => {
    // Самоподписанный сертификат на время теста; ключ не сохраняется в репозитории (C14).
    certDir = mkdtempSync(join(tmpdir(), 'f3-t020-'));
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-keyout',
        join(certDir, 'key.pem'),
        '-out',
        join(certDir, 'cert.pem'),
        '-days',
        '1',
        '-subj',
        `/CN=${HOST}`,
        '-addext',
        `subjectAltName=DNS:${HOST}`,
      ],
      { stdio: 'ignore' },
    );
    tlsServer = https.createServer(
      {
        key: readFileSync(join(certDir, 'key.pem')),
        cert: readFileSync(join(certDir, 'cert.pem')),
      },
      (request, response) => {
        tlsRequests += 1;
        // `/redirect-to?location=…` — 302 на адрес из query (EC-13); иначе — страница.
        const { pathname, searchParams } = new URL(request.url ?? '/', 'https://localhost');
        const location = searchParams.get('location');
        if (pathname === '/redirect-to' && location !== null) {
          response.writeHead(302, { Location: location });
          response.end();
          return;
        }
        response.writeHead(200, { 'Content-Type': 'text/html' });
        response.end(FULL_HTML);
      },
    );
    await new Promise<void>((resolve) => tlsServer.listen(0, '127.0.0.1', resolve));
    tlsPort = (tlsServer.address() as AddressInfo).port;
  });

  afterAll(async () => {
    tlsServer.closeAllConnections();
    await new Promise<void>((resolve) => tlsServer.close(() => resolve()));
    rmSync(certDir, { recursive: true, force: true });
  });

  it('T020 L-4: недействительный сертификат → tls_error, даже при NODE_TLS_REJECT_UNAUTHORIZED=0 (rejectUnauthorized: true)', async () => {
    // Контроль: сервер исправен, отличие — только проверка сертификата.
    const control = await new Promise<number>((resolve, reject) => {
      https
        .get(
          {
            host: '127.0.0.1',
            port: tlsPort,
            path: '/',
            servername: HOST,
            rejectUnauthorized: false,
            agent: false,
          },
          (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
          },
        )
        .on('error', reject);
    });
    expect(control).toBe(200);
    tlsRequests = 0;

    const url = `https://${HOST}:${tlsPort}/full`;
    expect(failure(await safeFetch(url, { ...LOOPBACK, resolveHost: fakeDns() })).reason).toBe(
      'tls_error',
    );

    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    try {
      expect(failure(await safeFetch(url, { ...LOOPBACK, resolveHost: fakeDns() })).reason).toBe(
        'tls_error',
      );
    } finally {
      vi.unstubAllEnvs();
    }
    expect(tlsRequests).toBe(0);
  });

  // N-2: обнаружение адреса соединения вне R-7 (R-8, шаг 6) для `https:`. Сертификат сервера
  // временно доверенный (`tls.setDefaultCACertificates`): без подмены загрузка проходит, отличие —
  // только `remoteAddress`. Хранилище CA процесса восстанавливается в `finally`.
  it('T028 N-2, R-8 шаг 6: https — socket.remoteAddress вне R-7 после соединения (подмена) → internal', async () => {
    const defaults = tls.getCACertificates('default');
    tls.setDefaultCACertificates([...defaults, readFileSync(join(certDir, 'cert.pem'), 'utf8')]);
    try {
      const url = `https://${HOST}:${tlsPort}/full`;

      // Контроль: сертификат доверенный, без подмены страница загружается.
      success(await safeFetch(url, { ...LOOPBACK, resolveHost: fakeDns() }));
      expect(tlsRequests).toBe(1);
      tlsRequests = 0;

      watchConnects((socket) => {
        Object.defineProperty(socket, 'remoteAddress', { value: '10.0.0.1', configurable: true });
      });
      expect(failure(await safeFetch(url, { ...LOOPBACK, resolveHost: fakeDns() })).reason).toBe(
        'internal',
      );
      // Запрос HTTP не ушёл: сбой — на событии соединения, до конца рукопожатия TLS.
      expect(tlsRequests).toBe(0);
    } finally {
      tls.setDefaultCACertificates(defaults);
    }
  });

  // EC-13: переход https → http разрешён и проверяется заново. По FR-028 цель — порт 80, но
  // тестовый сервер на 80 не сядет; ближайший вариант — http на порту сервера страниц, который
  // допускает только обход R-12 (`checkUrl`/`checkAddresses` с `allowLoopback`). Проверяется
  // переход между схемами; пара «http + 80» без обхода — в address-policy.test.ts.
  it('T079 EC-13, FR-032: редирект https → http разрешён; цель проверяется заново и загружается', async () => {
    const defaults = tls.getCACertificates('default');
    tls.setDefaultCACertificates([...defaults, readFileSync(join(certDir, 'cert.pem'), 'utf8')]);
    try {
      tlsRequests = 0;
      const target = pages.url('/full', HOST);
      const url = `https://${HOST}:${tlsPort}/redirect-to?location=${encodeURIComponent(target)}`;
      const resolveHost = fakeDns();

      const result = success(await safeFetch(url, { ...LOOPBACK, resolveHost }));

      expect(result.url.href).toBe(target);
      expect(result.redirects).toBe(1);
      expect(result.body.toString('utf8')).toBe(FULL_HTML);
      expect(tlsRequests).toBe(1);
      expect(pages.requests.map((request) => request.path)).toEqual(['/full']);
      // Переход проверяется заново: второе разрешение имени.
      expect(resolveHost).toHaveBeenCalledTimes(2);
    } finally {
      tls.setDefaultCACertificates(defaults);
    }
  });

  // T028 M-2: ошибка разборщика HTTP (`HPE_*`) — `http_status` (R-20), а не любая причина.
  it.each(['/raw/te-cl', '/raw/bad-header'])(
    'T020 L-4, T028 M-2: %s — нарушение протокола HTTP → http_status (insecureHTTPParser: false)',
    async (path) => {
      expect(
        failure(await safeFetch(pages.url(path, HOST), { ...LOOPBACK, resolveHost: fakeDns() }))
          .reason,
      ).toBe('http_status');
    },
  );

  it('T020 L-4, T028 M-2: заголовки ответа > 16 КБ → http_status (maxHeaderSize: 16384)', async () => {
    expect(
      failure(
        await safeFetch(pages.url('/headers-large', HOST), { ...LOOPBACK, resolveHost: fakeDns() }),
      ).reason,
    ).toBe('http_status');
  });
});

describe('F3 T020 M-6: агент проверяет адрес до открытия сокета', () => {
  it('T020 R-8: createLookup отдаёт проверенный список без DNS, в том числе с all: true', async () => {
    const lookup = createLookup(['127.0.0.1', '2001:4860::8888']);

    const all = await new Promise<unknown>((resolve, reject) => {
      lookup(HOST, { all: true }, (error, addresses) =>
        error ? reject(error) : resolve(addresses),
      );
    });
    expect(all).toEqual([
      { address: '127.0.0.1', family: 4 },
      { address: '2001:4860::8888', family: 6 },
    ]);

    const single = await new Promise<unknown>((resolve, reject) => {
      lookup(HOST, {}, (error, address, family) =>
        error ? reject(error) : resolve({ address, family }),
      );
    });
    expect(single).toEqual({ address: '127.0.0.1', family: 4 });
  });

  it('T020 M-6: адрес IP вне R-7 в options.host → исключение до открытия сокета', async () => {
    const lookup = createLookup(['127.0.0.1']);
    const strict = createSafeAgent('http:', { lookup, allowLoopback: false });
    const loopback = createSafeAgent('http:', { lookup, allowLoopback: true });
    const connects = watchConnects();

    expect(() =>
      strict.createConnection({ host: '127.0.0.1', port: pages.port, lookup }),
    ).toThrow();
    expect(() =>
      loopback.createConnection({ host: '10.0.0.1', port: pages.port, lookup }),
    ).toThrow();
    expect(() => loopback.createConnection({ host: '::1', port: pages.port, lookup })).toThrow();

    await sleep(50);
    expect(connects).not.toHaveBeenCalled();
    expect(pages.connections).toBe(0);
  });

  it('T020 M-6: чужая функция lookup в options → исключение до открытия сокета', async () => {
    const lookup = createLookup(['127.0.0.1']);
    const foreign = createLookup(['127.0.0.1']);
    const agent = createSafeAgent('http:', { lookup, allowLoopback: true });
    const connects = watchConnects();

    expect(() =>
      agent.createConnection({ host: HOST, port: pages.port, lookup: foreign }),
    ).toThrow();
    expect(() => agent.createConnection({ host: HOST, port: pages.port })).toThrow();

    await sleep(50);
    expect(connects).not.toHaveBeenCalled();
    expect(pages.connections).toBe(0);
  });

  it.each(['http:', 'https:'] as const)(
    'T028 L-1, R-8 шаг 5: %s — socketPath при своей функции lookup → исключение, соединений нет',
    async (protocol) => {
      const lookup = createLookup(['127.0.0.1']);
      const agent = createSafeAgent(protocol, { lookup, allowLoopback: true });
      const connects = watchConnects();

      expect(() => agent.createConnection({ socketPath: '/tmp/x', lookup })).toThrow();
      expect(() =>
        agent.createConnection({ host: HOST, port: pages.port, socketPath: '/tmp/x', lookup }),
      ).toThrow();

      await sleep(50);
      expect(connects).not.toHaveBeenCalled();
      expect(pages.connections).toBe(0);
    },
  );

  it('T020 M-6: контроль — своя функция lookup и разрешённый адрес открывают соединение', async () => {
    const lookup = createLookup(['127.0.0.1']);
    const agent = createSafeAgent('http:', { lookup, allowLoopback: true });

    const socket = agent.createConnection({ host: HOST, port: pages.port, lookup }) as net.Socket;
    await vi.waitFor(() => expect(pages.connections).toBe(1));
    socket.destroy();
  });

  it('T020 R-8: агент без keepAlive', () => {
    const lookup = createLookup(['127.0.0.1']);

    const agent: http.Agent = createSafeAgent('http:', { lookup, allowLoopback: false });
    expect(agent).toBeInstanceOf(http.Agent);
    // `keepAlive` агента Node — свойство экземпляра, в типах @types/node не объявлено.
    expect((agent as unknown as { keepAlive: boolean }).keepAlive).toBe(false);
    expect(createSafeAgent('https:', { lookup, allowLoopback: false })).toBeInstanceOf(https.Agent);
  });

  it('T020 R-8: socket.remoteAddress вне R-7 после соединения (подмена) → internal', async () => {
    watchConnects((socket) => {
      Object.defineProperty(socket, 'remoteAddress', { value: '10.0.0.1', configurable: true });
    });

    const result = await safeFetch(pages.url('/full', HOST), {
      ...LOOPBACK,
      resolveHost: fakeDns(),
    });

    expect(failure(result).reason).toBe('internal');
  });
});

// ---------------------------------------------------------------------------------------------
// H-1: c-ares Resolver по умолчанию
// ---------------------------------------------------------------------------------------------

type DnsServer = { address: string; packets: () => number; close: () => Promise<void> };

// Ответ на запрос одного семейства для `www.shop.test`: адрес, пустой ответ (ENODATA) или
// SERVFAIL (ESERVFAIL).
type FamilyAnswer = 'address' | 'empty' | 'servfail';
type DnsMode = 'silent' | 'answer' | { a: FamilyAnswer; aaaa: FamilyAnswer };

const DNS_TYPE_A = 1;
const DNS_TYPE_AAAA = 28;
const DNS_AAAA_ADDRESS = '2001:db8::1';
// Ответ со ссылкой на имя вопроса (0xc00c), класс IN, TTL 60.
const DNS_A_ANSWER = Buffer.from([0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 127, 0, 0, 1]);
const DNS_AAAA_ANSWER = Buffer.from([
  ...[0xc0, 0x0c, 0, 28, 0, 1, 0, 0, 0, 60, 0, 16],
  ...[0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1],
]);

// DNS-сервер на 127.0.0.1: `silent` не отвечает; `answer` — A 127.0.0.1 и пустой AAAA для
// `www.shop.test`; `{ a, aaaa }` — ответ по семействам (T028 L-2). Прочие имена — NXDOMAIN.
async function startDnsServer(mode: DnsMode): Promise<DnsServer> {
  const families = mode === 'answer' ? ({ a: 'address', aaaa: 'empty' } as const) : mode;
  const socket = dgram.createSocket('udp4');
  let packets = 0;

  socket.on('message', (message, remote) => {
    packets += 1;
    if (families === 'silent') return;

    let offset = 12;
    const labels: string[] = [];
    while (offset < message.length && message[offset] !== 0) {
      const length = message[offset] ?? 0;
      labels.push(message.subarray(offset + 1, offset + 1 + length).toString('latin1'));
      offset += length + 1;
    }
    offset += 1;
    const type = message.readUInt16BE(offset);
    const question = message.subarray(12, offset + 4);
    const known = labels.join('.').toLowerCase() === HOST;
    const family =
      type === DNS_TYPE_A ? families.a : type === DNS_TYPE_AAAA ? families.aaaa : 'empty';
    const answer =
      known && family === 'address'
        ? type === DNS_TYPE_A
          ? DNS_A_ANSWER
          : DNS_AAAA_ANSWER
        : undefined;
    // Флаги: ответ, RD, RA; RCODE 0 — успех, 2 — SERVFAIL, 3 — NXDOMAIN.
    const rcode = !known ? 3 : family === 'servfail' ? 2 : 0;

    const header = Buffer.alloc(12);
    header.writeUInt16BE(message.readUInt16BE(0), 0);
    header.writeUInt16BE(0x8180 | rcode, 2);
    header.writeUInt16BE(1, 4);
    header.writeUInt16BE(answer ? 1 : 0, 6);

    socket.send(
      Buffer.concat([header, question, ...(answer ? [answer] : [])]),
      remote.port,
      remote.address,
    );
  });
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));

  return {
    address: `127.0.0.1:${socket.address().port}`,
    packets: () => packets,
    close: () => new Promise<void>((resolve) => socket.close(() => resolve())),
  };
}

describe('F3 T020 H-1: resolveHost по умолчанию — c-ares Resolver с серверами-параметром', () => {
  let silent: DnsServer;
  let answering: DnsServer;

  beforeAll(async () => {
    silent = await startDnsServer('silent');
    answering = await startDnsServer('answer');
  });

  afterAll(async () => {
    await silent.close();
    await answering.close();
  });

  it('T020 R-8: отвечающий DNS — адреса A; пустой AAAA (ENODATA) не сбой', async () => {
    const resolveHost = createResolveHost({ servers: [answering.address] });

    await expect(resolveHost(HOST, AbortSignal.timeout(TIMEOUT_MS))).resolves.toEqual([
      '127.0.0.1',
    ]);
    expect(answering.packets()).toBeGreaterThan(0);
  });

  it('T020 R-8: safeFetch через c-ares и локальный DNS загружает страницу', async () => {
    const resolveHost = createResolveHost({ servers: [answering.address] });

    success(await safeFetch(pages.url('/full', HOST), { ...LOOPBACK, resolveHost }));
    expect(pages.count('/full')).toBe(1);
  });

  it('T020 R-8: NXDOMAIN → dns_error', async () => {
    const resolveHost = createResolveHost({ servers: [answering.address] });

    expect(
      failure(
        await safeFetch(pages.url('/full', 'missing.shop.test'), { ...LOOPBACK, resolveHost }),
      ).reason,
    ).toBe('dns_error');
  });

  it(
    'T020 H-1, FR-033: неотвечающий DNS → timeout не позже 5 с (допуск ≤ 250 мс), resolver.cancel() вызван, crypto.scrypt не ждёт DNS',
    SLOW_TEST,
    async () => {
      const cancel = vi.spyOn(
        Object.getPrototypeOf(dns.promises.Resolver.prototype) as dns.promises.Resolver,
        'cancel',
      );
      const resolveHost = createResolveHost({ servers: [silent.address] });
      const packetsBefore = silent.packets();
      const connects = watchConnects();
      let settled = 0;

      // Больше разборов, чем потоков пула libuv (4).
      const started = performance.now();
      const runs = Array.from({ length: 8 }, (_, index) =>
        safeFetch(`http://shop-${index}.shop.test/item`, {
          allowLoopback: false,
          resolveHost,
        }).then((result) => {
          settled += 1;
          return { result, ms: performance.now() - started };
        }),
      );

      const scryptStarted = performance.now();
      await new Promise<void>((resolve, reject) => {
        scrypt('fake-password-t020', 'fake-salt-t020', 64, { N: 16_384 }, (error) =>
          error ? reject(error) : resolve(),
        );
      });
      const scryptMs = performance.now() - scryptStarted;

      // scrypt завершился, пока все разборы ждут DNS.
      expect(settled).toBe(0);
      expect(scryptMs).toBeLessThan(2_000);

      for (const { result, ms } of await Promise.all(runs)) {
        expect(failure(result).reason).toBe('timeout');
        expectDeadline(ms);
      }
      // Запросы ушли на локальный сервер, а не в системный DNS.
      expect(silent.packets() - packetsBefore).toBeGreaterThanOrEqual(8);
      expect(cancel).toHaveBeenCalled();
      expect(cancel.mock.calls.length).toBeGreaterThanOrEqual(8);
      expect(connects).not.toHaveBeenCalled();
    },
  );
});

describe('F3 T028 L-2, R-8 шаг 2: сбой одного семейства DNS не роняет разбор, если другое дало адреса', () => {
  const servers: DnsServer[] = [];
  const start = async (mode: DnsMode) => {
    const server = await startDnsServer(mode);
    servers.push(server);
    return createResolveHost({ servers: [server.address] });
  };

  afterAll(async () => {
    await Promise.all(servers.map((server) => server.close()));
  });

  it('T028 L-2: AAAA — SERVFAIL, A — адрес → адреса A; разбор успешен', async () => {
    const resolveHost = await start({ a: 'address', aaaa: 'servfail' });

    await expect(resolveHost(HOST, AbortSignal.timeout(TIMEOUT_MS))).resolves.toEqual([
      '127.0.0.1',
    ]);
    success(await safeFetch(pages.url('/full', HOST), { ...LOOPBACK, resolveHost }));
    expect(pages.count('/full')).toBe(1);
  });

  it('T028 L-2: A — SERVFAIL, AAAA — адрес → адреса AAAA', async () => {
    const resolveHost = await start({ a: 'servfail', aaaa: 'address' });

    await expect(resolveHost(HOST, AbortSignal.timeout(TIMEOUT_MS))).resolves.toEqual([
      DNS_AAAA_ADDRESS,
    ]);
  });

  it('T028 L-2: A — пусто (ENODATA), AAAA — адрес → адреса AAAA', async () => {
    const resolveHost = await start({ a: 'empty', aaaa: 'address' });

    await expect(resolveHost(HOST, AbortSignal.timeout(TIMEOUT_MS))).resolves.toEqual([
      DNS_AAAA_ADDRESS,
    ]);
  });

  it.each([
    ['оба SERVFAIL', { a: 'servfail', aaaa: 'servfail' }],
    ['оба пусты (ENODATA)', { a: 'empty', aaaa: 'empty' }],
    ['A — SERVFAIL, AAAA — пусто', { a: 'servfail', aaaa: 'empty' }],
  ] as const)('T028 L-2: %s → dns_error, соединения нет', async (_title, mode) => {
    const resolveHost = await start(mode);
    const connects = watchConnects();

    await expect(resolveHost(HOST, AbortSignal.timeout(TIMEOUT_MS))).rejects.toBeDefined();
    expect(
      failure(await safeFetch(pages.url('/full', HOST), { ...LOOPBACK, resolveHost })).reason,
    ).toBe('dns_error');
    expect(connects).not.toHaveBeenCalled();
  });
});
