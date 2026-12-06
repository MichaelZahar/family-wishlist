import {
  WISH_POOL_PAGE_SIZE,
  WISHLIST_WISHES_PAGE_SIZE,
  wishlistPoolResponseSchema,
  wishlistWishesResponseSchema,
  type ErrorEnvelope,
  type WishlistPoolResponse,
  type WishlistWishesResponse,
} from '@family-wishlist/shared';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wishlistItem } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addToWishlist,
  createFamily,
  createTwoFamilies,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestWish,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { encodePositionCursor } from './cursor.js';

// F4 T071 · User Story 6, L-6 и L-9 с `cursor`. Источник: specs/003-wishlists/tasks.md T071;
// spec.md US6 (сценарии 1–3), FR-013, FR-019, FR-020; contracts/api.md L-6, L-9,
// `WishlistWishesResponse`, «Уточнения» («L-6: … Курсор не декодируется или не целое > 0 — 400 …;
// длиннее 32 символов — too_big. Курсор проверяет схема query до обработчика»; «L-9: курсор
// и ошибки курсора — как W-1 F2»); research.md R-2, R-5, R-15; ✅ Q-37; AC-9; SC-006; N-SEC-02.

const BASE = Date.parse('2026-01-01T00:00:00.000Z');
// Предел страниц при обходе: курсор, который не сдвигает выборку, иначе зациклил бы тест.
const MAX_PAGES = 20;
const VALID_ID = '3f2b8c1e-7a4d-4e5f-9b6a-1c2d3e4f5a6b';

function b64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}

type Owner = { family: TestFamily; profileId: string };

