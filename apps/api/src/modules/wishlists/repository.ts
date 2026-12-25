import {
  ARCHIVED_WISHLISTS_PAGE_SIZE,
  WISH_POOL_PAGE_SIZE,
  WISHLIST_LIMIT,
  WISHLIST_WISHES_PAGE_SIZE,
  type ArchivedWishlistsResponse,
  type Event,
  type Wishlist,
  type WishlistPoolResponse,
  type WishlistWishesResponse,
} from '@family-wishlist/shared';
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNull,
  lt,
  notExists,
  or,
  sql,
} from 'drizzle-orm';

import type { ProfileScope } from '../../authz/policy.js';
import { lockOwnerProfile } from '../../authz/selected-profile.js';
import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/lock-limits.js';
import {
  event,
  giftedWish,
  shareLink,
  wish,
  wishlist,
  wishlistItem,
  wishlistShare,
} from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';
import { archiveDay } from '../archive/day.js';
import { archiveStateColumns, assertNotArchived, currentDay } from '../archive/state.js';
import { isPastOneTime } from '../events/dates.js';
import {
  customFieldError,
  eventColumns,
  findEventForBinding,
  insertEventWithinLimit,
  toEvent,
  type EventRow,
  type EventValues,
} from '../events/repository.js';
import { lockBudget } from '../feed/lock-budget.js';
import type { FeedRecipient } from '../feed/purge.js';
import { type FeedLimits, lockShares, recordAdded, recordRemoved } from '../feed/record.js';
import { encodeCursor, type WishCursor } from '../wishes/cursor.js';
import { after as afterPoolCursor, toWish, wishColumns } from '../wishes/repository.js';
import { encodePositionCursor } from './cursor.js';

// Вишлисты (specs/003-wishlists/data-model.md; research.md, R-1, R-4, R-6, R-7, R-12, R-15).
// Каждый метод принимает ProfileScope первым аргументом и фильтрует по family_id и владельцу
// (C5, I-2). family_id и владелец новых строк — только из scope (I-1). Каждый подзапрос
// к wishlist_item фильтрует wishlist_item.family_id = scope.familyId (C5, R-6, R-15).

type Executor = Db | Tx;

export type WishlistInputValues = {
  title: string;
  eventId?: string | null | undefined;
  newEvent?: EventValues | undefined;
};

function wishlistInScope(scope: ProfileScope) {
  return and(eq(wishlist.familyId, scope.familyId), eq(wishlist.ownerProfileId, scope.profileId));
}

function wishInScope(scope: ProfileScope) {
  return and(
    eq(wish.familyId, scope.familyId),
    eq(wish.ownerProfileId, scope.profileId),
    isNull(wish.deletedAt),
  );
}

// Событие вишлиста — только событие той же области (D-13, I-4): привязка к чужому не показывается.
function eventOfWishlist(scope: ProfileScope) {
  return and(
    eq(event.id, wishlist.eventId),
    eq(event.familyId, scope.familyId),
    eq(event.profileId, scope.profileId),
  );
}

// F5 R-10, FR-007: пометка «Открыт» — есть доступ пользователю (wishlist_share_pkey) или активная
// ссылка (share_link_active_uidx). Подзапросы фильтруют family_id области (C5); получатели и ссылка
// в ответ не попадают. Подзапросы — через построитель: внешний столбец квалифицирован
// ("wishlist"."id") независимо от JOIN запроса. В sql-шаблоне списка SELECT запроса из одной
// таблицы Drizzle пишет "id" без таблицы — внутри подзапроса это id его строки (F5 US1-1).
function isOpenOf(qb: Executor, scope: ProfileScope) {
  return or(
    exists(
      qb
        .select({ wishlistId: wishlistShare.wishlistId })
        .from(wishlistShare)
        .where(
          and(
            eq(wishlistShare.wishlistId, wishlist.id),
            eq(wishlistShare.familyId, scope.familyId),
          ),
        ),
    ),
    exists(
      qb
        .select({ id: shareLink.id })
        .from(shareLink)
        .where(
          and(
            eq(shareLink.wishlistId, wishlist.id),
            isNull(shareLink.revokedAt),
            eq(shareLink.familyId, scope.familyId),
            // Ссылка архивного вишлиста не действует (F9 R-13, S-4).
            eq(wishlist.status, 'active'),
          ),
        ),
    ),
  )!.mapWith(Boolean);
}

