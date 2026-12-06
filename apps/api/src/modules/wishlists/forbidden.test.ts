import type { InjectOptions } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import { AppError } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  createTwoFamilies,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
} from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';

// F4 T040, C19, R-22. Источник: specs/003-wishlists/tasks.md T040; contracts/api.md «Общие
// правила» («Порядок отказов», «403 FORBIDDEN — отказ assertCan … проверяется тестом с подменой
// assertCan»); research.md R-1, R-2. В F4 обе роли имеют все действия: отказ `assertCan` получить
// можно только подменой. Мок действует на файл целиком, поэтому тесты изоляции из
// `ISOLATION_COVERED_ROUTES` лежат отдельно и идут с настоящим `assertCan`. Отказ ДОЛЖЕН наступать
// до проверки формата `wishlistId` и поиска: ответ одинаков для своего, чужого и невалидного
// идентификатора.

vi.mock('../../authz/policy.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Policy>()),
  assertCan: vi.fn(),
}));

const actual = await vi.importActual<typeof Policy>('../../authz/policy.js');
const assertCan = vi.mocked(policy.assertCan);

const FORBIDDEN_BODY = { error: { code: 'FORBIDDEN', message: 'FORBIDDEN' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

function denyAll(): void {
  assertCan.mockImplementation(() => {
    throw new AppError('FORBIDDEN');
  });
}

type Fixture = Awaited<ReturnType<typeof setupFixture>>;

async function setupFixture(ctx: TestApp) {
  const { a, b } = await createTwoFamilies(ctx);
  const actor = { family: a.family, profileId: a.member.profileId };
  const own = await createWishlist(ctx, { ...actor, title: 'Свой вишлист' });
  const sameFamily = await createWishlist(ctx, {
    family: a.family,
    profileId: a.admin.profileId,
    title: 'Вишлист другого профиля семьи',
  });
  const otherFamily = await createWishlist(ctx, {
    family: b.family,
    profileId: b.admin.profileId,
    title: 'Вишлист другой семьи',
  });
  const ownWish = await createWish(ctx, { ...actor, title: 'Своё желание' });

  return { own, sameFamily, otherFamily, ownWish, cookie: await sessionCookie(ctx, a.member) };
}

const TARGETS = [
  ['свой вишлист', 'own'],
  ['вишлист другого профиля семьи', 'sameFamily'],
  ['вишлист другой семьи', 'otherFamily'],
  ['несуществующий UUID', UNKNOWN_ID],
  ['wishlistId не в формате UUID', 'not-a-uuid'],
] as const;

function targetId(fixture: Fixture, key: string): string {
  return key === 'own' || key === 'sameFamily' || key === 'otherFamily' ? fixture[key].id : key;
}

type RouteCase = {
  route: string;
  // Действие, которое роут проверяет первым (contracts/api.md, «Роуты»).
  action: Policy.Action;
  successStatus: number;
  request: (fixture: Fixture, wishlistId: string) => InjectOptions;
};

const LIST_ROUTES: RouteCase[] = [
  {
    route: 'L-1 GET /api/wishlists',
    action: 'wishlist.view',
    successStatus: 200,
    request: () => ({ method: 'GET', url: '/api/wishlists' }),
  },
  {
    route: 'L-2 POST /api/wishlists',
    action: 'wishlist.edit',
    successStatus: 201,
    request: () => ({
      method: 'POST',
      url: '/api/wishlists',
      payload: { title: 'Создан при отказе' },
    }),
  },
];

const PATH_ROUTES: RouteCase[] = [
  {
    route: 'L-3 GET /api/wishlists/:wishlistId',
    action: 'wishlist.view',
    successStatus: 200,
    request: (_fixture, wishlistId) => ({ method: 'GET', url: `/api/wishlists/${wishlistId}` }),
  },
  {
    route: 'L-6 GET /api/wishlists/:wishlistId/wishes',
    action: 'wishlist.view',
    successStatus: 200,
    request: (_fixture, wishlistId) => ({
      method: 'GET',
      url: `/api/wishlists/${wishlistId}/wishes`,
    }),
  },
  {
    route: 'L-7 POST /api/wishlists/:wishlistId/wishes',
    action: 'wishlist.edit',
    successStatus: 204,
    request: (fixture, wishlistId) => ({
      method: 'POST',
      url: `/api/wishlists/${wishlistId}/wishes`,
      payload: { wishIds: [fixture.ownWish.id] },
    }),
  },
  {
    route: 'L-9 GET /api/wishlists/:wishlistId/pool',
    action: 'wishlist.view',
    successStatus: 200,
    request: (_fixture, wishlistId) => ({
      method: 'GET',
      url: `/api/wishlists/${wishlistId}/pool`,
    }),
  },
];

describe('F4 T040 C19, R-22: отказ assertCan → 403 FORBIDDEN до формата и поиска', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    // По умолчанию — настоящая проверка прав; отказ включает тест.
    assertCan.mockImplementation(actual.assertCan);
  });

  afterEach(() => {
    assertCan.mockReset();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function send(options: InjectOptions, cookie: string) {
    return ctx.app.inject({
      ...options,
      headers: { ...options.headers, cookie, origin: ctx.config.appUrl },
    });
  }

  async function expectForbidden(fixture: Fixture, options: InjectOptions, action: Policy.Action) {
    const before = await dbSnapshot(ctx.db);
    denyAll();

    const response = await send(options, fixture.cookie);

    expectEnvelope(response, 403, 'FORBIDDEN');
    expect(response.json<unknown>()).toEqual(FORBIDDEN_BODY);
    for (const item of [fixture.own, fixture.sameFamily, fixture.otherFamily, fixture.ownWish]) {
      expect(response.body).not.toContain(item.title);
    }
    expect(assertCan).toHaveBeenCalledWith(expect.anything(), action);
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  }

  describe.each([...LIST_ROUTES, ...PATH_ROUTES])(
    '$route',
    ({ action, successStatus, request }) => {
      it(`F4 T040 контроль: с настоящим assertCan свой вишлист → ${successStatus}; проверено действие ${action}`, async () => {
        const fixture = await setupFixture(ctx);

        const response = await send(request(fixture, fixture.own.id), fixture.cookie);

        expect(response.statusCode).toBe(successStatus);
        expect(assertCan).toHaveBeenCalledWith(expect.objectContaining({ role: 'member' }), action);
      });
    },
  );

  describe.each(LIST_ROUTES)('$route', ({ action, request }) => {
    it('F4 T040 C19: assertCan отказывает → 403 FORBIDDEN, данных нет, БД без изменений', async () => {
      const fixture = await setupFixture(ctx);

      await expectForbidden(fixture, request(fixture, fixture.own.id), action);
    });
  });

  describe.each(PATH_ROUTES)('$route', ({ action, request }) => {
    it.each(TARGETS)(
      'F4 T040 C19, R-2: assertCan отказывает, %s → 403 FORBIDDEN, данных нет, БД без изменений',
      async (_title, key) => {
        const fixture = await setupFixture(ctx);

        await expectForbidden(fixture, request(fixture, targetId(fixture, key)), action);
      },
    );
  });

  it('F4 T040 R-1: L-9 проверяет и wishlist.view, и wishPool.view', async () => {
    const fixture = await setupFixture(ctx);

    const response = await send(
      { method: 'GET', url: `/api/wishlists/${fixture.own.id}/pool` },
      fixture.cookie,
    );

    expect(response.statusCode).toBe(200);
    expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'wishlist.view');
    expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'wishPool.view');
  });

  it.each(['wishlist.view', 'wishPool.view'] as const)(
    'F4 T040 R-1: L-9 при отказе только в %s → 403 FORBIDDEN',
    async (denied) => {
      const fixture = await setupFixture(ctx);
      assertCan.mockImplementation((actor, action) => {
        if (action === denied) throw new AppError('FORBIDDEN');
        actual.assertCan(actor, action);
      });

      const response = await send(
        { method: 'GET', url: `/api/wishlists/${fixture.own.id}/pool` },
        fixture.cookie,
      );

      expectEnvelope(response, 403, 'FORBIDDEN');
      expect(response.body).not.toContain(fixture.ownWish.title);
    },
  );
});
