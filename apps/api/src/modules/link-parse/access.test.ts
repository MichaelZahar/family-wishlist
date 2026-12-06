import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ResolveHost } from '../../outbound/safe-fetch.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { addMember, createFamily, resetDb, sessionCookie } from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { type LinkPages, startLinkPages } from '../../test/link-pages.js';

// F3 T034: доступ и лимиты W-6 (specs/004-link-parsing/research.md, R-2, R-3; spec.md FR-038…
// FR-040, FR-045, AC-8, AC-10 — US2 сценарии 4–5, Edge Cases; N-SEC-13; находки H-1, L-6).
// Порядок отказов: 403 ORIGIN_NOT_ALLOWED → 400 по телу → 429 → 401 → 403 FORBIDDEN → разбор.
// У каждого отказа нет DNS-запросов и запросов к странице (C19).
//
// Сети нет: страницы — `link-pages` на 127.0.0.1, DNS — подменённый `resolveHost`.
// Данные вымышленные (C14).

const PARSE_URL = '/api/wishes/parse';
const HOST = 'www.shop.test';
// Имя, DNS-запрос которого висит до освобождения тестом.
const HANG_HOST = 'hang.shop.test';
const LIMIT = 30;
const MAX_CONCURRENT = 16;
const FAILED_BODY = '{"status":"failed"}';
const IP = '203.0.113.60';

let pages: LinkPages;
let releaseHanging: (() => void)[] = [];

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
  return hostname === HOST
    ? Promise.resolve(['127.0.0.1'])
    : Promise.reject(Object.assign(new Error('queryA ENOTFOUND'), { code: 'ENOTFOUND' }));
});

function newApp(): Promise<TestApp> {
  return createTestApp({}, { config: { linkParseAllowLoopback: true }, resolveHost });
}

type SendOptions = {
  cookie?: string;
  // `undefined` — Origin приложения, `null` — без заголовка.
  origin?: string | null;
  ip?: string;
  payload?: Record<string, unknown>;
};

function send(ctx: TestApp, options: SendOptions = {}): Promise<TestResponse> {
  const headers: Record<string, string> = {};
  const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;
  if (origin !== null) headers.origin = origin;
  if (options.cookie) headers.cookie = options.cookie;

  return ctx.app.inject({
    method: 'POST',
    url: PARSE_URL,
    headers,
    remoteAddress: options.ip ?? IP,
    payload: options.payload ?? { url: pages.url('/full', HOST) },
  });
}

beforeAll(async () => {
  pages = await startLinkPages();
});

afterAll(async () => {
  await pages.close();
});

beforeEach(() => {
  pages.reset();
  resolveHost.mockClear();
  releaseHanging = [];
});

afterEach(() => {
  for (const release of releaseHanging) release();
});

function expectNoOutbound() {
  expect(pages.requests).toHaveLength(0);
  expect(resolveHost).not.toHaveBeenCalled();
}

