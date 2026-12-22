import {
  meSchema,
  type ErrorEnvelope,
  type Me,
  type MembersResponse,
} from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { account, member, organization, profile, session, user } from '../../db/schema/index.js';
import { buildLoggerOptions } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  cookieHeader,
  createFamily,
  resetDb,
  sessionCookie,
} from '../../test/factories.js';
import {
  cookieOf,
  EMPTY_DB,
  expectEnvelope,
  rowCounts,
  setCookies,
  type TestResponse,
} from '../../test/http.js';
import {
  FAMILY_EMOJI,
  MIXED_TITLE,
  MIXED_TITLE_CLEAN,
  ONLY_INVISIBLE,
  ZWSP,
} from '../../test/invisible.js';

// T027. Источник: specs/001-auth-family/spec.md, User Story 1 (AS-1…AS-5), FR-001…005, FR-020,
// FR-026, FR-033, FR-035, Edge Cases; contracts/api.md, E-1 и «Общие правила»;
// research.md R-4, R-7, R-10, R-18; data-model.md I-1, I-3.

// Фиктивные значения только для тестов (C14).
const PASSWORD = 'register-password-01';
const OTHER_PASSWORD = 'register-password-02';
const FAILURE_MARKER = 'register-test-failure-marker';
const MINUTE_MS = 60_000;
// S-2: аккаунт без участия считается остатком сбоя отката через 10 минут после создания.
const ORPHAN_AGE_MS = 10 * MINUTE_MS;

type Body = Record<string, unknown>;

type RegisterOptions = { cookie?: string; origin?: string | null; ip?: string };

let sequence = 0;

// Лимит E-1 — 10 / час на IP (R-7): запрос без явного адреса идёт с нового адреса.
function nextIp(): string {
  sequence += 1;

  return `198.51.${Math.floor(sequence / 250)}.${(sequence % 250) + 1}`;
}

function validBody(overrides: Body = {}): Body {
  sequence += 1;

  return {
    email: `register-${sequence}@example.test`,
    password: PASSWORD,
    displayName: 'Анна',
    familyName: 'Ивановы',
    language: 'ru',
    ...overrides,
  };
}

function register(ctx: TestApp, body: unknown, options: RegisterOptions = {}) {
  const headers: Record<string, string> = {};
  const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

  if (origin !== null) headers.origin = origin;
  if (options.cookie) headers.cookie = options.cookie;

  return ctx.app.inject({
    method: 'POST',
    url: '/api/register',
    headers,
    remoteAddress: options.ip ?? nextIp(),
    payload: body as object,
  });
}

function getMe(ctx: TestApp, cookie: string) {
  return ctx.app.inject({ method: 'GET', url: '/api/me', headers: cookie ? { cookie } : {} });
}

function signIn(ctx: TestApp, email: string, password: string) {
  return ctx.app.inject({
    method: 'POST',
    url: '/api/auth/sign-in/email',
    headers: { origin: ctx.config.appUrl },
    remoteAddress: nextIp(),
    payload: { email, password },
  });
}

function expectCreated(response: TestResponse): Me {
  expect(response.statusCode).toBe(201);

  const parsed = meSchema.safeParse(response.json<unknown>());

  expect(parsed.success).toBe(true);

  return response.json<Me>();
}

// Пути полей из `error.fields` без повторов: у одного поля может быть несколько ошибок.
function fieldPaths(response: TestResponse): string[] {
  const paths = (response.json<ErrorEnvelope>().error.fields ?? []).map((field) => field.path);

  return [...new Set(paths)];
}

