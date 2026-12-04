import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { session } from './db/schema/index.js';
import { createTestApp, type TestApp } from './test/app.js';
import { createFamily, resetDb, sessionCookie, type TestUser } from './test/factories.js';
import { expectEnvelope, setCookies, type TestResponse } from './test/http.js';

// S-21 (финальное ревью безопасности, T080): каждый ответ под `/api` несёт
// `Cache-Control: no-store`. Ответы содержат данные сессии (E-2), `Set-Cookie` продления (R-8)
// и одноразовые ссылки с токеном (E-6, E-5; R-3) — ни браузер, ни промежуточный кэш их
// не сохраняют (N-PRV-03, C14).

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const SESSION_TTL_MS = 30 * DAY_MS;
const IP = '203.0.113.40';
const LONG_ID = 'a'.repeat(300);
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
// Фиктивный пароль только для тестов (C14).
const PASSWORD = 'cache-control-password-01';

function expectNoStore(response: TestResponse) {
  expect(response.headers['cache-control']).toBe('no-store');
}

describe('S-21 Cache-Control: no-store на ответах /api', () => {
  let ctx: TestApp;
  let admin: TestUser;
  let cookie: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    ({ admin } = await createFamily(ctx, { admin: { password: PASSWORD } }));
    cookie = await sessionCookie(ctx, admin);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function get(url: string, headers: Record<string, string> = {}) {
    return ctx.app.inject({ method: 'GET', url, headers });
  }

  function post(url: string, headers: Record<string, string> = {}, payload?: object) {
    return ctx.app.inject({
      method: 'POST',
      url,
      headers: { origin: ctx.config.appUrl, ...headers },
      remoteAddress: IP,
      ...(payload === undefined ? {} : { payload }),
    });
  }

  it('S-21 E-2: GET /api/me с сессией → 200 и Cache-Control: no-store', async () => {
    const response = await get('/api/me', { cookie });

    expect(response.statusCode).toBe(200);
    expectNoStore(response);
  });

  it('S-21 E-2: GET /api/me без сессии → 401 UNAUTHENTICATED и Cache-Control: no-store', async () => {
    const response = await get('/api/me');

    expectEnvelope(response, 401, 'UNAUTHENTICATED');
    expectNoStore(response);
  });

  it('S-21 R-8: GET /api/me с продлением сессии (Set-Cookie) → Cache-Control: no-store', async () => {
    // Последнее продление — больше суток назад: ответ несёт `Set-Cookie` сессии.
    const at = Date.now() - DAY_MS - HOUR_MS;
    await ctx.db
      .update(session)
      .set({
        createdAt: new Date(at),
        updatedAt: new Date(at),
        expiresAt: new Date(at + SESSION_TTL_MS),
      })
      .where(eq(session.userId, admin.userId));

    const response = await get('/api/me', { cookie });

    expect(response.statusCode).toBe(200);
    expect(setCookies(response).some((line) => /session_token=[^;]/.test(line))).toBe(true);
    expectNoStore(response);
  });

  it('S-21 E-6: POST /api/invitations → 201 со ссылкой и Cache-Control: no-store', async () => {
    const response = await post('/api/invitations', { cookie });

    expect(response.statusCode).toBe(201);
    expect(response.json<{ url?: unknown }>().url).toEqual(expect.any(String));
    expectNoStore(response);
  });

  it('S-21 E-5: POST /api/family/members/:profileId/password-reset → 201 со ссылкой и Cache-Control: no-store', async () => {
    const response = await post(`/api/family/members/${admin.profileId}/password-reset`, {
      cookie,
    });

    expect(response.statusCode).toBe(201);
    expectNoStore(response);
  });

  it.each([
    ['с сессией', true],
    ['без сессии', false],
  ])('S-21 B-3: GET /api/auth/get-session %s → Cache-Control: no-store', async (_title, signed) => {
    const response = await get('/api/auth/get-session', signed ? { cookie } : {});

    expect(response.statusCode).toBe(200);
    expectNoStore(response);
  });

  it('S-21 B-1: POST /api/auth/sign-in/email → 200 с cookie сессии и Cache-Control: no-store', async () => {
    const response = await post(
      '/api/auth/sign-in/email',
      {},
      { email: admin.email, password: PASSWORD },
    );

    expect(response.statusCode).toBe(200);
    expectNoStore(response);
  });

  it.each([
    ['несуществующий путь', 'GET', '/api/no-such-route'],
    ['закрытый роут Better Auth', 'GET', '/api/auth/list-sessions'],
    ['несуществующее приглашение', 'DELETE', `/api/invitations/${UNKNOWN_ID}`],
  ] as const)('S-21: 404 NOT_FOUND (%s) → Cache-Control: no-store', async (_title, method, url) => {
    const response = await ctx.app.inject({
      method,
      url,
      headers: { cookie, origin: ctx.config.appUrl },
    });

    expectEnvelope(response, 404, 'NOT_FOUND');
    expectNoStore(response);
  });

  it('S-21: 403 ORIGIN_NOT_ALLOWED → Cache-Control: no-store', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/invitations',
      headers: { cookie, origin: 'https://evil.example.com' },
    });

    expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
    expectNoStore(response);
  });

  // Отказ маршрутизатора до выбора роута идёт мимо хуков (`frameworkErrors`).
  it('S-21: 400 VALIDATION_ERROR от маршрутизатора (параметр пути 300 символов) → Cache-Control: no-store', async () => {
    const response = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/invitations/${LONG_ID}`,
      headers: { cookie, origin: ctx.config.appUrl },
    });

    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expectNoStore(response);
  });

  it('S-21 E-0: GET /api/health → 200 и Cache-Control: no-store', async () => {
    const response = await get('/api/health');

    expect(response.statusCode).toBe(200);
    expectNoStore(response);
  });
});

// S-1 (ревью фазы 3, деплой): маршрутизатор (find-my-way) раскодирует путь до выбора роута,
// поэтому `/%61pi/me` попадает в роут `/api/me`. Решение по сырому `request.url` пропускало
// такие ответы без `no-store`. Правило после исправления: `no-store` — по умолчанию на всех
// ответах приложения; исключение — только статика web (plugins/static.ts, D1).
describe('S-1 Cache-Control: no-store при кодированном пути и вне /api', () => {
  let ctx: TestApp;
  let admin: TestUser;
  let cookie: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    ({ admin } = await createFamily(ctx, { admin: { password: PASSWORD } }));
    cookie = await sessionCookie(ctx, admin);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it('S-1, S-21 E-2: GET /%61pi/me с сессией → 200 и Cache-Control: no-store', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/%61pi/me', headers: { cookie } });

    expect(response.statusCode).toBe(200);
    expectNoStore(response);
  });

  it('S-1, S-21 E-2: GET /%61pi/me без сессии → 401 UNAUTHENTICATED и Cache-Control: no-store', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/%61pi/me' });

    expectEnvelope(response, 401, 'UNAUTHENTICATED');
    expectNoStore(response);
  });

  it('S-1, S-21 B-1: POST /%61pi/auth/sign-in/email → Cache-Control: no-store', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/%61pi/auth/sign-in/email',
      headers: { origin: ctx.config.appUrl },
      remoteAddress: IP,
      payload: { email: admin.email, password: PASSWORD },
    });

    expectNoStore(response);
  });

  it.each([
    ['GET', '/%61pi/unknown'],
    ['GET', '/'],
    ['GET', '/invitations'],
    ['POST', '/x'],
  ] as const)(
    'S-1: %s %s без роута (статика выключена) → 404 NOT_FOUND и Cache-Control: no-store',
    async (method, url) => {
      const response = await ctx.app.inject({
        method,
        url,
        headers: { origin: ctx.config.appUrl },
      });

      expectEnvelope(response, 404, 'NOT_FOUND');
      expectNoStore(response);
    },
  );
});
