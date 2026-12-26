import type { GoogleStatus } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { account, session, user, verification } from '../../db/schema/index.js';
import { buildLoggerOptions } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import {
  get,
  getMe,
  NEW_PASSWORD,
  nextIp,
  removeMember,
  resetPassword,
  send,
  signIn,
} from '../../test/family-requests.js';
import { memoryLog } from '../../test/feed-cleanup.js';
import {
  GOOGLE,
  GOOGLE_CODE,
  GOOGLE_TOKENS,
  type GoogleFlow,
  returnFromGoogle,
  startGoogle,
  stubGoogle,
} from '../../test/google.js';
import { cookieOf, expectEnvelope, setCookies } from '../../test/http.js';

// F13: GO-1…GO-4 и B-5 (specs/014-google-sign-in/contracts/api.md; spec.md, US1…US3). Тесты
// фиксируют и поведение Better Auth, на которое опирается ADR-016. Данные вымышленные (C14).

const SUB = 'google-sub-0001';

describe('F13 вход через Google', () => {
  const log = memoryLog();
  let ctx: TestApp;
  let family: TestFamily;
  let admin: TestUser;
  let member: TestUser;
  let cookie: string;

  beforeAll(async () => {
    ctx = await createTestApp(
      { logger: { ...buildLoggerOptions(), level: 'trace', stream: log.stream } },
      { google: GOOGLE },
    );
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    ({ family, admin } = await createFamily(ctx));
    member = await addMember(ctx, family);
    cookie = await sessionCookie(ctx, member);
    log.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  afterAll(async () => {
    await ctx.close();
  });

  const status = async (as?: string) =>
    (await get(ctx, '/api/google', as ?? '')).json<GoogleStatus>();
  const googleRows = () => ctx.db.select().from(account).where(eq(account.providerId, 'google'));
  const sessions = () => ctx.db.select().from(session);
  const page = (path: string) => `${ctx.config.appUrl}${path}`;
  const finish = (flow: GoogleFlow, query: Record<string, string> = { code: GOOGLE_CODE }) =>
    returnFromGoogle(ctx, { state: flow.state, ...query }, flow.cookie);

  async function link(as = cookie, identity = { sub: SUB, email: member.email }) {
    stubGoogle(identity);
    return finish(await startGoogle(ctx, 'link', as));
  }

  async function signInWithGoogle(identity: Parameters<typeof stubGoogle>[0]) {
    stubGoogle(identity);
    return finish(await startGoogle(ctx, 'sign-in'));
  }

  describe('US1: привязка в настройках', () => {
    it('US1.1: привязка своего адреса → настройки, состояние «привязан» только у себя; токены Google не хранятся (FR-006)', async () => {
      expect(await status(cookie)).toEqual({ available: true, linked: false });

      const response = await link();

      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toBe(page('/settings'));
      expect(await status(cookie)).toEqual({ available: true, linked: true });
      expect(await status(await sessionCookie(ctx, admin))).toEqual({
        available: true,
        linked: false,
      });
      const rows = await googleRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        userId: member.userId,
        accountId: SUB,
        accessToken: null,
        refreshToken: null,
        idToken: null,
        accessTokenExpiresAt: null,
        refreshTokenExpiresAt: null,
        scope: null,
        password: null,
      });
    });

    it('US1.1: повторная привязка — та же строка, токенов нет', async () => {
      await link();
      expect((await link()).headers.location).toBe(page('/settings'));
      const rows = await googleRows();
      expect(rows).toHaveLength(1);
      expect(JSON.stringify(rows)).not.toContain(GOOGLE_TOKENS.access);
    });

    it('US1.2: регистр email не важен; другой адрес — отказ, привязки нет (R-GOO-02)', async () => {
      const other = await link(cookie, { sub: SUB, email: 'other@example.test' });
      expect(other.headers.location).toBe(page('/settings?google=other_email'));
      expect(await googleRows()).toEqual([]);

      const upper = await link(cookie, { sub: SUB, email: member.email.toUpperCase() });
      expect(upper.headers.location).toBe(page('/settings'));
    });

    it('US1.3: адрес не подтверждён в Google — отказ', async () => {
      stubGoogle({ sub: SUB, email: member.email, email_verified: false });
      const response = await finish(await startGoogle(ctx, 'link', cookie));

      expect(response.headers.location).toBe(page('/settings?google=failed'));
      expect(await googleRows()).toEqual([]);
    });

    it('US1.4: отвязка — вход через Google не действует, пароль действует; повтор — 204; чужая привязка цела', async () => {
      await link();
      const adminCookie = await sessionCookie(ctx, admin);
      await link(adminCookie, { sub: 'google-sub-0002', email: admin.email });

      for (let attempt = 0; attempt < 2; attempt += 1) {
        const response = await send(ctx, 'DELETE', '/api/google/link', undefined, { cookie });
        expect(response.statusCode).toBe(204);
      }

      expect((await googleRows()).map(({ userId }) => userId)).toEqual([admin.userId]);
      const refused = await signInWithGoogle({ sub: SUB, email: member.email });
      expect(refused.headers.location).toBe(page('/login?google=not_linked'));
      expect((await signIn(ctx, member.email, member.password)).statusCode).toBe(200);
    });

    it('US1.5: сессия завершена до возврата из Google — привязки нет (FR-004)', async () => {
      stubGoogle({ sub: SUB, email: member.email });
      const flow = await startGoogle(ctx, 'link', cookie);
      await send(ctx, 'POST', '/api/auth/sign-out', {}, { cookie });

      const response = await finish(flow);

      expect(response.headers.location).toBe(page('/login?google=failed'));
      expect(await googleRows()).toEqual([]);
    });

    it('без сессии GO-3 и GO-4 — 401', async () => {
      expectEnvelope(await send(ctx, 'POST', '/api/google/link'), 401, 'UNAUTHENTICATED');
      expectEnvelope(await send(ctx, 'DELETE', '/api/google/link'), 401, 'UNAUTHENTICATED');
    });
  });

  describe('US2: вход', () => {
    it('US2.1: привязанный Google → новая сессия участника в его семье', async () => {
      await link();
      const response = await signInWithGoogle({ sub: SUB, email: member.email });

      expect(response.statusCode).toBe(302);
      expect(response.headers.location).toBe(page('/?google=signed_in'));
      const me = await getMe(ctx, cookieOf(response));
      expect(me.json()).toMatchObject({
        user: { id: member.userId },
        family: { id: family.id },
        role: 'member',
      });
      expect(JSON.stringify(await googleRows())).not.toContain(GOOGLE_TOKENS.access);
    });

    it('US2.1: адрес в Google сменился — вход по тому же аккаунту Google; email аккаунта прежний', async () => {
      await link();
      const response = await signInWithGoogle({ sub: SUB, email: 'renamed@example.test' });

      expect((await getMe(ctx, cookieOf(response))).json()).toMatchObject({
        user: { id: member.userId, email: member.email },
      });
    });

    it('US2.2: email аккаунта без привязки и неизвестный email — один и тот же отказ; ни сессии, ни аккаунта, ни привязки (R-GOO-01, R-GOO-03)', async () => {
      const users = await ctx.db.select().from(user);
      const before = await sessions();

      const known = await signInWithGoogle({ sub: SUB, email: member.email });
      const unknown = await signInWithGoogle({ sub: 'sub-9', email: 'stranger@example.test' });

      for (const response of [known, unknown]) {
        expect(response.statusCode).toBe(302);
        expect(response.headers.location).toBe(page('/login?google=not_linked'));
      }
      expect(await ctx.db.select().from(user)).toEqual(users);
      expect(await sessions()).toEqual(before);
      expect(await googleRows()).toEqual([]);
    });

    it('US2.2: подтверждённый email аккаунта привязки не заменяет — отказ, привязки нет (R-GOO-01)', async () => {
      await ctx.db.update(user).set({ emailVerified: true }).where(eq(user.id, member.userId));
      const response = await signInWithGoogle({ sub: SUB, email: member.email });

      expect(response.headers.location).toBe(page('/login?google=not_linked'));
      expect(await googleRows()).toEqual([]);
    });

    it('US2.3: отказ на странице Google — страница входа без сообщения', async () => {
      const response = await finish(await startGoogle(ctx, 'sign-in'), { error: 'access_denied' });

      expect(response.headers.location).toBe(page('/login'));
    });

    it('US2.4: участник удалён из семьи — входа нет', async () => {
      await link();
      const adminCookie = await sessionCookie(ctx, admin);
      const removed = await removeMember(ctx, member.profileId, { cookie: adminCookie });
      expect(removed.statusCode).toBe(204);
      expect(await googleRows()).toEqual([]);

      const response = await signInWithGoogle({ sub: SUB, email: member.email });
      expect(response.headers.location).toBe(page('/login?google=not_linked'));
    });

    it('смена пароля завершает сессии и снимает привязку; чужая цела (R-GOO-05)', async () => {
      await link();
      const adminCookie = await sessionCookie(ctx, admin);
      const issued = await send(
        ctx,
        'POST',
        `/api/family/members/${member.profileId}/password-reset`,
        undefined,
        { cookie: adminCookie },
      );
      const token = new URL(issued.json<{ url: string }>().url).hash.slice(1);
      await link(adminCookie, { sub: 'google-sub-0002', email: admin.email });
      const signingIn = await startGoogle(ctx, 'sign-in');
      const linking = await startGoogle(ctx, 'link', cookie);

      expect((await resetPassword(ctx, token)).statusCode).toBe(200);

      expect((await getMe(ctx, cookie)).statusCode).toBe(401);
      expect((await signIn(ctx, member.email, NEW_PASSWORD)).statusCode).toBe(200);
      expect((await googleRows()).map(({ userId }) => userId)).toEqual([admin.userId]);
      stubGoogle({ sub: SUB, email: member.email });
      expect((await finish(signingIn)).headers.location).toBe(page('/login?google=not_linked'));
      expect((await finish(linking)).headers.location).toBe(page('/login?google=failed'));
      expect(await googleRows()).toHaveLength(1);
    });

    it('вход при открытой сессии другого участника заменяет её; отказ возвращает в настройки', async () => {
      await link();
      const adminCookie = await sessionCookie(ctx, admin);
      const withAdmin = async (identity: Parameters<typeof stubGoogle>[0], query = {}) => {
        stubGoogle(identity);
        const flow = await startGoogle(ctx, 'sign-in');
        return returnFromGoogle(
          ctx,
          { state: flow.state, code: GOOGLE_CODE, ...query },
          `${adminCookie}; ${flow.cookie}`,
        );
      };

      const replaced = await withAdmin({ sub: SUB, email: member.email });
      expect((await getMe(ctx, cookieOf(replaced))).json()).toMatchObject({
        user: { id: member.userId },
      });
      const refused = await withAdmin({ sub: 'sub-9', email: 'stranger@example.test' });
      expect(refused.headers.location).toBe(page('/settings?google=not_linked'));
      const cancelled = await withAdmin('failure', { error: 'access_denied' });
      expect(cancelled.headers.location).toBe(page('/settings'));
    });
  });

  describe('защита перехода (FR-003, FR-005)', () => {
    it('адрес Google: только openid и email, PKCE, адрес возврата приложения, выбор аккаунта', async () => {
      const { url } = await startGoogle(ctx, 'sign-in');

      expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
      const query = Object.fromEntries(url.searchParams);
      expect(query).toMatchObject({
        client_id: GOOGLE.clientId,
        redirect_uri: page('/api/auth/callback/google'),
        response_type: 'code',
        code_challenge_method: 'S256',
        prompt: 'select_account',
      });
      expect(query.scope?.split(' ').sort()).toEqual(['email', 'openid']);
      expect(query).not.toHaveProperty('include_granted_scopes');
      expect(url.href).not.toContain(GOOGLE.clientSecret);
    });

    it('обмен кода несёт code_verifier и тот же адрес возврата', async () => {
      const requests = stubGoogle({ sub: SUB, email: member.email });
      await finish(await startGoogle(ctx, 'link', cookie));

      expect(requests).toHaveLength(1);
      expect(requests[0]!.get('code')).toBe(GOOGLE_CODE);
      expect(requests[0]!.get('code_verifier')?.length).toBeGreaterThanOrEqual(43);
      expect(requests[0]!.get('redirect_uri')).toBe(page('/api/auth/callback/google'));
    });

    it('чужой браузер, повтор, чужое состояние и пустой возврат — отказ без обмена кода и сессии', async () => {
      await link();
      const before = (await sessions()).length;

      const stolen = await startGoogle(ctx, 'sign-in');
      const requests = stubGoogle({ sub: SUB, email: member.email });
      const query = { state: stolen.state, code: GOOGLE_CODE };
      const other = await startGoogle(ctx, 'sign-in');
      const refused = [
        await returnFromGoogle(ctx, query),
        await returnFromGoogle(ctx, query, other.cookie),
        await returnFromGoogle(ctx, { state: 'unknown', code: GOOGLE_CODE }, stolen.cookie),
        await returnFromGoogle(ctx, {}),
      ];
      for (const response of refused) {
        expect(response.headers.location).toBe(page('/login?google=failed'));
      }
      expect(requests).toEqual([]);
      expect(await sessions()).toHaveLength(before);

      expect((await finish(other)).headers.location).toBe(page('/?google=signed_in'));
      expect((await finish(other)).headers.location).toBe(page('/login?google=failed'));
    });

    it('cookie состояния — на 5 минут, недоступна скриптам, SameSite=Lax', async () => {
      const response = await send(ctx, 'POST', '/api/google/sign-in');
      const [line, ...rest] = setCookies(response);

      expect(rest).toEqual([]);
      expect(line).toMatch(/Max-Age=300/);
      expect(line).toMatch(/HttpOnly/);
      expect(line).toMatch(/SameSite=Lax/);
    });

    it('состояние старше 10 минут — отказ', async () => {
      await link();
      const flow = await startGoogle(ctx, 'sign-in');
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 11 * 60_000 });

      expect((await finish(flow)).headers.location).toBe(page('/login?google=failed'));
    });

    it('состояние привязки не входит в аккаунт: вошедший другой участник привязку себе не получает', async () => {
      stubGoogle({ sub: SUB, email: member.email });
      const flow = await startGoogle(ctx, 'link', cookie);
      const adminCookie = await sessionCookie(ctx, admin);
      const state = flow.cookie.slice(cookie.length + 2);

      const response = await returnFromGoogle(
        ctx,
        { state: flow.state, code: GOOGLE_CODE },
        `${adminCookie}; ${state}`,
      );

      expect(response.headers.location).toBe(page('/settings'));
      expect((await getMe(ctx, adminCookie)).json()).toMatchObject({ user: { id: admin.userId } });
      expect((await googleRows()).map(({ userId }) => userId)).toEqual([member.userId]);
      expect(await status(adminCookie)).toEqual({ available: true, linked: false });
    });

    it('Google отказал в обмене кода — «не удалось», без сессии', async () => {
      await link();
      const response = await signInWithGoogle('failure');

      expect(response.headers.location).toBe(page('/login?google=failed'));
    });

    it('параметры адреса возврата в страницу не попадают', async () => {
      const response = await finish(await startGoogle(ctx, 'sign-in'), {
        error: 'evil_code',
        error_description: 'позвоните по номеру',
      });

      expect(response.headers.location).toBe(page('/login?google=failed'));
    });

    it('чужой Origin — отказ; роуты Better Auth для Google закрыты', async () => {
      const foreign = { origin: 'https://evil.example.com', cookie };
      for (const path of ['sign-in', 'link']) {
        expectEnvelope(
          await send(ctx, 'POST', `/api/google/${path}`, undefined, foreign),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
      }
      const body = { provider: 'google', callbackURL: '/' };
      for (const path of ['sign-in/social', 'link-social', 'unlink-account', 'callback/google']) {
        expectEnvelope(
          await send(ctx, 'POST', `/api/auth/${path}`, body, { cookie }),
          404,
          'NOT_FOUND',
        );
      }
    });

    it('лимиты: GO-2 и B-5 — 30 в минуту на адрес, GO-3 — 10 на пользователя (FR-009)', async () => {
      const ip = nextIp();
      const until429 = async (run: () => Promise<{ statusCode: number }>) => {
        for (let count = 0; count < 40; count += 1) {
          if ((await run()).statusCode === 429) return count;
        }
        return undefined;
      };

      expect(
        await until429(() => send(ctx, 'POST', '/api/google/sign-in', undefined, { ip })),
      ).toBe(30);
      expect(
        await until429(() =>
          ctx.app.inject({ url: '/api/auth/callback/google', remoteAddress: ip }),
        ),
      ).toBe(30);
      expect(
        await until429(() => send(ctx, 'POST', '/api/google/link', undefined, { cookie })),
      ).toBe(10);
    });
  });

  it('FR-007: код, состояние, токены, секрет и email в журнал не попадают', async () => {
    stubGoogle({ sub: SUB, email: member.email });
    const flow = await startGoogle(ctx, 'link', cookie);
    await finish(flow);
    await signInWithGoogle({ sub: 'sub-9', email: 'stranger@example.test' });
    const failed = await startGoogle(ctx, 'sign-in');
    stubGoogle('failure');
    await finish(failed);

    const text = log.text();
    expect(text).toContain('"url":"/api/auth/callback/google"');
    for (const secret of [
      GOOGLE_CODE,
      flow.state,
      failed.state,
      ...Object.values(GOOGLE_TOKENS),
      GOOGLE.clientSecret,
      member.email,
      'stranger@example.test',
      SUB,
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it('ключ поиска состояния OAuth в БД — под хешем', async () => {
    const { state } = await startGoogle(ctx, 'sign-in');
    const [row] = await ctx.db.select().from(verification);

    expect(row!.identifier).not.toContain(state);
  });
});

describe('F13 US3: Google не настроен', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('US3.1: GO-1 — available: false; GO-2, GO-3 и B-5 — 404; прежнюю привязку видно и можно снять', async () => {
    const { admin } = await createFamily(ctx);
    const cookie = await sessionCookie(ctx, admin);

    const status = async () => (await get(ctx, '/api/google', cookie)).json<GoogleStatus>();
    expect(await status()).toEqual({ available: false, linked: false });
    await ctx.db.insert(account).values({
      userId: admin.userId,
      providerId: 'google',
      accountId: SUB,
      updatedAt: new Date(),
    });
    expect(await status()).toEqual({ available: false, linked: true });
    for (const path of ['sign-in', 'link']) {
      expectEnvelope(
        await send(ctx, 'POST', `/api/google/${path}`, undefined, { cookie }),
        404,
        'NOT_FOUND',
      );
    }
    expectEnvelope(await returnFromGoogle(ctx, { code: 'x', state: 'y' }), 404, 'NOT_FOUND');
    expect((await send(ctx, 'DELETE', '/api/google/link', undefined, { cookie })).statusCode).toBe(
      204,
    );
    expect(await status()).toEqual({ available: false, linked: false });
  });
});