describe('T027 E-1 POST /api/register', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  describe('успешная регистрация (AC-1, FR-001, FR-002)', () => {
    it('T027 AC-1, FR-002: 201, Me с role = admin; в БД аккаунт, семья, участие admin и взрослый профиль', async () => {
      const body = validBody({ displayName: 'Анна', familyName: 'Ивановы', language: 'ru' });

      const response = await register(ctx, body);
      const me = expectCreated(response);

      const users = await ctx.db.select().from(user);
      const accounts = await ctx.db.select().from(account);
      const families = await ctx.db.select().from(organization);
      const members = await ctx.db.select().from(member);
      const profiles = await ctx.db.select().from(profile);

      // Строгое равенство: в ответе нет полей сверх `Me`.
      expect(response.json<unknown>()).toEqual({
        user: { id: users[0]?.id, email: body.email },
        profile: { id: profiles[0]?.id, displayName: 'Анна', language: 'ru' },
        family: { id: families[0]?.id, name: 'Ивановы' },
        role: 'admin',
      });

      expect(users).toHaveLength(1);
      expect(users[0]).toMatchObject({ id: me.user.id, email: body.email });
      expect(accounts).toHaveLength(1);
      expect(accounts[0]?.userId).toBe(me.user.id);
      expect(families).toHaveLength(1);
      expect(families[0]).toMatchObject({ id: me.family.id, name: 'Ивановы' });
      expect(members).toHaveLength(1);
      expect(members[0]).toMatchObject({
        userId: me.user.id,
        organizationId: me.family.id,
        role: 'admin',
      });
      // FR-026, I-1: ровно один взрослый профиль; `family_id` профиля — созданная семья.
      expect(profiles).toHaveLength(1);
      expect(profiles[0]).toMatchObject({
        id: me.profile.id,
        familyId: me.family.id,
        userId: me.user.id,
        managedByProfileId: null,
        displayName: 'Анна',
        language: 'ru',
      });
    });

    it.each(['ru', 'en'] as const)(
      'T027 AC-1, US5 AS-4: profile.language = %s и display_name берутся из тела запроса',
      async (language) => {
        const body = validBody({ displayName: 'Борис Петров', familyName: 'Петровы', language });

        const me = expectCreated(await register(ctx, body));
        const [row] = await ctx.db.select().from(profile).where(eq(profile.id, me.profile.id));

        expect(me.profile).toEqual({ id: row?.id, displayName: 'Борис Петров', language });
        expect(row).toMatchObject({ displayName: 'Борис Петров', language });
      },
    );

    it('T027 AC-1, R-4, R-18: Set-Cookie даёт рабочую сессию с активной семьёй — GET /api/me сразу → 200 с тем же Me', async () => {
      const response = await register(ctx, validBody());
      const me = expectCreated(response);
      const cookie = cookieOf(response);
      const sessionLine = setCookies(response).find((line) => line.includes('session_token='));

      const again = await getMe(ctx, cookie);
      const sessions = await ctx.db.select().from(session);

      // N-SEC-13, plan.md «Constraints»: cookie сессии — HttpOnly и SameSite=Lax.
      expect(sessionLine).toBeDefined();
      expect(sessionLine).toMatch(/HttpOnly/i);
      expect(sessionLine).toMatch(/SameSite=Lax/i);
      expect(again.statusCode).toBe(200);
      expect(again.json<unknown>()).toEqual(me);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]).toMatchObject({
        userId: me.user.id,
        activeOrganizationId: me.family.id,
      });
    });

    it('T027 US1 Independent Test, FR-030: после регистрации в списке участников семьи один admin', async () => {
      const response = await register(ctx, validBody({ displayName: 'Анна' }));
      const me = expectCreated(response);

      const list = await ctx.app.inject({
        method: 'GET',
        url: '/api/family/members',
        headers: { cookie: cookieOf(response) },
      });

      expect(list.statusCode).toBe(200);
      expect(list.json<MembersResponse>()).toEqual({
        members: [{ profileId: me.profile.id, displayName: 'Анна', role: 'admin' }],
      });
    });

    it('T027 FR-014: зарегистрированный аккаунт входит по email и паролю из запроса', async () => {
      const body = validBody();
      const me = expectCreated(await register(ctx, body));

      const login = await signIn(ctx, String(body.email), PASSWORD);
      const wrong = await signIn(ctx, String(body.email), OTHER_PASSWORD);

      expect(login.statusCode).toBe(200);
      expect(login.json<{ user: { id: string } }>().user.id).toBe(me.user.id);
      expect(wrong.statusCode).toBe(401);
    });

    it('T027 FR-005, contracts «Типы»: email обрезается и приводится к нижнему регистру; имя и название семьи обрезаются', async () => {
      const response = await register(
        ctx,
        validBody({
          email: '  New.Admin@Example.TEST ',
          displayName: '  Анна  ',
          familyName: '  Ивановы ',
        }),
      );
      const me = expectCreated(response);

      const [userRow] = await ctx.db.select().from(user);
      const [familyRow] = await ctx.db.select().from(organization);
      const [profileRow] = await ctx.db.select().from(profile);

      expect(me.user.email).toBe('new.admin@example.test');
      expect(me.profile.displayName).toBe('Анна');
      expect(me.family.name).toBe('Ивановы');
      expect(userRow?.email).toBe('new.admin@example.test');
      expect(familyRow?.name).toBe('Ивановы');
      expect(profileRow?.displayName).toBe('Анна');
    });

    it('T027 FR-003: две регистрации создают две разные семьи, каждый — admin своей', async () => {
      const first = expectCreated(await register(ctx, validBody({ familyName: 'Семья 1' })));
      const second = expectCreated(await register(ctx, validBody({ familyName: 'Семья 1' })));

      expect(second.family.id).not.toBe(first.family.id);
      expect(second.user.id).not.toBe(first.user.id);
      expect(second.profile.id).not.toBe(first.profile.id);
      expect(await rowCounts(ctx.db)).toMatchObject({
        user: 2,
        organization: 2,
        member: 2,
        profile: 2,
      });
    });

    it('T027 C14, FR-032: пароль не попадает в ответ и в БД открытым текстом', async () => {
      const response = await register(ctx, validBody());

      expectCreated(response);

      const [row] = await ctx.db.select().from(account);

      expect(response.body).not.toContain(PASSWORD);
      expect(setCookies(response).join('\n')).not.toContain(PASSWORD);
      expect(row?.password).toBeTruthy();
      expect(row?.password).not.toContain(PASSWORD);
    });
  });

  describe('пароль (FR-004, R-AUTH-10)', () => {
    it('T027 AS-2, FR-004: пароль 9 символов → 400 VALIDATION_ERROR, fields[].path = password, ничего не создано', async () => {
      const response = await register(ctx, validBody({ password: 'a'.repeat(9) }));

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(response.json<ErrorEnvelope>().error.fields).toEqual([
        { path: 'password', code: 'too_small' },
      ]);
      expect(setCookies(response)).toEqual([]);
      expect(await rowCounts(ctx.db)).toEqual(EMPTY_DB);
    });

    it('T027 E-1 «Уточнения»: пароль 129 символов → 400 VALIDATION_ERROR, fields = password / too_big, ничего не создано', async () => {
      const response = await register(ctx, validBody({ password: 'a'.repeat(129) }));

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(response.json<ErrorEnvelope>().error.fields).toEqual([
        { path: 'password', code: 'too_big' },
      ]);
      expect(await rowCounts(ctx.db)).toEqual(EMPTY_DB);
    });

    it.each([
      ['10 одинаковых букв', 'a'.repeat(10)],
      ['10 одинаковых цифр', '1'.repeat(10)],
      ['128 символов', 'b'.repeat(128)],
    ])('T027 AS-3, FR-004: пароль — %s → 201, вход с ним работает', async (_title, password) => {
      const body = validBody({ password });

      expectCreated(await register(ctx, body));

      expect((await signIn(ctx, String(body.email), password)).statusCode).toBe(200);
    });

    it('T027 FR-004: пробелы по краям пароля не обрезаются — 8 символов с двумя пробелами проходят как 10', async () => {
      const password = ` ${'c'.repeat(8)} `;
      const body = validBody({ password });

      expectCreated(await register(ctx, body));

      expect((await signIn(ctx, String(body.email), password)).statusCode).toBe(200);
      expect((await signIn(ctx, String(body.email), password.trim())).statusCode).toBe(401);
    });
  });

  describe('обязательные поля (AS-4)', () => {
    const FIELDS = ['email', 'password', 'displayName', 'familyName', 'language'] as const;

    it.each(FIELDS)(
      'T027 AS-4: пустое поле %s → 400 VALIDATION_ERROR с этим полем в fields, ничего не создано',
      async (field) => {
        const response = await register(ctx, validBody({ [field]: '' }));

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(fieldPaths(response)).toEqual([field]);
        expect(setCookies(response)).toEqual([]);
        expect(await rowCounts(ctx.db)).toEqual(EMPTY_DB);
      },
    );

    it.each(FIELDS)(
      'T027 AS-4: поле %s отсутствует → 400 VALIDATION_ERROR с этим полем в fields, ничего не создано',
      async (field) => {
        const body = validBody();
        delete body[field];

        const response = await register(ctx, body);

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(fieldPaths(response)).toEqual([field]);
        expect(await rowCounts(ctx.db)).toEqual(EMPTY_DB);
      },
    );

    it.each(['displayName', 'familyName'] as const)(
      'T027 AS-4, contracts «Типы»: поле %s из одних пробелов → 400, ничего не создано',
      async (field) => {
        const response = await register(ctx, validBody({ [field]: '   ' }));

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(fieldPaths(response)).toEqual([field]);
        expect(await rowCounts(ctx.db)).toEqual(EMPTY_DB);
      },
    );

    it.each([
      ['email без домена', { email: 'not-an-email' }, 'email'],
      ['language вне ru / en', { language: 'de' }, 'language'],
      ['displayName длиннее 80 символов', { displayName: 'я'.repeat(81) }, 'displayName'],
      ['familyName длиннее 80 символов', { familyName: 'я'.repeat(81) }, 'familyName'],
    ])('T027 contracts «Типы»: %s → 400, ничего не создано', async (_title, overrides, field) => {
      const response = await register(ctx, validBody(overrides));

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(fieldPaths(response)).toEqual([field]);
      expect(await rowCounts(ctx.db)).toEqual(EMPTY_DB);
    });

    it('T027 AS-4: пустое тело → 400 VALIDATION_ERROR со всеми пятью полями, ничего не создано', async () => {
      const response = await register(ctx, {});

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(fieldPaths(response).sort()).toEqual([...FIELDS].sort());
      expect(await rowCounts(ctx.db)).toEqual(EMPTY_DB);
    });

    it('T027 FR-032: ответ на ошибку валидации не повторяет присланные значения', async () => {
      const body = validBody({ password: 'short-pw9', language: 'de' });

      const response = await register(ctx, body);

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(response.body).not.toContain('short-pw9');
      expect(response.body).not.toContain(String(body.email));
    });
  });

  describe('занятый email (FR-005, FR-035)', () => {
    it('T027 AS-5, FR-035: существующий email → 409 EMAIL_TAKEN; аккаунт и семья не созданы, прежний аккаунт не тронут', async () => {
      const { admin } = await createFamily(ctx, { admin: { email: 'taken@example.test' } });
      const before = await rowCounts(ctx.db);

      const response = await register(
        ctx,
        validBody({ email: 'taken@example.test', password: OTHER_PASSWORD }),
      );

      expectEnvelope(response, 409, 'EMAIL_TAKEN');
      expect(setCookies(response)).toEqual([]);
      expect(await rowCounts(ctx.db)).toEqual(before);
      expect(await ctx.db.select({ id: user.id }).from(user)).toEqual([{ id: admin.userId }]);
      // Пароль прежнего аккаунта не заменён.
      expect((await signIn(ctx, admin.email, admin.password)).statusCode).toBe(200);
      expect((await signIn(ctx, admin.email, OTHER_PASSWORD)).statusCode).toBe(401);
    });

    it.each(['TAKEN@EXAMPLE.TEST', 'Taken@Example.Test', '  taken@example.test  '])(
      'T027 FR-005: email «%s» при существующем taken@example.test → 409 EMAIL_TAKEN, семья не создана',
      async (email) => {
        await createFamily(ctx, { admin: { email: 'taken@example.test' } });
        const before = await rowCounts(ctx.db);

        const response = await register(ctx, validBody({ email }));

        expectEnvelope(response, 409, 'EMAIL_TAKEN');
        expect(setCookies(response)).toEqual([]);
        expect(await rowCounts(ctx.db)).toEqual(before);
      },
    );

    it('T027 FR-035: email участника с ролью member → 409 EMAIL_TAKEN, участник остаётся в своей семье', async () => {
      const { family } = await createFamily(ctx);
      const existing = await addMember(ctx, family, { email: 'member-taken@example.test' });
      const before = await rowCounts(ctx.db);

      const response = await register(ctx, validBody({ email: existing.email }));
      const [row] = await ctx.db.select().from(member).where(eq(member.userId, existing.userId));

      expectEnvelope(response, 409, 'EMAIL_TAKEN');
      expect(await rowCounts(ctx.db)).toEqual(before);
      expect(row).toMatchObject({ organizationId: family.id, role: 'member' });
    });

    it('T027 FR-035: повторная регистрация с тем же email через E-1 → 409 EMAIL_TAKEN, вторая семья не создана', async () => {
      const body = validBody();
      const first = await register(ctx, body);

      expectCreated(first);

      const before = await rowCounts(ctx.db);
      const second = await register(ctx, { ...body, familyName: 'Другая семья' });

      expectEnvelope(second, 409, 'EMAIL_TAKEN');
      expect(await rowCounts(ctx.db)).toEqual(before);
      // Сессия первой регистрации продолжает работать.
      expect((await getMe(ctx, cookieOf(first))).statusCode).toBe(200);
    });
  });

  describe('запрос с действующей сессией (E-1 «Уточнения»)', () => {
    it.each(['admin', 'member'] as const)(
      'T027 E-1: запрос с сессией %s → 409 ALREADY_IN_FAMILY, ничего не создано, сессия не заменена',
      async (role) => {
        const { family, admin } = await createFamily(ctx);
        const actor = role === 'admin' ? admin : await addMember(ctx, family);
        const cookie = await sessionCookie(ctx, actor);
        const before = await rowCounts(ctx.db);

        const response = await register(ctx, validBody(), { cookie });

        expectEnvelope(response, 409, 'ALREADY_IN_FAMILY');
        expect(setCookies(response)).toEqual([]);
        expect(await rowCounts(ctx.db)).toEqual(before);
        expect(await ctx.db.select().from(organization)).toHaveLength(1);
      },
    );

    it('T027 E-1: сессия, полученная регистрацией, при повторном POST с новым email → 409 ALREADY_IN_FAMILY', async () => {
      const first = await register(ctx, validBody());

      expectCreated(first);

      const before = await rowCounts(ctx.db);
      const second = await register(ctx, validBody(), { cookie: cookieOf(first) });

      expectEnvelope(second, 409, 'ALREADY_IN_FAMILY');
      expect(await rowCounts(ctx.db)).toEqual(before);
    });

    it('T027 E-1: cookie без действующей сессии регистрации не мешает → 201', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const name = cookie.slice(0, cookie.indexOf('='));

      const response = await register(ctx, validBody(), {
        cookie: `${name}=not-a-session-token`,
      });

      expectCreated(response);
    });
  });

  describe('проверка Origin (FR-033, R-9)', () => {
    it.each([
      ['без Origin', null],
      ['с чужим Origin', 'https://evil.example.com'],
    ])(
      'T027 FR-033: POST %s → 403 ORIGIN_NOT_ALLOWED, ничего не создано; то же тело с Origin приложения → 201',
      async (_title, origin) => {
        const body = validBody();

        const rejected = await register(ctx, body, { origin });

        expectEnvelope(rejected, 403, 'ORIGIN_NOT_ALLOWED');
        expect(setCookies(rejected)).toEqual([]);
        expect(await rowCounts(ctx.db)).toEqual(EMPTY_DB);

        // Причина отказа — только Origin.
        expectCreated(await register(ctx, body));
      },
    );
  });

  describe('сбой после создания аккаунта (I-3, R-4)', () => {
    // I-3: после сбоя не остаётся ни аккаунта, ни сессии, ни семьи, ни участия, ни профиля.
    async function expectRolledBack(response: TestResponse) {
      expectEnvelope(response, 500, 'INTERNAL_ERROR');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'INTERNAL_ERROR', message: 'INTERNAL_ERROR' },
      });
      expect(response.body).not.toContain(FAILURE_MARKER);
      expect(await rowCounts(ctx.db)).toEqual(EMPTY_DB);
      // Cookie ответа, если он есть, сессии не даёт.
      expect((await getMe(ctx, cookieOf(response))).statusCode).toBe(401);
    }

    it('T027 I-3: createOrganization отказывает → 500 INTERNAL_ERROR, аккаунт удалён; повтор с тем же email → 201', async () => {
      const body = validBody();
      const spy = vi
        .spyOn(ctx.auth.api, 'createOrganization')
        .mockRejectedValueOnce(new Error(FAILURE_MARKER));

      const failed = await register(ctx, body);

      await expectRolledBack(failed);
      expect(spy).toHaveBeenCalledTimes(1);

      // Мок одноразовый: повторная регистрация идёт в настоящий createOrganization.
      const retried = await register(ctx, body);
      const me = expectCreated(retried);

      expect(me.user.email).toBe(body.email);
      expect((await getMe(ctx, cookieOf(retried))).statusCode).toBe(200);
      expect(await rowCounts(ctx.db)).toMatchObject({
        user: 1,
        organization: 1,
        member: 1,
        profile: 1,
      });
    });

    it('T027 I-3: сбой после того, как семья, участие и профиль созданы → 500, удалены аккаунт, участие, профиль и семья', async () => {
      const body = validBody();
      const original = ctx.auth.api.createOrganization;
      const failing = (async (...args: Parameters<typeof original>) => {
        await original(...args);
        throw new Error(FAILURE_MARKER);
      }) as unknown as typeof original;
      const spy = vi.spyOn(ctx.auth.api, 'createOrganization').mockImplementationOnce(failing);

      const failed = await register(ctx, body);

      await expectRolledBack(failed);
      expect(spy).toHaveBeenCalledTimes(1);

      expectCreated(await register(ctx, body));
    });

    it('T027 I-3, R-4: setActiveOrganization отказывает → 500, удалены аккаунт, сессия, участие, профиль и семья', async () => {
      const body = validBody();
      const spy = vi
        .spyOn(ctx.auth.api, 'setActiveOrganization')
        .mockRejectedValueOnce(new Error(FAILURE_MARKER));

      const failed = await register(ctx, body);

      await expectRolledBack(failed);
      expect(spy).toHaveBeenCalledTimes(1);

      expectCreated(await register(ctx, body));
    });

    it('T027 I-3: сбой одной регистрации не трогает существующие семьи', async () => {
      const { family, admin } = await createFamily(ctx);
      const existing = await addMember(ctx, family);
      const before = await rowCounts(ctx.db);

      vi.spyOn(ctx.auth.api, 'createOrganization').mockRejectedValueOnce(new Error(FAILURE_MARKER));

      const failed = await register(ctx, validBody());
      const users = await ctx.db.select({ id: user.id }).from(user);

      expectEnvelope(failed, 500, 'INTERNAL_ERROR');
      expect(await rowCounts(ctx.db)).toEqual(before);
      expect(users.map((row) => row.id).sort()).toEqual([admin.userId, existing.userId].sort());
    });
  });

  describe('аккаунт без участия — остаток сбоя отката (spec Edge Cases, T031)', () => {
    // Аккаунт без семьи через API собственных роутов не получить: создаётся напрямую в Better Auth.
    async function createOrphan(email: string) {
      const { headers, response } = await ctx.auth.api.signUpEmail({
        body: { email, password: OTHER_PASSWORD, name: 'Остаток' },
        returnHeaders: true,
      });

      return { userId: response.user.id, cookie: cookieHeader(headers) };
    }

    // S-2: остатком считается аккаунт старше 10 минут. `updated_at` сдвигается вместе
    // с `created_at`: иначе `$onUpdate` схемы поставил бы текущее время.
    async function ageUser(userId: string, ageMs: number) {
      const at = new Date(Date.now() - ageMs);

      await ctx.db.update(user).set({ createdAt: at, updatedAt: at }).where(eq(user.id, userId));
    }

    // Возраст остатка — 11 минут: порог 10 минут + 1 минута (S-2). Отдельный случай «ровно
    // на границе — 11 минут» удалён по F-37 (ревью T080): он дословно повторял первую строку.
    it.each(['orphan@example.test', 'Orphan@Example.TEST'])(
      'T027 Edge Cases, S-2: регистрация с email «%s» аккаунта без участия возрастом 11 минут (порог — 10) → 201, прежний аккаунт и его сессия удалены',
      async (email) => {
        const orphan = await createOrphan('orphan@example.test');

        await ageUser(orphan.userId, ORPHAN_AGE_MS + MINUTE_MS);

        const response = await register(ctx, validBody({ email }));
        const me = expectCreated(response);
        const users = await ctx.db.select().from(user);
        const sessions = await ctx.db.select().from(session);

        expect(me.user.email).toBe('orphan@example.test');
        expect(me.user.id).not.toBe(orphan.userId);
        expect(users.map((row) => row.id)).toEqual([me.user.id]);
        expect(sessions.map((row) => row.userId)).toEqual([me.user.id]);
        expect(await rowCounts(ctx.db)).toMatchObject({
          user: 1,
          account: 1,
          organization: 1,
          member: 1,
          profile: 1,
        });
        // Действует пароль новой регистрации, не прежнего аккаунта.
        expect((await signIn(ctx, 'orphan@example.test', PASSWORD)).statusCode).toBe(200);
        expect((await signIn(ctx, 'orphan@example.test', OTHER_PASSWORD)).statusCode).toBe(401);
      },
    );

    it('T027 Edge Cases: аккаунт без участия старше 10 минут с другим email не удаляется', async () => {
      const orphan = await createOrphan('orphan@example.test');

      await ageUser(orphan.userId, ORPHAN_AGE_MS + MINUTE_MS);

      const me = expectCreated(await register(ctx, validBody()));
      const users = await ctx.db.select({ id: user.id }).from(user);

      expect(users.map((row) => row.id).sort()).toEqual([orphan.userId, me.user.id].sort());
    });

    // S-2 (ревью US1): аккаунт без участия моложе 10 минут может принадлежать регистрации,
    // которая идёт прямо сейчас (между signUpEmail и createOrganization). Его удаление
    // отдало бы email второму запросу.
    it.each([
      ['только что созданного', 0],
      ['созданного 9 минут назад', ORPHAN_AGE_MS - MINUTE_MS],
    ])(
      'S-2 FR-035: регистрация с email аккаунта без участия, %s → 409 EMAIL_TAKEN, прежний аккаунт цел',
      async (_title, ageMs) => {
        const orphan = await createOrphan('orphan@example.test');

        if (ageMs > 0) await ageUser(orphan.userId, ageMs);

        const before = await rowCounts(ctx.db);
        const usersBefore = await ctx.db.select().from(user);
        const accountsBefore = await ctx.db.select().from(account);
        const response = await register(
          ctx,
          validBody({ email: 'Orphan@Example.TEST', password: PASSWORD }),
        );
        const users = await ctx.db.select({ id: user.id }).from(user);
        const sessions = await ctx.db.select({ userId: session.userId }).from(session);

        expectEnvelope(response, 409, 'EMAIL_TAKEN');
        expect(setCookies(response)).toEqual([]);
        expect(await rowCounts(ctx.db)).toEqual(before);
        expect(users).toEqual([{ id: orphan.userId }]);
        // Сессия и пароль прежнего аккаунта не тронуты.
        expect(sessions).toEqual([{ userId: orphan.userId }]);
        expect(
          await ctx.auth.api.getSession({ headers: new Headers({ cookie: orphan.cookie }) }),
        ).toMatchObject({ user: { id: orphan.userId } });
        // T040: вход аккаунта без участия даёт 401 при любом пароле (`auth/sign-in.test.ts`),
        // поэтому «пароль не тронут» проверяется по строкам БД: хеш `account.password` и строка
        // `user` те же, что до запроса.
        expect(accountsBefore).toHaveLength(1);
        expect(accountsBefore[0]!.userId).toBe(orphan.userId);
        expect(accountsBefore[0]!.password).toEqual(expect.any(String));
        expect(await ctx.db.select().from(account)).toEqual(accountsBefore);
        expect(await ctx.db.select().from(user)).toEqual(usersBefore);
        expect((await signIn(ctx, 'orphan@example.test', PASSWORD)).statusCode).toBe(401);
      },
    );

    // S-10 (ревью US1): сбой между созданием участия и профиля (хук afterAddMember) оставляет
    // аккаунт с участием, но без профиля. Войти им нельзя (актора нет), email занят навсегда.
    describe('S-10: аккаунт с участием без профиля', () => {
      // Через API такое состояние не получить: профиль удаляется напрямую.
      async function createBroken(email: string) {
        const created = await createFamily(ctx, { admin: { email } });

        await ctx.db.delete(profile).where(eq(profile.userId, created.admin.userId));

        return created;
      }

      it('S-10 I-3: участие без профиля старше 10 минут → повторная регистрация 201; прежние аккаунт, участие и семья без других участников удалены; чужая семья не тронута', async () => {
        const other = await createFamily(ctx, { familyName: 'Чужая семья' });
        const otherMember = await addMember(ctx, other.family);
        const broken = await createBroken('broken@example.test');

        await ageUser(broken.admin.userId, ORPHAN_AGE_MS + MINUTE_MS);

        const response = await register(
          ctx,
          validBody({ email: 'broken@example.test', familyName: 'Новая семья' }),
        );
        const me = expectCreated(response);

        const users = await ctx.db.select({ id: user.id }).from(user);
        const families = await ctx.db.select({ id: organization.id }).from(organization);
        const members = await ctx.db
          .select({ userId: member.userId, familyId: member.organizationId })
          .from(member);
        const profiles = await ctx.db
          .select({ userId: profile.userId, familyId: profile.familyId })
          .from(profile);

        expect(me.user.email).toBe('broken@example.test');
        expect(me.user.id).not.toBe(broken.admin.userId);
        expect(me.family.id).not.toBe(broken.family.id);
        // Прежние строки удалены.
        expect(users.map((row) => row.id)).not.toContain(broken.admin.userId);
        expect(families.map((row) => row.id)).not.toContain(broken.family.id);
        expect(members.map((row) => row.userId)).not.toContain(broken.admin.userId);
        expect(members.map((row) => row.familyId)).not.toContain(broken.family.id);
        // Остались чужая семья целиком и новая семья.
        expect(users.map((row) => row.id).sort()).toEqual(
          [other.admin.userId, otherMember.userId, me.user.id].sort(),
        );
        expect(families.map((row) => row.id).sort()).toEqual(
          [other.family.id, me.family.id].sort(),
        );
        expect(members).toHaveLength(3);
        expect(profiles).toHaveLength(3);
        expect(members).toEqual(
          expect.arrayContaining([
            { userId: other.admin.userId, familyId: other.family.id },
            { userId: otherMember.userId, familyId: other.family.id },
            { userId: me.user.id, familyId: me.family.id },
          ]),
        );
        expect(profiles).toEqual(
          expect.arrayContaining([
            { userId: other.admin.userId, familyId: other.family.id },
            { userId: otherMember.userId, familyId: other.family.id },
            { userId: me.user.id, familyId: me.family.id },
          ]),
        );
        // Новая регистрация рабочая, участники чужой семьи входят как прежде.
        expect((await getMe(ctx, cookieOf(response))).statusCode).toBe(200);
        expect((await signIn(ctx, other.admin.email, other.admin.password)).statusCode).toBe(200);
        expect((await signIn(ctx, otherMember.email, otherMember.password)).statusCode).toBe(200);
      });

      it('S-10 FR-035: аккаунт с участием И профилем старше 10 минут не удаляется → 409 EMAIL_TAKEN', async () => {
        const { admin } = await createFamily(ctx, { admin: { email: 'healthy@example.test' } });

        await ageUser(admin.userId, ORPHAN_AGE_MS + MINUTE_MS);

        const before = await rowCounts(ctx.db);
        const response = await register(ctx, validBody({ email: 'healthy@example.test' }));

        expectEnvelope(response, 409, 'EMAIL_TAKEN');
        expect(await rowCounts(ctx.db)).toEqual(before);
        expect((await signIn(ctx, admin.email, admin.password)).statusCode).toBe(200);
      });
    });
  });

  // S-3 (ревью US1): проверка «email свободен» и вставка аккаунта не атомарны; проигравший
  // запрос упирается в уникальный индекс `user.email` и должен получить тот же ответ, что и
  // при обычном занятом email (FR-035), без остатков в БД (I-3).
  describe('S-3: одновременные регистрации с одним email', () => {
    it.each([1, 2, 3, 4, 5])(
      'S-3 FR-035, I-3: два параллельных POST с одним email (повтор %i) → ровно один 201 и один 409 EMAIL_TAKEN; одна семья, остатков нет',
      async (attempt) => {
        const email = `race-${attempt}@example.test`;

        const responses = await Promise.all([
          register(ctx, validBody({ email, familyName: 'Первая' })),
          register(ctx, validBody({ email, familyName: 'Вторая' })),
        ]);
        const statuses = responses.map((response) => response.statusCode).sort();
        const created = responses.find((response) => response.statusCode === 201);
        const rejected = responses.find((response) => response.statusCode !== 201);

        expect(statuses).toEqual([201, 409]);
        expectEnvelope(rejected!, 409, 'EMAIL_TAKEN');
        expect(setCookies(rejected!)).toEqual([]);

        const me = expectCreated(created!);

        // Ровно один согласованный набор строк: аккаунт, сессия, семья, участие, профиль.
        expect(await rowCounts(ctx.db)).toEqual({
          ...EMPTY_DB,
          user: 1,
          account: 1,
          session: 1,
          organization: 1,
          member: 1,
          profile: 1,
        });
        expect(await ctx.db.select({ id: user.id }).from(user)).toEqual([{ id: me.user.id }]);
        expect(await ctx.db.select({ id: organization.id }).from(organization)).toEqual([
          { id: me.family.id },
        ]);
        expect((await getMe(ctx, cookieOf(created!))).json<unknown>()).toEqual(me);
      },
    );
  });
});

