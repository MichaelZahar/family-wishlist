import { errorEnvelopeSchema, type ErrorEnvelope } from '@family-wishlist/shared';
import { betterAuth } from 'better-auth';
import { count, eq } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  account,
  invitation,
  member,
  organization,
  profile,
  session,
  user,
  verification,
} from '../db/schema/index.js';
import { registerErrorHandling } from '../plugins/errors.js';
import { registerOriginCheck } from '../plugins/origin-check.js';
import { registerRateLimit } from '../plugins/rate-limit.js';
import {
  addMember,
  createFamily,
  createTestContext,
  resetDb,
  sessionCookie,
  type TestContext,
} from '../test/factories.js';
import type { Auth } from './auth.js';
import { registerAuthHandler } from './handler.js';

// T020. Источник: specs/001-auth-family/research.md R-5 (наружу — только четыре роута Better Auth),
// R-7 (лимит входа), R-9 (проверка Origin); contracts/api.md, «Роуты Better Auth» B-1…B-4 и
// «Общие правила»; FR-003, FR-019, FR-033. Подробные сценарии входа — T037.

const IP_A = '203.0.113.10';
const IP_B = '203.0.113.20';
// Фиктивные значения только для тестов (C14).
const WRONG_PASSWORD = 'handler-wrong-password-01';
const NEW_PASSWORD = 'handler-new-password-01';
const FAKE_RESET_TOKEN = 'handler-fake-reset-token';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

type InjectOptions = {
  body?: unknown;
  cookie?: string;
  origin?: string | null;
  ip?: string;
};

type TestResponse = Awaited<ReturnType<FastifyInstance['inject']>>;

