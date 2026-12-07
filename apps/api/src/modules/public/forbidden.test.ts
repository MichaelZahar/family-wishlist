import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import { AppError } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addToWishlist,
  createFamily,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
} from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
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