// Поля ответа: без familyId, ownerProfileId (C13, R-17). Вложенный объект LEFT JOIN Drizzle
// возвращает null, если у вишлиста нет события области.
function wishlistColumns(qb: Executor, scope: ProfileScope) {
  return {
    id: wishlist.id,
    title: wishlist.title,
    createdAt: wishlist.createdAt,
    isOpen: isOpenOf(qb, scope),
    status: wishlist.status,
    archiveOn: wishlist.archiveOn,
    archivedEventTitle: wishlist.archivedEventTitle,
    archivedEventDate: wishlist.archivedEventDate,
    event: eventColumns,
  };
}

type WishlistRow = {
  id: string;
  title: string;
  createdAt: Date;
  isOpen: boolean;
  status: 'active' | 'archived';
  archiveOn: string | null;
  archivedEventTitle: string | null;
  archivedEventDate: string | null;
  event: EventRow | null;
};

// Снимок события (F9 FR-009, D-44): задан у архивного, и только у него.
function archiveOf(row: WishlistRow): Wishlist['archive'] {
  if (row.status !== 'archived') return null;
  // Исключает CHECK wishlist_archived_check.
  if (row.archivedEventTitle === null || row.archivedEventDate === null) {
    throw new Error('wishlists: архивный вишлист без снимка события');
  }

  return { eventTitle: row.archivedEventTitle, eventDate: row.archivedEventDate };
}

// archivesOn — только у активного вишлиста с событием (F9 FR-006, FR-007).
function toWishlist(row: WishlistRow): Wishlist {
  const activeEvent = row.status === 'active' ? row.event : null;

  return {
    id: row.id,
    title: row.title,
    event: activeEvent ? toEvent(activeEvent) : null,
    createdAt: row.createdAt.toISOString(),
    isOpen: row.isOpen,
    archivesOn: activeEvent ? row.archiveOn : null,
    archive: archiveOf(row),
  };
}

// L-1 (R-4): активные вишлисты области (F9 FR-026), ≤ 50 по D-15; createdAt по убыванию, при равенстве — id.
async function listWishlists(db: Db, scope: ProfileScope): Promise<Wishlist[]> {
  const rows = await db
    .select(wishlistColumns(db, scope))
    .from(wishlist)
    .leftJoin(event, eventOfWishlist(scope))
    .where(and(wishlistInScope(scope), eq(wishlist.status, 'active')))
    .orderBy(desc(wishlist.createdAt), desc(wishlist.id))
    .limit(WISHLIST_LIMIT);

  return rows.map(toWishlist);
}

