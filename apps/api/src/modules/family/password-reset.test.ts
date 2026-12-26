import { createHash } from 'node:crypto';

import {
  errorEnvelopeSchema,
  passwordResetLinkSchema,
  type PasswordResetLink,
} from '@family-wishlist/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  account,
  member as memberTable,
  profile,
  session,
  verification,
} from '../../db/schema/index.js';
import { buildLoggerOptions } from '../../plugins/errors.js';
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
import { cookieOf, expectEnvelope, setCookies, type TestResponse } from '../../test/http.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';

// T058. Источник: specs/001-auth-family/tasks.md T058, T060, T061; spec.md US4 (сценарии 1…6),
// US6 (сценарий 2), FR-020…FR-025, FR-031…FR-033, Edge Cases; contracts/api.md E-5, B-4, тип
// `PasswordResetLink`, «Общие правила», «Уточнения», «Форматы ошибок»; research.md R-3, R-6, R-7;
// data-model.md, `verification`; docs/permissions.md, «Семья», строка «Выпустить ссылку сброса
// пароля участнику» (N-SEC-01); docs/nfr.md N-SEC-02, N-SEC-05, N-SEC-06.

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const HOUR_SECONDS = 3600;
const ISSUE_LIMIT = 30;
const FOREIGN_ORIGIN = 'https://evil.example.com';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
// Значения параметра пути вне формата UUID, уже в виде сегмента URL.
const NON_UUID_IDS = [
  ['слово', 'not-a-uuid'],
  ['число', '42'],
  ['UUID с лишним символом', `${UNKNOWN_ID}0`],
  ['UUID без дефисов', UNKNOWN_ID.replaceAll('-', '')],
  ['кавычка и SQL', encodeURIComponent("' OR 1=1 --")],
  // Граница `maxParamLength` Fastify: 100 символов ещё доходят до обработчика.
  ['100 символов', 'a'.repeat(100)],
] as const;
const LONG_ID = 'a'.repeat(300);
// N-SEC-05: не меньше 128 бит — 22 символа base64url; Better Auth 1.7.23 выдаёт 24 (R-6).
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;
const SESSION_COOKIE_WITH_VALUE = /session_token=[^;]/;
// Фиктивные значения только для тестов (C14).
const OLD_PASSWORD = 'reset-old-password-01';
const NEW_PASSWORD = 'reset-new-password-02';
const SHORT_PASSWORD = 'short-pw9';

type Side = { family: TestFamily; admin: TestUser; member: TestUser };

type SendOptions = {
  cookie?: string;
  // `undefined` — Origin приложения, `null` — без заголовка.
  origin?: string | null;
  ip?: string;
};

let sequence = 0;

// Лимит входа — 5 / мин на IP + email (R-7): запрос без явного адреса идёт с нового адреса.
function nextIp(): string {
  sequence += 1;

  return `198.51.${Math.floor(sequence / 250)}.${(sequence % 250) + 1}`;
}

