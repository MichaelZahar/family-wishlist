import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { inspect } from 'node:util';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import type { ResolveHost } from '../../outbound/safe-fetch.js';
import { AppError, buildLoggerOptions, type ReportError } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { createFamily, resetDb, sessionCookie, type TestUser } from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { type LinkPages, startLinkPages } from '../../test/link-pages.js';
import type * as ExtractModule from './extract.js';
import { extract } from './extract.js';
import type * as SanitizeModule from './sanitize.js';
import { sanitize } from './sanitize.js';

// F3 T067: журнал разбора — запись `link_parse` (specs/004-link-parsing/research.md, R-20, R-4
// «Проверка ответа схемой», R-8 шаг 6; spec.md US5 сценарии 1–2, FR-027, FR-043, FR-044, SC-008;
// AC-11; находки M-4, S-1, S-2; C14, C20).
//
// Ожидаемый формат записи (одна на попытку — запрос W-6, прошедший 400, 401, 403 и 429):
//   level       30 (`info`); причина `internal` — 50 (`error`, R-4, R-8 шаг 6)
//   reqId       идентификатор запроса логгера Fastify (N-OBS-01)
//   event       "link_parse"
//   outcome     "success" | "partial" | "failed" (`ParseOutcome`, N-OBS-03)
//   reason      причина R-20 — только при `failed`; у `success` и `partial` поля нет
//   found       { title, price, image, siteName } — булевы
//   host        имя хоста итогового адреса без порта
//   redirects   число редиректов, целое ≥ 0
//   durationMs  длительность разбора, число ≥ 0
//   error       (необязательно) только `{ type, code }` (C20, M-4); `err` pino запрещён
// Других полей, кроме служебных pino (`time`, `pid`, `hostname`, `msg`), нет.
//
// Сети нет: страницы — `link-pages` на 127.0.0.1, DNS — подменённый `resolveHost`. Данные
// вымышленные (C14).

vi.mock('./sanitize.js', async (importOriginal) => {
  const actual = await importOriginal<typeof SanitizeModule>();
  return { ...actual, sanitize: vi.fn(actual.sanitize) };
});

vi.mock('./extract.js', async (importOriginal) => {
  const actual = await importOriginal<typeof ExtractModule>();
  return { ...actual, extract: vi.fn(actual.extract) };
});

vi.mock('../../authz/policy.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Policy>();
  return { ...actual, assertCan: vi.fn(actual.assertCan) };
});

const actualSanitize = (await vi.importActual<typeof SanitizeModule>('./sanitize.js')).sanitize;
const actualExtract = (await vi.importActual<typeof ExtractModule>('./extract.js')).extract;
const actualAssertCan = (await vi.importActual<typeof Policy>('../../authz/policy.js')).assertCan;
const sanitizeMock = vi.mocked(sanitize);
const extractMock = vi.mocked(extract);
const assertCanMock = vi.mocked(policy.assertCan);

const PARSE_URL = '/api/wishes/parse';
const HOST = 'www.shop.test';
const HANG_HOST = 'hang.shop.test';
const TIMEOUT_HOST = 'timeout.shop.test';
const UNKNOWN_HOST = 'unknown.shop.test';
const FAILED_BODY = '{"status":"failed"}';
const MAX_CONCURRENT = 16;
const PARSE_LIMIT = 30;
const SLOW_TEST = { timeout: 30_000 } as const;

const CONSOLE_METHODS = ['error', 'warn', 'log', 'info', 'debug', 'trace'] as const;

// Служебные поля pino и поля записи R-20; иных полей в записи `link_parse` нет.
const ALLOWED_KEYS = new Set([
  'level',
  'time',
  'pid',
  'hostname',
  'msg',
  'reqId',
  'event',
  'outcome',
  'reason',
  'found',
  'host',
  'redirects',
  'httpStatus',
  'durationMs',
  'error',
]);
const FOUND_KEYS = ['image', 'price', 'siteName', 'title'];
const LEVEL_INFO = 30;
const LEVEL_ERROR = 50;

