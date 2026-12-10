import { meSchema } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { session } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createTwoFamilies,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { cookieOf, expectEnvelope, setCookies } from '../../test/http.js';
import { ZWSP } from '../../test/invisible.js';

// T028. Источник: specs/001-auth-family/contracts/api.md, E-2, тип `Me`, «Общие правила»;
// spec.md FR-017 (без сессии — отказ), FR-031 и N-SEC-02 (граница семьи); research.md R-18.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const SESSION_TTL_MS = 30 * DAY_MS;

function expectedMe(user: TestUser, family: TestFamily) {
  return {
    user: { id: user.userId, email: user.email },
    profile: { id: user.profileId, displayName: user.displayName, language: user.language },
    family: { id: family.id, name: family.name },
    role: user.role,
  };
}

describe('T028 E-2 GET /api/me', () => {
  let ctx: TestApp;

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

  // GET не требует Origin (contracts/api.md, «Общие правила»): заголовок не передаётся.
  function getMe(cookie?: string) {
    return ctx.app.inject({ method: 'GET', url: '/api/me', headers: cookie ? { cookie } : {} });
  }

  describe('с сессией → 200 Me', () => {
    it('T028 E-2: admin → 200, Me со своими user, profile, family и role = admin', async () => {
      const { family, admin } = await createFamily(ctx, {
        familyName: 'Ивановы',
        admin: { email: 'anna@example.test', displayName: 'Анна', language: 'ru' },
      });

      const response = await getMe(await sessionCookie(ctx, admin));

      expect(response.statusCode).toBe(200);
      expect(meSchema.safeParse(response.json<unknown>()).success).toBe(true);
      // Строгое равенство: в ответе нет полей сверх `Me` (пароль, токен сессии, даты — C14).
      expect(response.json<unknown>()).toEqual({
        user: { id: admin.userId, email: 'anna@example.test' },
        profile: { id: admin.profileId, displayName: 'Анна', language: 'ru' },
        family: { id: family.id, name: 'Ивановы' },
        role: 'admin',
      });
    });

    it('T028 E-2: member → 200, Me с role = member и семьёй, в которую он добавлен', async () => {
      const { family, admin } = await createFamily(ctx);
      const member = await addMember(ctx, family, { displayName: 'Борис', language: 'en' });

      const response = await getMe(await sessionCookie(ctx, member));

      expect(response.statusCode).toBe(200);
      expect(meSchema.safeParse(response.json<unknown>()).success).toBe(true);
      expect(response.json<unknown>()).toEqual(expectedMe(member, family));
      expect(response.body).not.toContain(admin.userId);
      expect(response.body).not.toContain(admin.email);
    });

    it('T028 E-2, R-18: сессия обычного входа через POST /api/auth/sign-in/email → 200 Me', async () => {
      const { family, admin } = await createFamily(ctx);
      const login = await ctx.app.inject({
        method: 'POST',
        url: '/api/auth/sign-in/email',
        headers: { origin: ctx.config.appUrl },
        payload: { email: admin.email, password: admin.password },
      });
      const cookie = login.cookies.map(({ name, value }) => `${name}=${value}`).join('; ');

      const response = await getMe(cookie);

      expect(response.statusCode).toBe(200);
      expect(response.json<unknown>()).toEqual(expectedMe(admin, family));
    });

    it('T028 E-2, FR-015: продления не было (сессия моложе суток) — Set-Cookie нет, повторный запрос даёт тот же Me', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);

      const first = await getMe(cookie);
      const second = await getMe(cookie);

      expect(first.statusCode).toBe(200);
      expect(setCookies(first)).toEqual([]);
      expect(second.json<unknown>()).toEqual(expectedMe(admin, family));
    });

    it('T028 FR-031, N-SEC-02: при двух семьях каждый участник получает только свою семью, свой профиль и свою роль', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const cases: [TestUser, TestFamily, TestFamily][] = [
        [a.admin, a.family, b.family],
        [a.member, a.family, b.family],
        [b.admin, b.family, a.family],
        [b.member, b.family, a.family],
      ];

      for (const [user, own, other] of cases) {
        const response = await getMe(await sessionCookie(ctx, user));

        expect(response.statusCode).toBe(200);
        expect(response.json<unknown>()).toEqual(expectedMe(user, own));
        expect(response.body).not.toContain(other.id);
        expect(response.body).not.toContain(other.name);
      }
    });
  });

  // S-4 / F-01 (ревью US1). Источник: spec.md FR-015, research.md R-8: сессия действует 30 дней
  // и продлевается при обращении не чаще раза в сутки. Время сдвигается в строке сессии:
  // Better Auth продлевает, когда до `expires_at` осталось меньше 30 дней − 1 сутки.
  describe('S-4 продление сессии (FR-015, R-8)', () => {
    // Строка сессии выглядит так, будто последнее продление было `ageMs` назад.
    async function ageSession(userId: string, ageMs: number) {
      const now = Date.now();

      await ctx.db
        .update(session)
        .set({
          createdAt: new Date(now - ageMs),
          updatedAt: new Date(now - ageMs),
          expiresAt: new Date(now - ageMs + SESSION_TTL_MS),
        })
        .where(eq(session.userId, userId));
    }

    async function sessionRow(userId: string) {
      const rows = await ctx.db.select().from(session).where(eq(session.userId, userId));

      expect(rows).toHaveLength(1);

      return rows[0]!;
    }

    it('S-4 FR-015: с последнего продления прошло больше суток → 200 Me, expires_at = сейчас + 30 дней, Set-Cookie сессии с HttpOnly и SameSite=Lax', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);

      await ageSession(admin.userId, DAY_MS + HOUR_MS);

      const before = Date.now();
      const response = await getMe(cookie);
      const row = await sessionRow(admin.userId);
      const line = setCookies(response).find((item) => item.includes('session_token='));

      expect(response.statusCode).toBe(200);
      expect(response.json<unknown>()).toEqual(expectedMe(admin, family));
      expect(row.expiresAt.getTime()).toBeGreaterThanOrEqual(before + SESSION_TTL_MS - MINUTE_MS);
      expect(row.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + SESSION_TTL_MS + MINUTE_MS);
      expect(line).toBeDefined();
      expect(line).toMatch(/;\s*HttpOnly/i);
      expect(line).toMatch(/;\s*SameSite=Lax/i);
      expect(line).toMatch(/;\s*Max-Age=2592000/i);
      // Выданный cookie — рабочая сессия того же участника.
      expect((await getMe(cookieOf(response))).json<unknown>()).toEqual(expectedMe(admin, family));
    });

    it('S-4 FR-015: сессия за час до истечения 30 дней продлевается, а не обрывается', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);

      await ageSession(admin.userId, SESSION_TTL_MS - HOUR_MS);

      const before = Date.now();
      const response = await getMe(cookie);
      const row = await sessionRow(admin.userId);

      expect(response.statusCode).toBe(200);
      expect(response.json<unknown>()).toEqual(expectedMe(admin, family));
      expect(row.expiresAt.getTime()).toBeGreaterThanOrEqual(before + SESSION_TTL_MS - MINUTE_MS);
      expect(setCookies(response).some((item) => item.includes('session_token='))).toBe(true);
    });

    it('S-4 R-8: с последнего продления прошло меньше суток → 200, Set-Cookie нет, срок не меняется', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);

      await ageSession(admin.userId, DAY_MS - HOUR_MS);

      const initial = await sessionRow(admin.userId);
      const response = await getMe(cookie);
      const row = await sessionRow(admin.userId);

      expect(response.statusCode).toBe(200);
      expect(setCookies(response)).toEqual([]);
      expect(row.expiresAt.getTime()).toBe(initial.expiresAt.getTime());
    });

    it('S-4 R-8: после продления следующий запрос — без Set-Cookie и с тем же сроком', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);

      await ageSession(admin.userId, 2 * DAY_MS);

      const first = await getMe(cookie);
      const renewed = await sessionRow(admin.userId);
      const second = await getMe(cookie);
      const row = await sessionRow(admin.userId);

      expect(setCookies(first).some((item) => item.includes('session_token='))).toBe(true);
      expect(second.statusCode).toBe(200);
      expect(setCookies(second)).toEqual([]);
      expect(row.expiresAt.getTime()).toBe(renewed.expiresAt.getTime());
    });

    it('S-4 FR-015, FR-017: истёкшая сессия → 401 UNAUTHENTICATED, не продлевается, cookie сессии не выдаётся', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);

      await ageSession(admin.userId, SESSION_TTL_MS + MINUTE_MS);

      const initial = await sessionRow(admin.userId);
      const response = await getMe(cookie);
      const rows = await ctx.db.select().from(session).where(eq(session.userId, admin.userId));
      const issued = setCookies(response).filter((item) => /session_token=[^;]/.test(item));

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(issued).toEqual([]);
      // Строка либо удалена, либо осталась с прежним сроком.
      for (const row of rows) {
        expect(row.expiresAt.getTime()).toBe(initial.expiresAt.getTime());
      }
      expectEnvelope(await getMe(cookie), 401, 'UNAUTHENTICATED');
    });

    it('S-4 N-SEC-02: продление сессии одного участника не меняет сессии других', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const cookieA = await sessionCookie(ctx, a.member);

      await sessionCookie(ctx, b.member);
      await ageSession(a.member.userId, 2 * DAY_MS);
      await ageSession(b.member.userId, 2 * DAY_MS);

      const other = await sessionRow(b.member.userId);
      const before = Date.now();
      const response = await getMe(cookieA);
      const own = await sessionRow(a.member.userId);

      expect(response.statusCode).toBe(200);
      expect(own.expiresAt.getTime()).toBeGreaterThanOrEqual(before + SESSION_TTL_MS - MINUTE_MS);
      expect((await sessionRow(b.member.userId)).expiresAt.getTime()).toBe(
        other.expiresAt.getTime(),
      );
    });
  });

  describe('без сессии → 401 UNAUTHENTICATED (FR-017)', () => {
    it('T028 FR-017: запрос без cookie → 401 UNAUTHENTICATED в конверте контракта', async () => {
      await createFamily(ctx);

      const response = await getMe();

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'UNAUTHENTICATED', message: 'UNAUTHENTICATED' },
      });
    });

    it('T028 FR-017: мусорное значение cookie сессии → 401, данных участника в ответе нет', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const name = cookie.slice(0, cookie.indexOf('='));

      const response = await getMe(`${name}=not-a-session-token`);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(response.body).not.toContain(admin.userId);
      expect(response.body).not.toContain(family.id);
    });

    it('T028 FR-016, FR-017: после выхода cookie завершённой сессии → 401', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);

      expect((await getMe(cookie)).statusCode).toBe(200);

      await ctx.app.inject({
        method: 'POST',
        url: '/api/auth/sign-out',
        headers: { origin: ctx.config.appUrl, cookie },
      });

      expectEnvelope(await getMe(cookie), 401, 'UNAUTHENTICATED');
    });
  });

  // F5 T059. Источник: specs/006-wishlist-access/tasks.md T059; spec.md Edge Cases («Строки,
  // сохранённые до F5 с символами FR-043, не меняются»), ✅ Q-63; contracts/api.md, «Невидимые
  // символы» («Ответы отдают сохранённое значение как есть»); research.md R-16
  // (`displayNameValueSchema`).
  describe('F5 T059: имя до F5 из одних символов FR-043 (R-16, ✅ Q-63)', () => {
    it('F5 T059 R-16, ✅ Q-63: имя "U+200B", записанное фабрикой, → E-2 200 с этим значением, не 500', async () => {
      const { family, admin } = await createFamily(ctx, { admin: { displayName: ZWSP } });

      const response = await getMe(await sessionCookie(ctx, admin));

      expect(response.statusCode).toBe(200);
      expect(meSchema.safeParse(response.json<unknown>()).success).toBe(true);
      expect(response.json<unknown>()).toEqual(expectedMe(admin, family));
      expect(response.json<{ profile: { displayName: string } }>().profile.displayName).toBe(ZWSP);
    });
  });
});
