import type { WishlistWishesResponse } from '@family-wishlist/shared';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wish, wishlistItem } from '../../db/schema/index.js';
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
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';

// F4 T045, L-8. Источник: specs/003-wishlists/tasks.md T045; spec.md US3 (сценарии 3, 5), FR-009,
// FR-016, FR-027, FR-040…FR-042, FR-045; contracts/api.md L-8, «Уточнения» («L-8: желание не
// в вишлисте, удалено или чужое — 404»), «Изоляция» («L-8 проверяется с чужим wishlistId и
// с чужим wishId в своём вишлисте»); research.md R-1, R-2, R-11, R-12, R-16; AC-4; D-14; S-1, C5;
// N-SEC-02.

const FOREIGN_ORIGIN = 'https://evil.example.com';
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
type SendOptions = { cookie?: string; origin?: string | null };

describe('F4 T045 L-8 DELETE /api/wishlists/:wishlistId/wishes/:wishId', () => {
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

  function removeWish(wishlistId: string, wishId: string, options: SendOptions = {}) {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method: 'DELETE',
      url: `/api/wishlists/${wishlistId}/wishes/${wishId}`,
      headers,
    });
  }

  function request(wishlistId: string, wishId: string) {
    return {
      method: 'DELETE' as const,
      url: `/api/wishlists/${wishlistId}/wishes/${wishId}`,
      headers: { origin: ctx.config.appUrl },
    };
  }

  async function actor(): Promise<{ owner: Owner; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return {
      owner: { family, profileId: admin.profileId },
      cookie: await sessionCookie(ctx, admin),
    };
  }

  // Вишлист владельца с одним желанием в составе.
  async function listWithWish(owner: Owner, title = 'Наушники') {
    const list = await createWishlist(ctx, owner);
    const item = await createWish(ctx, { ...owner, title });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: item.id, familyId: owner.family.id });

    return { list, item };
  }

  async function itemIds(wishlistId: string): Promise<string[]> {
    const rows = await ctx.db
      .select({ wishId: wishlistItem.wishId })
      .from(wishlistItem)
      .where(eq(wishlistItem.wishlistId, wishlistId))
      .orderBy(asc(wishlistItem.position));

    return rows.map((row) => row.wishId);
  }

  async function itemExists(wishlistId: string, wishId: string): Promise<boolean> {
    const rows = await ctx.db
      .select({ wishId: wishlistItem.wishId })
      .from(wishlistItem)
      .where(and(eq(wishlistItem.wishlistId, wishlistId), eq(wishlistItem.wishId, wishId)));

    return rows.length === 1;
  }

  async function wishRow(wishId: string) {
    const [row] = await ctx.db.select().from(wish).where(eq(wish.id, wishId));

    return row;
  }

  function expectNoContent(response: TestResponse): void {
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  describe('исключение (AC-4, FR-016)', () => {
    it('F4 T045 AC-4: исключение → 204 без тела, Cache-Control: no-store; строки wishlist_item нет', async () => {
      const { owner, cookie } = await actor();
      const { list, item } = await listWithWish(owner);

      const response = await removeWish(list.id, item.id, { cookie });

      expectNoContent(response);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(await itemExists(list.id, item.id)).toBe(false);
    });

    it('F4 T045 FR-016: строка wish не изменилась; желание в пуле (W-3 → 200) и во втором вишлисте (L-6)', async () => {
      const { owner, cookie } = await actor();
      const { list, item } = await listWithWish(owner);
      const second = await createWishlist(ctx, owner);
      await addToWishlist(ctx, {
        wishlistId: second.id,
        wishId: item.id,
        familyId: owner.family.id,
      });
      const before = await wishRow(item.id);

      expectNoContent(await removeWish(list.id, item.id, { cookie }));

      expect(await wishRow(item.id)).toEqual(before);
      expect(before?.deletedAt).toBeNull();
      const pooled = await ctx.app.inject({
        method: 'GET',
        url: `/api/wishes/${item.id}`,
        headers: { cookie },
      });
      expect(pooled.statusCode).toBe(200);
      const inSecond = await ctx.app.inject({
        method: 'GET',
        url: `/api/wishlists/${second.id}/wishes`,
        headers: { cookie },
      });
      expect(inSecond.statusCode).toBe(200);
      expect(inSecond.json<WishlistWishesResponse>().wishes.map((entry) => entry.id)).toEqual([
        item.id,
      ]);
      expect(await itemIds(second.id)).toEqual([item.id]);
    });

    it('F4 T045 FR-016: исключается только указанное желание; позиции остальных прежние', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);
      const wishes = await Promise.all([1, 2, 3].map(() => createWish(ctx, owner)));
      for (const [index, item] of wishes.entries()) {
        await addToWishlist(ctx, {
          wishlistId: list.id,
          wishId: item.id,
          familyId: owner.family.id,
          position: index + 1,
        });
      }

      expectNoContent(await removeWish(list.id, wishes[1]!.id, { cookie }));

      const rows = await ctx.db
        .select({ wishId: wishlistItem.wishId, position: wishlistItem.position })
        .from(wishlistItem)
        .where(eq(wishlistItem.wishlistId, list.id))
        .orderBy(asc(wishlistItem.position));
      expect(rows).toEqual([
        { wishId: wishes[0]!.id, position: 1 },
        { wishId: wishes[2]!.id, position: 3 },
      ]);
    });
  });

  describe('нечего исключать → 404 (contracts/api.md L-8, R-12)', () => {
    it('F4 T045 L-8: повторное исключение → 404, БД без изменений', async () => {
      const { owner, cookie } = await actor();
      const { list, item } = await listWithWish(owner);
      expectNoContent(await removeWish(list.id, item.id, { cookie }));
      const before = await dbSnapshot(ctx.db);

      expectNotFound(await removeWish(list.id, item.id, { cookie }));

      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F4 T045 L-8: своё желание не в вишлисте → 404, БД без изменений; желание из состава → 204', async () => {
      const { owner, cookie } = await actor();
      const { list, item } = await listWithWish(owner);
      const outside = await createWish(ctx, owner);
      const before = await dbSnapshot(ctx.db);

      expectNotFound(await removeWish(list.id, outside.id, { cookie }));

      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectNoContent(await removeWish(list.id, item.id, { cookie }));
    });

    it('F4 T045 R-12, D-09: удалённое желание (строка состава на месте) → 404, БД без изменений; живое → 204', async () => {
      const { owner, cookie } = await actor();
      const { list, item } = await listWithWish(owner);
      const deleted = await createWish(ctx, { ...owner, deletedAt: new Date() });
      await addToWishlist(ctx, {
        wishlistId: list.id,
        wishId: deleted.id,
        familyId: owner.family.id,
      });
      const before = await dbSnapshot(ctx.db);

      expectNotFound(await removeWish(list.id, deleted.id, { cookie }));

      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await itemExists(list.id, deleted.id)).toBe(true);
      expectNoContent(await removeWish(list.id, item.id, { cookie }));
    });

    it('F4 T045 FR-027, D-14: после удаления вишлиста (L-5) L-8 → 404', async () => {
      const { owner, cookie } = await actor();
      const { list, item } = await listWithWish(owner);

      const removed = await ctx.app.inject({
        method: 'DELETE',
        url: `/api/wishlists/${list.id}`,
        headers: { cookie, origin: ctx.config.appUrl },
      });
      expectNoContent(removed);

      expectNotFound(await removeWish(list.id, item.id, { cookie }));
    });
  });

  describe('изоляция: чужой wishlistId (FR-040, FR-041, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T045 FR-040, ✅ Q-41: %s исключает желание из вишлиста %s своей семьи → 404, БД без изменений; владелец → 204',
      async (actorRole, ownerRole) => {
        const { family, admin } = await createFamily(ctx);
        const member = await addMember(ctx, family);
        const users = { admin, member };
        const owner = { family, profileId: users[ownerRole].profileId };
        const { list, item } = await listWithWish(owner);

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[actorRole]),
          request: request(list.id, item.id),
        });

        expect(await itemExists(list.id, item.id)).toBe(true);
        expectNoContent(
          await removeWish(list.id, item.id, {
            cookie: await sessionCookie(ctx, users[ownerRole]),
          }),
        );
      },
    );

    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T045 FR-041, N-SEC-02: %s семьи А исключает желание из вишлиста %s семьи Б → 404, БД без изменений; владелец → 204',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const ownerB = { family: b.family, profileId: b[ownerRole].profileId };
        const { list, item } = await listWithWish(ownerB);

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: request(list.id, item.id),
        });

        expect(await itemExists(list.id, item.id)).toBe(true);
        expectNoContent(
          await removeWish(list.id, item.id, { cookie: await sessionCookie(ctx, b[ownerRole]) }),
        );
      },
    );
  });

  describe('изоляция: чужой wishId в своём вишлисте (contracts/api.md, «Изоляция»)', () => {
    // Строка состава с желанием другого профиля в вишлисте актора: D-02 такую строку не допускает,
    // фабрика вставляет её в обход L-7. L-8 по чужому желанию её не удаляет.
    it.each([
      ['другого профиля той же семьи', 'sameFamily'],
      ['профиля другой семьи', 'otherFamily'],
    ] as const)(
      'F4 T045 FR-040, FR-041: желание %s в своём вишлисте → 404, БД без изменений; своё желание → 204',
      async (_title, foreign) => {
        const { a, b } = await createTwoFamilies(ctx);
        const owner = { family: a.family, profileId: a.admin.profileId };
        const { list, item } = await listWithWish(owner);
        const foreignOwner =
          foreign === 'sameFamily'
            ? { family: a.family, profileId: a.member.profileId }
            : { family: b.family, profileId: b.admin.profileId };
        const foreignWish = await createWish(ctx, { ...foreignOwner, title: 'Чужое желание' });
        await addToWishlist(ctx, {
          wishlistId: list.id,
          wishId: foreignWish.id,
          familyId: a.family.id,
        });
        const cookie = await sessionCookie(ctx, a.admin);

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: cookie,
          request: request(list.id, foreignWish.id),
        });

        expect(await itemExists(list.id, foreignWish.id)).toBe(true);
        expectNoContent(await removeWish(list.id, item.id, { cookie }));
      },
    );

    it('F4 T045 FR-041: чужое желание не в своём вишлисте → 404, БД без изменений', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const owner = { family: a.family, profileId: a.admin.profileId };
      const { list, item } = await listWithWish(owner);
      const foreignWish = await createWish(ctx, { family: b.family, profileId: b.admin.profileId });
      const cookie = await sessionCookie(ctx, a.admin);

      await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: cookie,
        request: request(list.id, foreignWish.id),
      });

      expectNoContent(await removeWish(list.id, item.id, { cookie }));
    });

    it('F4 T045 S-1, C5, D2: строка состава с family_id другой семьи отклоняется БД (23503); L-8 по этому желанию → 404, своё — 204', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const owner = { family: a.family, profileId: a.admin.profileId };
      const cookie = await sessionCookie(ctx, a.admin);
      const { list, item } = await listWithWish(owner);
      const foreignWish = await createWish(ctx, { family: b.family, profileId: b.admin.profileId });
      // Подложная строка: вишлист семьи А, family_id семьи Б. S-1: составной внешний ключ
      // wishlist_item(wishlist_id, family_id) → wishlist(id, family_id) её отклоняет.
      await expect(
        dbErrorCode(
          addToWishlist(ctx, {
            wishlistId: list.id,
            wishId: foreignWish.id,
            familyId: b.family.id,
          }),
        ),
      ).resolves.toBe('23503');
      expect(await itemIds(list.id)).toEqual([item.id]);
      const before = await dbSnapshot(ctx.db);

      expectNotFound(await removeWish(list.id, foreignWish.id, { cookie }));

      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectNoContent(await removeWish(list.id, item.id, { cookie }));
    });
  });

  describe('единый 404 и порядок отказов (FR-042, FR-045, R-2, C19)', () => {
    it.each([
      ['wishlistId — несуществующий UUID', 'wishlist', UNKNOWN_ID],
      ['wishlistId не в формате UUID', 'wishlist', 'not-a-uuid'],
      ['wishId — несуществующий UUID', 'wish', UNKNOWN_ID],
      ['wishId не в формате UUID', 'wish', 'not-a-uuid'],
    ] as const)(
      'F4 T045 FR-042: %s → 404 NOT_FOUND, БД без изменений; свой состав → 204',
      async (_title, param, rawId) => {
        const { owner, cookie } = await actor();
        const { list, item } = await listWithWish(owner);
        const before = await dbSnapshot(ctx.db);

        const response =
          param === 'wishlist'
            ? await removeWish(rawId, item.id, { cookie })
            : await removeWish(list.id, rawId, { cookie });

        expectNotFound(response);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expectNoContent(await removeWish(list.id, item.id, { cookie }));
      },
    );

    it('F4 T045 FR-042: ответы на несуществующий и не-UUID параметр равны в обоих параметрах', async () => {
      const { owner, cookie } = await actor();
      const { list, item } = await listWithWish(owner);

      const responses = [
        await removeWish(UNKNOWN_ID, item.id, { cookie }),
        await removeWish('not-a-uuid', item.id, { cookie }),
        await removeWish(list.id, UNKNOWN_ID, { cookie }),
        await removeWish(list.id, 'not-a-uuid', { cookie }),
      ];

      for (const response of responses) {
        expectNotFound(response);
        expect(response.body).toBe(responses[0]!.body);
      }
      // Контроль: роут есть — своё желание исключается.
      expectNoContent(await removeWish(list.id, item.id, { cookie }));
    });

    it('F4 T045 R-2: без сессии → 401 UNAUTHENTICATED, строка на месте; с сессией → 204', async () => {
      const { owner, cookie } = await actor();
      const { list, item } = await listWithWish(owner);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(await removeWish(list.id, item.id), 401, 'UNAUTHENTICATED');
      expectEnvelope(await removeWish('not-a-uuid', 'not-a-uuid'), 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectNoContent(await removeWish(list.id, item.id, { cookie }));
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'F4 T045 FR-045, R-16: %s → 403 ORIGIN_NOT_ALLOWED, строка на месте; с Origin приложения → 204',
      async (_title, origin) => {
        const { owner, cookie } = await actor();
        const { list, item } = await listWithWish(owner);
        const before = await dbSnapshot(ctx.db);

        expectEnvelope(
          await removeWish(list.id, item.id, { cookie, origin }),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect(await itemExists(list.id, item.id)).toBe(true);

        // Контроль: отказ дан проверкой Origin, а не отсутствием роута.
        expectNoContent(await removeWish(list.id, item.id, { cookie }));
      },
    );
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Вишлисты», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 L-8 DELETE /api/wishlists/:wishlistId/wishes/:wishId: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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
    'F8 T036 AC-7, FR-032, permissions.md «Вишлисты» «%s» ❌: L-8, желание в вишлисте ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 204',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await listWithWish(fixture, fixture.child.profileId, 'Р');
      const request = {
        method: 'DELETE' as const,
        url: `/api/wishlists/${data.wishlist.id}/wishes/${data.wish.id}`,
        headers: { origin: ctx.config.appUrl },
      };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(204);
    },
  );

  it('F8 T036 S-2, FR-033: L-8, управляющий Р и Р2 — желание в вишлисте Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 204', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await listWithWish(fixture, fixture.sibling.profileId, 'Р2');
    const request = {
      method: 'DELETE' as const,
      url: `/api/wishlists/${data.wishlist.id}/wishes/${data.wish.id}`,
      headers: { origin: ctx.config.appUrl },
    };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(204);
  });
});
