import { type ErrorEnvelope, type WishlistWishesResponse } from '@family-wishlist/shared';
import { asc, count, eq } from 'drizzle-orm';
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

// F4 T026, L-7. Источник: specs/003-wishlists/tasks.md T026; spec.md US1, Edge Cases, FR-008,
// FR-011, FR-012, FR-014, FR-016, FR-040…FR-042, FR-045; contracts/api.md L-7, «Примеры ошибок
// валидации», «Изоляция»; research.md R-1, R-2, R-6, R-12, R-16; data-model.md I-3, I-6; D-02;
// R-LST-02; AC-2; N-SEC-02. Дополнен T047: spec.md US3 (сценарии 2, 4, 6), FR-015, FR-018,
// ✅ Q-37; research.md R-6, R-12.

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

describe('F4 T026 L-7 POST /api/wishlists/:wishlistId/wishes', () => {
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

  function postWishes(wishlistId: string, payload: unknown, options: SendOptions = {}) {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method: 'POST',
      url: `/api/wishlists/${wishlistId}/wishes`,
      headers,
      payload: payload as object,
    });
  }

  async function actor(): Promise<{ owner: Owner; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return {
      owner: { family, profileId: admin.profileId },
      cookie: await sessionCookie(ctx, admin),
    };
  }

  // Состав вишлиста по возрастанию position.
  async function items(wishlistId: string) {
    return ctx.db
      .select({ wishId: wishlistItem.wishId, position: wishlistItem.position })
      .from(wishlistItem)
      .where(eq(wishlistItem.wishlistId, wishlistId))
      .orderBy(asc(wishlistItem.position));
  }

  async function wishCount(): Promise<number> {
    const [row] = await ctx.db.select({ value: count() }).from(wish);

    return row?.value ?? -1;
  }

  function expectNoContent(response: TestResponse): void {
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  function expectFields(response: TestResponse, fields: { path: string; code: string }[]) {
    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(response.json<ErrorEnvelope>().error.fields).toEqual(fields);
  }

  describe('добавление (AC-2, FR-008, FR-014)', () => {
    it('F4 T026 AC-2, FR-008: два желания → 204; в составе оба', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);
      const first = await createWish(ctx, owner);
      const second = await createWish(ctx, owner);

      const response = await postWishes(list.id, { wishIds: [first.id, second.id] }, { cookie });

      expectNoContent(response);
      expect(response.headers['cache-control']).toBe('no-store');
      expect((await items(list.id)).map((item) => item.wishId).sort()).toEqual(
        [first.id, second.id].sort(),
      );
    });

    it('F4 T026 FR-014, R-6: новые встают после ранее добавленных, в порядке пула (createdAt убывает)', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);
      const earlier = await createWish(ctx, {
        ...owner,
        createdAt: new Date('2026-04-01T00:00:00.000Z'),
      });
      await addToWishlist(ctx, {
        wishlistId: list.id,
        wishId: earlier.id,
        familyId: owner.family.id,
      });
      const older = await createWish(ctx, {
        ...owner,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      const newer = await createWish(ctx, {
        ...owner,
        createdAt: new Date('2026-02-01T00:00:00.000Z'),
      });

      // Порядок в теле не влияет: место задаёт порядок пула.
      expectNoContent(await postWishes(list.id, { wishIds: [older.id, newer.id] }, { cookie }));

      const rows = await items(list.id);
      expect(rows.map((item) => item.wishId)).toEqual([earlier.id, newer.id, older.id]);
      expect(rows[1]!.position).toBeGreaterThan(rows[0]!.position);
    });

    it('F4 T026 R-6: при равном createdAt порядок пула — id убывает', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);
      const createdAt = new Date('2026-06-01T12:00:00.123Z');
      const created = await Promise.all(
        [1, 2, 3].map(() => createWish(ctx, { ...owner, createdAt })),
      );
      const expected = created.map((item) => item.id).sort((x, y) => (x < y ? 1 : x > y ? -1 : 0));

      expectNoContent(
        await postWishes(list.id, { wishIds: created.map((item) => item.id) }, { cookie }),
      );

      expect((await items(list.id)).map((item) => item.wishId)).toEqual(expected);
    });

    it('F4 T026 FR-016: желания остаются в пуле — число строк wish не меняется', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);
      const first = await createWish(ctx, owner);
      const second = await createWish(ctx, owner);
      const before = await wishCount();

      expectNoContent(await postWishes(list.id, { wishIds: [first.id, second.id] }, { cookie }));

      expect(await wishCount()).toBe(before);
      const alive = await ctx.db.select({ deletedAt: wish.deletedAt }).from(wish);
      expect(alive.every((row) => row.deletedAt === null)).toBe(true);
    });

    it('F4 T026 R-LST-02: одно желание входит в два вишлиста', async () => {
      const { owner, cookie } = await actor();
      const first = await createWishlist(ctx, owner);
      const second = await createWishlist(ctx, owner);
      const item = await createWish(ctx, owner);

      expectNoContent(await postWishes(first.id, { wishIds: [item.id] }, { cookie }));
      expectNoContent(await postWishes(second.id, { wishIds: [item.id] }, { cookie }));

      expect((await items(first.id)).map((row) => row.wishId)).toEqual([item.id]);
      expect((await items(second.id)).map((row) => row.wishId)).toEqual([item.id]);
    });
  });

  describe('повторы (FR-012)', () => {
    it('F4 T026 FR-012: повтор wishId в теле — одно желание в составе', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);
      const item = await createWish(ctx, owner);

      expectNoContent(await postWishes(list.id, { wishIds: [item.id, item.id] }, { cookie }));

      expect((await items(list.id)).map((row) => row.wishId)).toEqual([item.id]);
    });

    it('F4 T026 FR-012: уже входящее желание — без изменений, позиции прежние; новое — в конце', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);
      const present = await createWish(ctx, owner);
      const other = await createWish(ctx, owner);
      expectNoContent(await postWishes(list.id, { wishIds: [present.id, other.id] }, { cookie }));
      const before = await items(list.id);

      expectNoContent(await postWishes(list.id, { wishIds: [present.id] }, { cookie }));
      expect(await items(list.id)).toEqual(before);

      const extra = await createWish(ctx, owner);
      expectNoContent(await postWishes(list.id, { wishIds: [other.id, extra.id] }, { cookie }));

      const after = await items(list.id);
      expect(after.slice(0, 2)).toEqual(before);
      expect(after.map((row) => row.wishId)).toEqual([
        ...before.map((row) => row.wishId),
        extra.id,
      ]);
    });
  });

  describe('недоступные желания в пакете (R-6, R-12, Edge Cases)', () => {
    it.each([
      ['удалённое фабрикой желание', 'deleted'],
      ['несуществующее желание', 'unknown'],
    ] as const)(
      'F4 T026 R-6, Edge Cases: %s в пакете → 404, вишлист не изменён',
      async (_title, kind) => {
        const { owner, cookie } = await actor();
        const list = await createWishlist(ctx, owner);
        const alive = await createWish(ctx, owner);
        const deleted = await createWish(ctx, { ...owner, deletedAt: new Date() });
        const badId = kind === 'deleted' ? deleted.id : UNKNOWN_ID;
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await postWishes(list.id, { wishIds: [alive.id, badId] }, { cookie }));

        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect(await items(list.id)).toEqual([]);

        // Контроль: 404 дан недоступным желанием, а не отсутствием роута.
        expectNoContent(await postWishes(list.id, { wishIds: [alive.id] }, { cookie }));
      },
    );
  });

  describe('ошибки валидации тела (контракт, «Примеры ошибок валидации»)', () => {
    it.each([
      ['wishIds: []', { wishIds: [] }, [{ path: 'wishIds', code: 'too_small' }]],
      [
        '51 элемент',
        { wishIds: Array.from({ length: 51 }, () => UNKNOWN_ID) },
        [{ path: 'wishIds', code: 'too_big' }],
      ],
      ['не-UUID', { wishIds: ['not-a-uuid'] }, [{ path: 'wishIds.0', code: 'invalid_format' }]],
    ])(
      'F4 T026 L-7: %s → 400 VALIDATION_ERROR, БД без изменений',
      async (_title, payload, fields) => {
        const { owner, cookie } = await actor();
        const list = await createWishlist(ctx, owner);
        const before = await dbSnapshot(ctx.db);

        expectFields(await postWishes(list.id, payload, { cookie }), fields);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  });

  describe('одновременные запросы (R-6, I-6)', () => {
    it('F4 T026 R-6: два одновременных L-7 в один вишлист → позиции уникальны, повторов желаний нет', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);
      const batchA = await Promise.all([1, 2, 3].map(() => createWish(ctx, owner)));
      const batchB = await Promise.all([1, 2, 3].map(() => createWish(ctx, owner)));
      const shared = await createWish(ctx, owner);

      const responses = await Promise.all([
        postWishes(list.id, { wishIds: [...batchA.map((item) => item.id), shared.id] }, { cookie }),
        postWishes(list.id, { wishIds: [...batchB.map((item) => item.id), shared.id] }, { cookie }),
      ]);

      for (const response of responses) expectNoContent(response);
      const rows = await items(list.id);
      expect(rows).toHaveLength(7);
      expect(new Set(rows.map((row) => row.position)).size).toBe(7);
      expect(new Set(rows.map((row) => row.wishId)).size).toBe(7);
    });
  });

  describe('изоляция (FR-040, FR-041, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T026 FR-040, ✅ Q-41: %s добавляет своё желание в вишлист %s своей семьи → 404, БД без изменений; владелец → 204',
      async (actorRole, ownerRole) => {
        const { family, admin } = await createFamily(ctx);
        const member = await addMember(ctx, family);
        const users = { admin, member };
        const list = await createWishlist(ctx, { family, profileId: users[ownerRole].profileId });
        const actorWish = await createWish(ctx, { family, profileId: users[actorRole].profileId });
        const ownerWish = await createWish(ctx, { family, profileId: users[ownerRole].profileId });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[actorRole]),
          request: {
            method: 'POST',
            url: `/api/wishlists/${list.id}/wishes`,
            headers: { origin: ctx.config.appUrl },
            payload: { wishIds: [actorWish.id] },
          },
        });

        expectNoContent(
          await postWishes(
            list.id,
            { wishIds: [ownerWish.id] },
            { cookie: await sessionCookie(ctx, users[ownerRole]) },
          ),
        );
      },
    );

    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T026 FR-041, N-SEC-02: %s семьи А добавляет в вишлист %s семьи Б → 404, БД без изменений; владелец → 204',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const ownerB = { family: b.family, profileId: b[ownerRole].profileId };
        const list = await createWishlist(ctx, ownerB);
        const actorWish = await createWish(ctx, {
          family: a.family,
          profileId: a[actorRole].profileId,
        });
        const ownerWish = await createWish(ctx, ownerB);

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: {
            method: 'POST',
            url: `/api/wishlists/${list.id}/wishes`,
            headers: { origin: ctx.config.appUrl },
            payload: { wishIds: [actorWish.id] },
          },
        });

        expectNoContent(
          await postWishes(
            list.id,
            { wishIds: [ownerWish.id] },
            { cookie: await sessionCookie(ctx, b[ownerRole]) },
          ),
        );
      },
    );

    it('F4 T026 S-1, C5, R-6, D2: строка состава с тем же wishlist_id и family_id другой семьи отклоняется БД (23503); max(position) и «уже входит» не меняются', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const owner = { family: a.family, profileId: a.admin.profileId };
      const cookie = await sessionCookie(ctx, a.admin);
      const list = await createWishlist(ctx, owner);
      const existing = await createWish(ctx, owner);
      await addToWishlist(ctx, {
        wishlistId: list.id,
        wishId: existing.id,
        familyId: a.family.id,
        position: 1,
      });
      // Подложная строка: тот же вишлист, family_id другой семьи, большая позиция. S-1: составной
      // внешний ключ wishlist_item(wishlist_id, family_id) → wishlist(id, family_id) её отклоняет.
      const foreignWish = await createWish(ctx, { family: b.family, profileId: b.admin.profileId });
      await expect(
        dbErrorCode(
          addToWishlist(ctx, {
            wishlistId: list.id,
            wishId: foreignWish.id,
            familyId: b.family.id,
            position: 100,
          }),
        ),
      ).resolves.toBe('23503');
      expect((await items(list.id)).map((row) => row.wishId)).toEqual([existing.id]);
      const added = await createWish(ctx, owner);

      expectNoContent(await postWishes(list.id, { wishIds: [added.id] }, { cookie }));

      const [row] = await ctx.db
        .select({ position: wishlistItem.position })
        .from(wishlistItem)
        .where(eq(wishlistItem.wishId, added.id));
      // max(position) области семьи А — 1: подложной строки нет.
      expect(row?.position).toBe(2);
    });
  });

  describe('единый 404 и порядок отказов (FR-042, FR-045, R-2, C19)', () => {
    it.each([
      ['несуществующий UUID', UNKNOWN_ID],
      ['не в формате UUID', 'not-a-uuid'],
    ])(
      'F4 T026 FR-042: wishlistId — %s → 404 NOT_FOUND, БД без изменений; свой вишлист → 204',
      async (_title, rawId) => {
        const { owner, cookie } = await actor();
        const list = await createWishlist(ctx, owner);
        const item = await createWish(ctx, owner);
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await postWishes(rawId, { wishIds: [item.id] }, { cookie }));
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expectNoContent(await postWishes(list.id, { wishIds: [item.id] }, { cookie }));
      },
    );

    it('F4 T026 R-2: без сессии → 401 UNAUTHENTICATED, БД без изменений; с сессией → 204', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);
      const item = await createWish(ctx, owner);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(await postWishes(list.id, { wishIds: [item.id] }), 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectNoContent(await postWishes(list.id, { wishIds: [item.id] }, { cookie }));
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'F4 T026 FR-045, R-16: %s → 403 ORIGIN_NOT_ALLOWED, БД без изменений; с Origin приложения → 204',
      async (_title, origin) => {
        const { owner, cookie } = await actor();
        const list = await createWishlist(ctx, owner);
        const item = await createWish(ctx, owner);
        const before = await dbSnapshot(ctx.db);

        expectEnvelope(
          await postWishes(list.id, { wishIds: [item.id] }, { cookie, origin }),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expectNoContent(await postWishes(list.id, { wishIds: [item.id] }, { cookie }));
      },
    );
  });

  describe('T047: исключение, изменение и удаление желания (US3, ✅ Q-37, FR-015, FR-018)', () => {
    function removeWish(wishlistId: string, wishId: string, cookie: string) {
      return ctx.app.inject({
        method: 'DELETE',
        url: `/api/wishlists/${wishlistId}/wishes/${wishId}`,
        headers: { cookie, origin: ctx.config.appUrl },
      });
    }

    async function listedWishes(wishlistId: string, cookie: string) {
      const response = await ctx.app.inject({
        method: 'GET',
        url: `/api/wishlists/${wishlistId}/wishes`,
        headers: { cookie },
      });
      expect(response.statusCode).toBe(200);

      return response.json<WishlistWishesResponse>().wishes;
    }

    it('F4 T047 US3-6, ✅ Q-37, R-6: исключённое и снова добавленное желание — последнее, position больше прежних', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);
      const [first, second, third] = await Promise.all([1, 2, 3].map(() => createWish(ctx, owner)));
      for (const item of [first!, second!, third!]) {
        expectNoContent(await postWishes(list.id, { wishIds: [item.id] }, { cookie }));
      }
      const before = await items(list.id);
      expect(before.map((row) => row.wishId)).toEqual([first!.id, second!.id, third!.id]);

      expectNoContent(await removeWish(list.id, first!.id, cookie));
      expectNoContent(await postWishes(list.id, { wishIds: [first!.id] }, { cookie }));

      const after = await items(list.id);
      expect(after.map((row) => row.wishId)).toEqual([second!.id, third!.id, first!.id]);
      expect(after.at(-1)!.position).toBeGreaterThan(before.at(-1)!.position);
      expect((await listedWishes(list.id, cookie)).map((item) => item.id)).toEqual([
        second!.id,
        third!.id,
        first!.id,
      ]);
    });

    it('F4 T047 US3-2, FR-015: W-4 меняет желание — position и место в L-6 прежние, новое название видно в двух вишлистах', async () => {
      const { owner, cookie } = await actor();
      const firstList = await createWishlist(ctx, owner);
      const secondList = await createWishlist(ctx, owner);
      const changed = await createWish(ctx, { ...owner, title: 'Старое название' });
      const other = await createWish(ctx, { ...owner, title: 'Другое желание' });
      for (const list of [firstList, secondList]) {
        expectNoContent(await postWishes(list.id, { wishIds: [changed.id] }, { cookie }));
        expectNoContent(await postWishes(list.id, { wishIds: [other.id] }, { cookie }));
      }
      const before = [await items(firstList.id), await items(secondList.id)];

      const updated = await ctx.app.inject({
        method: 'PUT',
        url: `/api/wishes/${changed.id}`,
        headers: { cookie, origin: ctx.config.appUrl },
        payload: { title: 'Новое название' },
      });
      expect(updated.statusCode).toBe(200);

      expect([await items(firstList.id), await items(secondList.id)]).toEqual(before);
      for (const list of [firstList, secondList]) {
        expect((await listedWishes(list.id, cookie)).map((item) => [item.id, item.title])).toEqual([
          [changed.id, 'Новое название'],
          [other.id, 'Другое желание'],
        ]);
      }
    });

    it('F4 T047 US3-4, FR-018, R-12: W-5 удаляет желание — L-6 его не показывает, L-7 с ним → 404, L-8 → 404; живое исключается (204)', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);
      const deleted = await createWish(ctx, owner);
      const alive = await createWish(ctx, owner);
      expectNoContent(await postWishes(list.id, { wishIds: [deleted.id, alive.id] }, { cookie }));

      const removed = await ctx.app.inject({
        method: 'DELETE',
        url: `/api/wishes/${deleted.id}`,
        headers: { cookie, origin: ctx.config.appUrl },
      });
      expect(removed.statusCode).toBe(204);

      expect((await listedWishes(list.id, cookie)).map((item) => item.id)).toEqual([alive.id]);
      const before = await dbSnapshot(ctx.db);
      expectNotFound(await postWishes(list.id, { wishIds: [deleted.id] }, { cookie }));
      expectNotFound(await removeWish(list.id, deleted.id, cookie));
      expect(await dbSnapshot(ctx.db)).toEqual(before);

      // Контроль: L-8 есть — живое желание того же вишлиста исключается.
      expectNoContent(await removeWish(list.id, alive.id, cookie));
      expect(await listedWishes(list.id, cookie)).toEqual([]);
    });
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Вишлисты», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 L-7 POST /api/wishlists/:wishlistId/wishes: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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

  // Пустой вишлист профиля и желание того же профиля вне вишлиста.
  async function listAndLooseWish(fixture: ChildIsolationFixture, profileId: string, name: string) {
    const { family } = fixture;

    return {
      wishlist: await createWishlist(ctx, { family, profileId, title: `Вишлист ${name}` }),
      wish: await createWish(ctx, { family, profileId, title: `Желание ${name}` }),
    };
  }

  it.each(CHILD_ISOLATION_ACTORS)(
    'F8 T036 AC-7, FR-032, permissions.md «Вишлисты» «%s» ❌: L-7, вишлист и желание вне вишлиста ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 204',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await listAndLooseWish(fixture, fixture.child.profileId, 'Р');
      const request = {
        method: 'POST' as const,
        url: `/api/wishlists/${data.wishlist.id}/wishes`,
        headers: { origin: ctx.config.appUrl },
        payload: { wishIds: [data.wish.id] },
      };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(204);
    },
  );

  it('F8 T036 S-2, FR-033: L-7, управляющий Р и Р2 — вишлист и желание вне вишлиста Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 204', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await listAndLooseWish(fixture, fixture.sibling.profileId, 'Р2');
    const request = {
      method: 'POST' as const,
      url: `/api/wishlists/${data.wishlist.id}/wishes`,
      headers: { origin: ctx.config.appUrl },
      payload: { wishIds: [data.wish.id] },
    };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    // S-2: идентификатор Р2 в теле запроса к ресурсу Р.
    const own = await listAndLooseWish(fixture, fixture.child.profileId, 'Р');
    await expectSiblingIsolated({
      app: ctx.app,
      db: ctx.db,
      fixture,
      request: {
        method: 'POST' as const,
        url: `/api/wishlists/${own.wishlist.id}/wishes`,
        headers: { origin: ctx.config.appUrl },
        payload: { wishIds: [data.wish.id] },
      },
    });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(204);
  });
});