function post(ctx: TestApp, url: string, payload: unknown, options: SendOptions = {}) {
  const headers: Record<string, string> = {};
  const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

  if (origin !== null) headers.origin = origin;
  if (options.cookie) headers.cookie = options.cookie;

  return ctx.app.inject({
    method: 'POST',
    url,
    headers,
    remoteAddress: options.ip ?? nextIp(),
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
}

// E-5: тела нет.
function issue(ctx: TestApp, profileId: string, options: SendOptions = {}) {
  return post(ctx, `/api/family/members/${profileId}/password-reset`, undefined, options);
}

// B-4: без сессии — участник, забывший пароль, не вошёл.
function resetPassword(ctx: TestApp, payload: unknown, options: SendOptions = {}) {
  return post(ctx, '/api/auth/reset-password', payload, options);
}

function signIn(ctx: TestApp, email: string, password: string) {
  return post(ctx, '/api/auth/sign-in/email', { email, password });
}

function getMe(ctx: TestApp, cookie: string) {
  return ctx.app.inject({ method: 'GET', url: '/api/me', headers: cookie ? { cookie } : {} });
}

function expectIssued(response: TestResponse): PasswordResetLink {
  expect(response.statusCode).toBe(201);
  expect(passwordResetLinkSchema.safeParse(response.json<unknown>()).success).toBe(true);

  const body = response.json<PasswordResetLink>();

  // Строгий состав: полей сверх `PasswordResetLink` нет (email, идентификаторы — C14).
  expect(Object.keys(body).sort()).toEqual(['expiresAt', 'url']);

  return body;
}

// Токен — фрагмент ссылки (R-3).
function tokenOf(link: PasswordResetLink): string {
  return new URL(link.url).hash.slice(1);
}

// Ответ библиотеки Better Auth: `{ code, message }` без обёртки `error` (contracts/api.md).
function expectBetterAuthError(response: TestResponse, code: string) {
  const body = response.json<Record<string, unknown>>();

  expect(response.statusCode).toBe(400);
  expect(body.code).toBe(code);
  expect(body).not.toHaveProperty('error');
  expect(setCookies(response).filter((line) => SESSION_COOKIE_WITH_VALUE.test(line))).toEqual([]);
}

function expectReset(response: TestResponse) {
  expect(response.statusCode).toBe(200);
  expect(response.json<unknown>()).toEqual({ status: true });
}

function verificationsOf(ctx: TestApp, userId: string) {
  return ctx.db.select().from(verification).where(eq(verification.value, userId));
}

function sessionsOf(ctx: TestApp, userId: string) {
  return ctx.db.select().from(session).where(eq(session.userId, userId));
}

async function passwordHashOf(ctx: TestApp, userId: string): Promise<string | null> {
  const [row] = await ctx.db
    .select({ password: account.password })
    .from(account)
    .where(eq(account.userId, userId));

  return row?.password ?? null;
}

// R-6: `verification.identifier` — SHA-256 от «reset-password:<token>», base64url без паддинга.
function identifierOf(token: string): string {
  return createHash('sha256').update(`reset-password:${token}`).digest('base64url');
}

async function familyWithMember(ctx: TestApp): Promise<Side> {
  const { family, admin } = await createFamily(ctx, {
    admin: { email: 'reset-admin@example.test', password: OLD_PASSWORD },
  });
  const member = await addMember(ctx, family, {
    email: 'reset-member@example.test',
    password: OLD_PASSWORD,
  });

  return { family, admin, member };
}

describe('T058 E-5 POST /api/family/members/:profileId/password-reset и B-4', () => {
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

  describe('E-5 выпуск ссылки (FR-021)', () => {
    it('T058 AC-8, permissions «Выпустить ссылку сброса пароля участнику» — admin ✅: 201 PasswordResetLink, url = <APP_URL>/reset-password#<token>', async () => {
      const { admin, member } = await familyWithMember(ctx);

      const response = await issue(ctx, member.profileId, {
        cookie: await sessionCookie(ctx, admin),
      });
      const link = expectIssued(response);
      const token = tokenOf(link);

      expect(token).toMatch(TOKEN_PATTERN);
      expect(link.url).toBe(`${ctx.config.appUrl}/reset-password#${token}`);
    });

    it('T058 R-3, C14: токен в ссылке — фрагмент, не query и не путь', async () => {
      const { admin, member } = await familyWithMember(ctx);

      const link = expectIssued(
        await issue(ctx, member.profileId, { cookie: await sessionCookie(ctx, admin) }),
      );
      const url = new URL(link.url);

      expect(url.origin).toBe(ctx.config.appUrl);
      expect(url.pathname).toBe('/reset-password');
      expect(url.search).toBe('');
      expect(url.hash.length).toBeGreaterThan(1);
    });

    it('T058 AC-8, FR-021, R-AUTH-08: expiresAt = сейчас + 24 ч (±1 мин) и совпадает со сроком токена в БД', async () => {
      const { admin, member } = await familyWithMember(ctx);
      const cookie = await sessionCookie(ctx, admin);

      const before = Date.now();
      const link = expectIssued(await issue(ctx, member.profileId, { cookie }));
      const after = Date.now();
      const expiresAt = Date.parse(link.expiresAt);
      const rows = await verificationsOf(ctx, member.userId);

      expect(link.expiresAt).toMatch(/Z$/);
      expect(expiresAt).toBeGreaterThanOrEqual(before + DAY_MS - MINUTE_MS);
      expect(expiresAt).toBeLessThanOrEqual(after + DAY_MS + MINUTE_MS);
      expect(rows).toHaveLength(1);
      expect(Math.abs(rows[0]!.expiresAt.getTime() - expiresAt)).toBeLessThanOrEqual(MINUTE_MS);
    });

    it('T058 D-08, R-6: в БД — одна строка verification участника с хешем токена; открытого токена нет ни в одной таблице', async () => {
      const { admin, member } = await familyWithMember(ctx);

      const link = expectIssued(
        await issue(ctx, member.profileId, { cookie: await sessionCookie(ctx, admin) }),
      );
      const token = tokenOf(link);
      const rows = await ctx.db.select().from(verification);

      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ value: member.userId, identifier: identifierOf(token) });
      expect(rows[0]!.identifier).not.toContain(token);
      // Все строки всех таблиц: токена в открытом виде нет нигде.
      expect(JSON.stringify(await dbSnapshot(ctx.db))).not.toContain(token);
    });

    it('T058 C14: в ответе выпуска нет email, идентификаторов аккаунта, профиля и семьи', async () => {
      const { family, admin, member } = await familyWithMember(ctx);

      const response = await issue(ctx, member.profileId, {
        cookie: await sessionCookie(ctx, admin),
      });

      expectIssued(response);
      for (const secret of [member.email, member.userId, member.profileId, family.id, '@']) {
        expect(response.body).not.toContain(secret);
      }
    });

    it('T058 FR-022: сам выпуск ссылки пароль и сессии участника не трогает', async () => {
      const { admin, member } = await familyWithMember(ctx);
      const memberCookie = await sessionCookie(ctx, member);
      const hash = await passwordHashOf(ctx, member.userId);

      expectIssued(await issue(ctx, member.profileId, { cookie: await sessionCookie(ctx, admin) }));

      expect(await passwordHashOf(ctx, member.userId)).toBe(hash);
      expect((await getMe(ctx, memberCookie)).statusCode).toBe(200);
      expect((await signIn(ctx, member.email, OLD_PASSWORD)).statusCode).toBe(200);
    });

    it('T058 Edge Cases, E-5 «Уточнения»: admin выпускает ссылку для самого себя → 201; по ней он задаёт новый пароль', async () => {
      const { admin } = await familyWithMember(ctx);
      const cookie = await sessionCookie(ctx, admin);

      const link = expectIssued(await issue(ctx, admin.profileId, { cookie }));

      expect(await verificationsOf(ctx, admin.userId)).toHaveLength(1);
      expectReset(await resetPassword(ctx, { token: tokenOf(link), newPassword: NEW_PASSWORD }));
      // FR-022: сессия, из которой выпущена ссылка, тоже завершена.
      expectEnvelope(await getMe(ctx, cookie), 401, 'UNAUTHENTICATED');
      expect((await signIn(ctx, admin.email, NEW_PASSWORD)).statusCode).toBe(200);
      expect((await signIn(ctx, admin.email, OLD_PASSWORD)).statusCode).toBe(401);
    });

    it('T058 permissions «Выпустить ссылку сброса пароля участнику»: admin выпускает ссылку другому admin своей семьи → 201', async () => {
      const { family, admin, member } = await familyWithMember(ctx);

      // Смены ролей в F1 нет (F7): второй admin получается правкой строки участия.
      await ctx.db
        .update(memberTable)
        .set({ role: 'admin' })
        .where(
          and(eq(memberTable.userId, member.userId), eq(memberTable.organizationId, family.id)),
        );

      const link = expectIssued(
        await issue(ctx, member.profileId, { cookie: await sessionCookie(ctx, admin) }),
      );

      expect((await verificationsOf(ctx, member.userId))[0]!.identifier).toBe(
        identifierOf(tokenOf(link)),
      );
    });

    it('T058 FR-023, US4 сценарий 4, permissions «Выпустить ссылку сброса пароля участнику» — member ❌: 403 FORBIDDEN, ссылка не выпущена', async () => {
      const { admin, member } = await familyWithMember(ctx);
      const cookie = await sessionCookie(ctx, member);
      const before = await dbSnapshot(ctx.db);

      const response = await issue(ctx, admin.profileId, { cookie });

      expectEnvelope(response, 403, 'FORBIDDEN');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
      });
      expect(response.body).not.toContain('reset-password#');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await ctx.db.select().from(verification)).toEqual([]);
    });

    // contracts/api.md, «Уточнения»: проверка прав — до поиска ресурса.
    it.each([
      ['свой профиль', 'self'],
      ['другой member своей семьи', 'peer'],
      ['участник чужой семьи', 'foreign'],
      ['несуществующий profileId', 'unknown'],
    ] as const)(
      'T058 FR-023 — member ❌ (%s): 403 FORBIDDEN, не 404; ссылка не выпущена',
      async (_title, target) => {
        const { a, b } = await createTwoFamilies(ctx);
        const peer = await addMember(ctx, a.family);
        const ids = {
          self: a.member.profileId,
          peer: peer.profileId,
          foreign: b.member.profileId,
          unknown: UNKNOWN_ID,
        };
        const cookie = await sessionCookie(ctx, a.member);
        const before = await dbSnapshot(ctx.db);

        const response = await issue(ctx, ids[target], { cookie });

        expectEnvelope(response, 403, 'FORBIDDEN');
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect(await ctx.db.select().from(verification)).toEqual([]);
      },
    );

    it('T058 FR-017: без сессии → 401 UNAUTHENTICATED, ссылка не выпущена', async () => {
      const { member } = await familyWithMember(ctx);

      const response = await issue(ctx, member.profileId);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'UNAUTHENTICATED', message: 'UNAUTHENTICATED' },
      });
      expect(await ctx.db.select().from(verification)).toEqual([]);
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'T058 FR-033: POST %s → 403 ORIGIN_NOT_ALLOWED, ссылка не выпущена; с Origin приложения → 201',
      async (_title, origin) => {
        const { admin, member } = await familyWithMember(ctx);
        const cookie = await sessionCookie(ctx, admin);

        const rejected = await issue(ctx, member.profileId, { cookie, origin });

        expectEnvelope(rejected, 403, 'ORIGIN_NOT_ALLOWED');
        expect(await ctx.db.select().from(verification)).toEqual([]);
        expectIssued(await issue(ctx, member.profileId, { cookie }));
      },
    );

    it('T058 E-5 «Уточнения»: несуществующий profileId → 404 NOT_FOUND, ссылка не выпущена', async () => {
      const { admin, member } = await familyWithMember(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const before = await dbSnapshot(ctx.db);

      const response = await issue(ctx, UNKNOWN_ID, { cookie });

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'NOT_FOUND', message: 'NOT_FOUND' },
      });
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      // 404 вызван именно идентификатором: участнику своей семьи тот же admin ссылку выпускает.
      expectIssued(await issue(ctx, member.profileId, { cookie }));
    });

    it('T058 E-5 «Уточнения»: идентификатор аккаунта (user.id) вместо profileId → 404', async () => {
      const { admin, member } = await familyWithMember(ctx);
      const cookie = await sessionCookie(ctx, admin);

      const response = await issue(ctx, member.userId, { cookie });

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(await ctx.db.select().from(verification)).toEqual([]);
      expectIssued(await issue(ctx, member.profileId, { cookie }));
    });

    // Замечание ревью: параметр пути не в формате UUID. Идентификаторы — UUID (contracts/api.md,
    // «Типы»); значение вне формата — несуществующий ресурс, не ошибка БД (`500`) и не `400`.
    describe.each(NON_UUID_IDS)('profileId не в формате UUID (%s)', (_title, rawId) => {
      it('T058 FR-023, contracts/api.md «Уточнения» — member ❌: 403 FORBIDDEN, права проверены до разбора параметра', async () => {
        const { member } = await familyWithMember(ctx);
        const cookie = await sessionCookie(ctx, member);
        const before = await dbSnapshot(ctx.db);

        const response = await issue(ctx, rawId, { cookie });

        expectEnvelope(response, 403, 'FORBIDDEN');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
        });
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect(await ctx.db.select().from(verification)).toEqual([]);
      });

      it('T058 E-5 «Уточнения», FR-031 — admin: 404 NOT_FOUND, ссылка не выпущена', async () => {
        const { admin, member } = await familyWithMember(ctx);
        const cookie = await sessionCookie(ctx, admin);
        const before = await dbSnapshot(ctx.db);

        const response = await issue(ctx, rawId, { cookie });

        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'NOT_FOUND', message: 'NOT_FOUND' },
        });
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect(await ctx.db.select().from(verification)).toEqual([]);
        // 404 вызван именно параметром: участнику своей семьи тот же admin ссылку выпускает.
        expectIssued(await issue(ctx, member.profileId, { cookie }));
      });
    });

    // contracts/api.md, «Общие правила»: ошибка — только конверт контракта; ошибка клиента от самого
    // Fastify — `400 VALIDATION_ERROR`, `fields: []`. Параметр длиннее `maxParamLength` (100)
    // отклоняет маршрутизатор до обработчика ошибок.
    it('T058 contracts/api.md «Общие правила»: параметр пути 300 символов → 400 VALIDATION_ERROR с fields: [], без сырого тела Fastify и без эха параметра', async () => {
      const { admin } = await familyWithMember(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const before = await dbSnapshot(ctx.db);

      const response = await issue(ctx, LONG_ID, { cookie });
      const body = response.json<Record<string, unknown>>();

      expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
      expect(Object.keys(body)).toEqual(['error']);
      expect(response.body).not.toContain(LONG_ID);
      // Решение оркестратора по ревью T080: строго ошибка клиента Fastify, не `404`.
      expect(response.statusCode).toBe(400);
      expect(body).toEqual({
        error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR', fields: [] },
      });
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T058 E-5 «Уточнения»: детский профиль (без аккаунта) → 404 NOT_FOUND, ссылка не выпущена', async () => {
      const { family, admin } = await familyWithMember(ctx);
      // Детских профилей в F1 нет (F8): строка вставляется напрямую, фабрики для неё нет.
      const [child] = await ctx.db
        .insert(profile)
        .values({
          familyId: family.id,
          managedByProfileId: admin.profileId,
          displayName: 'Ребёнок',
        })
        .returning({ id: profile.id });
      const cookie = await sessionCookie(ctx, admin);
      const before = await dbSnapshot(ctx.db);

      const response = await issue(ctx, child!.id, { cookie });

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await ctx.db.select().from(verification)).toEqual([]);
      // 404 вызван именно детским профилем: для взрослого профиля той же семьи ссылка выпускается.
      expectIssued(await issue(ctx, admin.profileId, { cookie }));
    });
  });

  describe('изоляция семей на E-5 (AC-9, FR-031, N-SEC-02)', () => {
    it.each(['member', 'admin'] as const)(
      'T058 AC-9, US6 сценарий 2: admin семьи А выпускает ссылку для %s семьи Б → 404 NOT_FOUND, ссылка не выпущена; admin семьи Б → 201',
      async (role) => {
        const { a, b } = await createTwoFamilies(ctx);
        const target = b[role];
        const hash = await passwordHashOf(ctx, target.userId);

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a.admin),
          request: {
            method: 'POST',
            url: `/api/family/members/${target.profileId}/password-reset`,
            headers: { origin: ctx.config.appUrl },
          },
        });

        expect(await ctx.db.select().from(verification)).toEqual([]);
        expect(await passwordHashOf(ctx, target.userId)).toBe(hash);
        // Тот же запрос под admin семьи Б проходит: 404 выше вызван именно чужой семьёй.
        expectIssued(
          await issue(ctx, target.profileId, { cookie: await sessionCookie(ctx, b.admin) }),
        );
        expect(await verificationsOf(ctx, target.userId)).toHaveLength(1);
      },
    );

    it('T058 N-SEC-02: идентификатор семьи Б в теле и query-строке не открывает её участника admin семьи А', async () => {
      const { a, b } = await createTwoFamilies(ctx);

      await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: await sessionCookie(ctx, a.admin),
        request: {
          method: 'POST',
          url: `/api/family/members/${b.member.profileId}/password-reset?familyId=${b.family.id}`,
          headers: { origin: ctx.config.appUrl },
          payload: { familyId: b.family.id, organizationId: b.family.id },
        },
      });

      expect(await ctx.db.select().from(verification)).toEqual([]);
      // Тот же запрос под admin семьи Б проходит.
      expectIssued(
        await post(
          ctx,
          `/api/family/members/${b.member.profileId}/password-reset?familyId=${b.family.id}`,
          { familyId: b.family.id, organizationId: b.family.id },
          { cookie: await sessionCookie(ctx, b.admin) },
        ),
      );
    });

    it('T058 FR-024, N-SEC-02: выпуск ссылки участнику семьи А не отзывает ссылку участника семьи Б', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const linkB = expectIssued(
        await issue(ctx, b.member.profileId, { cookie: await sessionCookie(ctx, b.admin) }),
      );

      expectIssued(
        await issue(ctx, a.member.profileId, { cookie: await sessionCookie(ctx, a.admin) }),
      );

      expect(await verificationsOf(ctx, b.member.userId)).toHaveLength(1);
      expectReset(await resetPassword(ctx, { token: tokenOf(linkB), newPassword: NEW_PASSWORD }));
    });
  });

  describe('B-4 новый пароль по ссылке (AC-8, FR-022, FR-025)', () => {
    async function issued(): Promise<Side & { token: string; adminCookie: string }> {
      const side = await familyWithMember(ctx);
      const adminCookie = await sessionCookie(ctx, side.admin);
      const link = expectIssued(await issue(ctx, side.member.profileId, { cookie: adminCookie }));

      return { ...side, token: tokenOf(link), adminCookie };
    }

    it('T058 AC-8, US4 сценарий 1: B-4 без сессии с токеном из ссылки → 200 { status: true }; новый пароль входит, старый — нет', async () => {
      const { member, token } = await issued();

      const response = await resetPassword(ctx, { token, newPassword: NEW_PASSWORD });

      expectReset(response);
      // Сброс сессию не открывает: участник входит сам.
      expect(setCookies(response).filter((line) => SESSION_COOKIE_WITH_VALUE.test(line))).toEqual(
        [],
      );

      const login = await signIn(ctx, member.email, NEW_PASSWORD);

      expect(login.statusCode).toBe(200);
      expect((await getMe(ctx, cookieOf(login))).statusCode).toBe(200);
      expect((await signIn(ctx, member.email, OLD_PASSWORD)).statusCode).toBe(401);
    });

    it('FR-040: 31-я попытка сброса за час с одного адреса → 429 и с верным токеном; токен не израсходован, с другого адреса сброс проходит', async () => {
      const { member, token } = await issued();
      const ip = '203.0.113.77';

      for (let index = 0; index < 30; index += 1) {
        const guess = { token: `wrong-token-${index.toString()}`, newPassword: NEW_PASSWORD };

        expectBetterAuthError(await resetPassword(ctx, guess, { ip }), 'INVALID_TOKEN');
      }

      const limited = await resetPassword(ctx, { token, newPassword: NEW_PASSWORD }, { ip });

      expectEnvelope(limited, 429, 'RATE_LIMITED');
      expect(Number(limited.headers['retry-after'])).toBeGreaterThan(60);

      expectReset(await resetPassword(ctx, { token, newPassword: NEW_PASSWORD }));
      expect((await signIn(ctx, member.email, NEW_PASSWORD)).statusCode).toBe(200);
    });

    it('T058 AC-8, FR-022: повторное использование токена → 400 INVALID_TOKEN, пароль остаётся от первого сброса', async () => {
      const { member, token } = await issued();

      expectReset(await resetPassword(ctx, { token, newPassword: NEW_PASSWORD }));

      const hash = await passwordHashOf(ctx, member.userId);
      const second = await resetPassword(ctx, { token, newPassword: 'reset-third-password-03' });

      expectBetterAuthError(second, 'INVALID_TOKEN');
      expect(await passwordHashOf(ctx, member.userId)).toBe(hash);
      expect(await ctx.db.select().from(verification)).toEqual([]);
      expect((await signIn(ctx, member.email, NEW_PASSWORD)).statusCode).toBe(200);
    });

    it('T058 AC-8, FR-022, US4 сценарий 2, SC-007: все прежние сессии участника удалены — их cookie дают 401', async () => {
      const { member, token } = await issued();
      const first = await sessionCookie(ctx, member);
      const second = await sessionCookie(ctx, member);

      expect((await getMe(ctx, first)).statusCode).toBe(200);
      expect(await sessionsOf(ctx, member.userId)).toHaveLength(2);

      expectReset(await resetPassword(ctx, { token, newPassword: NEW_PASSWORD }));

      expect(await sessionsOf(ctx, member.userId)).toEqual([]);
      expectEnvelope(await getMe(ctx, first), 401, 'UNAUTHENTICATED');
      expectEnvelope(await getMe(ctx, second), 401, 'UNAUTHENTICATED');
    });

    it('T058 FR-022, N-SEC-02: сброс пароля участника не трогает сессии и пароли остальных', async () => {
      const { family, admin, member, token, adminCookie } = await issued();
      const other = await addMember(ctx, family, { password: OLD_PASSWORD });
      const otherCookie = await sessionCookie(ctx, other);
      const hashes = [
        await passwordHashOf(ctx, admin.userId),
        await passwordHashOf(ctx, other.userId),
      ];

      expectReset(await resetPassword(ctx, { token, newPassword: NEW_PASSWORD }));

      expect(await sessionsOf(ctx, member.userId)).toEqual([]);
      expect((await getMe(ctx, adminCookie)).statusCode).toBe(200);
      expect((await getMe(ctx, otherCookie)).statusCode).toBe(200);
      expect([
        await passwordHashOf(ctx, admin.userId),
        await passwordHashOf(ctx, other.userId),
      ]).toEqual(hashes);
      expect((await signIn(ctx, other.email, NEW_PASSWORD)).statusCode).toBe(401);
    });

    it('T058 FR-024, US4 сценарий 6: новая ссылка делает прежнюю недействительной — работает только последняя', async () => {
      const { member, token: first, adminCookie } = await issued();

      const second = tokenOf(
        expectIssued(await issue(ctx, member.profileId, { cookie: adminCookie })),
      );
      const rows = await verificationsOf(ctx, member.userId);

      expect(second).not.toBe(first);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.identifier).toBe(identifierOf(second));

      const hash = await passwordHashOf(ctx, member.userId);
      const replaced = await resetPassword(ctx, { token: first, newPassword: NEW_PASSWORD });

      expectBetterAuthError(replaced, 'INVALID_TOKEN');
      expect(await passwordHashOf(ctx, member.userId)).toBe(hash);
      expect((await signIn(ctx, member.email, OLD_PASSWORD)).statusCode).toBe(200);

      expectReset(await resetPassword(ctx, { token: second, newPassword: NEW_PASSWORD }));
      expect((await signIn(ctx, member.email, NEW_PASSWORD)).statusCode).toBe(200);
    });

    it('T058 FR-024: три выпуска подряд — в БД одна строка токена участника; ссылка другого участника семьи не отозвана', async () => {
      const { family, member, adminCookie } = await issued();
      const other = await addMember(ctx, family, { password: OLD_PASSWORD });
      const otherLink = expectIssued(await issue(ctx, other.profileId, { cookie: adminCookie }));

      expectIssued(await issue(ctx, member.profileId, { cookie: adminCookie }));
      expectIssued(await issue(ctx, member.profileId, { cookie: adminCookie }));

      expect(await verificationsOf(ctx, member.userId)).toHaveLength(1);
      expect(await verificationsOf(ctx, other.userId)).toHaveLength(1);
      expectReset(
        await resetPassword(ctx, { token: tokenOf(otherLink), newPassword: NEW_PASSWORD }),
      );
    });

    // S-17 / F-25 (ревью T080): отзыв прежних ссылок и выпуск новой — «удалить, затем вставить».
    // Два одновременных E-5 оба удаляли и оба вставляли: оставались две действующие ссылки.
    it.each([1, 2, 3, 4, 5])(
      'S-17 FR-024: два параллельных E-5 для одного участника (повтор %i) → одна строка verification, действует ровно одна из двух ссылок, вторая → 400 INVALID_TOKEN',
      async () => {
        const { admin, member } = await familyWithMember(ctx);
        const cookie = await sessionCookie(ctx, admin);

        const responses = await Promise.all([
          issue(ctx, member.profileId, { cookie }),
          issue(ctx, member.profileId, { cookie }),
        ]);
        const [first, second] = responses.map((response) => tokenOf(expectIssued(response)));
        const rows = await verificationsOf(ctx, member.userId);

        expect(first).not.toBe(second);
        expect(rows).toHaveLength(1);
        expect([identifierOf(first!), identifierOf(second!)]).toContain(rows[0]!.identifier);

        // Отозванная ссылка проверяется первой: успешный сброс удалил бы строку токена сам.
        const [revoked, valid] =
          rows[0]!.identifier === identifierOf(first!) ? [second!, first!] : [first!, second!];
        const hash = await passwordHashOf(ctx, member.userId);

        expectBetterAuthError(
          await resetPassword(ctx, { token: revoked, newPassword: NEW_PASSWORD }),
          'INVALID_TOKEN',
        );
        expect(await passwordHashOf(ctx, member.userId)).toBe(hash);
        expectReset(await resetPassword(ctx, { token: valid, newPassword: NEW_PASSWORD }));
        expect((await signIn(ctx, member.email, NEW_PASSWORD)).statusCode).toBe(200);
      },
    );

    it('T058 FR-025, US4 сценарий 3: токен старше 24 ч → 400 INVALID_TOKEN, пароль не изменён, сессии целы', async () => {
      const { member, token } = await issued();
      const cookie = await sessionCookie(ctx, member);
      const hash = await passwordHashOf(ctx, member.userId);

      // Выпуск «25 часов назад»: срок строки токена сдвигается в прошлое, API для этого нет.
      await ctx.db
        .update(verification)
        .set({ expiresAt: new Date(Date.now() - 60 * MINUTE_MS) })
        .where(eq(verification.value, member.userId));

      const response = await resetPassword(ctx, { token, newPassword: NEW_PASSWORD });

      expectBetterAuthError(response, 'INVALID_TOKEN');
      expect(await passwordHashOf(ctx, member.userId)).toBe(hash);
      expect((await getMe(ctx, cookie)).statusCode).toBe(200);
      expect((await signIn(ctx, member.email, OLD_PASSWORD)).statusCode).toBe(200);
      expect((await signIn(ctx, member.email, NEW_PASSWORD)).statusCode).toBe(401);
    });

    it('T058 FR-021: токен за минуту до истечения 24 ч ещё действует → 200', async () => {
      const { member, token } = await issued();

      await ctx.db
        .update(verification)
        .set({ expiresAt: new Date(Date.now() + MINUTE_MS) })
        .where(eq(verification.value, member.userId));

      expectReset(await resetPassword(ctx, { token, newPassword: NEW_PASSWORD }));
    });

    it.each([
      ['несуществующий токен', 'unknown-reset-token-0000000'],
      ['хеш токена из БД', 'identifier'],
      ['токен с лишним символом', 'suffix'],
    ])(
      'T058 FR-025, Edge Cases: %s → 400 INVALID_TOKEN, пароль не изменён, настоящий токен действует',
      async (_title, kind) => {
        const { member, token } = await issued();
        const hash = await passwordHashOf(ctx, member.userId);
        const forged =
          kind === 'identifier' ? identifierOf(token) : kind === 'suffix' ? `${token}A` : kind;

        const response = await resetPassword(ctx, { token: forged, newPassword: NEW_PASSWORD });

        expectBetterAuthError(response, 'INVALID_TOKEN');
        expect(await passwordHashOf(ctx, member.userId)).toBe(hash);
        expectReset(await resetPassword(ctx, { token, newPassword: NEW_PASSWORD }));
      },
    );

    it('T058 US4 сценарий 5, FR-004: новый пароль 9 символов → 400 PASSWORD_TOO_SHORT, пароль не изменён, токен действует', async () => {
      const { member, token } = await issued();
      const hash = await passwordHashOf(ctx, member.userId);

      const short = await resetPassword(ctx, { token, newPassword: SHORT_PASSWORD });

      expectBetterAuthError(short, 'PASSWORD_TOO_SHORT');
      expect(await passwordHashOf(ctx, member.userId)).toBe(hash);
      expect(await verificationsOf(ctx, member.userId)).toHaveLength(1);
      // Ссылка остаётся действующей: тот же токен с годным паролем проходит.
      expectReset(await resetPassword(ctx, { token, newPassword: NEW_PASSWORD }));
      expect((await signIn(ctx, member.email, NEW_PASSWORD)).statusCode).toBe(200);
    });

    it('T058 B-4, FR-004: новый пароль 129 символов → 400 PASSWORD_TOO_LONG, токен действует', async () => {
      const { member, token } = await issued();

      const long = await resetPassword(ctx, { token, newPassword: 'p'.repeat(129) });

      expectBetterAuthError(long, 'PASSWORD_TOO_LONG');
      expect(await verificationsOf(ctx, member.userId)).toHaveLength(1);
      expectReset(await resetPassword(ctx, { token, newPassword: NEW_PASSWORD }));
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'T058 FR-033, B-4: POST %s → 403 ORIGIN_NOT_ALLOWED, пароль не изменён, токен действует',
      async (_title, origin) => {
        const { member, token } = await issued();
        const hash = await passwordHashOf(ctx, member.userId);

        const rejected = await resetPassword(ctx, { token, newPassword: NEW_PASSWORD }, { origin });

        expectEnvelope(rejected, 403, 'ORIGIN_NOT_ALLOWED');
        expect(await passwordHashOf(ctx, member.userId)).toBe(hash);
        expectReset(await resetPassword(ctx, { token, newPassword: NEW_PASSWORD }));
      },
    );

    it('T058 Edge Cases: участник вошёл на другом устройстве и задаёт пароль по ссылке с cookie этой сессии → 200, сессия завершена', async () => {
      const { member, token } = await issued();
      const cookie = await sessionCookie(ctx, member);

      expectReset(await resetPassword(ctx, { token, newPassword: NEW_PASSWORD }, { cookie }));

      expectEnvelope(await getMe(ctx, cookie), 401, 'UNAUTHENTICATED');
      expect(await sessionsOf(ctx, member.userId)).toEqual([]);
    });

    it('T058 AC-8: после сброса admin выпускает участнику новую ссылку — она работает', async () => {
      const { member, token, adminCookie } = await issued();

      expectReset(await resetPassword(ctx, { token, newPassword: NEW_PASSWORD }));

      const next = tokenOf(
        expectIssued(await issue(ctx, member.profileId, { cookie: adminCookie })),
      );

      expectReset(
        await resetPassword(ctx, { token: next, newPassword: 'reset-third-password-03' }),
      );
      expect((await signIn(ctx, member.email, 'reset-third-password-03')).statusCode).toBe(200);
      expect((await signIn(ctx, member.email, NEW_PASSWORD)).statusCode).toBe(401);
    });
  });
});

