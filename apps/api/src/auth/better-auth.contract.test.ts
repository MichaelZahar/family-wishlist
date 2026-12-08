import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';

import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { member, profile, session, user, verification } from '../db/schema/index.js';
import { createTestApp, type TestApp } from '../test/app.js';
import {
  addMember,
  cookieHeader,
  createFamily,
  createTestContext,
  createTwoFamilies,
  resetDb,
  sessionCookie,
  type TestContext,
  type TestFamily,
  type TestUser,
} from '../test/factories.js';
import { runWithProfileInput } from './profile-context.js';

// T012: проверка пунктов [NV] из specs/001-auth-family/research.md против Better Auth 1.7.23.
// Проверяемые вызовы auth.api.* и auth.handler выполняются в тестах напрямую; фабрики готовят
// только окружение. Ожидания записаны по плану: красный тест — расхождение с планом.

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
// Фиктивные значения только для тестов (C14).
const PASSWORD = 'contract-password-01';
const NEW_PASSWORD = 'contract-password-02';

type Failure = { status: number; code: string | undefined } | 'resolved';

// Как роут отличает ошибку Better Auth: instanceof APIError + statusCode + body.code.
async function failureOf(call: Promise<unknown>): Promise<Failure> {
  try {
    await call;
    return 'resolved';
  } catch (error) {
    if (error instanceof APIError) {
      return { status: error.statusCode, code: error.body?.code };
    }

    throw error;
  }
}

