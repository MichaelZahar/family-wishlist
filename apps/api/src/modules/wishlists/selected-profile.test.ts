import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import { asc, eq, inArray } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wishlist, wishlistItem } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addToWishlist,
  createEvent,
  createWish,
  createWishlist,
  resetDb,
  type TestEvent,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import {
  assertProfileIsolationCoverage,
  createProfileIsolationFixture,
  expectProfileIsolated,
  trackHandledRoutes,
  type ProfileIsolationFixture,
  type ProfileScopedRoute,
} from '../../test/selected-profile.js';

// F8 T013. Источник: specs/007-child-profiles/tasks.md T013; research.md, R-2, R-3, R-12 (S-2,
// S-3); contracts/api.md, «Выбранный профиль», «Изоляция», «Порядок отказов» (L-); spec.md
// FR-012, FR-013, FR-014, FR-033; docs/permissions.md, «Вишлисты», столбец «Управляющий».
// Управляющий с `X-Profile-Id` ребёнка работает с вишлистами ребёнка: владелец созданного вишлиста —
// ребёнок, вишлисты управляющего не меняются. Желание и событие другого профиля — `404` (FR-014).

const FILE = 'modules/wishlists/selected-profile.test.ts';

type ProfileData = { wishlist: TestWishlist; wish: TestWish; event: TestEvent };

type Fixture = ProfileIsolationFixture & {
  childData: ProfileData;
  // Желание ребёнка вне вишлиста — для L-7.
  childLooseWish: TestWish;
  siblingData: ProfileData;
  managerData: ProfileData;
};