// Метки: не должны попасть в журнал ни в каком виде (FR-044, C14).
const QUERY_MARKER = 'leak-query-t067-0001';
const FRAGMENT_MARKER = 'leak-fragment-t067-0001';
const LINK_EMAIL = 'leak-link-t067@example.test';
const PAGE_MARKER = 'leak-page-t067-0001';
const ERROR_ADDRESS = '198.51.100.23';
const ERROR_PORT = 45_678;

let releaseHanging: (() => void)[] = [];

// Имя → адреса; `timeout.shop.test` — срок c-ares, `hang.shop.test` — висит до освобождения;
// прочие имена — ENOTFOUND с именем в тексте, как у c-ares.
const DNS: Record<string, string[]> = {
  [HOST]: ['127.0.0.1'],
  'shop.test': ['127.0.0.1'],
};

const resolveHost = vi.fn<ResolveHost>((hostname, signal) => {
  if (hostname === HANG_HOST) {
    return new Promise<string[]>((resolve, reject) => {
      releaseHanging.push(() => {
        resolve(['127.0.0.1']);
      });
      signal.addEventListener('abort', () => {
        reject(new Error('aborted'));
      });
    });
  }
  if (hostname === TIMEOUT_HOST) {
    return Promise.reject(
      Object.assign(new Error(`queryA ETIMEOUT ${hostname}`), { code: 'ETIMEOUT' }),
    );
  }
  const addresses = DNS[hostname];
  return addresses === undefined
    ? Promise.reject(
        Object.assign(new Error(`queryA ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' }),
      )
    : Promise.resolve(addresses);
});

type LogEntry = Record<string, unknown> & { level: number; reqId?: unknown; msg?: unknown };

type LinkParseEntry = LogEntry & {
  reqId: string;
  event: 'link_parse';
  outcome: string;
  reason?: string;
  found: Record<string, unknown>;
  host?: string;
  redirects: number;
  durationMs: number;
};

type LoggedApp = { ctx: TestApp; lines: string[] };

const reportError = vi.fn<ReportError>();

async function createLoggedApp(allowLoopback = true): Promise<LoggedApp> {
  const lines: string[] = [];
  const ctx = await createTestApp(
    {
      logger: {
        ...buildLoggerOptions(),
        level: 'trace',
        stream: {
          write(chunk: string) {
            lines.push(chunk);
          },
        },
      },
    },
    { config: { linkParseAllowLoopback: allowLoopback }, resolveHost, reportError },
  );
  // Запись R-12 о включённом обходе — при сборке приложения; к попыткам разбора не относится.
  lines.length = 0;
  return { ctx, lines };
}

function entriesOf(lines: readonly string[]): LogEntry[] {
  return lines.map((line) => JSON.parse(line) as LogEntry);
}

function linkParseEntries(lines: readonly string[]): LinkParseEntry[] {
  return entriesOf(lines).filter((entry): entry is LinkParseEntry => entry.event === 'link_parse');
}

// reqId → статус ответа из записи Fastify «request completed».
function statusByReqId(lines: readonly string[]): Map<string, number> {
  const statuses = new Map<string, number>();
  for (const entry of entriesOf(lines)) {
    if (entry.msg !== 'request completed') continue;
    const res = entry.res as { statusCode?: unknown } | undefined;
    if (typeof entry.reqId === 'string' && typeof res?.statusCode === 'number') {
      statuses.set(entry.reqId, res.statusCode);
    }
  }
  return statuses;
}

// Текст значения со всеми вложенными полями.
function render(value: unknown): string {
  return inspect(value, { depth: 12, breakLength: Infinity, maxStringLength: null });
}

// Поля записи — по таблице R-20 (комментарий в начале файла).
function expectRecordShape(entry: LinkParseEntry) {
  for (const key of Object.keys(entry)) {
    expect(ALLOWED_KEYS.has(key), `поле записи link_parse: ${key}`).toBe(true);
  }
  expect(typeof entry.reqId).toBe('string');
  expect(['success', 'partial', 'failed']).toContain(entry.outcome);
  expect(Object.keys(entry.found).sort()).toEqual(FOUND_KEYS);
  for (const value of Object.values(entry.found)) expect(typeof value).toBe('boolean');
  expect(Number.isInteger(entry.redirects)).toBe(true);
  expect(entry.redirects).toBeGreaterThanOrEqual(0);
  expect(typeof entry.durationMs).toBe('number');
  expect(entry.durationMs).toBeGreaterThanOrEqual(0);
  if (entry.host !== undefined) {
    expect(typeof entry.host).toBe('string');
    // Без порта, пути, query и фрагмента.
    expect(entry.host).toMatch(/^[^:/?#@\s]+$/);
  }
  if (entry.outcome === 'failed') {
    expect(typeof entry.reason).toBe('string');
    expect(entry.level).toBe(entry.reason === 'internal' ? LEVEL_ERROR : LEVEL_INFO);
  } else {
    expect(entry).not.toHaveProperty('reason');
    expect(entry.level).toBe(LEVEL_INFO);
  }
  if ('error' in entry) {
    // C20, M-4: только `{ type, code }`.
    const error = entry.error as Record<string, unknown>;
    expect(Object.keys(error).every((key) => key === 'type' || key === 'code')).toBe(true);
  }
}

// Ни одна запись журнала не содержит объект ошибки pino (`err`) и стек (C20, M-4).
function expectNoRawErrors(lines: readonly string[]) {
  for (const entry of entriesOf(lines)) {
    expect(entry).not.toHaveProperty('err');
  }
  expect(lines.join('')).not.toContain('"stack"');
}

let pages: LinkPages;
let closedPort: number;
let consoleSpies: MockInstance[] = [];

beforeAll(async () => {
  pages = await startLinkPages();

  // Порт, на котором никто не слушает: сервер открыт и сразу закрыт.
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closedPort = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterAll(async () => {
  await pages.close();
});

beforeEach(() => {
  pages.reset();
  resolveHost.mockClear();
  reportError.mockClear();
  releaseHanging = [];
  // Вывод `console` глушится и запоминается: htmlparser2 и html-encoding-sniffer в него не пишут.
  consoleSpies = CONSOLE_METHODS.map((method) =>
    vi.spyOn(console, method).mockImplementation(() => undefined),
  );
});

afterEach(() => {
  for (const release of releaseHanging) release();
  releaseHanging = [];
  sanitizeMock.mockImplementation(actualSanitize);
  extractMock.mockImplementation(actualExtract);
  assertCanMock.mockImplementation(actualAssertCan);
  vi.restoreAllMocks();
});

function expectConsoleSilent() {
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
}

type SendOptions = {
  cookie?: string | undefined;
  // `undefined` — Origin приложения, `null` — без заголовка.
  origin?: string | null;
  payload?: unknown;
  headers?: Record<string, string>;
};

function send(ctx: TestApp, url: string, options: SendOptions = {}): Promise<TestResponse> {
  const headers: Record<string, string> = { ...options.headers };
  const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;
  if (origin !== null) headers.origin = origin;
  if (options.cookie !== undefined) headers.cookie = options.cookie;

  return ctx.app.inject({
    method: 'POST',
    url: PARSE_URL,
    headers,
    payload: options.payload ?? { url },
  });
}

describe('F3 T067 US5, AC-11, FR-043, SC-008: одна запись link_parse на попытку', () => {
  let logged: LoggedApp;
  let ctx: TestApp;
  let admin: TestUser;
  let cookie: string;

  beforeAll(async () => {
    logged = await createLoggedApp();
    ctx = logged.ctx;
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    ({ admin } = await createFamily(ctx));
    cookie = await sessionCookie(ctx, admin);
    logged.lines.length = 0;
  });

  // Попытка → её единственная запись: reqId записи — reqId запроса со статусом 200.
  async function attempt(url: string, headers: Record<string, string> = {}) {
    const before = linkParseEntries(logged.lines).length;
    const known = new Set(statusByReqId(logged.lines).keys());
    const response = await send(ctx, url, { cookie, headers });
    const added = linkParseEntries(logged.lines).slice(before);
    const reqIds = [...statusByReqId(logged.lines).keys()].filter((id) => !known.has(id));

    expect(response.statusCode).toBe(200);
    expect(reqIds).toHaveLength(1);
    expect(added, 'ровно одна запись link_parse на попытку').toHaveLength(1);
    const entry = added[0]!;
    expect(entry.reqId).toBe(reqIds[0]);
    expectRecordShape(entry);
    return { response, entry };
  }

  it('US5 Independent Test, AC-11: /full, /title-only, недоступная страница → три записи info с исходом и reqId', async () => {
    const full = await attempt(pages.url('/full', HOST));
    const titleOnly = await attempt(pages.url('/title-only', HOST));
    const unreachable = await attempt(`http://127.0.0.1:${closedPort}/full`);

    const entries = linkParseEntries(logged.lines);
    expect(entries).toHaveLength(3);
    expect(new Set(entries.map((entry) => entry.reqId)).size).toBe(3);

    expect(full.entry).toMatchObject({
      level: LEVEL_INFO,
      event: 'link_parse',
      outcome: 'success',
      found: { title: true, price: true, image: true, siteName: true },
      host: HOST,
      redirects: 0,
    });
    expect(titleOnly.entry).toMatchObject({
      level: LEVEL_INFO,
      outcome: 'partial',
      found: { title: true, price: false, image: false, siteName: false },
      host: HOST,
      redirects: 0,
    });
    expect(unreachable.entry).toMatchObject({
      level: LEVEL_INFO,
      outcome: 'failed',
      reason: 'connect_error',
      host: '127.0.0.1',
      redirects: 0,
    });
    // US5 сценарий 2, FR-027: причина — в журнале, не в ответе.
    expect(unreachable.response.body).toBe(FAILED_BODY);
    expectNoRawErrors(logged.lines);
    expectConsoleSilent();
  });

  it('FR-032, R-20: цепочка из 3 редиректов → success, redirects 3, host итогового адреса', async () => {
    const { entry } = await attempt(pages.url('/redirect/3', HOST));

    expect(entry).toMatchObject({ outcome: 'success', host: HOST, redirects: 3 });
  });

  it('R-13, R-14: /jsonld, /xss, /cp1251 → по записи на попытку; htmlparser2 и html-encoding-sniffer в console не пишут', async () => {
    for (const path of ['/jsonld', '/xss', '/cp1251']) {
      const { entry } = await attempt(pages.url(path, HOST));
      expect(entry.outcome).not.toBe('failed');
    }

    expect(linkParseEntries(logged.lines)).toHaveLength(3);
    expectConsoleSilent();
  });

  type ReasonCase = [
    reason: string,
    url: () => string,
    expected: { host?: string; redirects?: number },
  ];

  const REASONS: ReasonCase[] = [
    ['no_metadata', () => pages.url('/no-meta', HOST), { host: HOST, redirects: 0 }],
    ['not_html', () => pages.url('/not-html', HOST), { host: HOST, redirects: 0 }],
    ['too_large', () => pages.url('/large', HOST), { host: HOST, redirects: 0 }],
    ['too_many_redirects', () => pages.url('/redirect/4', HOST), { host: HOST, redirects: 3 }],
    ['bad_redirect', () => pages.url('/redirect-no-location', HOST), { host: HOST }],
    ['http_status', () => pages.url('/status/500', HOST), { host: HOST, redirects: 0 }],
    ['bad_encoding', () => pages.url('/encoding/unknown', HOST), { host: HOST, redirects: 0 }],
    ['connect_error', () => `http://127.0.0.1:${closedPort}/full`, { host: '127.0.0.1' }],
    ['blocked_address', () => 'http://10.0.0.1/', { host: '10.0.0.1', redirects: 0 }],
    [
      'blocked_address',
      () => pages.url('/redirect-internal', HOST),
      { host: '10.0.0.1', redirects: 1 },
    ],
    ['blocked_host', () => 'http://intranet/', { host: 'intranet', redirects: 0 }],
    [
      'credentials',
      () => `http://user:pass@${HOST}:${pages.port}/full`,
      { host: HOST, redirects: 0 },
    ],
    ['blocked_scheme_port', () => `https://${HOST}:80/`, { host: HOST, redirects: 0 }],
    ['dns_error', () => `http://${UNKNOWN_HOST}/`, { host: UNKNOWN_HOST, redirects: 0 }],
    ['timeout', () => `http://${TIMEOUT_HOST}/`, { host: TIMEOUT_HOST, redirects: 0 }],
  ];

  it.each(REASONS)(
    'R-20, FR-043: причина %s — в записи; ответ W-6 ровно {"status":"failed"} (FR-027)',
    async (reason, url, expected) => {
      const { response, entry } = await attempt(url());

      expect(entry).toMatchObject({
        level: LEVEL_INFO,
        event: 'link_parse',
        outcome: 'failed',
        reason,
        ...expected,
      });
      expect(response.body).toBe(FAILED_BODY);
      expect(response.body).not.toContain(reason);
      expectNoRawErrors(logged.lines);
    },
  );

  it('FR-043, R-20: код ответа сайта — в записи при отказе по коду, при другой причине его нет', async () => {
    const refused = await attempt(pages.url('/status/500', HOST));
    const notHtml = await attempt(pages.url('/not-html', HOST));

    expect(refused.entry).toMatchObject({ reason: 'http_status', httpStatus: 500 });
    expect(refused.response.body).toBe(FAILED_BODY);
    expect(notHtml.entry).not.toHaveProperty('httpStatus');
  });

  it('FR-044, R-20: текст ошибки Node (ENOTFOUND <имя>) в журнал не попадает — только причина', async () => {
    const { entry } = await attempt(`http://${UNKNOWN_HOST}/`);

    expect(entry.reason).toBe('dns_error');
    const output = logged.lines.join('');
    expect(output).not.toContain('ENOTFOUND');
    expect(output).not.toContain('queryA');
  });

  it('FR-044, SC-008, C14: в журнале нет полного адреса, пути, query, фрагмента, cookie, email', async () => {
    const link =
      `http://${HOST}:${pages.port}/full?ref=${QUERY_MARKER}` +
      `&mail=${encodeURIComponent(LINK_EMAIL)}#${FRAGMENT_MARKER}`;

    const { entry } = await attempt(link, { 'accept-language': 'ru-RU' });

    expect(entry).toMatchObject({ outcome: 'success', host: HOST });
    // В записи разбора нет пути ссылки.
    expect(render(entry)).not.toContain('/full');

    const output = logged.lines.join('');
    const sessionValue = (cookie.split(';')[0] ?? '').split('=').slice(1).join('=');
    for (const secret of [
      link,
      `${HOST}:${pages.port}`,
      QUERY_MARKER,
      FRAGMENT_MARKER,
      LINK_EMAIL,
      encodeURIComponent(LINK_EMAIL),
      admin.email,
      admin.password,
      sessionValue,
      decodeURIComponent(sessionValue),
      decodeURIComponent(sessionValue).split('.')[0] ?? '',
    ]) {
      expect(secret.length).toBeGreaterThan(0);
      expect(output).not.toContain(secret);
    }
    expectNoRawErrors(logged.lines);
    expectConsoleSilent();
  });

  // Ревью R3: `host` пишется только для `http:`/`https:` и при длине имени ≤ 253.
  it('R-20, FR-044, C14 (ревью R3): редирект на foo://john%40mail.com/ → bad_redirect без host; ни %40, ни john в журнале', async () => {
    const location = 'foo://john%40mail.com/';
    const link = `${pages.url('/redirect-to', HOST)}?location=${encodeURIComponent(location)}`;

    const { entry } = await attempt(link);

    expect(entry).toMatchObject({ outcome: 'failed', reason: 'bad_redirect', redirects: 1 });
    expect(entry).not.toHaveProperty('host');
    const output = logged.lines.join('');
    expect(output).not.toContain('%40');
    expect(output).not.toContain('john');
    expectNoRawErrors(logged.lines);
  });

  it('R-20 (ревью R3): редирект на https:// с именем хоста длиннее 253 символов → запись без host', async () => {
    const label = 'a'.repeat(63);
    const longHost = `${label}.${label}.${label}.${label}.test`;
    expect(longHost.length).toBeGreaterThan(253);
    const link =
      `${pages.url('/redirect-to', HOST)}?location=` + encodeURIComponent(`https://${longHost}/`);

    const { entry } = await attempt(link);

    expect(entry).toMatchObject({ outcome: 'failed', redirects: 1 });
    expect(entry).not.toHaveProperty('host');
    expect(logged.lines.join('')).not.toContain(label);
  });

  it('R-20 (ревью R3): ссылка http://[2001:db8::1]/ → запись без host', async () => {
    const { entry } = await attempt('http://[2001:db8::1]/');

    expect(entry).toMatchObject({ outcome: 'failed', reason: 'blocked_address', redirects: 0 });
    expect(entry).not.toHaveProperty('host');
  });

  it('R-2, R-20: отказы 400, 401, 403 ORIGIN_NOT_ALLOWED, 403 FORBIDDEN записи link_parse не создают', async () => {
    const link = pages.url('/full', HOST);

    expectEnvelope(await send(ctx, '', { cookie, payload: { url: '' } }), 400, 'VALIDATION_ERROR');
    expectEnvelope(await send(ctx, link), 401, 'UNAUTHENTICATED');
    expectEnvelope(
      await send(ctx, link, { cookie, origin: 'https://evil.example.test' }),
      403,
      'ORIGIN_NOT_ALLOWED',
    );
    assertCanMock.mockImplementationOnce(() => {
      throw new AppError('FORBIDDEN');
    });
    expectEnvelope(await send(ctx, link, { cookie }), 403, 'FORBIDDEN');
    expect(linkParseEntries(logged.lines)).toHaveLength(0);

    // Контроль: попытка после отказов — ровно одна запись.
    const { entry } = await attempt(link);
    expect(entry.outcome).toBe('success');
    expect(linkParseEntries(logged.lines)).toHaveLength(1);
  });
});

describe('F3 T067 R-4, R-8 шаг 6, M-4, S-1: причина internal — одна запись уровня error', () => {
  let logged: LoggedApp;
  let ctx: TestApp;
  let cookie: string;

  beforeAll(async () => {
    logged = await createLoggedApp();
    ctx = logged.ctx;
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    const { admin } = await createFamily(ctx);
    cookie = await sessionCookie(ctx, admin);
    logged.lines.length = 0;
  });

  async function attemptInternal(url: string) {
    const response = await send(ctx, url, { cookie });

    expect(response.statusCode).toBe(200);
    expect(response.body).toBe(FAILED_BODY);
    const entries = linkParseEntries(logged.lines);
    expect(entries, 'ровно одна запись link_parse на попытку').toHaveLength(1);
    const entry = entries[0]!;
    expectRecordShape(entry);
    expect(entry).toMatchObject({
      level: LEVEL_ERROR,
      event: 'link_parse',
      outcome: 'failed',
      reason: 'internal',
    });
    expectNoRawErrors(logged.lines);
    // Записей уровня error, кроме записи link_parse, нет; reportError не вызван.
    const errors = entriesOf(logged.lines).filter((item) => item.level >= LEVEL_ERROR);
    expect(errors).toEqual([entry]);
    expect(reportError).not.toHaveBeenCalled();
    return entry;
  }

  it.each<[string, Partial<SanitizeModule.ParsedFields>]>([
    ['title длиной 201', { title: `${PAGE_MARKER}${'а'.repeat(201 - PAGE_MARKER.length)}` }],
    ['store длиной 101', { store: `${PAGE_MARKER}${'м'.repeat(101 - PAGE_MARKER.length)}` }],
    ['imageUrl со схемой http:', { imageUrl: `http://img.shop.test/${PAGE_MARKER}.jpg` }],
  ])(
    'S-1, R-4: результат вне linkParseResultSchema (%s) → одна запись internal; ошибки zod и значений страницы нет',
    async (_title, patch) => {
      sanitizeMock.mockImplementation((metadata, pageUrl) => ({
        ...actualSanitize(metadata, pageUrl),
        ...patch,
      }));

      await attemptInternal(pages.url('/full', HOST));

      expect(sanitizeMock).toHaveBeenCalled();
      const output = logged.lines.join('');
      expect(output).not.toContain(PAGE_MARKER);
      expect(output).not.toContain('ZodError');
      expect(output).not.toContain('too_big');
      expect(output).not.toContain('invalid_format');
      expect(output).not.toContain('"issues"');
    },
  );

  it('M-4, C20: разбор бросил TypeError с input = ссылка → запись internal, в выводе только { type, code }', async () => {
    const link = `http://${HOST}:${pages.port}/full?ref=${QUERY_MARKER}`;
    extractMock.mockImplementation(() => {
      throw Object.assign(new TypeError(`Invalid URL ${link}`), {
        code: 'ERR_INVALID_URL',
        input: link,
      });
    });

    const entry = await attemptInternal(link);

    expect(extractMock).toHaveBeenCalled();
    const output = logged.lines.join('');
    expect(output).not.toContain(QUERY_MARKER);
    expect(output).not.toContain('Invalid URL');
    if ('error' in entry)
      expect(entry.error).toEqual({ type: 'TypeError', code: 'ERR_INVALID_URL' });
  });

  it('M-4, C20: ошибка соединения с address и port → запись internal, адреса и порта в выводе нет', async () => {
    extractMock.mockImplementation(() => {
      throw Object.assign(new Error(`connect ECONNREFUSED ${ERROR_ADDRESS}:${ERROR_PORT}`), {
        code: 'ECONNREFUSED',
        syscall: 'connect',
        address: ERROR_ADDRESS,
        port: ERROR_PORT,
      });
    });

    const entry = await attemptInternal(pages.url('/full', HOST));

    const output = logged.lines.join('');
    expect(output).not.toContain(ERROR_ADDRESS);
    expect(output).not.toContain(String(ERROR_PORT));
    expect(output).not.toContain('connect ECONNREFUSED');
    expect(output).not.toContain('"syscall"');
    if ('error' in entry) expect(entry.error).toEqual({ type: 'Error', code: 'ECONNREFUSED' });
  });

  it('R-8 шаг 6: socket.remoteAddress вне R-7 после соединения (подмена) → запись error, причина internal', async () => {
    const originalConnect = Object.getOwnPropertyDescriptor(net.Socket.prototype, 'connect')
      ?.value as (this: net.Socket, ...args: unknown[]) => net.Socket;
    const pagesPort = pages.port;
    vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (
      this: net.Socket,
      ...args: unknown[]
    ) {
      const socket = originalConnect.apply(this, args);
      // `net.createConnection` передаёт нормализованные аргументы: `[[options, cb]]`.
      const [head] = args;
      const first: unknown = Array.isArray(head) ? (head as unknown[])[0] : head;
      const port =
        typeof first === 'object' && first !== null && 'port' in first
          ? Number(first.port)
          : Number(first);
      // Только соединения с сервером страниц; пул БД не трогается.
      if (port === pagesPort) {
        Object.defineProperty(this, 'remoteAddress', { value: '10.0.0.1', configurable: true });
      }
      return socket;
    });

    const entry = await attemptInternal(pages.url('/full', HOST));

    expect(entry.host).toBe(HOST);
    expect(logged.lines.join('')).not.toContain('10.0.0.1');
  });
});