// L-17 (specs/011-gift-history/research.md, R-11): архив области, день архива по убыванию, при равенстве — id.
// Курсор — формат W-1, день архива в нём — полночь UTC. На одну строку больше страницы — признак следующей.
async function listArchived(
  db: Db,
  scope: ProfileScope,
  after: WishCursor | undefined,
): Promise<ArchivedWishlistsResponse> {
  const afterDay = after?.createdAt.toISOString().slice(0, 10);

  const rows = await db
    .select(wishlistColumns(db, scope))
    .from(wishlist)
    .leftJoin(event, eventOfWishlist(scope))
    .where(
      and(
        wishlistInScope(scope),
        eq(wishlist.status, 'archived'),
        after && afterDay !== undefined
          ? or(
              lt(wishlist.archiveOn, afterDay),
              and(eq(wishlist.archiveOn, afterDay), lt(wishlist.id, after.id)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(wishlist.archiveOn), desc(wishlist.id))
    .limit(ARCHIVED_WISHLISTS_PAGE_SIZE + 1);

  const page = rows.slice(0, ARCHIVED_WISHLISTS_PAGE_SIZE);
  const last = page.at(-1);
  const hasMore = rows.length > ARCHIVED_WISHLISTS_PAGE_SIZE;

  return {
    wishlists: page.map(toWishlist),
    // `archive_on` у архивного задан всегда: CHECK wishlist_archived_check.
    nextCursor:
      hasMore && last && last.archiveOn !== null
        ? encodeCursor({ createdAt: new Date(`${last.archiveOn}T00:00:00.000Z`), id: last.id })
        : null,
  };
}

// L-3. Вне области или несуществующий — null; обработчик отвечает 404 (R-2).
async function findWishlist(
  db: Db,
  scope: ProfileScope,
  wishlistId: string,
): Promise<Wishlist | null> {
  const [row] = await db
    .select(wishlistColumns(db, scope))
    .from(wishlist)
    .leftJoin(event, eventOfWishlist(scope))
    .where(and(wishlistInScope(scope), eq(wishlist.id, wishlistId)))
    .limit(1);

  return row ? toWishlist(row) : null;
}

// Событие вишлиста из тела L-2, L-4 (R-10, R-13), одна транзакция с записью вишлиста:
// - eventId — событие области (иначе 404, D-13); разовое с датой раньше «сегодня» — 400 { eventId },
//   кроме текущей привязки вишлиста (D-18, FR-047);
// - newEvent — разовое с прошедшей датой — 400 { newEvent.date } (D-16); создаётся под блокировкой
//   профиля (её берёт вызывающий) с лимитом 50 (D-17, R-7);
// - ни того ни другого — без события (полная замена, FR-036).
// Возвращает id события для wishlist.event_id. Проверка лимита событий — в insertEventWithinLimit,
// после остальных проверок: порядок 404 → 400 → 409 (R-2).
type EventBinding =
  { kind: 'none' } | { kind: 'existing'; eventId: string } | { kind: 'new'; input: EventValues };

function eventBinding(input: WishlistInputValues): EventBinding {
  if (input.newEvent !== undefined) return { kind: 'new', input: input.newEvent };
  if (input.eventId != null) return { kind: 'existing', eventId: input.eventId };

  return { kind: 'none' };
}

// Событие из тела блокируется FOR KEY SHARE до строки вишлиста: порядок блокировок
// профиль → событие → вишлист един с EV-5 (DELETE события, затем SET NULL у вишлистов) — без цикла
// ожидания (S-5). Вне области — 404.
async function lockBoundEvent(tx: Tx, scope: ProfileScope, eventId: string): Promise<Event> {
  const found = await findEventForBinding(tx, scope, eventId);
  if (!found) throw new AppError('NOT_FOUND');

  return found;
}

// D-18, FR-047: прошедшее разовое событие — 400 { eventId }, кроме текущей привязки вишлиста.
function checkEventDate(found: Event, currentEventId: string | null): void {
  if (found.id !== currentEventId && isPastOneTime(found, new Date())) {
    throw customFieldError('eventId');
  }
}

// Состояние вишлиста сразу после блокировки владельца: пока она действует, `status`, событие и день
// архива не меняются (F9 R-5). В архиве или просрочен — 409 WISHLIST_ARCHIVED до поиска желаний и событий:
// ответ от них не зависит (F9 R-10, FR-024). Вне области — false.
async function checkNotArchived(
  tx: Tx,
  scope: ProfileScope,
  wishlistId: string,
  today: string,
): Promise<boolean> {
  const [row] = await tx
    .select(archiveStateColumns)
    .from(wishlist)
    .where(and(wishlistInScope(scope), eq(wishlist.id, wishlistId)))
    .limit(1);
  if (!row) return false;
  assertNotArchived(row, today);

  return true;
}

async function readWishlist(tx: Tx, scope: ProfileScope, wishlistId: string): Promise<Wishlist> {
  const [row] = await tx
    .select(wishlistColumns(tx, scope))
    .from(wishlist)
    .leftJoin(event, eventOfWishlist(scope))
    .where(and(wishlistInScope(scope), eq(wishlist.id, wishlistId)))
    .limit(1);
  if (!row) throw new Error('wishlist: строка не найдена после записи');

  return toWishlist(row);
}

// L-2 (R-7, R-10): блокировка строки профиля владельца упорядочивает одновременные создания вишлистов
// и событий одного профиля; управляющий сверяется под ней, ожидание — в пределе операции (F9 R-5). Порядок отказов: событие вне области — 404, прошедшая
// дата — 400, 50 активных вишлистов (F9 FR-011) — 409 WISHLIST_LIMIT_REACHED, 50 событий при newEvent — 409 EVENT_LIMIT_REACHED.
// Отказ — ничего не создано. «Сегодня» — после блокировки: из него и проверка даты, и начало отсчёта до
// архива (F9 R-6, FR-003).
async function createWishlist(
  db: Db,
  feedLimits: FeedLimits,
  scope: ProfileScope,
  input: WishlistInputValues,
): Promise<Wishlist> {
  const binding = eventBinding(input);

  return db.transaction(async (tx) => {
    const budget = lockBudget(tx, { budgetMs: feedLimits.lockBudgetMs });
    await budget.beforeLock();
    await lockOwnerProfile(tx, scope, 'no key update');

    let bound: Event | null = null;
    if (binding.kind === 'existing') {
      await budget.beforeLock();
      bound = await lockBoundEvent(tx, scope, binding.eventId);
    }
    await budget.restore();
    if (bound) checkEventDate(bound, null);
    if (binding.kind === 'new' && isPastOneTime(binding.input, new Date())) {
      throw customFieldError('newEvent.date');
    }

    const [counted] = await tx
      .select({ total: count() })
      .from(wishlist)
      .where(and(wishlistInScope(scope), eq(wishlist.status, 'active')));
    if ((counted?.total ?? 0) >= WISHLIST_LIMIT) throw new AppError('WISHLIST_LIMIT_REACHED');

    if (binding.kind === 'new') bound = await insertEventWithinLimit(tx, scope, binding.input);
    const today = currentDay();

    const [row] = await tx
      .insert(wishlist)
      .values({
        familyId: scope.familyId,
        ownerProfileId: scope.profileId,
        title: input.title,
        eventId: bound?.id ?? null,
        countFrom: today,
        archiveOn: bound && archiveDay(bound, today),
      })
      .returning({ id: wishlist.id });
    if (!row) throw new Error('wishlist: строка не создана');

    return readWishlist(tx, scope, row.id);
  });
}

async function wishlistExists(db: Db, scope: ProfileScope, wishlistId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: wishlist.id })
    .from(wishlist)
    .where(and(wishlistInScope(scope), eq(wishlist.id, wishlistId)))
    .limit(1);

  return row !== undefined;
}

// L-6 (R-5, R-12): страница желаний вишлиста по position; удалённые из пула не показываются.
// С курсором — строки с position больше курсора; значение — параметр запроса. На одну строку
// больше страницы — признак следующей. Вишлист вне области — null.
async function listWishes(
  db: Db,
  scope: ProfileScope,
  wishlistId: string,
  afterPosition?: number,
): Promise<WishlistWishesResponse | null> {
  if (!(await wishlistExists(db, scope, wishlistId))) return null;

  const rows = await db
    .select({ ...wishColumns, position: wishlistItem.position })
    .from(wishlistItem)
    .innerJoin(wish, and(eq(wish.id, wishlistItem.wishId), wishInScope(scope)))
    .where(
      and(
        eq(wishlistItem.wishlistId, wishlistId),
        eq(wishlistItem.familyId, scope.familyId),
        afterPosition === undefined ? undefined : gt(wishlistItem.position, afterPosition),
      ),
    )
    .orderBy(asc(wishlistItem.position))
    .limit(WISHLIST_WISHES_PAGE_SIZE + 1);

  const page = rows.slice(0, WISHLIST_WISHES_PAGE_SIZE);
  const last = page.at(-1);
  const nextCursor =
    rows.length > WISHLIST_WISHES_PAGE_SIZE && last ? encodePositionCursor(last.position) : null;

  return { wishes: page.map(toWish), nextCursor };
}

// L-7 (R-6), одна транзакция; F14 R-3 — вместе с записью «добавлено». Сначала строка владельца
// FOR SHARE: L-12 и CH-4 ждут, управление снято — `404`. Затем:
// 1. блокировка строки вишлиста — одновременные L-7 одного вишлиста не получат один max(position);
//    в архиве или просрочен — 409 WISHLIST_ARCHIVED (F9 R-10);
// 2. все wishIds — неудалённые желания области, иначе 404 и вишлист не меняется (D-02, AC-12);
//    FOR SHARE по id: W-5 и L-8 того же желания выполняются до или после;
//    подаренное среди новых — 409 WISH_GIFTED (F9 FR-020);
// 3. уже входящие пропускаются (FR-012);
// 4. новые — после max(position) в порядке пула (FR-014). max(position) — по всем строкам
//    вишлиста области, включая строки удалённых желаний (R-12). `added_on` — «сегодня» после блокировок,
//    а не начало транзакции (F9 R-6).
// Возвращает получателей, которым добавлены строки ленты (F14 R-11); вишлиста нет в области — null.
async function addWishes(
  db: Db,
  feedLimits: FeedLimits,
  scope: ProfileScope,
  wishlistId: string,
  wishIds: readonly string[],
): Promise<FeedRecipient[] | null> {
  const ids = [...new Set(wishIds)];

  return db.transaction(async (tx) => {
    const budget = lockBudget(tx, { budgetMs: feedLimits.lockBudgetMs });
    await budget.beforeLock();
    await lockOwnerProfile(tx, scope, 'share');

    await budget.beforeLock();
    const [locked] = await tx
      .select({ id: wishlist.id, ...archiveStateColumns })
      .from(wishlist)
      .where(and(wishlistInScope(scope), eq(wishlist.id, wishlistId)))
      .for('no key update');
    if (!locked) return null;
    const today = currentDay();
    assertNotArchived(locked, today);

    await budget.beforeLock();
    const found = await tx
      .select({ id: wish.id })
      .from(wish)
      .where(and(wishInScope(scope), inArray(wish.id, ids)))
      .orderBy(asc(wish.id))
      .for('share');
    if (found.length < ids.length) throw new AppError('NOT_FOUND');
    if (await hasNewGifted(tx, scope, locked.id, ids)) throw new AppError('WISH_GIFTED');

    // Значения — только параметры запроса; family_id и владелец — из scope (I-1).
    const { rows } = await tx.execute<{ wish_id: string; position: number }>(sql`
      INSERT INTO ${wishlistItem} (wishlist_id, wish_id, family_id, added_on, position)
      SELECT ${wishlistId}::uuid, ${wish.id}, ${scope.familyId}::uuid, ${today}::date,
        (SELECT COALESCE(MAX(wi.position), 0) FROM ${wishlistItem} AS wi
          WHERE wi.wishlist_id = ${wishlistId}::uuid AND wi.family_id = ${scope.familyId}::uuid)
        + row_number() OVER (ORDER BY ${wish.createdAt} DESC, ${wish.id} DESC)
      FROM ${wish}
      WHERE ${and(wishInScope(scope), inArray(wish.id, ids))}
        AND NOT EXISTS (
          SELECT 1 FROM ${wishlistItem} AS wi
          WHERE wi.wishlist_id = ${wishlistId}::uuid
            AND wi.wish_id = ${wish.id}
            AND wi.family_id = ${scope.familyId}::uuid
        )
      RETURNING wish_id, position
    `);

    return recordAdded(
      { tx, budget, scope, limits: feedLimits },
      locked.id,
      rows.map((row) => ({ wishId: row.wish_id, position: row.position })),
    );
  });
}

// F9 FR-020: среди желаний, которых в вишлисте ещё нет, есть подаренное. Источник — `gifted_wish`: активных
// броней в нём нет, ответ о них не говорит (C13); брони не блокируются.
async function hasNewGifted(
  tx: Tx,
  scope: ProfileScope,
  wishlistId: string,
  wishIds: readonly string[],
): Promise<boolean> {
  const [row] = await tx
    .select({ wishId: giftedWish.wishId })
    .from(giftedWish)
    .where(
      and(
        eq(giftedWish.familyId, scope.familyId),
        inArray(giftedWish.wishId, [...wishIds]),
        notExists(
          tx
            .select({ wishId: wishlistItem.wishId })
            .from(wishlistItem)
            .where(
              and(
                eq(wishlistItem.wishlistId, wishlistId),
                eq(wishlistItem.wishId, giftedWish.wishId),
                eq(wishlistItem.familyId, scope.familyId),
              ),
            ),
        ),
      ),
    )
    .limit(1);

  return row !== undefined;
}

// L-9 (R-15): страница пула W-1 F2 с отметкой «уже в вишлисте»; курсор и порядок — F2.
// Курсор только сужает выборку, область остаётся в WHERE. Вишлист вне области — null.
async function poolPage(
  db: Db,
  scope: ProfileScope,
  wishlistId: string,
  cursor?: WishCursor,
): Promise<WishlistPoolResponse | null> {
  if (!(await wishlistExists(db, scope, wishlistId))) return null;

  const rows = await db
    .select({
      ...wishColumns,
      // Подзапрос через построитель: столбец желания — "wish"."id" (F4 R-15, F5 US1-2).
      inWishlist: exists(
        db
          .select({ wishId: wishlistItem.wishId })
          .from(wishlistItem)
          .where(
            and(
              eq(wishlistItem.wishlistId, wishlistId),
              eq(wishlistItem.wishId, wish.id),
              eq(wishlistItem.familyId, scope.familyId),
            ),
          ),
      ).mapWith(Boolean),
    })
    .from(wish)
    .where(and(wishInScope(scope), cursor ? afterPoolCursor(cursor) : undefined))
    .orderBy(desc(wish.createdAt), desc(wish.id))
    .limit(WISH_POOL_PAGE_SIZE + 1);

  const page = rows.slice(0, WISH_POOL_PAGE_SIZE);
  const last = page.at(-1);
  const nextCursor =
    rows.length > WISH_POOL_PAGE_SIZE && last
      ? encodeCursor({ createdAt: last.createdAt, id: last.id })
      : null;

  return {
    wishes: page.map((row) => ({ ...toWish(row), inWishlist: row.inWishlist })),
    nextCursor,
  };
}

// L-4 (FR-022, FR-023, FR-036, R-10): полная замена названия и события; created_at не меняется.
// Блокировки (F9 R-5) — профиль владельца (NO KEY UPDATE: L-4 и EV-4 исключают друг друга) → событие из eventId (KEY SHARE) → строка вишлиста,
// как в L-2 и EV-5 (S-5). Архивный и просроченный вишлист — 409 сразу после блокировки владельца (F9 R-10).
// Другое событие — отсчёт до архива заново от «сегодня», прежнее — без изменений (F9 FR-003).
// Новое событие вставляется после блокировки вишлиста: строки ещё нет,
// ждать её никто не может. Порядок отказов: событие или вишлист вне области — 404 (один ответ),
// прошедшая дата — 400, 50 событий — 409.
// Вишлист вне области — null.
async function updateWishlist(
  db: Db,
  feedLimits: FeedLimits,
  scope: ProfileScope,
  wishlistId: string,
  input: WishlistInputValues,
): Promise<Wishlist | null> {
  const binding = eventBinding(input);

  return db.transaction(async (tx) => {
    const budget = lockBudget(tx, { budgetMs: feedLimits.lockBudgetMs });
    await budget.beforeLock();
    await lockOwnerProfile(tx, scope, 'no key update');
    const today = currentDay();
    if (!(await checkNotArchived(tx, scope, wishlistId, today))) return null;

    let bound: Event | null = null;
    if (binding.kind === 'existing') {
      await budget.beforeLock();
      bound = await lockBoundEvent(tx, scope, binding.eventId);
    }

    await budget.beforeLock();
    const [current] = await tx
      .select({ id: wishlist.id, eventId: wishlist.eventId })
      .from(wishlist)
      .where(and(wishlistInScope(scope), eq(wishlist.id, wishlistId)))
      .for('no key update');
    await budget.restore();
    if (!current) return null;

    if (bound) {
      checkEventDate(bound, current.eventId);
    } else if (binding.kind === 'new') {
      if (isPastOneTime(binding.input, new Date())) throw customFieldError('newEvent.date');
      bound = await insertEventWithinLimit(tx, scope, binding.input);
    }

    const count =
      bound === null
        ? { archiveOn: null }
        : bound.id === current.eventId
          ? {}
          : { countFrom: today, archiveOn: archiveDay(bound, today) };
    await tx
      .update(wishlist)
      .set({ title: input.title, eventId: bound?.id ?? null, ...count })
      .where(and(wishlistInScope(scope), eq(wishlist.id, current.id)));

    return readWishlist(tx, scope, current.id);
  });
}

// L-5 (R-11): удаление в области; состав удаляет ON DELETE CASCADE, желания не меняются.
// Вишлист вне области — false. F14 R-3, QR-1, одна транзакция, порядок — как в L-7: строка владельца
// FOR SHARE — CH-4 ждёт L-5 либо L-5 ждёт CH-4, управление снято — `404`; строка вишлиста FOR UPDATE —
// её держат W-4, W-5, L-7, L-8. Предел на обе блокировки один, истёк — 500, вишлист не удалён.
// Затем DELETE: на каскад предел не действует.
async function deleteWishlist(
  db: Db,
  feedLimits: FeedLimits,
  scope: ProfileScope,
  wishlistId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const target = and(wishlistInScope(scope), eq(wishlist.id, wishlistId));
    const budget = lockBudget(tx, { budgetMs: feedLimits.lockBudgetMs });
    await budget.beforeLock();
    await lockOwnerProfile(tx, scope, 'share');

    await budget.beforeLock();
    const [locked] = await tx
      .select({ id: wishlist.id })
      .from(wishlist)
      .where(target)
      .for('update');
    await budget.restore();
    if (!locked) return false;

    await tx.delete(wishlist).where(target);

    return true;
  });
}

