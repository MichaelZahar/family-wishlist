import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import type { InjectOptions } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import type * as SelectedProfileModule from '../../authz/selected-profile.js';
import * as selectedProfile from '../../authz/selected-profile.js';
import { AppError } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { createEvent, createTwoFamilies, resetDb, sessionCookie } from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import {
  createProfileIsolationFixture,
  type ProfileIsolationFixture,
} from '../../test/selected-profile.js';

// F4 T060, C19, R-22. Источник: specs/003-wishlists/tasks.md T060; contracts/api.md «Общие
// правила» («Порядок отказов», «403 FORBIDDEN — отказ assertCan … проверяется тестом с подменой
// assertCan»), EV-1…EV-5; research.md R-1, R-2, R-22. В F4 обе роли имеют все действия: отказ
// `assertCan` получить можно только подменой. Мок действует на файл целиком; тесты изоляции
// EV-3…EV-5 лежат отдельно и идут с настоящим `assertCan`. Отказ ДОЛЖЕН наступать до проверки
// формата `eventId` и поиска: ответ одинаков для своего, чужого и невалидного идентификатора.

vi.mock('../../authz/policy.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Policy>()),
  assertCan: vi.fn(),
}));

// F8 T014 C19: шпион поверх настоящей функции — по нему видно, что заголовок `X-Profile-Id` не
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
const INPUT = { type: 'birthday', title: 'Событие при отказе', date: '2099-06-15', yearly: true };

function denyAll(): void {
  assertCan.mockImplementation(() => {
    throw new AppError('FORBIDDEN');
  });
}

type Fixture = Awaited<ReturnType<typeof setupFixture>>;

async function setupFixture(ctx: TestApp) {
  const { a, b } = await createTwoFamilies(ctx);
  const own = await createEvent(ctx, {
    family: a.family,
    profileId: a.member.profileId,
    title: 'Своё событие',
  });
  const sameFamily = await createEvent(ctx, {
    family: a.family,
    profileId: a.admin.profileId,
    title: 'Событие другого профиля семьи',
  });
  const otherFamily = await createEvent(ctx, {
    family: b.family,
    profileId: b.admin.profileId,
    title: 'Событие другой семьи',
  });

  return { own, sameFamily, otherFamily, cookie: await sessionCookie(ctx, a.member) };
}

const TARGETS = [
  ['своё событие', 'own'],
  ['событие другого профиля семьи', 'sameFamily'],
  ['событие другой семьи', 'otherFamily'],
  ['несуществующий UUID', UNKNOWN_ID],
  ['eventId не в формате UUID', 'not-a-uuid'],
] as const;

function targetId(fixture: Fixture, key: string): string {
  return key === 'own' || key === 'sameFamily' || key === 'otherFamily' ? fixture[key].id : key;
}

type RouteCase = {
  route: string;
  action: Policy.Action;
  successStatus: number;
  request: (eventId: string) => InjectOptions;
};

const LIST_ROUTES: RouteCase[] = [
  {
    route: 'EV-1 GET /api/events',
    action: 'event.view',
    successStatus: 200,
    request: () => ({ method: 'GET', url: '/api/events' }),
  },
  {
    route: 'EV-2 POST /api/events',
    action: 'event.edit',
    successStatus: 201,
    request: () => ({ method: 'POST', url: '/api/events', payload: INPUT }),
  },
];

const PATH_ROUTES: RouteCase[] = [
  {
    route: 'EV-3 GET /api/events/:eventId',
    action: 'event.view',
    successStatus: 200,
    request: (eventId) => ({ method: 'GET', url: `/api/events/${eventId}` }),
  },
  {
    route: 'EV-4 PUT /api/events/:eventId',
    action: 'event.edit',
    successStatus: 200,
    request: (eventId) => ({ method: 'PUT', url: `/api/events/${eventId}`, payload: INPUT }),
  },
  {
    route: 'EV-5 DELETE /api/events/:eventId',
    action: 'event.edit',
    successStatus: 204,
    request: (eventId) => ({ method: 'DELETE', url: `/api/events/${eventId}` }),
  },
];