describe('F3 T067 S-2, FR-045: отказ busy пишется в запись link_parse', () => {
  let logged: LoggedApp;
  let ctx: TestApp;

  beforeEach(async () => {
    logged = await createLoggedApp();
    ctx = logged.ctx;
    await resetDb(ctx.db);
  });

  afterEach(async () => {
    for (const release of releaseHanging) release();
    releaseHanging = [];
    await resetDb(ctx.db);
    await ctx.close();
  });

  it(
    'S-2: 16 висящих разборов, 17-й → запись failed/busy с его reqId; всего 17 записей на 17 попыток',
    { timeout: 20_000 },
    async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      logged.lines.length = 0;

      const hanging = Array.from({ length: MAX_CONCURRENT }, () =>
        send(ctx, pages.url('/full', HANG_HOST), { cookie }),
      );
      await vi.waitFor(() => {
        expect(resolveHost).toHaveBeenCalledTimes(MAX_CONCURRENT);
      });

      const over = await send(ctx, pages.url('/full', HOST), { cookie });
      expect(over.statusCode).toBe(200);
      expect(over.body).toBe(FAILED_BODY);

      const busy = linkParseEntries(logged.lines);
      expect(busy, 'запись busy пишется сразу, до завершения висящих').toHaveLength(1);
      expectRecordShape(busy[0]!);
      expect(busy[0]).toMatchObject({
        level: LEVEL_INFO,
        event: 'link_parse',
        outcome: 'failed',
        reason: 'busy',
      });
      const statuses = statusByReqId(logged.lines);
      expect(statuses.get(busy[0]!.reqId)).toBe(200);

      for (const release of releaseHanging) release();
      releaseHanging = [];
      for (const response of await Promise.all(hanging)) expect(response.statusCode).toBe(200);

      const entries = linkParseEntries(logged.lines);
      expect(entries).toHaveLength(MAX_CONCURRENT + 1);
      expect(new Set(entries.map((entry) => entry.reqId)).size).toBe(MAX_CONCURRENT + 1);
      for (const entry of entries) expectRecordShape(entry);
      expect(entries.filter((entry) => entry.reason === 'busy')).toHaveLength(1);
    },
  );
});

