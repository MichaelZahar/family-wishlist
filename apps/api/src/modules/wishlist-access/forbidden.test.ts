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
  addMember,
  createShareLink,
  createTwoFamilies,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
} from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import {
  createProfileIsolationFixture,
  type ProfileIsolationFixture,
} from '../../test/selected-profile.js';

// F5 T024, T042, C19, R-22 (L-11…L-15). Источник: specs/006-wishlist-access/tasks.md T024, T042;
// contracts/api.md, «Общие правила» («403 FORBIDDEN — отказ assertCan … проверяется тестом с
// подменой assertCan (C19)»), «Роуты» (столбец `assertCan`); research.md R-2, R-3, R-22. В F5 обе
// роли имеют действия владельца: отказ `assertCan` получить можно только подменой. Мок действует на
// файл целиком, поэтому тесты изоляции из `ISOLATION_COVERED_ROUTES` лежат отдельно и идут с
// настоящим `assertCan`. Отказ ДОЛЖЕН наступать до проверки формата параметров пути и поиска: ответ
// одинаков для своего, чужого и невалидного идентификатора.

vi.mock('../../authz/policy.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Policy>()),
  assertCan: vi.fn(),
}));

// F8 T015 C19: шпион поверх настоящей функции — по нему видно, что заголовок `X-Profile-Id` не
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

