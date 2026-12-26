import { eq } from 'drizzle-orm';
import type { FastifyServerOptions, InjectOptions } from 'fastify';
import type * as FastifyModule from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { shareLink, wish as wishTable } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createEvent,
  createFamily,
  createGuestReservation,
  createReservation,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  shareWishlist,
} from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { listRoutes, routeKey, type ListedRoute } from '../../test/routes.js';

// F5 T043, столбец «Гость» (API). Источник: specs/006-wishlist-access/tasks.md T043; spec.md US2
// (сценарий 3), AC-8, FR-027; research.md R-2 («Гость» — только G-1; сессионные роуты гостя не
// видят: без cookie — 401), R-3, R-22, S-1, D1; docs/permissions.md, столбец «Гость».
// Обход перечня `listRoutes`: каждый роут, кроме `/api/public/*`, E-1, E-9, E-10, `GET /api/health`
// и `/api/auth/*`, с заголовком `Authorization: Bearer <действующий токен>`, без cookie и с `Origin`
// своего источника → строго `401 UNAUTHENTICATED`, БД без изменений. `Origin` приложения не даёт
// ответу остановиться на `403 ORIGIN_NOT_ALLOWED` до проверки сессии (F4). Новый роут попадает в
// обход без правки теста. Тело запроса: первое из `BODY_CANDIDATES`, которое принимает схема тела
// роута — иначе ответ `400` наступил бы раньше `401` (R-3). Токен — значение фабрики (C14).

