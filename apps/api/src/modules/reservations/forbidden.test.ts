import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import type { InjectOptions } from 'fastify';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import { AppError } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { isArchiveCheck } from '../../test/archive.js';
import {
  createChildProfile,
  createReservation,
  createTwoFamilies,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import {
  createOpenedWish,
  expectRefusal,
  sharedReservationsUrl,
  wishlistReservationsUrl,
  GIFTED_RESERVATIONS_URL,
} from '../../test/reservation-requests.js';

// F6 T026, T062 (RS-2), T069 (L-16), C19: SH-3, RS-1…RS-3 — отказ `assertCan` → 403 FORBIDDEN до формата параметра, поиска и
// обращения к репозиторию. Источник: specs/010-reservations/tasks.md T026; contracts/api.md, «Роуты»
// (столбец `assertCan`), «Порядок отказов»; research.md R-7, R-8. Обе роли имеют эти действия: отказ
// даёт только подмена. Мок действует на файл целиком: изоляция — в `shared.test.ts`,
// `cancel.test.ts` с настоящим `assertCan`.

vi.mock('../../authz/policy.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Policy>()),
  assertCan: vi.fn(),
}));

const actual = await vi.importActual<typeof Policy>('../../authz/policy.js');
const assertCan = vi.mocked(policy.assertCan);

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
// Таблицы репозитория броней и видимости; сессия и актор читают другие.
const REPOSITORY_TABLES = /"(reservation|wish|wishlist|wishlist_item|wishlist_share|share_link)"/;

type Target = 'own' | 'sameFamily' | 'otherFamily';
type Ids = { wishlistId: string; wishId: string; reservationId: string };
type Fixture = {
  family: TestFamily;
  member: TestUser;
  cookie: string;
  ids: Record<Target, Ids>;
};

type RouteCase = {
  route: string;
  action: Policy.Action;
  successStatus: number;
  // Поле `Ids`, которое роут принимает.
  param: keyof Ids;
  // RS-1 проверяет формат тела до `assertCan`: не UUID — 400.
  bodyRoute: boolean;
  request: (id: string) => InjectOptions;
};

const ROUTES: readonly RouteCase[] = [
  {
    route: 'SH-3 GET /api/shared-wishlists/:wishlistId/reservations',
    action: 'reservation.view',
    successStatus: 200,
    param: 'wishlistId',
    bodyRoute: false,
    request: (id) => ({ method: 'GET', url: sharedReservationsUrl(id) }),
  },
  {
    route: 'RS-1 POST /api/reservations',
    action: 'reservation.create',
    successStatus: 204,
    param: 'wishId',
    bodyRoute: true,
    request: (id) => ({ method: 'POST', url: '/api/reservations', payload: { wishId: id } }),
  },
  {
    route: 'RS-3 DELETE /api/reservations/:reservationId',
    action: 'reservation.cancel',
    successStatus: 204,
    param: 'reservationId',
    bodyRoute: false,
    request: (id) => ({ method: 'DELETE', url: `/api/reservations/${id}` }),
  },
];

const TARGETS: readonly (readonly [string, string])[] = [
  ['доступный ресурс', 'own'],
  ['чужой ресурс семьи', 'sameFamily'],
  ['ресурс другой семьи', 'otherFamily'],
  ['несуществующий UUID', UNKNOWN_ID],
  ['не UUID', 'not-a-uuid'],
];