// L-8 (FR-016, R-12). Строка состава удаляется, только если вишлист в области, желание — неудалённое
// желание области и строка — той же семьи (C5). Иначе — null. Строка wish не меняется. Результат —
// получатели, которым добавлены строки ленты (F14 R-11).
// F14 R-3, одна транзакция: владелец FOR SHARE → состояние архива (409, F9 R-10) → желание FOR NO KEY UPDATE → вишлист и получатели
// (lockShares) → строка состава FOR UPDATE → фиксация названия → DELETE → «больше нет».
async function removeWish(
  db: Db,
  feedLimits: FeedLimits,
  scope: ProfileScope,
  wishlistId: string,
  wishId: string,
): Promise<FeedRecipient[] | null> {
  return db.transaction(async (tx) => {
    const budget = lockBudget(tx, { budgetMs: feedLimits.lockBudgetMs });
    await budget.beforeLock();
    await lockOwnerProfile(tx, scope, 'share');
    if (!(await checkNotArchived(tx, scope, wishlistId, currentDay()))) return null;

    await budget.beforeLock();
    const [found] = await tx
      .select({ id: wish.id, title: wish.title })
      .from(wish)
      .where(and(wishInScope(scope), eq(wish.id, wishId)))
      .for('no key update');
    if (!found) return null;

    const context = { tx, budget, scope, limits: feedLimits };
    const locked = await lockShares(context, [wishlistId]);
    if (locked.wishlistIds.length === 0) return null;

    const inWishlist = and(
      eq(wishlistItem.wishlistId, wishlistId),
      eq(wishlistItem.wishId, found.id),
      eq(wishlistItem.familyId, scope.familyId),
    );
    await budget.beforeLock();
    const [item] = await tx
      .select({ wishId: wishlistItem.wishId })
      .from(wishlistItem)
      .where(inWishlist)
      .for('update');
    if (!item) return null;

    return recordRemoved(context, found, locked, async () => {
      await tx.delete(wishlistItem).where(inWishlist);
    });
  });
}

