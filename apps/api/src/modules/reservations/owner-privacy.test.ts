import type { FastifyServerOptions } from 'fastify';
import type * as FastifyModule from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import { setDay, statusOf } from '../../test/archive.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createEvent,
  createFamily,
  createGuestReservation,
  createReservation,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
} from '../../test/factories.js';
import {
  GUEST_RESERVATION_URL,
  GUEST_RESERVATIONS_URL,
  newReservationToken,
  RESERVED_URL,
} from '../../test/guest-reservation-requests.js';
import type { TestResponse } from '../../test/http.js';
import { type LinkPages, startLinkPages } from '../../test/link-pages.js';
import {
  comparable,
  type ComparableResponse,
  type OwnerRequest,
  ownerSend,
  reservationKeys,
  type Reserver,
  RESERVERS,
  withQueries,
} from '../../test/owner-privacy.js';
import {
  expectNoContent,
  expectRefusal,
  reservationRows,
  reservationsFor,
  reserve,
  wishlistReservationsOf,
  wishlistReservationsUrl,
  GIFTED_RESERVATIONS_URL,
} from '../../test/reservation-requests.js';
import { isIsolationExempt, type ListedRoute, listRoutes, routeKey } from '../../test/routes.js';

// F6 T034, тайна брони для владельца. Источник: specs/010-reservations/tasks.md T034; spec.md US2
// (сценарии 1, 4), FR-012, SC-003, AC-4, AC-5; research.md R-5, R-10, R-15; C13, N-PRV-01.
// Один сценарий запросов выполняется в двух одинаковых семьях: желание свободно и желание
// забронировано. Коды, заголовки и тела после замены идентификаторов ДОЛЖНЫ совпасть на каждом шаге.
// Реализация уже есть: падение подтверждает временная поломка продукта, T040 (P-8, P-10).
// T048 — G-2…G-4: вход владельца прав гостя не расширяет (FR-028, РК-1). T062 — RS-2: в списке владельца
// броней на его желания нет. T069 — L-16: владельцу — 404, управляющему — имена. T075 — G-5.
// FD-1…FD-3 F14 — после merge F14 (R-15, R-17).
// F9 T024 (specs/011-gift-history/tasks.md; FR-022, AC-7): L-17 — в сравнении; тот же сценарий за
// 4 дня до архива, вместе с запросами к БД. T041: SH-4 — в сравнении, RS-4 — свой случай. После архива — `modules/archive/privacy.test.ts`.

// Роуты, ответы которых сравниваются. Новый роут приложения ДОЛЖЕН получить строку здесь и шаг в
// `steps` либо причину в `EXCLUDED_ROUTES`: иначе падает тест перечня.
const COMPARED_ROUTES = {
  'W-1': 'GET /api/wishes',
  'W-2': 'POST /api/wishes',
  'W-3': 'GET /api/wishes/:wishId',
  'W-4': 'PUT /api/wishes/:wishId',
  'W-5': 'DELETE /api/wishes/:wishId',
  'W-6': 'POST /api/wishes/parse',
  'L-1': 'GET /api/wishlists',
  'L-2': 'POST /api/wishlists',
  'L-3': 'GET /api/wishlists/:wishlistId',
  'L-4': 'PUT /api/wishlists/:wishlistId',
  'L-5': 'DELETE /api/wishlists/:wishlistId',
  'L-6': 'GET /api/wishlists/:wishlistId/wishes',
  'L-7': 'POST /api/wishlists/:wishlistId/wishes',
  'L-8': 'DELETE /api/wishlists/:wishlistId/wishes/:wishId',
  'L-9': 'GET /api/wishlists/:wishlistId/pool',
  'L-10': 'GET /api/wishes/:wishId/wishlists',
  'L-11': 'GET /api/wishlists/:wishlistId/access',
  'L-12': 'POST /api/wishlists/:wishlistId/shares',
  'L-13': 'DELETE /api/wishlists/:wishlistId/shares/:profileId',
  'L-14': 'POST /api/wishlists/:wishlistId/link',
  'L-15': 'DELETE /api/wishlists/:wishlistId/link',
  'L-17': 'GET /api/wishlists/archive',
  'EV-1': 'GET /api/events',
  'EV-2': 'POST /api/events',
  'EV-3': 'GET /api/events/:eventId',
  'EV-4': 'PUT /api/events/:eventId',
  'EV-5': 'DELETE /api/events/:eventId',
  'CH-1': 'GET /api/family/children',
  'CH-2': 'POST /api/family/children',
  'CH-3': 'PATCH /api/family/children/:profileId',
  'CH-4': 'PUT /api/family/children/:profileId/manager',
  'CH-5': 'DELETE /api/family/children/:profileId',
  'SH-1': 'GET /api/shared-wishlists',
  'SH-2': 'GET /api/shared-wishlists/:wishlistId',
  'SH-4': 'GET /api/shared-wishlists/archive',
  'G-1': 'GET /api/public/wishlist',
  'E-4': 'GET /api/family/members',
  'E-12': 'DELETE /api/family/members/:profileId',
  'RM-1': 'GET /api/reminders',
  'FD-1': 'GET /api/feed',
  'FD-2': 'GET /api/feed/count',
  'FD-3': 'PUT /api/feed/viewed',
} as const;