describe('F4 T060 C19, R-22: отказ assertCan → 403 FORBIDDEN до формата и поиска (EV-1…EV-5)', () => {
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
    for (const item of [fixture.own, fixture.sameFamily, fixture.otherFamily]) {
      expect(response.body).not.toContain(item.title);
      expect(response.body).not.toContain(item.id);
    }
    expect(assertCan).toHaveBeenCalledWith(expect.anything(), action);
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  }

  describe.each([...LIST_ROUTES, ...PATH_ROUTES])(
    'F4 T060 $route',
    ({ action, successStatus, request }) => {
      it(`F4 T060 контроль: с настоящим assertCan своё событие → ${successStatus}; проверено действие ${action}`, async () => {
        const fixture = await setupFixture(ctx);

        const response = await send(request(fixture.own.id), fixture.cookie);

        expect(response.statusCode).toBe(successStatus);
        expect(assertCan).toHaveBeenCalledWith(expect.objectContaining({ role: 'member' }), action);
      });
    },
  );

  describe.each(LIST_ROUTES)('F4 T060 $route', ({ action, request }) => {
    it('F4 T060 C19: assertCan отказывает → 403 FORBIDDEN, данных нет, БД без изменений', async () => {
      const fixture = await setupFixture(ctx);

      await expectForbidden(fixture, request(fixture.own.id), action);
    });
  });

  describe.each(PATH_ROUTES)('F4 T060 $route', ({ action, request }) => {
    it.each(TARGETS)(
      'F4 T060 C19, R-2: assertCan отказывает, %s → 403 FORBIDDEN, данных нет, БД без изменений',
      async (_title, key) => {
        const fixture = await setupFixture(ctx);

        await expectForbidden(fixture, request(targetId(fixture, key)), action);
      },
    );
  });
});

// F8 T014 C19 (/speckit-analyze, C1). Источник: specs/007-child-profiles/tasks.md T014;
// contracts/api.md, «Общие правила» («Действие проверяет assertCan … до чтения заголовка
// X-Profile-Id»), «Порядок отказов» (L-, EV-); research.md, R-3, R-13. Отказ `assertCan` — до
// заголовка: с `X-Profile-Id` чужого профиля и не-UUID ответ `403`, не `404`;
// `resolveSelectedProfile` не вызван. До перевода EV-1…EV-5 (T018) роуты заголовок не читают — эта
// часть проходит; падение подтверждает поломка P-8 после T018 (`backend-dev`:
// `resolveSelectedProfile` до `assertCan`).
describe('F8 T014 C19 EV-1…EV-5: отказ assertCan → 403 FORBIDDEN до X-Profile-Id', () => {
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
    ['EV-1', 'event.view', () => ({ method: 'GET', url: '/api/events' })],
    ['EV-2', 'event.edit', () => ({ method: 'POST', url: '/api/events', payload: INPUT })],
    ['EV-3', 'event.view', (ids) => ({ method: 'GET', url: `/api/events/${ids.eventId}` })],
    [
      'EV-4',
      'event.edit',
      (ids) => ({ method: 'PUT', url: `/api/events/${ids.eventId}`, payload: INPUT }),
    ],
    ['EV-5', 'event.edit', (ids) => ({ method: 'DELETE', url: `/api/events/${ids.eventId}` })],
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
      'F8 T014 C19: assertCan отказывает, X-Profile-Id — %s → 403 FORBIDDEN, resolveSelectedProfile не вызван, БД без изменений',
      async (_title, headerOf) => {
        const fixture = await createProfileIsolationFixture(ctx);
        const event = await createEvent(ctx, {
          family: fixture.family,
          profileId: fixture.child.profileId,
        });
        const ids: Ids = {
          wishlistId: '',
          wishId: '',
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