// L-10 (R-12, R-14): активные вишлисты области (F9 FR-020), в которые входит желание. Желание вне области или
// удалённое — null; обработчик отвечает 404. Порядок не задан.
async function wishlistIdsOfWish(
  db: Db,
  scope: ProfileScope,
  wishId: string,
): Promise<string[] | null> {
  const [found] = await db
    .select({ id: wish.id })
    .from(wish)
    .where(and(wishInScope(scope), eq(wish.id, wishId)))
    .limit(1);
  if (!found) return null;

  const rows = await db
    .select({ id: wishlist.id })
    .from(wishlistItem)
    .innerJoin(wishlist, and(eq(wishlist.id, wishlistItem.wishlistId), wishlistInScope(scope)))
    .where(
      and(
        eq(wishlistItem.wishId, found.id),
        eq(wishlistItem.familyId, scope.familyId),
        eq(wishlist.status, 'active'),
      ),
    )
    .limit(WISHLIST_LIMIT);

  return rows.map((row) => row.id);
}

export interface WishlistRepository {
  listWishlists(scope: ProfileScope): Promise<Wishlist[]>;
  listArchived(scope: ProfileScope, after?: WishCursor): Promise<ArchivedWishlistsResponse>;
  createWishlist(scope: ProfileScope, input: WishlistInputValues): Promise<Wishlist>;
  findWishlist(scope: ProfileScope, wishlistId: string): Promise<Wishlist | null>;
  updateWishlist(
    scope: ProfileScope,
    wishlistId: string,
    input: WishlistInputValues,
  ): Promise<Wishlist | null>;
  deleteWishlist(scope: ProfileScope, wishlistId: string): Promise<boolean>;
  listWishes(
    scope: ProfileScope,
    wishlistId: string,
    afterPosition?: number,
  ): Promise<WishlistWishesResponse | null>;
  addWishes(
    scope: ProfileScope,
    wishlistId: string,
    wishIds: readonly string[],
  ): Promise<FeedRecipient[] | null>;
  removeWish(
    scope: ProfileScope,
    wishlistId: string,
    wishId: string,
  ): Promise<FeedRecipient[] | null>;
  wishlistIdsOfWish(scope: ProfileScope, wishId: string): Promise<string[] | null>;
  poolPage(
    scope: ProfileScope,
    wishlistId: string,
    cursor?: WishCursor,
  ): Promise<WishlistPoolResponse | null>;
}

