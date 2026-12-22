import {
  childProfileSchema,
  SELECTED_PROFILE_HEADER,
  type ChildProfile,
  type ChildProfilesResponse,
  type SharedWishlistPage,
  type SharedWishlistsResponse,
} from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { profile } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  createShareLink,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestChildProfile,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { changeRole, get, nextIp, send, type SendOptions } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { RLO } from '../../test/invisible.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';

// F8 T057 · CH-3 `PATCH /api/family/children/:profileId`. Источник:
// specs/007-child-profiles/contracts/api.md, «Общие правила», CH-3, «Права», «Порядок отказов»,
// «Уточнения», «Примеры ошибок валидации», «Изоляция»; research.md R-4, R-8; spec.md US7
// (сценарии 1, 5), Edge Cases, FR-006, FR-029, FR-034; бриф AC-13, AC-18.
//
// Порядок CH-3: `403 ORIGIN_NOT_ALLOWED` → `400` по телу → `401` → `403 FORBIDDEN` → формат
// `:profileId` (`404`) → детский профиль в области (`404`). admin — любой детский профиль семьи;
// member — только под своим управлением (FR-029, FR-034). Без блокировки семьи (R-8). Заголовок
// `X-Profile-Id` не читается (FR-010, S-4). Данные вымышленные (C14).

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const FOREIGN_ORIGIN = 'https://evil.example.com';
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };

function childUrl(profileId: string): string {
  return `/api/family/children/${profileId}`;
}

type Setup = {
  family: TestFamily;
  admin: TestUser;
  adminCookie: string;
  // Б — управляющий «Маши».
  manager: TestUser;
  managerCookie: string;
  // В — member без управления.
  other: TestUser;
  otherCookie: string;
  // «Маша» под управлением Б.
  child: TestChildProfile;
};

async function setup(ctx: TestApp): Promise<Setup> {
  const { family, admin } = await createFamily(ctx);
  const manager = await addMember(ctx, family, { displayName: 'Борис' });
  const other = await addMember(ctx, family, { displayName: 'Вера' });
  const child = await createChildProfile(ctx, family, manager, 'Маша');

  return {
    family,
    admin,
    adminCookie: await sessionCookie(ctx, admin),
    manager,
    managerCookie: await sessionCookie(ctx, manager),
    other,
    otherCookie: await sessionCookie(ctx, other),
    child,
  };
}

function rename(
  ctx: TestApp,
  profileId: string,
  payload: unknown,
  options: SendOptions = {},
): Promise<TestResponse> {
  return send(ctx, 'PATCH', childUrl(profileId), payload, options);
}

// CH-3 с `X-Profile-Id` (S-4).
function renameWithHeader(
  ctx: TestApp,
  profileId: string,
  payload: unknown,
  cookie: string,
  selectedProfileId: string,
): Promise<TestResponse> {
  return ctx.app.inject({
    method: 'PATCH',
    url: childUrl(profileId),
    payload: payload as object,
    remoteAddress: nextIp(),
    headers: { cookie, origin: ctx.config.appUrl, [SELECTED_PROFILE_HEADER]: selectedProfileId },
  });
}

async function nameOf(ctx: TestApp, profileId: string): Promise<string | undefined> {
  const [row] = await ctx.db
    .select({ displayName: profile.displayName })
    .from(profile)
    .where(eq(profile.id, profileId));

  return row?.displayName;
}

// Сначала статус, затем конверт: при `200` падение показывает статус, а не ошибку разбора.
function expectStatusEnvelope(
  response: TestResponse,
  status: number,
  code: Parameters<typeof expectEnvelope>[2],
): void {
  expect(response.statusCode).toBe(status);
  expectEnvelope(response, status, code);
}

function expectNotFound(response: TestResponse, name?: string): void {
  expectStatusEnvelope(response, 404, 'NOT_FOUND');
  expect(response.json<unknown>(), name).toEqual(NOT_FOUND_BODY);
}

function expectRenamed(
  response: TestResponse,
  child: TestChildProfile,
  displayName: string,
  manager: TestUser,
): void {
  expect(response.statusCode).toBe(200);
  const body = response.json<ChildProfile>();
  expect(childProfileSchema.safeParse(body).success).toBe(true);
  expect(Object.keys(body).sort()).toEqual(['displayName', 'id', 'manager']);
  expect(body).toEqual({
    id: child.profileId,
    displayName,
    manager: { profileId: manager.profileId, displayName: manager.displayName },
  });
}

