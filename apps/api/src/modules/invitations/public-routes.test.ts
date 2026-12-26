import {
  meSchema,
  type ErrorEnvelope,
  type InvitationCreated,
  type InvitationHistoryResponse,
  type Me,
  type MembersResponse,
} from '@family-wishlist/shared';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  account,
  familyInvitation,
  member,
  profile,
  session,
  user,
} from '../../db/schema/index.js';
import { buildLoggerOptions } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  cookieHeader,
  createFamily,
  createInvitation,
  createTwoFamilies,
  resetDb,
  sessionCookie,
  type InvitationState,
  type TestFamily,
  type TestInvitation,
  type TestUser,
} from '../../test/factories.js';
import {
  cookieOf,
  expectEnvelope,
  rowCounts,
  setCookies,
  type TestResponse,
} from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { MIXED_TITLE, MIXED_TITLE_CLEAN, ONLY_INVISIBLE } from '../../test/invisible.js';

// T049. Источник: specs/001-auth-family/tasks.md T049, T054; spec.md US3 (сценарии 2, 3, 6, 7,
// 11), FR-007…FR-010, FR-013, FR-020, FR-026, FR-032, FR-033, FR-035, Edge Cases;
// contracts/api.md E-9, E-10, тип `Me`, «Общие правила», «Уточнения»; research.md R-1, R-2, R-3,
// R-4, R-7, R-10, R-18; data-model.md, `family_invitation` (состояния, переходы), I-1…I-4;
// docs/nfr.md, «Rate limit», N-SEC-06.

const MINUTE_MS = 60_000;
const HOUR_SECONDS = 3600;
const ACCEPT_LIMIT = 10;
const LOOKUP_LIMIT = 30;
const FOREIGN_ORIGIN = 'https://evil.example.com';
// Фиктивные значения только для тестов (C14).
const PASSWORD = 'invitee-password-01';
const UNKNOWN_TOKEN = 'unknown-invitation-token-0000000000000000000';
const FAILURE_MARKER = 'invitation-test-failure-marker';
const SESSION_COOKIE_WITH_VALUE = /session_token=[^;]/;

type Body = Record<string, unknown>;

type SendOptions = {
  cookie?: string;
  // `undefined` — Origin приложения, `null` — без заголовка.
  origin?: string | null;
  ip?: string;
};

type Setup = { family: TestFamily; admin: TestUser; invitation: TestInvitation };

let sequence = 0;

// Лимиты E-9 и E-10 — по IP (R-7): запрос без явного адреса идёт с нового адреса.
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
    payload: payload as object,
  });
}

function lookup(ctx: TestApp, payload: unknown, options: SendOptions = {}) {
  return post(ctx, '/api/invitations/lookup', payload, options);
}

function accept(ctx: TestApp, payload: unknown, options: SendOptions = {}) {
  return post(ctx, '/api/invitations/accept', payload, options);
}

function acceptBody(token: string, overrides: Body = {}): Body {
  sequence += 1;

  return {
    token,
    email: `invitee-${sequence}@example.test`,
    password: PASSWORD,
    displayName: 'Борис',
    language: 'en',
    ...overrides,
  };
}

function get(ctx: TestApp, url: string, cookie: string) {
  return ctx.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
}

function signIn(ctx: TestApp, email: string, password: string) {
  return post(ctx, '/api/auth/sign-in/email', { email, password });
}

function expectAccepted(response: TestResponse): Me {
  expect(response.statusCode).toBe(201);
  expect(meSchema.safeParse(response.json<unknown>()).success).toBe(true);

  return response.json<Me>();
}

// Пути полей из `error.fields` без повторов.
function fieldPaths(response: TestResponse): string[] {
  const paths = (response.json<ErrorEnvelope>().error.fields ?? []).map((field) => field.path);

  return [...new Set(paths)];
}

function invitationRow(ctx: TestApp, id: string) {
  return ctx.db.select().from(familyInvitation).where(eq(familyInvitation.id, id));
}

async function setup(ctx: TestApp, familyName = 'Ивановы'): Promise<Setup> {
  const { family, admin } = await createFamily(ctx, {
    familyName,
    admin: { email: 'inviter@example.test', displayName: 'Анна' },
  });

  return { family, admin, invitation: await createInvitation(ctx, family, admin) };
}

// Недействительные токены по contracts/api.md, E-9 и E-10 «Уточнения»: один ответ на все.
const INVALID_STATES = ['expired', 'used', 'revoked', 'unknown'] as const;
type InvalidState = (typeof INVALID_STATES)[number];

async function invalidToken(ctx: TestApp, state: InvalidState): Promise<string> {
  const { family, admin } = await createFamily(ctx);

  if (state === 'unknown') return UNKNOWN_TOKEN;

  const usedBy = state === 'used' ? await addMember(ctx, family) : undefined;
  const dbState: InvitationState = state;

  return (await createInvitation(ctx, family, admin, { state: dbState, usedBy })).token;
}

