import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import { and, eq, isNull } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { shareLink, wishlistShare } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createShareLink,
  createWishlist,
  resetDb,
  shareWishlist,
  type TestUser,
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

// F8 T015. Источник: specs/007-child-profiles/tasks.md T015; research.md, R-2, R-3, R-12 (S-2,
// S-3); contracts/api.md, «Выбранный профиль», «Изоляция», «Порядок отказов» (L-); spec.md
// FR-012, FR-018, FR-033; docs/permissions.md, «Доступ к вишлисту», столбец «Управляющий».
// Управляющий с `X-Profile-Id` ребёнка открывает вишлисты ребёнка взрослым участникам семьи и
// выпускает ссылку. Исключение самого управляющего из получателей — US5 (T044, T046).
// Расход L-14 (30 в час на пользователя, F5 R-13): управляющий новый в каждом тесте; один вызов
// expectProfileIsolated — 9 запросов L-14.

const FILE = 'modules/wishlist-access/selected-profile.test.ts';
const LIMIT_IP = '203.0.113.81';

type Fixture = ProfileIsolationFixture & {
  childWishlist: TestWishlist;
  siblingWishlist: TestWishlist;
  managerWishlist: TestWishlist;
  // Взрослый участник без управления и без доступа — получатель L-12.
  candidate: TestUser;
};

