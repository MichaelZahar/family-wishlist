import {
  memberSchema,
  membersResponseSchema,
  type ErrorEnvelope,
  type Member,
  type MembersResponse,
} from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { familyInvitation, profile, user, verification } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  createInvitation,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import {
  acceptInvitation,
  adminProfileIds,
  betterAuthCode,
  changeRole,
  issueResetToken,
  listInvitations,
  listMembers,
  removeMember,
  resetPassword,
  roleOf,
  signIn,
} from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';

// T022 · E-11 `PUT /api/family/members/:profileId/role`. Источник: specs/005-admin-panel/spec.md
// US2 (сценарии 1…6), FR-001…FR-003, FR-017, FR-018, FR-033, FR-038, FR-042, Edge Cases;
// contracts/api.md, «Общие правила», E-11 «Уточнения», «Примеры ошибок валидации», «Изоляция»;
// research.md R-5; бриф AC-1, AC-2, AC-3, AC-12; ревью плана S-1. Снятие роли с единственного admin
// (`409 LAST_ADMIN`) — `last-admin.test.ts` (T027). Данные вымышленные (C14).

const FOREIGN_ORIGIN = 'https://evil.example.com';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const MEMBER_KEYS = Object.keys(memberSchema.shape).sort();

type Family = { family: TestFamily; admin: TestUser; adminCookie: string };

async function family(ctx: TestApp): Promise<Family> {
  const created = await createFamily(ctx);

  return { ...created, adminCookie: await sessionCookie(ctx, created.admin) };
}

function expectMember(response: TestResponse, target: TestUser, role: Member['role']): void {
  expect(response.statusCode).toBe(200);
  expect(memberSchema.safeParse(response.json<unknown>()).success).toBe(true);

  const body = response.json<Member>();

  // Строгий состав `Member` F1: email, идентификаторов аккаунта и семьи нет (FR-037, C14).
  expect(Object.keys(body).sort()).toEqual(MEMBER_KEYS);
  expect(body).toEqual({ profileId: target.profileId, displayName: target.displayName, role });
}

async function rolesInList(ctx: TestApp, cookie: string): Promise<Record<string, string>> {
  const response = await listMembers(ctx, cookie);

  expect(response.statusCode).toBe(200);
  return Object.fromEntries(
    membersResponseSchema
      .parse(response.json<MembersResponse>())
      .members.map((row) => [row.profileId, row.role]),
  );
}

function fieldsOf(response: TestResponse) {
  return response.json<ErrorEnvelope>().error.fields;
}

