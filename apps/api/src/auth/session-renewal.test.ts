import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { member, session } from '../db/schema/index.js';
import { createTestApp, type TestApp } from '../test/app.js';
import { createFamily, resetDb, sessionCookie, type TestUser } from '../test/factories.js';
import { cookieOf, expectEnvelope, setCookies, type TestResponse } from '../test/http.js';

// T038. Источник: specs/001-auth-family/tasks.md T038; spec.md US2 сценарий 3, FR-015, FR-017;
// research.md R-8; contracts/api.md, «Общие правила» (Set-Cookie продлённой сессии на любом
// ответе /api; `GET /api/health` cookie не продлевает, N-AVL-02).
// Время сдвигается в строке сессии: Better Auth продлевает, когда с последнего продления
// (`expires_at` − 30 дней) прошло больше суток.
// Подробные варианты E-2 — в `modules/me/routes.test.ts` (S-4): продление за час до истечения,
// повторный запрос после продления, независимость сессий разных участников. Здесь E-2 и E-4
// идут одной таблицей: продление — свойство хука сессии, а не роута.
// Выход по сессии старше суток (очистка без продления) — `auth/sign-in.test.ts` (T037).

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const SESSION_TTL_MS = 30 * DAY_MS;
const SESSION_MAX_AGE = 2_592_000;

const SESSION_COOKIE = /session_token=/;
const SESSION_COOKIE_WITH_VALUE = /session_token=[^;]/;

const SESSION_ROUTES = [
  ['E-2', '/api/me'],
  ['E-4', '/api/family/members'],
] as const;