describe('T049 E-9 POST /api/invitations/lookup', () => {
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

  describe('действующее приглашение', () => {
    it('T049 E-9: действующий токен без сессии → 200 { familyName } семьи приглашения', async () => {
      const { invitation } = await setup(ctx, 'Ивановы');

      const response = await lookup(ctx, { token: invitation.token });

      expect(response.statusCode).toBe(200);
      // Строгое равенство: ответ не раскрывает ничего, кроме названия семьи.
      expect(response.json<unknown>()).toEqual({ familyName: 'Ивановы' });
    });

    it('T049 E-9, C14: в ответе нет идентификаторов семьи и приглашения, имени и email admin, сроков', async () => {
      const { family, admin, invitation } = await setup(ctx);

      const response = await lookup(ctx, { token: invitation.token });

      expect(response.statusCode).toBe(200);
      expect(Object.keys(response.json<Body>())).toEqual(['familyName']);
      for (const secret of [
        family.id,
        invitation.id,
        invitation.token,
        invitation.tokenHash,
        admin.profileId,
        admin.userId,
        admin.email,
        admin.displayName,
      ]) {
        expect(response.body).not.toContain(secret);
      }
      expect(response.body).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
      expect(setCookies(response)).toEqual([]);
    });

    it('T049 E-9, FR-008: проверка приглашение не расходует — БД не меняется, после трёх проверок оно принимается', async () => {
      const { invitation } = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      for (let attempt = 0; attempt < 3; attempt += 1) {
        expect((await lookup(ctx, { token: invitation.token })).statusCode).toBe(200);
      }

      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectAccepted(await accept(ctx, acceptBody(invitation.token)));
    });

    it('T049 E-9: токен из ссылки E-7 проверяется → 200 с названием семьи admin', async () => {
      const { admin } = await createFamily(ctx, { familyName: 'Петровы' });
      const created = await post(ctx, '/api/invitations', undefined, {
        cookie: await sessionCookie(ctx, admin),
      });

      expect(created.statusCode).toBe(201);

      const token = new URL(created.json<InvitationCreated>().url).hash.slice(1);
      const response = await lookup(ctx, { token });

      expect(response.statusCode).toBe(200);
      expect(response.json<unknown>()).toEqual({ familyName: 'Петровы' });
    });

    it('T049 N-SEC-02: при двух семьях токен ведёт в семью своего приглашения', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const ofA = await createInvitation(ctx, a.family, a.admin);
      const ofB = await createInvitation(ctx, b.family, b.admin);

      const first = await lookup(ctx, { token: ofA.token });
      const second = await lookup(ctx, { token: ofB.token });

      expect(first.json<unknown>()).toEqual({ familyName: a.family.name });
      expect(second.json<unknown>()).toEqual({ familyName: b.family.name });
    });

    it('T049 Edge Cases: приглашение, истекающее через минуту, ещё действует → 200', async () => {
      const { family, admin } = await createFamily(ctx);
      const invitation = await createInvitation(ctx, family, admin, {
        expiresAt: new Date(Date.now() + MINUTE_MS),
      });

      expect((await lookup(ctx, { token: invitation.token })).statusCode).toBe(200);
    });

    it('T049 E-9 «Любой»: cookie без действующей сессии проверке не мешает → 200', async () => {
      const { admin, invitation } = await setup(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const name = cookie.slice(0, cookie.indexOf('='));

      const response = await lookup(
        ctx,
        { token: invitation.token },
        { cookie: `${name}=not-a-session-token` },
      );

      expect(response.statusCode).toBe(200);
    });
  });

  describe('недействительное приглашение (AC-4, FR-009)', () => {
    it.each(INVALID_STATES)(
      'T049 AC-4, FR-009: токен в состоянии %s → 410 INVITATION_INVALID, ответ тот же, что для несуществующего токена; БД не меняется',
      async (state) => {
        const token = await invalidToken(ctx, state);
        const before = await dbSnapshot(ctx.db);

        const reference = await lookup(ctx, { token: `${UNKNOWN_TOKEN}-reference` });
        const response = await lookup(ctx, { token });

        expectEnvelope(response, 410, 'INVITATION_INVALID');
        // Причина отказа не раскрывается: статус, тело и тип содержимого совпадают.
        expect(response.body).toBe(reference.body);
        expect(response.headers['content-type']).toBe(reference.headers['content-type']);
        expect(response.body).not.toMatch(/expired|used|revoked|истек|отозв|использ/i);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    it('T049 Edge Cases: приглашение, истёкшее секунду назад → 410', async () => {
      const { family, admin } = await createFamily(ctx);
      const invitation = await createInvitation(ctx, family, admin, {
        createdAt: new Date(Date.now() - 8 * 24 * 60 * MINUTE_MS),
        expiresAt: new Date(Date.now() - 1000),
      });

      expectEnvelope(await lookup(ctx, { token: invitation.token }), 410, 'INVITATION_INVALID');
    });

    it.each([
      ['хеш токена из БД', (invitation: TestInvitation) => invitation.tokenHash],
      ['id приглашения', (invitation: TestInvitation) => invitation.id],
      ['токен в другом регистре', (invitation: TestInvitation) => invitation.token.toUpperCase()],
      ['токен с лишним символом', (invitation: TestInvitation) => `${invitation.token}A`],
      [
        'токен без последнего символа',
        (invitation: TestInvitation) => invitation.token.slice(0, -1),
      ],
    ])(
      'T049 D-08, Edge Cases: %s вместо токена → 410 INVITATION_INVALID, названия семьи в ответе нет',
      async (_title, forge) => {
        const { family, invitation } = await setup(ctx);
        const forged = forge(invitation);

        const response = await lookup(ctx, { token: forged });

        // Перевод в верхний регистр мог не изменить токен только из цифр и знаков — такого нет.
        expect(forged).not.toBe(invitation.token);
        expectEnvelope(response, 410, 'INVITATION_INVALID');
        expect(response.body).not.toContain(family.name);
      },
    );
  });

  describe('запрос с действующей сессией (FR-010, R-AUTH-05)', () => {
    it.each([
      ['admin приглашающей семьи', 'a', 'admin'],
      ['member приглашающей семьи', 'a', 'member'],
    ] as const)(
      'T049 US3 сценарий 6, FR-010: %s открывает действующее приглашение → 409 ALREADY_IN_FAMILY, название семьи не раскрыто',
      async (_title, side, role) => {
        const families = await createTwoFamilies(ctx);
        const invitation = await createInvitation(ctx, families.a.family, families.a.admin);
        const cookie = await sessionCookie(ctx, families[side][role]);
        const before = await dbSnapshot(ctx.db);

        const response = await lookup(ctx, { token: invitation.token }, { cookie });

        expectEnvelope(response, 409, 'ALREADY_IN_FAMILY');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'ALREADY_IN_FAMILY', message: 'ALREADY_IN_FAMILY' },
        });
        expect(response.body).not.toContain(families.a.family.name);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        // Без сессии тот же токен действует.
        expect((await lookup(ctx, { token: invitation.token })).statusCode).toBe(200);
      },
    );

    // F12 (R-FAM-08) меняет F1 FR-010: участник другой семьи приглашение открывает.
    it.each(['admin', 'member'] as const)(
      'F12 US1.1: %s другой семьи открывает приглашение → 200 с названием семьи, ничего не меняется',
      async (role) => {
        const families = await createTwoFamilies(ctx);
        const invitation = await createInvitation(ctx, families.a.family, families.a.admin);
        const cookie = await sessionCookie(ctx, families.b[role]);
        const before = await dbSnapshot(ctx.db);

        const response = await lookup(ctx, { token: invitation.token }, { cookie });

        expect(response.statusCode).toBe(200);
        expect(response.json<unknown>()).toEqual({ familyName: families.a.family.name });
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  });

  describe('валидация тела (contracts/api.md, «Типы»: token — 1…128 символов)', () => {
    it.each([
      ['без поля token', {}],
      ['с пустым token', { token: '' }],
      ['с token длиной 129 символов', { token: 't'.repeat(129) }],
      ['с token-числом', { token: 12345 }],
      ['с token = null', { token: null }],
    ])('T049 E-9: тело %s → 400 VALIDATION_ERROR с полем token', async (_title, payload) => {
      await setup(ctx);

      const response = await lookup(ctx, payload);

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(fieldPaths(response)).toEqual(['token']);
    });

    it('T049 E-9: token длиной 128 символов проходит валидацию → 410 как неизвестный', async () => {
      expectEnvelope(await lookup(ctx, { token: 't'.repeat(128) }), 410, 'INVITATION_INVALID');
    });

    it('T049 FR-032: ошибка валидации не возвращает присланный токен', async () => {
      const response = await lookup(ctx, { token: 'leak-marker-'.repeat(12) });

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(response.body).not.toContain('leak-marker');
    });
  });

  describe('проверка Origin (FR-033, R-9)', () => {
    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'T049 FR-033: POST %s → 403 ORIGIN_NOT_ALLOWED, название семьи не раскрыто',
      async (_title, origin) => {
        const { family, invitation } = await setup(ctx);

        const response = await lookup(ctx, { token: invitation.token }, { origin });

        expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
        expect(response.body).not.toContain(family.name);
        expect((await lookup(ctx, { token: invitation.token })).statusCode).toBe(200);
      },
    );
  });
});