describe('F4 T071 L-6 и L-9 с cursor — постраничная загрузка (US6)', () => {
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

  function get(path: string, cursor: string | undefined, cookie?: string) {
    const query = cursor === undefined ? '' : `?${new URLSearchParams({ cursor }).toString()}`;

    return ctx.app.inject({
      method: 'GET',
      url: `${path}${query}`,
      headers: cookie ? { cookie } : {},
    });
  }

  function getWishes(wishlistId: string, cursor?: string, cookie?: string) {
    return get(`/api/wishlists/${wishlistId}/wishes`, cursor, cookie);
  }

  function getPool(wishlistId: string, cursor?: string, cookie?: string) {
    return get(`/api/wishlists/${wishlistId}/pool`, cursor, cookie);
  }

  function expectWishesPage(response: TestResponse): WishlistWishesResponse {
    expect(response.statusCode).toBe(200);
    const body = response.json<WishlistWishesResponse>();

    expect(wishlistWishesResponseSchema.safeParse(body).success).toBe(true);
    expect(body.wishes.length).toBeLessThanOrEqual(WISHLIST_WISHES_PAGE_SIZE);
    if (body.nextCursor !== null) expect(body.nextCursor.length).toBeLessThanOrEqual(32);

    return body;
  }

  function expectPoolPage(response: TestResponse): WishlistPoolResponse {
    expect(response.statusCode).toBe(200);
    const body = response.json<WishlistPoolResponse>();

    expect(wishlistPoolResponseSchema.safeParse(body).success).toBe(true);
    expect(body.wishes.length).toBeLessThanOrEqual(WISH_POOL_PAGE_SIZE);

    return body;
  }

  function expectCursorError(response: TestResponse, code: string): void {
    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(response.json<ErrorEnvelope>().error.fields).toEqual([{ path: 'cursor', code }]);
  }

  // Все страницы L-6 по nextCursor. Сдвиг курсора проверяется пределом MAX_PAGES.
  async function allWishesPages(wishlistId: string, cookie: string) {
    const pages: WishlistWishesResponse[] = [];
    let cursor: string | undefined;

    do {
      const page = expectWishesPage(await getWishes(wishlistId, cursor, cookie));
      pages.push(page);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined && pages.length < MAX_PAGES);

    expect(pages.at(-1)?.nextCursor).toBeNull();

    return pages;
  }

  function ids(pages: { wishes: { id: string }[] }[]): string[] {
    return pages.flatMap((page) => page.wishes.map((item) => item.id));
  }

  async function actor(): Promise<{ owner: Owner; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return {
      owner: { family, profileId: admin.profileId },
      cookie: await sessionCookie(ctx, admin),
    };
  }

  // Вишлист с n желаниями на позициях 1…n; i = 0 — первое добавленное. createdAt — по секунде от
  // BASE: i = 0 — самое старое (порядок пула — обратный).
  async function seedWishlist(
    owner: Owner,
    n: number,
  ): Promise<{ id: string; wishes: TestWish[] }> {
    const list = await createWishlist(ctx, owner);
    const wishes = await Promise.all(
      Array.from({ length: n }, (_, i) =>
        createWish(ctx, { ...owner, createdAt: new Date(BASE + i * 1000) }),
      ),
    );
    await Promise.all(
      wishes.map((item, i) =>
        addToWishlist(ctx, {
          wishlistId: list.id,
          wishId: item.id,
          familyId: owner.family.id,
          position: i + 1,
        }),
      ),
    );

    return { id: list.id, wishes };
  }

  async function positions(wishlistId: string): Promise<Map<string, number>> {
    const rows = await ctx.db
      .select({ wishId: wishlistItem.wishId, position: wishlistItem.position })
      .from(wishlistItem)
      .where(eq(wishlistItem.wishlistId, wishlistId))
      .orderBy(asc(wishlistItem.position));

    return new Map(rows.map((row) => [row.wishId, row.position]));
  }

  function send(method: 'POST' | 'DELETE', url: string, cookie: string, payload?: object) {
    return ctx.app.inject({
      method,
      url,
      headers: { cookie, origin: ctx.config.appUrl },
      ...(payload ? { payload } : {}),
    });
  }

  describe('L-6: страницы (AC-9, FR-013, R-5)', () => {
    it('F4 T071 AC-9, US6-1: 120 желаний → страницы 50, 50, 20; каждое один раз; position растёт', async () => {
      const { owner, cookie } = await actor();
      const list = await seedWishlist(owner, 120);

      const pages = await allWishesPages(list.id, cookie);

      expect(pages.map((page) => page.wishes.length)).toEqual([50, 50, 20]);
      expect(pages.map((page) => page.nextCursor === null)).toEqual([false, false, true]);
      const seen = ids(pages);
      expect(seen).toEqual(list.wishes.map((item) => item.id));
      expect(new Set(seen).size).toBe(120);
      const byWish = await positions(list.id);
      const order = seen.map((id) => byWish.get(id)!);
      for (let i = 1; i < order.length; i += 1) {
        expect(order[i]).toBeGreaterThan(order[i - 1]!);
      }
    });

    it('F4 T071 US6-3, R-5: ровно 50 желаний → одна страница, nextCursor: null', async () => {
      const { owner, cookie } = await actor();
      const list = await seedWishlist(owner, 50);

      const pages = await allWishesPages(list.id, cookie);

      expect(pages).toHaveLength(1);
      expect(ids(pages)).toEqual(list.wishes.map((item) => item.id));
    });

    it('F4 T071 R-5: 51 желание → страницы 50 и 1; вторая — последнее добавленное', async () => {
      const { owner, cookie } = await actor();
      const list = await seedWishlist(owner, 51);

      const pages = await allWishesPages(list.id, cookie);

      expect(pages.map((page) => page.wishes.length)).toEqual([50, 1]);
      expect(pages[1]?.wishes[0]?.id).toBe(list.wishes[50]?.id);
    });

    it('F4 T071 SC-006: 500 желаний — каждая страница ≤ 50, все 500 ровно один раз в порядке добавления', async () => {
      const { owner, cookie } = await actor();
      const list = await seedWishlist(owner, 500);

      const pages = await allWishesPages(list.id, cookie);

      expect(pages).toHaveLength(10);
      for (const page of pages) {
        expect(page.wishes.length).toBeLessThanOrEqual(WISHLIST_WISHES_PAGE_SIZE);
      }
      const seen = ids(pages);
      expect(new Set(seen).size).toBe(500);
      expect(seen).toEqual(list.wishes.map((item) => item.id));
    });
  });

  describe('L-6: изменения между запросами страниц (FR-019, ✅ Q-37)', () => {
    it('F4 T071 FR-019: добавленное между страницами желание — на последней странице; исключённые и удалённое — без пропусков и повторов', async () => {
      const { owner, cookie } = await actor();
      const list = await seedWishlist(owner, 120);
      const order = list.wishes.map((item) => item.id);
      const first = expectWishesPage(await getWishes(list.id, undefined, cookie));
      expect(ids([first])).toEqual(order.slice(0, 50));

      // Между запросами: L-7 добавляет новое желание; L-8 исключает желание, от которого выдан
      // курсор (позиция 50), и первое желание следующей страницы (51); W-5 удаляет желание 52.
      const added = await createWish(ctx, owner);
      expect(
        (await send('POST', `/api/wishlists/${list.id}/wishes`, cookie, { wishIds: [added.id] }))
          .statusCode,
      ).toBe(204);
      for (const wishId of [order[49]!, order[50]!]) {
        expect(
          (await send('DELETE', `/api/wishlists/${list.id}/wishes/${wishId}`, cookie)).statusCode,
        ).toBe(204);
      }
      expect((await send('DELETE', `/api/wishes/${order[51]!}`, cookie)).statusCode).toBe(204);

      const second = expectWishesPage(await getWishes(list.id, first.nextCursor!, cookie));
      const third = expectWishesPage(await getWishes(list.id, second.nextCursor!, cookie));

      expect(ids([second])).toEqual(order.slice(52, 102));
      expect(ids([third])).toEqual([...order.slice(102), added.id]);
      expect(third.nextCursor).toBeNull();
      const seen = ids([first, second, third]);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen.slice(50)).not.toContain(order[49]);
      expect(seen).not.toContain(order[50]);
      expect(seen).not.toContain(order[51]);
    });

    it('F4 T071 ✅ Q-37, FR-019: желание исключено и снова добавлено между страницами — следующая страница содержит его на новом месте', async () => {
      const { owner, cookie } = await actor();
      const list = await seedWishlist(owner, 120);
      const order = list.wishes.map((item) => item.id);
      const first = expectWishesPage(await getWishes(list.id, undefined, cookie));
      const readded = order[9]!;
      expect(ids([first])).toContain(readded);

      expect(
        (await send('DELETE', `/api/wishlists/${list.id}/wishes/${readded}`, cookie)).statusCode,
      ).toBe(204);
      expect(
        (await send('POST', `/api/wishlists/${list.id}/wishes`, cookie, { wishIds: [readded] }))
          .statusCode,
      ).toBe(204);

      const second = expectWishesPage(await getWishes(list.id, first.nextCursor!, cookie));
      const third = expectWishesPage(await getWishes(list.id, second.nextCursor!, cookie));

      expect(ids([second])).toEqual(order.slice(50, 100));
      expect(ids([third])).toEqual([...order.slice(100), readded]);
      expect(third.nextCursor).toBeNull();
      expect((await positions(list.id)).get(readded)).toBe(121);
    });
  });

  describe('L-6: курсор другого вишлиста (R-5, N-SEC-02)', () => {
    it.each([
      ['другого профиля той же семьи', 'sameFamily'],
      ['другой семьи', 'otherFamily'],
    ] as const)(
      'F4 T071 R-5, N-SEC-02: курсор вишлиста %s только сдвигает позицию в своём — чужих желаний нет',
      async (_title, foreign) => {
        const { a, b } = await createTwoFamilies(ctx);
        const owner = { family: a.family, profileId: a.admin.profileId };
        const foreignOwner =
          foreign === 'sameFamily'
            ? { family: a.family, profileId: a.member.profileId, user: a.member }
            : { family: b.family, profileId: b.admin.profileId, user: b.admin };
        const own = await seedWishlist(owner, 60);
        const other = await seedWishlist(foreignOwner, 51);
        const foreignFirst = expectWishesPage(
          await getWishes(other.id, undefined, await sessionCookie(ctx, foreignOwner.user)),
        );
        expect(foreignFirst.nextCursor).not.toBeNull();

        const page = expectWishesPage(
          await getWishes(own.id, foreignFirst.nextCursor!, await sessionCookie(ctx, a.admin)),
        );

        // Курсор чужой первой страницы — позиция 50: в своём вишлисте остаются позиции 51…60.
        expect(ids([page])).toEqual(own.wishes.slice(50).map((item) => item.id));
        expect(page.nextCursor).toBeNull();
        const foreignIds = new Set(other.wishes.map((item) => item.id));
        expect(page.wishes.some((item) => foreignIds.has(item.id))).toBe(false);
      },
    );

    it('F4 T071 R-5: курсор с позицией за последней — пустая страница, nextCursor: null', async () => {
      const { owner, cookie } = await actor();
      const list = await seedWishlist(owner, 3);

      const page = expectWishesPage(await getWishes(list.id, encodePositionCursor(1000), cookie));

      expect(page).toEqual({ wishes: [], nextCursor: null });
    });
  });

  describe('L-6: невалидный курсор (R-2, R-5)', () => {
    const INVALID_CURSORS = [
      ['не base64url', '!!!не-base64url!!!'],
      ['base64 со знаками + и /', 'ab+/cd=='],
      ['0', b64('0')],
      ['-1', b64('-1')],
      ['1.5', b64('1.5')],
      ['не число', b64('abc')],
      ['ведущий ноль', b64('01')],
      ['SQL вместо числа', b64('1 OR 1=1')],
      ['больше integer', b64('2147483648')],
    ] as const;

    it.each(INVALID_CURSORS)(
      'F4 T071 R-5: cursor %s → 400 VALIDATION_ERROR, fields [{ cursor, invalid_format }], не 500',
      async (_title, cursor) => {
        const { owner, cookie } = await actor();
        const list = await seedWishlist(owner, 3);

        const response = await getWishes(list.id, cursor, cookie);

        expectCursorError(response, 'invalid_format');
        expect(response.body).not.toContain(cursor);
      },
    );

    it.each(INVALID_CURSORS)(
      'F4 T071 R-2: cursor %s без сессии → тот же 400, не 401',
      async (_title, cursor) => {
        const { owner, cookie } = await actor();
        const list = await seedWishlist(owner, 1);

        const anonymous = await getWishes(list.id, cursor);
        const withSession = await getWishes(list.id, cursor, cookie);

        expectCursorError(anonymous, 'invalid_format');
        expect(anonymous.body).toBe(withSession.body);
      },
    );

    it('F4 T071 R-5: cursor длиннее 32 символов → 400 с { cursor, too_big }, с сессией и без', async () => {
      const { owner, cookie } = await actor();
      const list = await seedWishlist(owner, 1);
      const cursor = 'a'.repeat(33);

      expectCursorError(await getWishes(list.id, cursor, cookie), 'too_big');
      expectCursorError(await getWishes(list.id, cursor), 'too_big');
    });

    it('F4 T071 R-5: cursor ровно из 32 символов проверяется по формату, не по длине; валидный курсор → 200', async () => {
      const { owner, cookie } = await actor();
      const list = await seedWishlist(owner, 1);
      // base64url от 24 цифр — 32 символа; число больше integer — invalid_format, не too_big.
      const cursor = b64('1'.repeat(24));
      expect(cursor).toHaveLength(32);

      expectCursorError(await getWishes(list.id, cursor, cookie), 'invalid_format');
      expectWishesPage(await getWishes(list.id, encodePositionCursor(1), cookie));
    });
  });

  describe('L-9: страницы пула с inWishlist (FR-020, R-15)', () => {
    it('F4 T071 FR-020: 120 желаний пула → страницы 50, 50, 20 с верным inWishlist на каждой', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);
      const wishes = await Promise.all(
        Array.from({ length: 120 }, (_, i) =>
          createWish(ctx, { ...owner, createdAt: new Date(BASE + i * 1000) }),
        ),
      );
      // В вишлисте — каждое третье желание.
      const inList = new Set(wishes.filter((_, i) => i % 3 === 0).map((item) => item.id));
      let position = 0;
      for (const id of inList) {
        position += 1;
        await addToWishlist(ctx, {
          wishlistId: list.id,
          wishId: id,
          familyId: owner.family.id,
          position,
        });
      }
      // Порядок пула — createdAt по убыванию.
      const order = [...wishes].reverse().map((item) => item.id);

      const pages: WishlistPoolResponse[] = [];
      let cursor: string | undefined;
      do {
        const page = expectPoolPage(await getPool(list.id, cursor, cookie));
        pages.push(page);
        cursor = page.nextCursor ?? undefined;
      } while (cursor !== undefined && pages.length < MAX_PAGES);

      expect(pages.map((page) => page.wishes.length)).toEqual([50, 50, 20]);
      expect(pages.at(-1)?.nextCursor).toBeNull();
      expect(ids(pages)).toEqual(order);
      for (const page of pages) {
        for (const item of page.wishes) {
          expect(item.inWishlist, item.id).toBe(inList.has(item.id));
        }
        expect(page.wishes.some((item) => item.inWishlist)).toBe(true);
        expect(page.wishes.some((item) => !item.inWishlist)).toBe(true);
      }
    });
  });

  describe('L-9: невалидный курсор — ответы W-1 F2 (R-15)', () => {
    const INVALID_POOL_CURSORS = [
      ['не base64url', '!!!не-base64url!!!'],
      ['без разделителя |', b64(`2026-01-01T00:00:00.000Z${VALID_ID}`)],
      ['дата вне календаря', b64(`2026-13-45T00:00:00.000Z|${VALID_ID}`)],
      ['SQL вместо UUID', b64("2026-01-01T00:00:00.000Z|' OR 1=1 --")],
      ['расширенный год', b64(`+275760-09-13T00:00:00.000Z|${VALID_ID}`)],
      ['курсор L-6', encodePositionCursor(50)],
    ] as const;

    it.each(INVALID_POOL_CURSORS)(
      'F4 T071 R-15: cursor %s → 400 VALIDATION_ERROR { cursor, invalid_format }; без сессии — тот же 400',
      async (_title, cursor) => {
        const { owner, cookie } = await actor();
        const list = await createWishlist(ctx, owner);
        await createWish(ctx, owner);

        const withSession = await getPool(list.id, cursor, cookie);
        const anonymous = await getPool(list.id, cursor);

        expectCursorError(withSession, 'invalid_format');
        expect(anonymous.body).toBe(withSession.body);
        expect(anonymous.statusCode).toBe(400);
      },
    );

    it('F4 T071 R-15: cursor длиннее 128 символов → 400 с { cursor, too_big }', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);

      expectCursorError(await getPool(list.id, 'a'.repeat(129), cookie), 'too_big');
      expectCursorError(await getPool(list.id, 'a'.repeat(129)), 'too_big');
    });
  });
});