describe('F3 T034 W-6 R-2, N-SEC-13, AC-10: порядок отказов, внешних запросов нет', () => {
  let ctx: TestApp;
  let cookie: string;

  beforeAll(async () => {
    ctx = await newApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    const { admin } = await createFamily(ctx);
    cookie = await sessionCookie(ctx, admin);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it('R-2 контроль: с сессией и Origin приложения → 200 success, страница загружена', async () => {
    const response = await send(ctx, { cookie });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ status: string }>().status).toBe('success');
    expect(pages.count('/full')).toBe(1);
  });

  it.each([
    ['без Origin', null],
    ['с чужим Origin', 'https://evil.example.test'],
  ])('N-SEC-13: %s → 403 ORIGIN_NOT_ALLOWED, внешних запросов нет', async (_title, origin) => {
    const response = await send(ctx, { cookie, origin });

    expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
    expectNoOutbound();
  });

  it('R-2: без Origin и без сессии → 403 ORIGIN_NOT_ALLOWED, а не 401', async () => {
    expectEnvelope(await send(ctx, { origin: null }), 403, 'ORIGIN_NOT_ALLOWED');
    expectNoOutbound();
  });

  it('R-2: невалидное тело без сессии → 400 VALIDATION_ERROR, а не 401', async () => {
    const response = await send(ctx, { payload: { url: 'ftp://example.test' } });

    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expectNoOutbound();
  });

  it('AC-10, FR-039: без сессии → 401 UNAUTHENTICATED, внешних запросов нет', async () => {
    const response = await send(ctx);

    expectEnvelope(response, 401, 'UNAUTHENTICATED');
    expectNoOutbound();
  });

  it('AC-10: cookie несуществующей сессии → 401 UNAUTHENTICATED, внешних запросов нет', async () => {
    const response = await send(ctx, { cookie: 'better-auth.session_token=fake-session-0000' });

    expectEnvelope(response, 401, 'UNAUTHENTICATED');
    expectNoOutbound();
  });

  it('FR-038: member семьи разбирает ссылку → 200', async () => {
    const { family } = await createFamily(ctx);
    const member = await addMember(ctx, family);

    const response = await send(ctx, { cookie: await sessionCookie(ctx, member) });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ status: string }>().status).toBe('success');
  });
});

describe('F3 T034 W-6 AC-8, R-3, FR-040: лимит 30 / мин на пользователя', () => {
  let ctx: TestApp;

  // Счётчики лимита живут в экземпляре приложения: у каждого теста — своё приложение.
  beforeEach(async () => {
    ctx = await newApp();
    await resetDb(ctx.db);
  });

  afterEach(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function parseTimes(cookie: string, times: number, from = 1) {
    for (let attempt = from; attempt < from + times; attempt += 1) {
      const response = await send(ctx, { cookie });

      expect(response.statusCode, `разбор № ${attempt}`).toBe(200);
    }
  }

  function expectRateLimited(response: TestResponse) {
    expectEnvelope(response, 429, 'RATE_LIMITED');
    const retryAfter = Number(response.headers['retry-after']);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);
  }

  it('AC-8: 30 разборов → 200, 31-й → 429 RATE_LIMITED с Retry-After; страница получила 30 запросов', async () => {
    const { admin } = await createFamily(ctx);
    const cookie = await sessionCookie(ctx, admin);

    await parseTimes(cookie, LIMIT);
    pages.reset();
    resolveHost.mockClear();

    expectRateLimited(await send(ctx, { cookie }));
    expectNoOutbound();
  });

  it('AC-8: сервер страниц получил ровно 30 запросов за 31 разбор', async () => {
    const { admin } = await createFamily(ctx);
    const cookie = await sessionCookie(ctx, admin);

    await parseTimes(cookie, LIMIT);
    await send(ctx, { cookie });

    expect(pages.count('/full')).toBe(LIMIT);
  });

  it('R-3: ответ 400 счётчик не увеличивает', async () => {
    const { admin } = await createFamily(ctx);
    const cookie = await sessionCookie(ctx, admin);

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expectEnvelope(await send(ctx, { cookie, payload: { url: '' } }), 400, 'VALIDATION_ERROR');
    }
    await parseTimes(cookie, LIMIT);

    expectRateLimited(await send(ctx, { cookie }));
  });

  it('R-3: ответ 401 счётчик увеличивает — ключ без сессии — адрес клиента', async () => {
    for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
      expectEnvelope(await send(ctx, { ip: IP }), 401, 'UNAUTHENTICATED');
    }

    expectRateLimited(await send(ctx, { ip: IP }));
    // Другой адрес без сессии — свой счётчик.
    expectEnvelope(await send(ctx, { ip: '203.0.113.61' }), 401, 'UNAUTHENTICATED');
    expectNoOutbound();
  });

  it('Edge Cases, R-3: две сессии одного пользователя делят счётчик; другой пользователь — нет', async () => {
    const { family, admin } = await createFamily(ctx);
    const first = await sessionCookie(ctx, admin);
    const second = await sessionCookie(ctx, admin);
    const member = await addMember(ctx, family);

    await parseTimes(first, LIMIT / 2);
    await parseTimes(second, LIMIT / 2, LIMIT / 2 + 1);

    expectRateLimited(await send(ctx, { cookie: first }));
    expectRateLimited(await send(ctx, { cookie: second }));
    // Ключ — пользователь, не адрес: тот же пользователь с другого адреса — тоже 429.
    expectRateLimited(await send(ctx, { cookie: first, ip: '203.0.113.62' }));
    expect((await send(ctx, { cookie: await sessionCookie(ctx, member) })).statusCode).toBe(200);
  });

  it('R-3: лимит W-6 не пересекается с лимитами E-5 и E-7 F1', async () => {
    const { family, admin } = await createFamily(ctx);
    const member = await addMember(ctx, family);
    const cookie = await sessionCookie(ctx, admin);

    await parseTimes(cookie, LIMIT);
    expectRateLimited(await send(ctx, { cookie }));

    const invitation = await ctx.app.inject({
      method: 'POST',
      url: '/api/invitations',
      headers: { cookie, origin: ctx.config.appUrl },
      remoteAddress: IP,
    });
    const reset = await ctx.app.inject({
      method: 'POST',
      url: `/api/family/members/${member.profileId}/password-reset`,
      headers: { cookie, origin: ctx.config.appUrl },
      remoteAddress: IP,
    });

    expect(invitation.statusCode).toBe(201);
    expect(reset.statusCode).toBe(201);
  });

  it('R-3: исчерпанный лимит E-7 не мешает разбору', async () => {
    const { admin } = await createFamily(ctx);
    const cookie = await sessionCookie(ctx, admin);

    for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
      const created = await ctx.app.inject({
        method: 'POST',
        url: '/api/invitations',
        headers: { cookie, origin: ctx.config.appUrl },
        remoteAddress: IP,
      });
      expect(created.statusCode, `приглашение № ${attempt}`).toBe(201);
    }

    const response = await send(ctx, { cookie });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ status: string }>().status).toBe('success');
  });
});

