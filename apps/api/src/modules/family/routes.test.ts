import { membersResponseSchema, type Member, type MembersResponse } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { ZWSP } from '../../test/invisible.js';

// T029. Источник: specs/001-auth-family/contracts/api.md, E-4, тип `Member`, «Общие правила»;
// spec.md FR-030 (список участников: имя и роль), FR-017, FR-031; docs/permissions.md, «Семья»,
// строка «Видеть список участников» (N-SEC-01); N-SEC-02, D-01, data-model.md I-5.

const MEMBER_KEYS = ['displayName', 'profileId', 'role'];

function toMember(user: TestUser): Member {
  return { profileId: user.profileId, displayName: user.displayName, role: user.role };
}

function byProfileId(left: Member, right: Member): number {
  return left.profileId.localeCompare(right.profileId);
}

// Порядок участников контракт не задаёт: сравнение без учёта порядка.
function expectMembers(response: TestResponse, users: TestUser[]) {
  expect(response.statusCode).toBe(200);
  expect(membersResponseSchema.safeParse(response.json<unknown>()).success).toBe(true);

  const body = response.json<MembersResponse>();

  // Строгое равенство: у ответа и у каждого участника нет полей сверх контракта.
  expect(Object.keys(body)).toEqual(['members']);
  expect([...body.members].sort(byProfileId)).toEqual(users.map(toMember).sort(byProfileId));

  for (const item of body.members) {
    expect(Object.keys(item).sort()).toEqual(MEMBER_KEYS);
  }
}