describe('T049 E-10 POST /api/invitations/accept', () => {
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

  describe('успешное принятие (AC-3, FR-007, FR-008)', () => {
    it('T049 AC-3, FR-007: 201, Me с role = member, семьёй приглашения, именем и языком из тела', async () => {
      const { family, admin, invitation } = await setup(ctx, 'Ивановы');
      const body = acceptBody(invitation.token, {
        email: 'boris@example.test',
        displayName: 'Борис',
        language: 'en',
      });

      const response = await accept(ctx, body);
      const me = expectAccepted(response);

      // Строгое равенство: в ответе нет полей сверх `Me` (пароль, токен — C14).
      expect(me).toEqual({
        user: { id: me.user.id, email: 'boris@example.test' },
        profile: { id: me.profile.id, displayName: 'Борис', language: 'en' },
        family: { id: family.id, name: 'Ивановы' },
        role: 'member',
      });
      expect(me.user.id).not.toBe(admin.userId);
      expect(me.profile.id).not.toBe(admin.profileId);
      expect(response.body).not.toContain(PASSWORD);
      expect(response.body).not.toContain(invitation.token);
    });

    it('T049 AC-3, FR-026, I-1, I-2: в БД — новый аккаунт, участие member и взрослый профиль в семье приглашения; новая семья не создана', async () => {
      const { family, invitation } = await setup(ctx);
      const before = await rowCounts(ctx.db);

      const me = expectAccepted(
        await accept(ctx, acceptBody(invitation.token, { displayName: 'Борис', language: 'en' })),
      );

      const users = await ctx.db.select().from(user).where(eq(user.id, me.user.id));
      const members = await ctx.db.select().from(member).where(eq(member.userId, me.user.id));
      const profiles = await ctx.db.select().from(profile).where(eq(profile.userId, me.user.id));

      expect(await rowCounts(ctx.db)).toEqual({
        ...before,
        user: before.user + 1,
        account: before.account + 1,
        session: before.session + 1,
        member: before.member + 1,
        profile: before.profile + 1,
      });
      // R-11: `user.name` — копия `profile.display_name`.
      expect(users).toEqual([expect.objectContaining({ email: me.user.email, name: 'Борис' })]);
      expect(members).toEqual([
        expect.objectContaining({ organizationId: family.id, role: 'member' }),
      ]);
      expect(profiles).toEqual([
        expect.objectContaining({
          id: me.profile.id,
          familyId: family.id,
          displayName: 'Борис',
          language: 'en',
          managedByProfileId: null,
        }),
      ]);
    });

    it('T049 AC-3, FR-008: used_at и used_by_profile_id заполнены, revoked_at пуст, остальные поля приглашения прежние', async () => {
      const { invitation } = await setup(ctx);
      const [original] = await invitationRow(ctx, invitation.id);

      const before = Date.now();
      const me = expectAccepted(await accept(ctx, acceptBody(invitation.token)));
      const after = Date.now();
      const [row] = await invitationRow(ctx, invitation.id);

      expect(row).toEqual({
        ...original,
        usedAt: expect.any(Date) as Date,
        usedByProfileId: me.profile.id,
      });
      expect(row!.revokedAt).toBeNull();
      expect(row!.usedAt!.getTime()).toBeGreaterThanOrEqual(before - MINUTE_MS);
      expect(row!.usedAt!.getTime()).toBeLessThanOrEqual(after + MINUTE_MS);
    });

    it('T049 AC-3, R-18: cookie ответа — рабочая сессия с активной семьёй приглашения: E-2 возвращает тот же Me', async () => {
      const { family, invitation } = await setup(ctx);

      const response = await accept(ctx, acceptBody(invitation.token));
      const me = expectAccepted(response);
      const lines = setCookies(response).filter((line) => SESSION_COOKIE_WITH_VALUE.test(line));
      const sessions = await ctx.db.select().from(session).where(eq(session.userId, me.user.id));
      const again = await get(ctx, '/api/me', cookieOf(response));

      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/;\s*HttpOnly/i);
      expect(lines[0]).toMatch(/;\s*SameSite=Lax/i);
      expect(sessions).toHaveLength(1);
      expect(sessions[0]!.activeOrganizationId).toBe(family.id);
      expect(again.statusCode).toBe(200);
      expect(again.json<unknown>()).toEqual(me);
    });

    it('T049 AC-3, FR-030: вступивший виден в списке участников семьи — и admin, и ему самому', async () => {
      const { admin, invitation } = await setup(ctx);

      const response = await accept(ctx, acceptBody(invitation.token, { displayName: 'Борис' }));
      const me = expectAccepted(response);
      const expected = [
        { profileId: admin.profileId, displayName: admin.displayName, role: 'admin' },
        { profileId: me.profile.id, displayName: 'Борис', role: 'member' },
      ];

      for (const cookie of [await sessionCookie(ctx, admin), cookieOf(response)]) {
        const members = await get(ctx, '/api/family/members', cookie);

        expect(members.statusCode).toBe(200);
        expect(members.json<MembersResponse>().members).toHaveLength(2);
        expect(members.json<MembersResponse>().members).toEqual(expect.arrayContaining(expected));
      }
    });

    it('T049 AC-3, FR-008, US3 сценарий 2: ссылка одноразовая — повторное принятие и проверка → 410, второй аккаунт не создан', async () => {
      const { invitation } = await setup(ctx);

      expectAccepted(await accept(ctx, acceptBody(invitation.token)));

      const before = await rowCounts(ctx.db);
      const second = await accept(ctx, acceptBody(invitation.token));

      expectEnvelope(second, 410, 'INVITATION_INVALID');
      expect(setCookies(second).filter((line) => SESSION_COOKIE_WITH_VALUE.test(line))).toEqual([]);
      expectEnvelope(await lookup(ctx, { token: invitation.token }), 410, 'INVITATION_INVALID');
      expect(await rowCounts(ctx.db)).toEqual(before);
    });

    it('T049 FR-005, FR-013: email задаёт приглашённый; пробелы по краям обрезаются, регистр приводится к нижнему; имя обрезается', async () => {
      const { invitation } = await setup(ctx);

      const me = expectAccepted(
        await accept(
          ctx,
          acceptBody(invitation.token, {
            email: '  Boris.Petrov@Example.TEST ',
            displayName: '  Борис  ',
          }),
        ),
      );
      const [row] = await ctx.db.select().from(user).where(eq(user.id, me.user.id));

      expect(me.user.email).toBe('boris.petrov@example.test');
      expect(me.profile.displayName).toBe('Борис');
      expect(row).toMatchObject({ email: 'boris.petrov@example.test', name: 'Борис' });
    });

    it.each(['ru', 'en'] as const)(
      'T049 US5 сценарий 4, FR-028: язык профиля вступившего — «%s» из тела запроса',
      async (language) => {
        const { invitation } = await setup(ctx);

        const me = expectAccepted(await accept(ctx, acceptBody(invitation.token, { language })));
        const [row] = await ctx.db.select().from(profile).where(eq(profile.id, me.profile.id));

        expect(me.profile.language).toBe(language);
        expect(row!.language).toBe(language);
      },
    );

    it('T049 FR-004: пароль из 10 одинаковых символов принимается', async () => {
      const { invitation } = await setup(ctx);

      expectAccepted(await accept(ctx, acceptBody(invitation.token, { password: 'aaaaaaaaaa' })));
    });

    it('T049 AC-3, FR-014: вступивший выходит и входит через B-1 своим email и паролем; роль member — E-7 отвечает 403', async () => {
      const { invitation } = await setup(ctx);
      const body = acceptBody(invitation.token, { email: 'boris@example.test' });

      const accepted = await accept(ctx, body);
      const me = expectAccepted(accepted);

      await post(ctx, '/api/auth/sign-out', {}, { cookie: cookieOf(accepted) });

      const login = await signIn(ctx, 'boris@example.test', PASSWORD);
      const cookie = cookieOf(login);
      const again = await get(ctx, '/api/me', cookie);

      expect(login.statusCode).toBe(200);
      expect(again.json<unknown>()).toEqual(me);
      expectEnvelope(await post(ctx, '/api/invitations', undefined, { cookie }), 403, 'FORBIDDEN');
    });

    it('T049 Edge Cases: принятие одного приглашения не трогает остальные приглашения семьи', async () => {
      const { family, admin, invitation } = await setup(ctx);
      const other = await createInvitation(ctx, family, admin);
      const [before] = await invitationRow(ctx, other.id);

      expectAccepted(await accept(ctx, acceptBody(invitation.token)));

      expect(await invitationRow(ctx, other.id)).toEqual([before]);
      expectAccepted(await accept(ctx, acceptBody(other.token)));
      expect(await ctx.db.select().from(member)).toHaveLength(3);
    });

    it('T049 AC-3, N-SEC-02, I-2: при двух семьях вступивший попадает в семью своего приглашения; состав другой семьи прежний', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const ofB = await createInvitation(ctx, b.family, b.admin);

      await createInvitation(ctx, a.family, a.admin);

      const me = expectAccepted(await accept(ctx, acceptBody(ofB.token)));
      const membersOfA = await ctx.db
        .select({ userId: member.userId })
        .from(member)
        .where(eq(member.organizationId, a.family.id));

      expect(me.family).toEqual({ id: b.family.id, name: b.family.name });
      expect(membersOfA.map((row) => row.userId).sort()).toEqual(
        [a.admin.userId, a.member.userId].sort(),
      );
    });

    it('T049 N-SEC-01, N-SEC-02: поля role, familyId и profileId в теле не дают роль admin и другую семью', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const invitation = await createInvitation(ctx, a.family, a.admin);

      const response = await accept(
        ctx,
        acceptBody(invitation.token, {
          role: 'admin',
          familyId: b.family.id,
          organizationId: b.family.id,
          profileId: b.admin.profileId,
        }),
      );
      const admins = await ctx.db
        .select({ userId: member.userId })
        .from(member)
        .where(eq(member.role, 'admin'));
      const membersOfB = await ctx.db
        .select({ userId: member.userId })
        .from(member)
        .where(eq(member.organizationId, b.family.id));

      // Контракт лишние поля не описывает: они игнорируются (201) либо отклоняются (400).
      expect([201, 400]).toContain(response.statusCode);
      expect(admins.map((row) => row.userId).sort()).toEqual(
        [a.admin.userId, b.admin.userId].sort(),
      );
      expect(membersOfB.map((row) => row.userId).sort()).toEqual(
        [b.admin.userId, b.member.userId].sort(),
      );
      if (response.statusCode === 201) {
        expect(response.json<Me>()).toMatchObject({ family: { id: a.family.id }, role: 'member' });
      }
    });

    // F7 T037 (specs/005-admin-panel/research.md, R-10; FR-041, C11): «исчезает из списка E-6»
    // заменено записью истории в состоянии `used` с именем вступившего.
    it('T049 T037 US3 Independent Test: admin создаёт приглашение через E-7, приглашённый принимает его по токену из ссылки; в истории E-6 приглашение used с именем вступившего', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const created = await post(ctx, '/api/invitations', undefined, { cookie });

      expect(created.statusCode).toBe(201);

      const { id, url } = created.json<InvitationCreated>();
      const me = expectAccepted(await accept(ctx, acceptBody(new URL(url).hash.slice(1))));
      const listed = await get(ctx, '/api/invitations', cookie);

      expect(me).toMatchObject({ family: { id: family.id }, role: 'member' });
      expect(listed.statusCode).toBe(200);
      expect(listed.json<InvitationHistoryResponse>()).toMatchObject({
        invitations: [{ id, status: 'used', usedByName: me.profile.displayName, revokedAt: null }],
        nextCursor: null,
      });
      expect((await invitationRow(ctx, id))[0]).toMatchObject({
        usedByProfileId: me.profile.id,
      });
    });
  });

  describe('недействительное приглашение (AC-4, FR-009)', () => {
    it.each(INVALID_STATES)(
      'T049 AC-4, FR-009: токен в состоянии %s → 410 INVITATION_INVALID, ответ тот же, что для несуществующего токена; аккаунт не создан',
      async (state) => {
        const token = await invalidToken(ctx, state);
        const before = await dbSnapshot(ctx.db);

        const reference = await accept(ctx, acceptBody(`${UNKNOWN_TOKEN}-reference`));
        const response = await accept(ctx, acceptBody(token));

        expectEnvelope(response, 410, 'INVITATION_INVALID');
        // Причина отказа не раскрывается: статус, тело и тип содержимого совпадают.
        expect(response.body).toBe(reference.body);
        expect(response.headers['content-type']).toBe(reference.headers['content-type']);
        expect(setCookies(response).filter((line) => SESSION_COOKIE_WITH_VALUE.test(line))).toEqual(
          [],
        );
        // Ни аккаунта, ни сессии, ни участия; строки приглашений прежние.
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    it('T049 Edge Cases: приглашение, истёкшее секунду назад → 410, аккаунт не создан', async () => {
      const { family, admin } = await createFamily(ctx);
      const invitation = await createInvitation(ctx, family, admin, {
        createdAt: new Date(Date.now() - 8 * 24 * 60 * MINUTE_MS),
        expiresAt: new Date(Date.now() - 1000),
      });
      const before = await rowCounts(ctx.db);

      expectEnvelope(await accept(ctx, acceptBody(invitation.token)), 410, 'INVITATION_INVALID');
      expect(await rowCounts(ctx.db)).toEqual(before);
    });

    it('T049 D-08: хеш токена из БД вместо токена → 410, аккаунт не создан, приглашение действует', async () => {
      const { invitation } = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await accept(ctx, acceptBody(invitation.tokenHash));

      expectEnvelope(response, 410, 'INVITATION_INVALID');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T049 FR-009, I-3: недействительный токен с email существующего аккаунта → отказ, аккаунт и его пароль не тронуты', async () => {
      const { admin } = await createFamily(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await accept(ctx, acceptBody(UNKNOWN_TOKEN, { email: admin.email }));

      // Порядок проверок токена и email контракт не задаёт: 410 либо 409.
      expect([409, 410]).toContain(response.statusCode);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  describe('email существующего аккаунта (FR-035, US3 сценарий 11)', () => {
    it.each([
      ['admin приглашающей семьи', 'inviter@example.test'],
      ['в другом регистре', 'Inviter@Example.TEST'],
      ['с пробелами по краям', '  inviter@example.test  '],
    ])(
      'T049 FR-035: email %s → 409 EMAIL_TAKEN, аккаунт не создан, приглашение остаётся действующим',
      async (_title, email) => {
        const { invitation } = await setup(ctx);
        const before = await dbSnapshot(ctx.db);

        const response = await accept(ctx, acceptBody(invitation.token, { email }));

        expectEnvelope(response, 409, 'EMAIL_TAKEN');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'EMAIL_TAKEN', message: 'EMAIL_TAKEN' },
        });
        expect(setCookies(response).filter((line) => SESSION_COOKIE_WITH_VALUE.test(line))).toEqual(
          [],
        );
        // Переход «Использовано → Действует» (data-model.md): строка приглашения прежняя,
        // прежний аккаунт и его пароль не тронуты.
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect((await lookup(ctx, { token: invitation.token })).statusCode).toBe(200);
        // То же приглашение принимается с другим email.
        expectAccepted(await accept(ctx, acceptBody(invitation.token)));
      },
    );

    it('T049 FR-035: email участника другой семьи → 409 EMAIL_TAKEN; он остаётся в своей семье', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const invitation = await createInvitation(ctx, a.family, a.admin);
      const before = await dbSnapshot(ctx.db);

      const response = await accept(ctx, acceptBody(invitation.token, { email: b.member.email }));

      expectEnvelope(response, 409, 'EMAIL_TAKEN');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect((await signIn(ctx, b.member.email, b.member.password)).statusCode).toBe(200);
    });

    it('T049 FR-035: повторное принятие с email только что вступившего → отказ, второй аккаунт не создан', async () => {
      const { family, admin, invitation } = await setup(ctx);
      const second = await createInvitation(ctx, family, admin);
      const body = acceptBody(invitation.token, { email: 'boris@example.test' });

      expectAccepted(await accept(ctx, body));

      const before = await rowCounts(ctx.db);
      const response = await accept(ctx, { ...body, token: second.token });

      expectEnvelope(response, 409, 'EMAIL_TAKEN');
      expect(await rowCounts(ctx.db)).toEqual(before);
      expect((await invitationRow(ctx, second.id))[0]).toMatchObject({
        usedAt: null,
        usedByProfileId: null,
      });
    });
  });

  // contracts/api.md, E-10 «Уточнения»: правило остатка сбоя то же, что в E-1; очистка — после
  // claim приглашения; при 409 EMAIL_TAKEN приглашение возвращается в «Действует».
  describe('EC-8: email аккаунта без участия — остаток сбоя (spec Edge Cases, R-4, I-3)', () => {
    const ORPHAN_EMAIL = 'orphan@example.test';
    const ORPHAN_PASSWORD = 'orphan-password-02';
    const ORPHAN_AGE_MS = 10 * MINUTE_MS;

    // Аккаунт без семьи через собственные роуты не получить: создаётся напрямую в Better Auth.
    async function createOrphan() {
      const { headers, response } = await ctx.auth.api.signUpEmail({
        body: { email: ORPHAN_EMAIL, password: ORPHAN_PASSWORD, name: 'Остаток' },
        returnHeaders: true,
      });

      return { userId: response.user.id, cookie: cookieHeader(headers) };
    }

    // `updated_at` сдвигается вместе с `created_at`: иначе `$onUpdate` схемы поставил бы
    // текущее время.
    async function ageUser(userId: string, ageMs: number) {
      const at = new Date(Date.now() - ageMs);

      await ctx.db.update(user).set({ createdAt: at, updatedAt: at }).where(eq(user.id, userId));
    }

    it.each([ORPHAN_EMAIL, 'Orphan@Example.TEST'])(
      'EC-8 E-10, R-4: принятие с email «%s» аккаунта без участия возрастом 11 минут (порог — 10) → 201, прежний аккаунт и его сессия удалены, приглашение использовано, участник в семье',
      async (email) => {
        const { family, admin, invitation } = await setup(ctx);
        const orphan = await createOrphan();

        await ageUser(orphan.userId, ORPHAN_AGE_MS + MINUTE_MS);

        const before = await rowCounts(ctx.db);
        const response = await accept(ctx, acceptBody(invitation.token, { email }));
        const me = expectAccepted(response);
        const users = await ctx.db.select({ id: user.id }).from(user);
        const sessions = await ctx.db.select({ userId: session.userId }).from(session);
        const members = await ctx.db
          .select({ userId: member.userId, familyId: member.organizationId, role: member.role })
          .from(member);
        const [row] = await invitationRow(ctx, invitation.id);

        expect(me).toMatchObject({
          user: { email: ORPHAN_EMAIL },
          family: { id: family.id },
          role: 'member',
        });
        expect(me.user.id).not.toBe(orphan.userId);
        // Прежний аккаунт удалён вместе с сессией; число аккаунтов прежнее, участий — на одно больше.
        expect(users.map((item) => item.id).sort()).toEqual([admin.userId, me.user.id].sort());
        expect(sessions.map((item) => item.userId)).toEqual([me.user.id]);
        expect(await rowCounts(ctx.db)).toEqual({
          ...before,
          member: before.member + 1,
          profile: before.profile + 1,
        });
        expect(members).toHaveLength(2);
        expect(members).toEqual(
          expect.arrayContaining([{ userId: me.user.id, familyId: family.id, role: 'member' }]),
        );
        // Приглашение использовано вступившим.
        expect(row).toMatchObject({ usedByProfileId: me.profile.id, revokedAt: null });
        expect(row!.usedAt).not.toBeNull();
        expectEnvelope(await lookup(ctx, { token: invitation.token }), 410, 'INVITATION_INVALID');
        // Cookie ответа — рабочая сессия; действует пароль из запроса, не прежнего аккаунта.
        expect((await get(ctx, '/api/me', cookieOf(response))).json<unknown>()).toEqual(me);
        expect((await signIn(ctx, ORPHAN_EMAIL, PASSWORD)).statusCode).toBe(200);
        expect((await signIn(ctx, ORPHAN_EMAIL, ORPHAN_PASSWORD)).statusCode).toBe(401);
      },
    );

    // Аккаунт моложе 10 минут может принадлежать запросу, который идёт прямо сейчас (R-4).
    it.each([
      ['только что созданного', 0],
      ['созданного 9 минут назад', ORPHAN_AGE_MS - MINUTE_MS],
    ])(
      'EC-8 E-10, FR-035: принятие с email аккаунта без участия, %s → 409 EMAIL_TAKEN, аккаунт цел, приглашение остаётся действующим',
      async (_title, ageMs) => {
        const { invitation } = await setup(ctx);
        const orphan = await createOrphan();

        if (ageMs > 0) await ageUser(orphan.userId, ageMs);

        const before = await dbSnapshot(ctx.db);
        const counts = await rowCounts(ctx.db);
        const usersBefore = await ctx.db.select().from(user);
        const accountsBefore = await ctx.db.select().from(account);
        const response = await accept(
          ctx,
          acceptBody(invitation.token, { email: 'Orphan@Example.TEST' }),
        );

        expectEnvelope(response, 409, 'EMAIL_TAKEN');
        expect(setCookies(response).filter((line) => SESSION_COOKIE_WITH_VALUE.test(line))).toEqual(
          [],
        );
        // Переход «Использовано → Действует»: строка приглашения и остальные таблицы прежние.
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        // Аккаунт, его пароль и сессия не тронуты; участия и профиля не появилось.
        expect(await rowCounts(ctx.db)).toEqual(counts);
        expect(await ctx.db.select().from(user)).toEqual(usersBefore);
        expect(accountsBefore.map((item) => item.userId)).toContain(orphan.userId);
        expect(await ctx.db.select().from(account)).toEqual(accountsBefore);
        expect(
          await ctx.auth.api.getSession({ headers: new Headers({ cookie: orphan.cookie }) }),
        ).toMatchObject({ user: { id: orphan.userId } });
        expect(await ctx.db.select().from(member).where(eq(member.userId, orphan.userId))).toEqual(
          [],
        );
        // Токен действует и принимается с другим email.
        expect((await lookup(ctx, { token: invitation.token })).statusCode).toBe(200);
        expectAccepted(await accept(ctx, acceptBody(invitation.token)));
      },
    );
  });

  describe('валидация тела (FR-004, US3 сценарий 7)', () => {
    it.each([
      ['9 символов', 'p'.repeat(9), 'too_small'],
      ['129 символов', 'p'.repeat(129), 'too_big'],
    ])(
      'T049 US3 сценарий 7, FR-004: пароль %s → 400 VALIDATION_ERROR (%s); аккаунт не создан, приглашение действует',
      async (_title, password, code) => {
        const { invitation } = await setup(ctx);
        const before = await dbSnapshot(ctx.db);
        const body = acceptBody(invitation.token, { password });

        const response = await accept(ctx, body);

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(response.json<ErrorEnvelope>().error.fields).toEqual([{ path: 'password', code }]);
        expect(response.body).not.toContain(password);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        // Приглашение не израсходовано: тот же токен с годным паролем принимается.
        expectAccepted(await accept(ctx, { ...body, password: PASSWORD }));
      },
    );

    it.each(['token', 'email', 'password', 'displayName', 'language'])(
      'T049 E-10: тело без поля %s → 400 VALIDATION_ERROR с этим полем; ничего не создано',
      async (field) => {
        const { invitation } = await setup(ctx);
        const before = await dbSnapshot(ctx.db);
        const body = acceptBody(invitation.token);

        delete body[field];

        const response = await accept(ctx, body);

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(fieldPaths(response)).toEqual([field]);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    it.each([
      ['email не в формате email', 'email', 'not-an-email'],
      ['имя из пробелов', 'displayName', '   '],
      ['имя из 81 символа', 'displayName', 'я'.repeat(81)],
      ['язык «de»', 'language', 'de'],
      ['пустой token', 'token', ''],
      ['token длиной 129 символов', 'token', 't'.repeat(129)],
    ])(
      'T049 E-10: %s → 400 VALIDATION_ERROR с полем; приглашение действует',
      async (_title, field, value) => {
        const { invitation } = await setup(ctx);
        const before = await dbSnapshot(ctx.db);

        const response = await accept(ctx, acceptBody(invitation.token, { [field]: value }));

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(fieldPaths(response)).toEqual([field]);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect((await lookup(ctx, { token: invitation.token })).statusCode).toBe(200);
      },
    );
  });

  describe('запрос с действующей сессией (FR-010, E-10 «Уточнения»)', () => {
    it.each([
      ['admin приглашающей семьи', 'a', 'admin'],
      ['member приглашающей семьи', 'a', 'member'],
      ['admin другой семьи', 'b', 'admin'],
      ['member другой семьи', 'b', 'member'],
    ] as const)(
      'T049 US3 сценарий 6, FR-010: %s принимает действующее приглашение → 409 ALREADY_IN_FAMILY; состав семей не меняется, приглашение действует',
      async (_title, side, role) => {
        const families = await createTwoFamilies(ctx);
        const invitation = await createInvitation(ctx, families.a.family, families.a.admin);
        const cookie = await sessionCookie(ctx, families[side][role]);
        const before = await dbSnapshot(ctx.db);

        const response = await accept(ctx, acceptBody(invitation.token), { cookie });

        expectEnvelope(response, 409, 'ALREADY_IN_FAMILY');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'ALREADY_IN_FAMILY', message: 'ALREADY_IN_FAMILY' },
        });
        expect(setCookies(response)).toEqual([]);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        // Сессия прежняя и рабочая; без неё то же приглашение принимается.
        expect((await get(ctx, '/api/me', cookie)).statusCode).toBe(200);
        expectAccepted(await accept(ctx, acceptBody(invitation.token)));
      },
    );

    it('T049 FR-010: сессия, полученная принятием, при принятии второго приглашения → 409 ALREADY_IN_FAMILY', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const first = await createInvitation(ctx, a.family, a.admin);
      const second = await createInvitation(ctx, b.family, b.admin);
      const accepted = await accept(ctx, acceptBody(first.token));

      expectAccepted(accepted);

      const before = await rowCounts(ctx.db);
      const response = await accept(ctx, acceptBody(second.token), {
        cookie: cookieOf(accepted),
      });

      expectEnvelope(response, 409, 'ALREADY_IN_FAMILY');
      expect(await rowCounts(ctx.db)).toEqual(before);
      expect((await invitationRow(ctx, second.id))[0]).toMatchObject({ usedAt: null });
    });

    it('T049 E-10: cookie без действующей сессии принятию не мешает → 201', async () => {
      const { admin, invitation } = await setup(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const name = cookie.slice(0, cookie.indexOf('='));

      const response = await accept(ctx, acceptBody(invitation.token), {
        cookie: `${name}=not-a-session-token`,
      });

      expectAccepted(response);
    });
  });

  describe('проверка Origin (FR-033, R-9)', () => {
    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'T049 FR-033: POST %s → 403 ORIGIN_NOT_ALLOWED, ничего не создано, приглашение действует; с Origin приложения → 201',
      async (_title, origin) => {
        const { invitation } = await setup(ctx);
        const before = await dbSnapshot(ctx.db);
        const body = acceptBody(invitation.token);

        const rejected = await accept(ctx, body, { origin });

        expectEnvelope(rejected, 403, 'ORIGIN_NOT_ALLOWED');
        expect(setCookies(rejected)).toEqual([]);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        // Причина отказа — только Origin.
        expectAccepted(await accept(ctx, body));
      },
    );
  });

  describe('сбой после claim (I-3, R-4, data-model.md «Использовано → Действует»)', () => {
    // I-3: аккаунт, сессия, участие и профиль удалены; приглашение снова действует.
    async function expectRolledBack(
      response: TestResponse,
      before: Awaited<ReturnType<typeof dbSnapshot>>,
    ) {
      expectEnvelope(response, 500, 'INTERNAL_ERROR');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'INTERNAL_ERROR', message: 'INTERNAL_ERROR' },
      });
      expect(response.body).not.toContain(FAILURE_MARKER);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      // Cookie ответа, если он есть, сессии не даёт.
      expect((await get(ctx, '/api/me', cookieOf(response))).statusCode).toBe(401);
    }

    it('T049 I-3: addMember отказывает → 500 INTERNAL_ERROR, аккаунт удалён, приглашение действует; повтор с тем же токеном и email → 201', async () => {
      const { invitation } = await setup(ctx);
      const before = await dbSnapshot(ctx.db);
      const body = acceptBody(invitation.token);
      const spy = vi
        .spyOn(ctx.auth.api, 'addMember')
        .mockRejectedValueOnce(new Error(FAILURE_MARKER));

      const failed = await accept(ctx, body);

      await expectRolledBack(failed, before);
      expect(spy).toHaveBeenCalledTimes(1);
      expect((await lookup(ctx, { token: invitation.token })).statusCode).toBe(200);

      // Мок одноразовый: повтор идёт в настоящий addMember.
      const me = expectAccepted(await accept(ctx, body));

      expect(me.user.email).toBe(body.email);
    });

    it('T049 I-3: сбой после того, как участие и профиль созданы → 500, удалены аккаунт, участие и профиль; приглашение действует', async () => {
      const { invitation } = await setup(ctx);
      const before = await dbSnapshot(ctx.db);
      const body = acceptBody(invitation.token);
      const original = ctx.auth.api.addMember;
      const failing = (async (...args: Parameters<typeof original>) => {
        await original(...args);
        throw new Error(FAILURE_MARKER);
      }) as unknown as typeof original;
      const spy = vi.spyOn(ctx.auth.api, 'addMember').mockImplementationOnce(failing);

      const failed = await accept(ctx, body);

      await expectRolledBack(failed, before);
      expect(spy).toHaveBeenCalledTimes(1);
      expectAccepted(await accept(ctx, body));
    });

    it('T049 I-3, R-18: setActiveOrganization отказывает → 500, удалены аккаунт, сессия, участие и профиль; приглашение действует', async () => {
      const { invitation } = await setup(ctx);
      const before = await dbSnapshot(ctx.db);
      const body = acceptBody(invitation.token);
      const spy = vi
        .spyOn(ctx.auth.api, 'setActiveOrganization')
        .mockRejectedValueOnce(new Error(FAILURE_MARKER));

      const failed = await accept(ctx, body);

      await expectRolledBack(failed, before);
      expect(spy).toHaveBeenCalledTimes(1);
      expectAccepted(await accept(ctx, body));
    });

    it('T049 I-3: signUpEmail отказывает не из-за email → 500, аккаунта нет, приглашение действует', async () => {
      const { invitation } = await setup(ctx);
      const before = await dbSnapshot(ctx.db);
      const body = acceptBody(invitation.token);
      const spy = vi
        .spyOn(ctx.auth.api, 'signUpEmail')
        .mockRejectedValueOnce(new Error(FAILURE_MARKER));

      const failed = await accept(ctx, body);

      await expectRolledBack(failed, before);
      expect(spy).toHaveBeenCalledTimes(1);
      expectAccepted(await accept(ctx, body));
    });

    it('T049 I-3: сбой одного принятия не трогает участников и другие приглашения семьи', async () => {
      const { family, admin, invitation } = await setup(ctx);
      const existing = await addMember(ctx, family);
      const other = await createInvitation(ctx, family, admin);
      const before = await dbSnapshot(ctx.db);

      vi.spyOn(ctx.auth.api, 'addMember').mockRejectedValueOnce(new Error(FAILURE_MARKER));

      const failed = await accept(ctx, acceptBody(invitation.token));
      const users = await ctx.db.select({ id: user.id }).from(user);

      expectEnvelope(failed, 500, 'INTERNAL_ERROR');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(users.map((row) => row.id).sort()).toEqual([admin.userId, existing.userId].sort());
      expect((await lookup(ctx, { token: other.token })).statusCode).toBe(200);
    });
  });

  // S-16 (ревью T080): компенсация E-10 атомарна. Шаги «вернуть приглашение в „Действует“»
  // и «удалить аккаунт» выполняются вместе либо не выполняются: если аккаунт удалить не удалось,
  // приглашение остаётся занятым — одна ссылка не даёт двух участников (FR-008, I-3).
  // Успешная компенсация (снимок БД равен исходному) покрыта блоком «сбой после claim» выше.
  // Допущение: сбой удаления вызывается в самой БД — триггер `BEFORE DELETE` на таблице `user`
  // на время теста. Так тест не зависит от того, каким вызовом Drizzle и в какой транзакции
  // реализация удаляет аккаунт. `TRUNCATE` в `resetDb` строчные триггеры не запускает.
  describe('S-16: сбой удаления аккаунта при компенсации (I-3, FR-008)', () => {
    async function dropDeleteFailure() {
      await ctx.db.execute(sql`DROP TRIGGER IF EXISTS s16_fail_user_delete ON "user"`);
      await ctx.db.execute(sql`DROP FUNCTION IF EXISTS s16_fail_user_delete()`);
    }

    async function installDeleteFailure() {
      await dropDeleteFailure();
      await ctx.db.execute(sql`
        CREATE FUNCTION s16_fail_user_delete() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 's16 test: user delete rejected';
        END;
        $$`);
      await ctx.db.execute(sql`
        CREATE TRIGGER s16_fail_user_delete BEFORE DELETE ON "user"
        FOR EACH ROW EXECUTE FUNCTION s16_fail_user_delete()`);
    }

    beforeEach(async () => {
      await installDeleteFailure();
    });

    afterEach(async () => {
      await dropDeleteFailure();
    });

    // Участие и профиль первого приглашённого созданы, затем шаг отказывает.
    function failAfterAddMember() {
      const original = ctx.auth.api.addMember;
      const failing = (async (...args: Parameters<typeof original>) => {
        await original(...args);
        throw new Error(FAILURE_MARKER);
      }) as unknown as typeof original;

      return vi.spyOn(ctx.auth.api, 'addMember').mockImplementationOnce(failing);
    }

    function membersOf(familyId: string) {
      return ctx.db.select().from(member).where(eq(member.organizationId, familyId));
    }

    it('S-16 I-3: аккаунт удалить не удалось → 500 INTERNAL_ERROR, приглашение остаётся занятым: lookup → 410', async () => {
      const { invitation } = await setup(ctx);
      const body = acceptBody(invitation.token);
      const spy = failAfterAddMember();

      const failed = await accept(ctx, body);
      const [row] = await invitationRow(ctx, invitation.id);
      const users = await ctx.db.select({ email: user.email }).from(user);

      expectEnvelope(failed, 500, 'INTERNAL_ERROR');
      expect(failed.body).not.toContain(FAILURE_MARKER);
      expect(failed.body).not.toContain('s16 test');
      expect(spy).toHaveBeenCalledTimes(1);
      // Условие теста выполнено: аккаунт приглашённого действительно не удалён.
      expect(users.map((item) => item.email)).toContain(body.email);
      expect(row!.usedAt).not.toBeNull();
      expect(row!.revokedAt).toBeNull();
      expectEnvelope(await lookup(ctx, { token: invitation.token }), 410, 'INVITATION_INVALID');
    });

    it('S-16 FR-008: после сбоя удаления повтор с тем же токеном и другим email → 410 INVITATION_INVALID; по одной ссылке в семье не больше одного нового участника', async () => {
      const { family, admin, invitation } = await setup(ctx);
      failAfterAddMember();

      const failed = await accept(ctx, acceptBody(invitation.token));
      const second = await accept(ctx, acceptBody(invitation.token));
      const members = await membersOf(family.id);

      expectEnvelope(failed, 500, 'INTERNAL_ERROR');
      expectEnvelope(second, 410, 'INVITATION_INVALID');
      expect(setCookies(second)).toEqual([]);
      // admin и не больше одного участника, вступившего по ссылке.
      expect(members.filter((item) => item.userId !== admin.userId).length).toBeLessThanOrEqual(1);
      expect(await ctx.db.select({ id: user.id }).from(user)).toHaveLength(2);
    });

    it('S-16 I-3: сбой удаления аккаунта не трогает другие приглашения семьи', async () => {
      const { family, admin, invitation } = await setup(ctx);
      const other = await createInvitation(ctx, family, admin);
      failAfterAddMember();

      const failed = await accept(ctx, acceptBody(invitation.token));

      expectEnvelope(failed, 500, 'INTERNAL_ERROR');
      expectEnvelope(await lookup(ctx, { token: invitation.token }), 410, 'INVITATION_INVALID');
      expect((await lookup(ctx, { token: other.token })).statusCode).toBe(200);
    });
  });

  // data-model.md, переход «Действует → Использовано»: один условный UPDATE, из двух
  // одновременных запросов проходит один.
  describe('одновременное принятие одного приглашения (spec Edge Cases)', () => {
    it.each([1, 2, 3, 4, 5])(
      'T049 Edge Cases, FR-008: два параллельных POST с одним токеном (повтор %i) → ровно один 201 и один 410 INVITATION_INVALID; аккаунт один',
      async (attempt) => {
        const { family, invitation } = await setup(ctx);
        const before = await rowCounts(ctx.db);

        const responses = await Promise.all([
          accept(
            ctx,
            acceptBody(invitation.token, { email: `race-${attempt}-first@example.test` }),
          ),
          accept(
            ctx,
            acceptBody(invitation.token, { email: `race-${attempt}-second@example.test` }),
          ),
        ]);
        const statuses = responses.map((response) => response.statusCode).sort();
        const created = responses.find((response) => response.statusCode === 201);
        const rejected = responses.find((response) => response.statusCode !== 201);

        expect(statuses).toEqual([201, 410]);
        expectEnvelope(rejected!, 410, 'INVITATION_INVALID');
        expect(
          setCookies(rejected!).filter((line) => SESSION_COOKIE_WITH_VALUE.test(line)),
        ).toEqual([]);

        const me = expectAccepted(created!);

        // Ровно один согласованный набор строк: аккаунт, сессия, участие, профиль.
        expect(await rowCounts(ctx.db)).toEqual({
          ...before,
          user: before.user + 1,
          account: before.account + 1,
          session: before.session + 1,
          member: before.member + 1,
          profile: before.profile + 1,
        });
        expect(
          await ctx.db
            .select({ userId: member.userId })
            .from(member)
            .where(eq(member.role, 'member')),
        ).toEqual([{ userId: me.user.id }]);
        expect((await invitationRow(ctx, invitation.id))[0]).toMatchObject({
          familyId: family.id,
          usedByProfileId: me.profile.id,
        });
        expect((await get(ctx, '/api/me', cookieOf(created!))).json<unknown>()).toEqual(me);
      },
    );
  });
});