describe('T022 E-11 PUT /api/family/members/:profileId/role', () => {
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

  describe('смена роли (US2 сценарии 1…3)', () => {
    it('T022 AC-1, FR-001, US2 сценарий 1: admin назначает member admin → 200 Member с role "admin"; E-4 показывает admin', async () => {
      const { family: f, adminCookie } = await family(ctx);
      const target = await addMember(ctx, f);

      expectMember(
        await changeRole(ctx, target.profileId, { role: 'admin' }, { cookie: adminCookie }),
        target,
        'admin',
      );

      expect((await rolesInList(ctx, adminCookie))[target.profileId]).toBe('admin');
      expect(await roleOf(ctx, target)).toBe('admin');
    });

    it('T022 AC-1, FR-003: новая роль действует со следующего запроса — GET /api/invitations с прежней cookie участника → 200 без повторного входа', async () => {
      const { family: f, adminCookie } = await family(ctx);
      const target = await addMember(ctx, f);
      const targetCookie = await sessionCookie(ctx, target);

      expectEnvelope(await listInvitations(ctx, targetCookie), 403, 'FORBIDDEN');
      expectMember(
        await changeRole(ctx, target.profileId, { role: 'admin' }, { cookie: adminCookie }),
        target,
        'admin',
      );

      expect((await listInvitations(ctx, targetCookie)).statusCode).toBe(200);
    });

    it('T022 AC-2, FR-001, US2 сценарий 2: два admin — А снимает роль со второго → 200 role "member"; его следующий GET /api/invitations → 403 FORBIDDEN', async () => {
      const { family: f, adminCookie } = await family(ctx);
      const second = await addMember(ctx, f, { role: 'admin' });
      const secondCookie = await sessionCookie(ctx, second);

      expect((await listInvitations(ctx, secondCookie)).statusCode).toBe(200);
      expectMember(
        await changeRole(ctx, second.profileId, { role: 'member' }, { cookie: adminCookie }),
        second,
        'member',
      );

      expectEnvelope(await listInvitations(ctx, secondCookie), 403, 'FORBIDDEN');
      expect((await rolesInList(ctx, adminCookie))[second.profileId]).toBe('member');
    });

    it('T022 AC-3, US2 сценарий 3: два admin — А снимает роль с себя → 200; следующий GET /api/invitations А → 403', async () => {
      const { family: f, admin, adminCookie } = await family(ctx);
      const second = await addMember(ctx, f, { role: 'admin' });

      expectMember(
        await changeRole(ctx, admin.profileId, { role: 'member' }, { cookie: adminCookie }),
        admin,
        'member',
      );

      expectEnvelope(await listInvitations(ctx, adminCookie), 403, 'FORBIDDEN');
      expect(await adminProfileIds(ctx, f)).toEqual([second.profileId]);
    });

    it.each([
      ['admin → admin', 'admin'],
      ['member → member', 'member'],
    ] as const)(
      'T022 Edge Cases, contracts/api.md E-11 «Уточнения»: повтор роли (%s) → 200 Member, БД без изменений',
      async (_name, role) => {
        const { family: f, adminCookie } = await family(ctx);
        const target = await addMember(ctx, f, { role });
        const before = await dbSnapshot(ctx.db);

        expectMember(
          await changeRole(ctx, target.profileId, { role }, { cookie: adminCookie }),
          target,
          role,
        );
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  });

  describe('приглашение снятого admin (AC-12, FR-017, FR-018)', () => {
    it('T022 AC-12, FR-018, US2 сценарий 4: приглашение, выпущенное admin до снятия с него роли, принимается — новый участник member, used_by — его профиль, created_by — снятый admin', async () => {
      const { family: f, adminCookie } = await family(ctx);
      const second = await addMember(ctx, f, { role: 'admin' });
      const invitation = await createInvitation(ctx, f, second);

      expectMember(
        await changeRole(ctx, second.profileId, { role: 'member' }, { cookie: adminCookie }),
        second,
        'member',
      );

      const accepted = await acceptInvitation(ctx, invitation.token);

      expect(accepted.statusCode).toBe(201);

      const me = accepted.json<{ role: string; profile: { id: string } }>();
      const [row] = await ctx.db
        .select()
        .from(familyInvitation)
        .where(eq(familyInvitation.id, invitation.id));

      expect(me.role).toBe('member');
      expect(row?.usedByProfileId).toBe(me.profile.id);
      expect(row?.createdByProfileId).toBe(second.profileId);
      expect(row?.revokedAt).toBeNull();
    });
  });

  describe('тело запроса (FR-002, I-6)', () => {
    it.each([
      ['{ role: "owner" }', { role: 'owner' }, [{ path: 'role', code: 'invalid_value' }]],
      ['{}', {}, [{ path: 'role', code: 'invalid_type' }]],
    ] as const)(
      'T022 FR-002, contracts/api.md «Примеры ошибок валидации»: тело %s → 400 VALIDATION_ERROR с полями из контракта, БД без изменений',
      async (_name, payload, fields) => {
        const { family: f, adminCookie } = await family(ctx);
        const target = await addMember(ctx, f);
        const before = await dbSnapshot(ctx.db);

        const response = await changeRole(ctx, target.profileId, payload, { cookie: adminCookie });

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(fieldsOf(response)).toEqual(fields);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    it('T022 contracts/api.md «Общие правила», порядок отказов: невалидное тело без сессии → 400, не 401', async () => {
      const { family: f } = await family(ctx);
      const target = await addMember(ctx, f);

      const response = await changeRole(ctx, target.profileId, { role: 'owner' });

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(fieldsOf(response)).toEqual([{ path: 'role', code: 'invalid_value' }]);
    });

    it('T022 I-6, contracts/api.md «Общие правила»: поля familyId и profileId в теле игнорируются — меняется только участник из пути', async () => {
      const { family: f, admin, adminCookie } = await family(ctx);
      const target = await addMember(ctx, f);
      const bystander = await addMember(ctx, f);
      const foreign = await createFamily(ctx);
      const foreignMember = await addMember(ctx, foreign.family);

      expectMember(
        await changeRole(
          ctx,
          target.profileId,
          { role: 'admin', familyId: foreign.family.id, profileId: foreignMember.profileId },
          { cookie: adminCookie },
        ),
        target,
        'admin',
      );

      expect(await roleOf(ctx, target)).toBe('admin');
      expect(await roleOf(ctx, bystander)).toBe('member');
      expect(await roleOf(ctx, foreignMember)).toBe('member');
      expect(await adminProfileIds(ctx, f)).toEqual([admin.profileId, target.profileId].sort());
      expect(await adminProfileIds(ctx, foreign.family)).toEqual([foreign.admin.profileId]);
    });
  });

  describe('изоляция и 404 (FR-033, N-SEC-02, AC-19)', () => {
    it('T022 N-SEC-02, AC-19, US4 сценарий 3: admin семьи Б меняет роль участника семьи А → 404, БД без изменений; тот же запрос admin семьи А → 200', async () => {
      const { family: f, adminCookie } = await family(ctx);
      const target = await addMember(ctx, f);
      const foreign = await createFamily(ctx);

      await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: await sessionCookie(ctx, foreign.admin),
        request: {
          method: 'PUT',
          url: `/api/family/members/${target.profileId}/role`,
          headers: { origin: ctx.config.appUrl },
          payload: { role: 'admin' },
        },
      });

      expectMember(
        await changeRole(ctx, target.profileId, { role: 'admin' }, { cookie: adminCookie }),
        target,
        'admin',
      );
    });

    it('T022 FR-033: детский профиль своей семьи, несуществующий UUID, удалённый участник и не-UUID → один и тот же 404, тело — только конверт, БД без изменений', async () => {
      const { family: f, admin, adminCookie } = await family(ctx);
      // managedBy — участник, которого тест не удаляет: FK без каскада (R-14).
      const child = await createChildProfile(ctx, f, admin);
      const gone = await addMember(ctx, f);

      expect((await removeMember(ctx, gone.profileId, { cookie: adminCookie })).statusCode).toBe(
        204,
      );

      for (const [name, id] of [
        ['детский профиль', child.profileId],
        ['несуществующий UUID', UNKNOWN_ID],
        ['удалённый участник', gone.profileId],
        ['не UUID', 'not-a-uuid'],
        ['кавычка и SQL', encodeURIComponent("' OR 1=1 --")],
        ['100 символов', 'a'.repeat(100)],
      ] as const) {
        const before = await dbSnapshot(ctx.db);
        const response = await changeRole(ctx, id, { role: 'admin' }, { cookie: adminCookie });

        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(response.json<unknown>(), name).toEqual({
          error: { code: 'NOT_FOUND', message: 'NOT_FOUND' },
        });
        expect(await dbSnapshot(ctx.db), name).toEqual(before);
      }
    });

    it('T022 contracts/api.md «Уточнения»: параметр длиннее 100 символов → 400 VALIDATION_ERROR, fields: []', async () => {
      const { adminCookie } = await family(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await changeRole(
        ctx,
        'a'.repeat(101),
        { role: 'admin' },
        { cookie: adminCookie },
      );

      expectEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(fieldsOf(response)).toEqual([]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  describe('права, сессия, Origin (FR-032, FR-038, C19)', () => {
    it('T022 FR-032, permissions «Изменить роль / удалить участника…» — member ❌: смена роли себе и admin → 403 FORBIDDEN, роли не изменены', async () => {
      const { family: f, admin } = await family(ctx);
      const target = await addMember(ctx, f);
      const cookie = await sessionCookie(ctx, target);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(
        await changeRole(ctx, target.profileId, { role: 'admin' }, { cookie }),
        403,
        'FORBIDDEN',
      );
      expectEnvelope(
        await changeRole(ctx, admin.profileId, { role: 'member' }, { cookie }),
        403,
        'FORBIDDEN',
      );
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await roleOf(ctx, target)).toBe('member');
      expect(await roleOf(ctx, admin)).toBe('admin');
    });

    it('T022 US4 сценарий 5: без сессии → 401 UNAUTHENTICATED, БД без изменений', async () => {
      const { family: f } = await family(ctx);
      const target = await addMember(ctx, f);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(
        await changeRole(ctx, target.profileId, { role: 'admin' }),
        401,
        'UNAUTHENTICATED',
      );
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T022 FR-038: без Origin и с чужим Origin → 403 ORIGIN_NOT_ALLOWED, БД без изменений; с Origin приложения → 200', async () => {
      const { family: f, adminCookie } = await family(ctx);
      const target = await addMember(ctx, f);
      const before = await dbSnapshot(ctx.db);

      for (const origin of [null, FOREIGN_ORIGIN]) {
        expectEnvelope(
          await changeRole(
            ctx,
            target.profileId,
            { role: 'admin' },
            { cookie: adminCookie, origin },
          ),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);

      expectMember(
        await changeRole(ctx, target.profileId, { role: 'admin' }, { cookie: adminCookie }),
        target,
        'admin',
      );
    });

    it('T022 contracts/api.md F1 «Общие правила»: ответ 200 — Cache-Control: no-store', async () => {
      const { family: f, adminCookie } = await family(ctx);
      const target = await addMember(ctx, f);

      const response = await changeRole(
        ctx,
        target.profileId,
        { role: 'admin' },
        { cookie: adminCookie },
      );

      expectMember(response, target, 'admin');
      expect(response.headers['cache-control']).toBe('no-store');
    });
  });

  describe('ссылки сброса пароля (FR-042, S-1)', () => {
    it('T022 FR-042, S-1, US2 сценарий 5: снятие роли admin — все ссылки сброса семьи перестают действовать, в том числе выпущенные А; пароли прежние; ссылка другой семьи действует', async () => {
      const { family: f, admin, adminCookie } = await family(ctx);
      const second = await addMember(ctx, f, { role: 'admin' });
      const target = await addMember(ctx, f);
      const other = await addMember(ctx, f);
      const foreign = await createFamily(ctx);
      const foreignMember = await addMember(ctx, foreign.family);

      // Повторный выпуск для того же участника гасит прежнюю ссылку (F1 FR-024): ссылка А —
      // другому участнику, чтобы проверка не совпала с этим правилом.
      const tokens = [
        await issueResetToken(ctx, second, admin),
        await issueResetToken(ctx, second, target),
        await issueResetToken(ctx, admin, other),
      ];
      const foreignToken = await issueResetToken(ctx, foreign.admin, foreignMember);

      expectMember(
        await changeRole(ctx, second.profileId, { role: 'member' }, { cookie: adminCookie }),
        second,
        'member',
      );

      for (const token of tokens) {
        const response = await resetPassword(ctx, token);

        expect(response.statusCode).toBe(400);
        expect(betterAuthCode(response)).toBe('INVALID_TOKEN');
      }
      for (const person of [admin, second, target, other]) {
        expect((await signIn(ctx, person.email, person.password)).statusCode).toBe(200);
      }
      expect((await resetPassword(ctx, foreignToken)).statusCode).toBe(200);
    });

    it('T022 FR-042, US2 сценарий 6: назначение admin, повтор роли и отказы 403, 404, 409 ссылок сброса не трогают; ссылка действует', async () => {
      const { family: f, admin, adminCookie } = await family(ctx);
      const target = await addMember(ctx, f);
      const promoted = await addMember(ctx, f);
      const token = await issueResetToken(ctx, admin, target);
      const links = () => ctx.db.select().from(verification);
      const before = await links();

      expect(before).toHaveLength(1);

      // 409: единственный admin снимает роль с себя.
      expectEnvelope(
        await changeRole(ctx, admin.profileId, { role: 'member' }, { cookie: adminCookie }),
        409,
        'LAST_ADMIN',
      );
      expect(await links()).toEqual(before);

      // 403: member меняет роль.
      expectEnvelope(
        await changeRole(
          ctx,
          admin.profileId,
          { role: 'member' },
          { cookie: await sessionCookie(ctx, target) },
        ),
        403,
        'FORBIDDEN',
      );
      expect(await links()).toEqual(before);

      // 404: несуществующий участник.
      expectEnvelope(
        await changeRole(ctx, UNKNOWN_ID, { role: 'member' }, { cookie: adminCookie }),
        404,
        'NOT_FOUND',
      );
      expect(await links()).toEqual(before);

      // Повтор роли.
      expectMember(
        await changeRole(ctx, admin.profileId, { role: 'admin' }, { cookie: adminCookie }),
        admin,
        'admin',
      );
      expectMember(
        await changeRole(ctx, target.profileId, { role: 'member' }, { cookie: adminCookie }),
        target,
        'member',
      );
      expect(await links()).toEqual(before);

      // member → admin.
      expectMember(
        await changeRole(ctx, promoted.profileId, { role: 'admin' }, { cookie: adminCookie }),
        promoted,
        'admin',
      );
      expect(await links()).toEqual(before);

      expect((await resetPassword(ctx, token)).statusCode).toBe(200);
      expect(await ctx.db.select().from(user).where(eq(user.id, target.userId))).toHaveLength(1);
      expect(
        await ctx.db.select().from(profile).where(eq(profile.id, target.profileId)),
      ).toHaveLength(1);
    });
  });
});