describe('F8 T057 CH-3 PATCH /api/family/children/:profileId', () => {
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

  describe('переименование (FR-029, AC-13, US7 сценарий 1)', () => {
    it('T057 FR-029, AC-13: admin → 200 ChildProfile с новым именем; ключи ровно id, displayName, manager; имя в БД изменено; Cache-Control: no-store', async () => {
      const s = await setup(ctx);

      const response = await rename(
        ctx,
        s.child.profileId,
        { displayName: 'Мария' },
        { cookie: s.adminCookie },
      );

      expectRenamed(response, s.child, 'Мария', s.manager);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(await nameOf(ctx, s.child.profileId)).toBe('Мария');
    });

    it('T057 FR-029, AC-13, US7 сценарий 1: управляющий-member → 200, имя изменено; CH-1 отдаёт новое имя', async () => {
      const s = await setup(ctx);

      const response = await rename(
        ctx,
        s.child.profileId,
        { displayName: 'Мария' },
        { cookie: s.managerCookie },
      );

      expectRenamed(response, s.child, 'Мария', s.manager);
      expect(await nameOf(ctx, s.child.profileId)).toBe('Мария');

      const list = await get(ctx, '/api/family/children', s.adminCookie);
      expect(list.statusCode).toBe(200);
      expect(
        list.json<ChildProfilesResponse>().children.find((row) => row.id === s.child.profileId)
          ?.displayName,
      ).toBe('Мария');
    });

    it('T057 FR-034, US7 сценарий 5, docs/permissions.md «Семья» (member × изменить имя ребёнка без управления → 404): member В без управления → 404, имя не изменено, БД без изменений', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await rename(
        ctx,
        s.child.profileId,
        { displayName: 'Мария' },
        { cookie: s.otherCookie },
      );

      expectNotFound(response);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await nameOf(ctx, s.child.profileId)).toBe('Маша');
    });

    it('T057 Edge Cases, FR-029: управляющий, снятый с роли admin (E-11), переименовывает своего ребёнка → 200; чужого ребёнка → 404', async () => {
      const s = await setup(ctx);
      await addMember(ctx, s.family, { role: 'admin' });
      const own = await createChildProfile(ctx, s.family, s.admin, 'Аня');
      const demoted = await changeRole(
        ctx,
        s.admin.profileId,
        { role: 'member' },
        { cookie: s.adminCookie },
      );
      expect(demoted.statusCode).toBe(200);

      const response = await rename(
        ctx,
        own.profileId,
        { displayName: 'Анна' },
        { cookie: s.adminCookie },
      );

      expectRenamed(response, own, 'Анна', s.admin);
      expect(await nameOf(ctx, own.profileId)).toBe('Анна');

      // Снятый с роли — member: ребёнок Б вне его области.
      const before = await dbSnapshot(ctx.db);
      expectNotFound(
        await rename(ctx, s.child.profileId, { displayName: 'Мария' }, { cookie: s.adminCookie }),
      );
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T057 AC-18, FR-006: "Ма\\u202Eша" → 200, имя "Маша" в ответе и БД', async () => {
      const s = await setup(ctx);
      const other = await createChildProfile(ctx, s.family, s.manager, 'Петя');

      const response = await rename(
        ctx,
        other.profileId,
        { displayName: `Ма${RLO}ша` },
        { cookie: s.adminCookie },
      );

      expectRenamed(response, other, 'Маша', s.manager);
      expect(await nameOf(ctx, other.profileId)).toBe('Маша');
    });

    it('T057 Edge Cases: имена детских профилей не уникальны — переименование в имя другого ребёнка → 200', async () => {
      const s = await setup(ctx);
      const other = await createChildProfile(ctx, s.family, s.manager, 'Петя');

      const response = await rename(
        ctx,
        other.profileId,
        { displayName: 'Маша' },
        { cookie: s.adminCookie },
      );

      expectRenamed(response, other, 'Маша', s.manager);
    });

    it('T057 FR-035: поля тела вне схемы (familyId, userId, managedByProfileId, language) отбрасываются — меняется только имя', async () => {
      const s = await setup(ctx);
      const foreign = await createFamily(ctx);

      const response = await rename(
        ctx,
        s.child.profileId,
        {
          displayName: 'Мария',
          familyId: foreign.family.id,
          userId: s.other.userId,
          managedByProfileId: s.other.profileId,
          managerProfileId: s.other.profileId,
          language: 'en',
        },
        { cookie: s.adminCookie },
      );

      expectRenamed(response, s.child, 'Мария', s.manager);
      const [row] = await ctx.db.select().from(profile).where(eq(profile.id, s.child.profileId));
      expect(row).toMatchObject({
        familyId: s.family.id,
        userId: null,
        managedByProfileId: s.manager.profileId,
        language: null,
        displayName: 'Мария',
      });
    });
  });

  describe('новое имя у получателя и гостя (AC-13, US7 сценарий 1)', () => {
    it('T057 AC-13: после CH-3 следующие SH-1, SH-2 получателя В и G-1 гостя отдают новое ownerDisplayName вишлиста ребёнка', async () => {
      const s = await setup(ctx);
      const childWishlist = await createWishlist(ctx, {
        family: s.family,
        profileId: s.child.profileId,
        title: 'День рождения Маши',
      });
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: childWishlist.id,
        profileId: s.other.profileId,
      });
      const link = await createShareLink(ctx, { family: s.family, wishlistId: childWishlist.id });

      async function ownerNames(): Promise<[string | undefined, string, string]> {
        const list = await get(ctx, '/api/shared-wishlists', s.otherCookie);
        expect(list.statusCode).toBe(200);
        const page = await get(ctx, `/api/shared-wishlists/${childWishlist.id}`, s.otherCookie);
        expect(page.statusCode).toBe(200);
        const guest = await ctx.app.inject({
          method: 'GET',
          url: '/api/public/wishlist',
          headers: { authorization: `Bearer ${link.token}` },
          remoteAddress: nextIp(),
        });
        expect(guest.statusCode).toBe(200);

        return [
          list.json<SharedWishlistsResponse>().wishlists.find((row) => row.id === childWishlist.id)
            ?.ownerDisplayName,
          page.json<SharedWishlistPage>().wishlist.ownerDisplayName,
          guest.json<SharedWishlistPage>().wishlist.ownerDisplayName,
        ];
      }

      expect(await ownerNames()).toEqual(['Маша', 'Маша', 'Маша']);

      expectRenamed(
        await rename(ctx, s.child.profileId, { displayName: 'Мария' }, { cookie: s.adminCookie }),
        s.child,
        'Мария',
        s.manager,
      );

      expect(await ownerNames()).toEqual(['Мария', 'Мария', 'Мария']);
    });
  });

  describe('валидация (FR-006, «Примеры ошибок валидации»)', () => {
    const INVALID: [string, unknown, { path: string; code: string }[]][] = [
      ['{}', {}, [{ path: 'displayName', code: 'invalid_type' }]],
      ['"  "', { displayName: '  ' }, [{ path: 'displayName', code: 'too_small' }]],
      ['81 символ', { displayName: 'я'.repeat(81) }, [{ path: 'displayName', code: 'too_big' }]],
    ];

    it.each(INVALID)(
      'T057 FR-006: тело %s → 400 VALIDATION_ERROR с ровно указанными fields; имя не изменено, БД без изменений',
      async (_name, payload, fields) => {
        const s = await setup(ctx);
        const before = await dbSnapshot(ctx.db);

        const response = await rename(ctx, s.child.profileId, payload, {
          cookie: s.adminCookie,
        });

        expectStatusEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(response.json<{ error: { fields?: unknown } }>().error.fields).toEqual(fields);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect(await nameOf(ctx, s.child.profileId)).toBe('Маша');
      },
    );

    it('T057 FR-006: 80 символов → 200', async () => {
      const s = await setup(ctx);
      const name = 'я'.repeat(80);

      expectRenamed(
        await rename(ctx, s.child.profileId, { displayName: name }, { cookie: s.adminCookie }),
        s.child,
        name,
        s.manager,
      );
    });

    it('T057 «Порядок отказов» CH-3: невалидное тело без сессии → 400, не 401', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await rename(ctx, s.child.profileId, {});

      expectStatusEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  describe(':profileId вне области (FR-007, FR-034, «Уточнения»)', () => {
    it('T057 FR-007, R-4: :profileId — взрослый участник, admin, несуществующий UUID, не-UUID → один и тот же 404; имя взрослого не изменено, БД без изменений', async () => {
      const s = await setup(ctx);
      // Контроль первым: роут есть, тело допустимо.
      expectRenamed(
        await rename(ctx, s.child.profileId, { displayName: 'Мария' }, { cookie: s.adminCookie }),
        s.child,
        'Мария',
        s.manager,
      );

      for (const [name, id] of [
        ['взрослый участник', s.other.profileId],
        ['admin сам', s.admin.profileId],
        ['несуществующий UUID', UNKNOWN_ID],
        ['не UUID', 'not-a-uuid'],
        ['кавычка и SQL', encodeURIComponent("' OR 1=1 --")],
        ['100 символов', 'a'.repeat(100)],
      ] as const) {
        const before = await dbSnapshot(ctx.db);

        const response = await rename(
          ctx,
          id,
          { displayName: 'Новое имя' },
          { cookie: s.adminCookie },
        );

        expectNotFound(response, name);
        expect(await dbSnapshot(ctx.db), name).toEqual(before);
      }
      expect(await nameOf(ctx, s.other.profileId)).toBe('Вера');
      expect(await nameOf(ctx, s.admin.profileId)).toBe(s.admin.displayName);
    });

    it('T057 FR-007: управляющий-member на :profileId взрослого → 404, имя взрослого не изменено', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await rename(
        ctx,
        s.other.profileId,
        { displayName: 'Новое имя' },
        { cookie: s.managerCookie },
      );

      expectNotFound(response);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      // Контроль: свой ребёнок управляющего переименовывается.
      expectRenamed(
        await rename(ctx, s.child.profileId, { displayName: 'Мария' }, { cookie: s.managerCookie }),
        s.child,
        'Мария',
        s.manager,
      );
    });

    it('T057 «Уточнения»: параметр длиннее 100 символов → 400 VALIDATION_ERROR, fields: []', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await rename(
        ctx,
        'a'.repeat(101),
        { displayName: 'Мария' },
        { cookie: s.adminCookie },
      );

      expectStatusEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(response.json<{ error: { fields?: unknown } }>().error.fields).toEqual([]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  describe('изоляция семей (N-SEC-02, «Изоляция»)', () => {
    it('T057 N-SEC-02: admin другой семьи на CH-3 ребёнка семьи А → 404, БД без изменений; тот же запрос admin А → 200', async () => {
      const s = await setup(ctx);
      const foreign = await createFamily(ctx);
      const foreignCookie = await sessionCookie(ctx, foreign.admin);

      await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: foreignCookie,
        request: {
          method: 'PATCH',
          url: childUrl(s.child.profileId),
          headers: { origin: ctx.config.appUrl },
          payload: { displayName: 'Чужое имя' },
        },
      });
      expect(await nameOf(ctx, s.child.profileId)).toBe('Маша');

      expectRenamed(
        await rename(ctx, s.child.profileId, { displayName: 'Мария' }, { cookie: s.adminCookie }),
        s.child,
        'Мария',
        s.manager,
      );
    });

    it('T057 N-SEC-02: admin А на CH-3 детского профиля другой семьи → 404, БД без изменений; тот же запрос admin другой семьи → 200', async () => {
      const s = await setup(ctx);
      const foreign = await createFamily(ctx);
      const foreignChild = await createChildProfile(
        ctx,
        foreign.family,
        foreign.admin,
        'Чужой ребёнок',
      );

      await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: s.adminCookie,
        request: {
          method: 'PATCH',
          url: childUrl(foreignChild.profileId),
          headers: { origin: ctx.config.appUrl },
          payload: { displayName: 'Чужое имя' },
        },
      });
      expect(await nameOf(ctx, foreignChild.profileId)).toBe('Чужой ребёнок');

      expectRenamed(
        await rename(
          ctx,
          foreignChild.profileId,
          { displayName: 'Своё имя' },
          { cookie: await sessionCookie(ctx, foreign.admin) },
        ),
        foreignChild,
        'Своё имя',
        foreign.admin,
      );
    });

    it('T057 N-SEC-02, FR-034, «Изоляция» CH-3: member той же семьи без управления → 404, БД без изменений; тот же запрос admin своей семьи → 200', async () => {
      const s = await setup(ctx);

      await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: s.otherCookie,
        request: {
          method: 'PATCH',
          url: childUrl(s.child.profileId),
          headers: { origin: ctx.config.appUrl },
          payload: { displayName: 'Чужое имя' },
        },
      });
      expect(await nameOf(ctx, s.child.profileId)).toBe('Маша');

      expectRenamed(
        await rename(ctx, s.child.profileId, { displayName: 'Мария' }, { cookie: s.adminCookie }),
        s.child,
        'Мария',
        s.manager,
      );
    });
  });

  describe('сессия и Origin (FR-036, FR-037)', () => {
    it('T057 FR-037: валидное тело без сессии → 401 UNAUTHENTICATED, БД без изменений', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await rename(ctx, s.child.profileId, { displayName: 'Мария' });

      expectStatusEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T057 FR-036, N-SEC-13: без Origin и с чужим Origin → 403 ORIGIN_NOT_ALLOWED, БД без изменений; с Origin приложения → 200', async () => {
      const s = await setup(ctx);
      const payload = { displayName: 'Мария' };
      const before = await dbSnapshot(ctx.db);

      for (const origin of [null, FOREIGN_ORIGIN]) {
        const response = await rename(ctx, s.child.profileId, payload, {
          cookie: s.adminCookie,
          origin,
        });
        expectStatusEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
        expect(await dbSnapshot(ctx.db), String(origin)).toEqual(before);
      }

      expectRenamed(
        await rename(ctx, s.child.profileId, payload, { cookie: s.adminCookie }),
        s.child,
        'Мария',
        s.manager,
      );
    });
  });

  // S-4: заголовок `X-Profile-Id` не меняет область CH-3 (FR-010).
  describe('X-Profile-Id не читается (S-4, FR-010)', () => {
    it('T057 S-4: admin с X-Profile-Id управляемого им ребёнка — CH-3 своего ребёнка и ребёнка Б → 200 как без заголовка; взрослый и ребёнок другой семьи → 404 как без заголовка', async () => {
      const s = await setup(ctx);
      const own = await createChildProfile(ctx, s.family, s.admin, 'Аня');
      const foreign = await createFamily(ctx);
      const foreignChild = await createChildProfile(ctx, foreign.family, foreign.admin, 'Чужой');

      // Свой ребёнок: с заголовком и без — одинаковый 200.
      const withHeader = await renameWithHeader(
        ctx,
        own.profileId,
        { displayName: 'Анна' },
        s.adminCookie,
        own.profileId,
      );
      expectRenamed(withHeader, own, 'Анна', s.admin);
      const withoutHeader = await rename(
        ctx,
        own.profileId,
        { displayName: 'Анна' },
        { cookie: s.adminCookie },
      );
      expect(withoutHeader.statusCode).toBe(200);
      expect(withoutHeader.json<unknown>()).toEqual(withHeader.json<unknown>());

      // Ребёнок Б: admin переименовывает любого ребёнка семьи, заголовок область не сужает.
      expectRenamed(
        await renameWithHeader(
          ctx,
          s.child.profileId,
          { displayName: 'Мария' },
          s.adminCookie,
          own.profileId,
        ),
        s.child,
        'Мария',
        s.manager,
      );

      // Вне области: 404 и с заголовком, и без.
      for (const [name, id] of [
        ['взрослый', s.other.profileId],
        ['ребёнок другой семьи', foreignChild.profileId],
      ] as const) {
        const before = await dbSnapshot(ctx.db);
        expectNotFound(
          await renameWithHeader(ctx, id, { displayName: 'Икс' }, s.adminCookie, own.profileId),
          `${name} с заголовком`,
        );
        expectNotFound(
          await rename(ctx, id, { displayName: 'Икс' }, { cookie: s.adminCookie }),
          `${name} без заголовка`,
        );
        expect(await dbSnapshot(ctx.db), name).toEqual(before);
      }
    });

    it('T057 S-4: member В с X-Profile-Id ребёнка Б (не своего) на CH-3 своего ребёнка → 200; на ребёнка Б → 404 как без заголовка', async () => {
      const s = await setup(ctx);
      const own = await createChildProfile(ctx, s.family, s.other, 'Петя');

      expectRenamed(
        await renameWithHeader(
          ctx,
          own.profileId,
          { displayName: 'Пётр' },
          s.otherCookie,
          s.child.profileId,
        ),
        own,
        'Пётр',
        s.other,
      );

      const before = await dbSnapshot(ctx.db);
      expectNotFound(
        await renameWithHeader(
          ctx,
          s.child.profileId,
          { displayName: 'Мария' },
          s.otherCookie,
          s.child.profileId,
        ),
      );
      expectNotFound(
        await rename(ctx, s.child.profileId, { displayName: 'Мария' }, { cookie: s.otherCookie }),
      );
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await nameOf(ctx, s.child.profileId)).toBe('Маша');
    });
  });
});