// Актор — member семьи А, владелец своего вишлиста `own`, открытого получателю `recipient`;
// `candidate` — профиль без доступа. Вишлисты другого профиля семьи и другой семьи — для перебора
// параметра пути.
async function setupFixture(ctx: TestApp) {
  const { a, b } = await createTwoFamilies(ctx);
  const recipient = await addMember(ctx, a.family, { displayName: 'Получатель' });
  const candidate = await addMember(ctx, a.family, { displayName: 'Кандидат' });
  const own = await createWishlist(ctx, {
    family: a.family,
    profileId: a.member.profileId,
    title: 'Свой вишлист',
  });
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
  for (const list of [own, sameFamily]) {
    await shareWishlist(ctx, {
      family: a.family,
      wishlistId: list.id,
      profileId: recipient.profileId,
    });
  }
  await shareWishlist(ctx, {
    family: b.family,
    wishlistId: otherFamily.id,
    profileId: b.member.profileId,
  });
  // T042: активные ссылки — отказ L-14, L-15 их не отзывает (снимок БД без изменений).
  await createShareLink(ctx, { family: a.family, wishlistId: own.id });
  await createShareLink(ctx, { family: a.family, wishlistId: sameFamily.id });
  await createShareLink(ctx, { family: b.family, wishlistId: otherFamily.id });

  return {
    own,
    sameFamily,
    otherFamily,
    recipient,
    candidate,
    otherFamilyMember: b.member,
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

// L-13, параметр profileId: получатель своего вишлиста, профиль без доступа, профиль другой семьи,
// несуществующий, не-UUID.
const PROFILE_TARGETS = [
  ['получатель своего вишлиста', 'recipient'],
  ['профиль без доступа', 'candidate'],
  ['профиль другой семьи', 'otherFamilyMember'],
  ['несуществующий UUID', UNKNOWN_ID],
  ['profileId не в формате UUID', 'not-a-uuid'],
] as const;

function profileTargetId(fixture: Fixture, key: string): string {
  return key === 'recipient' || key === 'candidate' || key === 'otherFamilyMember'
    ? fixture[key].profileId
    : key;
}

type RouteCase = {
  route: string;
  // Действие, которое роут проверяет (contracts/api.md, «Роуты», столбец `assertCan`).
  action: Policy.Action;
  successStatus: number;
  request: (fixture: Fixture, id: string) => InjectOptions;
};

// Параметр wishlistId.
const PATH_ROUTES: RouteCase[] = [
  {
    route: 'L-11 GET /api/wishlists/:wishlistId/access',
    action: 'wishlistAccess.view',
    successStatus: 200,
    request: (_fixture, wishlistId) => ({
      method: 'GET',
      url: `/api/wishlists/${wishlistId}/access`,
    }),
  },
  {
    route: 'L-12 POST /api/wishlists/:wishlistId/shares',
    action: 'wishlistShare.edit',
    successStatus: 204,
    request: (fixture, wishlistId) => ({
      method: 'POST',
      url: `/api/wishlists/${wishlistId}/shares`,
      payload: { profileIds: [fixture.candidate.profileId] },
    }),
  },
  {
    route: 'L-13 DELETE /api/wishlists/:wishlistId/shares/:profileId (wishlistId)',
    action: 'wishlistShare.edit',
    successStatus: 204,
    request: (fixture, wishlistId) => ({
      method: 'DELETE',
      url: `/api/wishlists/${wishlistId}/shares/${fixture.recipient.profileId}`,
    }),
  },
  // F5 T042: L-14, L-15 (R-3, C19). Отказ assertCan — до формата параметра и поиска: ссылка не
  // выпускается и не отзывается (БД без изменений).
  {
    route: 'L-14 POST /api/wishlists/:wishlistId/link',
    action: 'shareLink.edit',
    successStatus: 201,
    request: (_fixture, wishlistId) => ({
      method: 'POST',
      url: `/api/wishlists/${wishlistId}/link`,
    }),
  },
  {
    route: 'L-15 DELETE /api/wishlists/:wishlistId/link',
    action: 'shareLink.edit',
    successStatus: 204,
    request: (_fixture, wishlistId) => ({
      method: 'DELETE',
      url: `/api/wishlists/${wishlistId}/link`,
    }),
  },
];

// Параметр profileId L-13; wishlistId — свой вишлист. Контроль — получатель своего вишлиста.
const PROFILE_ROUTE: RouteCase = {
  route: 'L-13 DELETE /api/wishlists/:wishlistId/shares/:profileId (profileId)',
  action: 'wishlistShare.edit',
  successStatus: 204,
  request: (fixture, profileId) => ({
    method: 'DELETE',
    url: `/api/wishlists/${fixture.own.id}/shares/${profileId}`,
  }),
};

describe('F5 T024 C19, R-22: L-11…L-13 — отказ assertCan → 403 FORBIDDEN до формата и поиска', () => {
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
    for (const list of [fixture.own, fixture.sameFamily, fixture.otherFamily]) {
      expect(response.body).not.toContain(list.title);
      expect(response.body).not.toContain(list.id);
    }
    expect(response.body).not.toContain(fixture.recipient.displayName);
    expect(assertCan).toHaveBeenCalledWith(expect.anything(), action);
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  }

  describe.each(PATH_ROUTES)('$route', ({ action, successStatus, request }) => {
    it(`F5 T024 контроль: с настоящим assertCan свой вишлист → ${successStatus}; проверено действие ${action}`, async () => {
      const fixture = await setupFixture(ctx);

      const response = await send(request(fixture, fixture.own.id), fixture.cookie);

      expect(response.statusCode).toBe(successStatus);
      expect(assertCan).toHaveBeenCalledWith(expect.objectContaining({ role: 'member' }), action);
    });

    it.each(TARGETS)(
      'F5 T024 C19, R-3: assertCan отказывает, %s → 403 FORBIDDEN, данных нет, БД без изменений',
      async (_title, key) => {
        const fixture = await setupFixture(ctx);

        await expectForbidden(fixture, request(fixture, targetId(fixture, key)), action);
      },
    );
  });

  describe(PROFILE_ROUTE.route, () => {
    it(`F5 T024 контроль: с настоящим assertCan получатель своего вишлиста → ${PROFILE_ROUTE.successStatus}; проверено действие ${PROFILE_ROUTE.action}`, async () => {
      const fixture = await setupFixture(ctx);

      const response = await send(
        PROFILE_ROUTE.request(fixture, fixture.recipient.profileId),
        fixture.cookie,
      );

      expect(response.statusCode).toBe(PROFILE_ROUTE.successStatus);
      expect(assertCan).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'member' }),
        PROFILE_ROUTE.action,
      );
    });

    it.each(PROFILE_TARGETS)(
      'F5 T024 C19, R-3: assertCan отказывает, %s → 403 FORBIDDEN, данных нет, БД без изменений',
      async (_title, key) => {
        const fixture = await setupFixture(ctx);

        await expectForbidden(
          fixture,
          PROFILE_ROUTE.request(fixture, profileTargetId(fixture, key)),
          PROFILE_ROUTE.action,
        );
      },
    );
  });

  it('F5 T024 R-3: L-12 с невалидным телом → 400 до assertCan; отказ assertCan с валидным телом → 403', async () => {
    const fixture = await setupFixture(ctx);
    denyAll();

    const invalid = await send(
      {
        method: 'POST',
        url: `/api/wishlists/${fixture.own.id}/shares`,
        payload: { profileIds: [] },
      },
      fixture.cookie,
    );
    expectEnvelope(invalid, 400, 'VALIDATION_ERROR');
    expect(assertCan).not.toHaveBeenCalled();

    const valid = await send(
      {
        method: 'POST',
        url: `/api/wishlists/${fixture.own.id}/shares`,
        payload: { profileIds: [fixture.candidate.profileId] },
      },
      fixture.cookie,
    );
    expectEnvelope(valid, 403, 'FORBIDDEN');
    expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'wishlistShare.edit');
  });
});

