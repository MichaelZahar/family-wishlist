import {
  WISH_POOL_PAGE_SIZE,
  wishlistPoolResponseSchema,
  wishSchema,
  type WishlistPoolResponse,
} from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wishlistItem } from '../../db/schema/index.js';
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

// F4 T027, L-9 первая страница. Источник: specs/003-wishlists/tasks.md T027; spec.md US1, FR-020,
// FR-040…FR-042; contracts/api.md L-9, `WishlistPoolResponse`, «Изоляция»; research.md R-1, R-2,
// R-12, R-15, R-17; C5, C13; N-SEC-02. Порядок и размер страницы — W-1 F2.

const POOL_WISH_KEYS = [...Object.keys(wishSchema.shape), 'inWishlist'].sort();
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

// Код Postgres отказа вставки; `'inserted'` — строка вставлена. Drizzle кладёт ошибку драйвера в cause.
async function dbErrorCode(query: PromiseLike<unknown>): Promise<string | undefined> {
  try {
    await query;
    return 'inserted';
  } catch (error) {
    const source = error instanceof Error && error.cause ? error.cause : error;
    return (source as { code?: string }).code;
  }
}

type Owner = { family: TestFamily; profileId: string };

describe('F4 T027 L-9 GET /api/wishlists/:wishlistId/pool, первая страница', () => {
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

  function getPool(wishlistId: string, cookie?: string) {
    return ctx.app.inject({
      method: 'GET',
      url: `/api/wishlists/${wishlistId}/pool`,
      headers: cookie ? { cookie } : {},
    });
  }

  async function actor(): Promise<{ owner: Owner; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return {
      owner: { family, profileId: admin.profileId },
      cookie: await sessionCookie(ctx, admin),
    };
  }

  function expectPool(response: TestResponse): WishlistPoolResponse {
    expect(response.statusCode).toBe(200);
    const body = response.json<WishlistPoolResponse>();

    expect(Object.keys(body).sort()).toEqual(['nextCursor', 'wishes']);
    expect(wishlistPoolResponseSchema.safeParse(body).success).toBe(true);
    for (const item of body.wishes) {
      // Ключи `wishSchema` F2 + `inWishlist`: брони, familyId, ownerProfileId — нет (C13, R-17).
      expect(Object.keys(item).sort()).toEqual(POOL_WISH_KEYS);
    }

    return body;
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  it('F4 T027 FR-020: пустой пул → 200 { wishes: [], nextCursor: null }', async () => {
    const { owner, cookie } = await actor();
    const list = await createWishlist(ctx, owner);

    const response = await getPool(list.id, cookie);

    expect(expectPool(response)).toEqual({ wishes: [], nextCursor: null });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('F4 T027 W-1 F2, ✅ Q-29: порядок — createdAt убывает, при равенстве id убывает', async () => {
    const { owner, cookie } = await actor();
    const list = await createWishlist(ctx, owner);
    const oldest = await createWish(ctx, {
      ...owner,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const sameTime = new Date('2026-03-01T00:00:00.000Z');
    const tied = await Promise.all(
      [1, 2].map(() => createWish(ctx, { ...owner, createdAt: sameTime })),
    );
    const tiedIds = tied.map((item) => item.id).sort((x, y) => (x < y ? 1 : x > y ? -1 : 0));

    const body = expectPool(await getPool(list.id, cookie));

    expect(body.wishes.map((item) => item.id)).toEqual([...tiedIds, oldest.id]);
    expect(body.nextCursor).toBeNull();
  });

  it('F4 T027 W-1 F2: размер страницы WISH_POOL_PAGE_SIZE; есть следующая — nextCursor не null', async () => {
    const { owner, cookie } = await actor();
    const list = await createWishlist(ctx, owner);
    for (let index = 0; index <= WISH_POOL_PAGE_SIZE; index += 1) {
      await createWish(ctx, owner);
    }

    const body = expectPool(await getPool(list.id, cookie));

    expect(body.wishes).toHaveLength(WISH_POOL_PAGE_SIZE);
    expect(body.nextCursor).toEqual(expect.any(String));
  });

  // F3 T097 · specs/004-link-parsing FR-049; research.md R-29, находка M-4: L-9 отдаёт поля F3
  // желания как есть (страница выбора их не показывает, но контракт — `wishSchema`); желание F2 —
  // значения по умолчанию.
  it('F3 T097 FR-049, R-29: imageUrl, store, parseStatus: "success" — ровно значения из БД; желание F2 — null, null, "not_parsed"; ответ проходит wishlistPoolResponseSchema', async () => {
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
    await addToWishlist(ctx, { wishlistId: list.id, wishId: parsed.id, familyId: owner.family.id });

    const body = expectPool(await getPool(list.id, cookie));

    expect(wishlistPoolResponseSchema.parse(body)).toEqual(body);
    expect(
      body.wishes.map(({ id, imageUrl, store, parseStatus, inWishlist }) => ({
        id,
        imageUrl,
        store,
        parseStatus,
        inWishlist,
      })),
    ).toEqual([
      {
        id: parsed.id,
        imageUrl: 'https://img.shop.test/A%20b/item.jpg?size=640#x',
        store: 'Магазин A',
        parseStatus: 'success',
        inWishlist: true,
      },
      {
        id: legacy.id,
        imageUrl: null,
        store: null,
        parseStatus: 'not_parsed',
        inWishlist: false,
      },
    ]);
  });

  it('F4 T027 FR-020: inWishlist: true у желаний вишлиста, false у остальных', async () => {
    const { owner, cookie } = await actor();
    const list = await createWishlist(ctx, owner);
    const other = await createWishlist(ctx, owner);
    const inList = await createWish(ctx, {
      ...owner,
      createdAt: new Date('2026-03-01T00:00:00.000Z'),
    });
    const inOther = await createWish(ctx, {
      ...owner,
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
    });
    const free = await createWish(ctx, {
      ...owner,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: inList.id, familyId: owner.family.id });
    await addToWishlist(ctx, {
      wishlistId: other.id,
      wishId: inOther.id,
      familyId: owner.family.id,
    });

    const body = expectPool(await getPool(list.id, cookie));

    expect(body.wishes.map((item) => [item.id, item.inWishlist])).toEqual([
      [inList.id, true],
      [inOther.id, false],
      [free.id, false],
    ]);
  });

  it('F4 T027 FR-020, C13: элемент — значения желания из БД и inWishlist', async () => {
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

    expect(expectPool(await getPool(list.id, cookie)).wishes).toEqual([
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
        inWishlist: false,
      },
    ]);
  });

  it('F4 T027 D-09, R-12: удалённые желания не показываются, даже если входят в вишлист', async () => {
    const { owner, cookie } = await actor();
    const list = await createWishlist(ctx, owner);
    const alive = await createWish(ctx, owner);
    const deleted = await createWish(ctx, { ...owner, deletedAt: new Date() });
    await addToWishlist(ctx, {
      wishlistId: list.id,
      wishId: deleted.id,
      familyId: owner.family.id,
    });

    const body = expectPool(await getPool(list.id, cookie));

    expect(body.wishes.map((item) => item.id)).toEqual([alive.id]);
  });

  it('F4 T027 I-2: в пуле только желания актора', async () => {
    const { a } = await createTwoFamilies(ctx);
    const owner = { family: a.family, profileId: a.member.profileId };
    const list = await createWishlist(ctx, owner);
    const own = await createWish(ctx, owner);
    await createWish(ctx, { family: a.family, profileId: a.admin.profileId });

    const body = expectPool(await getPool(list.id, await sessionCookie(ctx, a.member)));

    expect(body.wishes.map((item) => item.id)).toEqual([own.id]);
  });

  it('F4 T027 S-1, C5, R-15: строка wishlist_item с чужим family_id отклоняется БД (23503); inWishlist: false', async () => {
    const { a, b } = await createTwoFamilies(ctx);
    const owner = { family: a.family, profileId: a.admin.profileId };
    const list = await createWishlist(ctx, owner);
    const item = await createWish(ctx, owner);
    // Подложная строка: тот же вишлист и желание, family_id другой семьи. S-1: составной внешний
    // ключ wishlist_item(wishlist_id, family_id) → wishlist(id, family_id) её отклоняет.
    await expect(
      dbErrorCode(
        addToWishlist(ctx, { wishlistId: list.id, wishId: item.id, familyId: b.family.id }),
      ),
    ).resolves.toBe('23503');
    expect(await ctx.db.select().from(wishlistItem)).toEqual([]);

    const body = expectPool(await getPool(list.id, await sessionCookie(ctx, a.admin)));

    expect(body.wishes).toEqual([expect.objectContaining({ id: item.id, inWishlist: false })]);
  });

  describe('изоляция (FR-040, FR-041, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T027 FR-040, ✅ Q-41: %s открывает пул для вишлиста %s своей семьи → 404; владелец → 200',
      async (actorRole, ownerRole) => {
        const { family, admin } = await createFamily(ctx);
        const member = await addMember(ctx, family);
        const users = { admin, member };
        const list = await createWishlist(ctx, { family, profileId: users[ownerRole].profileId });
        await createWish(ctx, { family, profileId: users[actorRole].profileId });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[actorRole]),
          request: { method: 'GET', url: `/api/wishlists/${list.id}/pool` },
        });

        expectPool(await getPool(list.id, await sessionCookie(ctx, users[ownerRole])));
      },
    );

    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T027 FR-041, N-SEC-02: %s семьи А открывает пул для вишлиста %s семьи Б → 404; владелец → 200',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const ownerB = { family: b.family, profileId: b[ownerRole].profileId };
        const list = await createWishlist(ctx, ownerB);
        const item = await createWish(ctx, { ...ownerB, title: 'Секретное желание' });

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: { method: 'GET', url: `/api/wishlists/${list.id}/pool` },
        });

        expect(response.body).not.toContain('Секретное желание');
        const own = expectPool(await getPool(list.id, await sessionCookie(ctx, b[ownerRole])));
        expect(own.wishes.map((entry) => entry.id)).toEqual([item.id]);
      },
    );
  });

  describe('единый 404 и порядок отказов (FR-042, R-2, C19)', () => {
    it.each([
      ['несуществующий UUID', UNKNOWN_ID],
      ['не в формате UUID', 'not-a-uuid'],
    ])('F4 T027 FR-042: %s → 404 NOT_FOUND; свой вишлист → 200', async (_title, rawId) => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);

      expectNotFound(await getPool(rawId, cookie));
      expectPool(await getPool(list.id, cookie));
    });

    it('F4 T027 FR-042: ответы на несуществующий и не-UUID вишлист равны', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);

      const first = await getPool(UNKNOWN_ID, cookie);
      const second = await getPool('not-a-uuid', cookie);

      expectNotFound(first);
      expect(second.body).toBe(first.body);
      // Контроль: роут есть — свой вишлист открывается.
      expectPool(await getPool(list.id, cookie));
    });

    it('F4 T027 R-2: без сессии → 401 UNAUTHENTICATED; владелец → 200', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);

      expectEnvelope(await getPool(list.id), 401, 'UNAUTHENTICATED');
      expectEnvelope(await getPool('not-a-uuid'), 401, 'UNAUTHENTICATED');
      expectPool(await getPool(list.id, cookie));
    });
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Вишлисты», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 L-9 GET /api/wishlists/:wishlistId/pool: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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
    'F8 T036 AC-7, FR-032, permissions.md «Вишлисты» «%s» ❌: L-9, пул вишлиста ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 200',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await listWithWish(fixture, fixture.child.profileId, 'Р');
      const request = { method: 'GET' as const, url: `/api/wishlists/${data.wishlist.id}/pool` };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(200);
    },
  );

  it('F8 T036 S-2, FR-033: L-9, управляющий Р и Р2 — пул вишлиста Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 200', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await listWithWish(fixture, fixture.sibling.profileId, 'Р2');
    const request = { method: 'GET' as const, url: `/api/wishlists/${data.wishlist.id}/pool` };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(200);
  });
});