describe('F8 T015 L-11…L-15: доступ к вишлистам выбранного профиля (FR-012, FR-033)', () => {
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

  // Вишлисты Р, Р2 и управляющего открыты взрослому `adult` (admin А) и имеют активную ссылку.
  async function setup(): Promise<Fixture> {
    const fixture = await createProfileIsolationFixture(ctx);
    const { family } = fixture;
    const lists: TestWishlist[] = [];

    for (const [profileId, title] of [
      [fixture.child.profileId, 'Вишлист Р'],
      [fixture.sibling.profileId, 'Вишлист Р2'],
      [fixture.manager.profileId, 'Вишлист управляющего'],
    ] as const) {
      const list = await createWishlist(ctx, { family, profileId, title });

      await shareWishlist(ctx, { family, wishlistId: list.id, profileId: fixture.adult.profileId });
      await createShareLink(ctx, { family, wishlistId: list.id });
      lists.push(list);
    }

    const [childWishlist, siblingWishlist, managerWishlist] = lists as [
      TestWishlist,
      TestWishlist,
      TestWishlist,
    ];

    return {
      ...fixture,
      childWishlist,
      siblingWishlist,
      managerWishlist,
      candidate: await addMember(ctx, family, { displayName: 'Кандидат' }),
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

  async function sharesOf(wishlistId: string) {
    const rows = await ctx.db
      .select({ profileId: wishlistShare.recipientProfileId })
      .from(wishlistShare)
      .where(eq(wishlistShare.wishlistId, wishlistId));

    return rows.map(({ profileId }) => profileId).sort();
  }

  async function activeLinks(wishlistId: string) {
    return ctx.db
      .select({ id: shareLink.id })
      .from(shareLink)
      .where(and(eq(shareLink.wishlistId, wishlistId), isNull(shareLink.revokedAt)));
  }

  describe('управляющий с заголовком ребёнка (permissions.md, «Доступ к вишлисту», «Управляющий»)', () => {
    it('F8 T015 FR-012: L-11 вишлиста ребёнка → 200, получатель и активная ссылка', async () => {
      const fixture = await setup();

      const response = await send(fixture, {
        method: 'GET',
        url: `/api/wishlists/${fixture.childWishlist.id}/access`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        recipients: [
          { profileId: fixture.adult.profileId, displayName: fixture.adult.displayName },
        ],
        link: { active: true },
      });
    });

    it('F8 T015 FR-012: L-12 взрослому участнику без управления → 204, доступ создан к вишлисту ребёнка', async () => {
      const fixture = await setup();

      const response = await send(fixture, {
        method: 'POST',
        url: `/api/wishlists/${fixture.childWishlist.id}/shares`,
        payload: { profileIds: [fixture.candidate.profileId] },
      });

      expect(response.statusCode).toBe(204);
      expect(await sharesOf(fixture.childWishlist.id)).toEqual(
        [fixture.adult.profileId, fixture.candidate.profileId].sort(),
      );
      expect(await sharesOf(fixture.managerWishlist.id)).toEqual([fixture.adult.profileId]);
    });

    it('F8 T015 FR-012: L-13 получателя вишлиста ребёнка → 204, доступа нет', async () => {
      const fixture = await setup();

      const response = await send(fixture, {
        method: 'DELETE',
        url: `/api/wishlists/${fixture.childWishlist.id}/shares/${fixture.adult.profileId}`,
      });

      expect(response.statusCode).toBe(204);
      expect(await sharesOf(fixture.childWishlist.id)).toEqual([]);
      expect(await sharesOf(fixture.managerWishlist.id)).toEqual([fixture.adult.profileId]);
    });

    it('F8 T015 FR-012: L-14 вишлиста ребёнка → 201, прежняя ссылка отозвана, новая активна', async () => {
      const fixture = await setup();
      const [previous] = await activeLinks(fixture.childWishlist.id);

      const response = await send(fixture, {
        method: 'POST',
        url: `/api/wishlists/${fixture.childWishlist.id}/link`,
      });

      expect(response.statusCode).toBe(201);
      const active = await activeLinks(fixture.childWishlist.id);
      expect(active).toHaveLength(1);
      expect(active[0]?.id).not.toBe(previous?.id);
      expect(await activeLinks(fixture.managerWishlist.id)).toHaveLength(1);
    });

    it('F8 T015 FR-012: L-15 вишлиста ребёнка → 204, активной ссылки нет', async () => {
      const fixture = await setup();

      const response = await send(fixture, {
        method: 'DELETE',
        url: `/api/wishlists/${fixture.childWishlist.id}/link`,
      });

      expect(response.statusCode).toBe(204);
      expect(await activeLinks(fixture.childWishlist.id)).toEqual([]);
      expect(await activeLinks(fixture.managerWishlist.id)).toHaveLength(1);
    });

    it('F8 T015 S-2, FR-019: L-12 с profileIds = [Р2] при заголовке Р → 404, строк wishlist_share не прибавилось', async () => {
      const fixture = await setup();

      const response = await send(fixture, {
        method: 'POST',
        url: `/api/wishlists/${fixture.childWishlist.id}/shares`,
        payload: { profileIds: [fixture.sibling.profileId] },
      });

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(await sharesOf(fixture.childWishlist.id)).toEqual([fixture.adult.profileId]);
    });
  });

  describe('expectProfileIsolated (FR-033, AC-16; S-2, S-3)', () => {
    type Case = {
      route: ProfileScopedRoute;
      request: (target: TestWishlist, fixture: Fixture) => InjectOptions;
      bodyIds?: {
        ids: (fixture: Fixture) => string[];
        payload: (id: string) => InjectOptions['payload'];
      };
    };

    const CASES: Case[] = [
      {
        route: 'GET /api/wishlists/:wishlistId/access',
        request: (target) => ({ method: 'GET', url: `/api/wishlists/${target.id}/access` }),
      },
      {
        route: 'POST /api/wishlists/:wishlistId/shares',
        request: (target, f) => ({
          method: 'POST',
          url: `/api/wishlists/${target.id}/shares`,
          payload: { profileIds: [f.candidate.profileId] },
        }),
        // [управляющий] — T044 (AC-11, `child-share.test.ts`): исключение управляющего — US5 (T046).
        bodyIds: {
          ids: (f) => [f.sibling.profileId],
          payload: (profileId) => ({ profileIds: [profileId] }),
        },
      },
      {
        route: 'DELETE /api/wishlists/:wishlistId/shares/:profileId',
        request: (target, f) => ({
          method: 'DELETE',
          url: `/api/wishlists/${target.id}/shares/${f.adult.profileId}`,
        }),
      },
      {
        route: 'POST /api/wishlists/:wishlistId/link',
        request: (target) => ({ method: 'POST', url: `/api/wishlists/${target.id}/link` }),
      },
      {
        route: 'DELETE /api/wishlists/:wishlistId/link',
        request: (target) => ({ method: 'DELETE', url: `/api/wishlists/${target.id}/link` }),
      },
    ];

    it.each(CASES)('F8 T015 FR-033, S-2: $route', async ({ route, request, bodyIds }) => {
      const fixture = await setup();
      const withOrigin = (options: InjectOptions): InjectOptions => ({
        ...options,
        headers: { origin: ctx.config.appUrl },
      });

      await expectProfileIsolated({
        route,
        app: ctx.app,
        db: ctx.db,
        actorCookie: fixture.managerCookie,
        profiles: fixture.profiles,
        request: withOrigin(request(fixture.childWishlist, fixture)),
        otherProfileRequests: [fixture.siblingWishlist, fixture.managerWishlist].map((target) =>
          withOrigin(request(target, fixture)),
        ),
        ...(bodyIds === undefined
          ? {}
          : { bodyIds: { ids: bodyIds.ids(fixture), payload: bodyIds.payload } }),
      });
    });
  });

  describe('порядок отказов (contracts/api.md, «Порядок отказов», L-; F5 R-3)', () => {
    const INVALID_HEADERS = [
      ['не UUID', () => 'not-a-uuid'],
      ['детский профиль другой семьи', (fixture: Fixture) => fixture.otherFamilyChild.profileId],
    ] as const;

    const ROUTES: readonly (readonly [string, boolean, (fixture: Fixture) => InjectOptions])[] = [
      [
        'L-11',
        false,
        (f) => ({ method: 'GET', url: `/api/wishlists/${f.childWishlist.id}/access` }),
      ],
      [
        'L-12',
        true,
        (f) => ({
          method: 'POST',
          url: `/api/wishlists/${f.childWishlist.id}/shares`,
          payload: { profileIds: [f.candidate.profileId] },
        }),
      ],
      [
        'L-13',
        true,
        (f) => ({
          method: 'DELETE',
          url: `/api/wishlists/${f.childWishlist.id}/shares/${f.adult.profileId}`,
        }),
      ],
      ['L-14', true, (f) => ({ method: 'POST', url: `/api/wishlists/${f.childWishlist.id}/link` })],
      [
        'L-15',
        true,
        (f) => ({ method: 'DELETE', url: `/api/wishlists/${f.childWishlist.id}/link` }),
      ],
    ];

    describe.each(INVALID_HEADERS)('недопустимый заголовок: %s', (_title, headerOf) => {
      it.each(ROUTES)('F8 T015 R-4: %s без сессии → 401, не 404', async (_route, _m, request) => {
        const fixture = await setup();

        const response = await ctx.app.inject({
          ...request(fixture),
          headers: { origin: ctx.config.appUrl, [SELECTED_PROFILE_HEADER]: headerOf(fixture) },
        });

        expectEnvelope(response, 401, 'UNAUTHENTICATED');
      });

      it.each(ROUTES.filter(([, mutating]) => mutating))(
        'F8 T015 R-4: %s без Origin → 403 ORIGIN_NOT_ALLOWED, не 404',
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

      it('F8 T015 R-4: L-12 с невалидным телом → 400 VALIDATION_ERROR, не 404', async () => {
        const fixture = await setup();

        const response = await send(
          fixture,
          {
            method: 'POST',
            url: `/api/wishlists/${fixture.childWishlist.id}/shares`,
            payload: { profileIds: [] },
          },
          headerOf(fixture),
        );

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
      });
    });

    it('F8 T015 R-4, F5 R-3: L-14 без сессии с недопустимым заголовком — 30 запросов → 401, 31-й → 429 (до 401)', async () => {
      const fixture = await setup();
      const request = (): InjectOptions => ({
        method: 'POST',
        url: `/api/wishlists/${fixture.childWishlist.id}/link`,
        remoteAddress: LIMIT_IP,
        headers: { origin: ctx.config.appUrl, [SELECTED_PROFILE_HEADER]: 'not-a-uuid' },
      });

      for (let attempt = 1; attempt <= 30; attempt += 1) {
        expectEnvelope(await ctx.app.inject(request()), 401, 'UNAUTHENTICATED');
      }
      expectEnvelope(await ctx.app.inject(request()), 429, 'RATE_LIMITED');
    });

    it.each([
      ['L-11', 'GET', '/api/wishlists/not-a-uuid/access', undefined],
      ['L-12', 'POST', '/api/wishlists/not-a-uuid/shares', 'shares'],
      ['L-14', 'POST', '/api/wishlists/not-a-uuid/link', undefined],
      ['L-15', 'DELETE', '/api/wishlists/not-a-uuid/link', undefined],
    ] as const)(
      'F8 T015 R-4: %s с заголовком ребёнка и не-UUID wishlistId → 404',
      async (_route, method, url, body) => {
        const fixture = await setup();

        const response = await send(fixture, {
          method,
          url,
          ...(body === undefined ? {} : { payload: { profileIds: [fixture.candidate.profileId] } }),
        });

        expectEnvelope(response, 404, 'NOT_FOUND');
      },
    );

    it('F8 T015 R-4: L-13 с заголовком ребёнка и не-UUID profileId → 404, доступ на месте', async () => {
      const fixture = await setup();

      const response = await send(fixture, {
        method: 'DELETE',
        url: `/api/wishlists/${fixture.childWishlist.id}/shares/not-a-uuid`,
      });

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(await sharesOf(fixture.childWishlist.id)).toEqual([fixture.adult.profileId]);
    });
  });
});
