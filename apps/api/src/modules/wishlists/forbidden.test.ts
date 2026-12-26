import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import type { InjectOptions } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import type * as SelectedProfileModule from '../../authz/selected-profile.js';
import * as selectedProfile from '../../authz/selected-profile.js';
import { AppError } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addToWishlist,
  createEvent,
  createTwoFamilies,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
} from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import {
  createProfileIsolationFixture,
  type ProfileIsolationFixture,
} from '../../test/selected-profile.js';

// F4 T040, C19, R-22; дополнен T045 (L-8), T046 (L-10), T053 (L-4), T054 (L-5), T061 (newEvent).
// Источник:
// specs/003-wishlists/tasks.md T040, T045, T046, T053, T054; contracts/api.md «Общие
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

// F8 T013 C19: шпион поверх настоящей функции — по нему видно, что заголовок `X-Profile-Id` не
// прочитан и запроса к `profile` нет до отказа `assertCan`.
vi.mock('../../authz/selected-profile.js', async (importOriginal) => {
  const original = await importOriginal<typeof SelectedProfileModule>();

  return { ...original, resolveSelectedProfile: vi.fn(original.resolveSelectedProfile) };
});

const actual = await vi.importActual<typeof Policy>('../../authz/policy.js');
const assertCan = vi.mocked(policy.assertCan);
const resolveSelectedProfile = vi.mocked(selectedProfile.resolveSelectedProfile);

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
  // T045: контроль L-8 исключает своё желание из своего вишлиста — оно в составе.
  await addToWishlist(ctx, { wishlistId: own.id, wishId: ownWish.id, familyId: a.family.id });
  // T045, T046: желания для параметра wishId в L-8 и L-10.
  const sameFamilyWish = await createWish(ctx, {
    family: a.family,
    profileId: a.admin.profileId,
    title: 'Желание другого профиля семьи',
  });
  const otherFamilyWish = await createWish(ctx, {
    family: b.family,
    profileId: b.admin.profileId,
    title: 'Желание другой семьи',
  });

  return {
    own,
    sameFamily,
    otherFamily,
    ownWish,
    sameFamilyWish,
    otherFamilyWish,
    cookie: await sessionCookie(ctx, a.member),
  };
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

// T045, T046: параметр wishId — своё, чужое в семье, другой семьи, несуществующее, не-UUID.
const WISH_TARGETS = [
  ['своё желание', 'ownWish'],
  ['желание другого профиля семьи', 'sameFamilyWish'],
  ['желание другой семьи', 'otherFamilyWish'],
  ['несуществующий UUID', UNKNOWN_ID],
  ['wishId не в формате UUID', 'not-a-uuid'],
] as const;