describe('T020 роут /api/auth/*', () => {
  let ctx: TestContext;
  const apps: FastifyInstance[] = [];

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Приложение с настоящим Better Auth; `handler` считает запросы, дошедшие до auth.handler.
  async function buildTestApp() {
    const handler = vi.fn((request: Request) => ctx.auth.handler(request));
    const app = await buildAppWith({ ...ctx.auth, handler });

    return { app, handler };
  }

  async function buildAppWith(auth: Auth) {
    const app = Fastify();
    apps.push(app);
    registerErrorHandling(app);
    registerOriginCheck(app, { appUrl: ctx.config.appUrl });
    await registerRateLimit(app);
    registerAuthHandler(app, { auth });

    return app;
  }

  // По умолчанию запрос идёт с Origin приложения; `origin: null` — без заголовка.
  function send(app: FastifyInstance, method: Method, url: string, options: InjectOptions = {}) {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return app.inject({
      method,
      url,
      headers,
      remoteAddress: options.ip ?? IP_A,
      ...(options.body === undefined ? {} : { payload: options.body as object }),
    });
  }

  function setCookies(response: TestResponse): string[] {
    const value = response.headers['set-cookie'];

    if (value === undefined) return [];
    return Array.isArray(value) ? value : [String(value)];
  }

  function cookieOf(response: TestResponse): string {
    return setCookies(response)
      .map((line) => line.split(';')[0])
      .join('; ');
  }

  function signIn(app: FastifyInstance, email: string, password: string, ip = IP_A) {
    return send(app, 'POST', '/api/auth/sign-in/email', { body: { email, password }, ip });
  }

  function expectEnvelope(response: TestResponse, status: number, code: string) {
    const body = response.json<ErrorEnvelope>();

    expect(response.statusCode).toBe(status);
    expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
    expect(Object.keys(body)).toEqual(['error']);
    expect(body.error.code).toBe(code);
  }

  async function rowCounts(): Promise<Record<string, number>> {
    const tables = {
      user,
      account,
      session,
      organization,
      member,
      invitation,
      verification,
      profile,
    };
    const result: Record<string, number> = {};

    for (const [name, table] of Object.entries(tables)) {
      const [row] = await ctx.db.select({ value: count() }).from(table);
      result[name] = row?.value ?? -1;
    }

    return result;
  }

  describe('разрешённые роуты доходят до Better Auth (R-5)', () => {
    it('T020 B-1: POST /api/auth/sign-in/email с верными данными → 200 и Set-Cookie сессии', async () => {
      const { admin } = await createFamily(ctx);
      const { app, handler } = await buildTestApp();

      const response = await signIn(app, admin.email, admin.password);
      const sessions = await ctx.db.select().from(session).where(eq(session.userId, admin.userId));

      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('application/json');
      expect(response.json<{ user: { id: string } }>().user.id).toBe(admin.userId);
      expect(setCookies(response).some((line) => line.includes('session_token='))).toBe(true);
      expect(sessions).toHaveLength(1);
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('T020 B-1: неверный пароль → ответ Better Auth как есть: 401 { code: INVALID_EMAIL_OR_PASSWORD }, без cookie', async () => {
      const { admin } = await createFamily(ctx);
      const { app, handler } = await buildTestApp();

      const response = await signIn(app, admin.email, WRONG_PASSWORD);
      const body = response.json<{ code?: unknown; error?: unknown }>();

      expect(response.statusCode).toBe(401);
      // Формат Better Auth, не конверт собственных роутов (contracts/api.md, «Общие правила»).
      expect(body.code).toBe('INVALID_EMAIL_OR_PASSWORD');
      expect(body.error).toBeUndefined();
      expect(setCookies(response)).toEqual([]);
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('T020 B-3: GET /api/auth/get-session с cookie входа → данные сессии участника', async () => {
      const { admin } = await createFamily(ctx);
      const { app, handler } = await buildTestApp();
      const cookie = cookieOf(await signIn(app, admin.email, admin.password));

      // GET не требует Origin (R-9).
      const response = await send(app, 'GET', '/api/auth/get-session', { cookie, origin: null });
      const body = response.json<{ user: { id: string }; session: { userId: string } }>();

      expect(response.statusCode).toBe(200);
      expect(body.user.id).toBe(admin.userId);
      expect(body.session.userId).toBe(admin.userId);
      expect(handler).toHaveBeenCalledTimes(2);
    });

    it('T020 B-3: GET /api/auth/get-session без cookie → 200 и null', async () => {
      const { app, handler } = await buildTestApp();

      const response = await send(app, 'GET', '/api/auth/get-session', { origin: null });

      expect(response.statusCode).toBe(200);
      expect(response.json<unknown>()).toBeNull();
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('T020 B-3: cookie сессии, созданной вне роута, принимается', async () => {
      const { family, admin } = await createFamily(ctx);
      const member = await addMember(ctx, family);
      const cookie = await sessionCookie(ctx, member);
      const { app } = await buildTestApp();

      const response = await send(app, 'GET', '/api/auth/get-session', { cookie });

      expect(response.json<{ user: { id: string } }>().user.id).toBe(member.userId);
      expect(response.body).not.toContain(admin.userId);
    });

    it('T020 B-2, FR-016: POST /api/auth/sign-out → 200, cookie очищена, сессия недействительна', async () => {
      const { admin } = await createFamily(ctx);
      const { app, handler } = await buildTestApp();
      const cookie = cookieOf(await signIn(app, admin.email, admin.password));

      const response = await send(app, 'POST', '/api/auth/sign-out', { cookie });
      const after = await send(app, 'GET', '/api/auth/get-session', { cookie });
      const sessions = await ctx.db.select().from(session).where(eq(session.userId, admin.userId));
      const cleared = setCookies(response).find((line) => line.includes('session_token='));

      expect(response.statusCode).toBe(200);
      expect(cleared).toMatch(/session_token=;/);
      expect(cleared).toMatch(/Max-Age=0/i);
      expect(after.statusCode).toBe(200);
      expect(after.json<unknown>()).toBeNull();
      expect(sessions).toHaveLength(0);
      expect(handler).toHaveBeenCalledTimes(3);
    });

    it('T020 B-2: POST /api/auth/sign-out без тела и без Content-Type доходит до Better Auth', async () => {
      const { app, handler } = await buildTestApp();

      const response = await send(app, 'POST', '/api/auth/sign-out');

      expect(response.statusCode).toBe(200);
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('T020 B-4: POST /api/auth/reset-password с неверным токеном → 400 { code: INVALID_TOKEN } в формате Better Auth', async () => {
      const { admin } = await createFamily(ctx);
      const { app, handler } = await buildTestApp();

      const response = await send(app, 'POST', '/api/auth/reset-password', {
        body: { token: FAKE_RESET_TOKEN, newPassword: NEW_PASSWORD },
      });
      const body = response.json<{ code?: unknown; error?: unknown }>();
      const stillValid = await signIn(app, admin.email, admin.password);

      expect(response.statusCode).toBe(400);
      expect(body.code).toBe('INVALID_TOKEN');
      expect(body.error).toBeUndefined();
      expect(handler).toHaveBeenCalled();
      // Пароль не изменился.
      expect(stillValid.statusCode).toBe(200);
    });
  });

  describe('запрос и ответ передаются без искажений', () => {
    function buildFakeAuth(respond: () => Response) {
      const seen: Request[] = [];
      const bodies: string[] = [];
      const handler = vi.fn(async (request: Request) => {
        seen.push(request);
        bodies.push(await request.clone().text());
        return respond();
      });

      return { auth: { handler } as unknown as Auth, handler, seen, bodies };
    }

    it('T020 B-1: в auth.handler приходит Request с тем же методом, путём, телом, Cookie и Origin', async () => {
      const fake = buildFakeAuth(() => Response.json({ ok: true }));
      const app = await buildAppWith(fake.auth);
      const payload = { email: 'anna@example.test', password: WRONG_PASSWORD };

      const response = await send(app, 'POST', '/api/auth/sign-in/email', {
        body: payload,
        cookie: 'fw-test-cookie=fw-test-value',
      });
      const [request] = fake.seen;

      expect(response.statusCode).toBe(200);
      expect(fake.handler).toHaveBeenCalledTimes(1);
      expect(request!.method).toBe('POST');
      expect(new URL(request!.url).pathname).toBe('/api/auth/sign-in/email');
      expect(request!.headers.get('cookie')).toBe('fw-test-cookie=fw-test-value');
      expect(request!.headers.get('origin')).toBe(ctx.config.appUrl);
      expect(request!.headers.get('content-type')).toContain('application/json');
      expect(JSON.parse(fake.bodies[0]!)).toEqual(payload);
    });

    it('T020 B-3: GET передаётся без тела; query-строка разрешённого пути сохраняется', async () => {
      const fake = buildFakeAuth(() => Response.json(null));
      const app = await buildAppWith(fake.auth);

      const response = await send(app, 'GET', '/api/auth/get-session?disableRefresh=true', {
        origin: null,
      });
      const [request] = fake.seen;
      const url = new URL(request!.url);

      expect(response.statusCode).toBe(200);
      expect(request!.method).toBe('GET');
      expect(url.pathname).toBe('/api/auth/get-session');
      expect(url.searchParams.get('disableRefresh')).toBe('true');
      expect(fake.bodies[0]).toBe('');
    });

    // S-9 (ревью US1): Better Auth читает часть параметров и из query (`ctx.body.token ||
    // ctx.query?.token` в /reset-password). Query-строка адреса попадает в логи доступа и
    // Referer, поэтому на POST-роутах она до auth.handler не доходит (R-5, C14).
    it.each([
      ['/api/auth/reset-password?token=handler-fake-reset-token', '/api/auth/reset-password'],
      ['/api/auth/reset-password?token=a&callbackURL=/x', '/api/auth/reset-password'],
      ['/api/auth/sign-in/email?x=1', '/api/auth/sign-in/email'],
      ['/api/auth/sign-in/email?callbackURL=https://evil.example.com', '/api/auth/sign-in/email'],
      ['/api/auth/sign-out?x=1', '/api/auth/sign-out'],
    ])('S-9 R-5: POST %s — URL внутреннего Request без query-строки', async (url, expectedPath) => {
      const fake = buildFakeAuth(() => Response.json({ ok: true }));
      const app = await buildAppWith(fake.auth);
      const payload = { email: 'anna@example.test', password: WRONG_PASSWORD };

      const response = await send(app, 'POST', url, { body: payload });
      const [request] = fake.seen;
      const internal = new URL(request!.url);

      expect(response.statusCode).toBe(200);
      expect(fake.handler).toHaveBeenCalledTimes(1);
      expect(internal.pathname).toBe(expectedPath);
      expect(internal.search).toBe('');
      expect(request!.url).not.toContain('?');
      // Тело передаётся как прежде.
      expect(JSON.parse(fake.bodies[0]!)).toEqual(payload);
    });

    it('S-9 R-5, FR-022: токен сброса из query-строки не принимается — 400 INVALID_TOKEN, пароль прежний; тот же токен в теле работает', async () => {
      const { admin } = await createFamily(ctx);
      let issued: string | undefined;
      // Экземпляр с теми же опциями плюс sendResetPassword (R-6): колбэк только запоминает токен.
      const auth = betterAuth({
        ...ctx.auth.options,
        emailAndPassword: {
          ...ctx.auth.options.emailAndPassword,
          sendResetPassword: ({ token }) => {
            issued = token;

            return Promise.resolve();
          },
        },
      });
      const app = await buildAppWith(auth);

      await auth.api.requestPasswordReset({ body: { email: admin.email } });
      expect(issued).toBeDefined();

      const viaQuery = await send(app, 'POST', `/api/auth/reset-password?token=${issued!}`, {
        body: { newPassword: NEW_PASSWORD },
      });

      expect(viaQuery.statusCode).toBe(400);
      expect(viaQuery.json<{ code?: unknown }>().code).toBe('INVALID_TOKEN');
      expect((await signIn(app, admin.email, NEW_PASSWORD, IP_B)).statusCode).toBe(401);
      expect((await signIn(app, admin.email, admin.password, IP_B)).statusCode).toBe(200);

      // Токен не израсходован: в теле запроса он действует.
      const viaBody = await send(app, 'POST', '/api/auth/reset-password', {
        body: { token: issued, newPassword: NEW_PASSWORD },
      });

      expect(viaBody.statusCode).toBe(200);
    });

    it('S-9 B-3: GET /api/auth/get-session — query-строка по-прежнему передаётся целиком', async () => {
      const fake = buildFakeAuth(() => Response.json(null));
      const app = await buildAppWith(fake.auth);

      await send(app, 'GET', '/api/auth/get-session?disableRefresh=true&disableCookieCache=true', {
        origin: null,
      });
      const internal = new URL(fake.seen[0]!.url);

      expect(internal.pathname).toBe('/api/auth/get-session');
      expect(internal.search).toBe('?disableRefresh=true&disableCookieCache=true');
    });

    it('T020: статус, тело и Content-Type ответа Better Auth доходят до клиента', async () => {
      const fake = buildFakeAuth(() =>
        Response.json({ code: 'SOME_BETTER_AUTH_CODE', message: 'text' }, { status: 422 }),
      );
      const app = await buildAppWith(fake.auth);

      const response = await send(app, 'POST', '/api/auth/reset-password', {
        body: { token: FAKE_RESET_TOKEN, newPassword: NEW_PASSWORD },
      });

      expect(response.statusCode).toBe(422);
      expect(response.headers['content-type']).toContain('application/json');
      expect(response.json<unknown>()).toEqual({ code: 'SOME_BETTER_AUTH_CODE', message: 'text' });
    });

    it('T020 B-1, B-2: несколько Set-Cookie доходят до клиента отдельными заголовками, без склейки', async () => {
      // Запятая в Expires ломает разбор склеенного заголовка.
      const first =
        'fw-test-a=value-a; Max-Age=2592000; Expires=Mon, 14 Dec 2026 10:00:00 GMT; Path=/; HttpOnly; SameSite=Lax';
      const second = 'fw-test-b=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/';
      const third = 'fw-test-c=value-c; Path=/; HttpOnly';
      const fake = buildFakeAuth(() => {
        const headers = new Headers({ 'content-type': 'application/json' });
        headers.append('set-cookie', first);
        headers.append('set-cookie', second);
        headers.append('set-cookie', third);
        return new Response('{"ok":true}', { status: 200, headers });
      });
      const app = await buildAppWith(fake.auth);

      const response = await send(app, 'POST', '/api/auth/sign-out');

      expect(response.statusCode).toBe(200);
      expect(response.headers['set-cookie']).toEqual([first, second, third]);
      expect(response.cookies.map((cookie) => cookie.name)).toEqual([
        'fw-test-a',
        'fw-test-b',
        'fw-test-c',
      ]);
    });

    it('T020 B-2: Set-Cookie настоящего sign-out совпадают с ответом auth.handler построчно', async () => {
      const { admin } = await createFamily(ctx);
      const direct: string[][] = [];
      const handler = vi.fn(async (request: Request) => {
        const result = await ctx.auth.handler(request);
        direct.push(result.headers.getSetCookie());
        return result;
      });
      const app = await buildAppWith({ ...ctx.auth, handler });
      const cookie = cookieOf(await signIn(app, admin.email, admin.password));

      const response = await send(app, 'POST', '/api/auth/sign-out', { cookie });

      expect(direct).toHaveLength(2);
      expect(direct[1]!.length).toBeGreaterThan(0);
      expect(setCookies(response)).toEqual(direct[1]);
    });
  });

  describe('закрытые роуты → 404 NOT_FOUND в конверте (R-5)', () => {
    const CLOSED: [Method, string, unknown][] = [
      [
        'POST',
        '/sign-up/email',
        { email: 'intruder@example.test', password: NEW_PASSWORD, name: 'Чужой' },
      ],
      ['POST', '/request-password-reset', { email: 'user-reset@example.test' }],
      ['POST', '/organization/create', { name: 'Чужая семья', slug: 'intruder-family' }],
      ['POST', '/organization/invite-member', { email: 'invitee@example.test', role: 'member' }],
      ['POST', '/organization/set-active', { organizationId: null }],
      ['POST', '/change-password', { currentPassword: 'x', newPassword: NEW_PASSWORD }],
      ['POST', '/update-user', { name: 'Подмена' }],
      ['POST', '/delete-user', {}],
      ['GET', '/list-sessions', undefined],
      // Прочие эндпоинты Better Auth и плагина organization.
      ['POST', '/revoke-sessions', {}],
      ['POST', '/revoke-other-sessions', {}],
      ['POST', '/change-email', { newEmail: 'changed@example.test' }],
      ['POST', '/organization/update', { data: { name: 'Подмена' } }],
      ['POST', '/organization/delete', { organizationId: 'x' }],
      ['POST', '/organization/remove-member', { memberIdOrEmail: 'x' }],
      ['POST', '/organization/update-member-role', { memberId: 'x', role: 'admin' }],
      ['POST', '/organization/leave', { organizationId: 'x' }],
      ['GET', '/organization/list', undefined],
      ['GET', '/organization/get-full-organization', undefined],
      ['GET', '/organization/list-members', undefined],
      ['GET', '/reset-password/some-token', undefined],
      ['GET', '/ok', undefined],
      ['GET', '/error', undefined],
      ['GET', '', undefined],
      ['GET', '/', undefined],
      // Разрешённые пути с другим методом.
      ['GET', '/sign-in/email', undefined],
      ['PUT', '/sign-in/email', { email: 'user-reset@example.test', password: NEW_PASSWORD }],
      ['GET', '/sign-out', undefined],
      ['DELETE', '/sign-out', undefined],
      ['POST', '/get-session', {}],
      ['DELETE', '/get-session', undefined],
      ['GET', '/reset-password', undefined],
      ['PATCH', '/reset-password', { token: FAKE_RESET_TOKEN, newPassword: NEW_PASSWORD }],
    ];

    it.each(CLOSED)(
      'T020 R-5, FR-003: %s /api/auth%s с сессией admin → 404, до auth.handler не доходит, в БД ничего не меняется',
      async (method, path, body) => {
        const { admin } = await createFamily(ctx, { admin: { email: 'user-reset@example.test' } });
        const cookie = await sessionCookie(ctx, admin);
        const { app, handler } = await buildTestApp();
        const before = await rowCounts();

        const response = await send(app, method, `/api/auth${path}`, { body, cookie });

        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(setCookies(response)).toEqual([]);
        expect(handler).not.toHaveBeenCalled();
        expect(await rowCounts()).toEqual(before);
      },
    );

    // contracts/api.md, «Роуты Better Auth», «Сопоставление с разрешённым списком»: B-3 открыт
    // только для GET. Тот же путь с GET подтверждает, что отказ вызван методом.
    it.each([
      ['без cookie', false],
      ['с cookie сессии admin', true],
    ])(
      'R-5, R-20, B-3: HEAD /api/auth/get-session %s → 404 NOT_FOUND в конверте, до auth.handler не доходит',
      async (_title, withSession) => {
        const { admin } = await createFamily(ctx);
        const cookie = withSession ? await sessionCookie(ctx, admin) : undefined;
        const { app, handler } = await buildTestApp();
        const before = await rowCounts();

        const response = await app.inject({
          method: 'HEAD',
          url: '/api/auth/get-session',
          headers: cookie ? { cookie } : {},
          remoteAddress: IP_A,
        });

        // `inject` отдаёт тело и для HEAD: конверт проверяется целиком.
        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(response.headers['content-type']).toContain('application/json');
        expect(setCookies(response)).toEqual([]);
        expect(handler).not.toHaveBeenCalled();
        expect(await rowCounts()).toEqual(before);
        expect(response.body).not.toContain(admin.userId);

        // GET того же пути открыт.
        const viaGet = await send(app, 'GET', '/api/auth/get-session', { cookie, origin: null });

        expect(viaGet.statusCode).toBe(200);
        expect(handler).toHaveBeenCalledTimes(1);
      },
    );

    it('T020 R-5, FR-003: POST /api/auth/sign-up/email без сессии → 404, аккаунт не создан', async () => {
      const { app, handler } = await buildTestApp();

      const response = await send(app, 'POST', '/api/auth/sign-up/email', {
        body: { email: 'intruder@example.test', password: NEW_PASSWORD, name: 'Чужой' },
      });
      const users = await ctx.db.select().from(user);

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(handler).not.toHaveBeenCalled();
      expect(users).toHaveLength(0);
    });

    it('T020 R-5: закрытый роут не меняет имя, пароль и активную семью участника', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const { app } = await buildTestApp();

      await send(app, 'POST', '/api/auth/update-user', { body: { name: 'Подмена' }, cookie });
      await send(app, 'POST', '/api/auth/change-password', {
        body: { currentPassword: admin.password, newPassword: NEW_PASSWORD },
        cookie,
      });
      await send(app, 'POST', '/api/auth/organization/set-active', {
        body: { organizationId: null },
        cookie,
      });

      const [row] = await ctx.db.select().from(user).where(eq(user.id, admin.userId));
      const current = await ctx.auth.api.getSession({ headers: new Headers({ cookie }) });

      expect(row!.name).toBe(admin.displayName);
      expect(current?.session.activeOrganizationId).toBe(family.id);
      expect((await signIn(app, admin.email, NEW_PASSWORD)).statusCode).toBe(401);
      expect((await signIn(app, admin.email, admin.password)).statusCode).toBe(200);
    });
  });

  describe('варианты обхода не открывают закрытые роуты (R-5)', () => {
    const SIGN_UP_BODY = { email: 'intruder@example.test', password: NEW_PASSWORD, name: 'Чужой' };
    const BYPASS: [Method, string][] = [
      // Двойной слэш.
      ['POST', '/api/auth//sign-up/email'],
      ['POST', '/api//auth/sign-up/email'],
      ['POST', '/api/auth/sign-up//email'],
      // Завершающий слэш.
      ['POST', '/api/auth/sign-up/email/'],
      ['POST', '/api/auth/organization/create/'],
      // Регистр.
      ['POST', '/api/auth/SIGN-UP/EMAIL'],
      ['POST', '/api/auth/Sign-Up/Email'],
      ['POST', '/API/AUTH/sign-up/email'],
      // Процентное кодирование и точечные сегменты.
      ['POST', '/api/auth/sign-up/%65mail'],
      ['POST', '/api/auth/sign-up%2Femail'],
      ['POST', '/api/auth/%2e/sign-up/email'],
      ['POST', '/api/auth/./sign-up/email'],
      ['POST', '/api/auth/sign-in/email/../../sign-up/email'],
      ['POST', '/api/auth/sign-in/email/%2e%2e/%2e%2e/sign-up/email'],
      ['POST', '/api/auth/sign-in/email/..%2f..%2fsign-up/email'],
      ['POST', '/api/auth/sign-in/%2e%2e/sign-up/email'],
      ['POST', '/api/auth/sign-in/email%2f..%2f..%2fsign-up%2femail'],
      // Query-строка, фрагмент, параметры пути.
      ['POST', '/api/auth/sign-up/email?path=/sign-in/email'],
      ['POST', '/api/auth/sign-up/email?/api/auth/sign-in/email'],
      ['POST', '/api/auth/sign-up/email#/sign-in/email'],
      ['POST', '/api/auth/sign-up/email;/sign-in/email'],
      ['POST', '/api/auth/sign-in/email;/../../sign-up/email'],
      ['POST', '/api/auth/sign-in/email/sign-up/email'],
      ['POST', '/api/auth/sign-in/email%00/sign-up/email'],
    ];

    it.each(BYPASS)(
      'T020 R-5, FR-003: %s %s → 404, до auth.handler не доходит, аккаунт не создан',
      async (method, url) => {
        const { app, handler } = await buildTestApp();

        const response = await send(app, method, url, { body: SIGN_UP_BODY });
        const users = await ctx.db.select().from(user);

        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(handler).not.toHaveBeenCalled();
        expect(users).toHaveLength(0);
      },
    );

    // contracts/api.md, «Роуты Better Auth», «Сопоставление с разрешённым списком»: метод и путь
    // сравниваются точно, с учётом регистра; вариант разрешённого пути закрыт.
    const VARIANT_EMAIL = 'variant@example.test';
    const VARIANT_PASSWORD = 'variant-password-01';
    const SIGN_IN_BODY = { email: VARIANT_EMAIL, password: VARIANT_PASSWORD };
    const RESET_BODY = { token: FAKE_RESET_TOKEN, newPassword: NEW_PASSWORD };
    const ALLOWED_VARIANTS: [Method, string, unknown][] = [
      // B-2.
      ['POST', '/api/auth/sign-out/', undefined],
      ['POST', '/api/auth/Sign-Out', undefined],
      ['POST', '/api/auth/SIGN-OUT', undefined],
      ['POST', '/api/auth//sign-out', undefined],
      // B-1.
      ['POST', '/api/auth/sign-in/email/', SIGN_IN_BODY],
      ['POST', '/api/auth/Sign-In/Email', SIGN_IN_BODY],
      ['POST', '/api/auth//sign-in/email', SIGN_IN_BODY],
      ['POST', '/api/auth/sign-in//email', SIGN_IN_BODY],
      // B-3.
      ['GET', '/api/auth/get-session/', undefined],
      ['GET', '/api/auth/Get-Session', undefined],
      ['GET', '/api/auth//get-session', undefined],
      // B-4.
      ['POST', '/api/auth/reset-password/', RESET_BODY],
      ['POST', '/api/auth/Reset-Password', RESET_BODY],
      ['POST', '/api/auth//reset-password', RESET_BODY],
    ];

    it.each(ALLOWED_VARIANTS)(
      'R-5, R-20: вариант разрешённого пути %s %s с сессией admin → 404 NOT_FOUND, до auth.handler не доходит, сессия цела',
      async (method, url, body) => {
        const { admin } = await createFamily(ctx, {
          admin: { email: VARIANT_EMAIL, password: VARIANT_PASSWORD },
        });
        const cookie = await sessionCookie(ctx, admin);
        const { app, handler } = await buildTestApp();
        const before = await rowCounts();

        const response = await send(app, method, url, { body, cookie });
        const current = await ctx.auth.api.getSession({ headers: new Headers({ cookie }) });

        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(setCookies(response)).toEqual([]);
        expect(response.body).not.toContain(admin.userId);
        expect(handler).not.toHaveBeenCalled();
        // Ни входа (новая сессия), ни выхода (сессия удалена).
        expect(await rowCounts()).toEqual(before);
        expect(current?.user.id).toBe(admin.userId);
      },
    );

    it('T020 R-5: query-строка разрешённого пути не меняет путь, уходящий в auth.handler', async () => {
      const { admin } = await createFamily(ctx);
      const { app, handler } = await buildTestApp();
      const before = await rowCounts();

      await send(app, 'POST', '/api/auth/sign-in/email?/../../sign-up/email', {
        body: { email: 'intruder@example.test', password: NEW_PASSWORD, name: 'Чужой' },
      });
      await send(app, 'GET', '/api/auth/get-session?path=/list-sessions', {
        cookie: await sessionCookie(ctx, admin),
      });

      const paths = handler.mock.calls.map(([request]) => new URL(request.url).pathname);
      const users = await ctx.db.select().from(user);

      for (const path of paths) {
        expect(['/api/auth/sign-in/email', '/api/auth/get-session']).toContain(path);
      }
      expect(users).toHaveLength(1);
      expect((await rowCounts()).user).toBe(before.user);
    });

    it('T020 R-5: заголовки подмены метода и пути не открывают закрытый роут', async () => {
      const { app, handler } = await buildTestApp();

      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/sign-up/email',
        headers: {
          origin: ctx.config.appUrl,
          'x-http-method-override': 'GET',
          'x-original-url': '/api/auth/sign-in/email',
          'x-rewrite-url': '/api/auth/sign-in/email',
        },
        payload: SIGN_UP_BODY,
      });

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(handler).not.toHaveBeenCalled();
      expect(await ctx.db.select().from(user)).toHaveLength(0);
    });
  });

  describe('проверка Origin (R-9, FR-033)', () => {
    const POST_ROUTES: [string, unknown][] = [
      ['/api/auth/sign-in/email', { email: 'origin@example.test', password: 'origin-password-01' }],
      ['/api/auth/sign-out', undefined],
      ['/api/auth/reset-password', { token: FAKE_RESET_TOKEN, newPassword: NEW_PASSWORD }],
    ];

    it.each(POST_ROUTES)(
      'T020 FR-033: POST %s без Origin → 403 ORIGIN_NOT_ALLOWED, до auth.handler не доходит',
      async (url, body) => {
        await createFamily(ctx, {
          admin: { email: 'origin@example.test', password: 'origin-password-01' },
        });
        const { app, handler } = await buildTestApp();

        const response = await send(app, 'POST', url, { body, origin: null });

        expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
        expect(setCookies(response)).toEqual([]);
        expect(handler).not.toHaveBeenCalled();
        expect(await ctx.db.select().from(session)).toHaveLength(0);
      },
    );

    it.each(POST_ROUTES)(
      'T020 FR-033: POST %s с чужим Origin → 403 ORIGIN_NOT_ALLOWED, до auth.handler не доходит',
      async (url, body) => {
        await createFamily(ctx, {
          admin: { email: 'origin@example.test', password: 'origin-password-01' },
        });
        const { app, handler } = await buildTestApp();

        const response = await send(app, 'POST', url, { body, origin: 'https://evil.example.com' });

        expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
        expect(setCookies(response)).toEqual([]);
        expect(handler).not.toHaveBeenCalled();
        expect(await ctx.db.select().from(session)).toHaveLength(0);
      },
    );

    it('T020 FR-033: sign-out с чужим Origin не завершает сессию', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const { app } = await buildTestApp();

      const response = await send(app, 'POST', '/api/auth/sign-out', {
        cookie,
        origin: 'https://evil.example.com',
      });
      const current = await ctx.auth.api.getSession({ headers: new Headers({ cookie }) });

      expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
      expect(current?.user.id).toBe(admin.userId);
    });

    it('T020 FR-033: закрытый роут с чужим Origin — отказ, аккаунт не создан', async () => {
      const { app, handler } = await buildTestApp();

      const response = await send(app, 'POST', '/api/auth/sign-up/email', {
        body: { email: 'intruder@example.test', password: NEW_PASSWORD, name: 'Чужой' },
        origin: 'https://evil.example.com',
      });

      expect([403, 404]).toContain(response.statusCode);
      expect(errorEnvelopeSchema.safeParse(response.json<unknown>()).success).toBe(true);
      expect(handler).not.toHaveBeenCalled();
      expect(await ctx.db.select().from(user)).toHaveLength(0);
    });
  });

  describe('лимит входа (R-7, FR-019)', () => {
    function expectRateLimited(response: TestResponse) {
      const retryAfter = Number(response.headers['retry-after']);

      expectEnvelope(response, 429, 'RATE_LIMITED');
      expect(response.headers['retry-after']).toBeDefined();
      expect(Number.isInteger(retryAfter)).toBe(true);
      expect(retryAfter).toBeGreaterThan(0);
      expect(retryAfter).toBeLessThanOrEqual(60);
      expect(setCookies(response)).toEqual([]);
    }

    it('T020 FR-019, AC-7: 6-я попытка входа за минуту для пары IP + email → 429 RATE_LIMITED с Retry-After; до auth.handler не доходит', async () => {
      const { admin } = await createFamily(ctx);
      const { app, handler } = await buildTestApp();

      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const allowed = await signIn(app, admin.email, WRONG_PASSWORD);

        expect(allowed.statusCode).toBe(401);
      }

      // Верный пароль лимит не снимает.
      const blocked = await signIn(app, admin.email, admin.password);

      expectRateLimited(blocked);
      expect(handler).toHaveBeenCalledTimes(5);
      expect(await ctx.db.select().from(session)).toHaveLength(0);
    });

    it('T020 FR-019: другой email с того же IP проходит', async () => {
      const { family, admin } = await createFamily(ctx);
      const other = await addMember(ctx, family);
      const { app } = await buildTestApp();

      for (let attempt = 1; attempt <= 5; attempt += 1) {
        await signIn(app, admin.email, WRONG_PASSWORD);
      }

      const blocked = await signIn(app, admin.email, admin.password);
      const allowed = await signIn(app, other.email, other.password);

      expectRateLimited(blocked);
      expect(allowed.statusCode).toBe(200);
      expect(allowed.json<{ user: { id: string } }>().user.id).toBe(other.userId);
    });

    it('T020 FR-019: тот же email с другого IP проходит', async () => {
      const { admin } = await createFamily(ctx);
      const { app } = await buildTestApp();

      for (let attempt = 1; attempt <= 5; attempt += 1) {
        await signIn(app, admin.email, WRONG_PASSWORD, IP_A);
      }

      const blocked = await signIn(app, admin.email, admin.password, IP_A);
      const allowed = await signIn(app, admin.email, admin.password, IP_B);

      expectRateLimited(blocked);
      expect(allowed.statusCode).toBe(200);
    });

    it('T020 FR-019, FR-018: лимит одинаков для несуществующего email', async () => {
      const { app, handler } = await buildTestApp();

      for (let attempt = 1; attempt <= 5; attempt += 1) {
        const allowed = await signIn(app, 'nobody@example.test', WRONG_PASSWORD);

        expect(allowed.statusCode).toBe(401);
      }

      expectRateLimited(await signIn(app, 'nobody@example.test', WRONG_PASSWORD));
      expect(handler).toHaveBeenCalledTimes(5);
    });

    it('T020 FR-019, FR-005: регистр email и пробелы по краям лимит не обходят', async () => {
      const { admin } = await createFamily(ctx, { admin: { email: 'limit-case@example.test' } });
      const { app } = await buildTestApp();
      const variants = [
        'limit-case@example.test',
        'LIMIT-CASE@example.test',
        'Limit-Case@Example.Test',
        ' limit-case@example.test ',
        'limit-CASE@example.test',
      ];

      for (const email of variants) {
        await signIn(app, email, WRONG_PASSWORD);
      }

      expectRateLimited(await signIn(app, admin.email.toUpperCase(), admin.password));
    });

    it('T020 R-7: лимит входа не действует на остальные роуты /api/auth/*', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const { app } = await buildTestApp();

      for (let attempt = 1; attempt <= 7; attempt += 1) {
        const response = await send(app, 'GET', '/api/auth/get-session', { cookie });

        expect(response.statusCode).toBe(200);
      }

      for (let attempt = 1; attempt <= 7; attempt += 1) {
        const response = await send(app, 'POST', '/api/auth/reset-password', {
          body: { token: FAKE_RESET_TOKEN, newPassword: NEW_PASSWORD },
        });

        expect(response.statusCode).toBe(400);
      }
    });
  });
});
