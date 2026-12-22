import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import type { InjectOptions } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import type * as SelectedProfileModule from '../../authz/selected-profile.js';
import * as selectedProfile from '../../authz/selected-profile.js';
import { wish } from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { createTwoFamilies, createWish, resetDb, sessionCookie } from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import {
  createProfileIsolationFixture,
  type ProfileIsolationFixture,
} from '../../test/selected-profile.js';

// F2 T030, C19. Источник: specs/002-wish-pool/tasks.md T030; contracts/api.md «Общие правила»
// («Порядок отказов», «403 FORBIDDEN — отказ assertCan … проверяется тестом с подменой
// assertCan»), W-3 «Уточнения»; research.md R-2, R-18.
// В F2 обе роли имеют оба действия: отказ `assertCan` получить можно только подменой. Мок действует
// на файл целиком, поэтому тесты изоляции (`get.test.ts`) лежат отдельно и идут с настоящим
// `assertCan`. Отказ `assertCan` ДОЛЖЕН наступать до проверки формата `wishId` и поиска:
// ответ одинаков для своего, чужого и невалидного идентификатора.

vi.mock('../../authz/policy.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Policy>()),
  assertCan: vi.fn(),
}));

// F8 T012 C19: шпион поверх настоящей функции — по нему видно, что заголовок `X-Profile-Id` не
// прочитан и запроса к `profile` нет до отказа `assertCan`.
vi.mock('../../authz/selected-profile.js', async (importOriginal) => {
  const original = await importOriginal<typeof SelectedProfileModule>();

  return { ...original, resolveSelectedProfile: vi.fn(original.resolveSelectedProfile) };
});

const actual = await vi.importActual<typeof Policy>('../../authz/policy.js');
const assertCan = vi.mocked(policy.assertCan);
const resolveSelectedProfile = vi.mocked(selectedProfile.resolveSelectedProfile);

function denyAll(): void {
  assertCan.mockImplementation(() => {
    throw new AppError('FORBIDDEN');
  });
}

describe('F2 T030 C19 W-3: отказ assertCan → 403 FORBIDDEN до формата и поиска', () => {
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

  function getWish(wishId: string, cookie: string) {
    return ctx.app.inject({ method: 'GET', url: `/api/wishes/${wishId}`, headers: { cookie } });
  }

  async function setup() {
    const { a, b } = await createTwoFamilies(ctx);
    const own = await createWish(ctx, { family: a.family, profileId: a.member.profileId });
    const sameFamily = await createWish(ctx, { family: a.family, profileId: a.admin.profileId });
    const otherFamily = await createWish(ctx, { family: b.family, profileId: b.admin.profileId });

    return { own, sameFamily, otherFamily, cookie: await sessionCookie(ctx, a.member) };
  }

  it('F2 T030 контроль: с настоящим assertCan своё желание → 200 — роут W-3 существует', async () => {
    const { own, cookie } = await setup();

    const response = await getWish(own.id, cookie);

    expect(response.statusCode).toBe(200);
    expect(assertCan).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'member' }),
      'wishPool.view',
    );
  });

  it.each([
    ['своё желание', 'own'],
    ['желание другого профиля семьи', 'sameFamily'],
    ['желание другой семьи', 'otherFamily'],
    ['несуществующий UUID', '00000000-0000-4000-8000-000000000000'],
    ['wishId не в формате UUID', 'not-a-uuid'],
  ] as const)(
    'F2 T030 C19, R-2: assertCan отказывает, %s → 403 FORBIDDEN, данных желания нет, БД без изменений',
    async (_title, key) => {
      const wishes = await setup();
      const wishId = key in wishes ? wishes[key as 'own' | 'sameFamily' | 'otherFamily'].id : key;
      const before = await dbSnapshot(ctx.db);
      denyAll();

      const response = await getWish(wishId, wishes.cookie);

      expectEnvelope(response, 403, 'FORBIDDEN');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
      });
      for (const item of [wishes.own, wishes.sameFamily, wishes.otherFamily]) {
        expect(response.body).not.toContain(item.title);
      }
      expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'wishPool.view');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    },
  );
});