describe('T027 E-1 лимит регистраций (FR-020, R-7)', () => {
  const LIMIT = 10;
  const HOUR_SECONDS = 3600;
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

  it('T027 FR-020: 11-й запрос за час с одного IP → 429 RATE_LIMITED с Retry-After, аккаунт не создан; другой IP проходит', async () => {
    const ip = '203.0.113.10';

    for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
      const allowed = await register(ctx, validBody(), { ip });

      expect(allowed.statusCode).toBe(201);
    }

    const before = await rowCounts(ctx.db);
    const blocked = await register(ctx, validBody(), { ip });
    const retryAfter = Number(blocked.headers['retry-after']);

    expectEnvelope(blocked, 429, 'RATE_LIMITED');
    expect(blocked.headers['retry-after']).toBeDefined();
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(HOUR_SECONDS);
    expect(setCookies(blocked)).toEqual([]);
    expect(before.user).toBe(LIMIT);
    expect(await rowCounts(ctx.db)).toEqual(before);

    const other = await register(ctx, validBody(), { ip: '203.0.113.20' });

    expect(other.statusCode).toBe(201);
  });

  it('T027 FR-020, R-7: лимит регистраций не действует на GET /api/me и вход', async () => {
    const ip = '203.0.113.30';
    const body = validBody();
    const first = await register(ctx, body, { ip });

    expect(first.statusCode).toBe(201);

    for (let attempt = 2; attempt <= LIMIT; attempt += 1) {
      await register(ctx, validBody(), { ip });
    }

    expect((await register(ctx, validBody(), { ip })).statusCode).toBe(429);

    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { cookie: cookieOf(first) },
      remoteAddress: ip,
    });
    const login = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/sign-in/email',
      headers: { origin: ctx.config.appUrl },
      remoteAddress: ip,
      payload: { email: body.email, password: PASSWORD },
    });

    expect(me.statusCode).toBe(200);
    expect(login.statusCode).toBe(200);
  });
});