describe('T049 E-9, E-10 лимиты (FR-020, R-7, nfr.md «Rate limit»)', () => {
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

  function expectRateLimited(response: TestResponse) {
    const retryAfter = Number(response.headers['retry-after']);

    expectEnvelope(response, 429, 'RATE_LIMITED');
    expect(response.headers['retry-after']).toBeDefined();
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(HOUR_SECONDS);
  }

  // Попытки с неизвестным токеном: счётчик считает запросы, а не успешные принятия.
  async function spendAccepts(ip: string) {
    for (let attempt = 1; attempt <= ACCEPT_LIMIT; attempt += 1) {
      const response = await accept(ctx, acceptBody(`${UNKNOWN_TOKEN}-${attempt}`), { ip });

      expect(response.statusCode, `принятие № ${attempt}`).toBe(410);
    }
  }

  async function spendLookups(ip: string, token: string) {
    for (let attempt = 1; attempt <= LOOKUP_LIMIT; attempt += 1) {
      const response = await lookup(ctx, { token }, { ip });

      expect(response.statusCode, `проверка № ${attempt}`).toBe(200);
    }
  }

  it('T049 FR-020: 11-й E-10 за час с одного IP → 429 RATE_LIMITED с Retry-After; аккаунт не создан, приглашение действует; другой IP проходит', async () => {
    const ip = '203.0.113.50';
    const { invitation } = await setup(ctx);

    await spendAccepts(ip);

    const before = await dbSnapshot(ctx.db);
    const body = acceptBody(invitation.token);
    const blocked = await accept(ctx, body, { ip });

    expectRateLimited(blocked);
    expect(setCookies(blocked)).toEqual([]);
    expect(await dbSnapshot(ctx.db)).toEqual(before);
    expectAccepted(await accept(ctx, body, { ip: '203.0.113.51' }));
  });

  it('T049 FR-020: успешные принятия тоже считаются — 10 принятий с одного IP, 11-е → 429', async () => {
    const ip = '203.0.113.52';
    const { family, admin, invitation } = await setup(ctx);

    for (let attempt = 1; attempt <= ACCEPT_LIMIT; attempt += 1) {
      const extra = await createInvitation(ctx, family, admin);

      expectAccepted(await accept(ctx, acceptBody(extra.token), { ip }));
    }

    const before = await rowCounts(ctx.db);

    expectRateLimited(await accept(ctx, acceptBody(invitation.token), { ip }));
    expect(await rowCounts(ctx.db)).toEqual(before);
  });

  it('T049 FR-020: 31-й E-9 за час с одного IP → 429 RATE_LIMITED с Retry-After, название семьи не раскрыто; другой IP проходит', async () => {
    const ip = '203.0.113.53';
    const { family, invitation } = await setup(ctx);

    await spendLookups(ip, invitation.token);

    const blocked = await lookup(ctx, { token: invitation.token }, { ip });

    expectRateLimited(blocked);
    expect(blocked.body).not.toContain(family.name);
    expect(
      (await lookup(ctx, { token: invitation.token }, { ip: '203.0.113.54' })).statusCode,
    ).toBe(200);
  });

  it('T049 FR-020: неуспешные проверки тоже считаются — 30 проверок неизвестного токена, 31-я → 429', async () => {
    const ip = '203.0.113.55';

    for (let attempt = 1; attempt <= LOOKUP_LIMIT; attempt += 1) {
      expect((await lookup(ctx, { token: `${UNKNOWN_TOKEN}-${attempt}` }, { ip })).statusCode).toBe(
        410,
      );
    }

    expectRateLimited(await lookup(ctx, { token: UNKNOWN_TOKEN }, { ip }));
  });

  it('T049 nfr.md «отдельный счётчик»: 30 проверок E-9 не расходуют лимит E-10 — принятие с того же IP → 201', async () => {
    const ip = '203.0.113.56';
    const { invitation } = await setup(ctx);

    await spendLookups(ip, invitation.token);
    expectRateLimited(await lookup(ctx, { token: invitation.token }, { ip }));

    expectAccepted(await accept(ctx, acceptBody(invitation.token), { ip }));
  });

  it('T049 nfr.md «отдельный счётчик»: исчерпанный лимит E-10 не закрывает E-9 с того же IP', async () => {
    const ip = '203.0.113.57';
    const { family, invitation } = await setup(ctx);

    await spendAccepts(ip);
    expectRateLimited(await accept(ctx, acceptBody(invitation.token), { ip }));

    const response = await lookup(ctx, { token: invitation.token }, { ip });

    expect(response.statusCode).toBe(200);
    expect(response.json<unknown>()).toEqual({ familyName: family.name });
  });

  it('T049 R-7: лимиты E-9 и E-10 не действуют на GET /api/me и вход с того же IP', async () => {
    const ip = '203.0.113.58';
    const { admin, invitation } = await setup(ctx);

    await spendAccepts(ip);
    await spendLookups(ip, invitation.token);

    const login = await post(
      ctx,
      '/api/auth/sign-in/email',
      { email: admin.email, password: admin.password },
      { ip },
    );
    const me = await ctx.app.inject({
      method: 'GET',
      url: '/api/me',
      headers: { cookie: cookieOf(login) },
      remoteAddress: ip,
    });

    expect(login.statusCode).toBe(200);
    expect(me.statusCode).toBe(200);
  });
});

