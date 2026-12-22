import { WISHLIST_LIMIT } from '@family-wishlist/shared';
import { asc, count, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wish, wishlist, wishlistItem } from '../../db/schema/index.js';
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
} from '../../test/child-isolation.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';

// F4 T054, L-5. Источник: specs/003-wishlists/tasks.md T054; spec.md US4 (сценарии 2, 3), Edge
// Cases («при 50 вишлистах удаление одного позволяет создать новый»), FR-024…FR-027, FR-040…FR-042,
// FR-045; contracts/api.md L-5, «Уточнения» («L-5: вишлист и его состав удаляются; желания
// остаются»), «Изоляция»; research.md R-1, R-2, R-11, R-16; ✅ Q-35; D-14, D-15; AC-6; SC-003,
// SC-007; N-SEC-02. L-8 после удаления — T045.

const FOREIGN_ORIGIN = 'https://evil.example.com';
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

type Owner = { family: TestFamily; profileId: string };
type SendOptions = { cookie?: string; origin?: string | null };

describe('F4 T054 L-5 DELETE /api/wishlists/:wishlistId', () => {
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

  function deleteWishlist(wishlistId: string, options: SendOptions = {}) {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({ method: 'DELETE', url: `/api/wishlists/${wishlistId}`, headers });
  }

  async function actor(): Promise<{ owner: Owner; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return {
      owner: { family, profileId: admin.profileId },
      cookie: await sessionCookie(ctx, admin),
    };
  }

  // Вишлист владельца с двумя желаниями в составе.
  async function filledWishlist(owner: Owner) {
    const list = await createWishlist(ctx, owner);
    const wishes = await Promise.all([1, 2].map(() => createWish(ctx, owner)));
    for (const item of wishes) {
      await addToWishlist(ctx, { wishlistId: list.id, wishId: item.id, familyId: owner.family.id });
    }

    return { list, wishes };
  }

  async function wishlistExists(wishlistId: string): Promise<boolean> {
    const rows = await ctx.db
      .select({ id: wishlist.id })
      .from(wishlist)
      .where(eq(wishlist.id, wishlistId));

    return rows.length === 1;
  }

  async function itemCount(wishlistId: string): Promise<number> {
    const [row] = await ctx.db
      .select({ value: count() })
      .from(wishlistItem)
      .where(eq(wishlistItem.wishlistId, wishlistId));

    return row?.value ?? -1;
  }

  async function wishRows() {
    return ctx.db.select().from(wish).orderBy(asc(wish.id));
  }

  function expectNoContent(response: TestResponse): void {
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  describe('удаление (AC-6, FR-025, ✅ Q-35, D-14)', () => {
    it('F4 T054 AC-6: удаление → 204 без тела, Cache-Control: no-store; строки wishlist и wishlist_item удалены', async () => {
      const { owner, cookie } = await actor();
      const { list } = await filledWishlist(owner);
      expect(await itemCount(list.id)).toBe(2);

      const response = await deleteWishlist(list.id, { cookie });

      expectNoContent(response);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(await wishlistExists(list.id)).toBe(false);
      expect(await itemCount(list.id)).toBe(0);
    });

    it('F4 T054 FR-025, SC-007: строки wish не изменились; желания в другом вишлисте на месте', async () => {
      const { owner, cookie } = await actor();
      const { list, wishes } = await filledWishlist(owner);
      const other = await createWishlist(ctx, owner);
      await addToWishlist(ctx, {
        wishlistId: other.id,
        wishId: wishes[0]!.id,
        familyId: owner.family.id,
      });
      const before = await wishRows();

      expectNoContent(await deleteWishlist(list.id, { cookie }));

      expect(await wishRows()).toEqual(before);
      expect(before.every((row) => row.deletedAt === null)).toBe(true);
      expect(await wishlistExists(other.id)).toBe(true);
      const inOther = await ctx.db
        .select({ wishId: wishlistItem.wishId })
        .from(wishlistItem)
        .where(eq(wishlistItem.wishlistId, other.id));
      expect(inOther.map((row) => row.wishId)).toEqual([wishes[0]!.id]);
    });

    it('F4 T054 FR-025: удаляется только указанный вишлист — прочие строки БД прежние', async () => {
      const { owner, cookie } = await actor();
      const { list } = await filledWishlist(owner);
      await filledWishlist(owner);
      const before = await dbSnapshot(ctx.db);

      expectNoContent(await deleteWishlist(list.id, { cookie }));

      const after = await dbSnapshot(ctx.db);
      const keep = (rows: unknown[] | undefined) =>
        (rows ?? []).filter(
          (item) =>
            (item as { id?: string }).id !== list.id &&
            (item as { wishlist_id?: string }).wishlist_id !== list.id,
        );
      expect(after.wishlist).toEqual(keep(before.wishlist));
      expect(after.wishlist_item).toEqual(keep(before.wishlist_item));
      for (const table of Object.keys(before)) {
        if (table === 'wishlist' || table === 'wishlist_item') continue;
        expect(after[table], table).toEqual(before[table]);
      }
    });
  });

  describe('после удаления (FR-026)', () => {
    it('F4 T054 FR-026: L-3, L-4, L-6, L-7 и повторный L-5 → 404', async () => {
      const { owner, cookie } = await actor();
      const { list, wishes } = await filledWishlist(owner);
      expectNoContent(await deleteWishlist(list.id, { cookie }));
      const headers = { cookie, origin: ctx.config.appUrl };

      expectNotFound(
        await ctx.app.inject({ method: 'GET', url: `/api/wishlists/${list.id}`, headers }),
      );
      expectNotFound(
        await ctx.app.inject({
          method: 'PUT',
          url: `/api/wishlists/${list.id}`,
          headers,
          payload: { title: 'После удаления' },
        }),
      );
      expectNotFound(
        await ctx.app.inject({ method: 'GET', url: `/api/wishlists/${list.id}/wishes`, headers }),
      );
      expectNotFound(
        await ctx.app.inject({
          method: 'POST',
          url: `/api/wishlists/${list.id}/wishes`,
          headers,
          payload: { wishIds: [wishes[0]!.id] },
        }),
      );
      expectNotFound(await deleteWishlist(list.id, { cookie }));
      expect(await wishlistExists(list.id)).toBe(false);
    });

    it('F4 T054 Edge Cases, D-15: при 50 вишлистах удаление одного позволяет создать новый (L-2 → 201)', async () => {
      const { owner, cookie } = await actor();
      const lists = [];
      for (let index = 0; index < WISHLIST_LIMIT; index += 1) {
        lists.push(await createWishlist(ctx, owner));
      }
      const create = () =>
        ctx.app.inject({
          method: 'POST',
          url: '/api/wishlists',
          headers: { cookie, origin: ctx.config.appUrl },
          payload: { title: 'На освободившееся место' },
        });
      expectEnvelope(await create(), 409, 'WISHLIST_LIMIT_REACHED');

      expectNoContent(await deleteWishlist(lists[0]!.id, { cookie }));

      expect((await create()).statusCode).toBe(201);
      const [row] = await ctx.db.select({ value: count() }).from(wishlist);
      expect(row?.value).toBe(WISHLIST_LIMIT);
    });
  });

  describe('изоляция (FR-040, FR-041, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T054 FR-040, ✅ Q-41: %s удаляет вишлист %s своей семьи → 404, БД без изменений; владелец → 204',
      async (actorRole, ownerRole) => {
        const { family, admin } = await createFamily(ctx);
        const member = await addMember(ctx, family);
        const users = { admin, member };
        const { list } = await filledWishlist({ family, profileId: users[ownerRole].profileId });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[actorRole]),
          request: {
            method: 'DELETE',
            url: `/api/wishlists/${list.id}`,
            headers: { origin: ctx.config.appUrl },
          },
        });

        expect(await wishlistExists(list.id)).toBe(true);
        expectNoContent(
          await deleteWishlist(list.id, { cookie: await sessionCookie(ctx, users[ownerRole]) }),
        );
      },
    );

    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T054 FR-041, N-SEC-02: %s семьи А удаляет вишлист %s семьи Б → 404, БД без изменений; владелец → 204',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const { list } = await filledWishlist({
          family: b.family,
          profileId: b[ownerRole].profileId,
        });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: {
            method: 'DELETE',
            url: `/api/wishlists/${list.id}`,
            headers: { origin: ctx.config.appUrl },
          },
        });

        expect(await wishlistExists(list.id)).toBe(true);
        expectNoContent(
          await deleteWishlist(list.id, { cookie: await sessionCookie(ctx, b[ownerRole]) }),
        );
      },
    );
  });

  describe('единый 404 и порядок отказов (FR-042, FR-045, R-2, C19)', () => {
    it.each([
      ['несуществующий UUID', UNKNOWN_ID],
      ['не в формате UUID', 'not-a-uuid'],
    ])(
      'F4 T054 FR-042: wishlistId — %s → 404 NOT_FOUND, БД без изменений; свой вишлист → 204',
      async (_title, rawId) => {
        const { owner, cookie } = await actor();
        const { list } = await filledWishlist(owner);
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await deleteWishlist(rawId, { cookie }));
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expectNoContent(await deleteWishlist(list.id, { cookie }));
      },
    );

    it('F4 T054 FR-042: ответы на несуществующий и не-UUID вишлист равны', async () => {
      const { owner, cookie } = await actor();
      const { list } = await filledWishlist(owner);

      const first = await deleteWishlist(UNKNOWN_ID, { cookie });
      const second = await deleteWishlist('not-a-uuid', { cookie });

      expectNotFound(first);
      expect(second.body).toBe(first.body);
      // Контроль: роут есть — свой вишлист удаляется.
      expectNoContent(await deleteWishlist(list.id, { cookie }));
    });

    it('F4 T054 R-2: без сессии → 401 UNAUTHENTICATED, строки на месте; с сессией → 204', async () => {
      const { owner, cookie } = await actor();
      const { list } = await filledWishlist(owner);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(await deleteWishlist(list.id), 401, 'UNAUTHENTICATED');
      expectEnvelope(await deleteWishlist('not-a-uuid'), 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectNoContent(await deleteWishlist(list.id, { cookie }));
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'F4 T054 FR-045, R-16: %s → 403 ORIGIN_NOT_ALLOWED, строки на месте; с Origin приложения → 204',
      async (_title, origin) => {
        const { owner, cookie } = await actor();
        const { list } = await filledWishlist(owner);
        const before = await dbSnapshot(ctx.db);

        expectEnvelope(
          await deleteWishlist(list.id, { cookie, origin }),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect(await itemCount(list.id)).toBe(2);

        // Контроль: отказ дан проверкой Origin, а не отсутствием роута.
        expectNoContent(await deleteWishlist(list.id, { cookie }));
      },
    );
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Вишлисты», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 L-5 DELETE /api/wishlists/:wishlistId: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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

  it.each(CHILD_ISOLATION_ACTORS)(
    'F8 T036 AC-7, FR-032, permissions.md «Вишлисты» «%s» ❌: L-5, вишлист ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 204',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await createWishlist(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        title: `Вишлист Р`,
      });
      const request = {
        method: 'DELETE' as const,
        url: `/api/wishlists/${data.id}`,
        headers: { origin: ctx.config.appUrl },
      };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(204);
    },
  );

  it('F8 T036 S-2, FR-033: L-5, управляющий Р и Р2 — вишлист Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 204', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await createWishlist(ctx, {
      family: fixture.family,
      profileId: fixture.sibling.profileId,
      title: `Вишлист Р2`,
    });
    const request = {
      method: 'DELETE' as const,
      url: `/api/wishlists/${data.id}`,
      headers: { origin: ctx.config.appUrl },
    };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(204);
  });
});
