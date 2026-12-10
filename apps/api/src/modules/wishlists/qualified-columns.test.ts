import type { Wishlist, WishlistPoolResponse, WishlistsResponse } from '@family-wishlist/shared';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addToWishlist,
  createFamily,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';

// Находки ревью US1 F5 (specs/006-wishlist-access/tasks.md T076): столбцы внешнего запроса внутри
// шаблона `sql` в списке SELECT. Drizzle 0.45 (`pg-core/dialect.js`, `buildSelection`) в запросе
// без JOIN (`isSingleTable`) и в RETURNING заменяет столбцы шаблона на имя без таблицы: `"id"`
// вместо `"wishlist"."id"`. Внутри EXISTS неквалифицированное имя Postgres связывает с таблицей
// подзапроса, если у неё есть такой столбец (`share_link.id`), иначе — с внешней таблицей.
//
// US1-1, R-10, FR-007: `isOpenOf` (L-1…L-4). Сейчас запросы L-1…L-4 идут с LEFT JOIN `event` —
// столбцы квалифицированы, пометка верна. Без JOIN условие `"wishlist_id" = "id"` подзапроса
// `share_link` сравнивало бы `share_link.wishlist_id` с `share_link.id`: вишлист только со ссылкой —
// `isOpen: false`. Тест закрепляет квалифицированные столбцы в тексте запроса; поведение — также
// `is-open.test.ts` (T015, состояние «активная share_link»).
//
// US1-2, F4 R-15: `inWishlist` L-9 — запрос из одной таблицы `wish`; в подзапросе `wishlist_item`
// стоит `wi.wish_id = "id"`. Ответ верен лишь потому, что в `wishlist_item` нет столбца `id`.
//
// Текст запроса — из `pg.Client.prototype.query`: через него идут запросы пула и транзакций.

type Query = (this: pg.Client, ...args: unknown[]) => unknown;

type Setup = { family: TestFamily; owner: TestUser; cookie: string; wishlistId: string };

function textOf(config: unknown): string {
  if (typeof config === 'string') return config;
  if (typeof config === 'object' && config !== null) {
    const text: unknown = (config as { text?: unknown }).text;
    if (typeof text === 'string') return text;
  }
  return '';
}

// Тело каждого `EXISTS (…)` запроса — до парной закрывающей скобки.
function existsBodies(text: string): string[] {
  const bodies: string[] = [];
  const pattern = /EXISTS\s*\(/gi;

  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    let depth = 1;
    let index = match.index + match[0].length;
    const start = index;

    while (index < text.length && depth > 0) {
      if (text[index] === '(') depth += 1;
      if (text[index] === ')') depth -= 1;
      index += 1;
    }
    bodies.push(text.slice(start, index - 1));
  }

  return bodies;
}