vi.mock('fastify', async (importOriginal) => {
  const actual = await importOriginal<typeof FastifyModule>();
  const { recordRoutes } = await import('../../test/routes.js');
  const create = (options?: FastifyServerOptions) => recordRoutes(actual.fastify(options));
  const wrapped = Object.assign(create, actual.fastify);

  return { ...actual, default: wrapped, fastify: wrapped };
});

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const GUEST_URL = '/api/public/wishlist';
// Роуты вне столбца «Гость» (R-22): гостевой API, регистрация и вход по приглашению, health,
// Better Auth; F10 — подтверждение писем по токену и запрос сброса пароля; F13 — состояние
// входа через Google и начало входа: сессии у них нет
// (docs/permissions.md, раздел 3).
const EXEMPT = new Set([
  'POST /api/email-settings/confirm',
  'POST /api/password-reset',
  'GET /api/google',
  'HEAD /api/google',
  'POST /api/google/sign-in',
  'POST /api/register',
  'POST /api/invitations/lookup',
  'POST /api/invitations/accept',
  'GET /api/health',
  'HEAD /api/health',
]);
// Роуты F5, которые ДОЛЖНЫ попасть в обход (T047).
const F5_ROUTES = [
  'POST /api/wishlists/:wishlistId/link',
  'DELETE /api/wishlists/:wishlistId/link',
  'GET /api/wishlists/:wishlistId/access',
  'POST /api/wishlists/:wishlistId/shares',
  'DELETE /api/wishlists/:wishlistId/shares/:profileId',
  'GET /api/shared-wishlists',
  'GET /api/shared-wishlists/:wishlistId',
];
// Роуты F1–F4 из находки S-1, D1, и роуты F7: обход ДОЛЖЕН их содержать.
const MUST_COVER = [
  'GET /api/me',
  'PATCH /api/me',
  'GET /api/family/members',
  'POST /api/family/members/:profileId/password-reset',
  'GET /api/invitations',
  'POST /api/invitations',
  'DELETE /api/invitations/:id',
  'GET /api/wishes',
  'POST /api/wishes',
  'GET /api/wishes/:wishId',
  'PUT /api/wishes/:wishId',
  'DELETE /api/wishes/:wishId',
  'POST /api/wishes/parse',
  'GET /api/wishlists',
  'POST /api/wishlists',
  'POST /api/wishlists/:wishlistId/wishes',
  'GET /api/events',
  'POST /api/events',
  'GET /api/events/:eventId',
  'PUT /api/events/:eventId',
  'DELETE /api/events/:eventId',
  // F7 E-11…E-13: роуты появились после мержа F5 и F7.
  'PUT /api/family/members/:profileId/role',
  'DELETE /api/family/members/:profileId',
  'PATCH /api/family',
];
// F8 CH-1, CH-2 (specs/007-child-profiles/tasks.md T023; research.md R-13; FR-037): обход ДОЛЖЕН их
// содержать.
const F8_ROUTES = ['GET /api/family/children', 'POST /api/family/children'];
// F8 CH-4 (specs/007-child-profiles/tasks.md T051; research.md R-13): обход ДОЛЖЕН его содержать.
const F8_US6_ROUTES = ['PUT /api/family/children/:profileId/manager'];
// F15 RM-1 (specs/008-event-reminders/tasks.md T014; research.md R-12; FR-032): обход ДОЛЖЕН его
// содержать.
const F15_ROUTES = ['GET /api/reminders'];
// F15 RM-2 (specs/008-event-reminders/tasks.md T047; FR-032): обход ДОЛЖЕН его содержать.
const F15_US5_ROUTES = ['POST /api/reminders/:eventId/hide'];
// F14 FD-1 (specs/009-updates-feed/tasks.md T023; contracts/api.md, «Общие правила»; FR-015): обход
// ДОЛЖЕН его содержать.
const F14_ROUTES = ['GET /api/feed'];
// F14 FD-2, FD-3 (specs/009-updates-feed/tasks.md T059; FR-015): обход ДОЛЖЕН их содержать.
const F14_US3_ROUTES = ['GET /api/feed/count', 'PUT /api/feed/viewed'];
const FEED_VIEWED_BODY = { asOf: '2027-02-14T09:30:00.120Z' };
// F6 SH-3, RS-1, RS-3 (specs/010-reservations/tasks.md T026; FR-050): обход ДОЛЖЕН их содержать.
const F6_US1_ROUTES = [
  'GET /api/shared-wishlists/:wishlistId/reservations',
  'POST /api/reservations',
  'DELETE /api/reservations/:reservationId',
];
// F6 RS-2 (specs/010-reservations/tasks.md T062; FR-050): обход ДОЛЖЕН его содержать.
const F6_US4_ROUTE = 'GET /api/reservations';
// F6 L-16 (specs/010-reservations/tasks.md T069; FR-050): обход ДОЛЖЕН его содержать.
const F6_US5_ROUTE = 'GET /api/wishlists/:wishlistId/reservations';
const HIDE_REMINDER_BODY = { today: '2027-02-14', occurrenceDate: '2027-02-28' };

type Ids = {
  wishlistId: string;
  wishId: string;
  eventId: string;
  profileId: string;
  // F6 RS-3: действующая бронь получателя.
  reservationId: string;
};

// Значения тела: каждое — допустимое тело хотя бы одного роута F1–F5, F7. Подбирается по схеме тела
// роута (`schema.body.safeParse`); новый роут с телом одной из этих форм обходится без правки.
function bodyCandidates(ids: Ids): unknown[] {
  return [
    { title: 'Гостевой заголовок' },
    { url: 'https://shop.example.test/item/1' },
    { wishIds: [ids.wishId] },
    { profileIds: [ids.profileId] },
    { type: 'birthday', title: 'Гостевое событие', date: '1990-06-15', yearly: true },
    { displayName: 'Гостевое имя' },
    // F8 CH-4 `{ managerProfileId }` (T051, R-13): расширение обхода, не ослабление. Раньше формы
    // CH-2: схема CH-4 приняла бы и её, но тело должно быть ровно формой контракта CH-4.
    { managerProfileId: ids.profileId },
    // F8 CH-2 `{ displayName, managerProfileId }` (T023, R-13): расширение обхода, не ослабление.
    { displayName: 'Гостевой ребёнок', managerProfileId: ids.profileId },
    // F7 E-11, E-13.
    { role: 'member' },
    { name: 'Гостевая семья' },
    // F15 RM-2 `{ today, occurrenceDate }` (T047): расширение обхода, не ослабление.
    HIDE_REMINDER_BODY,
    // F6 RS-1 `{ wishId }` (T026): расширение обхода, не ослабление.
    { wishId: ids.wishId },
    {},
    // F14 FD-3 `{ asOf }` (T059): расширение обхода, не ослабление. Последним: тела прочих роутов прежние.
    FEED_VIEWED_BODY,
    // F10 EM-2 `{ timeZone }`: расширение обхода, не ослабление.
    { timeZone: 'UTC' },
    // F12 FM-2, FM-3, FM-4: расширение обхода, не ослабление.
    { name: 'Гостевая семья', displayName: 'Гостевое имя' },
    { familyId: ids.profileId },
    { token: 'A'.repeat(43), displayName: 'Гостевое имя' },
    // F16 GN-2, GN-3: расширение обхода, не ослабление.
    { title: 'Гостевая идея', recipients: [{ name: 'Гостевое имя' }] },
  ];
}

