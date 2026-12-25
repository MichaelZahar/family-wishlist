import {
  childProfileSchema,
  SELECTED_PROFILE_HEADER,
  type ChildProfile,
  type ChildProfilesResponse,
} from '@family-wishlist/shared';
import { and, eq } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { member, profile, shareLink, wish, wishlistShare } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestChildProfile,
  type TestFamily,
  type TestUser,
  type TestWishlist,
} from '../../test/factories.js';
import { get, nextIp, send, type SendOptions } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import { pauseTransaction, type TxGate } from '../../test/tx-gate.js';

// F8 T049 · CH-4 `PUT /api/family/children/:profileId/manager`. Источник:
// specs/007-child-profiles/contracts/api.md, «Общие правила», CH-4, «Порядок отказов», «Уточнения»,
// «Примеры ошибок валидации», «Изоляция»; research.md R-4, R-6, R-7, R-19 (RK-4); spec.md US6
// (сценарии 1, 2, 7…10), Edge Cases, FR-004, FR-016, FR-021, FR-023, FR-042; бриф AC-3, AC-8, AC-11,
// AC-16; data-model.md D-23, D-25.
//
// Порядок CH-4: `403 ORIGIN_NOT_ALLOWED` → `400` по телу → `401` → `403 FORBIDDEN` → формат
// `:profileId` (`404`) → блокировка семьи → актор перечитан (`401`/`403`) → детский профиль (`404`) →
// управляющий (`404`). Под блокировкой: тот же управляющий — `200` без записи; иначе `UPDATE profile`
// и `DELETE` доступов нового управляющего к вишлистам ребёнка; `share_link` не трогается.
//
// Гонка D-25 (R-7): L-12 прежнего управляющего держит строку ребёнка `FOR NO KEY UPDATE`
// (`lockOwnerProfile`, F14 R-3) — `UPDATE` CH-4 ждёт его фиксации и затем удаляет вставленный доступ;
// CH-4 зафиксирован раньше — `lockOwnerProfile` в L-12 видит нового управляющего и отвечает `404`.
// Данные вымышленные (C14).

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const FOREIGN_ORIGIN = 'https://evil.example.com';
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };

function managerUrl(profileId: string): string {
  return `/api/family/children/${profileId}/manager`;
}

type Setup = {
  family: TestFamily;
  admin: TestUser;
  adminCookie: string;
  // Б — прежний управляющий ребёнка.
  oldManager: TestUser;
  oldCookie: string;
  // В — новый управляющий.
  newManager: TestUser;
  newCookie: string;
  // Г — взрослый без управления, получатель.
  other: TestUser;
  // Р — ребёнок под управлением Б.
  child: TestChildProfile;
  // Детский профиль той же семьи под управлением Г.
  otherChild: TestChildProfile;
  childWishlist: TestWishlist;
  secondChildWishlist: TestWishlist;
};

async function setup(ctx: TestApp): Promise<Setup> {
  const { family, admin } = await createFamily(ctx);
  const oldManager = await addMember(ctx, family, { displayName: 'Борис' });
  const newManager = await addMember(ctx, family, { displayName: 'Вера' });
  const other = await addMember(ctx, family, { displayName: 'Глеб' });
  const child = await createChildProfile(ctx, family, oldManager, 'Маша');
  const otherChild = await createChildProfile(ctx, family, other, 'Петя');
  const childWishlist = await createWishlist(ctx, {
    family,
    profileId: child.profileId,
    title: 'День рождения Маши',
  });
  const secondChildWishlist = await createWishlist(ctx, {
    family,
    profileId: child.profileId,
    title: 'Новый год Маши',
  });

  return {
    family,
    admin,
    adminCookie: await sessionCookie(ctx, admin),
    oldManager,
    oldCookie: await sessionCookie(ctx, oldManager),
    newManager,
    newCookie: await sessionCookie(ctx, newManager),
    other,
    child,
    otherChild,
    childWishlist,
    secondChildWishlist,
  };
}

function changeManager(
  ctx: TestApp,
  childId: string,
  payload: unknown,
  options: SendOptions = {},
): Promise<TestResponse> {
  return send(ctx, 'PUT', managerUrl(childId), payload, options);
}