// Имя в кавычках без таблицы перед ним в условии подзапроса (после WHERE): `"id"`, не `"wish"."id"`.
// Список SELECT и FROM подзапроса не проверяются: там имена относятся к его собственной таблице.
function bareColumns(body: string): string[] {
  const where = /\bWHERE\b/i.exec(body);
  const condition = where ? body.slice(where.index) : '';
  const names: string[] = [];
  const pattern = /(?<![."\w])"([a-z_]+)"(?!\.)/g;

  for (let match = pattern.exec(condition); match !== null; match = pattern.exec(condition)) {
    names.push(match[1] ?? '');
  }

  return names;
}

describe('F5 T076 US1-1, US1-2: столбцы внешнего запроса в EXISTS квалифицированы именем таблицы', () => {
  let ctx: TestApp;
  const queries: string[] = [];
  let restoreQuery: () => void = () => undefined;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    queries.length = 0;
    const original = Reflect.get(pg.Client.prototype, 'query') as Query;
    Reflect.set(pg.Client.prototype, 'query', function (this: pg.Client, ...args: unknown[]) {
      queries.push(textOf(args[0]));
      return original.apply(this, args);
    });
    restoreQuery = () => {
      Reflect.set(pg.Client.prototype, 'query', original);
    };
  });

  afterEach(() => {
    restoreQuery();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Вишлист только с активной ссылкой, без получателей.
  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const list = await createWishlist(ctx, { family, profileId: admin.profileId });
    await createShareLink(ctx, { family, wishlistId: list.id });

    return {
      family,
      owner: admin,
      cookie: await sessionCookie(ctx, admin),
      wishlistId: list.id,
    };
  }

  // Запросы с подзапросом к `share_link` после начала шага: пометка `isOpen`.
  function isOpenQueries(from: number): string[] {
    return queries.slice(from).filter((text) => /FROM\s+"share_link"/i.test(text));
  }

  function expectQualifiedIsOpen(from: number) {
    const found = isOpenQueries(from);

    expect(found.length, 'запрос с пометкой isOpen выполнен').toBeGreaterThan(0);
    for (const text of found) {
      const bodies = existsBodies(text).filter((body) =>
        /FROM\s+"(share_link|wishlist_share)"/i.test(body),
      );

      expect(bodies).toHaveLength(2);
      for (const body of bodies) {
        expect(body).toContain('"wishlist"."id"');
        expect(bareColumns(body), `столбцы без таблицы в EXISTS: ${body}`).toEqual([]);
      }
    }
  }

  it('F5 T076 US1-1 R-10 FR-007 L-1: вишлист только с активной ссылкой — isOpen: true; в EXISTS столбцы с именем таблицы', async () => {
    const { cookie, wishlistId } = await setup();
    const from = queries.length;

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/wishlists',
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    const item = response.json<WishlistsResponse>().wishlists.find((row) => row.id === wishlistId);
    expect(item?.isOpen).toBe(true);
    expectQualifiedIsOpen(from);
  });

  it('F5 T076 US1-1 R-10 FR-007 L-3: вишлист только с активной ссылкой — isOpen: true; в EXISTS столбцы с именем таблицы', async () => {
    const { cookie, wishlistId } = await setup();
    const from = queries.length;

    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/wishlists/${wishlistId}`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<Wishlist>().isOpen).toBe(true);
    expectQualifiedIsOpen(from);
  });

  it('F5 T076 US1-1 R-10 FR-007 L-4: ответ после правки вишлиста только с активной ссылкой — isOpen: true; в EXISTS столбцы с именем таблицы', async () => {
    const { cookie, wishlistId } = await setup();
    const from = queries.length;

    const response = await ctx.app.inject({
      method: 'PUT',
      url: `/api/wishlists/${wishlistId}`,
      headers: { cookie, origin: ctx.config.appUrl },
      payload: { title: 'Только по ссылке' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json<Wishlist>().isOpen).toBe(true);
    expectQualifiedIsOpen(from);
  });

  it('F5 T076 US1-1 R-10 L-2: новый вишлист — 201, isOpen: false; в EXISTS столбцы с именем таблицы', async () => {
    const { cookie } = await setup();
    const from = queries.length;

    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/wishlists',
      headers: { cookie, origin: ctx.config.appUrl },
      payload: { title: 'Новый' },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json<Wishlist>().isOpen).toBe(false);
    expectQualifiedIsOpen(from);
  });

  it('F4 T076 US1-2 R-15 L-9: inWishlist верен; в EXISTS подзапроса wishlist_item столбец желания — "wish"."id"', async () => {
    const { family, owner, cookie, wishlistId } = await setup();
    const inList = await createWish(ctx, { family, profileId: owner.profileId });
    const outside = await createWish(ctx, { family, profileId: owner.profileId });
    await addToWishlist(ctx, { wishlistId, wishId: inList.id, familyId: family.id });
    const from = queries.length;

    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/wishlists/${wishlistId}/pool`,
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    const marks = new Map(
      response.json<WishlistPoolResponse>().wishes.map((row) => [row.id, row.inWishlist]),
    );
    expect(marks.get(inList.id)).toBe(true);
    expect(marks.get(outside.id)).toBe(false);

    const found = queries.slice(from).filter((text) => /"wishlist_item"/i.test(text));
    const bodies = found.flatMap(existsBodies);

    expect(bodies.length, 'запрос L-9 с подзапросом wishlist_item выполнен').toBeGreaterThan(0);
    for (const body of bodies) {
      expect(body).toContain('"wish"."id"');
      expect(bareColumns(body), `столбцы без таблицы в EXISTS: ${body}`).toEqual([]);
    }
  });
});
