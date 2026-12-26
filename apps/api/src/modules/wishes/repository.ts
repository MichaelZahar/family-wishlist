import {
  WISH_FIELDS,
  WISH_POOL_PAGE_SIZE,
  type Wish,
  type wishInputSchema,
} from '@family-wishlist/shared';
import { and, desc, eq, exists, isNull, sql, type SQL } from 'drizzle-orm';
import { QueryBuilder } from 'drizzle-orm/pg-core';
import type { z } from 'zod';

import type { WishScope } from '../../authz/policy.js';
import { lockOwnerProfile } from '../../authz/selected-profile.js';
import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/lock-limits.js';
import { giftedWish, wish } from '../../db/schema/index.js';
import type { FeedRecipient } from '../feed/purge.js';
import { type LockBudget, lockBudget } from '../feed/lock-budget.js';
import {
  type FeedLimits,
  lockShares,
  recordRemoved,
  recordUpdated,
  wishlistIdsWith,
} from '../feed/record.js';
import { encodeCursor, type WishCursor } from './cursor.js';

// Желания пула (specs/002-wish-pool/data-model.md, «wish»; I-1, I-3). Каждый метод принимает
// WishScope первым аргументом и фильтрует по family_id и owner_profile_id (C5, I-2): область
// задаёт только authz (poolScope, R-1; F8 R-3). Сеть не используется: по url и imageUrl желания запросов нет
// (FR-003; F3 I-7).

export type WishInputValues = z.output<typeof wishInputSchema>;

export interface WishPage {
  wishes: Wish[];
  nextCursor: string | null;
}

// Результат W-4: желание и получатели, которым правка добавила строки ленты (F14 R-11).
export interface UpdatedWish {
  wish: Wish;
  recipients: FeedRecipient[];
}

// «Подарено» (F9 FR-016, R-8): только по gifted_wish, таблицу reservation запросы владельца не читают
// (I-5, C13). Подзапрос — через построитель: столбец желания квалифицирован и в RETURNING (P-20).
const isGifted = exists(
  new QueryBuilder()
    .select({ wishId: giftedWish.wishId })
    .from(giftedWish)
    .where(and(eq(giftedWish.wishId, wish.id), eq(giftedWish.familyId, wish.familyId))),
).mapWith(Boolean);

// Поля ответа: без familyId, ownerProfileId, deletedAt (C13, R-13). Используются и вишлистами (F4).
export const wishColumns = {
  id: wish.id,
  title: wish.title,
  description: wish.description,
  url: wish.url,
  price: wish.price,
  currency: wish.currency,
  imageUrl: wish.imageUrl,
  store: wish.store,
  parseStatus: wish.parseStatus,
  createdAt: wish.createdAt,
  gifted: isGifted,
};

export type WishRow = {
  id: string;
  title: string;
  description: string | null;
  url: string | null;
  price: string | null;
  currency: string | null;
  imageUrl: string | null;
  store: string | null;
  parseStatus: string;
  createdAt: Date;
  gifted: boolean;
};

// numeric(11, 2) приходит строкой с двумя знаками (R-5); createdAt — ISO с миллисекундами (R-4).
// Валюту и parse_status в БД ограничивает CHECK, список — wishSchema при сериализации ответа.
export function toWish(row: WishRow): Wish {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    url: row.url,
    price: row.price,
    currency: row.currency as Wish['currency'],
    imageUrl: row.imageUrl,
    store: row.store,
    parseStatus: row.parseStatus as Wish['parseStatus'],
    createdAt: row.createdAt.toISOString(),
    gifted: row.gifted,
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
      imageUrl: input.imageUrl,
      store: input.store,
      parseStatus: input.parseStatus,
    })
    .returning(wishColumns);

  if (!row) {
    throw new Error('wish: строка не создана');
  }

  return toWish(row);
}

// Строки строго после курсора в порядке пула (R-3, FR-017). Значения курсора — только параметры
// запроса (S-3). Курсор хранит created_at с точностью до миллисекунды, как timestamptz(3) (R-4):
// сравнение точное, явное приведение типа исключает разбор параметра как text.
// Тот же порядок — L-9 F4 (specs/003-wishlists/research.md, R-15).
export function after(cursor: WishCursor): SQL {
  return sql`(${wish.createdAt}, ${wish.id}) < (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id}::uuid)`;
}

