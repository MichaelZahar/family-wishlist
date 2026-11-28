import { type Me, type Member, meSchema, membersResponseSchema } from '@family-wishlist/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { member, session } from '../db/schema/index.js';
import { createTestApp, type TestApp } from '../test/app.js';
import {
  createTwoFamilies,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../test/factories.js';
import { expectEnvelope, type TestResponse } from '../test/http.js';
import { dbSnapshot } from '../test/isolation.js';

// T045. Источник: specs/001-auth-family/tasks.md T045; spec.md US6 (Independent Test), FR-031;
// contracts/api.md E-2, E-4, «Общие правила»; docs/nfr.md N-SEC-02, N-SEC-06; D-01.
// E-2 и E-4 параметра пути не имеют: семья берётся только из актора, поэтому `expectIsolated`
// (ответ 404) к ним неприменим — проверяется, что в ответе нет данных семьи Б.
// Смежные случаи в других файлах: все четыре роли двух семей и параметры запроса E-4 —
// `family/routes.test.ts` (T029); все четыре роли на E-2 — `me/routes.test.ts` (T028);
// чужая активная семья в сессии — `auth/session.test.ts` (T019).

type Side = { family: TestFamily; admin: TestUser; member: TestUser };

describe('T045 US6 изоляция семей на E-2 и E-4', () => {
  let ctx: TestApp;
  let a: Side;
  let b: Side;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    ({ a, b } = await createTwoFamilies(ctx));
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function get(url: string, cookie: string, headers: Record<string, string> = {}) {
    return ctx.app.inject({ method: 'GET', url, headers: { ...headers, cookie } });
  }

  // Ни одного идентификатора, имени и email семьи `other` в теле ответа.
  function expectNothingFrom(response: TestResponse, other: Side) {
    const secrets = [
      other.family.id,
      other.family.name,
      ...[other.admin, other.member].flatMap((user) => [
        user.userId,
        user.profileId,
        user.email,
        user.displayName,
      ]),
    ];

    for (const secret of secrets) {
      expect(response.body).not.toContain(secret);
    }
  }

  function expectOwnMe(response: TestResponse, user: TestUser, family: TestFamily) {
    expect(response.statusCode).toBe(200);
    expect(meSchema.safeParse(response.json<unknown>()).success).toBe(true);
    expect(response.json<Me>()).toEqual({
      user: { id: user.userId, email: user.email },
      profile: { id: user.profileId, displayName: user.displayName, language: user.language },
      family: { id: family.id, name: family.name },
      role: user.role,
    });
  }

  function expectOwnMembers(response: TestResponse, side: Side) {
    const body = response.json<{ members: Member[] }>();

    expect(response.statusCode).toBe(200);
    expect(membersResponseSchema.safeParse(body).success).toBe(true);
    expect(body.members).toHaveLength(2);
    expect(body.members).toEqual(
      expect.arrayContaining(
        [side.admin, side.member].map((user) => ({
          profileId: user.profileId,
          displayName: user.displayName,
          role: user.role,
        })),
      ),
    );
  }

  describe('admin семьи А получает только семью А (FR-031, N-SEC-02, D-01)', () => {
    it('T045 US6 Independent Test, E-2: GET /api/me под admin семьи А — свой Me, данных семьи Б нет', async () => {
      const response = await get('/api/me', await sessionCookie(ctx, a.admin));

      expectOwnMe(response, a.admin, a.family);
      expectNothingFrom(response, b);
    });

    it('T045 US6 Independent Test, E-4: GET /api/family/members под admin семьи А — только участники семьи А', async () => {
      const response = await get('/api/family/members', await sessionCookie(ctx, a.admin));

      expectOwnMembers(response, a);
      expectNothingFrom(response, b);
    });

    it('T045 N-SEC-02: обратное направление — admin семьи Б не получает данных семьи А', async () => {
      const cookie = await sessionCookie(ctx, b.admin);
      const me = await get('/api/me', cookie);
      const members = await get('/api/family/members', cookie);

      expectOwnMe(me, b.admin, b.family);
      expectOwnMembers(members, b);
      expectNothingFrom(me, a);
      expectNothingFrom(members, a);
    });

    it.each([
      ['E-2', '/api/me'],
      ['E-4', '/api/family/members'],
    ])(
      'T045 N-SEC-02, %s: идентификаторы семьи Б в query-строке и заголовках выборку не меняют',
      async (_id, url) => {
        const cookie = await sessionCookie(ctx, a.admin);
        const query = new URLSearchParams({
          familyId: b.family.id,
          organizationId: b.family.id,
          activeOrganizationId: b.family.id,
          profileId: b.admin.profileId,
          userId: b.admin.userId,
        });

        const response = await get(`${url}?${query.toString()}`, cookie, {
          'x-family-id': b.family.id,
          'x-organization-id': b.family.id,
          'x-user-id': b.admin.userId,
        });

        expect(response.statusCode).toBe(200);
        expectNothingFrom(response, b);
        if (url === '/api/me') expectOwnMe(response, a.admin, a.family);
        else expectOwnMembers(response, a);
      },
    );

    it('T045 N-SEC-02: сессии обеих семей открыты одновременно — ответы не смешиваются', async () => {
      const cookieA = await sessionCookie(ctx, a.admin);
      const cookieB = await sessionCookie(ctx, b.admin);

      const [meA, meB, membersA, membersB] = await Promise.all([
        get('/api/me', cookieA),
        get('/api/me', cookieB),
        get('/api/family/members', cookieA),
        get('/api/family/members', cookieB),
      ]);

      expectOwnMe(meA, a.admin, a.family);
      expectOwnMe(meB, b.admin, b.family);
      expectOwnMembers(membersA, a);
      expectOwnMembers(membersB, b);
      expectNothingFrom(meA, b);
      expectNothingFrom(membersA, b);
      expectNothingFrom(meB, a);
      expectNothingFrom(membersB, a);
    });

    it('T045 FR-031: чтение E-2 и E-4 под admin семьи А не меняет БД', async () => {
      const cookie = await sessionCookie(ctx, a.admin);
      const before = await dbSnapshot(ctx.db);

      await get('/api/me', cookie);
      await get('/api/family/members', cookie);

      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  // Участие удаляется строкой `member`: роута исключения из семьи в F1 нет (F7), фабрики тоже.
  describe('участие удалено из БД → 401 сразу (N-SEC-06, FR-017)', () => {
    async function removeMembership(user: TestUser, family: TestFamily) {
      const deleted = await ctx.db
        .delete(member)
        .where(and(eq(member.userId, user.userId), eq(member.organizationId, family.id)))
        .returning({ id: member.id });

      expect(deleted).toHaveLength(1);
    }

    it.each([
      ['E-2', '/api/me'],
      ['E-4', '/api/family/members'],
    ])(
      'T045 N-SEC-06, %s: сессия открыта до удаления участия — следующий запрос → 401 UNAUTHENTICATED',
      async (_id, url) => {
        const cookie = await sessionCookie(ctx, a.member);

        expect((await get(url, cookie)).statusCode).toBe(200);

        await removeMembership(a.member, a.family);
        const response = await get(url, cookie);

        expectEnvelope(response, 401, 'UNAUTHENTICATED');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'UNAUTHENTICATED', message: 'UNAUTHENTICATED' },
        });
        expect(response.body).not.toContain(a.family.id);
        expect(response.body).not.toContain(a.admin.profileId);
      },
    );

    it('T045 N-SEC-06: сессия действует, отказ вызван именно отсутствием участия', async () => {
      const cookie = await sessionCookie(ctx, a.member);

      await removeMembership(a.member, a.family);

      const rows = await ctx.db.select().from(session).where(eq(session.userId, a.member.userId));

      expect(rows).toHaveLength(1);
      expect(rows[0]!.expiresAt.getTime()).toBeGreaterThan(Date.now());
      expectEnvelope(await get('/api/me', cookie), 401, 'UNAUTHENTICATED');
      expectEnvelope(await get('/api/family/members', cookie), 401, 'UNAUTHENTICATED');
    });

    it('T045 N-SEC-06: удалённый участник исчезает из списка E-4 остальных; их доступ не затронут', async () => {
      await removeMembership(a.member, a.family);

      const response = await get('/api/family/members', await sessionCookie(ctx, a.admin));
      const body = response.json<{ members: Member[] }>();

      expect(response.statusCode).toBe(200);
      expect(body.members.map(({ profileId }) => profileId)).toEqual([a.admin.profileId]);
      expectOwnMe(await get('/api/me', await sessionCookie(ctx, b.member)), b.member, b.family);
    });

    it('T045 N-SEC-02, N-SEC-06: удаление участия admin семьи А не даёт ему семью Б', async () => {
      const cookie = await sessionCookie(ctx, a.admin);

      await removeMembership(a.admin, a.family);

      for (const url of ['/api/me', '/api/family/members']) {
        const response = await get(url, cookie);

        expectEnvelope(response, 401, 'UNAUTHENTICATED');
        expectNothingFrom(response, b);
      }
    });
  });
});