describe('T049 E-9, E-10 логи (FR-032, N-PRV-03, I-4, C14)', () => {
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

  it('T049 FR-032, I-4: проверка и принятие — в выводе логгера нет токена приглашения, пароля, email и значения cookie сессии', async () => {
    const { invitation } = await setup(ctx);
    const body = acceptBody(invitation.token, { email: 'log-invitee@example.test' });

    expect((await lookup(ctx, { token: invitation.token })).statusCode).toBe(200);

    const response = await accept(ctx, body);

    expectAccepted(response);

    const output = chunks.join('');
    const sessionToken = cookieOf(response).split('=')[1] ?? '';

    expect(output).toContain('/api/invitations/lookup');
    expect(output).toContain('/api/invitations/accept');
    expect(sessionToken).not.toBe('');
    expect(output).not.toContain(invitation.token);
    expect(output).not.toContain(PASSWORD);
    expect(output).not.toContain('log-invitee@example.test');
    expect(output).not.toContain(sessionToken);
    expect(output).not.toContain(decodeURIComponent(sessionToken));
  });

  it('T049 FR-032, I-4: отказы 400, 409, 410 и 500 — в выводе логгера нет токена, пароля и email', async () => {
    const { family, admin, invitation } = await setup(ctx);
    const revoked = await createInvitation(ctx, family, admin, { state: 'revoked' });

    const invalid = await accept(ctx, acceptBody(invitation.token, { password: 'short-pw9' }));
    const taken = await accept(ctx, acceptBody(invitation.token, { email: admin.email }));
    const gone = await accept(ctx, acceptBody(revoked.token, { email: 'log-gone@example.test' }));
    const goneLookup = await lookup(ctx, { token: revoked.token });

    vi.spyOn(ctx.auth.api, 'addMember').mockRejectedValueOnce(new Error(FAILURE_MARKER));

    const failed = await accept(
      ctx,
      acceptBody(invitation.token, { email: 'log-failed@example.test' }),
    );
    const output = chunks.join('');

    expectEnvelope(invalid, 400, 'VALIDATION_ERROR');
    expectEnvelope(taken, 409, 'EMAIL_TAKEN');
    expectEnvelope(gone, 410, 'INVITATION_INVALID');
    expectEnvelope(goneLookup, 410, 'INVITATION_INVALID');
    expectEnvelope(failed, 500, 'INTERNAL_ERROR');
    expect(output).not.toContain(invitation.token);
    expect(output).not.toContain(revoked.token);
    expect(output).not.toContain(PASSWORD);
    expect(output).not.toContain('short-pw9');
    expect(output).not.toContain(admin.email);
    expect(output).not.toContain('log-gone@example.test');
    expect(output).not.toContain('log-failed@example.test');
  });
});

