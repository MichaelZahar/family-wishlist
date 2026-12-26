import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { member, session } from '../db/schema/index.js';
import { createTestApp, type TestApp } from '../test/app.js';
import {
  cookieHeader,
  createFamily,
  createTwoFamilies,
  resetDb,
  sessionCookie,
  type TestUser,
} from '../test/factories.js';
import { cookieOf, expectEnvelope, setCookies, type TestResponse } from '../test/http.js';

// T037. Источник: specs/001-auth-family/tasks.md T037; spec.md US2 (сценарии 1, 2, 5, 6),
// FR-005, FR-014, FR-016…FR-019, FR-033, AC-6, AC-7; contracts/api.md B-1, B-2, «Общие правила»,
// «Форматы ошибок»; research.md R-5, R-7, R-8, R-9, R-18, R-20.
// Приложение целиком (`createTestApp`). Счётчики лимита живут в экземпляре приложения, поэтому
// экземпляр создаётся заново перед каждым тестом.
// Уже покрыто на усечённом приложении в `auth/handler.test.ts` (T020) и здесь не повторяется:
// тот же email с другого IP; регистр и пробелы не обходят лимит; лимит не действует на
// остальные роуты `/api/auth/*`; запрос сверх лимита не доходит до `auth.handler`.

const MINUTE_MS = 60_000;
const SESSION_TTL_MS = 30 * 24 * 60 * MINUTE_MS;
const SESSION_MAX_AGE = 2_592_000;
const LIMIT = 5;
const IP = '203.0.113.10';
const FOREIGN_ORIGIN = 'https://evil.example.com';
// Фиктивные значения только для тестов (C14).
const PASSWORD = 'sign-in-password-01';
const WRONG_PASSWORD = 'sign-in-wrong-password-01';
const UNKNOWN_EMAIL = 'nobody@example.test';

const SESSION_COOKIE = /session_token=/;
const SESSION_COOKIE_WITH_VALUE = /session_token=[^;]/;

type SendOptions = { origin?: string | null; cookie?: string };

