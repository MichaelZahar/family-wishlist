import {
  wishlistSchema,
  wishlistsResponseSchema,
  type WishlistsResponse,
} from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  createFamily,
  createTwoFamilies,
  createWishlist,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';

// F4 T023, L-1. Источник: specs/003-wishlists/tasks.md T023; spec.md US1, FR-002, FR-003, FR-007;
// contracts/api.md L-1, `WishlistsResponse` (✅ Q-38); research.md R-1, R-4; data-model.md I-2.

const WISHLIST_KEYS = Object.keys(wishlistSchema.shape).sort();

describe('F4 T023 L-1 GET /api/wishlists', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function getList(cookie?: string) {
    return ctx.app.inject({
      method: 'GET',
      url: '/api/wishlists',
      headers: cookie ? { cookie } : {},
    });
  }

  async function actor(): Promise<{ family: TestFamily; admin: TestUser; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return { family, admin, cookie: await sessionCookie(ctx, admin) };
  }

  function expectList(response: TestResponse): WishlistsResponse {
    expect(response.statusCode).toBe(200);
    const body = response.json<WishlistsResponse>();

    expect(Object.keys(body)).toEqual(['wishlists']);
    expect(wishlistsResponseSchema.safeParse(body).success).toBe(true);
    for (const item of body.wishlists) {
      expect(Object.keys(item).sort()).toEqual(WISHLIST_KEYS);
    }

    return body;
  }

  it('F4 T023 FR-007: пустой список → 200 { wishlists: [] }', async () => {
    const { cookie } = await actor();

    expect(expectList(await getList(cookie))).toEqual({ wishlists: [] });
  });

  it('F4 T023 FR-002, ✅ Q-38: новые первыми — createdAt по убыванию', async () => {
    const { family, admin, cookie } = await actor();
    const owner = { family, profileId: admin.profileId };
    const oldest = await createWishlist(ctx, {
      ...owner,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const newest = await createWishlist(ctx, {
      ...owner,
      createdAt: new Date('2026-03-01T00:00:00.000Z'),
    });
    const middle = await createWishlist(ctx, {
      ...owner,
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
    });

    const body = expectList(await getList(cookie));

    expect(body.wishlists.map((item) => item.id)).toEqual([newest.id, middle.id, oldest.id]);
  });

  it('F4 T023 ✅ Q-38, R-4: при равном createdAt — по id убыванию', async () => {
    const { family, admin, cookie } = await actor();
    const createdAt = new Date('2026-06-01T12:00:00.123Z');
    const created = await Promise.all(
      [1, 2, 3, 4].map(() =>
        createWishlist(ctx, { family, profileId: admin.profileId, createdAt }),
      ),
    );
    const expected = created.map((item) => item.id).sort((x, y) => (x < y ? 1 : x > y ? -1 : 0));

    expect(expectList(await getList(cookie)).wishlists.map((item) => item.id)).toEqual(expected);
  });

  it('F4 T023 FR-003: элемент — id, title, event: null, createdAt из БД', async () => {
    const { family, admin, cookie } = await actor();
    const created = await createWishlist(ctx, {
      family,
      profileId: admin.profileId,
      title: 'На Новый год',
      createdAt: new Date('2026-05-01T10:20:30.456Z'),
    });

    expect(expectList(await getList(cookie)).wishlists).toEqual([
      {
        id: created.id,
        title: 'На Новый год',
        event: null,
        createdAt: '2026-05-01T10:20:30.456Z',
        // F5 T015, R-10: без доступов и ссылок вишлист не открыт.
        isOpen: false,
      },
    ]);
  });

  it('F4 T023 I-2, R-1: в списке только вишлисты актора — не другого участника семьи и не другой семьи', async () => {
    const { a, b } = await createTwoFamilies(ctx);
    const own = await createWishlist(ctx, { family: a.family, profileId: a.member.profileId });
    await createWishlist(ctx, { family: a.family, profileId: a.admin.profileId });
    await createWishlist(ctx, { family: b.family, profileId: b.member.profileId });

    const body = expectList(await getList(await sessionCookie(ctx, a.member)));

    expect(body.wishlists.map((item) => item.id)).toEqual([own.id]);
  });

  it('F4 T023 R-2: без сессии → 401 UNAUTHENTICATED; с сессией → 200', async () => {
    const { family, admin, cookie } = await actor();
    const created = await createWishlist(ctx, { family, profileId: admin.profileId });

    const response = await getList();

    expectEnvelope(response, 401, 'UNAUTHENTICATED');
    expect(response.body).not.toContain(created.title);
    expectList(await getList(cookie));
  });

  it('F4 T023 «Общие правила» F1: ответ 200 с Cache-Control: no-store', async () => {
    const { cookie } = await actor();

    const response = await getList(cookie);

    expectList(response);
    expect(response.headers['cache-control']).toBe('no-store');
  });
});