describe('T058 E-5 лимит выпуска ссылок сброса (FR-020, R-7)', () => {
  const IP = '203.0.113.60';
  let ctx: TestApp;

  // Счётчики лимита живут в экземпляре приложения: у каждого теста — своё приложение.
  beforeEach(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);
  });

  afterEach(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function issueTimes(cookie: string, profileId: string, times: number) {
    let last: TestResponse | undefined;

    for (let attempt = 1; attempt <= times; attempt += 1) {
      last = await issue(ctx, profileId, { cookie, ip: IP });

      expect(last.statusCode, `выпуск № ${attempt}`).toBe(201);
    }

    return last!;
  }

  it('T058 FR-020: 31-й выпуск за час одним admin → 429 RATE_LIMITED с Retry-After; последняя выпущенная ссылка действует', async () => {
    const { admin, member } = await familyWithMember(ctx);
    const cookie = await sessionCookie(ctx, admin);

    const last = await issueTimes(cookie, member.profileId, ISSUE_LIMIT);
    const [row] = await verificationsOf(ctx, member.userId);
    const blocked = await issue(ctx, member.profileId, { cookie, ip: IP });
    const retryAfter = Number(blocked.headers['retry-after']);

    expectEnvelope(blocked, 429, 'RATE_LIMITED');
    expect(blocked.headers['retry-after']).toBeDefined();
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(HOUR_SECONDS);
    expect(blocked.body).not.toContain('reset-password#');
    // Отклонённый запрос прежнюю ссылку не отзывает и новую не выпускает.
    expect(await verificationsOf(ctx, member.userId)).toEqual([row]);
    expectReset(
      await resetPassword(ctx, {
        token: tokenOf(expectIssued(last)),
        newPassword: NEW_PASSWORD,
      }),
    );
  });

  it('T058 FR-020, R-7: ключ лимита — пользователь, не IP и не участник: другой участник тем же admin → 429; другой admin с того же адреса → 201', async () => {
    const { a, b } = await createTwoFamilies(ctx);
    const cookieA = await sessionCookie(ctx, a.admin);

    await issueTimes(cookieA, a.member.profileId, ISSUE_LIMIT);

    expectEnvelope(
      await issue(ctx, a.admin.profileId, { cookie: cookieA, ip: IP }),
      429,
      'RATE_LIMITED',
    );
    expectEnvelope(
      await issue(ctx, a.member.profileId, { cookie: cookieA, ip: '203.0.113.61' }),
      429,
      'RATE_LIMITED',
    );
    expectIssued(
      await issue(ctx, b.member.profileId, { cookie: await sessionCookie(ctx, b.admin), ip: IP }),
    );
  });

  it('T058 FR-020, R-7: лимит выпуска не действует на B-4 и список участников', async () => {
    const { admin, member } = await familyWithMember(ctx);
    const cookie = await sessionCookie(ctx, admin);

    const last = await issueTimes(cookie, member.profileId, ISSUE_LIMIT);

    expectEnvelope(await issue(ctx, member.profileId, { cookie, ip: IP }), 429, 'RATE_LIMITED');

    const members = await ctx.app.inject({
      method: 'GET',
      url: '/api/family/members',
      headers: { cookie },
      remoteAddress: IP,
    });

    expect(members.statusCode).toBe(200);
    expectReset(
      await resetPassword(
        ctx,
        { token: tokenOf(expectIssued(last)), newPassword: NEW_PASSWORD },
        { ip: IP },
      ),
    );
  });
});