function wishTargetId(fixture: Fixture, key: string): string {
  return key === 'ownWish' || key === 'sameFamilyWish' || key === 'otherFamilyWish'
    ? fixture[key].id
    : key;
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
  // F9 T021.
  {
    route: 'F9 T021 L-17 GET /api/wishlists/archive',
    action: 'wishlist.view',
    successStatus: 200,
    request: () => ({ method: 'GET', url: '/api/wishlists/archive' }),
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
  // T053.
  {
    route: 'T053 L-4 PUT /api/wishlists/:wishlistId',
    action: 'wishlist.edit',
    successStatus: 200,
    request: (_fixture, wishlistId) => ({
      method: 'PUT',
      url: `/api/wishlists/${wishlistId}`,
      payload: { title: 'Изменён при отказе' },
    }),
  },
  // T054.
  {
    route: 'T054 L-5 DELETE /api/wishlists/:wishlistId',
    action: 'wishlist.edit',
    successStatus: 204,
    request: (_fixture, wishlistId) => ({ method: 'DELETE', url: `/api/wishlists/${wishlistId}` }),
  },
  // T045: параметр wishlistId; wishId — своё желание из состава своего вишлиста.
  {
    route: 'T045 L-8 DELETE /api/wishlists/:wishlistId/wishes/:wishId (wishlistId)',
    action: 'wishlist.edit',
    successStatus: 204,
    request: (fixture, wishlistId) => ({
      method: 'DELETE',
      url: `/api/wishlists/${wishlistId}/wishes/${fixture.ownWish.id}`,
    }),
  },
];

// Роуты, где перебирается параметр wishId; контроль — своё желание (`ownWish`).
const WISH_PATH_ROUTES: RouteCase[] = [
  // T045: wishlistId — свой вишлист.
  {
    route: 'T045 L-8 DELETE /api/wishlists/:wishlistId/wishes/:wishId (wishId)',
    action: 'wishlist.edit',
    successStatus: 204,
    request: (fixture, wishId) => ({
      method: 'DELETE',
      url: `/api/wishlists/${fixture.own.id}/wishes/${wishId}`,
    }),
  },
  // T046.
  {
    route: 'T046 L-10 GET /api/wishes/:wishId/wishlists',
    action: 'wishlist.view',
    successStatus: 200,
    request: (_fixture, wishId) => ({ method: 'GET', url: `/api/wishes/${wishId}/wishlists` }),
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
    for (const item of [
      fixture.own,
      fixture.sameFamily,
      fixture.otherFamily,
      fixture.ownWish,
      fixture.sameFamilyWish,
      fixture.otherFamilyWish,
    ]) {
      expect(response.body).not.toContain(item.title);
      expect(response.body).not.toContain(item.id);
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

  describe.each(WISH_PATH_ROUTES)('$route', ({ action, successStatus, request }) => {
    it(`F4 T045, T046 контроль: с настоящим assertCan своё желание → ${successStatus}; проверено действие ${action}`, async () => {
      const fixture = await setupFixture(ctx);

      const response = await send(request(fixture, fixture.ownWish.id), fixture.cookie);

      expect(response.statusCode).toBe(successStatus);
      expect(assertCan).toHaveBeenCalledWith(expect.objectContaining({ role: 'member' }), action);
    });

    it.each(WISH_TARGETS)(
      'F4 T045, T046 C19, R-2: assertCan отказывает, %s → 403 FORBIDDEN, данных нет, БД без изменений',
      async (_title, key) => {
        const fixture = await setupFixture(ctx);

        await expectForbidden(fixture, request(fixture, wishTargetId(fixture, key)), action);
      },
    );
  });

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

  it('F4 T046 R-1, R-14: L-10 проверяет и wishlist.view, и wishPool.view', async () => {
    const fixture = await setupFixture(ctx);

    const response = await send(
      { method: 'GET', url: `/api/wishes/${fixture.ownWish.id}/wishlists` },
      fixture.cookie,
    );

    expect(response.statusCode).toBe(200);
    expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'wishlist.view');
    expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'wishPool.view');
  });

  it.each(['wishlist.view', 'wishPool.view'] as const)(
    'F4 T046 R-1: L-10 при отказе только в %s → 403 FORBIDDEN, данных нет',
    async (denied) => {
      const fixture = await setupFixture(ctx);
      assertCan.mockImplementation((actor, action) => {
        if (action === denied) throw new AppError('FORBIDDEN');
        actual.assertCan(actor, action);
      });

      const response = await send(
        { method: 'GET', url: `/api/wishes/${fixture.ownWish.id}/wishlists` },
        fixture.cookie,
      );

      expectEnvelope(response, 403, 'FORBIDDEN');
      expect(response.body).not.toContain(fixture.own.id);
    },
  );

  // T061: newEvent создаёт событие — L-2 и L-4 проверяют и event.edit (contracts/api.md, «Роуты»).
  it.each([
    ['L-2 POST /api/wishlists', 'POST', 201],
    ['L-4 PUT /api/wishlists/:wishlistId', 'PUT', 200],
  ] as const)(
    'F4 T061 R-1: %s при отказе только в event.edit — без newEvent проходит, с newEvent → 403 FORBIDDEN, БД без изменений',
    async (_route, method, successStatus) => {
      const fixture = await setupFixture(ctx);
      assertCan.mockImplementation((actor, action) => {
        if (action === 'event.edit') throw new AppError('FORBIDDEN');
        actual.assertCan(actor, action);
      });
      const url = method === 'POST' ? '/api/wishlists' : `/api/wishlists/${fixture.own.id}`;
      const newEvent = { type: 'custom', title: 'Новый год', date: '2099-12-31', yearly: false };

      const plain = await send({ method, url, payload: { title: 'Без события' } }, fixture.cookie);
      expect(plain.statusCode).toBe(successStatus);
      const before = await dbSnapshot(ctx.db);

      const response = await send(
        { method, url, payload: { title: 'С событием', newEvent } },
        fixture.cookie,
      );

      expectEnvelope(response, 403, 'FORBIDDEN');
      expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'event.edit');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    },
  );
});

