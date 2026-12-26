import { readFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import { type ErrorEnvelope, linkParseResultSchema, stripInvisible } from '@family-wishlist/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PageReader } from '../../outbound/page-reader.js';
import type { ResolveHost } from '../../outbound/safe-fetch.js';
import { buildLoggerOptions, type ReportError } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { createFamily, createWish, resetDb, sessionCookie } from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { FR043_CODE_POINTS, ZWJ, ZWNJ } from '../../test/invisible.js';
import { dbSnapshot } from '../../test/isolation.js';
import {
  CP1251_PAGE,
  FULL_PAGE,
  JSONLD_PAGE,
  type LinkPages,
  startLinkPages,
  TITLE_ONLY_PAGE,
  XSS_PAGE,
} from '../../test/link-pages.js';
import { ASSISTS_PER_USER_PER_DAY } from './assist.js';
import type * as SanitizeModule from './sanitize.js';
import { sanitize } from './sanitize.js';

// F3 T033: W-6 `POST /api/wishes/parse` (specs/004-link-parsing/contracts/api.md, W-6,
// «Уточнения», «Примеры ошибок валидации»; research.md R-1, R-4, R-11, R-16, R-24; spec.md
// AC-1…AC-3, AC-5…AC-7, US2 сценарии 1–2, FR-008, FR-027, FR-028, FR-035…FR-037, SC-002, SC-004).
//
// Зависимости приложения (реализует T045):
//   AppDeps.resolveHost?: ResolveHost — DNS разбора; по умолчанию c-ares `safe-fetch`, из env не
//   читается (L-2). Тест передаёт её через `createTestApp(…, { resolveHost })`.
//   Обход loopback R-12 — `config.linkParseAllowLoopback`.
//
// Сети нет: страницы — `link-pages` на 127.0.0.1, имена `*.shop.test` разрешает подменённый
// `resolveHost`. Данные вымышленные (C14).
//
// `sanitize` подменён обёрткой над настоящей функцией: по умолчанию поведение прежнее; блок
// T053 R53-4 / T054 S-1 подменяет результат значением вне `linkParseResultSchema`.

vi.mock('./sanitize.js', async (importOriginal) => {
  const actual = await importOriginal<typeof SanitizeModule>();
  return { ...actual, sanitize: vi.fn(actual.sanitize) };
});

const actualSanitize = (await vi.importActual<typeof SanitizeModule>('./sanitize.js')).sanitize;
const sanitizeMock = vi.mocked(sanitize);

const PARSE_URL = '/api/wishes/parse';
const HOST = 'www.shop.test';
const FAILED_BODY = '{"status":"failed"}';
const RESULT_KEYS = ['currency', 'imageUrl', 'price', 'status', 'store', 'title'];
const SLOW_TEST = { timeout: 30_000 } as const;

// F5 T076, FR-043, R-16: метки punycode, которые после `domainToUnicode` дали бы символ FR-043.
// Метка `xn--ab-…` — кодировка «a<символ>b». `new URL` такие имена пропускает; `domainToUnicode`
// (UTS #46) отвергает метку и оставляет имя в punycode. Подбор — эксперимент T076 по всем 147
// символам FR-043 в разных контекстах: ни один не дошёл до Unicode. Тест — регрессия.
const PUNYCODE_FR043_LABELS: readonly (readonly [string, string])[] = [
  ['U+061C', 'xn--ab-esd'],
  ['U+200B', 'xn--ab-g1t'],
  ['U+200E', 'xn--ab-p1t'],
  ['U+200F', 'xn--ab-s1t'],
  ['U+202A', 'xn--ab-33t'],
  ['U+202E', 'xn--ab-g4t'],
  ['U+2060', 'xn--ab-q8t'],
  ['U+2064', 'xn--ab-28t'],
  ['U+2066', 'xn--ab-88t'],
  ['U+2069', 'xn--ab-i9t'],
  ['U+FEFF', 'xn--ab-ot3n'],
  ['U+E0000', 'xn--ab-jw06t'],
  ['U+E007F', 'xn--ab-f706t'],
  // U+202E между арабскими буквами: контекст RTL-метки.
  ['U+202E в арабской метке', 'xn--ngba990r'],
];

// FR-044, UTS #46 CONTEXTJ: ZWNJ и ZWJ после вирамы деванагари (क्‌ष, क्‍ष) разрешены в имени и
// после `domainToUnicode` остаются; в набор FR-043 не входят.
const PUNYCODE_CONTEXTJ_LABELS: readonly (readonly [string, string, string])[] = [
  ['U+200C после вирамы', 'xn--11b2ezcs70k', `\u0915\u094D${ZWNJ}\u0937`],
  ['U+200D после вирамы', 'xn--11b2ezcw70k', `\u0915\u094D${ZWJ}\u0937`],
];

const PUNYCODE_HOSTS = [...PUNYCODE_FR043_LABELS, ...PUNYCODE_CONTEXTJ_LABELS].map(
  ([, label]) => `${label}.shop.test`,
);

// Имя → адреса; прочие имена — ошибка DNS.
const DNS: Record<string, string[]> = {
  ...Object.fromEntries(PUNYCODE_HOSTS.map((host) => [host, ['127.0.0.1']])),
  [HOST]: ['127.0.0.1'],
  'shop.test': ['127.0.0.1'],
  'internal.shop.test': ['10.0.0.1'],
  'mixed.shop.test': ['127.0.0.1', '10.0.0.1'],
};

const resolveHost = vi.fn<ResolveHost>((hostname) => {
  const addresses = DNS[hostname];
  return addresses === undefined
    ? Promise.reject(Object.assign(new Error('queryA ENOTFOUND'), { code: 'ENOTFOUND' }))
    : Promise.resolve(addresses);
});

let pages: LinkPages;
// Обход R-12 включён: страницы на 127.0.0.1 доступны.
let loopback: TestApp;
// Без обхода: 127.0.0.1 запрещён, как в production.
let strict: TestApp;
let closedPort: number;

beforeAll(async () => {
  pages = await startLinkPages();
  loopback = await createTestApp({}, { config: { linkParseAllowLoopback: true }, resolveHost });
  strict = await createTestApp({}, { config: { linkParseAllowLoopback: false }, resolveHost });

  // Порт, на котором никто не слушает: сервер открыт и сразу закрыт.
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closedPort = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

afterAll(async () => {
  await resetDb(loopback.db);
  await strict.close();
  await loopback.close();
  await pages.close();
});

let cookie: string;

beforeEach(async () => {
  await resetDb(loopback.db);
  pages.reset();
  resolveHost.mockClear();
  const { admin } = await createFamily(loopback);
  cookie = await sessionCookie(loopback, admin);
});

function parse(
  ctx: TestApp,
  payload: unknown,
  headers: Record<string, string> = {},
): Promise<TestResponse> {
  return ctx.app.inject({
    method: 'POST',
    url: PARSE_URL,
    headers: { origin: ctx.config.appUrl, cookie, ...headers },
    payload: payload as object,
  });
}

function expectFailed(response: TestResponse) {
  expect(response.statusCode).toBe(200);
  expect(response.headers['content-type']).toMatch(/^application\/json/);
  expect(response.body).toBe(FAILED_BODY);
}

function expectResult(response: TestResponse) {
  expect(response.statusCode).toBe(200);
  const body = response.json<Record<string, unknown>>();
  expect(Object.keys(body).sort()).toEqual(RESULT_KEYS);
  expect(linkParseResultSchema.safeParse(body).success).toBe(true);
  return body;
}

describe('F3 T033 W-6 AC-1, AC-2: разбор страницы', () => {
  it('AC-1: /full под именем www.shop.test → success, все поля, store из og:site_name', async () => {
    const response = await parse(loopback, { url: pages.url('/full', HOST) });

    expect(expectResult(response)).toEqual({
      status: 'success',
      title: FULL_PAGE.title,
      price: FULL_PAGE.price,
      currency: FULL_PAGE.currency,
      imageUrl: FULL_PAGE.imageUrl,
      store: FULL_PAGE.siteName,
    });
    expect(resolveHost).toHaveBeenCalledWith(HOST, expect.anything());
  });

  it('AC-1: /jsonld → success из JSON-LD Product, цена без нормализации', async () => {
    const response = await parse(loopback, { url: pages.url('/jsonld', HOST) });

    expect(expectResult(response)).toEqual({
      status: 'success',
      title: JSONLD_PAGE.title,
      price: JSONLD_PAGE.price,
      currency: JSONLD_PAGE.currency,
      imageUrl: JSONLD_PAGE.imageUrl,
      store: JSONLD_PAGE.siteName,
    });
  });

  it('FR-032: цепочка из 3 редиректов проходит → success', async () => {
    const response = await parse(loopback, { url: pages.url('/redirect/3', HOST) });

    expect(expectResult(response)).toMatchObject({ status: 'success', title: FULL_PAGE.title });
  });

  it('AC-2, FR-013: /title-only → partial, store — домен без www., прочие поля null', async () => {
    const response = await parse(loopback, { url: pages.url('/title-only', HOST) });

    expect(expectResult(response)).toEqual({
      status: 'partial',
      title: TITLE_ONLY_PAGE.title,
      price: null,
      currency: null,
      imageUrl: null,
      store: 'shop.test',
    });
  });

  it('FR-041, R-2: ответ — только поля LinkParseResult: полей желания и брони нет', async () => {
    const response = await parse(loopback, { url: pages.url('/full', HOST) });
    const body = expectResult(response);

    for (const key of ['id', 'wishId', 'url', 'description', 'parseStatus', 'familyId']) {
      expect(body, key).not.toHaveProperty(key);
    }
    expect(response.body).not.toMatch(/reserv|booking|брон/i);
  });

  it('F1 «Общие правила»: ответ W-6 — Cache-Control: no-store', async () => {
    const response = await parse(loopback, { url: pages.url('/full', HOST) });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
  });
});

describe('F3 T033 W-6 AC-3, US2 сценарии 1–2, FR-027, SC-004: сбой — одно тело', () => {
  type FailCase = [title: string, app: 'loopback' | 'strict', url: () => string, paths: string[]];

  const CASES: FailCase[] = [
    ['AC-3: /no-meta', 'loopback', () => pages.url('/no-meta', HOST), ['/no-meta']],
    ['AC-3, FR-035: /not-html', 'loopback', () => pages.url('/not-html', HOST), ['/not-html']],
    [
      'AC-3, ✅ Q-F3-1: страница только с <title>',
      'loopback',
      () => pages.url('/title-tag-only', HOST),
      ['/title-tag-only'],
    ],
    ['AC-3: недоступный порт', 'loopback', () => `http://127.0.0.1:${closedPort}/full`, []],
    ['AC-5: 127.0.0.1 без обхода', 'strict', () => pages.url('/full'), []],
    ['AC-5: 127.0.0.2 при обходе', 'loopback', () => `http://127.0.0.2:${pages.port}/full`, []],
    ['AC-5: 10.0.0.1', 'loopback', () => 'http://10.0.0.1/', []],
    ['AC-5: 169.254.169.254', 'loopback', () => 'http://169.254.169.254/', []],
    ['AC-5: [::1]', 'loopback', () => 'http://[::1]/', []],
    ['AC-5: [fd00::1]', 'loopback', () => 'http://[fd00::1]/', []],
    ['AC-5: имя с внутренним адресом', 'loopback', () => 'http://internal.shop.test/', []],
    [
      'Edge Cases: имя с двумя адресами, один внутренний',
      'loopback',
      () => pages.url('/full', 'mixed.shop.test'),
      [],
    ],
    [
      'AC-5, FR-032: редирект на внутренний адрес',
      'loopback',
      () => pages.url('/redirect-internal', HOST),
      ['/redirect-internal'],
    ],
    [
      'AC-6, FR-032: 4 редиректа',
      'loopback',
      () => pages.url('/redirect/4', HOST),
      ['/redirect/4', '/redirect/3', '/redirect/2', '/redirect/1'],
    ],
    ['AC-6, FR-034: /large', 'loopback', () => pages.url('/large', HOST), ['/large']],
    ['FR-029: user:pass@', 'loopback', () => `http://user:pass@${HOST}:${pages.port}/full`, []],
  ];

  it.each(CASES)('%s → 200 и тело ровно {"status":"failed"}', async (_title, app, url, paths) => {
    const response = await parse(app === 'loopback' ? loopback : strict, { url: url() });

    expectFailed(response);
    // Запросы к серверу страниц — только к страницам цепочки; к запрещённым адресам — ни одного.
    expect(pages.requests.map((request) => request.path)).toEqual(paths);
  });

  it('SC-004: тела ответов на разные причины сбоя байт в байт равны', async () => {
    const bodies = new Set<string>();

    for (const [, app, url] of CASES) {
      bodies.add((await parse(app === 'loopback' ? loopback : strict, { url: url() })).body);
    }

    expect([...bodies]).toEqual([FAILED_BODY]);
  });

  it('AC-6, FR-028: без обхода https://shop.test:8080/ → то же тело, resolveHost не вызван', async () => {
    const response = await parse(strict, { url: 'https://shop.test:8080/' });

    expectFailed(response);
    expect(resolveHost).not.toHaveBeenCalled();
    expect(pages.requests).toHaveLength(0);
  });

  it(
    'AC-6, FR-033, FR-037, SC-002: /slow и 3 редиректа с задержкой → то же тело не позже 6 с',
    SLOW_TEST,
    async () => {
      const delayed = (location: string) =>
        `/redirect-to?delay=2000&location=${encodeURIComponent(location)}`;
      const chain = delayed(delayed(delayed('/full')));

      const timed = async (url: string) => {
        const started = performance.now();
        const response = await parse(loopback, { url });
        return { response, elapsed: performance.now() - started };
      };

      const results = await Promise.all([
        timed(pages.url('/slow', HOST)),
        timed(pages.url(chain, HOST)),
      ]);

      for (const { response, elapsed } of results) {
        expectFailed(response);
        expect(elapsed).toBeLessThanOrEqual(6_000);
      }
    },
  );
});

describe('F3 T033 W-6 FR-035: ресурсы страницы не загружаются', () => {
  it('FR-035: /full с <img>, стилем и скриптом — сервер получил запрос только к пути страницы', async () => {
    const response = await parse(loopback, { url: pages.url('/full', HOST) });

    expect(response.statusCode).toBe(200);
    expect(pages.requests.map((request) => request.path)).toEqual(['/full']);
  });
});

describe('F3 T033 W-6 AC-7, R-13: содержимое полей', () => {
  it('AC-7, FR-022: /xss → название без тегов и текста скрипта', async () => {
    const response = await parse(loopback, { url: pages.url('/xss', HOST) });
    const body = expectResult(response);

    expect(body.title).toBe(XSS_PAGE.title);
    expect(response.body).not.toContain('<');
    expect(response.body).not.toContain('script');
    expect(response.body).not.toContain('alert');
  });

  it('R-13: /cp1251 → название на кириллице без искажений', async () => {
    const response = await parse(loopback, { url: pages.url('/cp1251', HOST) });

    expect(expectResult(response).title).toBe(CP1251_PAGE.title);
  });
});

describe('F5 T076 W-6 FR-043, FR-044, R-16: store из домена без og:site_name', () => {
  function fr043CharsOf(value: string): string[] {
    return [...value]
      .map((char) => char.codePointAt(0) ?? 0)
      .filter((code) => FR043_CODE_POINTS.includes(code))
      .map((code) => `U+${code.toString(16).toUpperCase()}`);
  }

  it.each(PUNYCODE_FR043_LABELS)(
    'FR-043: домен с меткой punycode %s (%s) → в store ответа нет символов FR-043',
    async (_name, label) => {
      const host = `${label}.shop.test`;
      const response = await parse(loopback, { url: pages.url('/title-only', host) });

      const body = expectResult(response);
      expect(body.status).toBe('partial');
      expect(typeof body.store).toBe('string');
      const store = body.store as string;
      expect(fr043CharsOf(store)).toEqual([]);
      expect(stripInvisible(store)).toBe(store);
      expect(resolveHost).toHaveBeenCalledWith(host, expect.anything());
    },
  );

  it.each(PUNYCODE_CONTEXTJ_LABELS)(
    'FR-044: домен с меткой punycode %s (%s) → store в Unicode, ZWNJ/ZWJ сохранены, символов FR-043 нет',
    async (_name, label, unicodeLabel) => {
      const response = await parse(loopback, {
        url: pages.url('/title-only', `${label}.shop.test`),
      });

      const body = expectResult(response);
      expect(body.store).toBe(`${unicodeLabel}.shop.test`);
      expect(fr043CharsOf(body.store as string)).toEqual([]);
    },
  );
});

describe('F3 T033 W-6 FR-036, R-11: заголовки запроса к странице', () => {
  it('R-11: Accept-Language запроса W-6 доходит до страницы', async () => {
    const value = 'ru-RU,ru;q=0.9,en;q=0.8';

    await parse(loopback, { url: pages.url('/full', HOST) }, { 'accept-language': value });

    expect(pages.requests).toHaveLength(1);
    expect(pages.requests[0]?.headers['accept-language']).toBe(value);
  });

  it.each([
    ['длиннее 256 символов', `ru,${'en;q=0.5,'.repeat(40)}de`],
    ['не языковые теги', 'ru; drop table'],
  ])('R-11: Accept-Language %s — не отправляется', async (_title, value) => {
    await parse(loopback, { url: pages.url('/full', HOST) }, { 'accept-language': value });

    expect(pages.requests).toHaveLength(1);
    expect(pages.requests[0]?.headers['accept-language']).toBeUndefined();
  });

  it('FR-036: cookie сессии, Authorization, Origin и Referer запроса W-6 до страницы не доходят', async () => {
    await parse(
      loopback,
      { url: pages.url('/full', HOST) },
      { authorization: 'Bearer fake-token-0000', referer: `${loopback.config.appUrl}/wishes/new` },
    );

    expect(pages.requests).toHaveLength(1);
    const headers = pages.requests[0]?.headers ?? {};
    expect(headers.cookie).toBeUndefined();
    expect(headers.authorization).toBeUndefined();
    expect(headers.origin).toBeUndefined();
    expect(headers.referer).toBeUndefined();
    const sessionValue = (cookie.split(';')[0] ?? '').split('=').slice(1).join('=');
    expect(sessionValue).not.toBe('');
    expect(JSON.stringify(headers)).not.toContain(sessionValue);
  });
});

describe('F3 T033 W-6 FR-008, R-1, R-2: роут не читает и не пишет БД', () => {
  it('FR-008: строки БД до и после разбора равны, желание не создано', async () => {
    const { family, admin } = await createFamily(loopback);
    await createWish(loopback, { family, profileId: admin.profileId });
    const before = await dbSnapshot(loopback.db);

    const response = await parse(loopback, { url: pages.url('/full', HOST) });

    expect(response.statusCode).toBe(200);
    expect(await dbSnapshot(loopback.db)).toEqual(before);
  });

  it('R-1, R-2: модули link-parse не импортируют БД и Drizzle', async () => {
    for (const file of ['routes.ts', 'parse.ts', 'charset.ts', 'extract.ts', 'sanitize.ts']) {
      const source = await readFile(fileURLToPath(new URL(file, import.meta.url)), 'utf8');

      expect(source, file).not.toMatch(/from\s+['"][^'"]*\/db\/[^'"]*['"]/);
      expect(source, file).not.toMatch(/from\s+['"]drizzle-orm/);
    }
  });
});

describe('F3 T033 W-6 «Примеры ошибок валидации»: 400 без разбора', () => {
  function expectFields(response: TestResponse, fields: { path: string; code: string }[]) {
    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(response.json<ErrorEnvelope>().error.fields).toEqual(fields);
    expect(pages.requests).toHaveLength(0);
    expect(resolveHost).not.toHaveBeenCalled();
  }

  it.each<[string, string, unknown]>([
    ['пустая строка', 'too_small', { url: '' }],
    ['ftp://', 'invalid_format', { url: 'ftp://example.test' }],
    ['без схемы', 'invalid_format', { url: 'shop.test/item' }],
    ['пробел по краю', 'invalid_format', { url: ' https://shop.test/a' }],
    ['длиннее 2048', 'too_big', { url: `https://shop.test/${'a'.repeat(2048)}` }],
    ['нет поля url', 'invalid_type', {}],
    ['url не строка', 'invalid_type', { url: 42 }],
    ['url null', 'invalid_type', { url: null }],
  ])('R-1: %s → 400, fields [{ path: "url", code: "%s" }]', async (_title, code, payload) => {
    expectFields(await parse(loopback, payload), [{ path: 'url', code }]);
  });

  it('R-1: тело больше 8 КБ → 400 VALIDATION_ERROR, fields: [], разбора нет', async () => {
    const response = await parse(loopback, {
      url: pages.url('/full', HOST),
      padding: 'x'.repeat(9 * 1024),
    });

    expect(response.json<unknown>()).toEqual({
      error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR', fields: [] },
    });
    expectFields(response, []);
  });

  it('R-1: тело в пределах 8 КБ с полем вне схемы — поле игнорируется, разбор выполнен', async () => {
    const response = await parse(loopback, {
      url: pages.url('/full', HOST),
      padding: 'x'.repeat(4 * 1024),
    });

    expect(expectResult(response)).toMatchObject({ status: 'success' });
  });
});

// T053 R53-4, T054 S-1: результат разбора, не прошедший `linkParseResultSchema`, — это сбой
// разбора, а не ошибка сервера (research.md R-4: исход разбора — всегда LinkParseResult; FR-027).
// Сериализатор ответа не должен становиться последней проверкой: его отказ — 500 и запись в журнал
// со значением со страницы.
describe('F3 T053 R53-4, T054 S-1 W-6: результат вне контракта → 200 failed, журнал пуст', () => {
  // Метка значения со страницы: не должна попасть ни в ответ, ни в журнал.
  const MARKER = 'leak-marker-0000';
  const logLines: string[] = [];
  const reportError = vi.fn<ReportError>();
  let guarded: TestApp;
  let guardedCookie: string;

  beforeAll(async () => {
    guarded = await createTestApp(
      {
        logger: {
          ...buildLoggerOptions(),
          level: 'trace',
          stream: {
            write(chunk: string) {
              logLines.push(chunk);
            },
          },
        },
      },
      { config: { linkParseAllowLoopback: true }, resolveHost, reportError },
    );
  });

  afterAll(async () => {
    await guarded.close();
  });

  beforeEach(async () => {
    const { admin } = await createFamily(guarded);
    guardedCookie = await sessionCookie(guarded, admin);
    reportError.mockClear();
    logLines.length = 0;
  });

  afterEach(() => {
    sanitizeMock.mockImplementation(actualSanitize);
  });

  // Записи журнала, кроме штатных записей Fastify о запросе и записи разбора `link_parse`
  // (R-20, S-1: проверка схемой пишет только её; её формат — `logging.test.ts`, T067).
  function unexpectedLogEntries(): { level: number; msg?: unknown; event?: unknown }[] {
    return logLines
      .map((line) => JSON.parse(line) as { level: number; msg?: unknown; event?: unknown })
      .filter(
        ({ msg, event }) =>
          msg !== 'incoming request' && msg !== 'request completed' && event !== 'link_parse',
      );
  }

  it.each<[string, Partial<SanitizeModule.ParsedFields>]>([
    ['store длиной 101', { store: `${MARKER}${'м'.repeat(101 - MARKER.length)}` }],
    ['imageUrl со схемой http:', { imageUrl: `http://img.shop.test/${MARKER}.jpg` }],
    ['title длиной 201', { title: `${MARKER}${'а'.repeat(201 - MARKER.length)}` }],
  ])(
    'S-1, R-4: sanitize вернул %s → 200 {"status":"failed"}, не 500; журнал и reportError пусты',
    async (_title, patch) => {
      sanitizeMock.mockImplementation((metadata, pageUrl) => ({
        ...actualSanitize(metadata, pageUrl),
        ...patch,
      }));

      const response = await guarded.app.inject({
        method: 'POST',
        url: PARSE_URL,
        headers: { origin: guarded.config.appUrl, cookie: guardedCookie },
        payload: { url: pages.url('/full', HOST) },
      });

      expect(sanitizeMock).toHaveBeenCalled();
      expectFailed(response);
      expect(response.body).not.toContain(MARKER);
      expect(reportError).not.toHaveBeenCalled();
      expect(unexpectedLogEntries()).toEqual([]);
      expect(logLines.join('')).not.toContain(MARKER);
    },
  );

  it('S-1 контроль: с настоящим sanitize тот же запрос → 200 success, журнал без записей вне запроса', async () => {
    const response = await guarded.app.inject({
      method: 'POST',
      url: PARSE_URL,
      headers: { origin: guarded.config.appUrl, cookie: guardedCookie },
      payload: { url: pages.url('/full', HOST) },
    });

    expect(expectResult(response)).toMatchObject({ status: 'success' });
    expect(unexpectedLogEntries()).toEqual([]);
  });
});

describe('F3 T110 W-6: запасной разбор', () => {
  it('FR-050, FR-054: buildApp передаёт pageReader; предел — на пользователя сессии', async () => {
    const read = vi.fn<PageReader['read']>(() =>
      Promise.resolve({
        title: 'Табурет',
        price: '145.00',
        currency: 'EUR',
        imageUrl: 'https://img.shop.test/a.jpg',
        fetched: true,
        usage: { inputTokens: 1_000, outputTokens: 50 },
      }),
    );
    const assisted = await createTestApp(
      {},
      { config: { linkParseAllowLoopback: true }, resolveHost, pageReader: { read } },
    );
    try {
      const parse = (session: string) =>
        assisted.app.inject({
          method: 'POST',
          url: PARSE_URL,
          headers: { cookie: session, origin: assisted.config.appUrl },
          payload: { url: `http://${HOST}:${closedPort}/item` },
        });
      const family = await createFamily(assisted);
      const other = await createFamily(assisted);

      const first = await sessionCookie(assisted, family.admin);
      const response = await parse(first);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ status: 'success', price: '145.00' });
      for (let index = 0; index < ASSISTS_PER_USER_PER_DAY; index += 1) await parse(first);
      expect(read).toHaveBeenCalledTimes(ASSISTS_PER_USER_PER_DAY);

      const second = await parse(await sessionCookie(assisted, other.admin));
      expect(second.json()).toMatchObject({ status: 'success' });
    } finally {
      await assisted.close();
    }
  });
});