describe('T058 E-5, B-4 логи (FR-032, N-PRV-03, C14)', () => {
  let ctx: TestApp;
  const chunks: string[] = [];

  beforeAll(async () => {
    ctx = await createTestApp({
      logger: {
        ...buildLoggerOptions(),
        level: 'trace',
        stream: {
          write(chunk: string) {
            chunks.push(chunk);
          },
        },
      },
    });
  });

  beforeEach(async () => {
    chunks.length = 0;
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it('T058 FR-032: выпуск ссылки и смена пароля — в выводе логгера нет токена сброса, паролей, email и значения cookie сессии', async () => {
    const { admin, member } = await familyWithMember(ctx);
    const cookie = await sessionCookie(ctx, admin);
    const sessionToken = cookie.slice(cookie.indexOf('=') + 1);

    const first = tokenOf(expectIssued(await issue(ctx, member.profileId, { cookie })));
    const second = tokenOf(expectIssued(await issue(ctx, member.profileId, { cookie })));

    expectBetterAuthError(
      await resetPassword(ctx, { token: first, newPassword: NEW_PASSWORD }),
      'INVALID_TOKEN',
    );
    expectBetterAuthError(
      await resetPassword(ctx, { token: second, newPassword: SHORT_PASSWORD }),
      'PASSWORD_TOO_SHORT',
    );
    expectReset(await resetPassword(ctx, { token: second, newPassword: NEW_PASSWORD }));

    const output = chunks.join('');

    expect(output).toContain('/password-reset');
    expect(output).toContain('/api/auth/reset-password');
    for (const secret of [
      first,
      second,
      'reset-password#',
      NEW_PASSWORD,
      OLD_PASSWORD,
      SHORT_PASSWORD,
      member.email,
      admin.email,
      sessionToken,
      decodeURIComponent(sessionToken),
    ]) {
      expect(output).not.toContain(secret);
    }
  });

  it('T058 FR-032: отказы 403 и 404 на E-5 — в выводе логгера нет email участников', async () => {
    const { a, b } = await createTwoFamilies(ctx);

    const forbidden = await issue(ctx, a.admin.profileId, {
      cookie: await sessionCookie(ctx, a.member),
    });
    const foreign = await issue(ctx, b.member.profileId, {
      cookie: await sessionCookie(ctx, a.admin),
    });
    const output = chunks.join('');

    expectEnvelope(forbidden, 403, 'FORBIDDEN');
    expectEnvelope(foreign, 404, 'NOT_FOUND');
    for (const user of [a.admin, a.member, b.admin, b.member]) {
      expect(output).not.toContain(user.email);
    }
  });
});
