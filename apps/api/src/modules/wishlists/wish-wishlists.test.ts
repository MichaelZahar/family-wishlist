import { wishWishlistsResponseSchema, type WishWishlistsResponse } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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

// F4 T046, L-10. Источник: specs/003-wishlists/tasks.md T046; spec.md US3 (сценарий 1), FR-009,
// FR-018, FR-040…FR-042; contracts/api.md L-10, `WishWishlistsResponse`, «Уточнения» («L-10:
// wishlistIds — вишлисты актора, в которые входит неудалённое желание. Порядок не задан»),
// «Изоляция»; research.md R-1, R-2, R-12, R-14; S-1, C5; N-SEC-02.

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

describe('F4 T046 L-10 GET /api/wishes/:wishId/wishlists', () => {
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

  function getWishlists(wishId: string, cookie?: string) {
    return ctx.app.inject({
      method: 'GET',
      url: `/api/wishes/${wishId}/wishlists`,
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

  async function add(wishlistId: string, wishId: string, familyId: string) {
    await addToWishlist(ctx, { wishlistId, wishId, familyId });
  }

  function expectIds(response: TestResponse): string[] {
    expect(response.statusCode).toBe(200);
    const body = response.json<WishWishlistsResponse>();

    expect(Object.keys(body)).toEqual(['wishlistIds']);
    expect(wishWishlistsResponseSchema.safeParse(body).success).toBe(true);

    // Порядок не задан (контракт L-10).
    return [...body.wishlistIds].sort();
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  describe('состав ответа (FR-009, R-14)', () => {
    it('F4 T046 FR-009: wishlistIds — ровно вишлисты актора с этим желанием; Cache-Control: no-store', async () => {
      const { owner, cookie } = await actor();
      const item = await createWish(ctx, owner);
      const first = await createWishlist(ctx, owner);
      const second = await createWishlist(ctx, owner);
      const without = await createWishlist(ctx, owner);
      const other = await createWish(ctx, owner);
      await add(first.id, item.id, owner.family.id);
      await add(second.id, item.id, owner.family.id);
      await add(without.id, other.id, owner.family.id);

      const response = await getWishlists(item.id, cookie);

      expect(expectIds(response)).toEqual([first.id, second.id].sort());
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('F4 T046 FR-009: желание без вишлистов → { wishlistIds: [] }', async () => {
      const { owner, cookie } = await actor();
      const item = await createWish(ctx, owner);
      await createWishlist(ctx, owner);

      expect(expectIds(await getWishlists(item.id, cookie))).toEqual([]);
    });

    it('F4 T046 contracts/api.md L-10: вишлист другого профиля семьи со строкой состава этого желания в ответ не попадает', async () => {
      const { family, admin } = await createFamily(ctx);
      const member = await addMember(ctx, family);
      const owner = { family, profileId: admin.profileId };
      const item = await createWish(ctx, owner);
      const own = await createWishlist(ctx, owner);
      // D-02 такую строку не допускает: фабрика вставляет её в обход L-7.
      const foreign = await createWishlist(ctx, { family, profileId: member.profileId });
      await add(own.id, item.id, family.id);
      await add(foreign.id, item.id, family.id);

      expect(expectIds(await getWishlists(item.id, await sessionCookie(ctx, admin)))).toEqual([
        own.id,
      ]);
    });

    it('F4 T046 R-12, FR-018: удалённое желание (строки состава на месте) → 404', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);
      const alive = await createWish(ctx, owner);
      const deleted = await createWish(ctx, { ...owner, deletedAt: new Date() });
      await add(list.id, deleted.id, owner.family.id);
      await add(list.id, alive.id, owner.family.id);

      expectNotFound(await getWishlists(deleted.id, cookie));
      // Контроль: роут есть — живое желание того же вишлиста отвечает 200.
      expect(expectIds(await getWishlists(alive.id, cookie))).toEqual([list.id]);
    });
  });

  describe('строки состава с чужим family_id (S-1, C5, D2)', () => {
    it('F4 T046 S-1, D2: строка состава своего вишлиста с family_id другой семьи отклоняется БД (23503); wishlistIds пуст', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const owner = { family: a.family, profileId: a.admin.profileId };
      const cookie = await sessionCookie(ctx, a.admin);
      const list = await createWishlist(ctx, owner);
      const item = await createWish(ctx, owner);
      const control = await createWish(ctx, owner);
      await add(list.id, control.id, a.family.id);
      // S-1: составной внешний ключ wishlist_item(wishlist_id, family_id) → wishlist(id, family_id).
      await expect(
        dbErrorCode(
          addToWishlist(ctx, { wishlistId: list.id, wishId: item.id, familyId: b.family.id }),
        ),
      ).resolves.toBe('23503');

      expect(expectIds(await getWishlists(item.id, cookie))).toEqual([]);
      expect(expectIds(await getWishlists(control.id, cookie))).toEqual([list.id]);
    });

    it('F4 T046 C5, D2: строка состава вишлиста другой семьи (family_id той семьи) со своим желанием в wishlistIds не попадает', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const owner = { family: a.family, profileId: a.admin.profileId };
      const cookie = await sessionCookie(ctx, a.admin);
      const own = await createWishlist(ctx, owner);
      const foreign = await createWishlist(ctx, { family: b.family, profileId: b.admin.profileId });
      const item = await createWish(ctx, owner);
      await add(own.id, item.id, a.family.id);
      // Внешний ключ по wish_id семью не сверяет: строка вставляется.
      await expect(
        dbErrorCode(
          addToWishlist(ctx, { wishlistId: foreign.id, wishId: item.id, familyId: b.family.id }),
        ),
      ).resolves.toBe('inserted');

      expect(expectIds(await getWishlists(item.id, cookie))).toEqual([own.id]);
    });
  });

  describe('изоляция (FR-040, FR-041, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T046 FR-040, ✅ Q-41: %s запрашивает вишлисты желания %s своей семьи → 404; владелец → 200',
      async (actorRole, ownerRole) => {
        const { family, admin } = await createFamily(ctx);
        const member = await addMember(ctx, family);
        const users = { admin, member };
        const owner = { family, profileId: users[ownerRole].profileId };
        const item = await createWish(ctx, owner);
        const list = await createWishlist(ctx, { ...owner, title: 'Секретный вишлист' });
        await add(list.id, item.id, family.id);

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[actorRole]),
          request: { method: 'GET', url: `/api/wishes/${item.id}/wishlists` },
        });

        expect(response.body).not.toContain(list.id);
        expect(
          expectIds(await getWishlists(item.id, await sessionCookie(ctx, users[ownerRole]))),
        ).toEqual([list.id]);
      },
    );

    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T046 FR-041, N-SEC-02: %s семьи А запрашивает вишлисты желания %s семьи Б → 404; владелец → 200',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const ownerB = { family: b.family, profileId: b[ownerRole].profileId };
        const item = await createWish(ctx, ownerB);
        const list = await createWishlist(ctx, ownerB);
        await add(list.id, item.id, b.family.id);

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: { method: 'GET', url: `/api/wishes/${item.id}/wishlists` },
        });

        expect(response.body).not.toContain(list.id);
        expect(
          expectIds(await getWishlists(item.id, await sessionCookie(ctx, b[ownerRole]))),
        ).toEqual([list.id]);
      },
    );
  });

  describe('единый 404 и порядок отказов (FR-042, R-2, C19)', () => {
    it.each([
      ['несуществующий UUID', UNKNOWN_ID],
      ['не в формате UUID', 'not-a-uuid'],
    ])('F4 T046 FR-042: wishId — %s → 404 NOT_FOUND; своё желание → 200', async (_title, rawId) => {
      const { owner, cookie } = await actor();
      const item = await createWish(ctx, owner);

      expectNotFound(await getWishlists(rawId, cookie));
      expect(expectIds(await getWishlists(item.id, cookie))).toEqual([]);
    });

    it('F4 T046 FR-042: ответы на несуществующий и не-UUID wishId равны', async () => {
      const { owner, cookie } = await actor();
      const item = await createWish(ctx, owner);

      const first = await getWishlists(UNKNOWN_ID, cookie);
      const second = await getWishlists('not-a-uuid', cookie);

      expectNotFound(first);
      expect(second.body).toBe(first.body);
      // Контроль: роут есть — своё желание отвечает 200.
      expectIds(await getWishlists(item.id, cookie));
    });

    it('F4 T046 R-2: без сессии → 401 UNAUTHENTICATED; владелец → 200', async () => {
      const { owner, cookie } = await actor();
      const item = await createWish(ctx, owner);

      expectEnvelope(await getWishlists(item.id), 401, 'UNAUTHENTICATED');
      expectEnvelope(await getWishlists('not-a-uuid'), 401, 'UNAUTHENTICATED');
      expectIds(await getWishlists(item.id, cookie));
    });
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Вишлисты», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 L-10 GET /api/wishes/:wishId/wishlists: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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
    'F8 T036 AC-7, FR-032, permissions.md «Вишлисты» «%s» ❌: L-10, вишлисты желания ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 200',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await listWithWish(fixture, fixture.child.profileId, 'Р');
      const request = { method: 'GET' as const, url: `/api/wishes/${data.wish.id}/wishlists` };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(200);
    },
  );

  it('F8 T036 S-2, FR-033: L-10, управляющий Р и Р2 — вишлисты желания Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 200', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await listWithWish(fixture, fixture.sibling.profileId, 'Р2');
    const request = { method: 'GET' as const, url: `/api/wishes/${data.wish.id}/wishlists` };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(200);
  });
});
