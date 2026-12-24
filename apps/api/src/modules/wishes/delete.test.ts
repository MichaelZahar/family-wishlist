import {
  errorEnvelopeSchema,
  wishPoolResponseSchema,
  type WishPoolResponse,
} from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wish } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createTwoFamilies,
  createWish,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
  type TestWish,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import {
  CHILD_ISOLATION_ACTORS,
  createChildIsolationFixture,
  expectChildIsolated,
  expectSiblingIsolated,
  injectAsManager,
} from '../../test/child-isolation.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';

// F2 T041. Источник: specs/002-wish-pool/tasks.md T041; spec.md US4 (сценарии 1–3), FR-022…FR-025,
// FR-027…FR-030, FR-033, SC-003, SC-007; contracts/api.md W-5, «Общие правила», «Уточнения»;
// research.md R-1 («Член семьи» ❌, «admin» ❌ — здесь, через `expectIsolated`), R-2, R-11, R-12,
// R-18; data-model.md D-09, I-3; AC-5, AC-7, AC-8.
// `assertCan` настоящий: проверка 403 FORBIDDEN — `forbidden.test.ts`.

const FOREIGN_ORIGIN = 'https://evil.example.com';
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const LONG_ID = 'a'.repeat(101);

type SendOptions = {
  cookie?: string;
  // `undefined` — Origin приложения, `null` — без заголовка.
  origin?: string | null;
};

type Family = { family: TestFamily; admin: TestUser; member: TestUser };