type RouteCode = keyof typeof COMPARED_ROUTES;

const OWN_REFUSALS = 'владельцу — отказ; отказы сравнивает owner-refusals.test.ts (T035)';
const GUEST_ACCESS =
  'РК-1: по токену ссылки или брони владелец видит то же, что гость; права сверх токена — случай T048 ниже';
const GIFT_NOTES =
  'идеи подарков вошедшего (F16): брони модуль не читает, владельцу вишлиста GN-7 — 404';
const NO_WISHES = 'не читает и не меняет желания и вишлисты, желания в запросе и ответе нет';

// Роуты вне сравнения и причина. `/api/health` и `/api/auth/*` (Better Auth) исключает
// `isIsolationExempt`: доменных таблиц они не читают.
const EXCLUDED_ROUTES: Readonly<Record<string, string>> = {
  // GN-1…GN-7 F16.
  'GET /api/gift-notes': GIFT_NOTES,
  'POST /api/gift-notes': GIFT_NOTES,
  'PUT /api/gift-notes/:noteId': GIFT_NOTES,
  'DELETE /api/gift-notes/:noteId': GIFT_NOTES,
  'GET /api/gift-notes/recipients': GIFT_NOTES,
  'DELETE /api/gift-notes/names/:nameId': GIFT_NOTES,
  'GET /api/gift-notes/for-wishlist/:wishlistId': GIFT_NOTES,
  // SH-3, RS-1, RS-3.
  'GET /api/shared-wishlists/:wishlistId/reservations': OWN_REFUSALS,
  'POST /api/reservations': OWN_REFUSALS,
  'DELETE /api/reservations/:reservationId': OWN_REFUSALS,
  // RS-2.
  'GET /api/reservations': 'брони актора, не брони его желаний; сравнивает случай T062 ниже',
  // RS-4 F9.
  'GET /api/reservations/gifted':
    'брони актора, не брони его желаний, как RS-2; сравнивает случай F9 T041 ниже',
  // L-16.
  'GET /api/wishlists/:wishlistId/reservations':
    'владельцу — 404, управляющему — занятые желания ребёнка; сравнивает случай T069 ниже',
  // G-2…G-5.
  'GET /api/public/wishlist/reserved': GUEST_ACCESS,
  'POST /api/public/reservations': GUEST_ACCESS,
  'GET /api/public/reservation': GUEST_ACCESS,
  'DELETE /api/public/reservation': GUEST_ACCESS,
  // E-1, E-2, E-3, E-5, E-11, E-13.
  'POST /api/register': NO_WISHES,
  'GET /api/me': NO_WISHES,
  'PATCH /api/me': NO_WISHES,
  'POST /api/family/members/:profileId/password-reset': NO_WISHES,
  'PUT /api/family/members/:profileId/role': NO_WISHES,
  'PATCH /api/family': NO_WISHES,
  // E-6…E-10.
  'GET /api/email-settings': NO_WISHES,
  'PUT /api/email-settings': NO_WISHES,
  'DELETE /api/email-settings': NO_WISHES,
  'POST /api/email-settings/confirm': NO_WISHES,
  'POST /api/password-reset': NO_WISHES,
  'GET /api/google': NO_WISHES,
  'POST /api/google/sign-in': NO_WISHES,
  'POST /api/google/link': NO_WISHES,
  'DELETE /api/google/link': NO_WISHES,
  'GET /api/families': NO_WISHES,
  'POST /api/families': NO_WISHES,
  'PUT /api/families/open': NO_WISHES,
  'POST /api/families/join': NO_WISHES,
  'GET /api/invitations': NO_WISHES,
  'POST /api/invitations': NO_WISHES,
  'DELETE /api/invitations/:id': NO_WISHES,
  'POST /api/invitations/lookup': NO_WISHES,
  'POST /api/invitations/accept': NO_WISHES,
  // RM-2: скрывает напоминание о чужом событии; независимость напоминаний — reminders/privacy.test.ts.
  'POST /api/reminders/:eventId/hide': 'своего события владелец не скрывает: RM-1 его не содержит',
};

// Роуты без строки и без причины исключения. `HEAD` при `GET` того же пути покрыт строкой `GET`.
function unlistedRoutes(routes: readonly ListedRoute[]): string[] {
  const registered = new Set(routes.map(routeKey));
  const listed = new Set<string>([
    ...Object.values(COMPARED_ROUTES),
    ...Object.keys(EXCLUDED_ROUTES),
  ]);

  return routes
    .filter(({ url }) => !isIsolationExempt(url))
    .filter(({ method, url }) => !(method === 'HEAD' && registered.has(`GET ${url}`)))
    .map(routeKey)
    .filter((key) => !listed.has(key));
}

// `buildApp` создаёт экземпляр сам: запись роутов включает подмена фабрики, как в
// `modules/route-coverage.test.ts`.
vi.mock('fastify', async (importOriginal) => {
  const actual = await importOriginal<typeof FastifyModule>();
  const { recordRoutes } = await import('../../test/routes.js');
  const create = (options?: FastifyServerOptions) => recordRoutes(actual.fastify(options));
  const wrapped = Object.assign(create, actual.fastify);

  return { ...actual, default: wrapped, fastify: wrapped };
});

