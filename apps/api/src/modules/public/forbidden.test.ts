import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import { AppError } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { isArchiveCheck } from '../../test/archive.js';
import {
  addToWishlist,
  createFamily,
  createGuestReservation,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
} from '../../test/factories.js';
import {
  cancelGuestReservation,
  createGuestFixture,
  getGuestReservation,
  getReservedWishes,
  type GuestRequestOptions,
  guestReserve,
  newReservationToken,
  postGuestReservation,
} from '../../test/guest-reservation-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { withQueries } from '../../test/owner-privacy.js';
import { expectNoContent, expectRefusal } from '../../test/reservation-requests.js';
import type * as PageModule from '../shared-wishlists/page.js';
import * as page from '../shared-wishlists/page.js';

// F5 T042, C19, R-3 (G-1). Источник: specs/006-wishlist-access/tasks.md T042; contracts/api.md,
// «Общие правила» («403 FORBIDDEN — отказ assertCan … проверяется тестом с подменой assertCan»),
// G-1; research.md R-2, R-3 (C19 для G-1: установление субъекта по заголовку — до assertCan, чтение
// вишлиста и желаний — после), R-22; docs/permissions.md, раздел 3. Гостю `wishlist.view`
// разрешён: отказ `assertCan` получить можно только подменой. Токены — значения фабрики (C14).

vi.mock('../../authz/policy.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Policy>()),
  assertCan: vi.fn(),
}));

vi.mock('../shared-wishlists/page.js', async (importOriginal) => {
  const actual = await importOriginal<typeof PageModule>();
  return { ...actual, guestWishlistPage: vi.fn(actual.guestWishlistPage) };
});

const actual = await vi.importActual<typeof Policy>('../../authz/policy.js');
const actualPage = await vi.importActual<typeof PageModule>('../shared-wishlists/page.js');
const assertCan = vi.mocked(policy.assertCan);
const guestWishlistPage = vi.mocked(page.guestWishlistPage);

const GUEST_URL = '/api/public/wishlist';
const FORBIDDEN_BODY = { error: { code: 'FORBIDDEN', message: 'FORBIDDEN' } };
const UNKNOWN_TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';

function denyAll(): void {
  assertCan.mockImplementation(() => {
    throw new AppError('FORBIDDEN');
  });
}