// F2 T036, T041, C19. Источник: specs/002-wish-pool/tasks.md T036, T041; contracts/api.md
// «Общие правила» («Порядок отказов»), W-4, W-5 «Уточнения»; research.md R-2, R-18.
// Отказ `assertCan` для W-4 и W-5 — до формата `wishId` и условного UPDATE: ответ одинаков для
// своего, чужого и невалидного идентификатора, строка не изменилась (`deleted_at` остался NULL).
describe.each([
  ['T036', 'W-4', 'PUT', { title: 'Изменено при отказе' }],
  ['T041', 'W-5', 'DELETE', undefined],
] as const)(
  'F2 %s C19 %s: отказ assertCan → 403 FORBIDDEN до формата и поиска',
  (task, route, method, payload) => {
    let ctx: TestApp;

    beforeAll(async () => {
      ctx = await createTestApp();
    });

    beforeEach(async () => {
      await resetDb(ctx.db);
      assertCan.mockImplementation(actual.assertCan);
    });

    afterEach(() => {
      assertCan.mockReset();
    });

    afterAll(async () => {
      await resetDb(ctx.db);
      await ctx.close();
    });

    function send(wishId: string, cookie: string) {
      return ctx.app.inject({
        method,
        url: `/api/wishes/${wishId}`,
        headers: { cookie, origin: ctx.config.appUrl },
        ...(payload === undefined ? {} : { payload }),
      });
    }

    async function setup() {
      const { a, b } = await createTwoFamilies(ctx);
      const own = await createWish(ctx, { family: a.family, profileId: a.member.profileId });
      const sameFamily = await createWish(ctx, { family: a.family, profileId: a.admin.profileId });
      const otherFamily = await createWish(ctx, { family: b.family, profileId: b.admin.profileId });

      return { own, sameFamily, otherFamily, cookie: await sessionCookie(ctx, a.member) };
    }

    it(`F2 ${task} контроль: с настоящим assertCan своё желание → 2xx — роут ${route} существует`, async () => {
      const { own, cookie } = await setup();

      const response = await send(own.id, cookie);

      expect(response.statusCode).toBe(method === 'PUT' ? 200 : 204);
      expect(assertCan).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'member' }),
        'wishPool.edit',
      );
    });

    it.each([
      ['своё желание', 'own'],
      ['желание другого профиля семьи', 'sameFamily'],
      ['желание другой семьи', 'otherFamily'],
      ['несуществующий UUID', '00000000-0000-4000-8000-000000000000'],
      ['wishId не в формате UUID', 'not-a-uuid'],
    ] as const)(
      `F2 ${task} C19, R-2: assertCan отказывает, %s → 403 FORBIDDEN, данных желания нет, БД без изменений`,
      async (_title, key) => {
        const wishes = await setup();
        const wishId = key in wishes ? wishes[key as 'own' | 'sameFamily' | 'otherFamily'].id : key;
        const before = await dbSnapshot(ctx.db);
        denyAll();

        const response = await send(wishId, wishes.cookie);

        expectEnvelope(response, 403, 'FORBIDDEN');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
        });
        for (const item of [wishes.own, wishes.sameFamily, wishes.otherFamily]) {
          expect(response.body).not.toContain(item.title);
        }
        expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'wishPool.edit');
        // Строки желаний не изменились, deleted_at остался NULL.
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  },
);

