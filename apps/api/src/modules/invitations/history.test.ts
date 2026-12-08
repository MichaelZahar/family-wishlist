import {
  INVITATION_HISTORY_PAGE_SIZE,
  invitationHistoryResponseSchema,
  type ErrorEnvelope,
  type InvitationHistoryItem,
  type InvitationHistoryResponse,
} from '@family-wishlist/shared';
import { sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createInvitation,
  createTwoFamilies,
  INVITATION_TTL_MS,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestInvitation,
  type TestUser,
} from '../../test/factories.js';
import {
  acceptInvitation,
  changeRole,
  listMembers,
  lookupInvitation,
  removeMember,
  send,
} from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { encodeCursor } from '../wishes/cursor.js';

// T036 · E-6 `GET /api/invitations` — история приглашений. Источник: specs/005-admin-panel/spec.md
// US5 (сценарии 1…5), FR-017…FR-025, FR-037, FR-041, Edge Cases; contracts/api.md, «Типы»
// (`InvitationHistoryItem`), E-6 «Уточнения», «Примеры ошибок валидации»; research.md R-8, R-10;
// data-model.md I-7; бриф AC-12…AC-15; ревью плана S-8. Курсор — формат F2 (`encodeCursor`).
// Данные вымышленные (C14).

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
// Ключи элемента истории — одинаковы у всех вариантов `status` (contracts/api.md, «Типы»).
const ITEM_KEYS = [
  'createdAt',
  'createdByName',
  'expiresAt',
  'id',
  'revokedAt',
  'status',
  'usedAt',
  'usedByName',
].sort();
// ISO 8601, UTC, с миллисекундами и `Z`.
const ISO_MS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
// Ключи, которых нет в ответе (FR-024, I-7).
const FORBIDDEN_KEYS = [
  'token',
  'tokenHash',
  'token_hash',
  'url',
  'familyId',
  'createdByProfileId',
  'usedByProfileId',
  'email',
];

// Часы БД (`now()`), по которым E-6 вычисляет состояние (FR-021).
async function databaseNow(ctx: TestApp): Promise<number> {
  const result = await ctx.db.execute<{ now: Date | string }>(sql`SELECT now() AS now`);
  const value = result.rows[0]?.now;

  if (value === undefined) throw new Error('SELECT now() без строки');
  return new Date(value).getTime();
}

function history(ctx: TestApp, cookie: string | undefined, cursor?: string) {
  const params = new URLSearchParams();
  if (cursor !== undefined) params.set('cursor', cursor);
  const query = params.toString();

  return ctx.app.inject({
    method: 'GET',
    url: query ? `/api/invitations?${query}` : '/api/invitations',
    headers: cookie ? { cookie } : {},
  });
}

function expectHistory(response: TestResponse): InvitationHistoryResponse {
  expect(response.statusCode, response.body).toBe(200);

  const raw = response.json<Record<string, unknown>>();

  expect(Object.keys(raw).sort()).toEqual(['invitations', 'nextCursor']);
  expect(invitationHistoryResponseSchema.safeParse(raw).success).toBe(true);

  const body = response.json<InvitationHistoryResponse>();

  for (const item of body.invitations) {
    expect(Object.keys(item).sort()).toEqual(ITEM_KEYS);
    expect(item.createdAt).toMatch(ISO_MS);
    expect(item.expiresAt).toMatch(ISO_MS);
    if (item.usedAt !== null) expect(item.usedAt).toMatch(ISO_MS);
    if (item.revokedAt !== null) expect(item.revokedAt).toMatch(ISO_MS);
  }

  return body;
}

function itemOf(body: InvitationHistoryResponse, id: string): InvitationHistoryItem {
  const item = body.invitations.find((candidate) => candidate.id === id);

  expect(item, `нет записи ${id} в истории`).toBeDefined();
  return item!;
}

function revokeViaApi(ctx: TestApp, id: string, cookie: string) {
  return send(ctx, 'DELETE', `/api/invitations/${id}`, undefined, { cookie });
}

// E-3 F1: имя участника.
function renameSelf(ctx: TestApp, cookie: string, displayName: string) {
  return send(ctx, 'PATCH', '/api/me', { displayName }, { cookie });
}

