import {
  errorEnvelopeSchema,
  invitationCreatedSchema,
  invitationHistoryResponseSchema,
  type InvitationCreated,
  type InvitationHistoryItem,
  type InvitationHistoryResponse,
  type MembersResponse,
} from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { familyInvitation } from '../../db/schema/index.js';
import { buildLoggerOptions } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createInvitation,
  createTwoFamilies,
  INVITATION_TTL_MS,
  invitationTokenHash,
  resetDb,
  sessionCookie,
  type InvitationState,
  type TestFamily,
  type TestInvitation,
  type TestUser,
} from '../../test/factories.js';
import { cookieOf, expectEnvelope, rowCounts, type TestResponse } from '../../test/http.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';

// T048. Источник: specs/001-auth-family/tasks.md T048; spec.md US3 (сценарии 1, 4, 5, 8, 9, 10),
// US6, FR-006, FR-011, FR-012, FR-020, FR-031, FR-032, FR-036…FR-038, Edge Cases;
// contracts/api.md E-6, E-7, E-8, типы `Invitation` и `InvitationCreated`, «Общие правила»,
// «Уточнения»; research.md R-2, R-3, R-7; data-model.md, `family_invitation` (состояния,
// переходы, I-4, I-5); docs/permissions.md, «Семья» (N-SEC-01); docs/nfr.md N-SEC-02, N-SEC-06.
// F7 T037 (specs/005-admin-panel/research.md, R-10; FR-041, C11): E-6 возвращает историю
// приглашений вместо списка действующих. Каждое утверждение F1 «в списке только действующие» /
// «исчезло из списка» заменено утверждением о записи истории в состоянии `used`, `revoked`,
// `expired`; форма ответа — `invitationHistoryResponseSchema`. Проверки member → 403, E-7, E-8 —
// без изменений.

const MINUTE_MS = 60_000;
const HOUR_SECONDS = 3600;
const CREATE_LIMIT = 30;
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
// R-2: 32 байта в base64url.
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
// Элемент истории E-6 (F7 contracts/api.md, «Типы», `InvitationHistoryItem`).
const HISTORY_ITEM_KEYS = [
  'createdAt',
  'createdByName',
  'expiresAt',
  'id',
  'revokedAt',
  'status',
  'usedAt',
  'usedByName',
];
const CREATED_KEYS = ['createdAt', 'expiresAt', 'id', 'url'];
// Фиктивный пароль только для тестов (C14).
const PASSWORD = 'invitee-password-01';

type Side = { family: TestFamily; admin: TestUser; member: TestUser };

type SendOptions = {
  cookie?: string;
  // `undefined` — Origin приложения, `null` — без заголовка.
  origin?: string | null;
  ip?: string;
  payload?: object;
};

let sequence = 0;

// Лимиты E-9 и E-10 — по IP (R-7): запрос без явного адреса идёт с нового адреса.
function nextIp(): string {
  sequence += 1;

  return `198.51.${Math.floor(sequence / 250)}.${(sequence % 250) + 1}`;
}

function send(
  ctx: TestApp,
  method: 'GET' | 'POST' | 'DELETE',
  url: string,
  options: SendOptions = {},
) {
  const headers: Record<string, string> = {};
  const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

  // GET не требует Origin (contracts/api.md, «Общие правила»).
  if (method !== 'GET' && origin !== null) headers.origin = origin;
  if (options.cookie) headers.cookie = options.cookie;

  return ctx.app.inject({
    method,
    url,
    headers,
    ...(options.ip ? { remoteAddress: options.ip } : {}),
    ...(options.payload ? { payload: options.payload } : {}),
  });
}

function createViaApi(ctx: TestApp, options: SendOptions = {}) {
  return send(ctx, 'POST', '/api/invitations', options);
}

function list(ctx: TestApp, options: SendOptions = {}, url = '/api/invitations') {
  return send(ctx, 'GET', url, options);
}

function revoke(ctx: TestApp, id: string, options: SendOptions = {}) {
  return send(ctx, 'DELETE', `/api/invitations/${id}`, options);
}

function lookup(ctx: TestApp, token: string) {
  return send(ctx, 'POST', '/api/invitations/lookup', { ip: nextIp(), payload: { token } });
}

function accept(ctx: TestApp, token: string) {
  sequence += 1;

  return send(ctx, 'POST', '/api/invitations/accept', {
    ip: nextIp(),
    payload: {
      token,
      email: `invitee-${sequence}@example.test`,
      password: PASSWORD,
      displayName: 'Приглашённый',
      language: 'ru',
    },
  });
}

function expectCreated(response: TestResponse): InvitationCreated {
  expect(response.statusCode).toBe(201);
  expect(invitationCreatedSchema.safeParse(response.json<unknown>()).success).toBe(true);

  const body = response.json<InvitationCreated>();

  // Строгий состав: полей сверх `InvitationCreated` нет (хеш, семья, автор — C14, FR-038).
  expect(Object.keys(body).sort()).toEqual(CREATED_KEYS);

  return body;
}