describe('T029 E-4 GET /api/family/members', () => {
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
  function getMembers(cookie?: string, url = '/api/family/members') {
    return ctx.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
  }

  describe('список своей семьи (FR-030, permissions.md «Семья»)', () => {
    it('T029 permissions «Видеть список участников» — admin ✅: 200, все участники семьи с profileId, displayName, role', async () => {
      const { family, admin } = await createFamily(ctx, { admin: { displayName: 'Анна' } });
      const first = await addMember(ctx, family, { displayName: 'Борис' });
      const second = await addMember(ctx, family, { displayName: 'Вера' });

      const response = await getMembers(await sessionCookie(ctx, admin));

      expectMembers(response, [admin, first, second]);
    });

    it('T029 permissions «Видеть список участников» — member ✅: 200, тот же список, включая admin и себя', async () => {
      const { family, admin } = await createFamily(ctx, { admin: { displayName: 'Анна' } });
      const first = await addMember(ctx, family, { displayName: 'Борис' });
      const second = await addMember(ctx, family, { displayName: 'Вера' });

      const response = await getMembers(await sessionCookie(ctx, first));

      expectMembers(response, [admin, first, second]);
    });

    it('T029 US1 Independent Test, FR-030: в новой семье один участник — admin', async () => {
      const { admin } = await createFamily(ctx, { admin: { displayName: 'Анна' } });

      const response = await getMembers(await sessionCookie(ctx, admin));

      expectMembers(response, [admin]);
      expect(response.json<MembersResponse>().members).toEqual([
        { profileId: admin.profileId, displayName: 'Анна', role: 'admin' },
      ]);
    });

    it('T029 FR-030: роли в списке — один admin, остальные member; имена — из профилей', async () => {
      const { family, admin } = await createFamily(ctx, { admin: { displayName: 'Анна' } });
      await addMember(ctx, family, { displayName: 'Борис' });
      await addMember(ctx, family, { displayName: 'Вера' });

      const response = await getMembers(await sessionCookie(ctx, admin));

      expect(response.statusCode).toBe(200);

      const { members } = response.json<MembersResponse>();

      expect(members.map((item) => `${item.displayName}:${item.role}`).sort()).toEqual([
        'Анна:admin',
        'Борис:member',
        'Вера:member',
      ]);
    });
  });

  describe('в ответе только поля Member (FR-030, C14)', () => {
    it('T029 E-4: в ответе нет email, userId, id семьи и дат', async () => {
      const { family, admin } = await createFamily(ctx, { admin: { email: 'anna@example.test' } });
      const other = await addMember(ctx, family, { email: 'boris@example.test' });

      const response = await getMembers(await sessionCookie(ctx, admin));

      expectMembers(response, [admin, other]);
      expect(response.body).not.toContain('@');
      expect(response.body).not.toContain('example.test');
      expect(response.body).not.toContain(admin.userId);
      expect(response.body).not.toContain(other.userId);
      expect(response.body).not.toContain(family.id);
      expect(response.body).not.toMatch(/createdAt|created_at|email|userId|user_id|familyId/i);
      // Дат в формате ISO 8601 в ответе нет.
      expect(response.body).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    });
  });

  describe('без сессии → 401 UNAUTHENTICATED (FR-017)', () => {
    it('T029 FR-017: запрос без cookie → 401 UNAUTHENTICATED, участников в ответе нет', async () => {
      const { admin } = await createFamily(ctx);

      const response = await getMembers();

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'UNAUTHENTICATED', message: 'UNAUTHENTICATED' },
      });
      expect(response.body).not.toContain(admin.profileId);
    });

    it('T029 FR-017: мусорное значение cookie сессии → 401, участников в ответе нет', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);
      const name = cookie.slice(0, cookie.indexOf('='));

      const response = await getMembers(`${name}=not-a-session-token`);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(response.body).not.toContain(admin.profileId);
      expect(response.body).not.toContain(admin.displayName);
    });

    it('T029 FR-016, FR-017: после выхода cookie завершённой сессии → 401', async () => {
      const { admin } = await createFamily(ctx);
      const cookie = await sessionCookie(ctx, admin);

      expect((await getMembers(cookie)).statusCode).toBe(200);

      await ctx.app.inject({
        method: 'POST',
        url: '/api/auth/sign-out',
        headers: { origin: ctx.config.appUrl, cookie },
      });

      expectEnvelope(await getMembers(cookie), 401, 'UNAUTHENTICATED');
    });
  });

  describe('граница семьи (FR-031, N-SEC-02, D-01, I-5)', () => {
    type Side = { family: TestFamily; admin: TestUser; member: TestUser };

    function expectNothingFrom(response: TestResponse, other: Side) {
      for (const user of [other.admin, other.member]) {
        expect(response.body).not.toContain(user.profileId);
        expect(response.body).not.toContain(user.userId);
        expect(response.body).not.toContain(user.displayName);
      }
      expect(response.body).not.toContain(other.family.id);
    }

    it.each([
      ['admin семьи A', 'a', 'admin'],
      ['member семьи A', 'a', 'member'],
      ['admin семьи B', 'b', 'admin'],
      ['member семьи B', 'b', 'member'],
    ] as const)(
      'T029 N-SEC-02: %s видит только участников своей семьи, ни одного profileId другой',
      async (_title, side, role) => {
        const families = await createTwoFamilies(ctx);
        const own = families[side];
        const other = families[side === 'a' ? 'b' : 'a'];

        const response = await getMembers(await sessionCookie(ctx, own[role]));

        expectMembers(response, [own.admin, own.member]);
        expectNothingFrom(response, other);
      },
    );

    it.each([
      ['familyId', (b: Side) => `?familyId=${b.family.id}`],
      ['family_id', (b: Side) => `?family_id=${b.family.id}`],
      ['organizationId', (b: Side) => `?organizationId=${b.family.id}`],
      ['profileId', (b: Side) => `?profileId=${b.admin.profileId}`],
    ])(
      'T029 N-SEC-02: параметр запроса %s с идентификатором семьи B не меняет выборку участника семьи A',
      async (_title, query) => {
        const { a, b } = await createTwoFamilies(ctx);

        const response = await getMembers(
          await sessionCookie(ctx, a.member),
          `/api/family/members${query(b)}`,
        );

        expectMembers(response, [a.admin, a.member]);
        expectNothingFrom(response, b);
      },
    );

    it('T029 N-SEC-02: участник, добавленный в семью B, не появляется в списке семьи A', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const cookie = await sessionCookie(ctx, a.admin);
      const added = await addMember(ctx, b.family, { displayName: 'Новый участник B' });

      const response = await getMembers(cookie);

      expectMembers(response, [a.admin, a.member]);
      expect(response.body).not.toContain(added.profileId);
      expect(response.body).not.toContain(added.displayName);
    });
  });

  // F5 T059. Источник: specs/006-wishlist-access/tasks.md T059; spec.md Edge Cases («Строки,
  // сохранённые до F5 с символами FR-043, не меняются»), ✅ Q-63; contracts/api.md, «Невидимые
  // символы» («Ответы отдают сохранённое значение как есть»); research.md R-16
  // (`displayNameValueSchema`).
  describe('F5 T059: имя до F5 из одних символов FR-043 (R-16, ✅ Q-63)', () => {
    it('F5 T059 R-16, ✅ Q-63: участник с именем "U+200B", записанным фабрикой, → E-4 200 с этим значением, не 500', async () => {
      const { family, admin } = await createFamily(ctx);
      const legacy = await addMember(ctx, family, { displayName: ZWSP });

      const response = await getMembers(await sessionCookie(ctx, admin));

      expectMembers(response, [admin, legacy]);
      expect(
        response.json<MembersResponse>().members.find((item) => item.profileId === legacy.profileId)
          ?.displayName,
      ).toBe(ZWSP);
    });
  });
});