// Строка запроса: первая, которую принимает схема query роута; без обязательных полей — пустая.
// F15 RM-1 (R-12): без `today` ответ `400` наступил бы раньше `401`. Расширение обхода, не ослабление.
const QUERY_CANDIDATES: Record<string, string>[] = [{}, { today: '2027-02-14' }];

type SafeParse = { safeParse(value: unknown): { success: boolean } };

function bodySchemaOf(route: ListedRoute): SafeParse | undefined {
  const body = (route.schema as { body?: unknown } | undefined)?.body;
  if (body === undefined) return undefined;
  if (typeof (body as Partial<SafeParse>).safeParse !== 'function') {
    throw new Error(`${routeKey(route)}: схема тела не zod — тело для обхода не подобрать`);
  }
  return body as SafeParse;
}

function queryOf(route: ListedRoute): Record<string, string> {
  const query = (route.schema as { querystring?: unknown } | undefined)?.querystring;
  if (query === undefined) return {};
  if (typeof (query as Partial<SafeParse>).safeParse !== 'function') {
    throw new Error(`${routeKey(route)}: схема query не zod — query для обхода не подобрать`);
  }
  const found = QUERY_CANDIDATES.find((value) => (query as SafeParse).safeParse(value).success);
  if (found === undefined) {
    throw new Error(
      `${routeKey(route)}: ни одна строка QUERY_CANDIDATES не проходит схему — добавьте её`,
    );
  }
  return found;
}

function isExempt(route: ListedRoute): boolean {
  return (
    route.url.startsWith('/api/public/') ||
    route.url === '/api/auth' ||
    route.url.startsWith('/api/auth/') ||
    EXEMPT.has(routeKey(route))
  );
}

function concreteUrl(url: string, ids: Ids): string {
  return url.replace(/:([A-Za-z0-9_]+)(\([^)]*\))?/g, (_match, name: string) => {
    const value = (ids as Record<string, string | undefined>)[name];
    return value ?? UNKNOWN_ID;
  });
}