// F5 T059. Источник: specs/006-wishlist-access/tasks.md T059; spec.md US6 (сценарии 3, 5),
// Clarifications («при регистрации, вступлении по приглашению и изменении профиля»), FR-043…FR-045,
// AC-18; contracts/api.md, «Невидимые символы» (`displayName`, E-10); research.md R-16.
describe('F5 T059 E-10: невидимые символы в отображаемом имени (FR-043…FR-045, AC-18)', () => {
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
    const { invitation } = await setup(ctx);

    const me = expectAccepted(
      await accept(ctx, acceptBody(invitation.token, { displayName: MIXED_TITLE })),
    );

    expect(me.profile.displayName).toBe(MIXED_TITLE_CLEAN);
    const [profileRow] = await ctx.db.select().from(profile).where(eq(profile.id, me.profile.id));
    const [userRow] = await ctx.db.select().from(user).where(eq(user.id, me.user.id));
    expect(profileRow?.displayName).toBe(MIXED_TITLE_CLEAN);
    expect(userRow?.name).toBe(MIXED_TITLE_CLEAN);
  });

  it.each(ONLY_INVISIBLE)(
    'F5 T059 US6 сценарий 5, FR-045: displayName — %s → 400 [{ displayName, too_small }]; ничего не создано, приглашение действует',
    async (_title, displayName) => {
      const { invitation } = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await accept(ctx, acceptBody(invitation.token, { displayName }));

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(response.json<ErrorEnvelope>().error.fields).toEqual([
        { path: 'displayName', code: 'too_small' },
      ]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect((await lookup(ctx, { token: invitation.token })).statusCode).toBe(200);
    },
  );
});