// F7 T037: ответ E-6 — история (`InvitationHistoryResponse`), а не список действующих F1.
function expectList(response: TestResponse): InvitationHistoryResponse {
  expect(response.statusCode).toBe(200);
  expect(invitationHistoryResponseSchema.safeParse(response.json<unknown>()).success).toBe(true);

  const body = response.json<InvitationHistoryResponse>();

  expect(Object.keys(body).sort()).toEqual(['invitations', 'nextCursor']);
  for (const item of body.invitations) {
    // FR-038 F1, FR-024 F7: в записи истории нет ни токена, ни ссылки.
    expect(Object.keys(item).sort()).toEqual(HISTORY_ITEM_KEYS);
  }

  return body;
}

// Состояние записи истории по id (F7 R-8).
function statusOf(body: InvitationHistoryResponse, id: string): InvitationHistoryItem['status'] {
  const item = body.invitations.find((candidate) => candidate.id === id);

  expect(item, `нет записи ${id} в истории`).toBeDefined();
  return item!.status;
}

function historyItem(body: InvitationHistoryResponse, id: string): InvitationHistoryItem {
  const item = body.invitations.find((candidate) => candidate.id === id);

  expect(item, `нет записи ${id} в истории`).toBeDefined();
  return item!;
}

// Токен — фрагмент ссылки (R-3).
function tokenOf(url: string): string {
  return new URL(url).hash.slice(1);
}

// Элемент списка с датами в миллисекундах: сравнение не зависит от записи долей секунды в ISO 8601.
type Item = { id: string; createdAt: number; expiresAt: number };

function toItem(invitation: TestInvitation): Item {
  return {
    id: invitation.id,
    createdAt: invitation.createdAt.getTime(),
    expiresAt: invitation.expiresAt.getTime(),
  };
}

function itemsOf(body: InvitationHistoryResponse): Item[] {
  return body.invitations.map(({ id, createdAt, expiresAt }) => ({
    id,
    createdAt: Date.parse(createdAt),
    expiresAt: Date.parse(expiresAt),
  }));
}

function rowOf(ctx: TestApp, id: string) {
  return ctx.db.select().from(familyInvitation).where(eq(familyInvitation.id, id));
}

function rowsOfFamily(ctx: TestApp, familyId: string) {
  return ctx.db.select().from(familyInvitation).where(eq(familyInvitation.familyId, familyId));
}

