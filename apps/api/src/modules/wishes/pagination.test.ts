import {
  WISH_POOL_PAGE_SIZE,
  wishPoolResponseSchema,
  type ErrorEnvelope,
  type WishPoolResponse,
} from '@family-wishlist/shared';
import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wish } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  createFamily,
  createTwoFamilies,
  createWish,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestWish,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { encodeCursor } from './cursor.js';

// F2 T046. Источник: specs/002-wish-pool/tasks.md T046 (включая пункты S-3 ревью безопасности);
// spec.md US5 (сценарии 1–3), Edge Cases, FR-016, FR-017, SC-006; contracts/api.md W-1,
// `WishPoolResponse`, «Уточнения»; research.md R-2, R-3, R-4; docs/nfr.md N-SEC-02; AC-3, ✅ Q-29.

const BASE = Date.parse('2026-01-01T00:00:00.000Z');
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const VALID_ID = '3f2b8c1e-7a4d-4e5f-9b6a-1c2d3e4f5a6b';
// Предел страниц при обходе: курсор, который не сдвигает выборку, иначе зациклил бы тест.
const MAX_PAGES = 20;

function b64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}

// Порядок пула: createdAt по убыванию, при равенстве — id по убыванию (контракт `WishPoolResponse`).
// Порядок uuid в Postgres побайтовый — совпадает со сравнением строк в нижнем регистре.
function poolOrder(items: TestWish[]): string[] {
  return [...items]
    .sort((x, y) => {
      const byTime = y.createdAt.getTime() - x.createdAt.getTime();
      if (byTime !== 0) return byTime;
      return x.id < y.id ? 1 : x.id > y.id ? -1 : 0;
    })
    .map((item) => item.id);
}