function sha256Base64Url(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

describe('T012 контракт Better Auth 1.7.23', () => {
  let ctx: TestContext;

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  let emailSequence = 0;

  function nextEmail(): string {
    emailSequence += 1;
    return `contract-${emailSequence}@example.test`;
  }

  async function signUp(email = nextEmail()) {
    const { headers, response } = await ctx.auth.api.signUpEmail({
      body: { email, password: PASSWORD, name: 'Контракт' },
      returnHeaders: true,
    });

    return { email, userId: response.user.id, cookie: cookieHeader(headers) };
  }

  function createFamilyFor(userId: string) {
    return runWithProfileInput({ displayName: 'Анна', language: 'ru' }, () =>
      ctx.auth.api.createOrganization({ body: { userId, name: 'Семья', slug: randomUUID() } }),
    );
  }

  // Запрос через auth.handler — так его передаст роут /api/auth/* (R-5).
  function request(
    auth: Pick<TestContext['auth'], 'handler'>,
    method: 'GET' | 'POST',
    path: string,
    options: { body?: unknown; cookie?: string } = {},
  ): Promise<Response> {
    const headers = new Headers({ origin: ctx.config.appUrl });

    if (options.body !== undefined) {
      headers.set('content-type', 'application/json');
    }

    if (options.cookie) {
      headers.set('cookie', options.cookie);
    }

    return auth.handler(
      new Request(`${ctx.config.appUrl}/api/auth${path}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      }),
    );
  }

  async function errorOf(response: Response): Promise<{ status: number; code: unknown }> {
    const body = (await response.json()) as { code?: unknown };

    return { status: response.status, code: body.code };
  }

  // Экземпляр с теми же опциями, что createAuth(), плюс sendResetPassword (R-6):
  // колбэк ничего не отправляет, а кладёт токен в хранилище текущего асинхронного контекста.
  type ResetCapture = { token?: string; userId?: string; calls: number };
  const resetCapture = new AsyncLocalStorage<ResetCapture>();

  function createResetAuth() {
    return betterAuth({
      ...ctx.auth.options,
      emailAndPassword: {
        ...ctx.auth.options.emailAndPassword,
        sendResetPassword: ({ token, user: target }) => {
          const store = resetCapture.getStore();

          if (store) {
            store.token = token;
            store.userId = target.id;
            store.calls += 1;
          }

          return Promise.resolve();
        },
      },
    });
  }

  async function issueResetToken(
    auth: ReturnType<typeof createResetAuth>,
    email: string,
  ): Promise<string> {
    const capture: ResetCapture = { calls: 0 };

    await resetCapture.run(capture, () => auth.api.requestPasswordReset({ body: { email } }));

    if (!capture.token) {
      throw new Error('sendResetPassword не передал токен');
    }

    return capture.token;
  }

  describe('[NV-2] createOrganization', () => {
    it('T012 [NV-2] R-4: createOrganization({ body: { userId } }) без заголовков работает при allowUserToCreateOrganization: false', async () => {
      const { userId } = await signUp();

      const family = await createFamilyFor(userId);

      const members = await ctx.db.select().from(member).where(eq(member.userId, userId));

      expect(family).toMatchObject({ name: 'Семья' });
      expect(members).toEqual([
        expect.objectContaining({ organizationId: family.id, role: 'admin' }),
      ]);
    });

    it('T012 [NV-2] R-4: тот же вызов с заголовками сессии отклоняется — 403 YOU_ARE_NOT_ALLOWED_TO_CREATE_A_NEW_ORGANIZATION', async () => {
      const { userId, cookie } = await signUp();

      const result = await failureOf(
        ctx.auth.api.createOrganization({
          body: { userId, name: 'Семья', slug: randomUUID() },
          headers: new Headers({ cookie }),
        }),
      );

      expect(result).toEqual({
        status: 403,
        code: 'YOU_ARE_NOT_ALLOWED_TO_CREATE_A_NEW_ORGANIZATION',
      });
    });

    it('T012 [NV-2] R-4: системный createOrganization не выставляет активную семью сессии', async () => {
      const { userId, cookie } = await signUp();

      await createFamilyFor(userId);

      const current = await ctx.auth.api.getSession({ headers: new Headers({ cookie }) });

      expect(current?.session.activeOrganizationId ?? null).toBeNull();
    });
  });

  describe('[NV-1] setActiveOrganization', () => {
    it('T012 [NV-1] R-4: auth.api.setActiveOrganization({ body: { organizationId }, headers: { cookie } }) меняет active_organization_id; getSession возвращает session.activeOrganizationId', async () => {
      const { userId, cookie } = await signUp();
      const family = await createFamilyFor(userId);
      const headers = new Headers({ cookie });

      await ctx.auth.api.setActiveOrganization({ body: { organizationId: family.id }, headers });

      const rows = await ctx.db.select().from(session).where(eq(session.userId, userId));
      // Cookie, выданный signUpEmail, остаётся действующим: cookieCache выключен (R-8).
      const current = await ctx.auth.api.getSession({ headers });

      expect(rows).toEqual([expect.objectContaining({ activeOrganizationId: family.id })]);
      expect(current?.user.id).toBe(userId);
      expect(current?.session.activeOrganizationId).toBe(family.id);
    });

    it('T012 [NV-1]: setActiveOrganization без cookie сессии отклоняется — 401', async () => {
      const { userId } = await signUp();
      const family = await createFamilyFor(userId);

      const result = await failureOf(
        ctx.auth.api.setActiveOrganization({
          body: { organizationId: family.id },
          headers: new Headers(),
        }),
      );

      expect(result).toMatchObject({ status: 401 });
    });

    it('T012 [NV-1] N-SEC-02: чужая семья — 403 USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION, активной чужая семья не становится', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const cookie = await sessionCookie(ctx, a.member);
      const headers = new Headers({ cookie });

      const result = await failureOf(
        ctx.auth.api.setActiveOrganization({ body: { organizationId: b.family.id }, headers }),
      );

      const current = await ctx.auth.api.getSession({ headers });

      expect(result).toEqual({ status: 403, code: 'USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION' });
      expect(current?.session.activeOrganizationId).not.toBe(b.family.id);
    });
  });

  describe('[NV-6] organizationHooks.afterAddMember', () => {
    it('T012 [NV-6] FR-026: хук вызывается из createOrganization — профиль создателя с именем и языком из runWithProfileInput', async () => {
      const { userId } = await signUp();

      const family = await runWithProfileInput({ displayName: 'Анна', language: 'ru' }, () =>
        ctx.auth.api.createOrganization({ body: { userId, name: 'Семья', slug: randomUUID() } }),
      );

      const profiles = await ctx.db.select().from(profile);

      expect(profiles).toEqual([
        expect.objectContaining({
          userId,
          familyId: family.id,
          displayName: 'Анна',
          language: 'ru',
          managedByProfileId: null,
        }),
      ]);
    });

    it('T012 [NV-6] FR-026: хук вызывается из addMember — профиль вступившего с именем и языком из runWithProfileInput', async () => {
      const { family } = await createFamily(ctx);
      const { userId } = await signUp();

      await runWithProfileInput({ displayName: 'Пётр', language: 'en' }, () =>
        ctx.auth.api.addMember({
          body: { userId, organizationId: family.id, role: 'member' },
        }),
      );

      const members = await ctx.db.select().from(member).where(eq(member.userId, userId));
      const profiles = await ctx.db.select().from(profile).where(eq(profile.userId, userId));

      expect(members).toEqual([
        expect.objectContaining({ organizationId: family.id, role: 'member' }),
      ]);
      expect(profiles).toEqual([
        expect.objectContaining({ familyId: family.id, displayName: 'Пётр', language: 'en' }),
      ]);
    });
  });

  describe('F-05 afterAddMember вне runWithProfileInput', () => {
    it('F-05 FR-026: createOrganization без runWithProfileInput → ошибка, профиль с языком по умолчанию не создаётся', async () => {
      const { userId } = await signUp();

      await expect(
        ctx.auth.api.createOrganization({ body: { userId, name: 'Семья', slug: randomUUID() } }),
      ).rejects.toThrow();

      expect(await ctx.db.select().from(profile)).toEqual([]);
    });

    it('F-05 FR-026: addMember без runWithProfileInput → ошибка, профиль вступившего не создаётся', async () => {
      const { family, admin } = await createFamily(ctx);
      const { userId } = await signUp();

      await expect(
        ctx.auth.api.addMember({ body: { userId, organizationId: family.id, role: 'member' } }),
      ).rejects.toThrow();

      const profiles = await ctx.db.select({ userId: profile.userId }).from(profile);

      // Остался только профиль администратора, созданный фабрикой.
      expect(profiles).toEqual([{ userId: admin.userId }]);
    });
  });

  describe('[NV-3] sendResetPassword и AsyncLocalStorage', () => {
    it('T012 [NV-3] R-6: sendResetPassword получает token; токен перехватывается через AsyncLocalStorage до возврата requestPasswordReset', async () => {
      const { admin } = await createFamily(ctx);
      const auth = createResetAuth();
      const capture: ResetCapture = { calls: 0 };

      const response = await resetCapture.run(capture, () =>
        auth.api.requestPasswordReset({ body: { email: admin.email } }),
      );

      expect(response).toMatchObject({ status: true });
      expect(capture.calls).toBe(1);
      expect(capture.userId).toBe(admin.userId);
      expect(typeof capture.token).toBe('string');
      // N-SEC-05: не менее 128 бит; 24 символа из алфавита [A-Za-z0-9] — около 142 бит.
      expect(capture.token).toMatch(/^[A-Za-z0-9_-]{24,128}$/);
    });

    it('T012 [NV-3] R-6: параллельные выпуски не смешивают токены разных участников', async () => {
      const { family, admin } = await createFamily(ctx);
      const other = await addMember(ctx, family);
      const auth = createResetAuth();
      const first: ResetCapture = { calls: 0 };
      const second: ResetCapture = { calls: 0 };

      await Promise.all([
        resetCapture.run(first, () =>
          auth.api.requestPasswordReset({ body: { email: admin.email } }),
        ),
        resetCapture.run(second, () =>
          auth.api.requestPasswordReset({ body: { email: other.email } }),
        ),
      ]);

      expect(first).toMatchObject({ calls: 1, userId: admin.userId });
      expect(second).toMatchObject({ calls: 1, userId: other.userId });
      expect(first.token).not.toBe(second.token);
    });

    it('T012 [NV-3] R-6: для неизвестного email requestPasswordReset отвечает успехом и не вызывает sendResetPassword', async () => {
      const auth = createResetAuth();
      const capture: ResetCapture = { calls: 0 };

      const response = await resetCapture.run(capture, () =>
        auth.api.requestPasswordReset({ body: { email: 'nobody@example.test' } }),
      );

      expect(response).toMatchObject({ status: true });
      expect(capture.calls).toBe(0);
      expect(await ctx.db.select().from(verification)).toEqual([]);
    });

    it('T012 [NV-3] R-6: без sendResetPassword requestPasswordReset — 400 RESET_PASSWORD_DISABLED', async () => {
      const { admin } = await createFamily(ctx);
      // Колбэк убран явно: тест не зависит от того, задан ли он в createAuth().
      const auth = betterAuth({
        ...ctx.auth.options,
        emailAndPassword: { ...ctx.auth.options.emailAndPassword, sendResetPassword: undefined },
      });

      const result = await failureOf(
        auth.api.requestPasswordReset({ body: { email: admin.email } }),
      );

      expect(result).toEqual({ status: 400, code: 'RESET_PASSWORD_DISABLED' });
    });
  });

  describe('[NV-4] строка verification при storeIdentifier: hashed', () => {
    it('T012 [NV-4] R-6: identifier — SHA-256 (base64url) от «reset-password:<token>», value — user.id, срок 24 ч; строка находится по value = user.id', async () => {
      const { admin } = await createFamily(ctx);
      const auth = createResetAuth();
      const before = Date.now();

      const token = await issueResetToken(auth, admin.email);

      const rows = await ctx.db
        .select()
        .from(verification)
        .where(eq(verification.value, admin.userId));

      expect(rows).toHaveLength(1);
      expect(rows[0]!.value).toBe(admin.userId);
      expect(rows[0]!.identifier).toBe(sha256Base64Url(`reset-password:${token}`));
      // D-08: токен в открытом виде не хранится.
      expect(rows[0]!.identifier).not.toContain(token);
      expect(rows[0]!.expiresAt.getTime()).toBeGreaterThanOrEqual(before + DAY_MS - MINUTE_MS);
      expect(rows[0]!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + DAY_MS + MINUTE_MS);
    });

    it('T012 [NV-4] FR-024: Better Auth сам не отзывает прежний токен — после повторного выпуска действуют обе строки', async () => {
      const { admin } = await createFamily(ctx);
      const auth = createResetAuth();

      const first = await issueResetToken(auth, admin.email);
      const second = await issueResetToken(auth, admin.email);

      const rows = await ctx.db
        .select()
        .from(verification)
        .where(eq(verification.value, admin.userId));

      expect(second).not.toBe(first);
      expect(rows).toHaveLength(2);

      const response = await request(auth, 'POST', '/reset-password', {
        body: { token: first, newPassword: NEW_PASSWORD },
      });

      expect(response.status).toBe(200);
    });

    it('T012 [NV-4] FR-024: удаление строк verification с value = user.id отзывает прежний токен — 400 INVALID_TOKEN; новый токен работает', async () => {
      const { admin } = await createFamily(ctx);
      const auth = createResetAuth();

      const first = await issueResetToken(auth, admin.email);
      await ctx.db.delete(verification).where(eq(verification.value, admin.userId));
      const second = await issueResetToken(auth, admin.email);

      const replaced = await request(auth, 'POST', '/reset-password', {
        body: { token: first, newPassword: NEW_PASSWORD },
      });
      const fresh = await request(auth, 'POST', '/reset-password', {
        body: { token: second, newPassword: NEW_PASSWORD },
      });

      expect(await errorOf(replaced)).toEqual({ status: 400, code: 'INVALID_TOKEN' });
      expect(fresh.status).toBe(200);
    });
  });

  describe('[NV-5] POST /reset-password', () => {
    it('T012 [NV-5] B-4: несуществующий токен — 400 INVALID_TOKEN', async () => {
      const response = await request(ctx.auth, 'POST', '/reset-password', {
        body: { token: 'unknown-token-000000000000', newPassword: NEW_PASSWORD },
      });

      expect(await errorOf(response)).toEqual({ status: 400, code: 'INVALID_TOKEN' });
    });

    it('T012 [NV-5] B-4: запрос без токена — 400 INVALID_TOKEN', async () => {
      const response = await request(ctx.auth, 'POST', '/reset-password', {
        body: { newPassword: NEW_PASSWORD },
      });

      expect(await errorOf(response)).toEqual({ status: 400, code: 'INVALID_TOKEN' });
    });

    it('T012 [NV-5] B-4, FR-025: пароль короче 10 символов — 400 PASSWORD_TOO_SHORT, токен не расходуется', async () => {
      const { admin } = await createFamily(ctx);
      const auth = createResetAuth();
      const token = await issueResetToken(auth, admin.email);

      const short = await request(auth, 'POST', '/reset-password', {
        body: { token, newPassword: 'short-009' },
      });
      const retry = await request(auth, 'POST', '/reset-password', {
        body: { token, newPassword: 'exactly-10' },
      });

      expect(await errorOf(short)).toEqual({ status: 400, code: 'PASSWORD_TOO_SHORT' });
      expect(retry.status).toBe(200);
    });

    it('T012 [NV-5] B-4: длина пароля проверяется раньше токена — короткий пароль с неверным токеном даёт 400 PASSWORD_TOO_SHORT', async () => {
      const response = await request(ctx.auth, 'POST', '/reset-password', {
        body: { token: 'unknown-token-000000000000', newPassword: 'short-009' },
      });

      expect(await errorOf(response)).toEqual({ status: 400, code: 'PASSWORD_TOO_SHORT' });
    });

    it('T012 [NV-5] B-4: успех — 200 { status: true }; повтор с тем же токеном — 400 INVALID_TOKEN (FR-022)', async () => {
      const { admin } = await createFamily(ctx);
      const auth = createResetAuth();
      const token = await issueResetToken(auth, admin.email);

      const first = await request(auth, 'POST', '/reset-password', {
        body: { token, newPassword: NEW_PASSWORD },
      });
      const firstBody: unknown = await first.json();
      const second = await request(auth, 'POST', '/reset-password', {
        body: { token, newPassword: 'contract-password-03' },
      });

      expect(first.status).toBe(200);
      expect(firstBody).toEqual({ status: true });
      expect(await errorOf(second)).toEqual({ status: 400, code: 'INVALID_TOKEN' });
    });

    it('T012 [NV-5] B-4, FR-023: токен старше 24 ч — 400 INVALID_TOKEN', async () => {
      const { admin } = await createFamily(ctx);
      const auth = createResetAuth();
      const token = await issueResetToken(auth, admin.email);

      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + DAY_MS + MINUTE_MS });

      const response = await request(auth, 'POST', '/reset-password', {
        body: { token, newPassword: NEW_PASSWORD },
      });

      expect(await errorOf(response)).toEqual({ status: 400, code: 'INVALID_TOKEN' });
    });

    it('T012 [NV-5] B-4, FR-023: токен за минуту до истечения 24 ч ещё действует', async () => {
      const { admin } = await createFamily(ctx);
      const auth = createResetAuth();
      const token = await issueResetToken(auth, admin.email);

      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + DAY_MS - MINUTE_MS });

      const response = await request(auth, 'POST', '/reset-password', {
        body: { token, newPassword: NEW_PASSWORD },
      });

      expect(response.status).toBe(200);
    });
  });

  describe('сброс пароля и сессии', () => {
    it('T012 FR-022, AC-8: после resetPassword прежние сессии недействительны, старый пароль не подходит, новый подходит', async () => {
      const { admin } = await createFamily(ctx);
      const auth = createResetAuth();
      const firstCookie = await sessionCookie(ctx, admin);
      const secondCookie = await sessionCookie(ctx, admin);
      const token = await issueResetToken(auth, admin.email);

      await auth.api.resetPassword({ body: { token, newPassword: NEW_PASSWORD } });

      const sessions = await ctx.db.select().from(session).where(eq(session.userId, admin.userId));
      const first = await ctx.auth.api.getSession({
        headers: new Headers({ cookie: firstCookie }),
      });
      const second = await ctx.auth.api.getSession({
        headers: new Headers({ cookie: secondCookie }),
      });
      const oldPassword = await failureOf(
        ctx.auth.api.signInEmail({ body: { email: admin.email, password: admin.password } }),
      );
      const newPassword = await failureOf(
        ctx.auth.api.signInEmail({ body: { email: admin.email, password: NEW_PASSWORD } }),
      );

      expect(sessions).toEqual([]);
      expect(first).toBeNull();
      expect(second).toBeNull();
      expect(oldPassword).toEqual({ status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' });
      expect(newPassword).toBe('resolved');
    });

    it('T012 FR-022: сброс пароля не затрагивает сессии других участников', async () => {
      const { family, admin } = await createFamily(ctx);
      const other = await addMember(ctx, family);
      const auth = createResetAuth();
      const otherCookie = await sessionCookie(ctx, other);
      const token = await issueResetToken(auth, admin.email);

      await auth.api.resetPassword({ body: { token, newPassword: NEW_PASSWORD } });

      const current = await ctx.auth.api.getSession({
        headers: new Headers({ cookie: otherCookie }),
      });

      expect(current?.user.id).toBe(other.userId);
    });
  });

  describe('signUpEmail', () => {
    it('T012 R-10, FR-035: signUpEmail с занятым email бросает APIError 422 USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL, второй аккаунт не создаётся', async () => {
      const { email } = await signUp();

      const result = await failureOf(
        ctx.auth.api.signUpEmail({ body: { email, password: PASSWORD, name: 'Двойник' } }),
      );

      expect(result).toEqual({ status: 422, code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL' });
      expect(await ctx.db.select().from(user)).toHaveLength(1);
    });

    it('T012 R-10, FR-005: email приводится к нижнему регистру; тот же email в другом регистре считается занятым', async () => {
      await ctx.auth.api.signUpEmail({
        body: { email: 'Mixed.Case@Example.Test', password: PASSWORD, name: 'Регистр' },
      });

      const result = await failureOf(
        ctx.auth.api.signUpEmail({
          body: { email: 'MIXED.CASE@EXAMPLE.TEST', password: PASSWORD, name: 'Двойник' },
        }),
      );
      const users = await ctx.db.select({ email: user.email }).from(user);

      expect(users).toEqual([{ email: 'mixed.case@example.test' }]);
      expect(result).toEqual({ status: 422, code: 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL' });
    });

    it('T012 FR-004: signUpEmail с паролем короче 10 символов — 400 PASSWORD_TOO_SHORT, аккаунт не создаётся', async () => {
      const result = await failureOf(
        ctx.auth.api.signUpEmail({
          body: { email: nextEmail(), password: 'short-009', name: 'Короткий' },
        }),
      );

      expect(result).toEqual({ status: 400, code: 'PASSWORD_TOO_SHORT' });
      expect(await ctx.db.select().from(user)).toEqual([]);
    });

    it('T012 R-4: signUpEmail создаёт сессию и возвращает cookie; активной семьи у неё нет', async () => {
      const { userId, cookie } = await signUp();

      const current = await ctx.auth.api.getSession({ headers: new Headers({ cookie }) });

      expect(cookie).not.toBe('');
      expect(current?.user.id).toBe(userId);
      expect(current?.session.activeOrganizationId ?? null).toBeNull();
    });
  });

  describe('signInEmail', () => {
    it('T012 R-10, FR-018: signInEmail для неизвестного email и для неверного пароля — одинаково 401 INVALID_EMAIL_OR_PASSWORD', async () => {
      const { admin } = await createFamily(ctx);

      const unknownEmail = await failureOf(
        ctx.auth.api.signInEmail({
          body: { email: 'nobody@example.test', password: admin.password },
        }),
      );
      const wrongPassword = await failureOf(
        ctx.auth.api.signInEmail({
          body: { email: admin.email, password: 'wrong-password-01' },
        }),
      );

      expect(unknownEmail).toEqual({ status: 401, code: 'INVALID_EMAIL_OR_PASSWORD' });
      expect(wrongPassword).toEqual(unknownEmail);
    });

    it('T012 B-1, FR-018: POST /sign-in/email — тела ответов для неизвестного email и неверного пароля совпадают', async () => {
      const { admin } = await createFamily(ctx);

      const unknownEmail = await request(ctx.auth, 'POST', '/sign-in/email', {
        body: { email: 'nobody@example.test', password: admin.password },
      });
      const wrongPassword = await request(ctx.auth, 'POST', '/sign-in/email', {
        body: { email: admin.email, password: 'wrong-password-01' },
      });
      const unknownBody: unknown = await unknownEmail.json();
      const wrongBody: unknown = await wrongPassword.json();

      expect(unknownEmail.status).toBe(401);
      expect(wrongPassword.status).toBe(401);
      expect(unknownBody).toMatchObject({ code: 'INVALID_EMAIL_OR_PASSWORD' });
      expect(wrongBody).toEqual(unknownBody);
      expect(unknownEmail.headers.getSetCookie()).toEqual([]);
      expect(wrongPassword.headers.getSetCookie()).toEqual([]);
    });

    it('T012 B-1, R-8: POST /sign-in/email — 200 и cookie сессии с HttpOnly и SameSite=Lax', async () => {
      const { admin } = await createFamily(ctx);

      const response = await request(ctx.auth, 'POST', '/sign-in/email', {
        body: { email: admin.email, password: admin.password },
      });
      const cookies = response.headers.getSetCookie();
      const sessionCookieLine = cookies.find((line) => line.includes('session_token'));

      expect(response.status).toBe(200);
      expect(sessionCookieLine).toMatch(/;\s*HttpOnly/i);
      expect(sessionCookieLine).toMatch(/;\s*SameSite=Lax/i);
    });

    // T019, ADR-004: актор берёт семью из активной семьи сессии, а вход идёт напрямую
    // в auth.handler (R-5). Активную семью выставляет хук `databaseHooks.session.create.before`
    // в createAuth (R-18).
    it('T012 B-1, T019: сессия после POST /sign-in/email имеет активную семью участника', async () => {
      const { family, admin } = await createFamily(ctx);

      const response = await request(ctx.auth, 'POST', '/sign-in/email', {
        body: { email: admin.email, password: admin.password },
      });
      const cookie = cookieHeader(response.headers);
      const current = await ctx.auth.api.getSession({ headers: new Headers({ cookie }) });

      expect(current?.user.id).toBe(admin.userId);
      expect(current?.session.activeOrganizationId).toBe(family.id);
    });
  });

  describe('срок жизни сессии', () => {
    it('T012 R-8, FR-015: expiresAt новой сессии — сейчас + 30 дней', async () => {
      const { admin } = await createFamily(ctx);
      const before = Date.now();

      await sessionCookie(ctx, admin);

      const rows = await ctx.db.select().from(session).where(eq(session.userId, admin.userId));
      const [row] = rows;

      expect(rows).toHaveLength(1);
      expect(row!.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 30 * DAY_MS - MINUTE_MS);
      expect(row!.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 30 * DAY_MS + MINUTE_MS);
    });

    it('T012 R-8, FR-015: обращение через 2 дня продлевает сессию до «сейчас + 30 дней» (GET /get-session)', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const later = Date.now() + 2 * DAY_MS;

      vi.useFakeTimers({ toFake: ['Date'], now: later });

      const response = await request(ctx.auth, 'GET', '/get-session', { cookie });
      const rows = await ctx.db.select().from(session).where(eq(session.userId, admin.userId));
      const [row] = rows;

      expect(response.status).toBe(200);
      expect(rows).toHaveLength(1);
      expect(row!.expiresAt.getTime()).toBeGreaterThanOrEqual(later + 30 * DAY_MS - MINUTE_MS);
      expect(row!.expiresAt.getTime()).toBeLessThanOrEqual(later + 30 * DAY_MS + MINUTE_MS);
    });

    it('T012 R-8, FR-015: обращение раньше чем через сутки срок не продлевает', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const before = await ctx.db.select().from(session).where(eq(session.userId, admin.userId));
      const [initial] = before;

      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + DAY_MS / 2 });

      const response = await request(ctx.auth, 'GET', '/get-session', { cookie });
      const [row] = await ctx.db.select().from(session).where(eq(session.userId, admin.userId));

      expect(response.status).toBe(200);
      expect(before).toHaveLength(1);
      expect(row!.expiresAt.getTime()).toBe(initial!.expiresAt.getTime());
    });

    it('T012 R-8, FR-015: через 30 дней без обращений сессия недействительна', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);

      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 30 * DAY_MS + MINUTE_MS });

      const current = await ctx.auth.api.getSession({ headers: new Headers({ cookie }) });

      expect(current).toBeNull();
    });
  });
});

// T002 F7: поведение Better Auth 1.7.23 после прямой записи Drizzle (specs/005-admin-panel/research.md,
// R-3, NV-7…NV-12; P-1). Удаление, смена роли и отзыв ссылок сброса идут мимо auth.api.* (R-1):
// тест закрепляет, что Better Auth читает эти строки на каждом запросе и ничего не кеширует.
// Красный тест — расхождение с R-3, возврат на plan.
describe('T002 F7 контракт Better Auth 1.7.23: прямая запись', () => {
  let ctx: TestApp;
  let ipSequence = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Лимит входа — 5 / мин на IP + email (F1 R-7): каждый запрос идёт с нового адреса.
  function nextIp(): string {
    ipSequence += 1;

    return `203.0.${Math.floor(ipSequence / 250)}.${(ipSequence % 250) + 1}`;
  }

  function post(url: string, payload: unknown, cookie?: string) {
    const headers: Record<string, string> = { origin: ctx.config.appUrl };

    if (cookie) headers.cookie = cookie;

    return ctx.app.inject({
      method: 'POST',
      url,
      headers,
      remoteAddress: nextIp(),
      ...(payload === undefined ? {} : { payload: payload as object }),
    });
  }

  function signIn(email: string, password: string) {
    return post('/api/auth/sign-in/email', { email, password });
  }

  function resetPassword(token: string) {
    return post('/api/auth/reset-password', { token, newPassword: NEW_PASSWORD });
  }

  // Ссылка сброса E-5 F1; токен — фрагмент ссылки (F1 R-3).
  async function issueResetLink(actor: TestUser, target: TestUser): Promise<string> {
    const cookie = await sessionCookie(ctx, actor);
    const response = await post(
      `/api/family/members/${target.profileId}/password-reset`,
      undefined,
      cookie,
    );

    expect(response.statusCode).toBe(201);

    return new URL(response.json<{ url: string }>().url).hash.slice(1);
  }

  function getSession(cookie: string) {
    return ctx.auth.api.getSession({ headers: new Headers({ cookie }) });
  }

  async function deleteUser(target: TestUser): Promise<void> {
    await ctx.db.delete(user).where(eq(user.id, target.userId));
  }

  // Шаг 1 R-2 для цели-admin: все ссылки сброса семьи.
  async function deleteFamilyResetLinks(family: TestFamily): Promise<void> {
    await ctx.db.execute(
      sql`DELETE FROM verification WHERE value IN (SELECT user_id::text FROM member WHERE organization_id = ${family.id})`,
    );
  }

  async function setRole(target: TestUser, role: 'admin' | 'member'): Promise<void> {
    await ctx.db.update(member).set({ role }).where(eq(member.userId, target.userId));
  }

  function listInvitations(cookie: string) {
    return ctx.app.inject({ method: 'GET', url: '/api/invitations', headers: { cookie } });
  }

  it('T002 [NV-7] FR-012: строка user удалена прямым DELETE — getSession с прежней cookie возвращает null', async () => {
    const { family } = await createFamily(ctx);
    const target = await addMember(ctx, family);
    const cookie = await sessionCookie(ctx, target);

    expect((await getSession(cookie))?.user.id).toBe(target.userId);

    await deleteUser(target);

    expect(await getSession(cookie)).toBeNull();
    expect(await ctx.db.select().from(session).where(eq(session.userId, target.userId))).toEqual(
      [],
    );
  });

  it('T002 [NV-8] FR-013, AC-10: после удаления POST /api/auth/sign-in/email с прежними email и паролем — 401 INVALID_EMAIL_OR_PASSWORD, тело как у неизвестного email', async () => {
    const { family } = await createFamily(ctx);
    const target = await addMember(ctx, family);

    await deleteUser(target);

    const deleted = await signIn(target.email, target.password);
    const unknown = await signIn('nobody@example.test', target.password);

    expect(deleted.statusCode).toBe(401);
    expect(deleted.json<{ code?: unknown }>().code).toBe('INVALID_EMAIL_OR_PASSWORD');
    expect(unknown.statusCode).toBe(401);
    expect(deleted.json<unknown>()).toEqual(unknown.json<unknown>());
  });

  it('T002 [NV-9] FR-014, AC-11: после удаления auth.api.signUpEmail с тем же email создаёт аккаунт с новым user.id', async () => {
    const { family } = await createFamily(ctx);
    const target = await addMember(ctx, family);

    await deleteUser(target);

    const created = await ctx.auth.api.signUpEmail({
      body: { email: target.email, password: PASSWORD, name: 'Повтор' },
    });
    const rows = await ctx.db
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, target.email));

    expect(created.user.id).not.toBe(target.userId);
    expect(rows).toEqual([{ id: created.user.id }]);
  });

  it('T002 [NV-10] FR-003: member.role изменён прямым UPDATE — сессия действует, роль не кешируется: GET /api/invitations 200 после повышения, 403 после понижения без повторного входа', async () => {
    const { family } = await createFamily(ctx);
    const target = await addMember(ctx, family);
    const cookie = await sessionCookie(ctx, target);

    expect((await listInvitations(cookie)).statusCode).toBe(403);

    await setRole(target, 'admin');

    expect((await getSession(cookie))?.user.id).toBe(target.userId);
    expect((await listInvitations(cookie)).statusCode).toBe(200);

    await setRole(target, 'member');

    expect((await getSession(cookie))?.user.id).toBe(target.userId);
    expect((await listInvitations(cookie)).statusCode).toBe(403);
  });

  it('T002 [NV-11] Edge Cases: ссылка сброса E-5 хранится с value = user.id; после удаления строк verification и user — POST /api/auth/reset-password → 400 INVALID_TOKEN', async () => {
    const { family, admin } = await createFamily(ctx);
    const target = await addMember(ctx, family);
    const token = await issueResetLink(admin, target);

    const rows = await ctx.db
      .select({ value: verification.value })
      .from(verification)
      .where(eq(verification.value, target.userId));

    expect(rows).toEqual([{ value: target.userId }]);

    await ctx.db.delete(verification).where(eq(verification.value, target.userId));
    await deleteUser(target);

    const response = await resetPassword(token);

    expect(response.statusCode).toBe(400);
    expect(response.json<{ code?: unknown }>().code).toBe('INVALID_TOKEN');
  });

  it('T002 [NV-12] FR-042, R-2: value ссылки живого участника равен member.user_id::text; удаление ссылок семьи по подзапросу — 400 INVALID_TOKEN, прежний пароль действует; ссылка другой семьи действует', async () => {
    const { a, b } = await createTwoFamilies(ctx);
    const token = await issueResetLink(a.admin, a.member);
    const foreignToken = await issueResetLink(b.admin, b.member);

    const { rows } = await ctx.db.execute<{ matches: boolean }>(
      sql`SELECT EXISTS (SELECT 1 FROM verification v JOIN member m ON v.value = m.user_id::text WHERE m.organization_id = ${a.family.id} AND m.user_id = ${a.member.userId}) AS matches`,
    );

    expect(rows).toEqual([{ matches: true }]);

    await deleteFamilyResetLinks(a.family);

    const revoked = await resetPassword(token);
    const signedIn = await signIn(a.member.email, a.member.password);
    const foreign = await resetPassword(foreignToken);

    expect(revoked.statusCode).toBe(400);
    expect(revoked.json<{ code?: unknown }>().code).toBe('INVALID_TOKEN');
    expect(signedIn.statusCode).toBe(200);
    expect(await ctx.db.select().from(user).where(eq(user.id, a.member.userId))).toHaveLength(1);
    expect(foreign.statusCode).toBe(200);
  });
});