describe('T027 E-1 логи (FR-032, N-PRV-03, C14)', () => {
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

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it('T027 FR-032: успешная регистрация — в выводе логгера нет пароля, email и значения cookie сессии', async () => {
    const body = validBody({ email: 'log-check@example.test' });

    const response = await register(ctx, body);

    expectCreated(response);

    const output = chunks.join('');
    const token = cookieOf(response).split('=')[1] ?? '';

    expect(output).toContain('/api/register');
    expect(token).not.toBe('');
    expect(output).not.toContain(PASSWORD);
    expect(output).not.toContain('log-check@example.test');
    expect(output).not.toContain(token);
    expect(output).not.toContain(decodeURIComponent(token));
  });

  it('T027 FR-032: отказы 400, 409 и 500 — в выводе логгера нет пароля и email', async () => {
    await createFamily(ctx, { admin: { email: 'log-taken@example.test' } });

    const invalid = await register(ctx, validBody({ password: 'short-pw9' }));
    const taken = await register(ctx, validBody({ email: 'log-taken@example.test' }));

    vi.spyOn(ctx.auth.api, 'createOrganization').mockRejectedValueOnce(new Error(FAILURE_MARKER));

    const failed = await register(ctx, validBody({ email: 'log-failed@example.test' }));
    const output = chunks.join('');

    expectEnvelope(invalid, 400, 'VALIDATION_ERROR');
    expectEnvelope(taken, 409, 'EMAIL_TAKEN');
    expectEnvelope(failed, 500, 'INTERNAL_ERROR');
    expect(output).not.toContain(PASSWORD);
    expect(output).not.toContain('short-pw9');
    expect(output).not.toContain('log-taken@example.test');
    expect(output).not.toContain('log-failed@example.test');
  });
});