describe('T048 E-6, E-7, E-8 приглашения: роуты admin', () => {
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

  describe('E-7 POST /api/invitations — создание (AC-2, FR-006)', () => {
    it('T048 AC-2, permissions «Пригласить участника» — admin ✅: 201 InvitationCreated, url = <APP_URL>/invite#<token>', async () => {
      const { admin } = await createFamily(ctx);

      const response = await createViaApi(ctx, { cookie: await sessionCookie(ctx, admin) });
      const body = expectCreated(response);
      const token = tokenOf(body.url);

      expect(token).toMatch(TOKEN_PATTERN);
      expect(body.url).toBe(`${ctx.config.appUrl}/invite#${token}`);
    });

    it('T048 R-3, C14: токен в ссылке — фрагмент, не query и не путь', async () => {
      const { admin } = await createFamily(ctx);

      const body = expectCreated(
        await createViaApi(ctx, { cookie: await sessionCookie(ctx, admin) }),
      );
      const url = new URL(body.url);

      expect(url.origin).toBe(ctx.config.appUrl);
      expect(url.pathname).toBe('/invite');
      expect(url.search).toBe('');
      expect(url.hash).toMatch(/^#[A-Za-z0-9_-]{43}$/);
    });

    it('T048 AC-2, R-AUTH-02: expiresAt = createdAt + 7 дней; createdAt — момент запроса', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);

      const before = Date.now();
      const body = expectCreated(await createViaApi(ctx, { cookie }));
      const after = Date.now();
      const createdAt = Date.parse(body.createdAt);

      expect(Date.parse(body.expiresAt) - createdAt).toBe(INVITATION_TTL_MS);
      // ±1 мин: время ставит БД.
      expect(createdAt).toBeGreaterThanOrEqual(before - MINUTE_MS);
      expect(createdAt).toBeLessThanOrEqual(after + MINUTE_MS);
      // Даты — ISO 8601, UTC, с суффиксом `Z` (contracts/api.md, «Типы»).
      expect(body.createdAt).toMatch(/Z$/);
      expect(body.expiresAt).toMatch(/Z$/);
    });

    it('T048 AC-2, D-08, I-4: в БД — строка семьи актора с SHA-256 токена; открытого токена нет ни в одной таблице', async () => {
      const { family, admin } = await createFamily(ctx);

      const body = expectCreated(
        await createViaApi(ctx, { cookie: await sessionCookie(ctx, admin) }),
      );
      const token = tokenOf(body.url);
      const rows = await ctx.db.select().from(familyInvitation);

      expect(rows).toEqual([
        {
          id: body.id,
          familyId: family.id,
          tokenHash: invitationTokenHash(token),
          createdByProfileId: admin.profileId,
          createdAt: new Date(body.createdAt),
          expiresAt: new Date(body.expiresAt),
          usedAt: null,
          usedByProfileId: null,
          revokedAt: null,
        },
      ]);
      expect(rows[0]!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(rows[0]!.tokenHash).not.toContain(token);
      // Все строки всех таблиц: токена в открытом виде нет нигде.
      expect(JSON.stringify(await dbSnapshot(ctx.db))).not.toContain(token);
    });

    it('T048 C14: в ответе создания нет хеша токена, идентификаторов семьи, автора и аккаунта', async () => {
      const { family, admin } = await createFamily(ctx);

      const response = await createViaApi(ctx, { cookie: await sessionCookie(ctx, admin) });
      const body = expectCreated(response);

      expect(response.body).not.toContain(invitationTokenHash(tokenOf(body.url)));
      expect(response.body).not.toContain(family.id);
      expect(response.body).not.toContain(admin.profileId);
      expect(response.body).not.toContain(admin.userId);
      expect(response.body).not.toContain('@');
    });

    it('T048 Edge Cases: несколько приглашений подряд — разные id и токены, все действуют независимо', async () => {
      const { family, admin } = await createFamily(ctx, { familyName: 'Ивановы' });
      const cookie = await sessionCookie(ctx, admin);

      const first = expectCreated(await createViaApi(ctx, { cookie }));
      const second = expectCreated(await createViaApi(ctx, { cookie }));
      const third = expectCreated(await createViaApi(ctx, { cookie }));
      const tokens = [first, second, third].map((item) => tokenOf(item.url));

      expect(new Set([first.id, second.id, third.id]).size).toBe(3);
      expect(new Set(tokens).size).toBe(3);
      expect(await rowsOfFamily(ctx, family.id)).toHaveLength(3);

      // Отзыв одного не трогает остальные.
      expect((await revoke(ctx, second.id, { cookie })).statusCode).toBe(204);

      const [one, two, three] = await Promise.all(tokens.map((token) => lookup(ctx, token)));

      expect(one!.statusCode).toBe(200);
      expect(one!.json<unknown>()).toEqual({ familyName: 'Ивановы' });
      expectEnvelope(two!, 410, 'INVITATION_INVALID');
      expect(three!.statusCode).toBe(200);
    });

    it('T048 N-SEC-02, I-5: идентификаторы семьи Б в теле и query-строке не меняют семью приглашения', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const query = new URLSearchParams({ familyId: b.family.id, organizationId: b.family.id });

      await send(ctx, 'POST', `/api/invitations?${query.toString()}`, {
        cookie: await sessionCookie(ctx, a.admin),
        payload: {
          familyId: b.family.id,
          family_id: b.family.id,
          organizationId: b.family.id,
          createdByProfileId: b.admin.profileId,
        },
      });

      expect(await rowsOfFamily(ctx, b.family.id)).toEqual([]);
      expect(await rowsOfFamily(ctx, a.family.id)).toEqual([
        expect.objectContaining({ familyId: a.family.id, createdByProfileId: a.admin.profileId }),
      ]);
    });

    it('T048 AC-5, FR-012, permissions «Пригласить участника» — member ❌: 403 FORBIDDEN, приглашение не создано', async () => {
      const { family, admin } = await createFamily(ctx);
      const member = await addMember(ctx, family);
      const cookie = await sessionCookie(ctx, member);
      const before = await dbSnapshot(ctx.db);

      const response = await createViaApi(ctx, { cookie });

      expectEnvelope(response, 403, 'FORBIDDEN');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
      });
      expect(response.body).not.toContain('invite#');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      // Причина отказа — роль: admin той же семьи создаёт приглашение.
      expectCreated(await createViaApi(ctx, { cookie: await sessionCookie(ctx, admin) }));
    });

    it('T048 FR-017: без сессии → 401 UNAUTHENTICATED, приглашение не создано', async () => {
      await createFamily(ctx);
      const before = await rowCounts(ctx.db);

      const response = await createViaApi(ctx);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'UNAUTHENTICATED', message: 'UNAUTHENTICATED' },
      });
      expect(await rowCounts(ctx.db)).toEqual(before);
    });

    it('T048 FR-017: мусорное значение cookie сессии → 401, приглашение не создано', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const name = cookie.slice(0, cookie.indexOf('='));
      const before = await rowCounts(ctx.db);

      const response = await createViaApi(ctx, { cookie: `${name}=not-a-session-token` });

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await rowCounts(ctx.db)).toEqual(before);
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'T048 FR-033: POST %s → 403 ORIGIN_NOT_ALLOWED, приглашение не создано; с Origin приложения → 201',
      async (_title, origin) => {
        const { admin } = await createFamily(ctx);
        const cookie = await sessionCookie(ctx, admin);
        const before = await rowCounts(ctx.db);

        const rejected = await createViaApi(ctx, { cookie, origin });

        expectEnvelope(rejected, 403, 'ORIGIN_NOT_ALLOWED');
        expect(await rowCounts(ctx.db)).toEqual(before);
        expectCreated(await createViaApi(ctx, { cookie }));
      },
    );
  });

  describe('E-6 GET /api/invitations — история приглашений (FR-036…FR-038 F1; FR-041 F7)', () => {
    it('T048 T037 US3 сценарий 9, permissions «Видеть историю приглашений» — admin ✅: 200, приглашения с датой создания и сроком, новые первыми', async () => {
      const { family, admin } = await createFamily(ctx);
      const now = Date.now();
      const older = await createInvitation(ctx, family, admin, {
        createdAt: new Date(now - 3 * MINUTE_MS),
      });
      const newest = await createInvitation(ctx, family, admin, {
        createdAt: new Date(now - MINUTE_MS),
      });
      const middle = await createInvitation(ctx, family, admin, {
        createdAt: new Date(now - 2 * MINUTE_MS),
      });

      const body = expectList(await list(ctx, { cookie: await sessionCookie(ctx, admin) }));

      expect(itemsOf(body)).toEqual([toItem(newest), toItem(middle), toItem(older)]);
    });

    it('T048 T037 FR-041 (заменяет FR-036 F1): в истории все приглашения — действующее active, использованное used, отозванное revoked, истёкшее expired', async () => {
      const { family, admin } = await createFamily(ctx);
      const joined = await addMember(ctx, family);
      const active = await createInvitation(ctx, family, admin);
      const expired = await createInvitation(ctx, family, admin, { state: 'expired' });
      const used = await createInvitation(ctx, family, admin, { state: 'used', usedBy: joined });
      const revoked = await createInvitation(ctx, family, admin, { state: 'revoked' });

      const response = await list(ctx, { cookie: await sessionCookie(ctx, admin) });
      const body = expectList(response);

      expect(itemsOf(body).sort((x, y) => x.id.localeCompare(y.id))).toEqual(
        [active, expired, used, revoked].map(toItem).sort((x, y) => x.id.localeCompare(y.id)),
      );
      expect(statusOf(body, active.id)).toBe('active');
      expect(statusOf(body, used.id)).toBe('used');
      expect(statusOf(body, revoked.id)).toBe('revoked');
      expect(statusOf(body, expired.id)).toBe('expired');
    });

    it('T048 T037 FR-041, FR-021 F7, Edge Cases: граница срока — истекающее через минуту — active, истёкшее секунду назад — expired', async () => {
      const { family, admin } = await createFamily(ctx);
      const now = Date.now();
      const alive = await createInvitation(ctx, family, admin, {
        createdAt: new Date(now - INVITATION_TTL_MS + MINUTE_MS),
      });
      const expired = await createInvitation(ctx, family, admin, {
        createdAt: new Date(now - INVITATION_TTL_MS - 1000),
      });

      const response = await list(ctx, { cookie: await sessionCookie(ctx, admin) });
      const body = expectList(response);

      expect(itemsOf(body)).toEqual([toItem(alive), toItem(expired)]);
      expect(statusOf(body, alive.id)).toBe('active');
      expect(statusOf(body, expired.id)).toBe('expired');
    });

    it('T048 FR-038, C14, I-4: в списке нет токена, его хеша, ссылки и идентификаторов семьи и автора', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const seeded = await createInvitation(ctx, family, admin);
      const created = expectCreated(await createViaApi(ctx, { cookie }));
      const token = tokenOf(created.url);

      const response = await list(ctx, { cookie });
      const body = expectList(response);

      expect(body.invitations.map((item) => item.id).sort()).toEqual(
        [seeded.id, created.id].sort(),
      );
      for (const secret of [
        token,
        seeded.token,
        invitationTokenHash(token),
        seeded.tokenHash,
        family.id,
        admin.profileId,
        admin.userId,
      ]) {
        expect(response.body).not.toContain(secret);
      }
      expect(response.body).not.toMatch(/url|token|hash|invite#|\/invite/i);
    });

    it('T048 T037 FR-041: созданное через E-7 приглашение появляется в истории с теми же id, createdAt и expiresAt; последнее созданное — первым', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);

      const first = expectCreated(await createViaApi(ctx, { cookie }));
      const second = expectCreated(await createViaApi(ctx, { cookie }));

      const body = expectList(await list(ctx, { cookie }));

      expect(itemsOf(body)).toEqual(
        [second, first].map(({ id, createdAt, expiresAt }) => ({
          id,
          createdAt: Date.parse(createdAt),
          expiresAt: Date.parse(expiresAt),
        })),
      );
    });

    it('T048 T037 FR-041, FR-027 F7: приглашений нет → 200 { invitations: [], nextCursor: null }', async () => {
      const { admin } = await createFamily(ctx);

      const response = await list(ctx, { cookie: await sessionCookie(ctx, admin) });

      expect(itemsOf(expectList(response))).toEqual([]);
      expect(response.json<unknown>()).toEqual({ invitations: [], nextCursor: null });
    });

    it('T048 T037 Edge Cases, FR-041 (заменяет «принятое исчезает» F1): принятое приглашение остаётся в истории в состоянии used с именем вступившего', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const kept = await createInvitation(ctx, family, admin, {
        createdAt: new Date(Date.now() - MINUTE_MS),
      });
      const taken = await createInvitation(ctx, family, admin);

      expect(expectList(await list(ctx, { cookie })).invitations).toHaveLength(2);
      expect((await accept(ctx, taken.token)).statusCode).toBe(201);

      const body = expectList(await list(ctx, { cookie }));

      expect(itemsOf(body)).toEqual([toItem(taken), toItem(kept)]);
      expect(historyItem(body, taken.id)).toMatchObject({
        status: 'used',
        usedByName: 'Приглашённый',
        revokedAt: null,
      });
      expect(statusOf(body, kept.id)).toBe('active');
    });

    it('T048 US3 сценарий 10, FR-037, permissions «Видеть историю приглашений» — member ❌: 403 FORBIDDEN, приглашений в ответе нет', async () => {
      const { family, admin } = await createFamily(ctx);
      const member = await addMember(ctx, family);
      const invitation = await createInvitation(ctx, family, admin);

      const response = await list(ctx, { cookie: await sessionCookie(ctx, member) });

      expectEnvelope(response, 403, 'FORBIDDEN');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
      });
      expect(response.body).not.toContain(invitation.id);
    });

    it('T048 FR-017: без сессии → 401 UNAUTHENTICATED, приглашений в ответе нет', async () => {
      const { family, admin } = await createFamily(ctx);
      const invitation = await createInvitation(ctx, family, admin);

      const response = await list(ctx);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(response.body).not.toContain(invitation.id);
    });

    it('T048 AC-9, FR-031, N-SEC-02, I-5: admin семьи А видит только приглашения семьи А; admin семьи Б — только семьи Б', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const ofA = await createInvitation(ctx, a.family, a.admin);
      const ofB = await createInvitation(ctx, b.family, b.admin);

      const listA = await list(ctx, { cookie: await sessionCookie(ctx, a.admin) });
      const listB = await list(ctx, { cookie: await sessionCookie(ctx, b.admin) });

      expect(itemsOf(expectList(listA))).toEqual([toItem(ofA)]);
      expect(itemsOf(expectList(listB))).toEqual([toItem(ofB)]);
      expect(listA.body).not.toContain(ofB.id);
      expect(listB.body).not.toContain(ofA.id);
    });

    it('T048 N-SEC-02: идентификаторы семьи Б в query-строке выборку admin семьи А не меняют', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const ofA = await createInvitation(ctx, a.family, a.admin);
      const ofB = await createInvitation(ctx, b.family, b.admin);
      const query = new URLSearchParams({
        familyId: b.family.id,
        family_id: b.family.id,
        organizationId: b.family.id,
        id: ofB.id,
      });

      const response = await list(
        ctx,
        { cookie: await sessionCookie(ctx, a.admin) },
        `/api/invitations?${query.toString()}`,
      );

      expect(itemsOf(expectList(response))).toEqual([toItem(ofA)]);
      expect(response.body).not.toContain(ofB.id);
    });

    it('T048 T037 FR-041: чтение истории не меняет приглашения', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);

      await createInvitation(ctx, family, admin);
      await createInvitation(ctx, family, admin, { state: 'expired' });

      const before = await dbSnapshot(ctx.db);

      expect((await list(ctx, { cookie })).statusCode).toBe(200);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  describe('E-8 DELETE /api/invitations/:id — отзыв (FR-011)', () => {
    it('T048 T037 US3 сценарий 4, FR-011, permissions «Отозвать приглашение из истории» — admin ✅: 204 без тела, revoked_at заполнен, в истории приглашение revoked', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const kept = await createInvitation(ctx, family, admin, {
        createdAt: new Date(Date.now() - MINUTE_MS),
      });
      const target = await createInvitation(ctx, family, admin);

      const before = Date.now();
      const response = await revoke(ctx, target.id, { cookie });
      const after = Date.now();
      const [row] = await rowOf(ctx, target.id);

      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');
      expect(row).toMatchObject({ usedAt: null, usedByProfileId: null });
      expect(row!.revokedAt!.getTime()).toBeGreaterThanOrEqual(before - MINUTE_MS);
      expect(row!.revokedAt!.getTime()).toBeLessThanOrEqual(after + MINUTE_MS);
      // Остальные поля строки и соседнее приглашение не тронуты.
      expect(row).toMatchObject({
        familyId: family.id,
        tokenHash: target.tokenHash,
        createdAt: target.createdAt,
        expiresAt: target.expiresAt,
      });
      expect((await rowOf(ctx, kept.id))[0]).toMatchObject({ revokedAt: null, usedAt: null });
      const body = expectList(await list(ctx, { cookie }));

      expect(itemsOf(body)).toEqual([toItem(target), toItem(kept)]);
      expect(historyItem(body, target.id)).toMatchObject({
        status: 'revoked',
        revokedAt: row!.revokedAt!.toISOString(),
      });
      expect(statusOf(body, kept.id)).toBe('active');
    });

    it('T048 FR-011, N-SEC-06: отозванная ссылка перестаёт работать сразу — E-9 и E-10 → 410, аккаунт не создан', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const created = expectCreated(await createViaApi(ctx, { cookie }));
      const token = tokenOf(created.url);

      expect((await lookup(ctx, token)).statusCode).toBe(200);
      expect((await revoke(ctx, created.id, { cookie })).statusCode).toBe(204);

      const counts = await rowCounts(ctx.db);

      expectEnvelope(await lookup(ctx, token), 410, 'INVITATION_INVALID');
      expectEnvelope(await accept(ctx, token), 410, 'INVITATION_INVALID');
      expect(await rowCounts(ctx.db)).toEqual(counts);
      expect(await rowsOfFamily(ctx, family.id)).toEqual([
        expect.objectContaining({ id: created.id, usedAt: null, usedByProfileId: null }),
      ]);
    });

    it.each(['used', 'revoked', 'expired'] as const)(
      'T048 E-8 «Уточнения»: отзыв приглашения в состоянии %s → 409 INVITATION_NOT_ACTIVE, строка не меняется',
      async (state: InvitationState) => {
        const { family, admin } = await createFamily(ctx);
        const joined = await addMember(ctx, family);
        const cookie = await sessionCookie(ctx, admin);
        const invitation = await createInvitation(ctx, family, admin, { state, usedBy: joined });
        const before = await dbSnapshot(ctx.db);

        const response = await revoke(ctx, invitation.id, { cookie });

        expectEnvelope(response, 409, 'INVITATION_NOT_ACTIVE');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'INVITATION_NOT_ACTIVE', message: 'INVITATION_NOT_ACTIVE' },
        });
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    it('T048 E-8: повторный отзыв через API → 409 INVITATION_NOT_ACTIVE, revoked_at прежний', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const invitation = await createInvitation(ctx, family, admin);

      expect((await revoke(ctx, invitation.id, { cookie })).statusCode).toBe(204);

      const [revoked] = await rowOf(ctx, invitation.id);
      const second = await revoke(ctx, invitation.id, { cookie });

      expectEnvelope(second, 409, 'INVITATION_NOT_ACTIVE');
      expect(await rowOf(ctx, invitation.id)).toEqual([revoked]);
    });

    it('T048 US3 сценарий 8, R-AUTH-06: отзыв принятого приглашения → 409, участник остаётся в семье', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const invitation = await createInvitation(ctx, family, admin);
      const accepted = await accept(ctx, invitation.token);

      expect(accepted.statusCode).toBe(201);

      const joined = accepted.json<{ profile: { id: string } }>().profile.id;
      const response = await revoke(ctx, invitation.id, { cookie });
      const members = await send(ctx, 'GET', '/api/family/members', { cookie });
      const me = await send(ctx, 'GET', '/api/me', { cookie: cookieOf(accepted) });

      expectEnvelope(response, 409, 'INVITATION_NOT_ACTIVE');
      expect((await rowOf(ctx, invitation.id))[0]).toMatchObject({
        revokedAt: null,
        usedByProfileId: joined,
      });
      expect(members.json<MembersResponse>().members.map((item) => item.profileId)).toContain(
        joined,
      );
      expect(me.statusCode).toBe(200);
    });

    it('T048 E-8: несуществующий id → 404 NOT_FOUND, приглашения не тронуты', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const existing = await createInvitation(ctx, family, admin);
      const before = await dbSnapshot(ctx.db);

      const response = await revoke(ctx, UNKNOWN_ID, { cookie });

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'NOT_FOUND', message: 'NOT_FOUND' },
      });
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      // 404 вызван именно идентификатором: существующее приглашение тот же admin отзывает.
      expect((await revoke(ctx, existing.id, { cookie })).statusCode).toBe(204);
    });

    // contracts/api.md, «Уточнения»: проверка прав — до поиска ресурса.
    it.each([
      ['действующее приглашение своей семьи', 'own'],
      ['отозванное приглашение своей семьи', 'ownRevoked'],
      ['приглашение чужой семьи', 'foreign'],
      ['несуществующий id', 'unknown'],
    ] as const)(
      'T048 AC-5, FR-012, permissions «отозвать приглашение» — member ❌ (%s): 403 FORBIDDEN, ничего не отозвано',
      async (_title, target) => {
        const { a, b } = await createTwoFamilies(ctx);
        const ids = {
          own: (await createInvitation(ctx, a.family, a.admin)).id,
          ownRevoked: (await createInvitation(ctx, a.family, a.admin, { state: 'revoked' })).id,
          foreign: (await createInvitation(ctx, b.family, b.admin)).id,
          unknown: UNKNOWN_ID,
        };
        const cookie = await sessionCookie(ctx, a.member);
        const before = await dbSnapshot(ctx.db);

        const response = await revoke(ctx, ids[target], { cookie });

        expectEnvelope(response, 403, 'FORBIDDEN');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
        });
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    // Замечание ревью: параметр пути не в формате UUID. Идентификаторы — UUID (contracts/api.md,
    // «Типы»); значение вне формата — несуществующий ресурс, не ошибка БД (`500`) и не `400`.
    describe.each(NON_UUID_IDS)('id не в формате UUID (%s)', (_title, rawId) => {
      it('T048 FR-012, contracts/api.md «Уточнения» — member ❌: 403 FORBIDDEN, права проверены до разбора параметра', async () => {
        const { family, admin } = await createFamily(ctx);
        const member = await addMember(ctx, family);
        await createInvitation(ctx, family, admin);
        const cookie = await sessionCookie(ctx, member);
        const before = await dbSnapshot(ctx.db);

        const response = await revoke(ctx, rawId, { cookie });

        expectEnvelope(response, 403, 'FORBIDDEN');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
        });
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      });

      it('T048 E-8 «Уточнения», FR-031 — admin: 404 NOT_FOUND, приглашения не тронуты', async () => {
        const { family, admin } = await createFamily(ctx);
        const cookie = await sessionCookie(ctx, admin);
        const existing = await createInvitation(ctx, family, admin);
        const before = await dbSnapshot(ctx.db);

        const response = await revoke(ctx, rawId, { cookie });

        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'NOT_FOUND', message: 'NOT_FOUND' },
        });
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        // 404 вызван именно параметром: существующее приглашение тот же admin отзывает.
        expect((await revoke(ctx, existing.id, { cookie })).statusCode).toBe(204);
      });
    });

    // contracts/api.md, «Общие правила»: ошибка — только конверт контракта; ошибка клиента от самого
    // Fastify — `400 VALIDATION_ERROR`, `fields: []`. Параметр длиннее `maxParamLength` (100)
    // отклоняет маршрутизатор до обработчика ошибок.
    it('T048 contracts/api.md «Общие правила»: параметр пути 300 символов → 400 VALIDATION_ERROR с fields: [], без сырого тела Fastify и без эха параметра', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const before = await dbSnapshot(ctx.db);

      const response = await revoke(ctx, LONG_ID, { cookie });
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

    it('T048 AC-5: после отказа member приглашение действует — admin его отзывает', async () => {
      const { family, admin } = await createFamily(ctx);
      const member = await addMember(ctx, family);
      const invitation = await createInvitation(ctx, family, admin);

      const denied = await revoke(ctx, invitation.id, { cookie: await sessionCookie(ctx, member) });

      expectEnvelope(denied, 403, 'FORBIDDEN');
      expect((await lookup(ctx, invitation.token)).statusCode).toBe(200);
      expect(
        (await revoke(ctx, invitation.id, { cookie: await sessionCookie(ctx, admin) })).statusCode,
      ).toBe(204);
    });

    it('T048 FR-017: без сессии → 401 UNAUTHENTICATED, приглашение действует', async () => {
      const { family, admin } = await createFamily(ctx);
      const invitation = await createInvitation(ctx, family, admin);
      const before = await dbSnapshot(ctx.db);

      const response = await revoke(ctx, invitation.id);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'T048 FR-033: DELETE %s → 403 ORIGIN_NOT_ALLOWED, приглашение действует; с Origin приложения → 204',
      async (_title, origin) => {
        const { family, admin } = await createFamily(ctx);
        const cookie = await sessionCookie(ctx, admin);
        const invitation = await createInvitation(ctx, family, admin);
        const before = await dbSnapshot(ctx.db);

        const rejected = await revoke(ctx, invitation.id, { cookie, origin });

        expectEnvelope(rejected, 403, 'ORIGIN_NOT_ALLOWED');
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect((await revoke(ctx, invitation.id, { cookie })).statusCode).toBe(204);
      },
    );
  });

  describe('изоляция семей на E-8 (AC-9, FR-031, N-SEC-02)', () => {
    let a: Side;
    let b: Side;

    beforeEach(async () => {
      ({ a, b } = await createTwoFamilies(ctx));
    });

    it('T048 AC-9, US6 сценарий 2: admin семьи А отзывает приглашение семьи Б → 404 NOT_FOUND, приглашение действует; admin семьи Б → 204', async () => {
      const invitation = await createInvitation(ctx, b.family, b.admin);

      await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: await sessionCookie(ctx, a.admin),
        request: {
          method: 'DELETE',
          url: `/api/invitations/${invitation.id}`,
          headers: { origin: ctx.config.appUrl },
        },
      });

      expect((await rowOf(ctx, invitation.id))[0]).toMatchObject({
        revokedAt: null,
        usedAt: null,
      });
      // Тот же запрос под admin семьи Б проходит: 404 выше вызван именно чужой семьёй.
      expect(
        (await revoke(ctx, invitation.id, { cookie: await sessionCookie(ctx, b.admin) }))
          .statusCode,
      ).toBe(204);
      expect((await rowOf(ctx, invitation.id))[0]!.revokedAt).toBeInstanceOf(Date);
    });

    // 409 раскрыл бы, что приглашение с таким id существует в чужой семье.
    it.each(['used', 'revoked', 'expired'] as const)(
      'T048 FR-031, E-8 «Уточнения»: приглашение семьи Б в состоянии %s под admin семьи А → 404 NOT_FOUND, не 409',
      async (state: InvitationState) => {
        const invitation = await createInvitation(ctx, b.family, b.admin, {
          state,
          usedBy: b.member,
        });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a.admin),
          request: {
            method: 'DELETE',
            url: `/api/invitations/${invitation.id}`,
            headers: { origin: ctx.config.appUrl },
          },
        });

        // Под admin семьи Б тот же запрос находит приглашение: 409, а не 404.
        expectEnvelope(
          await revoke(ctx, invitation.id, { cookie: await sessionCookie(ctx, b.admin) }),
          409,
          'INVITATION_NOT_ACTIVE',
        );
      },
    );

    it('T048 N-SEC-02: идентификатор семьи Б в теле и query-строке не открывает её приглашение admin семьи А', async () => {
      const invitation = await createInvitation(ctx, b.family, b.admin);

      await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: await sessionCookie(ctx, a.admin),
        request: {
          method: 'DELETE',
          url: `/api/invitations/${invitation.id}?familyId=${b.family.id}`,
          headers: { origin: ctx.config.appUrl },
          payload: { familyId: b.family.id, organizationId: b.family.id },
        },
      });

      // Тот же запрос под admin семьи Б проходит.
      const allowed = await send(
        ctx,
        'DELETE',
        `/api/invitations/${invitation.id}?familyId=${b.family.id}`,
        {
          cookie: await sessionCookie(ctx, b.admin),
          payload: { familyId: b.family.id, organizationId: b.family.id },
        },
      );

      expect(allowed.statusCode).toBe(204);
    });

    it('T048 N-SEC-02: отзыв своего приглашения admin семьи А не трогает приглашения семьи Б', async () => {
      const ofA = await createInvitation(ctx, a.family, a.admin);
      const ofB = await createInvitation(ctx, b.family, b.admin);
      const [before] = await rowOf(ctx, ofB.id);

      expect(
        (await revoke(ctx, ofA.id, { cookie: await sessionCookie(ctx, a.admin) })).statusCode,
      ).toBe(204);

      expect(await rowOf(ctx, ofB.id)).toEqual([before]);
      expect((await lookup(ctx, ofB.token)).statusCode).toBe(200);
    });
  });
});