const TODAY = '2027-02-14';
// FD-3: отметка раньше записей ленты — FD-2 после неё не обнуляется.
const FEED_VIEWED_AS_OF = '2026-03-04T05:06:07.000Z';
const GUEST_NAME = 'Тётя Зоя';
const PAGE_HOST = 'www.shop.test';
// F9: наступление «Дня рождения» — 2027-02-17, день архива — 2027-02-24.
const WORLD_DAY = '2027-02-01';
const FOUR_DAYS_BEFORE = '2027-02-20';

// Поля обоих желаний одинаковы, кроме `createdAt`: порядок в пуле задан.
const TWIN = {
  title: 'Наушники',
  description: 'Чёрные',
  url: 'https://shop.example.test/item',
  price: '1990.00',
  currency: 'RUB',
  imageUrl: 'https://images.example.test/item.png',
  store: 'Магазин',
  parseStatus: 'success',
} as const;

type Viewpoint = { role: 'member' | 'admin'; child: boolean };

const VIEWPOINTS = [
  ['владелец-member', { role: 'member', child: false }],
  ['владелец-admin, вишлист открыт второму admin', { role: 'admin', child: false }],
  ['управляющий-member, вишлист ребёнка', { role: 'member', child: true }],
  ['управляющий-admin, вишлист ребёнка', { role: 'admin', child: true }],
] as const satisfies readonly (readonly [string, Viewpoint])[];

const CASES = VIEWPOINTS.flatMap(([who, viewpoint]) =>
  RESERVERS.map(([by, reserver]) => [who, by, viewpoint, reserver] as const),
);

type Step = {
  code: RouteCode;
  // Отличает шаги одного роута.
  label?: string;
  // Шаг выполнен для занятого (`first`) и свободного (`second`) желания: ответы сравниваются между
  // собой.
  twin?: 'first' | 'second';
  status: number;
  params?: Record<string, string>;
  query?: string;
  payload?: object;
  // `Authorization` G-1.
  guestToken?: string;
};

type Recorded = {
  step: Step;
  response: TestResponse;
  seen: ComparableResponse;
  // Тексты запросов к БД; порядок одновременных запросов не задан.
  queries: string[];
};

// L-10: порядок `wishlistIds` контракт не задаёт (specs/003-wishlists/contracts/api.md), сравнивается
// состав. Остальное тело остаётся строкой: лишний ключ виден сравнению.
function withSortedWishlistIds(seen: ComparableResponse): ComparableResponse {
  const body = seen.body.replace(
    /("wishlistIds":\[)([^\]]*)(\])/,
    (_match, open: string, ids: string, close: string) =>
      open + ids.split(',').sort().join(',') + close,
  );

  return { ...seen, body };
}