describe('F5 T042 C19, R-3: G-1 — отказ assertCan → 403 FORBIDDEN до чтения вишлиста', () => {
  let ctx: TestApp;
  let ipSequence = 0;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    assertCan.mockImplementation(actual.assertCan);
    guestWishlistPage.mockImplementation(actualPage.guestWishlistPage);
  });

  afterEach(() => {
    assertCan.mockReset();
    guestWishlistPage.mockReset();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Каждый запрос — с нового адреса: лимит G-1 (R-13) тест не исчерпывает.
  function guest(authorization: string) {
    ipSequence += 1;
    return ctx.app.inject({
      method: 'GET',
      url: GUEST_URL,
      headers: { authorization },
      remoteAddress: `198.51.100.${ipSequence % 250}`,
    });
  }

  async function setup() {
    const { family, admin } = await createFamily(ctx);
    const list = await createWishlist(ctx, {
      family,
      profileId: admin.profileId,
      title: 'Вишлист по ссылке',
    });
    const wish = await createWish(ctx, { family, profileId: admin.profileId, title: 'Наушники' });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    const link = await createShareLink(ctx, { family, wishlistId: list.id });

    return { family, list, link };
  }

  it('F5 T042 контроль: с настоящим assertCan действующий токен → 200; assertCan вызван с субъектом «гость» и wishlist.view; страница прочитана через guestWishlistPage', async () => {
    const { family, list, link } = await setup();

    const response = await guest(`Bearer ${link.token}`);

    expect(response.statusCode).toBe(200);
    expect(assertCan).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'guest',
        shareLinkId: link.id,
        wishlistId: list.id,
        familyId: family.id,
      }),
      'wishlist.view',
    );
    expect(guestWishlistPage).toHaveBeenCalled();
  });

  it('F5 T042 C19, R-3: assertCan отказывает — действующий токен → 403 FORBIDDEN; assertCan вызван с гостем и wishlist.view; guestWishlistPage не вызван; данных нет, БД без изменений', async () => {
    const { family, list, link } = await setup();
    const before = await dbSnapshot(ctx.db);
    denyAll();

    const response = await guest(`Bearer ${link.token}`);

    expectEnvelope(response, 403, 'FORBIDDEN');
    expect(response.json<unknown>()).toEqual(FORBIDDEN_BODY);
    expect(response.body).not.toContain('Вишлист по ссылке');
    expect(response.body).not.toContain('Наушники');
    expect(assertCan).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'guest',
        shareLinkId: link.id,
        wishlistId: list.id,
        familyId: family.id,
      }),
      'wishlist.view',
    );
    expect(guestWishlistPage).not.toHaveBeenCalled();
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  });

  it.each([
    ['несуществующий токен', `Bearer ${UNKNOWN_TOKEN}`],
    ['42 символа', 'Bearer short'],
    ['схема Basic', `Basic ${UNKNOWN_TOKEN}`],
  ])(
    'F5 T042 R-3: assertCan отказывает, %s → 404 (субъект не установлен), assertCan и guestWishlistPage не вызваны; действующий токен → 403',
    async (_title, authorization) => {
      const { link } = await setup();
      denyAll();

      const response = await guest(authorization);

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(assertCan).not.toHaveBeenCalled();
      expect(guestWishlistPage).not.toHaveBeenCalled();

      // Контроль: роут есть, отказ assertCan наступает для действующего токена.
      expectEnvelope(await guest(`Bearer ${link.token}`), 403, 'FORBIDDEN');
    },
  );
});