describe('F3 T034 W-6 FR-045, H-1, L-6: предел одновременных разборов', () => {
  let ctx: TestApp;

  beforeEach(async () => {
    ctx = await newApp();
    await resetDb(ctx.db);
  });

  afterEach(async () => {
    for (const release of releaseHanging) release();
    releaseHanging = [];
    await resetDb(ctx.db);
    await ctx.close();
  });

  it(
    'FR-045: 16 висящих разборов — 17-й сразу {"status":"failed"} без DNS и запроса к странице',
    { timeout: 20_000 },
    async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);

      const hanging = Array.from({ length: MAX_CONCURRENT }, () =>
        send(ctx, { cookie, payload: { url: pages.url('/full', HANG_HOST) } }),
      );
      await vi.waitFor(() => {
        expect(resolveHost).toHaveBeenCalledTimes(MAX_CONCURRENT);
      });
      expect(pages.requests).toHaveLength(0);

      const started = performance.now();
      const over = await send(ctx, { cookie });
      const elapsed = performance.now() - started;

      expect(over.statusCode).toBe(200);
      expect(over.body).toBe(FAILED_BODY);
      expect(elapsed).toBeLessThan(1_000);
      // Ни DNS-запроса имени 17-го разбора, ни запроса к странице.
      expect(resolveHost).toHaveBeenCalledTimes(MAX_CONCURRENT);
      expect(resolveHost).not.toHaveBeenCalledWith(HOST, expect.anything());
      expect(pages.requests).toHaveLength(0);

      for (const release of releaseHanging) release();
      releaseHanging = [];
      for (const response of await Promise.all(hanging)) {
        expect(response.statusCode).toBe(200);
      }

      // Места освободились: следующий разбор выполняется.
      const after = await send(ctx, { cookie });
      expect(after.json<{ status: string }>().status).toBe('success');
      expect(resolveHost).toHaveBeenCalledWith(HOST, expect.anything());
    },
  );
});
