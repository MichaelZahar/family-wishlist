import { WISH_POOL_PAGE_SIZE, type Wish, type wishInputSchema } from '@family-wishlist/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { z } from 'zod';

import type { WishScope } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { wish } from '../../db/schema/index.js';
import { encodeCursor } from './cursor.js';

// Желания пула (specs/002-wish-pool/data-model.md, «wish»; I-1, I-3). Каждый метод принимает
// WishScope первым аргументом и фильтрует по family_id и owner_profile_id (C5, I-2): область
// задаёт только authz (ownPool, R-1). Сеть не используется: по url желания запросов нет (FR-003).

export type WishInputValues = z.output<typeof wishInputSchema>;

export interface WishPage {
  wishes: Wish[];
  nextCursor: string | null;
}

// Поля ответа: без familyId, ownerProfileId, deletedAt (C13, R-13).
const wishColumns = {
  id: wish.id,
  title: wish.title,
  description: wish.description,
  url: wish.url,
  price: wish.price,
  currency: wish.currency,
  createdAt: wish.createdAt,
};

type WishRow = {
  id: string;
  title: string;
  description: string | null;
  url: string | null;
  price: string | null;
  currency: string | null;
  createdAt: Date;
};

// numeric(11, 2) приходит строкой с двумя знаками (R-5); createdAt — ISO с миллисекундами (R-4).
// Валюту в БД ограничивает CHECK, список — wishSchema при сериализации ответа.
function toWish(row: WishRow): Wish {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    url: row.url,
    price: row.price,
    currency: row.currency as Wish['currency'],
    createdAt: row.createdAt.toISOString(),
  };
}

function inScope(scope: WishScope) {
  return and(eq(wish.familyId, scope.familyId), eq(wish.ownerProfileId, scope.ownerProfileId));
}

// W-2. family_id и owner_profile_id — только из scope (I-1); id и created_at задаёт БД (FR-005).
async function createWish(db: Db, scope: WishScope, input: WishInputValues): Promise<Wish> {
  const [row] = await db
    .insert(wish)
    .values({
      familyId: scope.familyId,
      ownerProfileId: scope.ownerProfileId,
      title: input.title,
      description: input.description,
      url: input.url,
      price: input.price,
      currency: input.currency,
    })
    .returning(wishColumns);

  if (!row) {
    throw new Error('wish: строка не создана');
  }

  return toWish(row);
}

// W-1, первая страница (R-3): на одну строку больше страницы — признак следующей.
// Порядок совпадает с wish_pool_idx (DESC NULLS FIRST — умолчание для DESC), поэтому без nullsLast.
async function listPage(db: Db, scope: WishScope): Promise<WishPage> {
  const rows = await db
    .select(wishColumns)
    .from(wish)
    .where(and(inScope(scope), isNull(wish.deletedAt)))
    .orderBy(desc(wish.createdAt), desc(wish.id))
    .limit(WISH_POOL_PAGE_SIZE + 1);

  const page = rows.slice(0, WISH_POOL_PAGE_SIZE);
  const last = page.at(-1);
  const nextCursor =
    rows.length > WISH_POOL_PAGE_SIZE && last
      ? encodeCursor({ createdAt: last.createdAt, id: last.id })
      : null;

  return { wishes: page.map(toWish), nextCursor };
}

// W-3. Желание вне области, удалённое или несуществующее — null; обработчик отвечает 404 (R-2).
// wishId — уже проверенный UUID (isUuid в обработчике).
async function findWish(db: Db, scope: WishScope, wishId: string): Promise<Wish | null> {
  const [row] = await db
    .select(wishColumns)
    .from(wish)
    .where(and(inScope(scope), eq(wish.id, wishId), isNull(wish.deletedAt)))
    .limit(1);

  return row ? toWish(row) : null;
}

export interface WishRepository {
  createWish(scope: WishScope, input: WishInputValues): Promise<Wish>;
  listPage(scope: WishScope): Promise<WishPage>;
  findWish(scope: WishScope, wishId: string): Promise<Wish | null>;
}

// Методы принимают WishScope первым аргументом; соединение с БД связано заранее.
export function createWishRepository(db: Db): WishRepository {
  return {
    createWish: (scope, input) => createWish(db, scope, input),
    listPage: (scope) => listPage(db, scope),
    findWish: (scope, wishId) => findWish(db, scope, wishId),
  };
}