// F6 T048, C19: G-2, G-3, G-4; T075 — G-5. Источник: specs/010-reservations/tasks.md T048, T075; contracts/api.md,
// «Роуты» (столбец `assertCan`), «Порядок отказов»; research.md R-7, R-8. Субъект устанавливается до
// `assertCan`: один запрос по хешу токена; желания и брони читаются только после.
describe('F6 T048, T075 C19: G-2…G-5 — отказ assertCan → 403 FORBIDDEN до чтения желаний и броней', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    assertCan.mockImplementation(actual.assertCan);
    guestWishlistPage.mockImplementation(actualPage.guestWishlistPage);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    assertCan.mockReset();
    guestWishlistPage.mockReset();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function setup() {
    const f = await createGuestFixture(ctx, 2);
    const guest = await createGuestReservation(ctx, {
      wish: f.wishes[0]!,
      link: f.link,
      guestName: 'Тётя Зоя',
    });

    return { ...f, guest };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;
  type RouteCase = {
    route: string;
    action: Policy.Action;
    successStatus: number;
    token: (s: Setup) => string;
    subject: (s: Setup) => object;
    run: (s: Setup, options: GuestRequestOptions) => Promise<TestResponse>;
  };

  const linkGuest = (s: Setup) => ({
    kind: 'guest',
    shareLinkId: s.link.id,
    wishlistId: s.list.id,
    familyId: s.family.id,
  });
  const ROUTES: readonly RouteCase[] = [
    {
      route: 'G-2 GET /api/public/wishlist/reserved',
      action: 'reservation.view',
      successStatus: 200,
      token: (s) => s.link.token,
      subject: linkGuest,
      run: (_s, options) => getReservedWishes(ctx, options),
    },
    {
      route: 'G-3 POST /api/public/reservations',
      action: 'reservation.create',
      successStatus: 204,
      token: (s) => s.link.token,
      subject: linkGuest,
      run: (s, options) => guestReserve(ctx, { wishId: s.wishes[1]!.id }, options),
    },
    {
      route: 'G-4 GET /api/public/reservation',
      action: 'reservation.viewOwn',
      successStatus: 200,
      token: (s) => s.guest.token,
      subject: (s) => ({
        kind: 'reservationGuest',
        reservationId: s.guest.reservation.id,
        familyId: s.family.id,
      }),
      run: (_s, options) => getGuestReservation(ctx, options),
    },
    {
      route: 'G-5 DELETE /api/public/reservation',
      action: 'reservation.cancel',
      successStatus: 204,
      token: (s) => s.guest.token,
      subject: (s) => ({
        kind: 'reservationGuest',
        reservationId: s.guest.reservation.id,
        familyId: s.family.id,
      }),
      run: (_s, options) => cancelGuestReservation(ctx, options),
    },
  ];

  function denyAll(): void {
    assertCan.mockImplementation(() => {
      throw new AppError('FORBIDDEN');
    });
  }

  describe.each(ROUTES)('$route', ({ action, successStatus, token, subject, run }) => {
    it(`F6 T048 контроль: с настоящим assertCan → ${successStatus}; assertCan вызван один раз с субъектом токена и ${action}`, async () => {
      const s = await setup();

      const response = await run(s, { token: token(s) });

      expect(response.statusCode, response.body).toBe(successStatus);
      expect(assertCan.mock.calls).toEqual([[subject(s), action]]);
    });

    it('F6 T048 C19, R-7: assertCan отказывает, токен действующий → 403 FORBIDDEN; из БД прочитан только субъект — один запрос без желаний; БД без изменений', async () => {
      const s = await setup();
      const before = await dbSnapshot(ctx.db);
      denyAll();

      const { result: response, queries } = await withQueries(() => run(s, { token: token(s) }));

      expectRefusal(response, 403, 'FORBIDDEN');
      expect(response.headers['x-robots-tag']).toBe('noindex');
      expect(assertCan.mock.calls).toEqual([[subject(s), action]]);
      // F9 R-3, S-4: субъект гостя — ещё и состояние вишлиста ссылки; рядом — одна проверка перехода.
      const checks = queries.filter(isArchiveCheck);
      const subjectQueries = queries.filter((text) => !isArchiveCheck(text));
      expect(checks.length).toBeLessThanOrEqual(1);
      expect(subjectQueries).toHaveLength(1);
      expect(subjectQueries[0]).not.toMatch(/"(wish|wishlist_item)"|"title"/);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F6 T048 R-7: assertCan отказывает, субъекта нет — неизвестный токен, другой вид токена, нет заголовка → 404, assertCan не вызван; действующий → 403', async () => {
      const s = await setup();
      const wrongKind = token(s) === s.link.token ? s.guest.token : s.link.token;
      denyAll();

      for (const options of [{ token: newReservationToken() }, { token: wrongKind }, {}]) {
        expectRefusal(await run(s, options), 404, 'NOT_FOUND');
      }
      expect(assertCan).not.toHaveBeenCalled();

      expectRefusal(await run(s, { token: token(s) }), 403, 'FORBIDDEN');
    });
  });

  it('F6 T048 «Порядок отказов»: G-3 — неверное тело → 400 до assertCan; отказ assertCan (403) лимит 10 в час не расходует', async () => {
    const s = await setup();
    const options = { token: s.link.token, ip: '203.0.113.195' };
    denyAll();

    expectEnvelope(await postGuestReservation(ctx, {}, options), 400, 'VALIDATION_ERROR');
    expect(assertCan).not.toHaveBeenCalled();
    for (let attempt = 1; attempt <= 11; attempt += 1) {
      expectRefusal(
        await guestReserve(ctx, { wishId: s.wishes[1]!.id }, options),
        403,
        'FORBIDDEN',
      );
    }

    assertCan.mockImplementation(actual.assertCan);
    expectNoContent(await guestReserve(ctx, { wishId: s.wishes[1]!.id }, options));
  });
});