describe('T037 B-1 вход и B-2 выход', () => {
  let ctx: TestApp;

  beforeEach(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await resetDb(ctx.db);
    await ctx.close();
  });

  // По умолчанию запрос идёт с Origin приложения; `origin: null` — без заголовка.
  function headersOf({ origin, cookie }: SendOptions): Record<string, string> {
    const headers: Record<string, string> = {};
    const value = origin === undefined ? ctx.config.appUrl : origin;

    if (value !== null) headers.origin = value;
    if (cookie) headers.cookie = cookie;

    return headers;
  }

  function signIn(email: string, password: string, options: SendOptions = {}) {
    return ctx.app.inject({
      method: 'POST',
      url: '/api/auth/sign-in/email',
      headers: headersOf(options),
      remoteAddress: IP,
      payload: { email, password },
    });
  }

  // `web` — так запрос шлёт `authClient.signOut()`; `bare` — без тела и без `Content-Type`.
  function signOut(form: 'web' | 'bare', options: SendOptions = {}) {
    const headers = headersOf(options);

    return ctx.app.inject({
      method: 'POST',
      url: '/api/auth/sign-out',
      remoteAddress: IP,
      ...(form === 'web'
        ? { headers: { ...headers, 'content-type': 'application/json' }, payload: '{}' }
        : { headers }),
    });
  }

  function getMe(cookie: string) {
    return ctx.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
  }

  function sessionsOf(userId: string) {
    return ctx.db.select().from(session).where(eq(session.userId, userId));
  }

  async function allSessions() {
    return ctx.db.select().from(session);
  }

  // Формат Better Auth: `{ code, message }` без обёртки `error` (contracts/api.md, «Форматы ошибок»).
  function expectBetterAuthError(response: TestResponse, status: number, code: string) {
    const body = response.json<Record<string, unknown>>();

    expect(response.statusCode).toBe(status);
    expect(body.code).toBe(code);
    expect(typeof body.message).toBe('string');
    expect(body).not.toHaveProperty('error');
    expect(setCookies(response).filter((line) => SESSION_COOKIE_WITH_VALUE.test(line))).toEqual([]);
  }

  function expectRateLimited(response: TestResponse) {
    const retryAfter = Number(response.headers['retry-after']);

    expectEnvelope(response, 429, 'RATE_LIMITED');
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(setCookies(response)).toEqual([]);
  }

  async function attempts(times: number, email: string, password: string) {
    const responses: TestResponse[] = [];

    for (let index = 0; index < times; index += 1) {
      responses.push(await signIn(email, password));
    }

    return responses;
  }

  describe('вход с верными данными (FR-014, AC-6)', () => {
    it('T037 AC-6, B-1: верные email и пароль → 200 и cookie сессии с HttpOnly и SameSite=Lax', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

      const response = await signIn(admin.email, PASSWORD);
      const lines = setCookies(response).filter((line) => SESSION_COOKIE.test(line));

      expect(response.statusCode).toBe(200);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(SESSION_COOKIE_WITH_VALUE);
      expect(lines[0]).toMatch(/;\s*HttpOnly/i);
      expect(lines[0]).toMatch(/;\s*SameSite=Lax/i);
      expect(lines[0]).toMatch(/;\s*Path=\/(;|$)/i);
      expect(lines[0]).toMatch(new RegExp(`;\\s*Max-Age=${SESSION_MAX_AGE}(;|$)`, 'i'));
      // Пароль в ответ не возвращается (C14).
      expect(response.body).not.toContain(PASSWORD);
    });

    it('T037 FR-015, R-8: expires_at сессии = сейчас + 30 дней (±1 мин)', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

      const before = Date.now();
      const response = await signIn(admin.email, PASSWORD);
      const after = Date.now();
      const rows = await sessionsOf(admin.userId);

      expect(response.statusCode).toBe(200);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.expiresAt.getTime()).toBeGreaterThanOrEqual(
        before + SESSION_TTL_MS - MINUTE_MS,
      );
      expect(rows[0]!.expiresAt.getTime()).toBeLessThanOrEqual(after + SESSION_TTL_MS + MINUTE_MS);
    });

    it('T037 US2 сценарий 1, R-18: вход ведёт в свою семью — активная семья сессии и E-2', async () => {
      const { a, b } = await createTwoFamilies(ctx);

      const response = await signIn(b.member.email, b.member.password);
      const [row] = await sessionsOf(b.member.userId);
      const me = await getMe(cookieOf(response));

      expect(response.statusCode).toBe(200);
      expect(row?.activeOrganizationId).toBe(b.family.id);
      expect(me.statusCode).toBe(200);
      expect(me.json<{ family: { id: string }; role: string }>()).toMatchObject({
        family: { id: b.family.id, name: b.family.name },
        role: 'member',
      });
      expect(me.body).not.toContain(a.family.id);
    });

    it('T037 FR-005: email в другом регистре входит в тот же аккаунт', async () => {
      const { admin } = await createFamily(ctx, {
        admin: { email: 'anna.ivanova@example.test', password: PASSWORD },
      });

      const response = await signIn('Anna.IVANOVA@Example.TEST', PASSWORD);
      const me = await getMe(cookieOf(response));

      expect(response.statusCode).toBe(200);
      expect(await sessionsOf(admin.userId)).toHaveLength(1);
      expect(me.json<{ user: { id: string; email: string } }>().user).toEqual({
        id: admin.userId,
        email: 'anna.ivanova@example.test',
      });
    });

    it.each([
      ['в начале', ' spaces@example.test'],
      ['в конце', 'spaces@example.test '],
      ['по обоим краям', '  spaces@example.test  '],
    ])(
      'T037 R-20, B-1: email с пробелом %s → 400 INVALID_EMAIL в формате Better Auth, сессии нет',
      async (_title, email) => {
        await createFamily(ctx, { admin: { email: 'spaces@example.test', password: PASSWORD } });

        const response = await signIn(email, PASSWORD);

        expectBetterAuthError(response, 400, 'INVALID_EMAIL');
        expect(await allSessions()).toHaveLength(0);
      },
    );
  });

  describe('неуспешный вход не раскрывает существование аккаунта (FR-018, AC-7)', () => {
    it('T037 AC-7, FR-018: неверный пароль и неизвестный email → одинаковые статус и тело 401 INVALID_EMAIL_OR_PASSWORD', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

      const wrongPassword = await signIn(admin.email, WRONG_PASSWORD);
      const unknownEmail = await signIn(UNKNOWN_EMAIL, WRONG_PASSWORD);

      expectBetterAuthError(wrongPassword, 401, 'INVALID_EMAIL_OR_PASSWORD');
      expectBetterAuthError(unknownEmail, 401, 'INVALID_EMAIL_OR_PASSWORD');
      expect(unknownEmail.statusCode).toBe(wrongPassword.statusCode);
      expect(unknownEmail.body).toBe(wrongPassword.body);
      expect(unknownEmail.headers['content-type']).toBe(wrongPassword.headers['content-type']);
      expect(setCookies(wrongPassword)).toEqual([]);
      expect(setCookies(unknownEmail)).toEqual([]);
      expect(await allSessions()).toHaveLength(0);
    });

    it('T037 FR-018: ответ на неверный пароль не содержит email, пароля и идентификатора аккаунта', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

      const response = await signIn(admin.email, WRONG_PASSWORD);

      expect(response.statusCode).toBe(401);
      expect(response.body).not.toContain(admin.email);
      expect(response.body).not.toContain(admin.userId);
      expect(response.body).not.toContain(WRONG_PASSWORD);
    });

    // tasks.md T037, T040: аккаунт без строки `member` после верного пароля получает тот же
    // отказ, что и при неверном пароле; созданная сессия завершается.
    describe('аккаунт без участия в семье', () => {
      async function expectSameAsWrongPassword(email: string, password: string, userId: string) {
        const reference = await signIn(UNKNOWN_EMAIL, WRONG_PASSWORD);
        const response = await signIn(email, password);

        expectBetterAuthError(reference, 401, 'INVALID_EMAIL_OR_PASSWORD');
        expect(response.statusCode).toBe(401);
        expect(response.body).toBe(reference.body);
        expect(response.headers['content-type']).toBe(reference.headers['content-type']);
        // Ни cookie сессии, ни самой сессии не остаётся.
        expect(setCookies(response).filter((line) => SESSION_COOKIE_WITH_VALUE.test(line))).toEqual(
          [],
        );
        expect(await sessionsOf(userId)).toHaveLength(0);
      }

      it('T037 FR-018, T040: аккаунт, у которого участия не было, → тот же 401 INVALID_EMAIL_OR_PASSWORD, сессии нет', async () => {
        await createFamily(ctx);
        // Остаток сбоя регистрации (data-model.md, I-3): аккаунт есть, семьи нет.
        const signUp = await ctx.auth.api.signUpEmail({
          body: { email: 'loner@example.test', password: PASSWORD, name: 'Без семьи' },
          returnHeaders: true,
        });

        await ctx.auth.api.signOut({
          headers: new Headers({ cookie: cookieHeader(signUp.headers) }),
        });

        await expectSameAsWrongPassword('loner@example.test', PASSWORD, signUp.response.user.id);
      });

      it('T037 FR-018, N-SEC-06, T040: участие удалено из БД → тот же 401 INVALID_EMAIL_OR_PASSWORD, сессии нет', async () => {
        const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

        await ctx.db.delete(member).where(eq(member.userId, admin.userId));

        await expectSameAsWrongPassword(admin.email, PASSWORD, admin.userId);
      });

      it('T037 T040: отказ аккаунту без участия не трогает сессии других аккаунтов', async () => {
        const { a, b } = await createTwoFamilies(ctx);
        const otherCookie = await sessionCookie(ctx, b.admin);

        await ctx.db.delete(member).where(eq(member.userId, a.member.userId));
        const response = await signIn(a.member.email, a.member.password);

        expect(response.statusCode).toBe(401);
        expect((await getMe(otherCookie)).statusCode).toBe(200);
        expect(await sessionsOf(b.admin.userId)).toHaveLength(1);
      });
    });
  });

  describe('выход (FR-016, AC-6)', () => {
    async function signedIn(): Promise<{ admin: TestUser; cookie: string }> {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });
      const response = await signIn(admin.email, PASSWORD);

      expect(response.statusCode).toBe(200);

      return { admin, cookie: cookieOf(response) };
    }

    function expectCleared(response: TestResponse) {
      const lines = setCookies(response).filter((line) => SESSION_COOKIE.test(line));

      expect(response.statusCode).toBe(200);
      // Ровно одна строка cookie сессии — очистка; продлённой сессии рядом нет (R-8).
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/session_token=;/);
      expect(lines[0]).toMatch(/;\s*Max-Age=0(;|$)/i);
      expect(cookieOf(response)).toBe('');
    }

    it.each([
      ['как шлёт web: Content-Type: application/json и тело {}', 'web'],
      ['без тела и без Content-Type', 'bare'],
    ] as const)(
      'T037 AC-6, B-2: выход %s → 200, cookie очищены, GET /api/me → 401',
      async (_title, form) => {
        const { admin, cookie } = await signedIn();

        expect((await getMe(cookie)).statusCode).toBe(200);

        const response = await signOut(form, { cookie });

        expectCleared(response);
        expect(await sessionsOf(admin.userId)).toHaveLength(0);
        // И прежняя cookie, и то, что осталось у браузера после ответа, доступа не дают.
        expectEnvelope(await getMe(cookie), 401, 'UNAUTHENTICATED');
        expectEnvelope(
          await ctx.app.inject({ method: 'GET', url: '/api/me' }),
          401,
          'UNAUTHENTICATED',
        );
      },
    );

    it.each(['web', 'bare'] as const)(
      'T037 R-8, B-2 (%s): выход по сессии старше суток — только очистка cookie, без продления',
      async (form) => {
        const { admin, cookie } = await signedIn();
        const now = Date.now();
        const twoDays = 2 * 24 * 60 * MINUTE_MS;

        // Сессия выглядит так, будто последнее продление было двое суток назад.
        await ctx.db
          .update(session)
          .set({
            createdAt: new Date(now - twoDays),
            updatedAt: new Date(now - twoDays),
            expiresAt: new Date(now - twoDays + SESSION_TTL_MS),
          })
          .where(eq(session.userId, admin.userId));

        const response = await signOut(form, { cookie });

        expectCleared(response);
        expect(setCookies(response).filter((line) => SESSION_COOKIE_WITH_VALUE.test(line))).toEqual(
          [],
        );
        expect(await sessionsOf(admin.userId)).toHaveLength(0);
        expectEnvelope(await getMe(cookie), 401, 'UNAUTHENTICATED');
      },
    );

    it('T037 FR-016: выход завершает только текущую сессию — вторая сессия того же участника действует', async () => {
      const { admin, cookie } = await signedIn();
      const second = cookieOf(await signIn(admin.email, PASSWORD));

      const response = await signOut('web', { cookie });

      expect(response.statusCode).toBe(200);
      expectEnvelope(await getMe(cookie), 401, 'UNAUTHENTICATED');
      expect((await getMe(second)).statusCode).toBe(200);
      expect(await sessionsOf(admin.userId)).toHaveLength(1);
    });

    it('T037 AC-6: после выхода повторный вход даёт новую рабочую сессию', async () => {
      const { admin, cookie } = await signedIn();

      await signOut('web', { cookie });
      const again = await signIn(admin.email, PASSWORD);

      expect(again.statusCode).toBe(200);
      expect(cookieOf(again)).not.toBe(cookie);
      expect((await getMe(cookieOf(again))).statusCode).toBe(200);
    });
  });

  describe('проверка Origin на B-1 и B-2 (R-9, FR-033)', () => {
    const ORIGINS: [string, string | null][] = [
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ];

    it.each(ORIGINS)(
      'T037 R-9, B-1: вход %s → 403 ORIGIN_NOT_ALLOWED в конверте контракта, сессия не создана',
      async (_title, origin) => {
        const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

        const response = await signIn(admin.email, PASSWORD, { origin });

        expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'ORIGIN_NOT_ALLOWED', message: 'ORIGIN_NOT_ALLOWED' },
        });
        expect(setCookies(response)).toEqual([]);
        expect(await allSessions()).toHaveLength(0);
      },
    );

    it.each(ORIGINS)(
      'T037 R-9, B-2: выход %s → 403 ORIGIN_NOT_ALLOWED в конверте контракта, сессия действует',
      async (_title, origin) => {
        const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });
        const cookie = cookieOf(await signIn(admin.email, PASSWORD));

        const response = await signOut('web', { cookie, origin });

        expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
        expect(setCookies(response)).toEqual([]);
        expect(await sessionsOf(admin.userId)).toHaveLength(1);
        expect((await getMe(cookie)).statusCode).toBe(200);
      },
    );

    it('T037 R-9: отклонённый по Origin вход не расходует лимит попыток', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

      for (let index = 0; index < LIMIT + 1; index += 1) {
        expectEnvelope(
          await signIn(admin.email, PASSWORD, { origin: FOREIGN_ORIGIN }),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
      }

      expect((await signIn(admin.email, PASSWORD)).statusCode).toBe(200);
    });
  });

  describe('лимит входа: 5 в минуту на пару IP + email (FR-019, R-7, AC-7)', () => {
    it('T037 AC-7, FR-019: 6-я попытка за минуту для пары IP + email → 429 RATE_LIMITED с Retry-After', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

      const first = await attempts(LIMIT, admin.email, WRONG_PASSWORD);
      const sixth = await signIn(admin.email, WRONG_PASSWORD);

      for (const response of first) {
        expectBetterAuthError(response, 401, 'INVALID_EMAIL_OR_PASSWORD');
      }
      expectRateLimited(sixth);
      expect(sixth.json<unknown>()).toEqual({
        error: { code: 'RATE_LIMITED', message: 'RATE_LIMITED' },
      });
    });

    it('T037 AC-7, FR-019: сверх лимита верный пароль тоже отклонён — 429, сессии нет', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

      await attempts(LIMIT, admin.email, WRONG_PASSWORD);
      const response = await signIn(admin.email, PASSWORD);

      expectRateLimited(response);
      expect(await allSessions()).toHaveLength(0);
    });

    it('T037 AC-7, FR-019, N-SEC-07: ответы одинаковы для существующего и несуществующего email — и до лимита, и 429', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

      const existing = await attempts(LIMIT + 1, admin.email, WRONG_PASSWORD);
      const unknown = await attempts(LIMIT + 1, UNKNOWN_EMAIL, WRONG_PASSWORD);

      expect(unknown.map((response) => response.statusCode)).toEqual(
        existing.map((response) => response.statusCode),
      );
      expect(unknown.map((response) => response.body)).toEqual(
        existing.map((response) => response.body),
      );
      expectRateLimited(existing[LIMIT]!);
      expectRateLimited(unknown[LIMIT]!);
      expect(unknown[LIMIT]!.body).toBe(existing[LIMIT]!.body);
      expect(unknown[LIMIT]!.body).not.toContain(UNKNOWN_EMAIL);
      expect(existing[LIMIT]!.body).not.toContain(admin.email);
    });

    it('T037 FR-019: другой email с того же IP не блокируется', async () => {
      const { a, b } = await createTwoFamilies(ctx);

      await attempts(LIMIT, a.admin.email, WRONG_PASSWORD);
      expectRateLimited(await signIn(a.admin.email, a.admin.password));

      const other = await signIn(b.admin.email, b.admin.password);

      expect(other.statusCode).toBe(200);
      expect(await sessionsOf(b.admin.userId)).toHaveLength(1);
    });

    it('T037 R-7: считаются все попытки, не только неверные — 6-й успешный вход за минуту → 429', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

      const first = await attempts(LIMIT, admin.email, PASSWORD);
      const sixth = await signIn(admin.email, PASSWORD);

      expect(first.map((response) => response.statusCode)).toEqual(Array(LIMIT).fill(200));
      expectRateLimited(sixth);
      expect(await sessionsOf(admin.userId)).toHaveLength(LIMIT);
    });

    it('T037 FR-019: лимит входа не мешает выйти и не завершает действующую сессию', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });
      const cookie = cookieOf(await signIn(admin.email, PASSWORD));

      await attempts(LIMIT, admin.email, WRONG_PASSWORD);

      expect((await getMe(cookie)).statusCode).toBe(200);
      expect((await signOut('web', { cookie })).statusCode).toBe(200);
      expectEnvelope(await getMe(cookie), 401, 'UNAUTHENTICATED');
    });

    // S-14 (ревью T080): email длиннее 254 символов в ключ лимита не входит — такие запросы
    // делят счётчик адреса. Формат ключа — `plugins/rate-limit.test.ts`.
    it('S-14 FR-019: 5 попыток с разными email длиннее 254 символов с одного IP → шестая → 429 RATE_LIMITED', async () => {
      const longEmail = (fill: string) => `${fill.repeat(300)}@example.test`;

      for (const fill of ['a', 'b', 'c', 'd', 'e']) {
        expect((await signIn(longEmail(fill), WRONG_PASSWORD)).statusCode).not.toBe(429);
      }

      expectRateLimited(await signIn(longEmail('f'), WRONG_PASSWORD));
    });
  });

  // R-7, «Общие лимиты входа»: 30 попыток в час с одного адреса, 100 в час по одному email.
  describe('общие лимиты входа: по адресу и по email (FR-039, R-7, N-SEC-07)', () => {
    const IP_LIMIT = 30;
    const EMAIL_LIMIT = 100;
    const HOUR_MS = 60 * MINUTE_MS;

    beforeEach(() => {
      // Счётчики читают `Date.now()`; таймеры остаются настоящими: их ждёт пул БД.
      vi.useFakeTimers({ toFake: ['Date'] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    function signInFrom(ip: string, email: string, password = WRONG_PASSWORD) {
      return ctx.app.inject({
        method: 'POST',
        url: '/api/auth/sign-in/email',
        headers: headersOf({}),
        remoteAddress: ip,
        payload: { email, password },
      });
    }

    function pass(ms: number) {
      vi.setSystemTime(Date.now() + ms);
    }

    function expectHourLimited(response: TestResponse) {
      const retryAfter = Number(response.headers['retry-after']);

      expectEnvelope(response, 429, 'RATE_LIMITED');
      expect(Number.isInteger(retryAfter)).toBe(true);
      expect(retryAfter).toBeGreaterThan(60);
      expect(retryAfter).toBeLessThanOrEqual(3600);
      expect(setCookies(response)).toEqual([]);
    }

    // По 4 попытки с адреса: лимит пары «адрес + email» не достигается.
    async function exhaustEmail(
      email: string,
      variant = (value: string) => value,
      times = EMAIL_LIMIT,
    ) {
      for (let index = 0; index < times; index += 1) {
        const response = await signInFrom(
          `198.51.100.${Math.floor(index / 4).toString()}`,
          index % 2 === 0 ? email : variant(email),
        );

        expect(response.statusCode).toBe(401);
      }
    }

    async function exhaustIp(ipOf: (index: number) => string) {
      for (let index = 0; index < IP_LIMIT; index += 1) {
        const response = await signInFrom(ipOf(index), `spray-${index.toString()}@example.test`);

        expect(response.statusCode).toBe(401);
      }
    }

    it('FR-039: 31-я попытка за час с одного адреса с новым email → 429, до auth.handler не доходит; с другого адреса вход есть', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });
      const handler = vi.spyOn(ctx.auth, 'handler');

      await exhaustIp(() => IP);
      expectHourLimited(await signInFrom(IP, admin.email, PASSWORD));

      expect(handler).toHaveBeenCalledTimes(IP_LIMIT);
      expect(await allSessions()).toHaveLength(0);
      expect((await signInFrom('203.0.113.20', admin.email, PASSWORD)).statusCode).toBe(200);
    });

    it('FR-039: через час после первой попытки адрес снова входит', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

      await exhaustIp(() => IP);
      pass(HOUR_MS - 2 * MINUTE_MS);
      expectHourLimited(await signInFrom(IP, admin.email, PASSWORD));
      pass(2 * MINUTE_MS);

      expect((await signInFrom(IP, admin.email, PASSWORD)).statusCode).toBe(200);
    });

    it('FR-039: адреса IPv6 одной подсети /64 делят счётчик, другая подсеть — нет', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

      await exhaustIp((index) => `2001:db8:0:1::${(index + 1).toString(16)}`);

      expectHourLimited(await signInFrom('2001:db8:0:1::ffff', admin.email, PASSWORD));
      expect((await signInFrom('2001:db8:0:2::1', admin.email, PASSWORD)).statusCode).toBe(200);
    });

    it('FR-039: 101-я попытка за час по одному email с нового адреса → 429 и с верным паролем; другой email входит', async () => {
      const { a, b } = await createTwoFamilies(ctx);

      await exhaustEmail(a.admin.email, (email) => email.toUpperCase());
      expectHourLimited(await signInFrom(IP, a.admin.email, a.admin.password));

      expect(await sessionsOf(a.admin.userId)).toHaveLength(0);
      expect((await signInFrom(IP, b.admin.email, b.admin.password)).statusCode).toBe(200);
    });

    it('FR-039, FR-018: лимит по email одинаков для существующего и несуществующего email', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

      await exhaustEmail(admin.email);
      const existing = await signInFrom(IP, admin.email);
      // Окно адресов кончилось: те же адреса расходуют второй email.
      pass(HOUR_MS);
      await exhaustEmail(UNKNOWN_EMAIL);
      const unknown = await signInFrom(IP, UNKNOWN_EMAIL);

      expectHourLimited(existing);
      expectHourLimited(unknown);
      expect(unknown.body).toBe(existing.body);
    });

    it('FR-039: перебор с одного адреса не закрывает вход владельцу email с другого адреса', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });
      const statuses: number[] = [];

      // 236 попыток за 59 минут, по 4 в минуту: проходят 30, остальные отклоняет лимит адреса.
      for (let index = 0; index < 59 * 4; index += 1) {
        statuses.push((await signInFrom(IP, admin.email)).statusCode);
        pass(MINUTE_MS / 4);
      }

      expect(statuses.filter((status) => status === 401)).toHaveLength(IP_LIMIT);
      expect((await signInFrom('203.0.113.20', admin.email, PASSWORD)).statusCode).toBe(200);
    });

    it('FR-039: попытки, отклонённые по паре «адрес + email», не расходуют лимиты адреса и email', async () => {
      const { a, b } = await createTwoFamilies(ctx);

      for (let index = 0; index < LIMIT + EMAIL_LIMIT; index += 1) {
        const { statusCode } = await signInFrom(IP, a.admin.email);

        expect(statusCode).toBe(index < LIMIT ? 401 : 429);
      }

      expect((await signInFrom(IP, b.admin.email, b.admin.password)).statusCode).toBe(200);
      expect((await signInFrom('203.0.113.20', a.admin.email, a.admin.password)).statusCode).toBe(
        200,
      );
    });

    it('FR-039: действующая сессия работает, когда вход закрыт обоими лимитами', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });
      const cookie = cookieOf(await signInFrom('203.0.113.20', admin.email, PASSWORD));

      await exhaustIp(() => IP);
      expectHourLimited(await signInFrom(IP, admin.email, PASSWORD));
      // Одна попытка по этому email уже была: вход выше.
      await exhaustEmail(admin.email, undefined, EMAIL_LIMIT - 1);
      expectHourLimited(await signInFrom('203.0.113.30', admin.email, PASSWORD));

      expect((await getMe(cookie)).statusCode).toBe(200);
    });
  });

  // S-14 (ревью T080): тело роутов Better Auth — email и пароль, сотни байт. Предел тела
  // `/api/auth/*` — 16 КБ; отказ — ошибка клиента Fastify в конверте контракта
  // (contracts/api.md, «Общие правила»: `400 VALIDATION_ERROR`, `fields: []`).
  describe('S-14: предел тела /api/auth/* — 16 КБ', () => {
    const KB = 1024;

    function postRaw(url: string, payload: object) {
      return ctx.app.inject({
        method: 'POST',
        url,
        headers: headersOf({}),
        remoteAddress: IP,
        payload,
      });
    }

    it.each([
      ['B-1', '/api/auth/sign-in/email'],
      ['B-2', '/api/auth/sign-out'],
      ['B-4', '/api/auth/reset-password'],
    ])(
      'S-14 %s: тело 20 КБ → 400 VALIDATION_ERROR в конверте, до auth.handler не доходит',
      async (_id, url) => {
        const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });
        const handler = vi.spyOn(ctx.auth, 'handler');
        const payload = { email: admin.email, password: PASSWORD, padding: 'x'.repeat(20 * KB) };

        const response = await postRaw(url, payload);

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR', fields: [] },
        });
        expect(handler).not.toHaveBeenCalled();
        expect(setCookies(response)).toEqual([]);
        expect(await allSessions()).toHaveLength(0);
      },
    );

    it('S-14 B-1: email длиной 20 КБ → 400 VALIDATION_ERROR, до auth.handler не доходит', async () => {
      const handler = vi.spyOn(ctx.auth, 'handler');

      const response = await signIn(`${'a'.repeat(20 * KB)}@example.test`, WRONG_PASSWORD);

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(handler).not.toHaveBeenCalled();
    });

    // Страховка от слишком низкого предела: тело в пределах 16 КБ обрабатывает Better Auth.
    it('S-14 B-1: тело 15 КБ доходит до auth.handler', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });
      const handler = vi.spyOn(ctx.auth, 'handler');

      const response = await postRaw('/api/auth/sign-in/email', {
        email: admin.email,
        password: PASSWORD,
        padding: 'x'.repeat(15 * KB),
      });

      expect(handler).toHaveBeenCalledTimes(1);
      expect(response.json<Record<string, unknown>>()).not.toHaveProperty('error');
    });
  });
});