// F5 T059. Источник: specs/006-wishlist-access/tasks.md T059; spec.md US6 (сценарии 3, 5),
// Clarifications («при регистрации, вступлении по приглашению и изменении профиля»), FR-043…FR-045,
// AC-18; contracts/api.md, «Невидимые символы» (`displayName`, E-1); research.md R-16.
describe('F5 T059 E-1: невидимые символы в отображаемом имени (FR-043…FR-045, AC-18)', () => {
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

  it('F5 T059 AC-18, US6 сценарий 3, FR-043: displayName "А U+202E Б U+200B В" → "АБВ" в Me, profile.display_name и user.name', async () => {
    const me = expectCreated(await register(ctx, validBody({ displayName: MIXED_TITLE })));

    expect(me.profile.displayName).toBe(MIXED_TITLE_CLEAN);
    const [profileRow] = await ctx.db.select().from(profile);
    const [userRow] = await ctx.db.select().from(user);
    expect(profileRow?.displayName).toBe(MIXED_TITLE_CLEAN);
    expect(userRow?.name).toBe(MIXED_TITLE_CLEAN);
  });

  it('F5 T059 FR-044: displayName с эмодзи «семья» (U+200D внутри) сохраняется без изменений', async () => {
    const displayName = `Анна ${FAMILY_EMOJI}`;

    const me = expectCreated(await register(ctx, validBody({ displayName })));

    expect(me.profile.displayName).toBe(displayName);
  });

  it('F5 T059 FR-045: длина — после удаления: 80 видимых символов с U+200B внутри → 201', async () => {
    const me = expectCreated(
      await register(ctx, validBody({ displayName: `${'я'.repeat(40)}${ZWSP}${'я'.repeat(40)}` })),
    );

    expect(me.profile.displayName).toBe('я'.repeat(80));
  });

  it.each(ONLY_INVISIBLE)(
    'F5 T059 US6 сценарий 5, FR-045: displayName — %s → 400 [{ displayName, too_small }], ничего не создано',
    async (_title, displayName) => {
      const response = await register(ctx, validBody({ displayName }));

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(response.json<ErrorEnvelope>().error.fields).toEqual([
        { path: 'displayName', code: 'too_small' },
      ]);
      expect(await rowCounts(ctx.db)).toEqual(EMPTY_DB);
    },
  );
});