describe('F8 T013 L-1…L-10: вишлисты выбранного профиля (FR-012, FR-013, FR-033)', () => {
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

  async function profileData(
    fixture: ProfileIsolationFixture,
    profileId: string,
    name: string,
  ): Promise<ProfileData> {
    const { family } = fixture;
    const list = await createWishlist(ctx, { family, profileId, title: `Вишлист ${name}` });
    const item = await createWish(ctx, { family, profileId, title: `Желание ${name}` });
    const event = await createEvent(ctx, { family, profileId, title: `Событие ${name}` });

    await addToWishlist(ctx, { wishlistId: list.id, wishId: item.id, familyId: family.id });

    return { wishlist: list, wish: item, event };
  }

  async function setup(): Promise<Fixture> {
    const fixture = await createProfileIsolationFixture(ctx);

    return {
      ...fixture,
      childData: await profileData(fixture, fixture.child.profileId, 'Р'),
      childLooseWish: await createWish(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        title: 'Желание Р вне вишлиста',
      }),
      siblingData: await profileData(fixture, fixture.sibling.profileId, 'Р2'),
      managerData: await profileData(fixture, fixture.manager.profileId, 'управляющего'),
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

  // Вишлисты управляющего и их состав: не меняются от действий в профиле ребёнка.
  async function managerState(fixture: Fixture) {
    const lists = await ctx.db
      .select()
      .from(wishlist)
      .where(eq(wishlist.ownerProfileId, fixture.manager.profileId))
      .orderBy(asc(wishlist.id));
    const items =
      lists.length === 0
        ? []
        : await ctx.db
            .select()
            .from(wishlistItem)
            .where(
              inArray(
                wishlistItem.wishlistId,
                lists.map(({ id }) => id),
              ),
            )
            .orderBy(asc(wishlistItem.wishId));

    return { lists, items };
  }

  describe('управляющий с заголовком ребёнка (permissions.md, «Вишлисты», «Управляющий»)', () => {
    it('F8 T013 FR-013: L-2 → 201, owner_profile_id — ребёнок; с eventId события ребёнка → 201; вишлисты управляющего не изменились', async () => {
      const fixture = await setup();
      const before = await managerState(fixture);

      const plain = await send(fixture, {
        method: 'POST',
        url: '/api/wishlists',
        payload: { title: 'Новый вишлист Р' },
      });
      const withEvent = await send(fixture, {
        method: 'POST',
        url: '/api/wishlists',
        payload: { title: 'Вишлист Р к событию', eventId: fixture.childData.event.id },
      });

      expect(plain.statusCode).toBe(201);
      expect(withEvent.statusCode).toBe(201);
      for (const response of [plain, withEvent]) {
        const [row] = await ctx.db
          .select()
          .from(wishlist)
          .where(eq(wishlist.id, response.json<{ id: string }>().id));
        expect(row).toMatchObject({
          ownerProfileId: fixture.child.profileId,
          familyId: fixture.family.id,
        });
      }
      expect(await managerState(fixture)).toEqual(before);
    });

    it('F9 T021 FR-026, FR-044: L-17 → только архив ребёнка; без заголовка → архив управляющего', async () => {
      const fixture = await setup();
      const archived = (profileId: string) =>
        createWishlist(ctx, {
          family: fixture.family,
          profileId,
          archived: { eventTitle: 'Именины', eventDate: '2026-03-15' },
        });
      const child = await archived(fixture.child.profileId);
      await archived(fixture.sibling.profileId);
      const manager = await archived(fixture.manager.profileId);
      const request = { method: 'GET', url: '/api/wishlists/archive' } as const;
      const ids = (response: Awaited<ReturnType<typeof send>>) => {
        expect(response.statusCode).toBe(200);
        return response.json<{ wishlists: { id: string }[] }>().wishlists.map(({ id }) => id);
      };

      expect(ids(await send(fixture, request))).toEqual([child.id]);
      expect(ids(await send(fixture, request, null))).toEqual([manager.id]);
    });

    it('F8 T013 FR-012: L-1 → только вишлисты ребёнка', async () => {
      const fixture = await setup();

      const response = await send(fixture, { method: 'GET', url: '/api/wishlists' });

      expect(response.statusCode).toBe(200);
      expect(
        response.json<{ wishlists: { id: string }[] }>().wishlists.map(({ id }) => id),
      ).toEqual([fixture.childData.wishlist.id]);
    });

    it('F8 T013 FR-012: L-3 вишлиста ребёнка → 200', async () => {
      const fixture = await setup();

      const response = await send(fixture, {
        method: 'GET',
        url: `/api/wishlists/${fixture.childData.wishlist.id}`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ id: fixture.childData.wishlist.id });
    });

    it('F8 T013 FR-012: L-4 вишлиста ребёнка → 200, название изменено; вишлисты управляющего не изменились', async () => {
      const fixture = await setup();
      const before = await managerState(fixture);

      const response = await send(fixture, {
        method: 'PUT',
        url: `/api/wishlists/${fixture.childData.wishlist.id}`,
        payload: { title: 'Изменено управляющим', eventId: fixture.childData.event.id },
      });

      expect(response.statusCode).toBe(200);
      const [row] = await ctx.db
        .select()
        .from(wishlist)
        .where(eq(wishlist.id, fixture.childData.wishlist.id));
      expect(row).toMatchObject({
        title: 'Изменено управляющим',
        eventId: fixture.childData.event.id,
        ownerProfileId: fixture.child.profileId,
      });
      expect(await managerState(fixture)).toEqual(before);
    });

    it('F8 T013 FR-012: L-5 вишлиста ребёнка → 204, вишлиста нет; вишлисты управляющего не изменились', async () => {
      const fixture = await setup();
      const before = await managerState(fixture);

      const response = await send(fixture, {
        method: 'DELETE',
        url: `/api/wishlists/${fixture.childData.wishlist.id}`,
      });

      expect(response.statusCode).toBe(204);
      expect(
        await ctx.db.select().from(wishlist).where(eq(wishlist.id, fixture.childData.wishlist.id)),
      ).toEqual([]);
      expect(await managerState(fixture)).toEqual(before);
    });

    it('F8 T013 FR-012: L-6 вишлиста ребёнка → 200 с желанием ребёнка', async () => {
      const fixture = await setup();

      const response = await send(fixture, {
        method: 'GET',
        url: `/api/wishlists/${fixture.childData.wishlist.id}/wishes`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json<{ wishes: { id: string }[] }>().wishes.map(({ id }) => id)).toEqual([
        fixture.childData.wish.id,
      ]);
    });

    it('F8 T013 FR-012: L-7 желания ребёнка в вишлист ребёнка → 204, строка состава есть', async () => {
      const fixture = await setup();
      const before = await managerState(fixture);

      const response = await send(fixture, {
        method: 'POST',
        url: `/api/wishlists/${fixture.childData.wishlist.id}/wishes`,
        payload: { wishIds: [fixture.childLooseWish.id] },
      });

      expect(response.statusCode).toBe(204);
      const items = await ctx.db
        .select({ wishId: wishlistItem.wishId })
        .from(wishlistItem)
        .where(eq(wishlistItem.wishlistId, fixture.childData.wishlist.id));
      expect(items.map(({ wishId }) => wishId)).toContain(fixture.childLooseWish.id);
      expect(await managerState(fixture)).toEqual(before);
    });

    it('F8 T013 FR-012: L-8 желания ребёнка из вишлиста ребёнка → 204, строки состава нет', async () => {
      const fixture = await setup();
      const before = await managerState(fixture);

      const response = await send(fixture, {
        method: 'DELETE',
        url: `/api/wishlists/${fixture.childData.wishlist.id}/wishes/${fixture.childData.wish.id}`,
      });

      expect(response.statusCode).toBe(204);
      expect(
        await ctx.db
          .select()
          .from(wishlistItem)
          .where(eq(wishlistItem.wishlistId, fixture.childData.wishlist.id)),
      ).toEqual([]);
      expect(await managerState(fixture)).toEqual(before);
    });

    it('F8 T013 FR-012: L-9 вишлиста ребёнка → пул ребёнка с отметкой «уже в вишлисте»; желаний управляющего нет', async () => {
      const fixture = await setup();

      const response = await send(fixture, {
        method: 'GET',
        url: `/api/wishlists/${fixture.childData.wishlist.id}/pool`,
      });

      expect(response.statusCode).toBe(200);
      const wishes = response.json<{ wishes: { id: string; inWishlist: boolean }[] }>().wishes;
      expect(wishes.map(({ id, inWishlist }) => [id, inWishlist]).sort()).toEqual(
        [
          [fixture.childData.wish.id, true],
          [fixture.childLooseWish.id, false],
        ].sort(),
      );
      expect(response.body).not.toContain(fixture.managerData.wish.id);
    });

    it('F8 T013 FR-012: L-10 желания ребёнка → вишлисты ребёнка', async () => {
      const fixture = await setup();

      const response = await send(fixture, {
        method: 'GET',
        url: `/api/wishes/${fixture.childData.wish.id}/wishlists`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ wishlistIds: [fixture.childData.wishlist.id] });
    });

    it('F8 T013 FR-014: L-7 с желанием управляющего в вишлист ребёнка → 404, состав не изменён', async () => {
      const fixture = await setup();

      const response = await send(fixture, {
        method: 'POST',
        url: `/api/wishlists/${fixture.childData.wishlist.id}/wishes`,
        payload: { wishIds: [fixture.managerData.wish.id] },
      });

      expectEnvelope(response, 404, 'NOT_FOUND');
      const items = await ctx.db
        .select({ wishId: wishlistItem.wishId })
        .from(wishlistItem)
        .where(eq(wishlistItem.wishlistId, fixture.childData.wishlist.id));
      expect(items.map(({ wishId }) => wishId)).toEqual([fixture.childData.wish.id]);
    });
  });

  describe('expectProfileIsolated (FR-033, AC-16; S-2, S-3)', () => {
    type Case = {
      route: ProfileScopedRoute;
      // Запрос к данным профиля; без cookie и заголовка.
      request: (data: ProfileData, fixture: Fixture) => InjectOptions;
      // S-2: идентификаторы в теле запроса к данным Р — из данных Р2 и управляющего.
      bodyIds?: {
        ids: (fixture: Fixture) => string[];
        payload: (id: string) => InjectOptions['payload'];
      };
    };

    const CASES: Case[] = [
      // F9 T021.
      {
        route: 'GET /api/wishlists/archive',
        request: () => ({ method: 'GET', url: '/api/wishlists/archive' }),
      },
      { route: 'GET /api/wishlists', request: () => ({ method: 'GET', url: '/api/wishlists' }) },
      {
        route: 'POST /api/wishlists',
        request: () => ({
          method: 'POST',
          url: '/api/wishlists',
          payload: { title: 'Создано в изоляции' },
        }),
        bodyIds: {
          ids: (f) => [f.siblingData.event.id, f.managerData.event.id],
          payload: (eventId) => ({ title: 'Создано в изоляции', eventId }),
        },
      },
      {
        route: 'GET /api/wishlists/:wishlistId',
        request: (data) => ({ method: 'GET', url: `/api/wishlists/${data.wishlist.id}` }),
      },
      {
        route: 'PUT /api/wishlists/:wishlistId',
        request: (data) => ({
          method: 'PUT',
          url: `/api/wishlists/${data.wishlist.id}`,
          payload: { title: 'Изменено в изоляции' },
        }),
        bodyIds: {
          ids: (f) => [f.siblingData.event.id, f.managerData.event.id],
          payload: (eventId) => ({ title: 'Изменено в изоляции', eventId }),
        },
      },
      {
        route: 'DELETE /api/wishlists/:wishlistId',
        request: (data) => ({ method: 'DELETE', url: `/api/wishlists/${data.wishlist.id}` }),
      },
      {
        route: 'GET /api/wishlists/:wishlistId/wishes',
        request: (data) => ({ method: 'GET', url: `/api/wishlists/${data.wishlist.id}/wishes` }),
      },
      {
        route: 'POST /api/wishlists/:wishlistId/wishes',
        // Контроль — желание Р вне вишлиста; для Р2 и управляющего — их желание (уже в вишлисте:
        // ответ решает вишлист вне области).
        request: (data, f) => ({
          method: 'POST',
          url: `/api/wishlists/${data.wishlist.id}/wishes`,
          payload: {
            wishIds: [data === f.childData ? f.childLooseWish.id : data.wish.id],
          },
        }),
        bodyIds: {
          ids: (f) => [f.siblingData.wish.id, f.managerData.wish.id],
          payload: (wishId) => ({ wishIds: [wishId] }),
        },
      },
      {
        route: 'DELETE /api/wishlists/:wishlistId/wishes/:wishId',
        request: (data) => ({
          method: 'DELETE',
          url: `/api/wishlists/${data.wishlist.id}/wishes/${data.wish.id}`,
        }),
      },
      {
        route: 'GET /api/wishlists/:wishlistId/pool',
        request: (data) => ({ method: 'GET', url: `/api/wishlists/${data.wishlist.id}/pool` }),
      },
      {
        route: 'GET /api/wishes/:wishId/wishlists',
        request: (data) => ({ method: 'GET', url: `/api/wishes/${data.wish.id}/wishlists` }),
      },
    ];

    it.each(CASES)('F8 T013 FR-033, S-2: $route', async ({ route, request, bodyIds }) => {
      const fixture = await setup();
      const withOrigin = (options: InjectOptions): InjectOptions => ({
        ...options,
        headers: { origin: ctx.config.appUrl },
      });
      const byPath = route.includes(':');

      await expectProfileIsolated({
        route,
        app: ctx.app,
        db: ctx.db,
        actorCookie: fixture.managerCookie,
        profiles: fixture.profiles,
        request: withOrigin(request(fixture.childData, fixture)),
        otherProfileRequests: byPath
          ? [fixture.siblingData, fixture.managerData].map((data) =>
              withOrigin(request(data, fixture)),
            )
          : [],
        ...(bodyIds === undefined
          ? {}
          : { bodyIds: { ids: bodyIds.ids(fixture), payload: bodyIds.payload } }),
      });
    });
  });

  describe('порядок отказов (contracts/api.md, «Порядок отказов», L-)', () => {
    const INVALID_HEADERS = [
      ['не UUID', () => 'not-a-uuid'],
      ['детский профиль другой семьи', (fixture: Fixture) => fixture.otherFamilyChild.profileId],
    ] as const;

    type RouteCase = readonly [string, boolean, (fixture: Fixture) => InjectOptions];

    // [роут, изменяющий, запрос к данным Р]
    const ROUTES: readonly RouteCase[] = [
      ['L-1', false, () => ({ method: 'GET', url: '/api/wishlists' })],
      ['L-2', true, () => ({ method: 'POST', url: '/api/wishlists', payload: { title: 'Отказ' } })],
      ['L-3', false, (f) => ({ method: 'GET', url: `/api/wishlists/${f.childData.wishlist.id}` })],
      [
        'L-4',
        true,
        (f) => ({
          method: 'PUT',
          url: `/api/wishlists/${f.childData.wishlist.id}`,
          payload: { title: 'Отказ' },
        }),
      ],
      [
        'L-5',
        true,
        (f) => ({ method: 'DELETE', url: `/api/wishlists/${f.childData.wishlist.id}` }),
      ],
      [
        'L-6',
        false,
        (f) => ({ method: 'GET', url: `/api/wishlists/${f.childData.wishlist.id}/wishes` }),
      ],
      [
        'L-7',
        true,
        (f) => ({
          method: 'POST',
          url: `/api/wishlists/${f.childData.wishlist.id}/wishes`,
          payload: { wishIds: [f.childLooseWish.id] },
        }),
      ],
      [
        'L-8',
        true,
        (f) => ({
          method: 'DELETE',
          url: `/api/wishlists/${f.childData.wishlist.id}/wishes/${f.childData.wish.id}`,
        }),
      ],
      [
        'L-9',
        false,
        (f) => ({ method: 'GET', url: `/api/wishlists/${f.childData.wishlist.id}/pool` }),
      ],
      [
        'L-10',
        false,
        (f) => ({ method: 'GET', url: `/api/wishes/${f.childData.wish.id}/wishlists` }),
      ],
    ];

    describe.each(INVALID_HEADERS)('недопустимый заголовок: %s', (_title, headerOf) => {
      it.each(ROUTES)('F8 T013 R-4: %s без сессии → 401, не 404', async (_route, _m, request) => {
        const fixture = await setup();

        const response = await ctx.app.inject({
          ...request(fixture),
          headers: { origin: ctx.config.appUrl, [SELECTED_PROFILE_HEADER]: headerOf(fixture) },
        });

        expectEnvelope(response, 401, 'UNAUTHENTICATED');
      });

      it.each(ROUTES.filter(([, mutating]) => mutating))(
        'F8 T013 R-4: %s без Origin → 403 ORIGIN_NOT_ALLOWED, не 404',
        async (_route, _m, request) => {
          const fixture = await setup();

          const response = await ctx.app.inject({
            ...request(fixture),
            headers: {
              cookie: fixture.managerCookie,
              [SELECTED_PROFILE_HEADER]: headerOf(fixture),
            },
          });

          expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
        },
      );

      it('F8 T013 R-4: L-2 с невалидным телом → 400 VALIDATION_ERROR, не 404', async () => {
        const fixture = await setup();

        const response = await send(
          fixture,
          { method: 'POST', url: '/api/wishlists', payload: { title: '' } },
          headerOf(fixture),
        );

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
      });
    });

    it.each([
      ['L-3', 'GET', '/api/wishlists/not-a-uuid', undefined],
      ['L-4', 'PUT', '/api/wishlists/not-a-uuid', { title: 'Отказ' }],
      ['L-5', 'DELETE', '/api/wishlists/not-a-uuid', undefined],
      ['L-6', 'GET', '/api/wishlists/not-a-uuid/wishes', undefined],
      ['L-9', 'GET', '/api/wishlists/not-a-uuid/pool', undefined],
      ['L-10', 'GET', '/api/wishes/not-a-uuid/wishlists', undefined],
    ] as const)(
      'F8 T013 R-4: %s с заголовком ребёнка и не-UUID параметром пути → 404',
      async (_route, method, url, payload) => {
        const fixture = await setup();

        const response = await send(fixture, {
          method,
          url,
          ...(payload === undefined ? {} : { payload }),
        });

        expectEnvelope(response, 404, 'NOT_FOUND');
      },
    );

    it('F8 T013 R-4: L-7, L-8 с заголовком ребёнка и не-UUID параметром пути → 404', async () => {
      const fixture = await setup();

      expectEnvelope(
        await send(fixture, {
          method: 'POST',
          url: '/api/wishlists/not-a-uuid/wishes',
          payload: { wishIds: [fixture.childLooseWish.id] },
        }),
        404,
        'NOT_FOUND',
      );
      expectEnvelope(
        await send(fixture, {
          method: 'DELETE',
          url: `/api/wishlists/${fixture.childData.wishlist.id}/wishes/not-a-uuid`,
        }),
        404,
        'NOT_FOUND',
      );
    });
  });
});