// Методы принимают ProfileScope первым аргументом; соединение с БД связано заранее.
export function createWishlistRepository(db: Db, feedLimits: FeedLimits = {}): WishlistRepository {
  return {
    listWishlists: (scope) => listWishlists(db, scope),
    listArchived: (scope, after) => listArchived(db, scope, after),
    createWishlist: (scope, input) => createWishlist(db, feedLimits, scope, input),
    findWishlist: (scope, wishlistId) => findWishlist(db, scope, wishlistId),
    updateWishlist: (scope, wishlistId, input) =>
      updateWishlist(db, feedLimits, scope, wishlistId, input),
    deleteWishlist: (scope, wishlistId) => deleteWishlist(db, feedLimits, scope, wishlistId),
    listWishes: (scope, wishlistId, afterPosition) =>
      listWishes(db, scope, wishlistId, afterPosition),
    addWishes: (scope, wishlistId, wishIds) =>
      addWishes(db, feedLimits, scope, wishlistId, wishIds),
    removeWish: (scope, wishlistId, wishId) =>
      removeWish(db, feedLimits, scope, wishlistId, wishId),
    wishlistIdsOfWish: (scope, wishId) => wishlistIdsOfWish(db, scope, wishId),
    poolPage: (scope, wishlistId, cursor) => poolPage(db, scope, wishlistId, cursor),
  };
}
