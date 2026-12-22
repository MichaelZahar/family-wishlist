import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { organization } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createInvitation,
  resetDb,
  sessionCookie,
  type TestUser,
} from '../../test/factories.js';
import { changeRole, removeMember, roleOf, send } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { encodeCursor } from '../wishes/cursor.js';

// T032 · права E-11, E-12 для member. Источник: specs/005-admin-panel/spec.md US4 (сценарии 1, 2),
// FR-032; contracts/api.md, «Общие правила» (C19: права до формата параметра и до поиска; порядок
// отказов — тело раньше прав); docs/permissions.md, «Семья»; бриф AC-18. `authz` не подменяется:
// member — настоящий участник с сессией и `Origin` приложения. Данные вымышленные (C14).

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const NOT_UUID = 'not-a-uuid';

type Fixture = {
  member: TestUser;
  memberCookie: string;
  admin: TestUser;
  otherMember: TestUser;
  foreignMember: TestUser;
};

async function fixture(ctx: TestApp): Promise<Fixture> {
  const { family, admin } = await createFamily(ctx);
  const member = await addMember(ctx, family);
  const otherMember = await addMember(ctx, family);
  const foreign = await createFamily(ctx);
  const foreignMember = await addMember(ctx, foreign.family);

  return {
    member,
    memberCookie: await sessionCookie(ctx, member),
    admin,
    otherMember,
    foreignMember,
  };
}

// Цели запроса member: свой профиль, admin семьи, другой member, несуществующий UUID, не-UUID,
// участник другой семьи. Для всех — один и тот же `403 FORBIDDEN`.
const TARGETS: { name: string; id: (f: Fixture) => string }[] = [
  { name: 'свой профиль', id: (f) => f.member.profileId },
  { name: 'admin семьи', id: (f) => f.admin.profileId },
  { name: 'другой member семьи', id: (f) => f.otherMember.profileId },
  { name: 'несуществующий UUID', id: () => UNKNOWN_ID },
  { name: 'не UUID', id: () => NOT_UUID },
  { name: 'участник другой семьи', id: (f) => f.foreignMember.profileId },
];

const ROUTES: {
  route: string;
  send: (ctx: TestApp, profileId: string, cookie: string) => Promise<TestResponse>;
}[] = [
  {
    route: 'E-11 PUT /api/family/members/:profileId/role { role: "admin" }',
    send: (ctx, profileId, cookie) => changeRole(ctx, profileId, { role: 'admin' }, { cookie }),
  },
  {
    route: 'E-12 DELETE /api/family/members/:profileId',
    send: (ctx, profileId, cookie) => removeMember(ctx, profileId, { cookie }),
  },
];

const CASES = ROUTES.flatMap(({ route, send }) =>
  TARGETS.map(({ name, id }) => ({ route, send, name, id })),
);

describe('T032 US4: member не меняет роли и не удаляет участников (E-11, E-12)', () => {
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

  it.each(CASES)(
    'T032 FR-032, C19, AC-18, US4 сценарии 1, 2: $route — member к цели «$name» → 403 FORBIDDEN, не 404; БД без изменений',
    async ({ send, id }) => {
      const f = await fixture(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await send(ctx, id(f), f.memberCookie);

      expectEnvelope(response, 403, 'FORBIDDEN');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
      });
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    },
  );

  it('T032 FR-032: после всех отказов роли member, admin и другого member прежние', async () => {
    const f = await fixture(ctx);

    for (const { send, id } of CASES) {
      expectEnvelope(await send(ctx, id(f), f.memberCookie), 403, 'FORBIDDEN');
    }

    expect(await roleOf(ctx, f.member)).toBe('member');
    expect(await roleOf(ctx, f.admin)).toBe('admin');
    expect(await roleOf(ctx, f.otherMember)).toBe('member');
    expect(await roleOf(ctx, f.foreignMember)).toBe('member');
  });

  it('T032 contracts/api.md «Общие правила», порядок отказов: невалидное тело E-11 от member → 400, не 403', async () => {
    const f = await fixture(ctx);
    const before = await dbSnapshot(ctx.db);

    const response = await changeRole(
      ctx,
      f.admin.profileId,
      { role: 'owner' },
      { cookie: f.memberCookie },
    );

    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  });
});

// T038 · E-6 история приглашений для member (C19, FR-032; AC-18; docs/permissions.md, «Семья»,
// «Видеть историю приглашений»): `403` и без курсора, и с валидным курсором — права раньше выборки.
// Реализация прав E-6 есть с F1: падение подтверждается временной поломкой `backend-dev` (P-10).
// T047 · E-13 `PATCH /api/family` для member (C19, FR-032; AC-18; «Переименовать семью»): `403`,
// БД без изменений; невалидное тело — `400` (тело проверяется раньше прав).
describe('T038, T047 US4: member не видит историю приглашений и не переименовывает семью (E-6, E-13)', () => {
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

  async function memberOfFamily() {
    const { family, admin } = await createFamily(ctx, { familyName: 'Семья Прежняя' });
    const member = await addMember(ctx, family);
    const invitation = await createInvitation(ctx, family, admin);

    return { family, admin, invitation, memberCookie: await sessionCookie(ctx, member) };
  }

  it.each([
    ['без курсора', () => undefined],
    [
      'с валидным курсором',
      (invitation: { createdAt: Date; id: string }) =>
        encodeCursor({ createdAt: invitation.createdAt, id: invitation.id }),
    ],
  ] as const)(
    'T038 FR-032, C19, AC-18: member — GET /api/invitations %s → 403 FORBIDDEN, записей истории в ответе нет',
    async (_name, cursorOf) => {
      const { invitation, memberCookie } = await memberOfFamily();
      const cursor = cursorOf(invitation);
      const url = cursor
        ? `/api/invitations?${new URLSearchParams({ cursor }).toString()}`
        : '/api/invitations';
      const before = await dbSnapshot(ctx.db);

      const response = await ctx.app.inject({
        method: 'GET',
        url,
        headers: { cookie: memberCookie },
      });

      expectEnvelope(response, 403, 'FORBIDDEN');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
      });
      expect(response.body).not.toContain(invitation.id);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    },
  );

  it('T047 FR-032, C19, AC-18: member — PATCH /api/family с валидным телом → 403 FORBIDDEN, название не изменено, БД без изменений', async () => {
    const { family, memberCookie } = await memberOfFamily();
    const before = await dbSnapshot(ctx.db);

    const response = await send(
      ctx,
      'PATCH',
      '/api/family',
      { name: 'Семья Member' },
      { cookie: memberCookie },
    );

    expectEnvelope(response, 403, 'FORBIDDEN');
    expect(response.json<unknown>()).toEqual({
      error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
    });
    expect(await dbSnapshot(ctx.db)).toEqual(before);
    const [row] = await ctx.db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, family.id));
    expect(row?.name).toBe('Семья Прежняя');
  });

  it('T047 contracts/api.md «Общие правила», порядок отказов: невалидное тело PATCH /api/family от member → 400 VALIDATION_ERROR, не 403', async () => {
    const { memberCookie } = await memberOfFamily();
    const before = await dbSnapshot(ctx.db);

    const response = await send(
      ctx,
      'PATCH',
      '/api/family',
      { name: '   ' },
      { cookie: memberCookie },
    );

    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  });
});
