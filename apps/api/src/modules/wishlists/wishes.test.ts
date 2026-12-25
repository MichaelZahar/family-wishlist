import {
  wishlistWishesResponseSchema,
  wishSchema,
  type WishlistWishesResponse,
} from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wish } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createFamily,
  createTwoFamilies,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import {
  CHILD_ISOLATION_ACTORS,
  createChildIsolationFixture,
  expectChildIsolated,
  expectSiblingIsolated,
  injectAsManager,
  type ChildIsolationFixture,
} from '../../test/child-isolation.js';
import { expectIsolated } from '../../test/isolation.js';

// F4 T025, L-6 первая страница. Источник: specs/003-wishlists/tasks.md T025; spec.md US1, FR-010,
// FR-013, FR-017, FR-018, FR-040…FR-042; contracts/api.md L-6, `WishlistWishesResponse`,
// «Изоляция»; research.md R-1, R-2, R-5, R-12, R-17; D-09; C13; N-SEC-02.

const WISH_KEYS = Object.keys(wishSchema.shape).sort();
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

type Owner = { family: TestFamily; profileId: string };

describe('F4 T025 L-6 GET /api/wishlists/:wishlistId/wishes, первая страница', () => {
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

  function getWishes(wishlistId: string, cookie?: string) {
    return ctx.app.inject({
      method: 'GET',
      url: `/api/wishlists/${wishlistId}/wishes`,
      headers: cookie ? { cookie } : {},
    });
  }

  async function actor(): Promise<{ owner: Owner; admin: TestUser; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return {
      owner: { family, profileId: admin.profileId },
      admin,
      cookie: await sessionCookie(ctx, admin),
    };
  }

  async function add(wishlistId: string, owner: Owner, wishId: string, position?: number) {
    await addToWishlist(ctx, {
      wishlistId,
      wishId,
      familyId: owner.family.id,
      ...(position === undefined ? {} : { position }),
    });
  }

  function expectPage(response: TestResponse): WishlistWishesResponse {
    expect(response.statusCode).toBe(200);
    const body = response.json<WishlistWishesResponse>();

    expect(Object.keys(body).sort()).toEqual(['nextCursor', 'wishes']);
    expect(wishlistWishesResponseSchema.safeParse(body).success).toBe(true);
    for (const item of body.wishes) {
      // Ключи ровно как в `wishSchema` F2: брони, familyId, ownerProfileId, position — нет (C13, R-17).
      expect(Object.keys(item).sort()).toEqual(WISH_KEYS);
    }

    return body;
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  it('F4 T025 FR-021: пустой вишлист → 200 { wishes: [], nextCursor: null }', async () => {
    const { owner, cookie } = await actor();
    const list = await createWishlist(ctx, owner);

    const response = await getWishes(list.id, cookie);

    expect(expectPage(response)).toEqual({ wishes: [], nextCursor: null });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('F4 T025 FR-013, ✅ Q-37: желания по position возрастанию, а не по createdAt', async () => {
    const { owner, cookie } = await actor();
    const list = await createWishlist(ctx, owner);
    const newest = await createWish(ctx, {
      ...owner,
      createdAt: new Date('2026-03-01T00:00:00.000Z'),
    });
    const oldest = await createWish(ctx, {
      ...owner,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const middle = await createWish(ctx, {
      ...owner,
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
    });
    await add(list.id, owner, middle.id, 5);
    await add(list.id, owner, newest.id, 9);
    await add(list.id, owner, oldest.id, 2);

    const body = expectPage(await getWishes(list.id, cookie));

    expect(body.wishes.map((item) => item.id)).toEqual([oldest.id, middle.id, newest.id]);
    expect(body.nextCursor).toBeNull();
  });

  it('F4 T025 FR-017, C13: элемент — значения желания из БД, ключи wishSchema', async () => {
    const { owner, cookie } = await actor();
    const list = await createWishlist(ctx, owner);
    const full = await createWish(ctx, {
      ...owner,
      title: 'Наушники',
      description: 'Беспроводные',
      url: 'https://Example.test/A%20b/?q=1#x',
      price: '1500.5',
      currency: 'EUR',
      createdAt: new Date('2026-05-01T10:20:30.456Z'),
    });
    await add(list.id, owner, full.id);

    expect(expectPage(await getWishes(list.id, cookie)).wishes).toEqual([
      {
        id: full.id,
        title: 'Наушники',
        description: 'Беспроводные',
        url: 'https://Example.test/A%20b/?q=1#x',
        price: '1500.50',
        currency: 'EUR',
        imageUrl: null,
        store: null,
        parseStatus: 'not_parsed',
        createdAt: '2026-05-01T10:20:30.456Z',
        gifted: false,
      },
    ]);
  });

  // F3 T097 · specs/004-link-parsing FR-049; research.md R-29, находка M-4: L-6 отдаёт поля F3
  // желания как есть; желание F2 — значения по умолчанию.
  it('F3 T097 FR-049, R-29: imageUrl, store, parseStatus: "success" — ровно значения из БД; желание F2 — null, null, "not_parsed"; ответ проходит wishlistWishesResponseSchema', async () => {
    const { owner, cookie } = await actor();
    const list = await createWishlist(ctx, owner);
    const parsed = await createWish(ctx, {
      ...owner,
      title: 'Кофемолка',
      url: 'https://www.shop.test/item/a',
      imageUrl: 'https://img.shop.test/A%20b/item.jpg?size=640#x',
      store: 'Магазин A',
      parseStatus: 'success',
      createdAt: new Date('2026-12-06T10:00:01.000Z'),
    });
    const legacy = await createWish(ctx, {
      ...owner,
      title: 'Желание до F3',
      createdAt: new Date('2026-12-06T10:00:00.000Z'),
    });
    await add(list.id, owner, parsed.id);
    await add(list.id, owner, legacy.id);

    const body = expectPage(await getWishes(list.id, cookie));

    expect(wishlistWishesResponseSchema.parse(body)).toEqual(body);
    expect(
      body.wishes.map(({ id, imageUrl, store, parseStatus }) => ({
        id,
        imageUrl,
        store,
        parseStatus,
      })),
    ).toEqual([
      {
        id: parsed.id,
        imageUrl: 'https://img.shop.test/A%20b/item.jpg?size=640#x',
        store: 'Магазин A',
        parseStatus: 'success',
      },
      { id: legacy.id, imageUrl: null, store: null, parseStatus: 'not_parsed' },
    ]);
  });

  it('F4 T025 D-09, FR-018, R-12: желание, удалённое из пула, не показывается', async () => {
    const { owner, cookie } = await actor();
    const list = await createWishlist(ctx, owner);
    const alive = await createWish(ctx, owner);
    const deleted = await createWish(ctx, { ...owner, deletedAt: new Date() });
    await add(list.id, owner, deleted.id);
    await add(list.id, owner, alive.id);

    const body = expectPage(await getWishes(list.id, cookie));

    expect(body.wishes.map((item) => item.id)).toEqual([alive.id]);
  });

  it('F4 T025 FR-010: изменённое название желания видно в вишлисте', async () => {
    const { owner, cookie } = await actor();
    const list = await createWishlist(ctx, owner);
    const item = await createWish(ctx, { ...owner, title: 'Старое название' });
    await add(list.id, owner, item.id);

    await ctx.db.update(wish).set({ title: 'Новое название' }).where(eq(wish.id, item.id));

    const body = expectPage(await getWishes(list.id, cookie));

    expect(body.wishes.map((entry) => entry.title)).toEqual(['Новое название']);
  });

  it('F4 T025 R-5: ровно 50 желаний — одна страница, nextCursor: null', async () => {
    const { owner, cookie } = await actor();
    const list = await createWishlist(ctx, owner);
    for (let index = 0; index < 50; index += 1) {
      const item = await createWish(ctx, owner);
      await add(list.id, owner, item.id);
    }

    const body = expectPage(await getWishes(list.id, cookie));

    expect(body.wishes).toHaveLength(50);
    expect(body.nextCursor).toBeNull();
  });

  describe('изоляция (FR-040, FR-041, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T025 FR-040, ✅ Q-41: %s открывает состав вишлиста %s своей семьи → 404; владелец → 200',
      async (actorRole, ownerRole) => {
        const { family, admin } = await createFamily(ctx);
        const member = await addMember(ctx, family);
        const users = { admin, member };
        const owner = { family, profileId: users[ownerRole].profileId };
        const list = await createWishlist(ctx, owner);
        const item = await createWish(ctx, { ...owner, title: 'Секретное желание' });
        await add(list.id, owner, item.id);

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[actorRole]),
          request: { method: 'GET', url: `/api/wishlists/${list.id}/wishes` },
        });

        expect(response.body).not.toContain('Секретное желание');
        const own = expectPage(
          await getWishes(list.id, await sessionCookie(ctx, users[ownerRole])),
        );
        expect(own.wishes.map((entry) => entry.id)).toEqual([item.id]);
      },
    );

    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T025 FR-041, N-SEC-02: %s семьи А открывает состав вишлиста %s семьи Б → 404; владелец → 200',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const owner = { family: b.family, profileId: b[ownerRole].profileId };
        const list = await createWishlist(ctx, owner);
        const item = await createWish(ctx, { ...owner, title: 'Секретное желание' });
        await add(list.id, owner, item.id);

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: { method: 'GET', url: `/api/wishlists/${list.id}/wishes` },
        });

        expect(response.body).not.toContain('Секретное желание');
        const own = expectPage(await getWishes(list.id, await sessionCookie(ctx, b[ownerRole])));
        expect(own.wishes.map((entry) => entry.id)).toEqual([item.id]);
      },
    );
  });

  describe('единый 404 и порядок отказов (FR-042, R-2, C19)', () => {
    it.each([
      ['несуществующий UUID', UNKNOWN_ID],
      ['не в формате UUID', 'not-a-uuid'],
    ])('F4 T025 FR-042: %s → 404 NOT_FOUND; свой вишлист → 200', async (_title, rawId) => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);

      expectNotFound(await getWishes(rawId, cookie));
      expectPage(await getWishes(list.id, cookie));
    });

    it('F4 T025 FR-042: ответы на несуществующий и не-UUID вишлист равны', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);

      const first = await getWishes(UNKNOWN_ID, cookie);
      const second = await getWishes('not-a-uuid', cookie);

      expectNotFound(first);
      expect(second.body).toBe(first.body);
      // Контроль: роут есть — свой вишлист открывается.
      expectPage(await getWishes(list.id, cookie));
    });

    it('F4 T025 R-2: без сессии → 401 UNAUTHENTICATED; владелец → 200', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);

      expectEnvelope(await getWishes(list.id), 401, 'UNAUTHENTICATED');
      expectEnvelope(await getWishes('not-a-uuid'), 401, 'UNAUTHENTICATED');
      expectPage(await getWishes(list.id, cookie));
    });
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Вишлисты», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 L-6 GET /api/wishlists/:wishlistId/wishes: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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

  // Вишлист профиля с одним желанием.
  async function listWithWish(fixture: ChildIsolationFixture, profileId: string, name: string) {
    const { family } = fixture;
    const list = await createWishlist(ctx, { family, profileId, title: `Вишлист ${name}` });
    const item = await createWish(ctx, { family, profileId, title: `Желание ${name}` });

    await addToWishlist(ctx, { wishlistId: list.id, wishId: item.id, familyId: family.id });

    return { wishlist: list, wish: item };
  }

  it.each(CHILD_ISOLATION_ACTORS)(
    'F8 T036 AC-7, FR-032, permissions.md «Вишлисты» «%s» ❌: L-6, вишлист с желанием ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 200',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await listWithWish(fixture, fixture.child.profileId, 'Р');
      const request = { method: 'GET' as const, url: `/api/wishlists/${data.wishlist.id}/wishes` };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(200);
    },
  );

  it('F8 T036 S-2, FR-033: L-6, управляющий Р и Р2 — вишлист с желанием Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 200', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await listWithWish(fixture, fixture.sibling.profileId, 'Р2');
    const request = { method: 'GET' as const, url: `/api/wishlists/${data.wishlist.id}/wishes` };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(200);
  });
});