describe('F2 T046 W-1 GET /api/wishes?cursor= — постраничная загрузка (US5)', () => {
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

  function getPool(cursor?: string, cookie?: string, extraQuery = '') {
    const params = new URLSearchParams();
    if (cursor !== undefined) params.set('cursor', cursor);
    const query = params.toString();
    const search = [query, extraQuery].filter((part) => part !== '').join('&');

    return ctx.app.inject({
      method: 'GET',
      url: search === '' ? '/api/wishes' : `/api/wishes?${search}`,
      headers: cookie ? { cookie } : {},
    });
  }

  function expectPage(response: TestResponse): WishPoolResponse {
    expect(response.statusCode).toBe(200);
    const body = response.json<WishPoolResponse>();

    expect(Object.keys(body).sort()).toEqual(['nextCursor', 'wishes']);
    expect(wishPoolResponseSchema.safeParse(body).success).toBe(true);
    expect(body.wishes.length).toBeLessThanOrEqual(WISH_POOL_PAGE_SIZE);

    return body;
  }

  function expectCursorError(response: TestResponse, code: string): void {
    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(response.json<ErrorEnvelope>().error.fields).toEqual([{ path: 'cursor', code }]);
  }

  // Все страницы пула по nextCursor. Сдвиг курсора проверяется пределом MAX_PAGES.
  async function allPages(cookie: string): Promise<WishPoolResponse[]> {
    const pages: WishPoolResponse[] = [];
    let cursor: string | undefined;

    do {
      const page = expectPage(await getPool(cursor, cookie));
      pages.push(page);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined && pages.length < MAX_PAGES);

    expect(pages.at(-1)?.nextCursor).toBeNull();

    return pages;
  }

  function ids(pages: WishPoolResponse[]): string[] {
    return pages.flatMap((page) => page.wishes.map((item) => item.id));
  }

  // n желаний профиля, createdAt — по секунде от BASE; i = 0 — самое старое.
  async function seed(
    family: TestFamily,
    profileId: string,
    n: number,
    createdAt: (i: number) => Date = (i) => new Date(BASE + i * 1000),
  ): Promise<TestWish[]> {
    return Promise.all(
      Array.from({ length: n }, (_, i) =>
        createWish(ctx, { family, profileId, createdAt: createdAt(i) }),
      ),
    );
  }

  async function actorWith(n: number) {
    const { family, admin } = await createFamily(ctx);
    const wishes = await seed(family, admin.profileId, n);

    return { family, admin, wishes, cookie: await sessionCookie(ctx, admin) };
  }

  describe('страницы (AC-3, FR-016, ✅ Q-29)', () => {
    it('F2 T046 AC-3, US5 сценарий 1: 120 желаний → страницы 50, 50, 20; каждое ровно один раз; createdAt убывает', async () => {
      const { wishes, cookie } = await actorWith(120);

      const pages = await allPages(cookie);

      expect(pages.map((page) => page.wishes.length)).toEqual([50, 50, 20]);
      expect(pages.map((page) => page.nextCursor === null)).toEqual([false, false, true]);
      expect(ids(pages)).toEqual(poolOrder(wishes));
      const times = pages.flatMap((page) => page.wishes.map((item) => Date.parse(item.createdAt)));
      for (let i = 1; i < times.length; i += 1) {
        expect(times[i]).toBeLessThan(times[i - 1]!);
      }
    });

    it('F2 T046 US5 сценарий 3, R-3: ровно 50 желаний → одна страница, nextCursor: null', async () => {
      const { wishes, cookie } = await actorWith(50);

      const pages = await allPages(cookie);

      expect(pages).toHaveLength(1);
      expect(ids(pages)).toEqual(poolOrder(wishes));
    });

    it('F2 T046 R-3: 51 желание → страницы 50 и 1; вторая — самое старое желание', async () => {
      const { wishes, cookie } = await actorWith(51);

      const pages = await allPages(cookie);

      expect(pages.map((page) => page.wishes.length)).toEqual([50, 1]);
      expect(pages[1]?.wishes[0]?.id).toBe(wishes[0]?.id);
      expect(ids(pages)).toEqual(poolOrder(wishes));
    });

    it('F2 T046 SC-006: 500 желаний — каждая страница ≤ 50, все 500 ровно один раз в порядке пула', async () => {
      const { wishes, cookie } = await actorWith(500);

      const pages = await allPages(cookie);

      expect(pages).toHaveLength(10);
      for (const page of pages) {
        expect(page.wishes.length).toBeLessThanOrEqual(WISH_POOL_PAGE_SIZE);
      }
      const seen = ids(pages);
      expect(new Set(seen).size).toBe(500);
      expect(seen).toEqual(poolOrder(wishes));
    });

    it('F2 T046 Edge Cases, R-4: 60 желаний с одинаковым createdAt — граница страниц по id, каждое ровно один раз', async () => {
      const { family, admin } = await createFamily(ctx);
      const same = new Date('2026-06-01T12:00:00.123Z');
      const wishes = await seed(family, admin.profileId, 60, () => same);
      const cookie = await sessionCookie(ctx, admin);

      const pages = await allPages(cookie);

      expect(pages.map((page) => page.wishes.length)).toEqual([50, 10]);
      expect(ids(pages)).toEqual(poolOrder(wishes));
    });
  });

  describe('стабильность при изменениях между запросами (FR-017)', () => {
    it('F2 T046 US5 сценарий 2, FR-017: новое желание, созданное через W-2 между страницами, на следующих страницах отсутствует; пропусков и повторов нет', async () => {
      const { wishes, cookie } = await actorWith(120);
      const first = expectPage(await getPool(undefined, cookie));
      expect(first.nextCursor).not.toBeNull();

      const created = await ctx.app.inject({
        method: 'POST',
        url: '/api/wishes',
        headers: { cookie, origin: ctx.config.appUrl },
        payload: { title: 'Создано между страницами' },
      });
      expect(created.statusCode).toBe(201);
      const createdId = created.json<{ id: string }>().id;

      const second = expectPage(await getPool(first.nextCursor!, cookie));
      const third = expectPage(await getPool(second.nextCursor!, cookie));

      const seen = ids([first, second, third]);
      expect(seen).not.toContain(createdId);
      expect(seen).toEqual(poolOrder(wishes));
      expect(third.nextCursor).toBeNull();
    });

    it('F2 T046 Edge Cases, FR-017, I-3: удалены желание, от которого выдан курсор, и первое желание следующей страницы — пропусков и повторов нет', async () => {
      const { wishes, cookie } = await actorWith(120);
      const order = poolOrder(wishes);
      const first = expectPage(await getPool(undefined, cookie));
      expect(first.wishes.map((item) => item.id)).toEqual(order.slice(0, 50));

      // Мягкое удаление (D-09) — состояние, которое даёт W-5: deleted_at задан, строка на месте.
      const cursorWish = order[49]!;
      const nextWish = order[50]!;
      await ctx.db
        .update(wish)
        .set({ deletedAt: new Date() })
        .where(inArray(wish.id, [cursorWish, nextWish]));

      const second = expectPage(await getPool(first.nextCursor!, cookie));
      const third = expectPage(await getPool(second.nextCursor!, cookie));

      expect(second.wishes.map((item) => item.id)).toEqual(order.slice(51, 101));
      expect(third.wishes.map((item) => item.id)).toEqual(order.slice(101));
      expect(third.nextCursor).toBeNull();
      const seen = ids([first, second, third]);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen.slice(50)).not.toContain(cursorWish);
      expect(seen).not.toContain(nextWish);
    });
  });

  describe('курсор не даёт доступа к чужому пулу (R-3, N-SEC-02, S-3)', () => {
    // Пул актора: 10 желаний на минутах 0…9 от BASE. Чужой пул: 49 желаний новее всех, 50-е —
    // на минуте 4.5, 51-е — старше всех. Курсор чужой первой страницы указывает на минуту 4.5.
    async function foreignCursorSetup(foreign: 'sameFamily' | 'otherFamily') {
      const { a, b } = await createTwoFamilies(ctx);
      const owner =
        foreign === 'sameFamily'
          ? { family: a.family, profileId: a.member.profileId, user: a.member }
          : { family: b.family, profileId: b.admin.profileId, user: b.admin };
      const own = await seed(a.family, a.admin.profileId, 10, (i) => new Date(BASE + i * 60_000));
      const foreignWishes = await seed(owner.family, owner.profileId, 51, (i) => {
        if (i === 0) return new Date(BASE - 3_600_000);
        if (i === 1) return new Date(BASE + 4.5 * 60_000);
        return new Date(BASE + 3_600_000 + i * 1000);
      });

      const foreignFirst = expectPage(
        await getPool(undefined, await sessionCookie(ctx, owner.user)),
      );
      expect(foreignFirst.wishes.at(-1)?.id).toBe(foreignWishes[1]?.id);
      expect(foreignFirst.nextCursor).not.toBeNull();

      return {
        own,
        foreignWishes,
        foreignCursor: foreignFirst.nextCursor!,
        cookie: await sessionCookie(ctx, a.admin),
      };
    }

    it.each([
      ['другого профиля той же семьи', 'sameFamily'],
      ['другой семьи', 'otherFamily'],
    ] as const)(
      'F2 T046 R-3, N-SEC-02: курсор от пула %s сдвигает только позицию в своём пуле — чужих желаний нет',
      async (_title, foreign) => {
        const { own, foreignWishes, foreignCursor, cookie } = await foreignCursorSetup(foreign);

        const page = expectPage(await getPool(foreignCursor, cookie));

        // Свои желания старше минуты 4.5: минуты 4, 3, 2, 1, 0.
        expect(page.wishes.map((item) => item.id)).toEqual(poolOrder(own.slice(0, 5)));
        expect(page.nextCursor).toBeNull();
        const foreignIds = new Set(foreignWishes.map((item) => item.id));
        expect(page.wishes.some((item) => foreignIds.has(item.id))).toBe(false);
      },
    );

    it.each([
      ['другого профиля той же семьи', 'sameFamily'],
      ['другой семьи', 'otherFamily'],
    ] as const)(
      'F2 T046 S-3: курсор с id желания %s и курсор с несуществующим id неразличимы по статусу и телу',
      async (_title, foreign) => {
        const { own, foreignWishes, cookie } = await foreignCursorSetup(foreign);
        const target = foreignWishes[1]!;

        const withForeignId = await getPool(
          encodeCursor({ createdAt: target.createdAt, id: target.id }),
          cookie,
        );
        const withUnknownId = await getPool(
          encodeCursor({ createdAt: target.createdAt, id: UNKNOWN_ID }),
          cookie,
        );

        expect(withForeignId.statusCode).toBe(withUnknownId.statusCode);
        expect(withForeignId.body).toBe(withUnknownId.body);
        expect(expectPage(withForeignId).wishes.map((item) => item.id)).toEqual(
          poolOrder(own.slice(0, 5)),
        );
      },
    );
  });

  describe('невалидный курсор (R-2, R-3, S-3)', () => {
    const INVALID_CURSORS = [
      ['не base64url', '!!!не-base64url!!!'],
      ['base64 со знаками + и /', 'ab+/cd=='],
      ['без разделителя |', b64(`2026-01-01T00:00:00.000Z${VALID_ID}`)],
      ['невалидная дата', b64(`not-a-date|${VALID_ID}`)],
      ['дата вне календаря', b64(`2026-13-45T00:00:00.000Z|${VALID_ID}`)],
      ['невалидный UUID', b64('2026-01-01T00:00:00.000Z|not-a-uuid')],
      ['SQL вместо UUID', b64("2026-01-01T00:00:00.000Z|' OR 1=1 --")],
      // S-3: допустимые для Date, но не для timestamptz Postgres — отклоняет схема, а не БД (500).
      ['расширенный год +275760', b64(`+275760-09-13T00:00:00.000Z|${VALID_ID}`)],
      ['расширенный год +010000', b64(`+010000-01-01T00:00:00.000Z|${VALID_ID}`)],
      ['отрицательный год', b64(`-000001-01-01T00:00:00.000Z|${VALID_ID}`)],
      // S-3: за пределом Date — Invalid Date.
      ['дата за пределом Date', b64(`+275760-09-13T00:00:00.001Z|${VALID_ID}`)],
    ] as const;

    it.each(INVALID_CURSORS)(
      'F2 T046 R-3, S-3: cursor %s → 400 VALIDATION_ERROR, fields [{ cursor, invalid_format }], не 500',
      async (_title, cursor) => {
        const { cookie } = await actorWith(3);

        expectCursorError(await getPool(cursor, cookie), 'invalid_format');
      },
    );

    it.each(INVALID_CURSORS)(
      'F2 T046 R-2, R-3: cursor %s без сессии → тот же 400, не 401',
      async (_title, cursor) => {
        const { cookie } = await actorWith(1);

        const anonymous = await getPool(cursor);
        const withSession = await getPool(cursor, cookie);

        expectCursorError(anonymous, 'invalid_format');
        expect(anonymous.body).toBe(withSession.body);
      },
    );

    it('F2 T046 R-3: cursor длиннее 128 символов → 400 с { cursor, too_big }', async () => {
      const { cookie } = await actorWith(1);

      expectCursorError(await getPool('a'.repeat(129), cookie), 'too_big');
    });

    it('F2 T046 R-3: ответ на невалидный cursor не содержит его значения', async () => {
      const { cookie } = await actorWith(1);
      const cursor = b64(`+275760-09-13T00:00:00.000Z|${VALID_ID}`);

      const response = await getPool(cursor, cookie);

      expectCursorError(response, 'invalid_format');
      expect(response.body).not.toContain(cursor);
    });
  });

  describe('прочие параметры query-строки (контракт W-1, «Уточнения»)', () => {
    it('F2 T046 контракт W-1: limit, offset, sort и familyId игнорируются — страницы те же', async () => {
      const { wishes, cookie } = await actorWith(60);
      const extra = 'limit=5&offset=10&sort=asc&familyId=00000000-0000-4000-8000-000000000001';
      const order = poolOrder(wishes);

      const first = expectPage(await getPool(undefined, cookie, extra));
      expect(first.wishes.map((item) => item.id)).toEqual(order.slice(0, 50));
      const second = expectPage(await getPool(first.nextCursor!, cookie, extra));

      expect(second.wishes.map((item) => item.id)).toEqual(order.slice(50));
      expect(second.nextCursor).toBeNull();
    });
  });
});