// F8 T013 C19 (/speckit-analyze, C1). Источник: specs/007-child-profiles/tasks.md T013;
// contracts/api.md, «Общие правила» («Действие проверяет assertCan … до чтения заголовка
// X-Profile-Id»), «Порядок отказов» (L-, EV-); research.md, R-3, R-13. Отказ `assertCan` — до
// заголовка: с `X-Profile-Id` чужого профиля и не-UUID ответ `403`, не `404`;
// `resolveSelectedProfile` не вызван. До перевода L-1…L-10 (T017) роуты заголовок не читают — эта
// часть проходит; падение подтверждает поломка P-8 после T017 (`backend-dev`:
// `resolveSelectedProfile` до `assertCan`).
describe('F8 T013 C19 L-1…L-10: отказ assertCan → 403 FORBIDDEN до X-Profile-Id', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    assertCan.mockImplementation(actual.assertCan);
    resolveSelectedProfile.mockClear();
  });

  afterEach(() => {
    assertCan.mockReset();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Идентификаторы данных детского профиля Р; `profileId` — получатель вишлиста Р.
  type Ids = { wishlistId: string; wishId: string; eventId: string; profileId: string };

  const ROUTES: readonly (readonly [string, Policy.Action, (ids: Ids) => InjectOptions])[] = [
    ['L-1', 'wishlist.view', () => ({ method: 'GET', url: '/api/wishlists' })],
    [
      'L-2',
      'wishlist.edit',
      (ids) => ({
        method: 'POST',
        url: '/api/wishlists',
        payload: { title: 'Создано при отказе', eventId: ids.eventId },
      }),
    ],
    ['L-3', 'wishlist.view', (ids) => ({ method: 'GET', url: `/api/wishlists/${ids.wishlistId}` })],
    [
      'L-4',
      'wishlist.edit',
      (ids) => ({
        method: 'PUT',
        url: `/api/wishlists/${ids.wishlistId}`,
        payload: { title: 'Изменено при отказе' },
      }),
    ],
    [
      'L-5',
      'wishlist.edit',
      (ids) => ({ method: 'DELETE', url: `/api/wishlists/${ids.wishlistId}` }),
    ],
    [
      'L-6',
      'wishlist.view',
      (ids) => ({ method: 'GET', url: `/api/wishlists/${ids.wishlistId}/wishes` }),
    ],
    [
      'L-7',
      'wishlist.edit',
      (ids) => ({
        method: 'POST',
        url: `/api/wishlists/${ids.wishlistId}/wishes`,
        payload: { wishIds: [ids.wishId] },
      }),
    ],
    [
      'L-8',
      'wishlist.edit',
      (ids) => ({ method: 'DELETE', url: `/api/wishlists/${ids.wishlistId}/wishes/${ids.wishId}` }),
    ],
    [
      'L-9',
      'wishlist.view',
      (ids) => ({ method: 'GET', url: `/api/wishlists/${ids.wishlistId}/pool` }),
    ],
    [
      'L-10',
      'wishlist.view',
      (ids) => ({ method: 'GET', url: `/api/wishes/${ids.wishId}/wishlists` }),
    ],
  ];

  const HEADERS = [
    ['взрослый участник семьи', (fixture: ProfileIsolationFixture) => fixture.adult.profileId],
    [
      'детский профиль другой семьи',
      (fixture: ProfileIsolationFixture) => fixture.otherFamilyChild.profileId,
    ],
    ['не UUID', () => 'not-a-uuid'],
  ] as const;

  describe.each(ROUTES)('%s', (_route, action, request) => {
    it.each(HEADERS)(
      'F8 T013 C19: assertCan отказывает, X-Profile-Id — %s → 403 FORBIDDEN, resolveSelectedProfile не вызван, БД без изменений',
      async (_title, headerOf) => {
        const fixture = await createProfileIsolationFixture(ctx);
        const list = await createWishlist(ctx, {
          family: fixture.family,
          profileId: fixture.child.profileId,
        });
        const item = await createWish(ctx, {
          family: fixture.family,
          profileId: fixture.child.profileId,
        });
        await addToWishlist(ctx, {
          wishlistId: list.id,
          wishId: item.id,
          familyId: fixture.family.id,
        });
        const event = await createEvent(ctx, {
          family: fixture.family,
          profileId: fixture.child.profileId,
        });
        const ids: Ids = {
          wishlistId: list.id,
          wishId: item.id,
          eventId: event.id,
          profileId: fixture.adult.profileId,
        };
        const options = request(ids);
        const before = await dbSnapshot(ctx.db);
        denyAll();

        const response = await ctx.app.inject({
          ...options,
          headers: {
            cookie: fixture.managerCookie,
            origin: ctx.config.appUrl,
            [SELECTED_PROFILE_HEADER]: headerOf(fixture),
          },
        });

        expectEnvelope(response, 403, 'FORBIDDEN');
        expect(response.json<unknown>()).toEqual(FORBIDDEN_BODY);
        expect(assertCan).toHaveBeenCalledWith(expect.anything(), action);
        expect(resolveSelectedProfile).not.toHaveBeenCalled();
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  });
});