// T067. Источник: specs/005-admin-panel/spec.md FR-044, SC-012, Edge Cases; contracts/api.md,
// «Имена на входе», «Примеры ошибок валидации» (E-10); research.md R-19.
describe('T067 E-10: управляющие символы в отображаемом имени (FR-044, R-19)', () => {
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

  it.each([
    ['перевод строки внутри', 'Имя\nФамилия'],
    ['U+0000', 'a\u0000b'],
  ])(
    'T067 FR-044, SC-012: displayName %s → 400 [{ displayName, invalid_format }], не 500; приглашение не использовано, аккаунта нет',
    async (_title, displayName) => {
      const { invitation } = await setup(ctx);
      const before = await dbSnapshot(ctx.db);
      const body = acceptBody(invitation.token, { displayName });

      const response = await accept(ctx, body);

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(response.json<ErrorEnvelope>().error.fields).toEqual([
        { path: 'displayName', code: 'invalid_format' },
      ]);
      expect(reportError).not.toHaveBeenCalled();
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(
        await ctx.db
          .select()
          .from(user)
          .where(eq(user.email, String(body.email))),
      ).toEqual([]);
      const [row] = await invitationRow(ctx, invitation.id);
      expect(row?.usedAt).toBeNull();
      expect((await lookup(ctx, { token: invitation.token })).statusCode).toBe(200);
    },
  );
});
