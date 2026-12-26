import type { FastifyServerOptions } from 'fastify';
import type * as FastifyModule from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  ARCHIVE_DAY,
  createDatedList,
  giftState,
  setDay,
  statusOf,
  visitWith,
} from '../../test/archive.js';
import {
  addMember,
  createFamily,
  createGuestReservation,
  createWish,
  resetDb,
  sessionCookie,
} from '../../test/factories.js';
import { send } from '../../test/family-requests.js';
import {
  cancelGuestReservation,
  getGuestReservation,
  getReservedWishes,
  guestReserve,
  guestSend,
  newReservationToken,
} from '../../test/guest-reservation-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { isIsolationExempt, listRoutes, routeKey, type ListedRoute } from '../../test/routes.js';

// F9 T019, тест-страж R-3: переход выполняет каждый роут. Источник: specs/011-gift-history/tasks.md
// T019; spec.md FR-001, FR-004, FR-045; research.md R-3, S-1, S-9. Новый роут под `/api/` с сессией
// проверяется сам; роут с `config.session` ДОЛЖЕН получить строку с причиной в `SESSION_EXEMPT`, роут с
// `config.archive: 'optional'` — в `OPTIONAL_ROUTES`: иначе тест падает.

const GUEST = 'гость: переход выполняет установление субъекта; случаи G-1…G-5 ниже';

// Роуты вне `/api/auth`, у которых хук сессии актора не заполняет или не продлевает.
const SESSION_EXEMPT: Readonly<Record<string, string>> = {
  'GET /api/health': 'проверка доступности: данных семьи не читает (N-AVL-02)',
  'GET /api/public/wishlist': GUEST,
  'GET /api/public/wishlist/reserved': GUEST,
  'POST /api/public/reservations': GUEST,
  'GET /api/public/reservation': GUEST,
  'DELETE /api/public/reservation': GUEST,
};

// Таблица R-3, «Работают при сбое»: E-1…E-11, E-13, CH-1…CH-3, W-6.
const OPTIONAL_ROUTES = [
  'POST /api/register',
  'GET /api/me',
  'PATCH /api/me',
  'GET /api/family/members',
  'POST /api/family/members/:profileId/password-reset',
  'GET /api/invitations',
  'POST /api/invitations',
  'DELETE /api/invitations/:id',
  'POST /api/invitations/lookup',
  'POST /api/invitations/accept',
  'PUT /api/family/members/:profileId/role',
  'PATCH /api/family',
  'GET /api/family/children',
  'POST /api/family/children',
  'PATCH /api/family/children/:profileId',
  'POST /api/wishes/parse',
  // F10: вишлистов в запросе и ответе нет.
  'GET /api/email-settings',
  'PUT /api/email-settings',
  'DELETE /api/email-settings',
  'POST /api/email-settings/confirm',
  'POST /api/password-reset',
  // F13: вишлистов в запросе и ответе нет.
  'GET /api/google',
  'POST /api/google/sign-in',
  'POST /api/google/link',
  'DELETE /api/google/link',
  // F12: вишлистов в запросе и ответе нет.
  'GET /api/families',
  'POST /api/families',
  'PUT /api/families/open',
  'POST /api/families/join',
];

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const FOREIGN_ORIGIN = 'https://evil.example.com';

// `buildApp` создаёт экземпляр сам: запись роутов включает подмена фабрики, как в
// `modules/route-coverage.test.ts`.
vi.mock('fastify', async (importOriginal) => {
  const actual = await importOriginal<typeof FastifyModule>();
  const { recordRoutes } = await import('../../test/routes.js');
  const create = (options?: FastifyServerOptions) => recordRoutes(actual.fastify(options));
  const wrapped = Object.assign(create, actual.fastify);

  return { ...actual, default: wrapped, fastify: wrapped };
});

function configOf(route: ListedRoute): { session?: unknown; archive?: unknown } {
  return route.config ?? {};
}