describe('F5 T043 столбец «Гость» (R-22, AC-8, FR-027): сессионные роуты с токеном ссылки без cookie → 401', () => {
  let ctx: TestApp;
  let routes: ListedRoute[];

  beforeAll(async () => {
    ctx = await createTestApp();
    routes = await listRoutes(ctx.app);
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Вишлист member по активной ссылке с желанием и событием; получатель — второй member.
  async function setup() {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const recipient = await addMember(ctx, family);
    const event = await createEvent(ctx, { family, profileId: owner.profileId });
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      eventId: event.id,
    });
    const wish = await createWish(ctx, { family, profileId: owner.profileId });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });
    const link = await createShareLink(ctx, { family, wishlistId: list.id });
    const reservation = await createReservation(ctx, { wish, reserver: recipient });
    const ids: Ids = {
      wishlistId: list.id,
      wishId: wish.id,
      eventId: event.id,
      profileId: recipient.profileId,
      reservationId: reservation.id,
    };

    return { admin, ids, token: link.token };
  }

  function covered(): ListedRoute[] {
    return routes.filter((route) => !isExempt(route));
  }

  function guestRequest(route: ListedRoute, ids: Ids, token: string): InjectOptions {
    const schema = bodySchemaOf(route);
    const request: InjectOptions = {
      method: route.method,
      url: concreteUrl(route.url, ids),
      query: queryOf(route),
      headers: { authorization: `Bearer ${token}`, origin: ctx.config.appUrl },
      remoteAddress: '203.0.113.180',
    };
    if (schema === undefined) return request;

    const body = bodyCandidates(ids).find((candidate) => schema.safeParse(candidate).success);
    if (body === undefined) {
      throw new Error(
        `${routeKey(route)}: ни одно тело BODY_CANDIDATES не проходит схему — добавьте форму тела`,
      );
    }
    return { ...request, payload: body as object };
  }

  it('F5 T043 S-1, D1: обход содержит роуты F1–F4 из находки S-1 и не содержит исключений', () => {
    const keys = covered().map(routeKey);

    for (const key of MUST_COVER) expect(keys, key).toContain(key);
    for (const key of EXEMPT) expect(keys).not.toContain(key);
    expect(keys.some((key) => key.includes('/api/auth'))).toBe(false);
    expect(keys.some((key) => key.includes('/api/public/'))).toBe(false);
  });

  it('F5 T043 AC-8, FR-027, R-22, permissions.md «Гость»: каждый роут обхода с Authorization: Bearer <действующий токен>, без cookie, с Origin приложения → строго 401 UNAUTHENTICATED, БД без изменений', async () => {
    const { ids, token } = await setup();
    const listed = covered();
    expect(listed.length).toBeGreaterThan(MUST_COVER.length);

    for (const route of listed) {
      const request = guestRequest(route, ids, token);
      const before = await dbSnapshot(ctx.db);

      const response = await ctx.app.inject(request);

      expect(response.statusCode, `${routeKey(route)} → ${response.statusCode}`).toBe(401);
      if (route.method !== 'HEAD') expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db), `${routeKey(route)}: БД изменилась`).toEqual(before);
    }
  });

  it('F5 T043 R-5: GET /api/auth/get-session с тем же заголовком Authorization и без cookie — сессии нет', async () => {
    const { token } = await setup();

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/auth/get-session',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<unknown>()).toBeNull();
  });

  it('F5 T043 R-22: обход включает роуты F5 L-11…L-15, SH-1, SH-2; токен действующий — G-1 → 200', async () => {
    const { token } = await setup();
    const keys = covered().map(routeKey);

    for (const key of F5_ROUTES) expect(keys, key).toContain(key);
    const page = await ctx.app.inject({
      method: 'GET',
      url: GUEST_URL,
      headers: { authorization: `Bearer ${token}` },
      remoteAddress: '203.0.113.181',
    });
    expect(page.statusCode).toBe(200);
  });

  it('F8 T023 FR-037, R-13: обход содержит CH-1, CH-2; каждый с Authorization: Bearer <действующий токен> без cookie → 401 UNAUTHENTICATED, БД без изменений', async () => {
    const { ids, token } = await setup();
    const listed = covered();
    const keys = listed.map(routeKey);

    for (const key of F8_ROUTES) expect(keys, key).toContain(key);
    for (const route of listed.filter((candidate) => F8_ROUTES.includes(routeKey(candidate)))) {
      const before = await dbSnapshot(ctx.db);

      const response = await ctx.app.inject(guestRequest(route, ids, token));

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db), `${routeKey(route)}: БД изменилась`).toEqual(before);
    }
  });

  it('F8 T051 FR-037, R-13: обход содержит CH-4; тело — форма { managerProfileId }; с Authorization: Bearer <действующий токен> без cookie → 401 UNAUTHENTICATED, БД без изменений', async () => {
    const { ids, token } = await setup();
    const listed = covered();
    const keys = listed.map(routeKey);

    for (const key of F8_US6_ROUTES) expect(keys, key).toContain(key);
    for (const route of listed.filter((candidate) => F8_US6_ROUTES.includes(routeKey(candidate)))) {
      const request = guestRequest(route, ids, token);
      expect(request.payload, `${routeKey(route)}: тело обхода`).toEqual({
        managerProfileId: ids.profileId,
      });
      const before = await dbSnapshot(ctx.db);

      const response = await ctx.app.inject(request);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db), `${routeKey(route)}: БД изменилась`).toEqual(before);
    }
  });

  it('F15 T014 FR-032, SC-004, R-12: обход содержит RM-1; с today и Authorization: Bearer <действующий токен> без cookie → 401 UNAUTHENTICATED, БД без изменений', async () => {
    const { ids, token } = await setup();
    const listed = covered();
    const keys = listed.map(routeKey);

    for (const key of F15_ROUTES) expect(keys, key).toContain(key);
    for (const route of listed.filter((candidate) => F15_ROUTES.includes(routeKey(candidate)))) {
      const request = guestRequest(route, ids, token);
      expect(request.query, `${routeKey(route)}: query обхода`).toEqual({ today: '2027-02-14' });
      const before = await dbSnapshot(ctx.db);

      const response = await ctx.app.inject(request);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db), `${routeKey(route)}: БД изменилась`).toEqual(before);
    }
  });

  it('F15 T047 FR-032, SC-004: обход содержит RM-2; тело — форма { today, occurrenceDate }; с Authorization: Bearer <действующий токен> без cookie → 401 UNAUTHENTICATED, БД без изменений', async () => {
    const { ids, token } = await setup();
    const listed = covered();
    const keys = listed.map(routeKey);

    for (const key of F15_US5_ROUTES) expect(keys, key).toContain(key);
    for (const route of listed.filter((item) => F15_US5_ROUTES.includes(routeKey(item)))) {
      const request = guestRequest(route, ids, token);
      expect(request.payload, `${routeKey(route)}: тело обхода`).toEqual(HIDE_REMINDER_BODY);
      const before = await dbSnapshot(ctx.db);

      const response = await ctx.app.inject(request);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db), `${routeKey(route)}: БД изменилась`).toEqual(before);
    }
  });

  it('F14 T023 FR-015, SC-003, R-13: обход содержит FD-1; с Authorization: Bearer <действующий токен> без cookie → 401 UNAUTHENTICATED, БД без изменений', async () => {
    const { ids, token } = await setup();
    const listed = covered();
    const keys = listed.map(routeKey);

    for (const key of F14_ROUTES) expect(keys, key).toContain(key);
    for (const route of listed.filter((candidate) => F14_ROUTES.includes(routeKey(candidate)))) {
      const before = await dbSnapshot(ctx.db);

      const response = await ctx.app.inject(guestRequest(route, ids, token));

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db), `${routeKey(route)}: БД изменилась`).toEqual(before);
    }
  });

  it('F14 T059 FR-015, SC-003: обход содержит FD-2 и FD-3, тело FD-3 — форма { asOf }; с Authorization: Bearer <действующий токен> без cookie → 401 UNAUTHENTICATED, БД без изменений', async () => {
    const { ids, token } = await setup();
    const listed = covered();
    const keys = listed.map(routeKey);

    for (const key of F14_US3_ROUTES) expect(keys, key).toContain(key);
    for (const route of listed.filter((item) => F14_US3_ROUTES.includes(routeKey(item)))) {
      const request = guestRequest(route, ids, token);
      expect(request.payload, `${routeKey(route)}: тело обхода`).toEqual(
        route.method === 'PUT' ? FEED_VIEWED_BODY : undefined,
      );
      const before = await dbSnapshot(ctx.db);

      const response = await ctx.app.inject(request);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db), `${routeKey(route)}: БД изменилась`).toEqual(before);
    }
  });

  it('F6 T026 FR-050: обход содержит SH-3, RS-1, RS-3; тело RS-1 — форма { wishId }; с Authorization: Bearer <действующий токен> без cookie → 401 UNAUTHENTICATED, бронь прежняя, новой нет', async () => {
    const { ids, token } = await setup();
    const listed = covered();
    const keys = listed.map(routeKey);

    for (const key of F6_US1_ROUTES) expect(keys, key).toContain(key);
    for (const route of listed.filter((item) => F6_US1_ROUTES.includes(routeKey(item)))) {
      const request = guestRequest(route, ids, token);
      if (route.method === 'POST') {
        expect(request.payload, `${routeKey(route)}: тело обхода`).toEqual({ wishId: ids.wishId });
      }
      const before = await dbSnapshot(ctx.db);

      const response = await ctx.app.inject(request);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db), `${routeKey(route)}: БД изменилась`).toEqual(before);
    }
  });

  it.each([
    ['F6 T062', 'RS-2', F6_US4_ROUTE],
    ['F6 T069', 'L-16', F6_US5_ROUTE],
    // F9 T041 (specs/011-gift-history/tasks.md; FR-044, FR-045): обход ДОЛЖЕН их содержать.
    ['F9 T041 FR-044,', 'SH-4', 'GET /api/shared-wishlists/archive'],
    ['F9 T041 FR-044,', 'RS-4', 'GET /api/reservations/gifted'],
  ])(
    '%s FR-050, FR-028: обход содержит %s; с Authorization: Bearer <токен ссылки> и <токен брони> без cookie → 401 UNAUTHENTICATED, БД без изменений',
    async (_task, _code, key) => {
      const { ids, token } = await setup();
      const listed = covered();
      expect(listed.map(routeKey)).toContain(key);
      const route = listed.find((item) => routeKey(item) === key)!;
      const [reserved] = await ctx.db.select().from(wishTable).where(eq(wishTable.id, ids.wishId));
      const family = { id: reserved!.familyId, name: 'Семья' };
      const wish = await createWish(ctx, { family, profileId: reserved!.ownerProfileId });
      const [link] = await ctx.db.select().from(shareLink);
      const guest = await createGuestReservation(ctx, {
        wish,
        link: link!,
        guestName: 'Тётя Зоя',
      });
      const before = await dbSnapshot(ctx.db);

      for (const bearer of [token, guest.token]) {
        const response = await ctx.app.inject(guestRequest(route, ids, bearer));
        expectEnvelope(response, 401, 'UNAUTHENTICATED');
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    },
  );

  it('F9 T041 FR-044, FR-045, permissions.md «Гость»: вишлист в архиве, бронь подарена — каждый роут обхода с токеном отозванной ссылки и с токеном брони, без cookie → 401 UNAUTHENTICATED, БД без изменений', async () => {
    const { ids, token } = await setup();
    const [reserved] = await ctx.db.select().from(wishTable).where(eq(wishTable.id, ids.wishId));
    const family = { id: reserved!.familyId, name: 'Семья' };
    const wish = await createWish(ctx, { family, profileId: reserved!.ownerProfileId });
    const [link] = await ctx.db.select().from(shareLink);
    const guest = await createGuestReservation(ctx, {
      wish,
      link: link!,
      guestName: 'Тётя Зоя',
      status: 'gifted',
    });
    await ctx.db.$client.query(`UPDATE reservation SET status = 'gifted'`);
    await ctx.db.$client.query(
      `UPDATE wishlist SET status = 'archived', event_id = NULL, archive_on = '2026-03-22',
              archived_event_title = 'Именины', archived_event_date = '2026-03-15'`,
    );
    await ctx.db.$client.query('UPDATE share_link SET revoked_at = now()');
    const before = await dbSnapshot(ctx.db);

    for (const route of covered()) {
      for (const bearer of [token, guest.token]) {
        const response = await ctx.app.inject(guestRequest(route, ids, bearer));
        expect(response.statusCode, routeKey(route)).toBe(401);
        if (route.method !== 'HEAD') expectEnvelope(response, 401, 'UNAUTHENTICATED');
      }
    }
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  });
});