describe('F6 T034: тайна брони в ответах владельцу и управляющему', () => {
  let ctx: TestApp;
  let pages: LinkPages;

  beforeAll(async () => {
    pages = await startLinkPages();
    ctx = await createTestApp(
      {},
      {
        config: { linkParseAllowLoopback: true },
        resolveHost: () => Promise.resolve(['127.0.0.1']),
      },
    );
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
    await pages.close();
  });

  // Семья с одинаковыми данными при каждом вызове: различаются только идентификаторы и токены.
  async function createWorld({ role, child }: Viewpoint) {
    await resetDb(ctx.db);
    const at = (second: number) => new Date(Date.UTC(2026, 2, 4, 5, 6, second));
    const { family, admin } = await createFamily(ctx, {
      familyName: 'Семья',
      admin: { displayName: 'Галина' },
    });
    const actor = await addMember(ctx, family, { displayName: 'Анна', role });
    const giver = await addMember(ctx, family, { displayName: 'Борис' });
    const spare = await addMember(ctx, family, { displayName: 'Вера' });
    const kid = await createChildProfile(ctx, family, actor, 'Ребёнок');
    const profileId = child ? kid.profileId : actor.profileId;

    const event = await createEvent(ctx, {
      family,
      profileId,
      title: 'День рождения',
      date: '1990-02-17',
      createdAt: at(1),
    });
    const first = await createWish(ctx, { family, profileId, ...TWIN, createdAt: at(2) });
    const second = await createWish(ctx, { family, profileId, ...TWIN, createdAt: at(3) });
    // Занятое желание (`first`) и его вишлист — в середине списков: сортировка по брони в любую
    // сторону меняет порядок ответа.
    const old = await createWish(ctx, { family, profileId, title: 'Книга', createdAt: at(1) });
    await createWishlist(ctx, { family, profileId, title: 'Старый', createdAt: at(3) });
    const list = await createWishlist(ctx, {
      family,
      profileId,
      eventId: event.id,
      title: 'Подарки',
      createdAt: at(4),
    });
    const other = await createWishlist(ctx, {
      family,
      profileId,
      title: 'Запасной',
      createdAt: at(5),
    });
    for (const { id } of [old, first, second]) {
      await addToWishlist(ctx, { wishlistId: list.id, wishId: id, familyId: family.id });
    }
    // F9: архив с теми же желаниями — L-17 и L-6 архива не пусты.
    const past = await createWishlist(ctx, {
      family,
      profileId,
      title: 'Прошлый год',
      createdAt: at(1),
      archived: { eventTitle: 'День рождения', eventDate: '2026-02-17' },
    });
    for (const { id } of [first, second]) {
      await addToWishlist(ctx, { wishlistId: past.id, wishId: id, familyId: family.id });
    }
    // Время доступа задано: при совпадении до миллисекунды порядок получателей L-11 решает случайный id.
    for (const [index, { profileId: recipient }] of [admin, giver].entries()) {
      await shareWishlist(ctx, {
        family,
        wishlistId: list.id,
        profileId: recipient,
        createdAt: at(6 + index),
      });
    }
    const link = await createShareLink(ctx, { family, wishlistId: list.id });

    // Вишлист дарящего, открытый актору: SH-1, SH-2 и RM-1 актора не пусты.
    const giverEvent = await createEvent(ctx, {
      family,
      profileId: giver.profileId,
      title: 'Новоселье',
      date: '2027-02-17',
      yearly: false,
      type: 'custom',
    });
    const giverList = await createWishlist(ctx, {
      family,
      profileId: giver.profileId,
      eventId: giverEvent.id,
      title: 'Для дома',
    });
    const giverWish = await createWish(ctx, {
      family,
      profileId: giver.profileId,
      title: 'Плед',
    });
    await addToWishlist(ctx, {
      wishlistId: giverList.id,
      wishId: giverWish.id,
      familyId: family.id,
    });
    await shareWishlist(ctx, {
      family,
      wishlistId: giverList.id,
      profileId: actor.profileId,
    });
    // F9: архивный вишлист дарящего, открытый актору, — SH-4 не пуст.
    const giverPast = await createWishlist(ctx, {
      family,
      profileId: giver.profileId,
      title: 'Для дачи',
      createdAt: at(1),
      archived: { eventTitle: 'Новоселье', eventDate: '2026-02-17' },
    });
    await shareWishlist(ctx, {
      family,
      wishlistId: giverPast.id,
      profileId: actor.profileId,
      createdAt: at(8),
    });

    return {
      role,
      actor,
      admin,
      giver,
      spare,
      kid,
      event,
      first,
      second,
      list,
      other,
      past,
      link,
      giverEvent,
      giverList,
      giverWish,
      cookie: await sessionCookie(ctx, actor),
      selected: child ? kid.profileId : undefined,
      names: {
        [actor.profileId]: 'актор',
        [admin.profileId]: 'admin',
        [giver.profileId]: 'дарящий',
        [spare.profileId]: 'третий',
        [kid.profileId]: 'ребёнок',
        [event.id]: 'событие',
        [first.id]: 'желание 1',
        [second.id]: 'желание 2',
        [old.id]: 'желание 3',
        [list.id]: 'вишлист',
        [other.id]: 'запасной вишлист',
        [past.id]: 'архивный вишлист',
        [giverEvent.id]: 'событие дарящего',
        [giverList.id]: 'вишлист дарящего',
        [giverWish.id]: 'желание дарящего',
        [giverPast.id]: 'архивный вишлист дарящего',
      },
    };
  }

  type World = Awaited<ReturnType<typeof createWorld>>;

  // Первое желание бронирует участник через RS-1 или гость (фабрика: G-3 — фаза 5).
  async function reserveFirst(w: World, reserver: Reserver): Promise<string> {
    if (reserver === 'member') {
      expectNoContent(
        await reserve(ctx, w.first.id, { cookie: await sessionCookie(ctx, w.giver) }),
      );
    } else {
      await createGuestReservation(ctx, { wish: w.first, link: w.link, guestName: GUEST_NAME });
    }

    // Контроль: бронь есть и видна получателю — второму admin.
    const seen = await reservationsFor(ctx, w.list.id, await sessionCookie(ctx, w.admin));
    expect(seen.map(({ wishId }) => wishId)).toEqual([w.first.id]);
    const rows = await reservationRows(ctx);
    expect(rows).toHaveLength(1);

    return rows[0]!.id;
  }

  // Сценарий: чтения, изменения, повторные чтения, удаления. Каждый роут COMPARED_ROUTES — не меньше
  // одного шага.
  function steps(w: World): Step[] {
    const list = { wishlistId: w.list.id };
    const other = { wishlistId: w.other.id };
    const event = { eventId: w.event.id };
    const kid = { profileId: w.kid.profileId };
    const adminOnly = (status: number) => (w.role === 'admin' ? status : 403);
    const twins = (make: (wishId: string) => Step): Step[] =>
      (['first', 'second'] as const).map((twin) => ({ ...make(w[twin].id), twin }));
    const reads = (label: string): Step[] => [
      { code: 'W-1', label, status: 200 },
      ...twins((wishId) => ({ code: 'W-3', label, status: 200, params: { wishId } })),
      { code: 'L-1', label, status: 200 },
      { code: 'L-17', label, status: 200 },
      { code: 'L-3', label, status: 200, params: list },
      { code: 'L-6', label, status: 200, params: list },
      { code: 'L-6', label: `${label}, архив`, status: 200, params: { wishlistId: w.past.id } },
      { code: 'L-9', label, status: 200, params: list },
      ...twins((wishId) => ({ code: 'L-10', label, status: 200, params: { wishId } })),
      { code: 'L-11', label, status: 200, params: list },
      { code: 'EV-1', label, status: 200 },
      { code: 'EV-3', label, status: 200, params: event },
      { code: 'SH-1', label, status: 200 },
      // Свой вишлист и вишлист ребёнка актору не открыты.
      { code: 'SH-2', label: `${label}, свой`, status: 404, params: list },
      { code: 'SH-2', label, status: 200, params: { wishlistId: w.giverList.id } },
      // F9: архив «Открытые мне» — вишлист дарящего.
      { code: 'SH-4', label, status: 200 },
      { code: 'RM-1', label, status: 200, query: `?today=${TODAY}` },
      // Лента актора: ему открыт вишлист дарящего (F14). О своих желаниях записей нет ни с бронью, ни без.
      { code: 'FD-1', label, status: 200 },
      { code: 'FD-2', label, status: 200 },
      { code: 'E-4', label, status: 200 },
      { code: 'CH-1', label, status: 200 },
    ];
    const newEvent = { type: 'birthday', title: 'Юбилей', date: '1980-05-06', yearly: true };

    return [
      ...reads('до изменений'),
      // РК-1: владелец открывает свою ссылку как гость.
      { code: 'G-1', status: 200, guestToken: w.link.token },
      { code: 'FD-3', status: 204, payload: { asOf: FEED_VIEWED_AS_OF } },
      { code: 'W-6', status: 200, payload: { url: pages.url('/full', PAGE_HOST) } },
      { code: 'W-2', status: 201, payload: TWIN },
      { code: 'L-2', status: 201, payload: { title: 'Новый' } },
      { code: 'EV-2', status: 201, payload: newEvent },
      ...twins((wishId) => ({
        code: 'L-7',
        status: 204,
        params: other,
        payload: { wishIds: [wishId] },
      })),
      ...twins((wishId) => ({
        code: 'W-4',
        status: 200,
        params: { wishId },
        payload: { ...TWIN, price: '2490.00' },
      })),
      { code: 'L-4', status: 200, params: list, payload: { title: 'К', eventId: w.event.id } },
      { code: 'EV-4', status: 200, params: event, payload: newEvent },
      { code: 'L-12', status: 204, params: list, payload: { profileIds: [w.spare.profileId] } },
      ...reads('после изменений'),
      { code: 'G-1', label: 'после изменений', status: 200, guestToken: w.link.token },
      ...twins((wishId) => ({ code: 'L-8', status: 204, params: { ...list, wishId } })),
      { code: 'L-13', status: 204, params: { ...list, profileId: w.giver.profileId } },
      { code: 'L-14', status: 201, params: list },
      { code: 'L-15', status: 204, params: list },
      ...reads('после исключения и отзыва'),
      // Запасной вишлист содержит оба желания.
      { code: 'L-5', status: 204, params: other },
      ...twins((wishId) => ({ code: 'W-5', status: 204, params: { wishId } })),
      ...twins((wishId) => ({
        code: 'W-3',
        label: 'удалённое',
        status: 404,
        params: { wishId },
      })),
      { code: 'EV-5', status: 204, params: event },
      { code: 'W-1', label: 'после удаления', status: 200 },
      { code: 'L-1', label: 'после удаления', status: 200 },
      {
        code: 'CH-2',
        status: adminOnly(201),
        payload: { displayName: 'Младший', managerProfileId: w.actor.profileId },
      },
      { code: 'CH-3', status: 200, params: kid, payload: { displayName: 'Старший' } },
      // Каскад удаляет бронь дарящего (E-12) или желание ребёнка с бронью (CH-5).
      { code: 'E-12', status: adminOnly(204), params: { profileId: w.giver.profileId } },
      {
        code: 'CH-4',
        status: adminOnly(200),
        params: kid,
        payload: { managerProfileId: w.spare.profileId },
      },
      { code: 'CH-5', status: adminOnly(204), params: kid },
      { code: 'E-4', label: 'в конце', status: 200 },
      { code: 'CH-1', label: 'в конце', status: 200 },
    ];
  }

  function requestOf(w: World, step: Step): OwnerRequest {
    const [method, template] = COMPARED_ROUTES[step.code].split(' ') as [
      OwnerRequest['method'],
      string,
    ];
    const path = template.replace(/:(\w+)/g, (_match, name: string) => {
      const value = step.params?.[name];
      if (value === undefined) throw new Error(`${step.code}: нет параметра ${name}`);
      return value;
    });

    return {
      method,
      url: `${path}${step.query ?? ''}`,
      cookie: w.cookie,
      profileId: w.selected,
      ...(step.payload === undefined ? {} : { payload: step.payload }),
      ...(step.guestToken === undefined ? {} : { authorization: `Bearer ${step.guestToken}` }),
    };
  }

  function titleOf({ code, label, twin }: Step): string {
    return [code, label, twin].filter((part) => part !== undefined).join(' · ');
  }

  async function play(w: World): Promise<Recorded[]> {
    const recorded: Recorded[] = [];

    for (const step of steps(w)) {
      const { result: response, queries } = await withQueries(() =>
        ownerSend(ctx, requestOf(w, step)),
      );
      expect(response.statusCode, `${titleOf(step)}: ${response.body}`).toBe(step.status);
      const seen = comparable(response, w.names);
      recorded.push({
        step,
        response,
        seen: step.code === 'L-10' ? withSortedWishlistIds(seen) : seen,
        queries: queries.sort(),
      });
    }

    return recorded;
  }

  describe('перечень роутов (R-15)', () => {
    it('F6 T034 R-15, FR-012: у каждого роута приложения есть строка сравнения или причина исключения', async () => {
      const routes = await listRoutes(ctx.app);

      // Контроль: перечень не пуст.
      expect(routes.map(routeKey)).toEqual(
        expect.arrayContaining(Object.values(COMPARED_ROUTES) as string[]),
      );
      expect(
        unlistedRoutes(routes),
        'роут без строки: добавь его в COMPARED_ROUTES и steps или в EXCLUDED_ROUTES с причиной',
      ).toEqual([]);
    });

    it('F6 T034 R-15: роут без строки находится; HEAD при GET, /api/health и /api/auth/* — нет', async () => {
      const routes = await listRoutes(ctx.app);

      expect(
        unlistedRoutes([
          ...routes,
          { method: 'GET', url: '/api/wishes/:wishId/givers' },
          { method: 'HEAD', url: '/api/wishes/:wishId/givers' },
          { method: 'PATCH', url: '/api/wishes/:wishId' },
          { method: 'GET', url: '/api/auth/new' },
        ]),
      ).toEqual(['GET /api/wishes/:wishId/givers', 'PATCH /api/wishes/:wishId']);
    });

    it('F6 T034 R-15: строк без роута и роутов сразу в двух перечнях нет', async () => {
      const registered = new Set((await listRoutes(ctx.app)).map(routeKey));
      const listed = [...Object.values(COMPARED_ROUTES), ...Object.keys(EXCLUDED_ROUTES)];

      expect(listed.filter((key) => !registered.has(key))).toEqual([]);
      expect(new Set(listed).size).toBe(listed.length);
    });
  });

  it.each(CASES)(
    'F6 T034 US2.1, US2.4, FR-012, SC-003, AC-4, AC-5, C13, N-PRV-01: %s, бронировал %s — ответы всех роутов те же, что без брони; ключей и данных брони нет',
    async (_who, _by, viewpoint, reserver) => {
      const free = await play(await createWorld(viewpoint));

      // Каждая строка перечня выполнена.
      expect(new Set(free.map(({ step }) => step.code))).toEqual(
        new Set(Object.keys(COMPARED_ROUTES)),
      );

      const world = await createWorld(viewpoint);
      const reservationId = await reserveFirst(world, reserver);
      const reserved = await play(world);

      expect(reserved).toHaveLength(free.length);
      for (const [index, { step, response, seen }] of reserved.entries()) {
        const title = titleOf(step);

        expect(seen, title).toEqual(free[index]!.seen);
        expect(reservationKeys(response), title).toEqual([]);
        expect(response.body.includes(reservationId), title).toBe(false);
        expect(response.body.includes(GUEST_NAME), title).toBe(false);
      }
    },
  );

  it.each(CASES)(
    'F9 T024 US3.1, FR-005, FR-022, AC-7, N-PRV-01, N-PRV-02: %s, бронировал %s — за 4 дня до архива, событие прошло 3 дня назад: ответы и запросы к БД те же, что без брони; чтения владельца к reservation не обращаются',
    async (_who, _by, viewpoint, reserver) => {
      const run = async (reserved: boolean) => {
        setDay(WORLD_DAY);
        const world = await createWorld(viewpoint);
        if (reserved) await reserveFirst(world, reserver);
        setDay(FOUR_DAYS_BEFORE);
        const recorded = await play({ ...world, cookie: await sessionCookie(ctx, world.actor) });

        return { world, recorded };
      };
      const free = (await run(false)).recorded;
      const { recorded } = await run(true);

      expect(recorded).toHaveLength(free.length);
      for (const [index, { step, seen, queries }] of recorded.entries()) {
        const title = titleOf(step);

        expect(seen, title).toEqual(free[index]!.seen);
        expect(queries.length, title).toBeGreaterThan(0);
        expect(queries, title).toEqual(free[index]!.queries);
        if (step.status === 200 && /^(W|L|EV|SH|RM|FD)-/.test(step.code)) {
          expect(
            queries.filter((text) => text.includes('"reservation"')),
            title,
          ).toEqual([]);
        }
      }
    },
  );

  it('F9 T024 контроль: день архива вишлиста сценария — 2027-02-24, за 4 дня он активен', async () => {
    setDay(WORLD_DAY);
    const { list, admin } = await createWorld(VIEWPOINTS[0][1]);

    for (const [day, status] of [
      ['2027-02-23', 'active'],
      ['2027-02-24', 'archived'],
    ] as const) {
      setDay(day);
      const cookie = await sessionCookie(ctx, admin);
      expect((await ownerSend(ctx, { method: 'GET', url: '/api/events', cookie })).statusCode).toBe(
        200,
      );
      expect(await statusOf(ctx, list.id)).toBe(status);
    }
  });

  it.each(CASES)(
    'F6 T034 US2.1, FR-012, SC-003: %s, бронировал %s — у двух одинаковых желаний, занятого и свободного, ответы отличаются только id и временем',
    async (_who, _by, viewpoint, reserver) => {
      const world = await createWorld(viewpoint);
      await reserveFirst(world, reserver);
      const recorded = await play(world);
      const twinNames = { [world.first.id]: 'желание', [world.second.id]: 'желание' };

      const pairs = recorded.flatMap((taken, index) => {
        const next = recorded[index + 1];
        return taken.step.twin === 'first' && next ? [[taken, next] as const] : [];
      });
      expect(new Set(pairs.map(([{ step }]) => step.code))).toEqual(
        new Set(['W-3', 'L-10', 'L-7', 'W-4', 'L-8', 'W-5']),
      );
      for (const [taken, vacant] of pairs) {
        expect(vacant.step.twin).toBe('second');
        expect(comparable(taken.response, twinNames), titleOf(taken.step)).toEqual(
          comparable(vacant.response, twinNames),
        );
      }

      // Строки одного списка: W-1, L-6, L-6 архива (F9), L-9, G-1.
      const lists = recorded.filter(
        ({ step }) =>
          ['W-1', 'L-6', 'L-9', 'G-1'].includes(step.code) &&
          (step.label === undefined || step.label.startsWith('до изменений')),
      );
      expect(lists.map(({ step }) => step.code)).toEqual(['W-1', 'L-6', 'L-6', 'L-9', 'G-1']);
      for (const { step, response } of lists) {
        const rows = response.json<{ wishes: Record<string, unknown>[] }>().wishes;
        const rowOf = (id: string) => ({
          ...rows.find((row) => row.id === id)!,
          id: '<id>',
          createdAt: '<time>',
        });

        expect(rowOf(world.first.id), titleOf(step)).toEqual(rowOf(world.second.id));
      }
    },
  );

  describe('F6 T048, T075 G-2…G-5: владелец прав гостя сверх токена не получает (FR-012, FR-028, РК-1)', () => {
    it.each(CASES)(
      'F6 T048, T075 FR-012, FR-028, C13: %s, бронировал %s — cookie и X-Profile-Id без токена → тот же 404, что без брони; с токеном ссылки ответ побайтно как у гостя без входа',
      async (_who, _by, viewpoint, reserver) => {
        const guestRequests = async (w: World) => {
          const as = { cookie: w.cookie, profileId: w.selected };
          const body = (wishId: string) => ({
            wishId,
            guestName: GUEST_NAME,
            reservationToken: newReservationToken(),
          });
          const refused: ComparableResponse[] = [];
          for (const request of [
            { method: 'GET', url: RESERVED_URL },
            { method: 'GET', url: GUEST_RESERVATION_URL },
            { method: 'DELETE', url: GUEST_RESERVATION_URL },
            { method: 'POST', url: GUEST_RESERVATIONS_URL, payload: body(w.first.id) },
            { method: 'POST', url: GUEST_RESERVATIONS_URL, payload: body(w.second.id) },
          ] as const) {
            const response = await ownerSend(ctx, { ...request, ...as });
            expectRefusal(response, 404, 'NOT_FOUND');
            refused.push(comparable(response, w.names));
          }

          return refused;
        };

        const free = await guestRequests(await createWorld(viewpoint));
        const world = await createWorld(viewpoint);
        const reservationId = await reserveFirst(world, reserver);
        expect(await guestRequests(world)).toEqual(free);

        const authorization = `Bearer ${world.link.token}`;
        const request = { method: 'GET', url: RESERVED_URL, authorization } as const;
        const signedIn = await ownerSend(ctx, {
          ...request,
          cookie: world.cookie,
          profileId: world.selected,
        });
        const anonymous = await ownerSend(ctx, { ...request, cookie: '' });
        // Контроль: по ссылке занятое желание названо и гостю, и владельцу (РК-1).
        expect(anonymous.json<unknown>()).toEqual({ wishIds: [world.first.id] });
        expect(comparable(signedIn, {})).toEqual(comparable(anonymous, {}));
        expect(signedIn.body).toBe(anonymous.body);
        for (const secret of [reservationId, GUEST_NAME, world.giver.displayName]) {
          expect(signedIn.body.includes(secret)).toBe(false);
        }
      },
    );
  });

  describe('F6 T069 L-16: брони своего вишлиста (FR-012, FR-018, F8 S-6, C13)', () => {
    it.each(CASES)(
      'F6 T069 FR-012, FR-013, F8 S-6, AC-12, C13: %s, бронировал %s — L-16 вишлиста без X-Profile-Id и со своим профилем (своего — и с профилем ребёнка) → 404, ответ и запросы к БД те же, что без брони; управляющий с профилем ребёнка видит имя',
      async (_who, _by, viewpoint, reserver) => {
        const read = (w: World, wishlistId: string, profileId?: string) =>
          ownerSend(ctx, {
            method: 'GET',
            url: wishlistReservationsUrl(wishlistId),
            cookie: w.cookie,
            profileId,
          });
        const refusals = async (w: World) => {
          const seen = [];
          for (const profileId of [
            undefined,
            w.actor.profileId,
            ...(viewpoint.child ? [] : [w.kid.profileId]),
          ]) {
            const { result, queries } = await withQueries(() => read(w, w.list.id, profileId));
            expectRefusal(result, 404, 'NOT_FOUND');
            seen.push({ response: comparable(result, {}), queries });
          }
          return seen;
        };

        const free = await refusals(await createWorld(viewpoint));
        const world = await createWorld(viewpoint);
        const reservationId = await reserveFirst(world, reserver);
        expect(await refusals(world)).toEqual(free);

        // Контроль: роут есть. Вишлист ребёнка — имя дарящего, у нового пустого — ничего.
        if (viewpoint.child) {
          expect(
            wishlistReservationsOf(await read(world, world.list.id, world.kid.profileId)),
          ).toEqual([
            reserver === 'member'
              ? {
                  wishId: world.first.id,
                  state: 'takenByMember',
                  reserverName: world.giver.displayName,
                  gifted: false,
                }
              : {
                  wishId: world.first.id,
                  state: 'takenByGuest',
                  reserverName: GUEST_NAME,
                  reservationId,
                  gifted: false,
                },
          ]);
        } else {
          const { familyId } = world.list;
          const kidList = await createWishlist(ctx, {
            family: { id: familyId, name: 'Семья' },
            profileId: world.kid.profileId,
          });
          expect(
            wishlistReservationsOf(await read(world, kidList.id, world.kid.profileId)),
          ).toEqual([]);
        }
      },
    );
  });

  describe('F6 T062 RS-2: «Мои брони» владельца (FR-012, FR-039, C13)', () => {
    it.each(CASES)(
      'F6 T062 FR-012, FR-039, C13, N-PRV-01: %s, бронировал %s — RS-2 актора содержит только его бронь чужого желания; ответ тот же, что до брони его желания; у дарящего-участника бронь видна',
      async (_who, _by, viewpoint, reserver) => {
        const world = await createWorld(viewpoint);
        const own = await createReservation(ctx, {
          wish: world.giverWish,
          reserver: world.actor,
        });
        const list = (cookie: string) =>
          ownerSend(ctx, {
            method: 'GET',
            url: '/api/reservations',
            cookie,
            profileId: cookie === world.cookie ? world.selected : undefined,
          });
        const idsOf = (response: TestResponse) => {
          expect(response.statusCode, response.body).toBe(200);
          return response
            .json<{ reservations: { id: string }[] }>()
            .reservations.map(({ id }) => id);
        };
        const before = await list(world.cookie);
        expect(idsOf(before)).toEqual([own.id]);

        const byGiver =
          reserver === 'member'
            ? await createReservation(ctx, { wish: world.first, reserver: world.giver })
            : (
                await createGuestReservation(ctx, {
                  wish: world.first,
                  link: world.link,
                  guestName: GUEST_NAME,
                })
              ).reservation;

        const after = await list(world.cookie);
        expect(comparable(after, {})).toEqual(comparable(before, {}));
        expect(after.body).toBe(before.body);
        // Контроль: бронь есть и названа в списке дарящего; гостевой нет ни у кого.
        expect(await reservationRows(ctx)).toHaveLength(2);
        expect(idsOf(await list(await sessionCookie(ctx, world.giver)))).toEqual(
          reserver === 'member' ? [byGiver.id] : [],
        );
      },
    );
  });

  describe('F9 T041 RS-4: «Подаренные» владельца (FR-022, FR-036, C13)', () => {
    it.each(CASES)(
      'F9 T041 FR-022, FR-036, C13, N-PRV-01: %s, подарил %s — RS-4 и RS-2 актора содержат только его брони чужих желаний; ответы побайтно те же, что до брони его желания; у дарящего-участника подаренная видна',
      async (_who, _by, viewpoint, reserver) => {
        const world = await createWorld(viewpoint);
        const own = await createReservation(ctx, {
          wish: world.giverWish,
          reserver: world.actor,
          status: 'gifted',
        });
        const read = (url: string, cookie: string) =>
          ownerSend(ctx, {
            method: 'GET',
            url,
            cookie,
            profileId: cookie === world.cookie ? world.selected : undefined,
          });
        const idsOf = (response: TestResponse) => {
          expect(response.statusCode, response.body).toBe(200);
          return response
            .json<{ reservations: { id: string }[] }>()
            .reservations.map(({ id }) => id);
        };
        const lists = async () => [
          await read(GIFTED_RESERVATIONS_URL, world.cookie),
          await read('/api/reservations', world.cookie),
        ];
        const before = await lists();
        expect(before.map(idsOf)).toEqual([[own.id], []]);

        const status = 'gifted' as const;
        const row =
          reserver === 'member'
            ? await createReservation(ctx, { wish: world.first, reserver: world.giver, status })
            : (
                await createGuestReservation(ctx, {
                  wish: world.first,
                  link: world.link,
                  guestName: GUEST_NAME,
                  status,
                })
              ).reservation;

        const after = await lists();
        expect(after.map(({ body }) => body)).toEqual(before.map(({ body }) => body));
        expect(after.map((response) => comparable(response, {}))).toEqual(
          before.map((response) => comparable(response, {})),
        );
        // Контроль: бронь есть и названа в списке дарящего; гостевой нет ни у кого.
        expect(await reservationRows(ctx)).toHaveLength(2);
        const giverCookie = await sessionCookie(ctx, world.giver);
        expect(idsOf(await read(GIFTED_RESERVATIONS_URL, giverCookie))).toEqual(
          reserver === 'member' ? [row.id] : [],
        );
      },
    );
  });
});