// W-1 (R-3): на одну строку больше страницы — признак следующей. Курсор только сужает выборку:
// область и deleted_at IS NULL остаются в WHERE (S-3). Курсор от чужого пула сдвигает лишь позицию.
// Порядок совпадает с wish_pool_idx (DESC NULLS FIRST — умолчание для DESC), поэтому без nullsLast.
async function listPage(db: Db, scope: WishScope, cursor?: WishCursor): Promise<WishPage> {
  const rows = await db
    .select(wishColumns)
    .from(wish)
    .where(and(inScope(scope), isNull(wish.deletedAt), cursor ? after(cursor) : undefined))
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

// Первые блокировки W-4 и W-5 (F14 R-3): владелец FOR SHARE, затем желание FOR NO KEY UPDATE.
// Управление ребёнком снято, пока запрос ждал, — `404` из lockOwnerProfile. Желание вне области,
// удалённое или несуществующее — null. Поля — после ожидания: с ними сравнивается правка (R-6).
async function lockWish(
  tx: Tx,
  budget: LockBudget,
  scope: WishScope,
  wishId: string,
): Promise<WishRow | null> {
  await budget.beforeLock();
  await lockOwnerProfile(tx, scope, 'share');

  await budget.beforeLock();
  const [row] = await tx
    .select(wishColumns)
    .from(wish)
    .where(and(inScope(scope), eq(wish.id, wishId), isNull(wish.deletedAt)))
    .for('no key update');

  return row ?? null;
}

// W-4. Полная замена полей (R-10): отсутствующие необязательные поля уже null после схемы,
// parseStatus — значение схемы (F3 R-18). Вне области, удалённое или несуществующее — null
// (R-2, FR-024); created_at не меняется (FR-021, I-4).
// F14 R-3: одна транзакция с записью ленты — ошибка ленты откатывает правку. Сравниваются строки
// БД до и после UPDATE (R-6): сохранение без изменений ленту не трогает.
async function updateWish(
  db: Db,
  feedLimits: FeedLimits,
  scope: WishScope,
  wishId: string,
  input: WishInputValues,
): Promise<UpdatedWish | null> {
  return db.transaction(async (tx) => {
    const budget = lockBudget(tx, { budgetMs: feedLimits.lockBudgetMs });
    const before = await lockWish(tx, budget, scope, wishId);
    if (!before) return null;

    const [after] = await tx
      .update(wish)
      .set({
        title: input.title,
        description: input.description,
        url: input.url,
        price: input.price,
        currency: input.currency,
        imageUrl: input.imageUrl,
        store: input.store,
        parseStatus: input.parseStatus,
      })
      .where(and(inScope(scope), eq(wish.id, before.id)))
      .returning(wishColumns);
    if (!after) throw new Error('wish: строка под блокировкой не обновлена');

    const changed = WISH_FIELDS.filter((field) => before[field] !== after[field]);
    const recipients =
      changed.length > 0
        ? await recordUpdated({ tx, budget, scope, limits: feedLimits }, after.id, changed)
        : [];

    return { wish: toWish(after), recipients };
  });
}

// W-5. Мягкое удаление (D-09, R-11): строка остаётся с deleted_at. Повторное удаление не находит
// строку и не меняет deleted_at — null, обработчик отвечает 404 (FR-024). F14 R-3: одна транзакция
// с записью «больше нет» по всем вишлистам желания; результат — получатели, которым она добавлена.
async function deleteWish(
  db: Db,
  feedLimits: FeedLimits,
  scope: WishScope,
  wishId: string,
): Promise<FeedRecipient[] | null> {
  return db.transaction(async (tx) => {
    const budget = lockBudget(tx, { budgetMs: feedLimits.lockBudgetMs });
    const found = await lockWish(tx, budget, scope, wishId);
    if (!found) return null;

    const context = { tx, budget, scope, limits: feedLimits };
    const locked = await lockShares(context, await wishlistIdsWith(tx, scope, found.id));
    return recordRemoved(context, found, locked, async () => {
      await tx
        .update(wish)
        .set({ deletedAt: sql`now()` })
        .where(and(inScope(scope), eq(wish.id, found.id)));
    });
  });
}

export interface WishRepository {
  createWish(scope: WishScope, input: WishInputValues): Promise<Wish>;
  listPage(scope: WishScope, after?: WishCursor): Promise<WishPage>;
  findWish(scope: WishScope, wishId: string): Promise<Wish | null>;
  updateWish(scope: WishScope, wishId: string, input: WishInputValues): Promise<UpdatedWish | null>;
  deleteWish(scope: WishScope, wishId: string): Promise<FeedRecipient[] | null>;
}

// Методы принимают WishScope первым аргументом; соединение с БД связано заранее.
export function createWishRepository(db: Db, feedLimits: FeedLimits = {}): WishRepository {
  return {
    createWish: (scope, input) => createWish(db, scope, input),
    listPage: (scope, after) => listPage(db, scope, after),
    findWish: (scope, wishId) => findWish(db, scope, wishId),
    updateWish: (scope, wishId, input) => updateWish(db, feedLimits, scope, wishId, input),
    deleteWish: (scope, wishId) => deleteWish(db, feedLimits, scope, wishId),
  };
}