describe('F9 T019 R-3: переход в архив на каждом роуте', () => {
  let ctx: TestApp;
  let routes: ListedRoute[];

  beforeAll(async () => {
    ctx = await createTestApp();
    // `HEAD` при `GET` того же пути — тот же обработчик и те же опции.
    const all = await listRoutes(ctx.app);
    const registered = new Set(all.map(routeKey));
    routes = all.filter(({ method, url }) => !(method === 'HEAD' && registered.has(`GET ${url}`)));
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function setup() {
    setDay(ARCHIVE_DAY);
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const overdue = () => createDatedList(ctx, { family, profileId: owner.profileId, link: true });

    return { family, admin, owner, overdue, cookie: await sessionCookie(ctx, admin) };
  }

  describe('перечни (S-9)', () => {
    it('F9 T019 R-3, S-9: роуты с config.session вне /api/auth — ровно перечень с причинами; все роуты — под /api/', () => {
      expect(routes.filter(({ url }) => !url.startsWith('/api/')).map(routeKey)).toEqual([]);
      const exempt = routes
        .filter((route) => configOf(route).session !== undefined)
        .filter(({ url }) => url !== '/api/auth' && !url.startsWith('/api/auth/'))
        .map(routeKey);

      expect(
        exempt.sort(),
        'новый роут с config.session: переход хук не выполнит — добавь его в SESSION_EXEMPT с причиной',
      ).toEqual(Object.keys(SESSION_EXEMPT).sort());
    });

    it('F9 T019 R-3: у каждого роута /api/auth и /api/auth/* задан config.session', () => {
      const auth = routes.filter(({ url }) => url === '/api/auth' || url.startsWith('/api/auth/'));

      expect(auth.length).toBeGreaterThan(4);
      expect(auth.filter((route) => configOf(route).session === undefined)).toEqual([]);
    });

    it('F9 T019 S-1, S-9: роуты с config.archive = optional — ровно E-1…E-11, E-13, CH-1…CH-3, W-6', () => {
      const marked = routes.filter((route) => configOf(route).archive !== undefined);

      expect(marked.filter((route) => configOf(route).archive !== 'optional')).toEqual([]);
      expect(marked.map(routeKey).sort()).toEqual([...OPTIONAL_ROUTES].sort());
    });
  });

  it(
    'F9 T019 FR-001, FR-004, R-3: каждый роут /api/ без config.session с cookie участника переводит просроченный вишлист семьи, в том числе при невалидном запросе',
    { timeout: 60_000 },
    async () => {
      const { overdue, cookie } = await setup();
      const targets = routes.filter(
        (route) => !isIsolationExempt(route.url) && configOf(route).session === undefined,
      );
      expect(targets.length).toBeGreaterThan(55);
      const missed: string[] = [];

      for (const { method, url } of targets) {
        const { list } = await overdue();
        // Параметры пути — несуществующие, тела нет: до обработчика дойдёт не каждый запрос.
        await send(ctx, method, url.replace(/:(\w+)/g, UNKNOWN_ID), undefined, { cookie });
        if ((await statusOf(ctx, list.id)) !== 'archived') missed.push(`${method} ${url}`);
      }

      expect(missed, 'роуты, после которых просроченный вишлист остался активным').toEqual([]);
    },
  );

  it('F9 T019 S-1, S-9: адрес с кодированными символами — переход выполнен: хук сверяет шаблон роута', async () => {
    const { overdue, cookie } = await setup();
    const { list } = await overdue();

    const response = await send(ctx, 'GET', '/%61pi/%65vents', undefined, { cookie });

    expect(response.statusCode).toBe(200);
    expect(await statusOf(ctx, list.id)).toBe('archived');
  });

  describe('без перехода (FR-045, R-3)', () => {
    // Состояние БД без сессий: их меняет сам Better Auth.
    async function state() {
      const tables = await dbSnapshot(ctx.db);
      return { ...tables, session: null };
    }

    it.each([
      ['без сессии', { cookie: false, origin: undefined, status: 401, code: 'UNAUTHENTICATED' }],
      [
        'с чужим Origin',
        { cookie: true, origin: FOREIGN_ORIGIN, status: 403, code: 'ORIGIN_NOT_ALLOWED' },
      ],
    ] as const)(
      'F9 T019 FR-045, N-SEC-13: %s — отказ, БД прежняя; с сессией и своим Origin переход выполнен',
      async (_title, { cookie: signedIn, origin, status, code }) => {
        const { overdue, cookie } = await setup();
        const { list } = await overdue();
        const before = await state();
        const request = (options: { cookie?: string; origin?: string }) =>
          send(ctx, 'POST', '/api/wishes', { title: 'Желание' }, options);

        const refused = await request({
          ...(signedIn ? { cookie } : {}),
          ...(origin === undefined ? {} : { origin }),
        });

        expectEnvelope(refused, status, code);
        expect(await state()).toEqual(before);
        expect((await request({ cookie })).statusCode).toBe(201);
        expect(await statusOf(ctx, list.id)).toBe('archived');
      },
    );

    it('F9 T019 R-3: /api/health, /api/auth/get-session, несуществующий роут и гость с неизвестным токеном — БД прежняя; EV-1 — переход', async () => {
      const { overdue, cookie } = await setup();
      const { list } = await overdue();
      const before = await state();

      for (const url of ['/api/health', '/api/auth/get-session', '/api/nothing', '/nothing']) {
        await send(ctx, 'GET', url, undefined, { cookie });
      }
      const token = newReservationToken();
      await getReservedWishes(ctx, { token, cookie });
      await getGuestReservation(ctx, { token, cookie });

      expect(await state()).toEqual(before);
      expect((await visitWith(ctx, cookie)).statusCode).toBe(200);
      expect(await statusOf(ctx, list.id)).toBe('archived');
    });
  });

  describe('гость с токеном (R-3)', () => {
    type Guest = { linkToken: string; reservationToken: string; freeWishId: string };
    const CASES: readonly (readonly [
      string,
      number,
      (g: Guest) => Promise<TestResponse>,
      string,
    ])[] = [
      [
        'G-1',
        404,
        (g) => guestSend(ctx, 'GET', '/api/public/wishlist', { token: g.linkToken }),
        'gifted',
      ],
      ['G-2', 404, (g) => getReservedWishes(ctx, { token: g.linkToken }), 'gifted'],
      [
        'G-3',
        404,
        (g) => guestReserve(ctx, { wishId: g.freeWishId }, { token: g.linkToken }),
        'gifted',
      ],
      ['G-4', 200, (g) => getGuestReservation(ctx, { token: g.reservationToken }), 'gifted'],
      ['G-5', 204, (g) => cancelGuestReservation(ctx, { token: g.reservationToken }), 'none'],
    ];

    it.each(CASES)(
      'F9 T019 FR-001, FR-004: %s с действующим токеном переводит вишлист семьи и отвечает уже после перехода — %i',
      async (_route, status, run, state) => {
        const { family, owner } = await setup();
        const by = { family, profileId: owner.profileId };
        const wishes = [await createWish(ctx, by), await createWish(ctx, by)] as const;
        const { list, link } = await createDatedList(ctx, { ...by, wishes, link: true });
        const { token } = await createGuestReservation(ctx, {
          wish: wishes[0],
          link: link!,
          guestName: 'Тётя Зоя',
        });

        const response = await run({
          linkToken: link!.token,
          reservationToken: token,
          freeWishId: wishes[1].id,
        });

        expect(response.statusCode, response.body).toBe(status);
        expect(await statusOf(ctx, list.id)).toBe('archived');
        expect(await giftState(ctx, wishes[0].id)).toBe(state);
        expect(await giftState(ctx, wishes[1].id)).toBe('none');
        if (status === 200) {
          expect(response.json<unknown>()).toMatchObject({ status: 'unavailable', gifted: true });
        }
      },
    );
  });
});