// T067. Источник: specs/005-admin-panel/spec.md FR-043, FR-044, SC-012, Edge Cases;
// contracts/api.md, «Имена на входе», «Примеры ошибок валидации» (E-1); research.md R-19.
describe('T067 E-1: невидимые символы в названии семьи и управляющие в имени (FR-043, FR-044)', () => {
  let ctx: TestApp;
  const reportError = vi.fn<(error: unknown) => void>();

  beforeAll(async () => {
    ctx = await createTestApp({}, { reportError });
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    reportError.mockClear();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it('T067 FR-043: familyName "Семья U+200B" → 201, название "Семья" в Me и в БД', async () => {
    const me = expectCreated(await register(ctx, validBody({ familyName: 'Семья\u200B' })));

    expect(me.family.name).toBe('Семья');
    const [familyRow] = await ctx.db.select().from(organization);
    expect(familyRow?.name).toBe('Семья');
  });

  it('T067 FR-043, contracts «Примеры ошибок валидации»: familyName "U+FEFF U+200B" → 400 [{ familyName, too_small }], ничего не создано', async () => {
    const response = await register(ctx, validBody({ familyName: '\uFEFF\u200B' }));

    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(response.json<ErrorEnvelope>().error.fields).toEqual([
      { path: 'familyName', code: 'too_small' },
    ]);
    expect(await rowCounts(ctx.db)).toEqual(EMPTY_DB);
  });

  it('T067 FR-044, SC-012: displayName "a U+0000 b" → 400 [{ displayName, invalid_format }], не 500; пользователя, семьи и профиля нет, reportError не вызван', async () => {
    const response = await register(ctx, validBody({ displayName: 'a\u0000b' }));

    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(response.json<ErrorEnvelope>().error.fields).toEqual([
      { path: 'displayName', code: 'invalid_format' },
    ]);
    expect(setCookies(response)).toEqual([]);
    expect(await rowCounts(ctx.db)).toEqual(EMPTY_DB);
    expect(reportError).not.toHaveBeenCalled();
  });
});