// Запрос с cookie, `Origin` приложения и — если задан — `X-Profile-Id`.
function asUser(
  ctx: TestApp,
  cookie: string,
  options: InjectOptions,
  profileId?: string,
): Promise<TestResponse> {
  return ctx.app.inject({
    remoteAddress: nextIp(),
    ...options,
    headers: {
      ...options.headers,
      cookie,
      origin: ctx.config.appUrl,
      ...(profileId === undefined ? {} : { [SELECTED_PROFILE_HEADER]: profileId }),
    },
  });
}

// G-1 `GET /api/public/wishlist` гостя: токен — в заголовке, адрес — новый (лимит G-1 на IP).
function guestView(ctx: TestApp, token: string): Promise<TestResponse> {
  return ctx.app.inject({
    method: 'GET',
    url: '/api/public/wishlist',
    headers: { authorization: `Bearer ${token}` },
    remoteAddress: nextIp(),
  });
}

async function managerOf(ctx: TestApp, childId: string): Promise<string | null | undefined> {
  const [row] = await ctx.db
    .select({ managedBy: profile.managedByProfileId })
    .from(profile)
    .where(eq(profile.id, childId));

  return row?.managedBy;
}

async function recipientsOf(ctx: TestApp, wishlistId: string): Promise<string[]> {
  const rows = await ctx.db
    .select({ profileId: wishlistShare.recipientProfileId })
    .from(wishlistShare)
    .where(eq(wishlistShare.wishlistId, wishlistId));

  return rows.map((row) => row.profileId).sort();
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

function expectChanged(response: TestResponse, s: Setup, manager: TestUser): void {
  expect(response.statusCode).toBe(200);
  const body = response.json<ChildProfile>();
  expect(childProfileSchema.safeParse(body).success).toBe(true);
  expect(Object.keys(body).sort()).toEqual(['displayName', 'id', 'manager']);
  expect(body).toEqual({
    id: s.child.profileId,
    displayName: 'Маша',
    manager: { profileId: manager.profileId, displayName: manager.displayName },
  });
}

describe('F8 T049 CH-4 PUT /api/family/children/:profileId/manager', () => {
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

  describe('смена управляющего (FR-023, AC-8, US6 сценарий 1)', () => {
    it('T049 FR-023: admin → 200 ChildProfile с новым управляющим; ключи ровно id, displayName, manager; managed_by_profile_id — В; Cache-Control: no-store', async () => {
      const s = await setup(ctx);

      const response = await changeManager(
        ctx,
        s.child.profileId,
        { managerProfileId: s.newManager.profileId },
        { cookie: s.adminCookie },
      );

      expectChanged(response, s, s.newManager);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(await managerOf(ctx, s.child.profileId)).toBe(s.newManager.profileId);
      // Другой ребёнок семьи не изменён.
      expect(await managerOf(ctx, s.otherChild.profileId)).toBe(s.other.profileId);
    });

    it('T049 AC-8, FR-016, SC-004: следующий запрос прежнего управляющего с заголовком ребёнка (W-1, W-2, L-1) → 404 без повторного входа, желание не создано; новый управляющий с теми же cookie → 200, 201, 200', async () => {
      const s = await setup(ctx);
      const requests: [string, InjectOptions, number][] = [
        ['W-1', { method: 'GET', url: '/api/wishes' }, 200],
        ['W-2', { method: 'POST', url: '/api/wishes', payload: { title: 'Самокат' } }, 201],
        ['L-1', { method: 'GET', url: '/api/wishlists' }, 200],
      ];
      // До смены прежний управляющий ведёт пул ребёнка.
      for (const [name, request, status] of requests) {
        const before = await asUser(ctx, s.oldCookie, request, s.child.profileId);
        expect(before.statusCode, `${name} до CH-4`).toBe(status);
      }
      const wishesBefore = await ctx.db
        .select({ id: wish.id })
        .from(wish)
        .where(eq(wish.ownerProfileId, s.child.profileId));

      expectChanged(
        await changeManager(
          ctx,
          s.child.profileId,
          { managerProfileId: s.newManager.profileId },
          { cookie: s.adminCookie },
        ),
        s,
        s.newManager,
      );

      for (const [name, request] of requests) {
        const response = await asUser(ctx, s.oldCookie, request, s.child.profileId);
        expectStatusEnvelope(response, 404, 'NOT_FOUND');
        expect(response.json<unknown>(), name).toEqual(NOT_FOUND_BODY);
      }
      expect(
        await ctx.db
          .select({ id: wish.id })
          .from(wish)
          .where(eq(wish.ownerProfileId, s.child.profileId)),
      ).toHaveLength(wishesBefore.length);
      // Своя учётная запись прежнего управляющего работает: сессия та же.
      expect(
        (await asUser(ctx, s.oldCookie, { method: 'GET', url: '/api/wishes' })).statusCode,
      ).toBe(200);

      for (const [name, request, status] of requests) {
        const response = await asUser(ctx, s.newCookie, request, s.child.profileId);
        expect(response.statusCode, `${name} нового управляющего`).toBe(status);
      }
    });

    it('T049 FR-008, AC-8: CH-1 после смены — у ребёнка manager = В с текущим именем', async () => {
      const s = await setup(ctx);

      await changeManager(
        ctx,
        s.child.profileId,
        { managerProfileId: s.newManager.profileId },
        { cookie: s.adminCookie },
      );

      for (const cookie of [s.adminCookie, s.oldCookie, s.newCookie]) {
        const list = await get(ctx, '/api/family/children', cookie);
        expect(list.statusCode).toBe(200);
        const found = list
          .json<ChildProfilesResponse>()
          .children.find((row) => row.id === s.child.profileId);
        expect(found?.manager).toEqual({
          profileId: s.newManager.profileId,
          displayName: s.newManager.displayName,
        });
      }
    });

    it('T049 FR-021, D-25, AC-11, US6 сценарий 2: доступы В к обоим вишлистам ребёнка удалены; доступ Г к вишлисту ребёнка, доступы В к вишлистам Б и другого ребёнка не изменены', async () => {
      const s = await setup(ctx);
      const oldManagerWishlist = await createWishlist(ctx, {
        family: s.family,
        profileId: s.oldManager.profileId,
      });
      const otherChildWishlist = await createWishlist(ctx, {
        family: s.family,
        profileId: s.otherChild.profileId,
      });
      for (const [wishlistId, recipient] of [
        [s.childWishlist.id, s.newManager],
        [s.childWishlist.id, s.other],
        [s.secondChildWishlist.id, s.newManager],
        [oldManagerWishlist.id, s.newManager],
        [otherChildWishlist.id, s.newManager],
      ] as const) {
        await shareWishlist(ctx, { family: s.family, wishlistId, profileId: recipient.profileId });
      }
      const untouched = await ctx.db
        .select()
        .from(wishlistShare)
        .where(eq(wishlistShare.recipientProfileId, s.other.profileId));

      expectChanged(
        await changeManager(
          ctx,
          s.child.profileId,
          { managerProfileId: s.newManager.profileId },
          { cookie: s.adminCookie },
        ),
        s,
        s.newManager,
      );

      expect(await recipientsOf(ctx, s.childWishlist.id)).toEqual([s.other.profileId]);
      expect(await recipientsOf(ctx, s.secondChildWishlist.id)).toEqual([]);
      expect(await recipientsOf(ctx, oldManagerWishlist.id)).toEqual([s.newManager.profileId]);
      expect(await recipientsOf(ctx, otherChildWishlist.id)).toEqual([s.newManager.profileId]);
      // Строка доступа Г сохранена как есть, с прежним created_at.
      expect(
        await ctx.db
          .select()
          .from(wishlistShare)
          .where(eq(wishlistShare.recipientProfileId, s.other.profileId)),
      ).toEqual(untouched);
      // Прежний управляющий доступа к вишлистам ребёнка не получает (Edge Cases).
      expect(await recipientsOf(ctx, s.childWishlist.id)).not.toContain(s.oldManager.profileId);
    });

    it('T049 FR-042, US6 сценарий 9: ссылка, выпущенная прежним (L-14), не изменена; L-11 нового — link.active: true; L-15 нового отзывает её → 204; G-1 → 404', async () => {
      const s = await setup(ctx);
      const issued = await asUser(
        ctx,
        s.oldCookie,
        { method: 'POST', url: `/api/wishlists/${s.childWishlist.id}/link` },
        s.child.profileId,
      );
      expect(issued.statusCode).toBe(201);
      const token = new URL(issued.json<{ url: string }>().url).hash.slice(1);
      const linksBefore = await ctx.db.select().from(shareLink);

      expectChanged(
        await changeManager(
          ctx,
          s.child.profileId,
          { managerProfileId: s.newManager.profileId },
          { cookie: s.adminCookie },
        ),
        s,
        s.newManager,
      );

      expect(await ctx.db.select().from(shareLink)).toEqual(linksBefore);

      const access = await asUser(
        ctx,
        s.newCookie,
        { method: 'GET', url: `/api/wishlists/${s.childWishlist.id}/access` },
        s.child.profileId,
      );
      expect(access.statusCode).toBe(200);
      expect(access.json<{ link: { active: boolean } }>().link).toEqual({ active: true });

      const revoked = await asUser(
        ctx,
        s.newCookie,
        { method: 'DELETE', url: `/api/wishlists/${s.childWishlist.id}/link` },
        s.child.profileId,
      );
      expect(revoked.statusCode).toBe(204);
      expectStatusEnvelope(await guestView(ctx, token), 404, 'NOT_FOUND');
    });

    it('T049 RK-4, FR-042, R-19: после CH-4 ссылка, выпущенная прежним управляющим, отвечает G-1 200 до отзыва', async () => {
      const s = await setup(ctx);
      const issued = await asUser(
        ctx,
        s.oldCookie,
        { method: 'POST', url: `/api/wishlists/${s.childWishlist.id}/link` },
        s.child.profileId,
      );
      expect(issued.statusCode).toBe(201);
      const token = new URL(issued.json<{ url: string }>().url).hash.slice(1);

      expectChanged(
        await changeManager(
          ctx,
          s.child.profileId,
          { managerProfileId: s.newManager.profileId },
          { cookie: s.adminCookie },
        ),
        s,
        s.newManager,
      );

      const view = await guestView(ctx, token);
      expect(view.statusCode).toBe(200);
      expect(
        view.json<{ wishlist: { ownerDisplayName: string } }>().wishlist.ownerDisplayName,
      ).toBe('Маша');
    });

    it('T049 Edge Cases, «Уточнения» CH-4: тот же управляющий → 200 ChildProfile без записи; доступы не изменены, БД без изменений', async () => {
      const s = await setup(ctx);
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.childWishlist.id,
        profileId: s.newManager.profileId,
      });
      const before = await dbSnapshot(ctx.db);

      const response = await changeManager(
        ctx,
        s.child.profileId,
        { managerProfileId: s.oldManager.profileId },
        { cookie: s.adminCookie },
      );

      expectChanged(response, s, s.oldManager);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T049 Edge Cases, FR-021, RK-5: admin назначает управляющим себя, будучи получателем вишлиста ребёнка, → 200; его доступ удалён, доступ Г на месте', async () => {
      const s = await setup(ctx);
      for (const recipient of [s.admin, s.other]) {
        await shareWishlist(ctx, {
          family: s.family,
          wishlistId: s.childWishlist.id,
          profileId: recipient.profileId,
        });
      }

      const response = await changeManager(
        ctx,
        s.child.profileId,
        { managerProfileId: s.admin.profileId },
        { cookie: s.adminCookie },
      );

      expectChanged(response, s, s.admin);
      expect(await managerOf(ctx, s.child.profileId)).toBe(s.admin.profileId);
      expect(await recipientsOf(ctx, s.childWishlist.id)).toEqual([s.other.profileId]);
    });
  });

  describe('недопустимый управляющий (FR-004, AC-3, D-23, US6 сценарий 7)', () => {
    const INVALID: { name: string; id: (s: Setup) => Promise<string> }[] = [
      { name: 'детский профиль своей семьи', id: (s) => Promise.resolve(s.otherChild.profileId) },
      {
        name: 'сам ребёнок',
        id: (s) => Promise.resolve(s.child.profileId),
      },
      {
        name: 'взрослый другой семьи',
        id: async () => (await createFamily(ctx)).admin.profileId,
      },
      { name: 'несуществующий UUID', id: () => Promise.resolve(UNKNOWN_ID) },
      {
        name: 'профиль с user_id без строки member семьи (строка удалена напрямую)',
        id: async (s) => {
          await ctx.db.delete(member).where(eq(member.userId, s.newManager.userId));
          return s.newManager.profileId;
        },
      },
    ];

    it.each(INVALID)(
      'T049 FR-004, AC-3: managerProfileId — $name → 404 NOT_FOUND, тело — только конверт, управляющий не изменён, БД без изменений',
      async ({ id }) => {
        const s = await setup(ctx);
        const managerProfileId = await id(s);
        const before = await dbSnapshot(ctx.db);

        const response = await changeManager(
          ctx,
          s.child.profileId,
          { managerProfileId },
          { cookie: s.adminCookie },
        );

        expectStatusEnvelope(response, 404, 'NOT_FOUND');
        expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect(await managerOf(ctx, s.child.profileId)).toBe(s.oldManager.profileId);
        // Контроль: роут есть, `404` — из-за управляющего.
        expectChanged(
          await changeManager(
            ctx,
            s.child.profileId,
            { managerProfileId: s.other.profileId },
            { cookie: s.adminCookie },
          ),
          s,
          s.other,
        );
      },
    );
  });

  describe(':profileId вне области (FR-034, «Уточнения»)', () => {
    it('T049 FR-007, R-4: :profileId — взрослый участник, несуществующий UUID, не-UUID → один и тот же 404, БД без изменений', async () => {
      const s = await setup(ctx);
      // Контроль первым: роут есть, тело допустимо.
      expectChanged(
        await changeManager(
          ctx,
          s.child.profileId,
          { managerProfileId: s.other.profileId },
          { cookie: s.adminCookie },
        ),
        s,
        s.other,
      );

      for (const [name, id] of [
        ['взрослый участник', s.newManager.profileId],
        ['admin', s.admin.profileId],
        ['несуществующий UUID', UNKNOWN_ID],
        ['не UUID', 'not-a-uuid'],
        ['кавычка и SQL', encodeURIComponent("' OR 1=1 --")],
        ['100 символов', 'a'.repeat(100)],
      ] as const) {
        const before = await dbSnapshot(ctx.db);

        const response = await changeManager(
          ctx,
          id,
          { managerProfileId: s.oldManager.profileId },
          { cookie: s.adminCookie },
        );

        expectStatusEnvelope(response, 404, 'NOT_FOUND');
        expect(response.json<unknown>(), name).toEqual(NOT_FOUND_BODY);
        expect(await dbSnapshot(ctx.db), name).toEqual(before);
      }
    });

    it('T049 «Уточнения»: параметр длиннее 100 символов → 400 VALIDATION_ERROR, fields: []', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await changeManager(
        ctx,
        'a'.repeat(101),
        { managerProfileId: s.newManager.profileId },
        { cookie: s.adminCookie },
      );

      expectStatusEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(response.json<{ error: { fields?: unknown } }>().error.fields).toEqual([]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  describe('изоляция семей (N-SEC-02, AC-16, US3 сценарий 3)', () => {
    it('T049 N-SEC-02, AC-16: admin другой семьи на CH-4 ребёнка семьи А (управляющий — его профиль или взрослый А) → 404, БД без изменений; тот же запрос admin А → 200', async () => {
      const s = await setup(ctx);
      const foreign = await createFamily(ctx);
      const foreignCookie = await sessionCookie(ctx, foreign.admin);

      for (const managerProfileId of [foreign.admin.profileId, s.newManager.profileId]) {
        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: foreignCookie,
          request: {
            method: 'PUT',
            url: managerUrl(s.child.profileId),
            headers: { origin: ctx.config.appUrl },
            payload: { managerProfileId },
          },
        });
      }
      expect(await managerOf(ctx, s.child.profileId)).toBe(s.oldManager.profileId);

      expectChanged(
        await changeManager(
          ctx,
          s.child.profileId,
          { managerProfileId: s.newManager.profileId },
          { cookie: s.adminCookie },
        ),
        s,
        s.newManager,
      );
    });

    it('T049 N-SEC-02: admin А на CH-4 детского профиля другой семьи (управляющий — взрослый А или взрослый другой семьи) → 404, БД без изменений; тот же запрос admin другой семьи → 200', async () => {
      const s = await setup(ctx);
      const foreign = await createFamily(ctx);
      const foreignMember = await addMember(ctx, foreign.family, { displayName: 'Чужой' });
      const foreignChild = await createChildProfile(
        ctx,
        foreign.family,
        foreign.admin,
        'Чужой ребёнок',
      );

      for (const managerProfileId of [s.newManager.profileId, foreignMember.profileId]) {
        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: s.adminCookie,
          request: {
            method: 'PUT',
            url: managerUrl(foreignChild.profileId),
            headers: { origin: ctx.config.appUrl },
            payload: { managerProfileId },
          },
        });
      }

      const control = await changeManager(
        ctx,
        foreignChild.profileId,
        { managerProfileId: foreignMember.profileId },
        { cookie: await sessionCookie(ctx, foreign.admin) },
      );
      expect(control.statusCode).toBe(200);
      expect(control.json<ChildProfile>().manager.profileId).toBe(foreignMember.profileId);
    });

    it('T049 AC-16, US3 сценарий 3, C19 (решение владельца 2026-12-22, I2): member другой семьи на CH-4 ребёнка семьи А → 403 FORBIDDEN до поиска, управляющий не изменён, БД без изменений', async () => {
      const s = await setup(ctx);
      const foreign = await createFamily(ctx);
      const foreignMember = await addMember(ctx, foreign.family);
      // Cookie до снимка: вход создаёт строку `session`.
      const foreignMemberCookie = await sessionCookie(ctx, foreignMember);
      const before = await dbSnapshot(ctx.db);

      const response = await changeManager(
        ctx,
        s.child.profileId,
        { managerProfileId: foreignMember.profileId },
        { cookie: foreignMemberCookie },
      );

      expectStatusEnvelope(response, 403, 'FORBIDDEN');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
      });
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  describe('валидация и порядок отказов до блокировки (FR-003, FR-036, FR-037)', () => {
    it('T049 «Примеры ошибок валидации»: { "managerProfileId": 1 } → 400 VALIDATION_ERROR, fields [{ path: managerProfileId, code: invalid_type }], БД без изменений', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await changeManager(
        ctx,
        s.child.profileId,
        { managerProfileId: 1 },
        { cookie: s.adminCookie },
      );

      expectStatusEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(response.json<{ error: { fields?: unknown } }>().error.fields).toEqual([
        { path: 'managerProfileId', code: 'invalid_type' },
      ]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T049 R-4: managerProfileId не UUID → 400 VALIDATION_ERROR, fields [{ managerProfileId, invalid_format }]', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await changeManager(
        ctx,
        s.child.profileId,
        { managerProfileId: 'x' },
        { cookie: s.adminCookie },
      );

      expectStatusEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(response.json<{ error: { fields?: unknown } }>().error.fields).toEqual([
        { path: 'managerProfileId', code: 'invalid_format' },
      ]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T049 «Порядок отказов» CH-4: невалидное тело без сессии → 400, не 401', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await changeManager(ctx, s.child.profileId, {});

      expectStatusEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T049 FR-037: валидное тело без сессии → 401 UNAUTHENTICATED, БД без изменений', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await changeManager(ctx, s.child.profileId, {
        managerProfileId: s.newManager.profileId,
      });

      expectStatusEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it.each([
      ['управляющий ребёнка Б', (s: Setup) => s.oldCookie],
      ['member без управления Г', (s: Setup) => s.newCookie],
    ])(
      'T049 FR-003, US6 сценарий 8, docs/permissions.md «Семья» (member × сменить управляющего ❌): %s → 403 FORBIDDEN, управляющий не изменён, БД без изменений',
      async (_name, cookieOf) => {
        const s = await setup(ctx);
        const before = await dbSnapshot(ctx.db);

        for (const managerProfileId of [
          s.newManager.profileId,
          s.oldManager.profileId,
          UNKNOWN_ID,
        ]) {
          const response = await changeManager(
            ctx,
            s.child.profileId,
            { managerProfileId },
            { cookie: cookieOf(s) },
          );
          expectStatusEnvelope(response, 403, 'FORBIDDEN');
        }
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect(await managerOf(ctx, s.child.profileId)).toBe(s.oldManager.profileId);
      },
    );

    it('T049 FR-036, N-SEC-13: без Origin и с чужим Origin → 403 ORIGIN_NOT_ALLOWED, БД без изменений; с Origin приложения → 200', async () => {
      const s = await setup(ctx);
      const payload = { managerProfileId: s.newManager.profileId };
      const before = await dbSnapshot(ctx.db);

      for (const origin of [null, FOREIGN_ORIGIN]) {
        const response = await changeManager(ctx, s.child.profileId, payload, {
          cookie: s.adminCookie,
          origin,
        });
        expectStatusEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
        expect(await dbSnapshot(ctx.db), String(origin)).toEqual(before);
      }

      expectChanged(
        await changeManager(ctx, s.child.profileId, payload, { cookie: s.adminCookie }),
        s,
        s.newManager,
      );
    });
  });

  // R-6, F7 R-4 шаг 1: admin, снятый с роли или удалённый, пока CH-4 ждёт блокировку семьи, —
  // `403` или `401`, ничего не изменено. Держатель — отдельный клиент `pg` (образец — T021 CH-2).
  describe('актор перечитан под блокировкой семьи (R-6, reloadActor)', () => {
    const LOCK_CASES: {
      name: string;
      change: (holder: pg.Client, s: Setup) => Promise<unknown>;
      status: 401 | 403;
      code: 'UNAUTHENTICATED' | 'FORBIDDEN';
    }[] = [
      {
        name: 'удерживающая транзакция снимает роль admin с актора (E-11) → 403 FORBIDDEN',
        change: (holder, s) =>
          holder.query(
            `UPDATE member SET role = 'member' WHERE user_id = $1 AND organization_id = $2`,
            [s.admin.userId, s.family.id],
          ),
        status: 403,
        code: 'FORBIDDEN',
      },
      {
        name: 'удерживающая транзакция удаляет актора (E-12) → 401 UNAUTHENTICATED',
        change: (holder, s) => holder.query('DELETE FROM "user" WHERE id = $1', [s.admin.userId]),
        status: 401,
        code: 'UNAUTHENTICATED',
      },
    ];

    it.each(LOCK_CASES)(
      'T049 R-6, FR-003: CH-4 admin ждёт блокировку семьи, $name; управляющий не изменён, БД равна снимку после COMMIT',
      async ({ change, status, code }) => {
        const s = await setup(ctx);
        // Второй admin: семья не остаётся без admin после изменения удерживающей транзакции.
        await addMember(ctx, s.family, { role: 'admin' });
        const holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });

        await holder.connect();
        try {
          await holder.query('BEGIN');
          await holder.query('SELECT id FROM organization WHERE id = $1 FOR NO KEY UPDATE', [
            s.family.id,
          ]);

          const pending = changeManager(
            ctx,
            s.child.profileId,
            { managerProfileId: s.newManager.profileId },
            { cookie: s.adminCookie },
          );
          pending.catch(() => undefined);

          await waitUntilBlockedBy(ctx, holder);
          await change(holder, s);
          await holder.query('COMMIT');

          const committed = await dbSnapshot(ctx.db);
          const response = await pending;

          expectStatusEnvelope(response, status, code);
          expect(await dbSnapshot(ctx.db)).toEqual(committed);
          expect(await managerOf(ctx, s.child.profileId)).toBe(s.oldManager.profileId);
        } finally {
          await holder.query('ROLLBACK').catch(() => undefined);
          await holder.end();
        }
      },
      15_000,
    );
  });

  // R-7, D-25: L-12 прежнего управляющего Б с заголовком ребёнка открывает вишлист ребёнка новому
  // управляющему В одновременно с CH-4 на В.
  describe('гонка L-12 и CH-4 (R-7, D-25)', () => {
    let gate: TxGate | undefined;

    afterEach(() => {
      gate?.restore();
      gate = undefined;
    });

    function shareToNew(s: Setup): Promise<TestResponse> {
      return asUser(
        ctx,
        s.oldCookie,
        {
          method: 'POST',
          url: `/api/wishlists/${s.childWishlist.id}/shares`,
          payload: { profileIds: [s.newManager.profileId] },
        },
        s.child.profileId,
      );
    }

    function changeToNew(s: Setup): Promise<TestResponse> {
      return changeManager(
        ctx,
        s.child.profileId,
        { managerProfileId: s.newManager.profileId },
        { cookie: s.adminCookie },
      );
    }

    async function pausedFirst(g: TxGate, pending: Promise<TestResponse>): Promise<void> {
      const first = await Promise.race([
        g.paused.then(() => 'paused' as const),
        pending.then(() => 'finished' as const),
      ]);
      expect(first, 'транзакция не дошла до точки паузы').toBe('paused');
    }

    it('T049 R-7, D-25 (a): L-12 держит строку ребёнка FOR NO KEY UPDATE до COMMIT → CH-4 ждёт; после обоих — 204 и 200, доступа В к вишлисту ребёнка нет, управляющий — В', async () => {
      const s = await setup(ctx);
      // Перед COMMIT L-12: доступ В вставлен, строка ребёнка держится `FOR NO KEY UPDATE`.
      gate = pauseTransaction(ctx.db, { at: 'commit', match: /^insert into "wishlist_share"/i });

      const pendingShare = shareToNew(s);
      let pendingChange: Promise<TestResponse> | undefined;

      try {
        await pausedFirst(gate, pendingShare);

        pendingChange = changeToNew(s);
        await waitUntilBlockedBy(ctx, await gate.client);
        gate.release();

        const [shared, changed] = await Promise.all([pendingShare, pendingChange]);

        expect(shared.statusCode).toBe(204);
        expectChanged(changed, s, s.newManager);
        expect(await recipientsOf(ctx, s.childWishlist.id)).toEqual([]);
        expect(await managerOf(ctx, s.child.profileId)).toBe(s.newManager.profileId);
      } finally {
        gate.release();
        await Promise.allSettled([pendingShare, pendingChange]);
      }
    }, 15_000);

    it('T049 R-7, D-25 (b): CH-4 зафиксирован раньше — CH-4 остановлен перед COMMIT, L-12 Б ждёт строку ребёнка; после COMMIT L-12 → 404, доступ не создан', async () => {
      const s = await setup(ctx);
      // Транзакция CH-4 начинается блокировкой семьи; пауза — перед её COMMIT.
      gate = pauseTransaction(ctx.db, { at: 'commit', match: /"organization"/i });

      const pendingChange = changeToNew(s);
      let pendingShare: Promise<TestResponse> | undefined;

      try {
        await pausedFirst(gate, pendingChange);

        pendingShare = shareToNew(s);
        await waitUntilBlockedBy(ctx, await gate.client);
        gate.release();

        const [changed, shared] = await Promise.all([pendingChange, pendingShare]);

        expectChanged(changed, s, s.newManager);
        expectStatusEnvelope(shared, 404, 'NOT_FOUND');
        expect(await recipientsOf(ctx, s.childWishlist.id)).toEqual([]);
      } finally {
        gate.release();
        await Promise.allSettled([pendingChange, pendingShare]);
      }
    }, 15_000);

    it('T049 R-7, D-25: CH-4 завершён — следующий L-12 прежнего управляющего с заголовком ребёнка на В → 404, доступ не создан', async () => {
      const s = await setup(ctx);

      expectChanged(await changeToNew(s), s, s.newManager);
      const response = await shareToNew(s);

      expectStatusEnvelope(response, 404, 'NOT_FOUND');
      expect(await recipientsOf(ctx, s.childWishlist.id)).toEqual([]);
      expect(
        await ctx.db
          .select()
          .from(wishlistShare)
          .where(
            and(
              eq(wishlistShare.wishlistId, s.childWishlist.id),
              eq(wishlistShare.recipientProfileId, s.newManager.profileId),
            ),
          ),
      ).toEqual([]);
    });
  });
});