describe('T048 E-7 лимит создания приглашений (FR-020, R-7)', () => {
  const IP = '203.0.113.40';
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

  async function createTimes(cookie: string, times: number) {
    for (let attempt = 1; attempt <= times; attempt += 1) {
      const allowed = await createViaApi(ctx, { cookie, ip: IP });

      expect(allowed.statusCode, `создание № ${attempt}`).toBe(201);
    }
  }

  it('T048 FR-020: 31-е создание за час одним пользователем → 429 RATE_LIMITED с Retry-After, приглашение не создано', async () => {
    const { family, admin } = await createFamily(ctx);
    const cookie = await sessionCookie(ctx, admin);

    await createTimes(cookie, CREATE_LIMIT);

    const blocked = await createViaApi(ctx, { cookie, ip: IP });
    const retryAfter = Number(blocked.headers['retry-after']);

    expectEnvelope(blocked, 429, 'RATE_LIMITED');
    expect(blocked.headers['retry-after']).toBeDefined();
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(HOUR_SECONDS);
    expect(blocked.body).not.toContain('invite#');
    expect(await rowsOfFamily(ctx, family.id)).toHaveLength(CREATE_LIMIT);
  });

  it('T048 FR-020, R-7: ключ лимита — пользователь, не IP: другой admin с того же адреса создаёт приглашение; тот же пользователь с другого адреса — нет', async () => {
    const { a, b } = await createTwoFamilies(ctx);
    const cookieA = await sessionCookie(ctx, a.admin);

    await createTimes(cookieA, CREATE_LIMIT);

    expectEnvelope(await createViaApi(ctx, { cookie: cookieA, ip: IP }), 429, 'RATE_LIMITED');
    expectEnvelope(
      await createViaApi(ctx, { cookie: cookieA, ip: '203.0.113.41' }),
      429,
      'RATE_LIMITED',
    );
    // Новая сессия того же пользователя счётчик не обнуляет.
    expectEnvelope(
      await createViaApi(ctx, { cookie: await sessionCookie(ctx, a.admin), ip: IP }),
      429,
      'RATE_LIMITED',
    );
    expectCreated(await createViaApi(ctx, { cookie: await sessionCookie(ctx, b.admin), ip: IP }));
  });

  it('T048 FR-020, R-7: лимит создания не действует на список E-6 и отзыв E-8', async () => {
    const { admin } = await createFamily(ctx);
    const cookie = await sessionCookie(ctx, admin);

    await createTimes(cookie, CREATE_LIMIT);
    expectEnvelope(await createViaApi(ctx, { cookie, ip: IP }), 429, 'RATE_LIMITED');

    const listed = await list(ctx, { cookie, ip: IP });
    const body = expectList(listed);

    expect(body.invitations).toHaveLength(CREATE_LIMIT);
    expect((await revoke(ctx, body.invitations[0]!.id, { cookie, ip: IP })).statusCode).toBe(204);
  });
});

describe('T048 E-6, E-7, E-8 логи (FR-032, N-PRV-03, I-4, C14)', () => {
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

  it('T048 FR-032, I-4: создание, список и отзыв — в выводе логгера нет токена приглашения, email и значения cookie сессии', async () => {
    const { admin } = await createFamily(ctx, { admin: { email: 'log-admin@example.test' } });
    const cookie = await sessionCookie(ctx, admin);
    const sessionToken = cookie.slice(cookie.indexOf('=') + 1);

    const created = expectCreated(await createViaApi(ctx, { cookie }));
    const token = tokenOf(created.url);

    expectList(await list(ctx, { cookie }));
    expect((await revoke(ctx, created.id, { cookie })).statusCode).toBe(204);
    expectEnvelope(await revoke(ctx, created.id, { cookie }), 409, 'INVITATION_NOT_ACTIVE');

    const output = chunks.join('');

    expect(output).toContain('/api/invitations');
    expect(token).toMatch(TOKEN_PATTERN);
    expect(output).not.toContain(token);
    expect(output).not.toContain('invite#');
    expect(output).not.toContain('log-admin@example.test');
    expect(output).not.toContain(sessionToken);
    expect(output).not.toContain(decodeURIComponent(sessionToken));
  });
});