describe('F3 T067 R-3, R-20: ответ 429 записи link_parse не создаёт', () => {
  let logged: LoggedApp;
  let ctx: TestApp;

  // Счётчики лимита живут в экземпляре приложения.
  beforeAll(async () => {
    logged = await createLoggedApp();
    ctx = logged.ctx;
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it(
    'R-3: 30 разборов → 30 записей; 31-й → 429 RATE_LIMITED, новой записи нет',
    SLOW_TEST,
    async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      logged.lines.length = 0;

      for (let attempt = 1; attempt <= PARSE_LIMIT; attempt += 1) {
        const response = await send(ctx, pages.url('/full', HOST), { cookie });
        expect(response.statusCode, `разбор № ${attempt}`).toBe(200);
      }
      expect(linkParseEntries(logged.lines)).toHaveLength(PARSE_LIMIT);

      expectEnvelope(await send(ctx, pages.url('/full', HOST), { cookie }), 429, 'RATE_LIMITED');
      expect(linkParseEntries(logged.lines)).toHaveLength(PARSE_LIMIT);

      // Каждая запись — запрос со статусом 200.
      const statuses = statusByReqId(logged.lines);
      for (const entry of linkParseEntries(logged.lines)) {
        expect(statuses.get(entry.reqId)).toBe(200);
      }
    },
  );
});
