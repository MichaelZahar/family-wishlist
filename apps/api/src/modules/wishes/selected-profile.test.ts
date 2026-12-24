import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import { asc, eq } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wish } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { createWish, resetDb, type TestWish } from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import {
  assertProfileIsolationCoverage,
  createProfileIsolationFixture,
  expectProfileIsolated,
  trackHandledRoutes,
  type ProfileIsolationFixture,
} from '../../test/selected-profile.js';

// F8 T012. Источник: specs/007-child-profiles/tasks.md T012; research.md, R-2, R-3, R-12 (S-2,
// S-3); contracts/api.md, «Выбранный профиль», «Порядок отказов» (W-, L-, EV-); spec.md FR-012,
// FR-013, FR-033; бриф AC-4; docs/permissions.md, «Пул желаний», столбец «Управляющий».
// Управляющий с `X-Profile-Id` ребёнка работает с пулом ребёнка: владелец созданного желания —
// ребёнок, пул управляющего не меняется. Заголовок вне области — `404` (expectProfileIsolated).

const FILE = 'modules/wishes/selected-profile.test.ts';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

type Fixture = ProfileIsolationFixture & {
  childWish: TestWish;
  siblingWish: TestWish;
  managerWish: TestWish;
};

describe('F8 T012 W-1…W-5: пул выбранного профиля (FR-012, FR-013, FR-033)', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
    trackHandledRoutes(ctx.app);
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    try {
      assertProfileIsolationCoverage(FILE);
    } finally {
      await resetDb(ctx.db);
      await ctx.close();
    }
  });

  async function setup(): Promise<Fixture> {
    const fixture = await createProfileIsolationFixture(ctx);
    const { family } = fixture;

    return {
      ...fixture,
      childWish: await createWish(ctx, {
        family,
        profileId: fixture.child.profileId,
        title: 'Желание Р',
      }),
      siblingWish: await createWish(ctx, {
        family,
        profileId: fixture.sibling.profileId,
        title: 'Желание Р2',
      }),
      managerWish: await createWish(ctx, {
        family,
        profileId: fixture.manager.profileId,
        title: 'Желание управляющего',
      }),
    };
  }

  function send(
    fixture: Fixture,
    options: InjectOptions,
    // `null` — запрос без `X-Profile-Id` (`undefined` подставил бы значение по умолчанию).
    profileId: string | null = fixture.child.profileId,
  ) {
    return ctx.app.inject({
      ...options,
      headers: {
        ...options.headers,
        cookie: fixture.managerCookie,
        origin: ctx.config.appUrl,
        ...(profileId === null ? {} : { [SELECTED_PROFILE_HEADER]: profileId }),
      },
    });
  }

  async function wishesOf(profileId: string) {
    return ctx.db
      .select()
      .from(wish)
      .where(eq(wish.ownerProfileId, profileId))
      .orderBy(asc(wish.id));
  }

  describe('управляющий с заголовком ребёнка (permissions.md, «Пул желаний», «Управляющий»)', () => {
    it('F8 T012 FR-013, AC-4: W-2 → 201, owner_profile_id — ребёнок, family_id — семья ребёнка; пул управляющего не изменился', async () => {
      const fixture = await setup();
      const managerBefore = await wishesOf(fixture.manager.profileId);

      const response = await send(fixture, {
        method: 'POST',
        url: '/api/wishes',
        payload: { title: 'Новое желание Р' },
      });

      expect(response.statusCode).toBe(201);
      const { id } = response.json<{ id: string }>();
      const [row] = await ctx.db.select().from(wish).where(eq(wish.id, id));
      expect(row).toMatchObject({
        ownerProfileId: fixture.child.profileId,
        familyId: fixture.family.id,
        title: 'Новое желание Р',
      });
      expect(await wishesOf(fixture.manager.profileId)).toEqual(managerBefore);
    });

    it('F8 T012 FR-012: W-1 → только желания ребёнка; желаний Р2 и управляющего нет', async () => {
      const fixture = await setup();

      const response = await send(fixture, { method: 'GET', url: '/api/wishes' });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ wishes: { id: string }[] }>();
      expect(body.wishes.map(({ id }) => id)).toEqual([fixture.childWish.id]);
      expect(response.body).not.toContain(fixture.siblingWish.id);
      expect(response.body).not.toContain(fixture.managerWish.id);
    });

    it('F8 T012 FR-012: W-3 желания ребёнка → 200', async () => {
      const fixture = await setup();

      const response = await send(fixture, {
        method: 'GET',
        url: `/api/wishes/${fixture.childWish.id}`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ id: fixture.childWish.id, title: 'Желание Р' });
    });

    it('F8 T012 FR-012: W-4 желания ребёнка → 200, строка изменена; пул управляющего не изменился', async () => {
      const fixture = await setup();
      const managerBefore = await wishesOf(fixture.manager.profileId);

      const response = await send(fixture, {
        method: 'PUT',
        url: `/api/wishes/${fixture.childWish.id}`,
        payload: { title: 'Изменено управляющим' },
      });

      expect(response.statusCode).toBe(200);
      const [row] = await ctx.db.select().from(wish).where(eq(wish.id, fixture.childWish.id));
      expect(row).toMatchObject({
        title: 'Изменено управляющим',
        ownerProfileId: fixture.child.profileId,
      });
      expect(await wishesOf(fixture.manager.profileId)).toEqual(managerBefore);
    });

    it('F8 T012 FR-012: W-5 желания ребёнка → 204, deleted_at задан; пул управляющего не изменился', async () => {
      const fixture = await setup();
      const managerBefore = await wishesOf(fixture.manager.profileId);

      const response = await send(fixture, {
        method: 'DELETE',
        url: `/api/wishes/${fixture.childWish.id}`,
      });

      expect(response.statusCode).toBe(204);
      const [row] = await ctx.db.select().from(wish).where(eq(wish.id, fixture.childWish.id));
      expect(row?.deletedAt).not.toBeNull();
      expect(await wishesOf(fixture.manager.profileId)).toEqual(managerBefore);
    });

    it('F8 T012 D-02: W-3 желания управляющего с заголовком ребёнка → 404, тело — только конверт', async () => {
      const fixture = await setup();

      const response = await send(fixture, {
        method: 'GET',
        url: `/api/wishes/${fixture.managerWish.id}`,
      });

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(response.body).not.toContain(fixture.managerWish.title);
    });
  });

  describe('свой профиль (FR-011)', () => {
    it('F8 T012 R-2: заголовок = свой profileId — W-1 свой пул, W-2 создаёт желание управляющего', async () => {
      const fixture = await setup();
      const own = fixture.manager.profileId;

      const list = await send(fixture, { method: 'GET', url: '/api/wishes' }, own);
      expect(list.statusCode).toBe(200);
      expect(list.json<{ wishes: { id: string }[] }>().wishes.map(({ id }) => id)).toEqual([
        fixture.managerWish.id,
      ]);

      const created = await send(
        fixture,
        { method: 'POST', url: '/api/wishes', payload: { title: 'Своё' } },
        own,
      );
      expect(created.statusCode).toBe(201);
      const [row] = await ctx.db
        .select()
        .from(wish)
        .where(eq(wish.id, created.json<{ id: string }>().id));
      expect(row?.ownerProfileId).toBe(own);
    });

    it('F8 T012 FR-011: без заголовка — как F2: W-1 свой пул, W-3 желания ребёнка → 404', async () => {
      const fixture = await setup();

      const list = await send(fixture, { method: 'GET', url: '/api/wishes' }, null);
      expect(list.statusCode).toBe(200);
      expect(list.json<{ wishes: { id: string }[] }>().wishes.map(({ id }) => id)).toEqual([
        fixture.managerWish.id,
      ]);

      const child = await send(
        fixture,
        { method: 'GET', url: `/api/wishes/${fixture.childWish.id}` },
        null,
      );
      expectEnvelope(child, 404, 'NOT_FOUND');
    });
  });

  describe('expectProfileIsolated (FR-033, AC-16; S-2, S-3)', () => {
    function isolate(
      fixture: Fixture,
      route: Parameters<typeof expectProfileIsolated>[0]['route'],
      request: InjectOptions,
      otherProfileRequests: InjectOptions[] = [],
    ) {
      return expectProfileIsolated({
        route,
        app: ctx.app,
        db: ctx.db,
        actorCookie: fixture.managerCookie,
        profiles: fixture.profiles,
        request: { ...request, headers: { origin: ctx.config.appUrl } },
        otherProfileRequests: otherProfileRequests.map((options) => ({
          ...options,
          headers: { origin: ctx.config.appUrl },
        })),
      });
    }

    function byWish(method: InjectOptions['method'], payload?: object) {
      return (target: TestWish): InjectOptions => ({
        method,
        url: `/api/wishes/${target.id}`,
        ...(payload === undefined ? {} : { payload }),
      });
    }

    it('F8 T012 FR-033: W-1 GET /api/wishes', async () => {
      const fixture = await setup();

      const control = await isolate(fixture, 'GET /api/wishes', {
        method: 'GET',
        url: '/api/wishes',
      });

      expect(control.json<{ wishes: { id: string }[] }>().wishes.map(({ id }) => id)).toEqual([
        fixture.childWish.id,
      ]);
    });

    it('F8 T012 FR-033: W-2 POST /api/wishes', async () => {
      const fixture = await setup();

      const control = await isolate(fixture, 'POST /api/wishes', {
        method: 'POST',
        url: '/api/wishes',
        payload: { title: 'Создано в изоляции' },
      });

      expect(control.statusCode).toBe(201);
    });

    it.each([
      ['GET /api/wishes/:wishId', 'GET', undefined],
      ['PUT /api/wishes/:wishId', 'PUT', { title: 'Изменено в изоляции' }],
      ['DELETE /api/wishes/:wishId', 'DELETE', undefined],
    ] as const)('F8 T012 FR-033, S-2: %s', async (route, method, payload) => {
      const fixture = await setup();
      const request = byWish(method, payload);

      await isolate(fixture, route, request(fixture.childWish), [
        request(fixture.siblingWish),
        request(fixture.managerWish),
      ]);
    });
  });

  describe('порядок отказов (contracts/api.md, «Порядок отказов», W-)', () => {
    const INVALID_HEADERS = [
      ['не UUID', () => 'not-a-uuid'],
      ['детский профиль другой семьи', (fixture: Fixture) => fixture.otherFamilyChild.profileId],
    ] as const;

    const ROUTES: readonly (readonly [string, (fixture: Fixture) => InjectOptions])[] = [
      ['W-1', () => ({ method: 'GET', url: '/api/wishes' })],
      [
        'W-2',
        () => ({
          method: 'POST',
          url: '/api/wishes',
          payload: { title: 'Отказ' },
        }),
      ],
      [
        'W-3',
        (fixture: Fixture): InjectOptions => ({
          method: 'GET',
          url: `/api/wishes/${fixture.childWish.id}`,
        }),
      ],
      [
        'W-4',
        (fixture: Fixture): InjectOptions => ({
          method: 'PUT',
          url: `/api/wishes/${fixture.childWish.id}`,
          payload: { title: 'Отказ' },
        }),
      ],
      [
        'W-5',
        (fixture: Fixture): InjectOptions => ({
          method: 'DELETE',
          url: `/api/wishes/${fixture.childWish.id}`,
        }),
      ],
    ] as const;

    describe.each(INVALID_HEADERS)('недопустимый заголовок: %s', (_title, headerOf) => {
      it.each(ROUTES)('F8 T012 R-4: %s без сессии → 401, не 404', async (_route, request) => {
        const fixture = await setup();
        const options = request(fixture);

        const response = await ctx.app.inject({
          ...options,
          headers: { origin: ctx.config.appUrl, [SELECTED_PROFILE_HEADER]: headerOf(fixture) },
        });

        expectEnvelope(response, 401, 'UNAUTHENTICATED');
      });

      it.each(ROUTES.filter(([route]) => route !== 'W-1' && route !== 'W-3'))(
        'F8 T012 R-4: %s без Origin → 403 ORIGIN_NOT_ALLOWED, не 404',
        async (_route, request) => {
          const fixture = await setup();
          const options = request(fixture);

          const response = await ctx.app.inject({
            ...options,
            headers: {
              cookie: fixture.managerCookie,
              [SELECTED_PROFILE_HEADER]: headerOf(fixture),
            },
          });

          expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
        },
      );

      it('F8 T012 R-4: W-2 с невалидным телом → 400 VALIDATION_ERROR, не 404', async () => {
        const fixture = await setup();

        const response = await send(
          fixture,
          { method: 'POST', url: '/api/wishes', payload: { title: '' } },
          headerOf(fixture),
        );

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
      });
    });

    it.each([
      ['W-3', 'GET', undefined],
      ['W-4', 'PUT', { title: 'Отказ' }],
      ['W-5', 'DELETE', undefined],
    ] as const)(
      'F8 T012 R-4: %s с заголовком ребёнка и не-UUID wishId → 404, БД без изменений',
      async (_route, method, payload) => {
        const fixture = await setup();
        const before = await wishesOf(fixture.child.profileId);

        const response = await send(fixture, {
          method,
          url: '/api/wishes/not-a-uuid',
          ...(payload === undefined ? {} : { payload }),
        });

        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(await wishesOf(fixture.child.profileId)).toEqual(before);
      },
    );

    it('F8 T012 R-4: W-3 с заголовком ребёнка и несуществующим wishId → 404', async () => {
      const fixture = await setup();

      expectEnvelope(
        await send(fixture, { method: 'GET', url: `/api/wishes/${UNKNOWN_ID}` }),
        404,
        'NOT_FOUND',
      );
    });
  });
});
