import { randomUUID } from 'node:crypto';

import { errorEnvelopeSchema, type ErrorEnvelope } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import Fastify, { type FastifyInstance, type LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Actor } from '../authz/policy.js';
import { profile, session } from '../db/schema/index.js';
import { registerErrorHandling } from '../plugins/errors.js';
import { limitByUser, registerRateLimit } from '../plugins/rate-limit.js';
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
import { getActor, registerSession, requireActor } from './session.js';

// T019. Источник: specs/001-auth-family/tasks.md T019; contracts/api.md, «Общие правила»
// (FR-017: роут «сессия» без сессии → 401 UNAUTHENTICATED); ADR-004, N-SEC-02 (граница семьи);
// research.md R-7 (ключ лимита — пользователь), R-8 (срок сессии).

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
// Фиктивное значение только для тестов (C14).
const PASSWORD = 'session-password-01';

type ProbeBody = { actor: Actor | null };

describe('T019 сессия → Actor', () => {
  let ctx: TestContext;
  const apps: FastifyInstance[] = [];

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // /api/probe — getActor напрямую; /api/hooked — request.actor из хука registerSession;
  // /api/whoami — защищённый роут с requireActor.
  function buildTestApp() {
    const app = Fastify();
    apps.push(app);
    registerErrorHandling(app);
    registerSession(app, { auth: ctx.auth, db: ctx.db });

    app.get('/api/probe', async (request) => ({
      actor: await getActor(request, { auth: ctx.auth, db: ctx.db }),
    }));
    app.get('/api/hooked', (request) => ({ actor: request.actor }));
    app.get('/api/whoami', (request) => requireActor(request));

    return app;
  }

  function get(app: FastifyInstance, url: string, cookie?: string) {
    return app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
  }

  function expectedActor(user: TestUser, family: TestFamily): Actor {
    return {
      userId: user.userId,
      profileId: user.profileId,
      familyId: family.id,
      role: user.role,
    };
  }

  async function expectActor(app: FastifyInstance, cookie: string, expected: Actor) {
    const probe = await get(app, '/api/probe', cookie);
    const hooked = await get(app, '/api/hooked', cookie);
    const whoami = await get(app, '/api/whoami', cookie);

    expect(probe.statusCode).toBe(200);
    // Строгое равенство: в акторе нет лишних полей (email, токен сессии — C14).
    expect(probe.json<ProbeBody>()).toEqual({ actor: expected });
    expect(hooked.json<ProbeBody>()).toEqual({ actor: expected });
    expect(whoami.statusCode).toBe(200);
    expect(whoami.json<Actor>()).toEqual(expected);
  }

  async function expectNoActor(app: FastifyInstance, cookie?: string) {
    const probe = await get(app, '/api/probe', cookie);
    const hooked = await get(app, '/api/hooked', cookie);
    const whoami = await get(app, '/api/whoami', cookie);
    const body = whoami.json<ErrorEnvelope>();

    expect(probe.statusCode).toBe(200);
    expect(probe.json<ProbeBody>()).toEqual({ actor: null });
    // Хук сам запрос не отклоняет: открытый роут без сессии отвечает 200.
    expect(hooked.statusCode).toBe(200);
    expect(hooked.json<ProbeBody>()).toEqual({ actor: null });
    expect(whoami.statusCode).toBe(401);
    expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
    expect(body).toEqual({ error: { code: 'UNAUTHENTICATED', message: 'UNAUTHENTICATED' } });
  }

  // Вход так, как его передаст роут /api/auth/* (R-5): без ручного setActiveOrganization.
  async function signInViaHandler(user: TestUser): Promise<string> {
    const response = await ctx.auth.handler(
      new Request(`${ctx.config.appUrl}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { origin: ctx.config.appUrl, 'content-type': 'application/json' },
        body: JSON.stringify({ email: user.email, password: user.password }),
      }),
    );

    expect(response.status).toBe(200);

    return cookieHeader(response.headers);
  }

  // Аккаунт без участия в семье; cookie — сессия, созданная регистрацией.
  async function signUpWithoutFamily() {
    const { headers, response } = await ctx.auth.api.signUpEmail({
      body: { email: 'loner@example.test', password: PASSWORD, name: 'Без семьи' },
      returnHeaders: true,
    });

    return { userId: response.user.id, cookie: cookieHeader(headers) };
  }

  describe('актор участника', () => {
    it('T019 ADR-004: admin → userId, profileId, familyId, role = admin', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);

      await expectActor(buildTestApp(), cookie, expectedActor(admin, family));
    });

    it('T019 ADR-004: member → userId, profileId, familyId, role = member', async () => {
      const { family } = await createFamily(ctx);
      const member = await addMember(ctx, family);
      const cookie = await sessionCookie(ctx, member);

      await expectActor(buildTestApp(), cookie, expectedActor(member, family));
    });

    it('T019 B-1, R-5: сессия обычного входа через auth.handler (без ручного setActiveOrganization) → актор есть', async () => {
      const { family, admin } = await createFamily(ctx);
      const member = await addMember(ctx, family);
      const app = buildTestApp();

      const adminCookie = await signInViaHandler(admin);
      const memberCookie = await signInViaHandler(member);

      await expectActor(app, adminCookie, expectedActor(admin, family));
      await expectActor(app, memberCookie, expectedActor(member, family));
    });

    it('T019: две сессии одного участника дают одного и того же актора', async () => {
      const { family, admin } = await createFamily(ctx);
      const first = await sessionCookie(ctx, admin);
      const second = await sessionCookie(ctx, admin);
      const app = buildTestApp();

      expect(first).not.toBe(second);
      await expectActor(app, first, expectedActor(admin, family));
      await expectActor(app, second, expectedActor(admin, family));
    });

    it('T019: актор не переносится между запросами — запрос без cookie после запроса с cookie → null', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const app = buildTestApp();

      await expectActor(app, cookie, expectedActor(admin, family));
      await expectNoActor(app);
    });
  });

  describe('нет сессии → null и 401 UNAUTHENTICATED (FR-017)', () => {
    it('T019 FR-017: запрос без cookie', async () => {
      await createFamily(ctx);

      await expectNoActor(buildTestApp());
    });

    it('T019 FR-017: мусорное значение cookie сессии', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const name = cookie.slice(0, cookie.indexOf('='));

      await expectNoActor(buildTestApp(), `${name}=not-a-session-token`);
    });

    it('T019 FR-017: токен действующей сессии с подменённой подписью', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const separator = cookie.indexOf('=');
      const name = cookie.slice(0, separator);
      const token = decodeURIComponent(cookie.slice(separator + 1)).split('.')[0] ?? '';

      expect(token).not.toBe('');
      await expectNoActor(
        buildTestApp(),
        `${name}=${token}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA%3D`,
      );
      await expectNoActor(buildTestApp(), `${name}=${token}`);
    });

    it('T019 FR-016, FR-017: после signOut cookie завершённой сессии не даёт актора', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const app = buildTestApp();

      await expectActor(app, cookie, expectedActor(admin, family));
      await ctx.auth.api.signOut({ headers: new Headers({ cookie }) });

      await expectNoActor(app, cookie);
    });

    it('T019 FR-016: signOut одной сессии не трогает другую сессию участника', async () => {
      const { family, admin } = await createFamily(ctx);
      const closed = await sessionCookie(ctx, admin);
      const alive = await sessionCookie(ctx, admin);
      const app = buildTestApp();

      await ctx.auth.api.signOut({ headers: new Headers({ cookie: closed }) });

      await expectNoActor(app, closed);
      await expectActor(app, alive, expectedActor(admin, family));
    });

    it('T019 R-8, FR-015, FR-017: истёкшая сессия (30 дней без обращений)', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const app = buildTestApp();

      await expectActor(app, cookie, expectedActor(admin, family));

      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 30 * DAY_MS + MINUTE_MS });

      await expectNoActor(app, cookie);
    });
  });

  // S-4 / F-01 (ревью US1). Источник: spec.md FR-015 — сессия действует 30 дней и продлевается
  // при обращении; research.md R-8 — продление не чаще раза в сутки (updateAge). Клиент ходит
  // в собственные роуты, а не в GET /api/auth/get-session, поэтому продлевает их хук сессии.
  describe('S-4 продление сессии на собственных роутах (FR-015, R-8)', () => {
    async function sessionRow(userId: string) {
      const rows = await ctx.db.select().from(session).where(eq(session.userId, userId));

      expect(rows).toHaveLength(1);

      return rows[0]!;
    }

    function setCookieLines(response: LightMyRequestResponse): string[] {
      const value = response.headers['set-cookie'];

      if (value === undefined) return [];
      return Array.isArray(value) ? value : [String(value)];
    }

    it('S-4 FR-015: обращение через 2 дня → 200, expires_at = сейчас + 30 дней, Set-Cookie сессии с HttpOnly и SameSite=Lax', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const app = buildTestApp();
      const initial = await sessionRow(admin.userId);
      const later = Date.now() + 2 * DAY_MS;

      vi.useFakeTimers({ toFake: ['Date'], now: later });

      const response = await get(app, '/api/whoami', cookie);
      const row = await sessionRow(admin.userId);
      const line = setCookieLines(response).find((item) => item.includes('session_token='));

      expect(response.statusCode).toBe(200);
      expect(response.json<Actor>()).toEqual(expectedActor(admin, family));
      expect(row.expiresAt.getTime()).toBeGreaterThanOrEqual(later + 30 * DAY_MS - MINUTE_MS);
      expect(row.expiresAt.getTime()).toBeLessThanOrEqual(later + 30 * DAY_MS + MINUTE_MS);
      expect(line).toBeDefined();
      expect(line).toMatch(/;\s*HttpOnly/i);
      expect(line).toMatch(/;\s*SameSite=Lax/i);
      expect(line).toMatch(/;\s*Max-Age=2592000/i);
      // Продлевается срок, токен не меняется: прежний и выданный cookie дают того же актора.
      expect(row.token).toBe(initial.token);
      await expectActor(app, cookie, expectedActor(admin, family));
      await expectActor(app, line!.split(';')[0]!, expectedActor(admin, family));
    });

    it('S-4 FR-015: продлённая сессия действует дольше исходных 30 дней', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const app = buildTestApp();
      const start = Date.now();

      vi.useFakeTimers({ toFake: ['Date'], now: start + 20 * DAY_MS });
      expect((await get(app, '/api/whoami', cookie)).statusCode).toBe(200);

      // 40-й день от входа: без продления сессия истекла бы на 30-й.
      vi.setSystemTime(start + 40 * DAY_MS);

      await expectActor(app, cookie, expectedActor(admin, family));
    });

    it('S-4 FR-015: продлевает и открытый роут — хук срабатывает до обработчика', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const app = buildTestApp();
      const later = Date.now() + 2 * DAY_MS;

      vi.useFakeTimers({ toFake: ['Date'], now: later });

      const response = await get(app, '/api/hooked', cookie);
      const row = await sessionRow(admin.userId);

      expect(response.statusCode).toBe(200);
      expect(row.expiresAt.getTime()).toBeGreaterThanOrEqual(later + 30 * DAY_MS - MINUTE_MS);
      expect(setCookieLines(response).some((item) => item.includes('session_token='))).toBe(true);
    });

    it('S-4 R-8: обращение раньше чем через сутки — Set-Cookie нет, срок не меняется', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const app = buildTestApp();
      const initial = await sessionRow(admin.userId);

      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + DAY_MS / 2 });

      const response = await get(app, '/api/whoami', cookie);
      const row = await sessionRow(admin.userId);

      expect(response.statusCode).toBe(200);
      expect(setCookieLines(response)).toEqual([]);
      expect(row.expiresAt.getTime()).toBe(initial.expiresAt.getTime());
    });

    it('S-4 R-8: после продления повторное обращение в те же сутки не продлевает снова', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const app = buildTestApp();
      const later = Date.now() + 2 * DAY_MS;

      vi.useFakeTimers({ toFake: ['Date'], now: later });
      const first = await get(app, '/api/whoami', cookie);
      const renewed = await sessionRow(admin.userId);

      vi.setSystemTime(later + DAY_MS / 2);
      const second = await get(app, '/api/whoami', cookie);
      const row = await sessionRow(admin.userId);

      expect(setCookieLines(first).some((item) => item.includes('session_token='))).toBe(true);
      expect(renewed.expiresAt.getTime()).toBeGreaterThanOrEqual(later + 30 * DAY_MS - MINUTE_MS);
      expect(second.statusCode).toBe(200);
      expect(setCookieLines(second)).toEqual([]);
      expect(row.expiresAt.getTime()).toBe(renewed.expiresAt.getTime());
    });

    it('S-4 FR-015, FR-017: истёкшая сессия → 401, не продлевается, cookie сессии не выдаётся', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const app = buildTestApp();
      const initial = await sessionRow(admin.userId);

      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 30 * DAY_MS + MINUTE_MS });

      const response = await get(app, '/api/whoami', cookie);
      const rows = await ctx.db.select().from(session).where(eq(session.userId, admin.userId));
      const issued = setCookieLines(response).filter((item) => /session_token=[^;]/.test(item));

      expect(response.statusCode).toBe(401);
      expect(issued).toEqual([]);
      // Строка либо удалена, либо осталась с прежним сроком.
      for (const row of rows) {
        expect(row.expiresAt.getTime()).toBe(initial.expiresAt.getTime());
      }
      await expectNoActor(app, cookie);
    });
  });

  describe('сессия есть, актора нет → null и 401 UNAUTHENTICATED', () => {
    it('T019 FR-003: аккаунт без участия в семье', async () => {
      await createFamily(ctx);
      const { userId, cookie } = await signUpWithoutFamily();
      const current = await ctx.auth.api.getSession({ headers: new Headers({ cookie }) });

      // Сессия действительна — отказ вызван именно отсутствием участия.
      expect(current?.user.id).toBe(userId);
      await expectNoActor(buildTestApp(), cookie);
    });

    it('T019 ADR-004: сессия без активной семьи', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const headers = new Headers({ cookie });

      await ctx.auth.api.setActiveOrganization({ body: { organizationId: null }, headers });
      const current = await ctx.auth.api.getSession({ headers });

      expect(current?.user.id).toBe(admin.userId);
      expect(current?.session.activeOrganizationId ?? null).toBeNull();
      await expectNoActor(buildTestApp(), cookie);
    });

    it('T019 R-4: сессия, созданная до семьи (регистрация), без setActiveOrganization актора не даёт', async () => {
      const { userId, cookie } = await signUpWithoutFamily();

      await runWithProfileInput({ displayName: 'Анна', language: 'ru' }, () =>
        ctx.auth.api.createOrganization({ body: { userId, name: 'Семья', slug: randomUUID() } }),
      );

      await expectNoActor(buildTestApp(), cookie);
    });

    it('T019 FR-026: участие есть, профиля нет', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);

      // Несогласованное состояние через API не получить: строка профиля удаляется напрямую.
      await ctx.db.delete(profile).where(eq(profile.userId, admin.userId));

      await expectNoActor(buildTestApp(), cookie);
    });
  });

  describe('граница семьи (N-SEC-02, ADR-004)', () => {
    it('T019 N-SEC-02: каждый участник двух семей получает familyId и profileId только своей семьи', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const app = buildTestApp();
      const cases: [TestUser, TestFamily, TestFamily][] = [
        [a.admin, a.family, b.family],
        [a.member, a.family, b.family],
        [b.admin, b.family, a.family],
        [b.member, b.family, a.family],
      ];

      for (const [user, own, other] of cases) {
        const cookie = await sessionCookie(ctx, user);
        const probe = await get(app, '/api/probe', cookie);
        const { actor } = probe.json<ProbeBody>();

        expect(actor).toEqual(expectedActor(user, own));
        expect(actor?.familyId).not.toBe(other.id);
      }
    });

    it('T019 N-SEC-02: вход через auth.handler при двух семьях — семья участника, не первая в БД', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const app = buildTestApp();

      await expectActor(app, await signInViaHandler(b.member), expectedActor(b.member, b.family));
      await expectActor(app, await signInViaHandler(a.member), expectedActor(a.member, a.family));
    });

    it('T019 N-SEC-02: активная семья сессии — чужая (участия в ней нет) → актора нет, familyId чужой семьи не выдаётся', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const cookie = await sessionCookie(ctx, a.member);

      // Через API чужую семью активной не сделать (T012 [NV-1]); состояние задаётся напрямую.
      await ctx.db
        .update(session)
        .set({ activeOrganizationId: b.family.id })
        .where(eq(session.userId, a.member.userId));

      const app = buildTestApp();
      const probe = await get(app, '/api/probe', cookie);

      expect(probe.body).not.toContain(b.family.id);
      await expectNoActor(app, cookie);
    });

    it('T019 N-SEC-02: аккаунт без участия с активной чужой семьёй в сессии → актора нет', async () => {
      const { family } = await createFamily(ctx);
      const { userId, cookie } = await signUpWithoutFamily();

      await ctx.db
        .update(session)
        .set({ activeOrganizationId: family.id })
        .where(eq(session.userId, userId));

      await expectNoActor(buildTestApp(), cookie);
    });
  });

  describe('порядок хуков: сессия раньше лимита (R-7)', () => {
    async function buildLimitedApp(order: 'session-first' | 'rate-limit-first') {
      const app = Fastify();
      apps.push(app);
      registerErrorHandling(app);

      if (order === 'session-first') {
        registerSession(app, { auth: ctx.auth, db: ctx.db });
        await registerRateLimit(app);
      } else {
        await registerRateLimit(app);
        registerSession(app, { auth: ctx.auth, db: ctx.db });
      }

      app.get('/api/limited', { config: { rateLimit: limitByUser(2, '1 minute') } }, (request) =>
        requireActor(request),
      );

      return app;
    }

    it.each(['session-first', 'rate-limit-first'] as const)(
      'T019 R-7, FR-020: limitByUser видит актора — лимит считается по пользователю, не по адресу (%s)',
      async (order) => {
        const { family, admin } = await createFamily(ctx);
        const member = await addMember(ctx, family);
        const adminCookie = await sessionCookie(ctx, admin);
        const memberCookie = await sessionCookie(ctx, member);
        const app = await buildLimitedApp(order);

        // Все запросы — с одного адреса: при ключе «адрес» третий запрос любого участника был бы 429.
        expect((await get(app, '/api/limited', adminCookie)).statusCode).toBe(200);
        expect((await get(app, '/api/limited', adminCookie)).statusCode).toBe(200);

        const limited = await get(app, '/api/limited', adminCookie);
        const other = await get(app, '/api/limited', memberCookie);

        expect(limited.statusCode).toBe(429);
        expect(limited.json<ErrorEnvelope>().error.code).toBe('RATE_LIMITED');
        expect(limited.headers['retry-after']).toBeDefined();
        expect(other.statusCode).toBe(200);
        expect(other.json<Actor>()).toEqual(expectedActor(member, family));
      },
    );

    it('T019: registerSession без registerRateLimit сам объявляет request.actor', () => {
      const app = Fastify();
      apps.push(app);

      expect(app.hasRequestDecorator('actor')).toBe(false);
      registerSession(app, { auth: ctx.auth, db: ctx.db });

      expect(app.hasRequestDecorator('actor')).toBe(true);
    });
  });
});