describe('F2 T041 W-5 DELETE /api/wishes/:wishId', () => {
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

  function deleteWish(wishId: string, options: SendOptions = {}) {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({ method: 'DELETE', url: `/api/wishes/${wishId}`, headers });
  }

  function deleteRequest(wishId: string) {
    return {
      method: 'DELETE' as const,
      url: `/api/wishes/${wishId}`,
      headers: { origin: ctx.config.appUrl },
    };
  }

  async function row(id: string): Promise<TestWish | undefined> {
    const [found] = await ctx.db.select().from(wish).where(eq(wish.id, id));

    return found;
  }

  async function poolIds(cookie: string): Promise<string[]> {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/wishes',
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<WishPoolResponse>();
    expect(wishPoolResponseSchema.safeParse(body).success).toBe(true);

    return body.wishes.map((item) => item.id);
  }

  async function familyWithMember(): Promise<Family> {
    const { family, admin } = await createFamily(ctx);
    const member = await addMember(ctx, family);

    return { family, admin, member };
  }

  async function ownWish(): Promise<{
    family: TestFamily;
    admin: TestUser;
    target: TestWish;
    cookie: string;
  }> {
    const { family, admin } = await createFamily(ctx);
    const target = await createWish(ctx, {
      family,
      profileId: admin.profileId,
      title: 'Удаляемое',
    });

    return { family, admin, target, cookie: await sessionCookie(ctx, admin) };
  }

  function expectDeleted(response: TestResponse): void {
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  describe('удаление (AC-5, FR-023, D-09)', () => {
    it('F2 T041 AC-5, US4 сценарий 1: владелец удаляет желание → 204 без тела', async () => {
      const { target, cookie } = await ownWish();

      const response = await deleteWish(target.id, { cookie });

      expectDeleted(response);
    });

    it('F2 T041 D-09, FR-023, SC-007, R-11: строка в wish осталась, deleted_at задан; прочие поля прежние', async () => {
      const { target, cookie } = await ownWish();
      const startedAt = Date.now();

      expectDeleted(await deleteWish(target.id, { cookie }));

      const after = await row(target.id);
      expect(after).toBeDefined();
      expect(after?.deletedAt).toBeInstanceOf(Date);
      // Время удаления задаёт сервер в момент запроса; допуск — на расхождение часов процесса и БД.
      expect(after!.deletedAt!.getTime()).toBeGreaterThanOrEqual(startedAt - 5_000);
      expect(after!.deletedAt!.getTime()).toBeLessThanOrEqual(Date.now() + 5_000);
      expect({ ...after, deletedAt: null }).toEqual(target);
    });

    it('F2 T041 FR-024, I-3: после удаления W-1 его не показывает; W-3, W-4 и повторный W-5 → 404; deleted_at не меняется', async () => {
      const { family, admin, target, cookie } = await ownWish();
      const alive = await createWish(ctx, { family, profileId: admin.profileId });
      expect((await poolIds(cookie)).sort()).toEqual([alive.id, target.id].sort());

      expectDeleted(await deleteWish(target.id, { cookie }));
      const deleted = await row(target.id);

      expect(await poolIds(cookie)).toEqual([alive.id]);
      expectNotFound(
        await ctx.app.inject({
          method: 'GET',
          url: `/api/wishes/${target.id}`,
          headers: { cookie },
        }),
      );
      expectNotFound(
        await ctx.app.inject({
          method: 'PUT',
          url: `/api/wishes/${target.id}`,
          headers: { cookie, origin: ctx.config.appUrl },
          payload: { title: 'Восстановить' },
        }),
      );
      expectNotFound(await deleteWish(target.id, { cookie }));
      // ✅ Q-27: восстановления нет; повторное удаление не меняет строку.
      expect(await row(target.id)).toEqual(deleted);
    });

    it('F2 T041 FR-022: удаляется только указанное желание; прочие желания пула на месте', async () => {
      const { family, admin, target, cookie } = await ownWish();
      const other = await createWish(ctx, { family, profileId: admin.profileId });

      expectDeleted(await deleteWish(target.id, { cookie }));

      expect((await row(other.id))?.deletedAt).toBeNull();
    });

    it('F2 T041 «Общие правила» F1: ответ 204 с Cache-Control: no-store', async () => {
      const { target, cookie } = await ownWish();

      const response = await deleteWish(target.id, { cookie });

      expectDeleted(response);
      expect(response.headers['cache-control']).toBe('no-store');
    });
  });

  describe('чужое желание в семье: столбцы «Член семьи» ❌, «admin» ❌ (AC-7, FR-027, R-1)', () => {
    it('F2 T041 AC-7, SC-003, permissions.md «Член семьи» ❌: member удаляет желание admin своей семьи → 404, БД без изменений; admin → 204', async () => {
      const { family, admin, member } = await familyWithMember();
      const target = await createWish(ctx, { family, profileId: admin.profileId });

      const response = await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: await sessionCookie(ctx, member),
        request: deleteRequest(target.id),
      });

      expect(response.body).not.toContain(target.title);
      // Тот же запрос под владельцем проходит: 404 выше вызван чужим пулом, а не отсутствием роута.
      expectDeleted(await deleteWish(target.id, { cookie: await sessionCookie(ctx, admin) }));
    });

    it('F2 T041 AC-7, SC-003, permissions.md «admin» ❌: admin удаляет желание member своей семьи → 404, БД без изменений; member → 204', async () => {
      const { family, admin, member } = await familyWithMember();
      const target = await createWish(ctx, { family, profileId: member.profileId });

      const response = await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: await sessionCookie(ctx, admin),
        request: deleteRequest(target.id),
      });

      expect(response.body).not.toContain(target.title);
      expectDeleted(await deleteWish(target.id, { cookie: await sessionCookie(ctx, member) }));
    });
  });

  describe('изоляция семей (AC-8, FR-028, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
      ['admin', 'admin'],
      ['member', 'member'],
    ] as const)(
      'F2 T041 AC-8, SC-003, N-SEC-02: %s семьи А удаляет желание %s семьи Б → 404, БД без изменений; владелец → 204',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const owner = b[ownerRole];
        const target = await createWish(ctx, { family: b.family, profileId: owner.profileId });

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: deleteRequest(target.id),
        });

        expect(response.body).not.toContain(target.title);
        expectDeleted(await deleteWish(target.id, { cookie: await sessionCookie(ctx, owner) }));
      },
    );
  });

  describe('единый 404 (FR-024, FR-029, R-2)', () => {
    it.each([
      ['несуществующий UUID', UNKNOWN_ID],
      ['wishId не в формате UUID', 'not-a-uuid'],
      ['кавычка и SQL', encodeURIComponent("' OR 1=1 --")],
      ['100 символов', 'a'.repeat(100)],
    ])(
      'F2 T041 FR-029: %s → 404 NOT_FOUND, БД без изменений; своё желание → 204',
      async (_title, rawId) => {
        const { target, cookie } = await ownWish();
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await deleteWish(rawId, { cookie }));
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expectDeleted(await deleteWish(target.id, { cookie }));
      },
    );

    it('F2 T041 FR-029: тела ответов на чужое в семье, чужой семьи, несуществующее, удалённое и не-UUID желание равны', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const ownerInFamily = await createWish(ctx, {
        family: a.family,
        profileId: a.admin.profileId,
      });
      const otherFamily = await createWish(ctx, { family: b.family, profileId: b.admin.profileId });
      const deleted = await createWish(ctx, {
        family: a.family,
        profileId: a.member.profileId,
        deletedAt: new Date(),
      });
      const own = await createWish(ctx, { family: a.family, profileId: a.member.profileId });
      const cookie = await sessionCookie(ctx, a.member);

      const responses = [
        await deleteWish(ownerInFamily.id, { cookie }),
        await deleteWish(otherFamily.id, { cookie }),
        await deleteWish(UNKNOWN_ID, { cookie }),
        await deleteWish(deleted.id, { cookie }),
        await deleteWish('not-a-uuid', { cookie }),
      ];

      for (const response of responses) {
        expectNotFound(response);
      }
      expect(new Set(responses.map((response) => response.body)).size).toBe(1);
      // Контроль: роут W-5 существует.
      expectDeleted(await deleteWish(own.id, { cookie }));
    });
  });

  describe('порядок отказов (R-2, R-12, C19)', () => {
    it('F2 T041 FR-030: без сессии → 401 UNAUTHENTICATED, deleted_at остался NULL; с сессией → 204', async () => {
      const { target, cookie } = await ownWish();
      const before = await dbSnapshot(ctx.db);

      const response = await deleteWish(target.id);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect((await row(target.id))?.deletedAt).toBeNull();
      expectDeleted(await deleteWish(target.id, { cookie }));
    });

    it.each([
      ['не в формате UUID', 'not-a-uuid'],
      ['несуществующий UUID', UNKNOWN_ID],
    ])('F2 T041 C19, R-2: wishId %s без сессии → 401, а не 404', async (_title, rawId) => {
      expectEnvelope(await deleteWish(rawId), 401, 'UNAUTHENTICATED');
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'F2 T041 FR-033, N-SEC-13, R-12: %s → 403 ORIGIN_NOT_ALLOWED, deleted_at остался NULL; тот же запрос с Origin приложения → 204',
      async (_title, origin) => {
        const { target, cookie } = await ownWish();
        const before = await dbSnapshot(ctx.db);

        const response = await deleteWish(target.id, { cookie, origin });

        expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect((await row(target.id))?.deletedAt).toBeNull();

        // Контроль: отказ дан проверкой Origin, а не отсутствием роута.
        expectDeleted(await deleteWish(target.id, { cookie }));
      },
    );

    // contracts/api.md, «Уточнения» W-3…W-5: параметр длиннее `maxParamLength` (100) отклоняет
    // маршрутизатор до обработчика — `400 VALIDATION_ERROR`, `fields: []`.
    it('F2 T041 contracts/api.md W-5: wishId 101 символ → 400 VALIDATION_ERROR с fields: [], без эха параметра; БД без изменений', async () => {
      const { target, cookie } = await ownWish();
      const before = await dbSnapshot(ctx.db);

      const response = await deleteWish(LONG_ID, { cookie });
      const body = response.json<Record<string, unknown>>();

      expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
      expect(response.statusCode).toBe(400);
      expect(body).toEqual({
        error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR', fields: [] },
      });
      expect(response.body).not.toContain(LONG_ID);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      // Контроль: роут W-5 существует.
      expectDeleted(await deleteWish(target.id, { cookie }));
    });
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Пул желаний», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 W-5 DELETE /api/wishes/:wishId: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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

  it.each(CHILD_ISOLATION_ACTORS)(
    'F8 T036 AC-7, FR-032, permissions.md «Пул желаний» «%s» ❌: W-5, желание ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 204',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await createWish(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        title: `Желание Р`,
      });
      const request = {
        method: 'DELETE' as const,
        url: `/api/wishes/${data.id}`,
        headers: { origin: ctx.config.appUrl },
      };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(204);
    },
  );

  it('F8 T036 S-2, FR-033: W-5, управляющий Р и Р2 — желание Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 204', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await createWish(ctx, {
      family: fixture.family,
      profileId: fixture.sibling.profileId,
      title: `Желание Р2`,
    });
    const request = {
      method: 'DELETE' as const,
      url: `/api/wishes/${data.id}`,
      headers: { origin: ctx.config.appUrl },
    };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(204);
  });
});