// Все страницы истории по курсору; предел — защита от бесконечного цикла.
async function allPages(ctx: TestApp, cookie: string): Promise<InvitationHistoryResponse[]> {
  const pages: InvitationHistoryResponse[] = [];
  let cursor: string | undefined;

  do {
    const page = expectHistory(await history(ctx, cookie, cursor));
    pages.push(page);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined && pages.length < 10);

  return pages;
}

// Порядок истории: `createdAt` по убыванию, при равенстве — `id` по убыванию (FR-022).
function historyOrder(invitations: readonly TestInvitation[]): string[] {
  return [...invitations]
    .sort(
      (left, right) =>
        right.createdAt.getTime() - left.createdAt.getTime() ||
        (right.id > left.id ? 1 : right.id < left.id ? -1 : 0),
    )
    .map((invitation) => invitation.id);
}

async function manyInvitations(
  ctx: TestApp,
  family: TestFamily,
  author: TestUser,
  count: number,
  createdAt: (index: number) => Date,
): Promise<TestInvitation[]> {
  const result: TestInvitation[] = [];

  for (let index = 0; index < count; index += 1) {
    result.push(await createInvitation(ctx, family, author, { createdAt: createdAt(index) }));
  }

  return result;
}

describe('T036 E-6 GET /api/invitations — история приглашений', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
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

  describe('состав и состояния (AC-13, FR-019…FR-021, FR-024)', () => {
    it('T036 AC-13, US5 сценарий 1, FR-020, FR-021: четыре приглашения — active, used, revoked, expired; новые первыми; автор, вступивший и даты по таблице InvitationHistoryItem', async () => {
      const { family, admin } = await createFamily(ctx);
      const joined = await addMember(ctx, family, { displayName: 'Борис Вступивший' });
      const now = Date.now();
      const expired = await createInvitation(ctx, family, admin, { state: 'expired' });
      const revokedAt = new Date(now - 3 * MINUTE_MS + 123);
      const revoked = await createInvitation(ctx, family, admin, {
        state: 'revoked',
        createdAt: new Date(now - 4 * MINUTE_MS + 456),
        revokedAt,
      });
      const usedAt = new Date(now - 2 * MINUTE_MS + 789);
      const used = await createInvitation(ctx, family, admin, {
        state: 'used',
        usedBy: joined,
        createdAt: new Date(now - 3 * MINUTE_MS + 321),
        usedAt,
      });
      const active = await createInvitation(ctx, family, admin, {
        createdAt: new Date(now - MINUTE_MS + 654),
      });

      const body = expectHistory(await history(ctx, await sessionCookie(ctx, admin)));

      expect(body.nextCursor).toBeNull();
      expect(body.invitations.map((item) => item.id)).toEqual([
        active.id,
        used.id,
        revoked.id,
        expired.id,
      ]);
      const common = (invitation: TestInvitation) => ({
        id: invitation.id,
        createdAt: invitation.createdAt.toISOString(),
        expiresAt: invitation.expiresAt.toISOString(),
        createdByName: admin.displayName,
      });
      expect(body.invitations).toEqual([
        { ...common(active), status: 'active', usedAt: null, revokedAt: null, usedByName: null },
        {
          ...common(used),
          status: 'used',
          usedAt: usedAt.toISOString(),
          revokedAt: null,
          usedByName: joined.displayName,
        },
        {
          ...common(revoked),
          status: 'revoked',
          usedAt: null,
          revokedAt: revokedAt.toISOString(),
          usedByName: null,
        },
        { ...common(expired), status: 'expired', usedAt: null, revokedAt: null, usedByName: null },
      ]);
    });

    // Ревью T045, R-3: часы процесса API сдвинуты на час вперёд и назад — состояние не меняется.
    // Вычисление по `new Date()` процесса дало бы `expired` у первой записи при сдвиге вперёд
    // и `active` у второй при сдвиге назад. Сессия (30 дней) от сдвига на час не истекает.
    it('T036, T045 R-3, FR-021: состояние — по часам БД, не процесса: срок истёк секунду назад без used_at и revoked_at → expired; истекает через минуту → active; сдвиг часов процесса на ±1 ч состояние не меняет', async () => {
      const { family, admin } = await createFamily(ctx);
      const dbNow = await databaseNow(ctx);
      const alive = await createInvitation(ctx, family, admin, {
        createdAt: new Date(dbNow - INVITATION_TTL_MS + MINUTE_MS),
      });
      const justExpired = await createInvitation(ctx, family, admin, {
        createdAt: new Date(dbNow - INVITATION_TTL_MS - 1000),
      });
      const cookie = await sessionCookie(ctx, admin);

      for (const shiftMs of [0, HOUR_MS, -HOUR_MS]) {
        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + shiftMs });
        try {
          const body = expectHistory(await history(ctx, cookie));

          expect(itemOf(body, alive.id).status, `сдвиг ${shiftMs} мс`).toBe('active');
          expect(itemOf(body, justExpired.id), `сдвиг ${shiftMs} мс`).toMatchObject({
            status: 'expired',
            usedAt: null,
            revokedAt: null,
            usedByName: null,
          });
        } finally {
          vi.useRealTimers();
        }
      }
    });

    it('T036 FR-021, research.md R-8: отозванное после истечения срока → revoked; использованное с истёкшим сроком → used', async () => {
      const { family, admin } = await createFamily(ctx);
      const joined = await addMember(ctx, family);
      const revokedLate = await createInvitation(ctx, family, admin, {
        state: 'expired',
        revokedAt: new Date(),
      });
      const usedAt = new Date(Date.now() - INVITATION_TTL_MS);
      const usedThenExpired = await createInvitation(ctx, family, admin, {
        state: 'used',
        usedBy: joined,
        createdAt: new Date(Date.now() - INVITATION_TTL_MS - MINUTE_MS),
        usedAt,
      });

      const body = expectHistory(await history(ctx, await sessionCookie(ctx, admin)));

      expect(itemOf(body, revokedLate.id).status).toBe('revoked');
      expect(itemOf(body, usedThenExpired.id)).toMatchObject({
        status: 'used',
        usedAt: usedAt.toISOString(),
        usedByName: joined.displayName,
      });
    });

    it('T036 FR-024, I-7, FR-037, C14: в ответе нет токенов, хешей, ссылок, email, идентификаторов семьи и профилей', async () => {
      const { family, admin } = await createFamily(ctx, {
        admin: { email: 'history-admin@example.test' },
      });
      const joined = await addMember(ctx, family, { email: 'history-joined@example.test' });
      const cookie = await sessionCookie(ctx, admin);
      const seeded = [
        await createInvitation(ctx, family, admin),
        await createInvitation(ctx, family, admin, { state: 'used', usedBy: joined }),
        await createInvitation(ctx, family, admin, { state: 'revoked' }),
        await createInvitation(ctx, family, admin, { state: 'expired' }),
      ];
      const created = await send(ctx, 'POST', '/api/invitations', undefined, { cookie });
      expect(created.statusCode).toBe(201);
      const createdToken = new URL(created.json<{ url: string }>().url).hash.slice(1);

      const response = await history(ctx, cookie);
      const body = expectHistory(response);

      expect(body.invitations).toHaveLength(5);
      for (const secret of [
        createdToken,
        ...seeded.flatMap((invitation) => [invitation.token, invitation.tokenHash]),
        'history-admin@example.test',
        'history-joined@example.test',
        family.id,
        admin.profileId,
        admin.userId,
        joined.profileId,
        joined.userId,
      ]) {
        expect(response.body).not.toContain(secret);
      }
      for (const key of FORBIDDEN_KEYS) {
        expect(response.body).not.toContain(`"${key}"`);
      }
      expect(response.body).not.toMatch(/invite#|\/invite|reserv|booking/i);
    });

    it('T036 FR-019: автор снят с роли admin и сменил имя (E-3) → createdByName — новое имя на момент запроса', async () => {
      const { family, admin } = await createFamily(ctx);
      const author = await addMember(ctx, family, { role: 'admin', displayName: 'Галина' });
      const adminCookie = await sessionCookie(ctx, admin);
      const authorCookie = await sessionCookie(ctx, author);
      const invitation = await createInvitation(ctx, family, author);

      expect(
        (await changeRole(ctx, author.profileId, { role: 'member' }, { cookie: adminCookie }))
          .statusCode,
      ).toBe(200);
      expect((await renameSelf(ctx, authorCookie, 'Галина Новая')).statusCode).toBe(200);

      const body = expectHistory(await history(ctx, adminCookie));

      expect(itemOf(body, invitation.id)).toMatchObject({
        status: 'active',
        createdByName: 'Галина Новая',
      });
    });
  });

  describe('удалённые и снятые с роли участники (AC-12, AC-15, FR-017, FR-018, FR-023)', () => {
    it('T036 AC-15, FR-023, US5 сценарий 3: вступивший удалён E-12 → запись used, usedByName: null, usedAt прежний', async () => {
      const { family, admin } = await createFamily(ctx);
      const joined = await addMember(ctx, family);
      const cookie = await sessionCookie(ctx, admin);
      const usedAt = new Date(Date.now() - MINUTE_MS);
      const invitation = await createInvitation(ctx, family, admin, {
        state: 'used',
        usedBy: joined,
        usedAt,
      });

      expect((await removeMember(ctx, joined.profileId, { cookie })).statusCode).toBe(204);

      const body = expectHistory(await history(ctx, cookie));

      expect(itemOf(body, invitation.id)).toEqual({
        id: invitation.id,
        status: 'used',
        createdAt: invitation.createdAt.toISOString(),
        expiresAt: invitation.expiresAt.toISOString(),
        createdByName: admin.displayName,
        usedAt: usedAt.toISOString(),
        revokedAt: null,
        usedByName: null,
      });
    });

    it('T036 AC-12, FR-017, US5 сценарий 4 (пересмотр Q-51): автор удалён E-12 → его действовавшее приглашение revoked с revokedAt и createdByName: null; E-10 по токену → 410 INVITATION_INVALID', async () => {
      const { family, admin } = await createFamily(ctx);
      const author = await addMember(ctx, family, { role: 'admin' });
      const joined = await addMember(ctx, family, { displayName: 'Вера' });
      const cookie = await sessionCookie(ctx, admin);
      const active = await createInvitation(ctx, family, author);
      const usedBefore = await createInvitation(ctx, family, author, {
        state: 'used',
        usedBy: joined,
        createdAt: new Date(Date.now() - 2 * MINUTE_MS),
      });

      const before = Date.now();
      expect((await removeMember(ctx, author.profileId, { cookie })).statusCode).toBe(204);
      const after = Date.now();

      const body = expectHistory(await history(ctx, cookie));
      const revoked = itemOf(body, active.id);

      expect(revoked).toMatchObject({
        status: 'revoked',
        createdByName: null,
        usedAt: null,
        usedByName: null,
      });
      expect(revoked.revokedAt).not.toBeNull();
      expect(Date.parse(revoked.revokedAt!)).toBeGreaterThanOrEqual(before - MINUTE_MS);
      expect(Date.parse(revoked.revokedAt!)).toBeLessThanOrEqual(after + MINUTE_MS);
      // Приглашение, использованное до удаления автора: used, автор — удалённый участник.
      expect(itemOf(body, usedBefore.id)).toMatchObject({
        status: 'used',
        createdByName: null,
        usedByName: 'Вера',
      });

      expectEnvelope(await acceptInvitation(ctx, active.token), 410, 'INVITATION_INVALID');
    });

    it('T036 FR-017, FR-018, AC-12: автор снят с роли E-11 → его действующее приглашение остаётся active и принимается E-10; вступивший — member, запись used с его именем, createdByName — имя снятого admin', async () => {
      const { family, admin } = await createFamily(ctx);
      const author = await addMember(ctx, family, { role: 'admin', displayName: 'Галина' });
      const cookie = await sessionCookie(ctx, admin);
      const invitation = await createInvitation(ctx, family, author);

      expect(
        (await changeRole(ctx, author.profileId, { role: 'member' }, { cookie })).statusCode,
      ).toBe(200);
      expect(itemOf(expectHistory(await history(ctx, cookie)), invitation.id).status).toBe(
        'active',
      );

      const accepted = await acceptInvitation(ctx, invitation.token, {
        displayName: 'Новичок',
      });

      expect(accepted.statusCode).toBe(201);
      expect(accepted.json<{ role: string }>().role).toBe('member');
      const members = await listMembers(ctx, cookie);
      expect(
        members
          .json<{ members: { displayName: string; role: string }[] }>()
          .members.find((row) => row.displayName === 'Новичок')?.role,
      ).toBe('member');

      expect(itemOf(expectHistory(await history(ctx, cookie)), invitation.id)).toMatchObject({
        status: 'used',
        createdByName: 'Галина',
        usedByName: 'Новичок',
        revokedAt: null,
      });
    });

    it('T036 RK-2, FR-023: used с used_by_profile_id = NULL → usedByName: null', async () => {
      const { family, admin } = await createFamily(ctx);
      const invitation = await createInvitation(ctx, family, admin, { state: 'used' });

      const body = expectHistory(await history(ctx, await sessionCookie(ctx, admin)));

      expect(itemOf(body, invitation.id)).toMatchObject({
        status: 'used',
        usedByName: null,
        createdByName: admin.displayName,
      });
    });

    it('T036 FR-023: автор удалён до вставки записи (created_by_profile_id = NULL) → createdByName: null', async () => {
      const { family, admin } = await createFamily(ctx);
      const invitation = await createInvitation(ctx, family, null);

      const body = expectHistory(await history(ctx, await sessionCookie(ctx, admin)));

      expect(itemOf(body, invitation.id)).toMatchObject({ status: 'active', createdByName: null });
    });
  });

  describe('отзыв из истории (FR-025, US5 сценарий 5)', () => {
    it('T036 FR-025, R-AUTH-06, N-SEC-06: E-8 на действующее → 204; следующий E-6 — revoked с revokedAt; E-9 по токену — отказ F1 410 INVITATION_INVALID', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const invitation = await createInvitation(ctx, family, admin);

      const before = Date.now();
      expect((await revokeViaApi(ctx, invitation.id, cookie)).statusCode).toBe(204);
      const after = Date.now();

      const item = itemOf(expectHistory(await history(ctx, cookie)), invitation.id);

      expect(item).toMatchObject({ status: 'revoked', usedAt: null, usedByName: null });
      expect(Date.parse(item.revokedAt!)).toBeGreaterThanOrEqual(before - MINUTE_MS);
      expect(Date.parse(item.revokedAt!)).toBeLessThanOrEqual(after + MINUTE_MS);
      expectEnvelope(await lookupInvitation(ctx, invitation.token), 410, 'INVITATION_INVALID');
    });
  });

  describe('страницы (AC-14, FR-022, US5 сценарий 2)', () => {
    it('T036 AC-14, FR-022, N-PERF-04: 51 приглашение → 50 и nextCursor; вторая страница — 1 и nextCursor: null; каждое ровно один раз, порядок сохранён', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const base = Date.now() - 60 * MINUTE_MS;
      const invitations = await manyInvitations(
        ctx,
        family,
        admin,
        INVITATION_HISTORY_PAGE_SIZE + 1,
        (index) => new Date(base + index * 1000 + 7),
      );

      const first = expectHistory(await history(ctx, cookie));

      expect(first.invitations).toHaveLength(INVITATION_HISTORY_PAGE_SIZE);
      expect(first.nextCursor).toEqual(expect.any(String));
      expect(first.nextCursor!.length).toBeLessThanOrEqual(128);

      const second = expectHistory(await history(ctx, cookie, first.nextCursor!));

      expect(second.invitations).toHaveLength(1);
      expect(second.nextCursor).toBeNull();
      expect([...first.invitations, ...second.invitations].map((item) => item.id)).toEqual(
        historyOrder(invitations),
      );
    });

    it('T036 Edge Cases, FR-022: ровно 50 приглашений → одна страница, nextCursor: null', async () => {
      const { family, admin } = await createFamily(ctx);
      const base = Date.now() - 60 * MINUTE_MS;
      const invitations = await manyInvitations(
        ctx,
        family,
        admin,
        INVITATION_HISTORY_PAGE_SIZE,
        (index) => new Date(base + index * 1000),
      );

      const body = expectHistory(await history(ctx, await sessionCookie(ctx, admin)));

      expect(body.nextCursor).toBeNull();
      expect(body.invitations.map((item) => item.id)).toEqual(historyOrder(invitations));
    });

    it('T036 Edge Cases, FR-022, SC-006: приглашение, выпущенное между запросами страниц, не сдвигает вторую страницу — без пропусков и повторов, нового в ней нет', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const base = Date.now() - 60 * MINUTE_MS;
      const invitations = await manyInvitations(
        ctx,
        family,
        admin,
        INVITATION_HISTORY_PAGE_SIZE + 2,
        (index) => new Date(base + index * 1000),
      );

      const first = expectHistory(await history(ctx, cookie));
      const created = await send(ctx, 'POST', '/api/invitations', undefined, { cookie });
      expect(created.statusCode).toBe(201);
      const newId = created.json<{ id: string }>().id;
      const second = expectHistory(await history(ctx, cookie, first.nextCursor!));

      expect(second.invitations.map((item) => item.id)).not.toContain(newId);
      expect([...first.invitations, ...second.invitations].map((item) => item.id)).toEqual(
        historyOrder(invitations),
      );
      expect(second.nextCursor).toBeNull();
      // Новое приглашение видно после повторного открытия истории.
      expect(expectHistory(await history(ctx, cookie)).invitations[0]?.id).toBe(newId);
    });

    it('T036 FR-022, contracts/api.md «Типы»: равный createdAt — порядок по id убыванию; курсор на границе страницы их не пропускает и не повторяет', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const same = new Date(Date.now() - 30 * MINUTE_MS + 555);
      const invitations = await manyInvitations(
        ctx,
        family,
        admin,
        INVITATION_HISTORY_PAGE_SIZE + 3,
        () => same,
      );

      const pages = await allPages(ctx, cookie);
      const ids = pages.flatMap((page) => page.invitations.map((item) => item.id));

      expect(pages).toHaveLength(2);
      expect(ids).toEqual(historyOrder(invitations));
      expect(new Set(ids).size).toBe(invitations.length);
    });
  });

  describe('курсор (contracts/api.md E-6 «Уточнения», «Примеры ошибок валидации»)', () => {
    function fieldsOf(response: TestResponse) {
      return response.json<ErrorEnvelope>().error.fields;
    }

    it.each([
      ['%%%', '%%%'],
      ['не base64url', 'not a cursor!'],
      ['base64url без разделителя', Buffer.from('2026-01-01T00:00:00.000Z').toString('base64url')],
      [
        'дата без миллисекунд',
        Buffer.from('2026-01-01T00:00:00Z|00000000-0000-4000-8000-000000000000').toString(
          'base64url',
        ),
      ],
      ['id не UUID', Buffer.from('2026-01-01T00:00:00.000Z|42').toString('base64url')],
    ])(
      'T036 E-6: cursor «%s» → 400 VALIDATION_ERROR, fields [{ cursor, invalid_format }]',
      async (_name, cursor) => {
        const { admin } = await createFamily(ctx);

        const response = await history(ctx, await sessionCookie(ctx, admin), cursor);

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(fieldsOf(response)).toEqual([{ path: 'cursor', code: 'invalid_format' }]);
      },
    );

    it('T036 E-6: cursor длиннее 128 символов → 400, fields [{ cursor, too_big }]', async () => {
      const { admin } = await createFamily(ctx);

      const response = await history(ctx, await sessionCookie(ctx, admin), 'A'.repeat(129));

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(fieldsOf(response)).toEqual([{ path: 'cursor', code: 'too_big' }]);
    });

    it('T036 E-6, InvitationHistoryQuery: пустой cursor → 400, fields [{ cursor, too_small }]', async () => {
      const { admin } = await createFamily(ctx);

      const response = await ctx.app.inject({
        method: 'GET',
        url: '/api/invitations?cursor=',
        headers: { cookie: await sessionCookie(ctx, admin) },
      });

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(fieldsOf(response)).toEqual([{ path: 'cursor', code: 'too_small' }]);
    });

    it('T036 E-6: невалидный cursor без сессии → тот же 400, не 401 (схема query до обработчика)', async () => {
      const response = await history(ctx, undefined, '%%%');

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(fieldsOf(response)).toEqual([{ path: 'cursor', code: 'invalid_format' }]);
    });

    it('T036 S-8, D-01, N-SEC-02: курсор из приглашения семьи Б под admin семьи А → 200, только приглашения семьи А раньше курсора, ни одного приглашения семьи Б', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const now = Date.now();
      const olderA = await createInvitation(ctx, a.family, a.admin, {
        createdAt: new Date(now - 10 * MINUTE_MS),
      });
      const newerA = await createInvitation(ctx, a.family, a.admin, {
        createdAt: new Date(now - MINUTE_MS),
      });
      const pivotB = await createInvitation(ctx, b.family, b.admin, {
        createdAt: new Date(now - 5 * MINUTE_MS),
      });
      const olderB = await createInvitation(ctx, b.family, b.admin, {
        createdAt: new Date(now - 20 * MINUTE_MS),
      });
      const cursor = encodeCursor({ createdAt: pivotB.createdAt, id: pivotB.id });

      const response = await history(ctx, await sessionCookie(ctx, a.admin), cursor);
      const body = expectHistory(response);

      expect(body.invitations.map((item) => item.id)).toEqual([olderA.id]);
      expect(body.nextCursor).toBeNull();
      for (const id of [newerA.id, pivotB.id, olderB.id]) {
        expect(response.body).not.toContain(id);
      }
    });
  });

  describe('доступ и изоляция (D-01, FR-032, FR-041)', () => {
    it('T036 D-01, N-SEC-02, AC-9 F1: admin семьи А видит только приглашения семьи А', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const ofA = await createInvitation(ctx, a.family, a.admin);
      const ofB = [
        await createInvitation(ctx, b.family, b.admin),
        await createInvitation(ctx, b.family, b.admin, { state: 'used', usedBy: b.member }),
        await createInvitation(ctx, b.family, b.admin, { state: 'revoked' }),
        await createInvitation(ctx, b.family, b.admin, { state: 'expired' }),
      ];

      const response = await history(ctx, await sessionCookie(ctx, a.admin));
      const body = expectHistory(response);

      expect(body.invitations.map((item) => item.id)).toEqual([ofA.id]);
      for (const invitation of ofB) {
        expect(response.body).not.toContain(invitation.id);
      }
      expect(response.body).not.toContain(b.admin.displayName);
      expect(response.body).not.toContain(b.member.displayName);
    });

    it('T036 N-SEC-02: имя вступившего — только профиль семьи актора (LEFT JOIN profile с фильтром семьи)', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      // Нарушение согласованности: приглашение семьи А указывает на профиль семьи Б.
      const invitation = await createInvitation(ctx, a.family, a.admin, {
        state: 'used',
        usedBy: b.member,
      });

      const response = await history(ctx, await sessionCookie(ctx, a.admin));

      expect(itemOf(expectHistory(response), invitation.id)).toMatchObject({
        status: 'used',
        usedByName: null,
      });
      expect(response.body).not.toContain(b.member.displayName);
    });

    it('T036 FR-032, permissions «Видеть историю приглашений» — member ❌: 403 FORBIDDEN, записей в ответе нет', async () => {
      const { family, admin } = await createFamily(ctx);
      const member = await addMember(ctx, family);
      const invitation = await createInvitation(ctx, family, admin);

      const response = await history(ctx, await sessionCookie(ctx, member));

      expectEnvelope(response, 403, 'FORBIDDEN');
      expect(response.body).not.toContain(invitation.id);
      // Рядом — admin той же семьи получает историю.
      expect(
        expectHistory(await history(ctx, await sessionCookie(ctx, admin))).invitations.map(
          (item) => item.id,
        ),
      ).toEqual([invitation.id]);
    });

    it('T036 FR-017 F1: без сессии → 401 UNAUTHENTICATED', async () => {
      const { family, admin } = await createFamily(ctx);
      const invitation = await createInvitation(ctx, family, admin);

      const response = await history(ctx, undefined);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(response.body).not.toContain(invitation.id);
      // Рядом — с сессией admin запрос даёт историю.
      expect(
        expectHistory(await history(ctx, await sessionCookie(ctx, admin))).invitations,
      ).toHaveLength(1);
    });

    it('T036 contracts/api.md «Уточнения»: HEAD /api/invitations — как GET без тела', async () => {
      const { family, admin } = await createFamily(ctx);
      await createInvitation(ctx, family, admin);
      const cookie = await sessionCookie(ctx, admin);

      const get = await history(ctx, cookie);
      const head = await ctx.app.inject({
        method: 'HEAD',
        url: '/api/invitations',
        headers: { cookie },
      });

      expectHistory(get);
      expect(head.statusCode).toBe(200);
      expect(head.body).toBe('');
      expect(head.headers['content-type']).toBe(get.headers['content-type']);
      expect(head.headers['cache-control']).toBe('no-store');
    });

    it('T036 F1 «Общие правила»: ответ E-6 с Cache-Control: no-store', async () => {
      const { admin } = await createFamily(ctx);

      const response = await history(ctx, await sessionCookie(ctx, admin));

      expectHistory(response);
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('T036 FR-020: чтение истории не меняет данных', async () => {
      const { family, admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      await createInvitation(ctx, family, admin);
      await createInvitation(ctx, family, admin, { state: 'expired' });
      const before = await dbSnapshot(ctx.db);

      expectHistory(await history(ctx, cookie));

      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T036 US5 сценарий 6, FR-027: приглашений нет → 200 { invitations: [], nextCursor: null }', async () => {
      const { admin } = await createFamily(ctx);

      const body = expectHistory(await history(ctx, await sessionCookie(ctx, admin)));

      expect(body).toEqual({ invitations: [], nextCursor: null });
    });
  });
});