describe('T038 продление сессии (FR-015, R-8)', () => {
  let ctx: TestApp;
  let admin: TestUser;
  let cookie: string;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    ({ admin } = await createFamily(ctx));
    cookie = await sessionCookie(ctx, admin);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function get(url: string, headers: Record<string, string> = { cookie }) {
    return ctx.app.inject({ method: 'GET', url, headers });
  }

  // Строка сессии выглядит так, будто последнее продление было `ageMs` назад.
  async function ageSession(ageMs: number) {
    const now = Date.now();

    await ctx.db
      .update(session)
      .set({
        createdAt: new Date(now - ageMs),
        updatedAt: new Date(now - ageMs),
        expiresAt: new Date(now - ageMs + SESSION_TTL_MS),
      })
      .where(eq(session.userId, admin.userId));

    return sessionRow();
  }

  async function sessionRow() {
    const rows = await ctx.db.select().from(session).where(eq(session.userId, admin.userId));

    expect(rows).toHaveLength(1);

    return rows[0]!;
  }

  function sessionCookieLines(response: TestResponse) {
    return setCookies(response).filter((line) => SESSION_COOKIE.test(line));
  }

  // Сессия продлена этим запросом: срок = сейчас + 30 дней (±1 мин), cookie — в этом же ответе.
  async function expectRenewed(response: TestResponse, startedAt: number) {
    const row = await sessionRow();
    const lines = sessionCookieLines(response);

    expect(row.expiresAt.getTime()).toBeGreaterThanOrEqual(startedAt + SESSION_TTL_MS - MINUTE_MS);
    expect(row.expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + SESSION_TTL_MS + MINUTE_MS);
    // Одна строка: продление не выполняется дважды за запрос.
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(SESSION_COOKIE_WITH_VALUE);
    expect(lines[0]).toMatch(/;\s*HttpOnly/i);
    expect(lines[0]).toMatch(/;\s*SameSite=Lax/i);
    expect(lines[0]).toMatch(new RegExp(`;\\s*Max-Age=${SESSION_MAX_AGE}(;|$)`, 'i'));
  }

  async function expectNotRenewed(
    response: TestResponse,
    initial: { expiresAt: Date; updatedAt: Date },
  ) {
    const row = await sessionRow();

    expect(sessionCookieLines(response)).toEqual([]);
    expect(row.expiresAt.getTime()).toBe(initial.expiresAt.getTime());
    expect(row.updatedAt.getTime()).toBe(initial.updatedAt.getTime());
  }

  describe('роуты с сессией', () => {
    it.each(SESSION_ROUTES)(
      'T038 FR-015, %s: сессия с updated_at старше 1 дня продлевается — expires_at = сейчас + 30 дней (±1 мин), Set-Cookie сессии',
      async (_id, url) => {
        await ageSession(DAY_MS + HOUR_MS);

        const startedAt = Date.now();
        const response = await get(url);

        expect(response.statusCode).toBe(200);
        await expectRenewed(response, startedAt);
        // Выданная cookie — рабочая сессия того же участника; новой строки сессии нет.
        expect((await get(url, { cookie: cookieOf(response) })).statusCode).toBe(200);
      },
    );

    it.each(SESSION_ROUTES)(
      'T038 R-8, %s: сессия младше 1 дня не продлевается, Set-Cookie нет',
      async (_id, url) => {
        const initial = await ageSession(DAY_MS - HOUR_MS);

        const response = await get(url);

        expect(response.statusCode).toBe(200);
        expect(setCookies(response)).toEqual([]);
        await expectNotRenewed(response, initial);
      },
    );

    it.each(SESSION_ROUTES)(
      'T038 FR-015, FR-017, %s: сессия с истёкшим expires_at → 401, срок не меняется, cookie сессии не выдаётся',
      async (_id, url) => {
        const initial = await ageSession(SESSION_TTL_MS + MINUTE_MS);

        const response = await get(url);
        const rows = await ctx.db.select().from(session).where(eq(session.userId, admin.userId));

        expectEnvelope(response, 401, 'UNAUTHENTICATED');
        expect(setCookies(response).filter((line) => SESSION_COOKIE_WITH_VALUE.test(line))).toEqual(
          [],
        );
        // Строка либо удалена, либо осталась с прежним сроком.
        for (const row of rows) {
          expect(row.expiresAt.getTime()).toBe(initial.expiresAt.getTime());
        }
        expectEnvelope(await get(url), 401, 'UNAUTHENTICATED');
      },
    );

    it('T038 FR-015: не чаще раза в сутки — после продления на E-2 запрос E-4 срок не меняет', async () => {
      await ageSession(2 * DAY_MS);

      const first = await get('/api/me');
      const renewed = await sessionRow();
      const second = await get('/api/family/members');

      expect(sessionCookieLines(first)).toHaveLength(1);
      expect(second.statusCode).toBe(200);
      expect(setCookies(second)).toEqual([]);
      await expectNotRenewed(second, renewed);
    });

    it('T038 US2 сценарий 3, FR-015: визит на 29-й день после последнего продления входа не требует', async () => {
      await ageSession(29 * DAY_MS);

      const startedAt = Date.now();
      const response = await get('/api/family/members');

      expect(response.statusCode).toBe(200);
      await expectRenewed(response, startedAt);
    });
  });

  describe('роуты без продления', () => {
    it('T038 N-AVL-02, R-8: GET /api/health cookie не продлевает — Set-Cookie нет, строка сессии прежняя', async () => {
      const initial = await ageSession(2 * DAY_MS);

      const response = await get('/api/health');

      expect(response.statusCode).toBe(200);
      expect(response.json<unknown>()).toEqual({ status: 'ok' });
      expect(setCookies(response)).toEqual([]);
      await expectNotRenewed(response, initial);
      // Сессию продлит первый же запрос к роуту с сессией.
      expect(sessionCookieLines(await get('/api/me'))).toHaveLength(1);
    });

    it('T038 N-AVL-02: GET /api/health с истёкшей и с негодной cookie → 200, Set-Cookie нет', async () => {
      await ageSession(SESSION_TTL_MS + MINUTE_MS);
      const name = cookie.slice(0, cookie.indexOf('='));

      for (const value of [cookie, `${name}=not-a-session-token`]) {
        const response = await get('/api/health', { cookie: value });

        expect(response.statusCode).toBe(200);
        expect(setCookies(response)).toEqual([]);
      }
    });

    // B-3 продлевает сессию сам, средствами Better Auth; хук сессии на `/api/auth/*` только
    // читает (R-8). Два продления дали бы две строки `Set-Cookie` сессии.
    it('T038 R-8, B-3: GET /api/auth/get-session по сессии старше суток — одна cookie сессии, не две', async () => {
      await ageSession(2 * DAY_MS);

      const startedAt = Date.now();
      const response = await get('/api/auth/get-session');

      expect(response.statusCode).toBe(200);
      expect(response.json<{ user: { id: string } }>().user.id).toBe(admin.userId);
      await expectRenewed(response, startedAt);
    });

    it('T038 R-8, B-3: GET /api/auth/get-session по сессии младше суток — Set-Cookie нет, срок прежний', async () => {
      const initial = await ageSession(DAY_MS - HOUR_MS);

      const response = await get('/api/auth/get-session');

      expect(response.statusCode).toBe(200);
      await expectNotRenewed(response, initial);
    });

    it('T038 R-5, R-8: закрытый путь /api/auth/* → 404 NOT_FOUND, сессия не продлевается', async () => {
      const initial = await ageSession(2 * DAY_MS);

      const response = await get('/api/auth/list-sessions');

      expectEnvelope(response, 404, 'NOT_FOUND');
      await expectNotRenewed(response, initial);
    });
  });

  // Фактическое поведение: сессию продлевает хук `onRequest` — до обработчика роута и до лимитов,
  // поэтому срок обновляется и тогда, когда сам ответ — отказ. Контракт допускает `Set-Cookie`
  // на любом ответе `/api` («Общие правила»); отказ `Origin` идёт раньше хука сессии.
  describe('ответ 4xx при действующей сессии старше суток (R-8, фактическое поведение)', () => {
    it('T038 R-8: 404 NOT_FOUND несуществующего роута /api — сессия продлена, Set-Cookie в ответе', async () => {
      await ageSession(2 * DAY_MS);

      const startedAt = Date.now();
      const response = await get('/api/no-such-route');

      expectEnvelope(response, 404, 'NOT_FOUND');
      await expectRenewed(response, startedAt);
    });

    it('T038 R-8, E-1: 409 ALREADY_IN_FAMILY — сессия продлена, Set-Cookie в ответе', async () => {
      await ageSession(2 * DAY_MS);

      const startedAt = Date.now();
      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/register',
        headers: { cookie, origin: ctx.config.appUrl },
        payload: {
          email: 'second@example.test',
          password: 'renewal-password-01',
          displayName: 'Второй',
          familyName: 'Вторая семья',
          language: 'ru',
        },
      });

      expectEnvelope(response, 409, 'ALREADY_IN_FAMILY');
      await expectRenewed(response, startedAt);
    });

    // Исключение из «фактического поведения» блока: сессия, по которой актор не получен,
    // не продлевается (tasks.md T040).
    it('T038 R-8, FR-017, T040: 401 UNAUTHENTICATED аккаунту без участия — сессия не продлена, Set-Cookie нет', async () => {
      const initial = await ageSession(2 * DAY_MS);
      await ctx.db.delete(member).where(eq(member.userId, admin.userId));

      const response = await get('/api/me');

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(setCookies(response)).toEqual([]);
      await expectNotRenewed(response, initial);
    });

    it('T038 R-9, FR-033: 403 ORIGIN_NOT_ALLOWED — проверка Origin раньше хука сессии, продления нет', async () => {
      const initial = await ageSession(2 * DAY_MS);

      const response = await ctx.app.inject({
        method: 'POST',
        url: '/api/register',
        headers: { cookie },
        payload: {},
      });

      expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
      await expectNotRenewed(response, initial);
    });
  });
});