// F8 T015 C19 (/speckit-analyze, C1). Источник: specs/007-child-profiles/tasks.md T015;
// contracts/api.md, «Общие правила» («Действие проверяет assertCan … до чтения заголовка
// X-Profile-Id»), «Порядок отказов» (L-, EV-); research.md, R-3, R-13. Отказ `assertCan` — до
// заголовка: с `X-Profile-Id` чужого профиля и не-UUID ответ `403`, не `404`;
// `resolveSelectedProfile` не вызван. До перевода L-11…L-15 (T019) роуты заголовок не читают — эта
// часть проходит; падение подтверждает поломка P-8 после T019 (`backend-dev`:
// `resolveSelectedProfile` до `assertCan`).
describe('F8 T015 C19 L-11…L-15: отказ assertCan → 403 FORBIDDEN до X-Profile-Id', () => {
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
    [
      'L-11',
      'wishlistAccess.view',
      (ids) => ({ method: 'GET', url: `/api/wishlists/${ids.wishlistId}/access` }),
    ],
    [
      'L-12',
      'wishlistShare.edit',
      (ids) => ({
        method: 'POST',
        url: `/api/wishlists/${ids.wishlistId}/shares`,
        payload: { profileIds: [ids.profileId] },
      }),
    ],
    [
      'L-13',
      'wishlistShare.edit',
      (ids) => ({
        method: 'DELETE',
        url: `/api/wishlists/${ids.wishlistId}/shares/${ids.profileId}`,
      }),
    ],
    [
      'L-14',
      'shareLink.edit',
      (ids) => ({ method: 'POST', url: `/api/wishlists/${ids.wishlistId}/link` }),
    ],
    [
      'L-15',
      'shareLink.edit',
      (ids) => ({ method: 'DELETE', url: `/api/wishlists/${ids.wishlistId}/link` }),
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
      'F8 T015 C19: assertCan отказывает, X-Profile-Id — %s → 403 FORBIDDEN, resolveSelectedProfile не вызван, БД без изменений',
      async (_title, headerOf) => {
        const fixture = await createProfileIsolationFixture(ctx);
        const list = await createWishlist(ctx, {
          family: fixture.family,
          profileId: fixture.child.profileId,
        });
        await shareWishlist(ctx, {
          family: fixture.family,
          wishlistId: list.id,
          profileId: fixture.adult.profileId,
        });
        await createShareLink(ctx, { family: fixture.family, wishlistId: list.id });
        const ids: Ids = {
          wishlistId: list.id,
          wishId: '',
          eventId: '',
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