describe('F6 T026 C19: SH-3, RS-1, RS-3 — отказ assertCan → 403 FORBIDDEN без обращения к репозиторию', () => {
  let ctx: TestApp;
  const queries: string[] = [];

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    assertCan.mockImplementation(actual.assertCan);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    assertCan.mockReset();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Актор — member семьи А. `own`: вишлист admin открыт актору, бронь — его; `sameFamily`: вишлист
  // самого актора, бронь — admin; `otherFamily`: вишлист и бронь семьи Б.
  async function setup(): Promise<Fixture> {
    const { a, b } = await createTwoFamilies(ctx);
    const own = await createOpenedWish(ctx, {
      family: a.family,
      profileId: a.admin.profileId,
      recipients: [a.member],
    });
    const sameFamily = await createOpenedWish(ctx, {
      family: a.family,
      profileId: a.member.profileId,
      recipients: [a.admin],
    });
    const otherFamily = await createOpenedWish(ctx, {
      family: b.family,
      profileId: b.admin.profileId,
      recipients: [b.member],
    });
    const ownRow = await createReservation(ctx, { wish: own.wish, reserver: a.member });
    const sameRow = await createReservation(ctx, { wish: sameFamily.wish, reserver: a.admin });
    const otherRow = await createReservation(ctx, { wish: otherFamily.wish, reserver: b.member });

    return {
      family: a.family,
      member: a.member,
      cookie: await sessionCookie(ctx, a.member),
      ids: {
        own: { wishlistId: own.list.id, wishId: own.wish.id, reservationId: ownRow.id },
        sameFamily: {
          wishlistId: sameFamily.list.id,
          wishId: sameFamily.wish.id,
          reservationId: sameRow.id,
        },
        otherFamily: {
          wishlistId: otherFamily.list.id,
          wishId: otherFamily.wish.id,
          reservationId: otherRow.id,
        },
      },
    };
  }

  function idOf(fixture: Fixture, target: string, param: keyof Ids): string {
    return target === 'own' || target === 'sameFamily' || target === 'otherFamily'
      ? fixture.ids[target][param]
      : target;
  }

  // Ответ и тексты запросов к таблицам репозитория за время запроса.
  async function send(options: InjectOptions, cookie: string) {
    queries.length = 0;
    // Drizzle вызывает `query` пула и соединения; оба доходят до `pg.Client.prototype.query`.
    const query = Reflect.get(pg.Client.prototype, 'query') as (...args: unknown[]) => unknown;
    const spy = vi.spyOn(pg.Client.prototype, 'query') as unknown as {
      mockImplementation(fn: (this: unknown, ...args: unknown[]) => unknown): void;
      mockRestore(): void;
    };
    spy.mockImplementation(function (this: unknown, ...args: unknown[]) {
      const [config] = args;
      queries.push(typeof config === 'string' ? config : (config as { text: string }).text);
      return query.apply(this, args);
    });
    try {
      const response = await ctx.app.inject({
        ...options,
        headers: { ...options.headers, cookie, origin: ctx.config.appUrl },
      });
      // Проверка перехода в архив (F9 R-3) — запрос хука, а не репозитория роута.
      const own = queries.filter((text) => !isArchiveCheck(text));
      return { response, repository: own.filter((text) => REPOSITORY_TABLES.test(text)) };
    } finally {
      spy.mockRestore();
    }
  }

  function denyAll(): void {
    assertCan.mockImplementation(() => {
      throw new AppError('FORBIDDEN');
    });
  }

  describe.each(ROUTES)('$route', ({ action, successStatus, param, bodyRoute, request }) => {
    it(`F6 T026 контроль: с настоящим assertCan доступный ресурс → ${successStatus}; действие ${action}; запросы репозитория видны`, async () => {
      const fixture = await setup();

      const { response, repository } = await send(request(fixture.ids.own[param]), fixture.cookie);

      expect(response.statusCode, response.body).toBe(successStatus);
      expect(assertCan).toHaveBeenCalledWith(expect.objectContaining({ role: 'member' }), action);
      expect(repository.length).toBeGreaterThan(0);
    });

    it.each(TARGETS.filter(([, target]) => !(bodyRoute && target === 'not-a-uuid')))(
      'F6 T026 C19: assertCan отказывает, %s → 403 FORBIDDEN, запросов репозитория нет, БД без изменений',
      async (_title, target) => {
        const fixture = await setup();
        const before = await dbSnapshot(ctx.db);
        denyAll();

        const { response, repository } = await send(
          request(idOf(fixture, target, param)),
          fixture.cookie,
        );

        expectRefusal(response, 403, 'FORBIDDEN');
        expect(assertCan).toHaveBeenCalledWith(expect.objectContaining({ role: 'member' }), action);
        expect(queries.length).toBeGreaterThan(0);
        expect(repository).toEqual([]);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  });

  it('F6 T026 «Порядок отказов»: RS-1 с невалидным телом → 400 до assertCan; с валидным → 403', async () => {
    const fixture = await setup();
    denyAll();
    const post = (wishId: string) =>
      send({ method: 'POST', url: '/api/reservations', payload: { wishId } }, fixture.cookie);

    expectEnvelope((await post('not-a-uuid')).response, 400, 'VALIDATION_ERROR');
    expect(assertCan).not.toHaveBeenCalled();
    expectRefusal((await post(fixture.ids.own.wishId)).response, 403, 'FORBIDDEN');
  });

  describe('F6 T062 RS-2 GET /api/reservations', () => {
    const list = (cookie: string, query = '') =>
      send({ method: 'GET', url: `/api/reservations${query}` }, cookie);

    it('F6 T062 контроль: с настоящим assertCan → 200 со своей бронью; действие reservation.viewOwn; запросы репозитория видны', async () => {
      const fixture = await setup();

      const { response, repository } = await list(fixture.cookie);

      expect(response.statusCode, response.body).toBe(200);
      expect(response.body).toContain(fixture.ids.own.reservationId);
      expect(assertCan).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'member' }),
        'reservation.viewOwn',
      );
      expect(repository.length).toBeGreaterThan(0);
    });

    it('F6 T062 C19, «Порядок отказов»: assertCan отказывает → 403 FORBIDDEN без запросов репозитория, БД без изменений; испорченный курсор → 400 до assertCan', async () => {
      const fixture = await setup();
      const before = await dbSnapshot(ctx.db);
      denyAll();

      expectEnvelope((await list(fixture.cookie, '?cursor=%25')).response, 400, 'VALIDATION_ERROR');
      expect(assertCan).not.toHaveBeenCalled();

      const { response, repository } = await list(fixture.cookie);

      expectRefusal(response, 403, 'FORBIDDEN');
      expect(assertCan).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'member' }),
        'reservation.viewOwn',
      );
      expect(queries.length).toBeGreaterThan(0);
      expect(repository).toEqual([]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  describe('F6 T069 L-16 GET /api/wishlists/:wishlistId/reservations', () => {
    // Вишлист ребёнка под управлением актора, желание занято.
    async function setupChild() {
      const fixture = await setup();
      const child = await createChildProfile(ctx, fixture.family, fixture.member);
      const { list, wish } = await createOpenedWish(ctx, {
        family: fixture.family,
        profileId: child.profileId,
        recipients: [],
      });
      await createReservation(ctx, { wish, reserver: fixture.member });

      return { ...fixture, child, list, wish };
    }

    const read = (cookie: string, wishlistId: string, profileId?: string) =>
      send(
        {
          method: 'GET',
          url: wishlistReservationsUrl(wishlistId),
          headers: profileId === undefined ? {} : { [SELECTED_PROFILE_HEADER]: profileId },
        },
        cookie,
      );

    it('F6 T069 контроль: с настоящим assertCan вишлист ребёнка → 200; действие reservation.view; запросы репозитория видны', async () => {
      const f = await setupChild();

      const { response, repository } = await read(f.cookie, f.list.id, f.child.profileId);

      expect(response.statusCode, response.body).toBe(200);
      expect(response.body).toContain(f.wish.id);
      expect(assertCan).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'member' }),
        'reservation.view',
      );
      expect(repository.length).toBeGreaterThan(0);
    });

    it('F6 T069 C19, «Порядок отказов»: assertCan отказывает → 403 FORBIDDEN раньше выбранного профиля, своего профиля и формата :wishlistId; запросов репозитория нет, БД без изменений', async () => {
      const f = await setupChild();
      const before = await dbSnapshot(ctx.db);
      denyAll();

      for (const [wishlistId, profileId] of [
        [f.list.id, f.child.profileId],
        [f.list.id, undefined],
        [f.list.id, 'not-a-uuid'],
        [f.list.id, UNKNOWN_ID],
        [f.ids.sameFamily.wishlistId, undefined],
        [f.ids.otherFamily.wishlistId, f.child.profileId],
        [UNKNOWN_ID, f.child.profileId],
        ['not-a-uuid', f.child.profileId],
      ] as const) {
        assertCan.mockClear();
        const { response, repository } = await read(f.cookie, wishlistId, profileId);

        expectRefusal(response, 403, 'FORBIDDEN');
        expect(assertCan.mock.calls).toEqual([
          [expect.objectContaining({ role: 'member' }), 'reservation.view'],
        ]);
        expect(queries.length).toBeGreaterThan(0);
        expect(repository).toEqual([]);
        // Выбранный профиль ищется после assertCan: ни один запрос не читает управляющего.
        expect(queries.filter((text) => text.includes('"managed_by_profile_id"'))).toEqual([]);
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  // F9 T041. Источник: specs/011-gift-history/tasks.md T041; contracts/api.md RS-4, «Порядок отказов».
  describe('F9 T041 RS-4 GET /api/reservations/gifted', () => {
    const list = (cookie: string, query = '') =>
      send({ method: 'GET', url: `${GIFTED_RESERVATIONS_URL}${query}` }, cookie);

    async function setupGifted() {
      const fixture = await setup();
      await ctx.db.$client.query(`UPDATE reservation SET status = 'gifted'`);

      return fixture;
    }

    it('F9 T041 FR-044 контроль: с настоящим assertCan → 200 со своей подаренной; действие reservation.viewOwn; запросы репозитория видны', async () => {
      const fixture = await setupGifted();

      const { response, repository } = await list(fixture.cookie);

      expect(response.statusCode, response.body).toBe(200);
      expect(response.body).toContain(fixture.ids.own.reservationId);
      expect(assertCan).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'member' }),
        'reservation.viewOwn',
      );
      expect(repository.length).toBeGreaterThan(0);
    });

    it('F9 T041 C19, FR-044, «Порядок отказов»: assertCan отказывает → 403 FORBIDDEN без запросов репозитория, БД без изменений; испорченный курсор → 400 до assertCan', async () => {
      const fixture = await setupGifted();
      const before = await dbSnapshot(ctx.db);
      denyAll();

      expectEnvelope((await list(fixture.cookie, '?cursor=%25')).response, 400, 'VALIDATION_ERROR');
      expect(assertCan).not.toHaveBeenCalled();

      const { response, repository } = await list(fixture.cookie);

      expectRefusal(response, 403, 'FORBIDDEN');
      expect(assertCan).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'member' }),
        'reservation.viewOwn',
      );
      expect(queries.length).toBeGreaterThan(0);
      expect(repository).toEqual([]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });
});