// F2 R-2 (ревью T058), C19. Источник: contracts/api.md W-1, W-2, «Общие правила» («Порядок
// отказов», «403 FORBIDDEN — отказ assertCan … проверяется тестом с подменой assertCan»);
// research.md R-2, R-18. Отказ `assertCan` на W-1 — без данных пула; на W-2 — строк желаний
// не прибавилось.
describe('F2 R-2 C19 W-1, W-2: отказ assertCan → 403 FORBIDDEN', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    assertCan.mockImplementation(actual.assertCan);
  });

  afterEach(() => {
    assertCan.mockReset();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  const NEW_TITLE = 'Создано при отказе';

  function getPool(cookie: string) {
    return ctx.app.inject({ method: 'GET', url: '/api/wishes', headers: { cookie } });
  }

  function createOne(cookie: string) {
    return ctx.app.inject({
      method: 'POST',
      url: '/api/wishes',
      headers: { cookie, origin: ctx.config.appUrl },
      payload: { title: NEW_TITLE },
    });
  }

  async function setup() {
    const { a, b } = await createTwoFamilies(ctx);
    const own = await createWish(ctx, { family: a.family, profileId: a.member.profileId });
    const sameFamily = await createWish(ctx, { family: a.family, profileId: a.admin.profileId });
    const otherFamily = await createWish(ctx, { family: b.family, profileId: b.admin.profileId });

    return { own, sameFamily, otherFamily, cookie: await sessionCookie(ctx, a.member) };
  }

  it('F2 R-2 контроль: с настоящим assertCan W-1 → 200 со своим желанием, assertCan вызван с wishPool.view', async () => {
    const { own, cookie } = await setup();

    const response = await getPool(cookie);

    expect(response.statusCode).toBe(200);
    expect(response.body).toContain(own.title);
    expect(assertCan).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'member' }),
      'wishPool.view',
    );
  });

  it('F2 R-2 контроль: с настоящим assertCan W-2 → 201, assertCan вызван с wishPool.edit', async () => {
    const { cookie } = await setup();

    const response = await createOne(cookie);

    expect(response.statusCode).toBe(201);
    expect(assertCan).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'member' }),
      'wishPool.edit',
    );
  });

  it('F2 R-2 C19 W-1: assertCan отказывает → 403 FORBIDDEN, данных пула нет, БД без изменений', async () => {
    const wishes = await setup();
    const before = await dbSnapshot(ctx.db);
    denyAll();

    const response = await getPool(wishes.cookie);

    expectEnvelope(response, 403, 'FORBIDDEN');
    expect(response.json<unknown>()).toEqual({
      error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
    });
    for (const item of [wishes.own, wishes.sameFamily, wishes.otherFamily]) {
      expect(response.body).not.toContain(item.title);
      expect(response.body).not.toContain(item.id);
    }
    expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'wishPool.view');
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  });

  it('F2 R-2 C19 W-2: assertCan отказывает → 403 FORBIDDEN, желание не создано, БД без изменений', async () => {
    const { cookie } = await setup();
    const before = await dbSnapshot(ctx.db);
    const wishesBefore = await ctx.db.select({ id: wish.id }).from(wish);
    denyAll();

    const response = await createOne(cookie);

    expectEnvelope(response, 403, 'FORBIDDEN');
    expect(response.json<unknown>()).toEqual({
      error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
    });
    expect(response.body).not.toContain(NEW_TITLE);
    expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'wishPool.edit');
    expect(await ctx.db.select({ id: wish.id }).from(wish)).toHaveLength(wishesBefore.length);
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  });
});

// F8 T012 C19 (/speckit-analyze, C1). Источник: specs/007-child-profiles/tasks.md T012;
// contracts/api.md, «Общие правила» («Действие проверяет assertCan … до чтения заголовка
// X-Profile-Id»), «Порядок отказов» (W-); research.md, R-3, R-13. Отказ `assertCan` — до заголовка:
// с `X-Profile-Id` чужого профиля и не-UUID ответ `403`, не `404`; `resolveSelectedProfile` не
// вызван. До перевода W-1…W-5 (T016) роуты заголовок не читают — эта часть проходит; падение
// подтверждает поломка P-8 после T016 (`backend-dev`: `resolveSelectedProfile` до `assertCan`).
describe('F8 T012 C19 W-1…W-5: отказ assertCan → 403 FORBIDDEN до X-Profile-Id', () => {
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

  const ROUTES: readonly (readonly [string, Policy.Action, (wishId: string) => InjectOptions])[] = [
    ['W-1', 'wishPool.view', () => ({ method: 'GET', url: '/api/wishes' })],
    [
      'W-2',
      'wishPool.edit',
      () => ({ method: 'POST', url: '/api/wishes', payload: { title: 'Создано при отказе' } }),
    ],
    ['W-3', 'wishPool.view', (wishId) => ({ method: 'GET', url: `/api/wishes/${wishId}` })],
    [
      'W-4',
      'wishPool.edit',
      (wishId) => ({
        method: 'PUT',
        url: `/api/wishes/${wishId}`,
        payload: { title: 'Изменено при отказе' },
      }),
    ],
    ['W-5', 'wishPool.edit', (wishId) => ({ method: 'DELETE', url: `/api/wishes/${wishId}` })],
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
      'F8 T012 C19: assertCan отказывает, X-Profile-Id — %s → 403 FORBIDDEN, resolveSelectedProfile не вызван, БД без изменений',
      async (_title, headerOf) => {
        const fixture = await createProfileIsolationFixture(ctx);
        const childWish = await createWish(ctx, {
          family: fixture.family,
          profileId: fixture.child.profileId,
        });
        const options = request(childWish.id);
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
        expect(response.json<unknown>()).toEqual({
          error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
        });
        expect(assertCan).toHaveBeenCalledWith(expect.anything(), action);
        expect(resolveSelectedProfile).not.toHaveBeenCalled();
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  });
});
