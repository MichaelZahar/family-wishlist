import {
  WISHLIST_WISHES_PAGE_SIZE,
  type RecipientWishlistPage,
  type SharedWish,
  type SharedWishlistPage,
} from '@family-wishlist/shared';
import { and, asc, eq, exists, gt, isNull, ne, type SQL } from 'drizzle-orm';

import type { GuestWishlistScope, RecipientScope } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import {
  event,
  profile,
  shareLink,
  wish,
  wishlist,
  wishlistItem,
  wishlistShare,
} from '../../db/schema/index.js';
import { encodePositionCursor } from '../wishlists/cursor.js';

// Страница открытого вишлиста — общая для SH-2 (получатель) и G-1 (гость)
// (specs/006-wishlist-access/research.md, R-11, R-12; S-4). Экспортируемые функции принимают только
// брендированную область authz: recipientOf(actor) вместе с wishlistId либо guestWishlist(guest).
// Условие доступа — в SQL заголовка и в SQL желаний: ошибка вызывающего роута не открывает
// вишлист вне области. Ответ — без id вишлиста, получателей, ссылки, isOpen, parseStatus,
// createdAt и данных о бронях (FR-013, FR-026, FR-040, C13).

// Условие доступа над строкой wishlist; строится только из брендированной области ниже.
// Подзапросы — через построитель: столбцы квалифицируются именем таблицы (в sql-шаблоне Drizzle
// пишет столбец без таблицы, и внутри подзапроса он указал бы на таблицу подзапроса).
type Access = { readonly familyId: string; readonly condition: SQL };

// and() с аргументами всегда даёт SQL; пустое условие сняло бы фильтр доступа — отказ, не запрос.
function accessCondition(condition: SQL | undefined): SQL {
  if (!condition) throw new Error('shared-wishlists: пустое условие доступа');

  return condition;
}

// Получатель: вишлист семьи актора с доступом профиля актора по (wishlist_id, family_id,
// recipient_profile_id) (R-2). Свой вишлист — на L-3: доступа владельцу L-12 не создаёт (D-07).
function recipientAccess(db: Db, scope: RecipientScope, wishlistId: string): Access {
  return {
    familyId: scope.familyId,
    condition: accessCondition(
      and(
        eq(wishlist.id, wishlistId),
        eq(wishlist.familyId, scope.familyId),
        ne(wishlist.ownerProfileId, scope.profileId),
        exists(
          db
            .select({ wishlistId: wishlistShare.wishlistId })
            .from(wishlistShare)
            .where(
              and(
                eq(wishlistShare.wishlistId, wishlist.id),
                eq(wishlistShare.familyId, wishlist.familyId),
                eq(wishlistShare.familyId, scope.familyId),
                eq(wishlistShare.recipientProfileId, scope.profileId),
              ),
            ),
        ),
      ),
    ),
  };
}

// Гость: вишлист активной ссылки, по которой установлен субъект (R-2, R-4).
function guestAccess(db: Db, scope: GuestWishlistScope): Access {
  return {
    familyId: scope.familyId,
    condition: accessCondition(
      and(
        eq(wishlist.id, scope.wishlistId),
        eq(wishlist.familyId, scope.familyId),
        // Второй рубеж: ссылка архивного вишлиста не действует (F9 R-13, S-4).
        eq(wishlist.status, 'active'),
        exists(
          db
            .select({ id: shareLink.id })
            .from(shareLink)
            .where(
              and(
                eq(shareLink.id, scope.shareLinkId),
                eq(shareLink.wishlistId, wishlist.id),
                eq(shareLink.familyId, wishlist.familyId),
                isNull(shareLink.revokedAt),
              ),
            ),
        ),
      ),
    ),
  };
}

type ArchivedEventColumns = {
  archivedEventTitle: string | null;
  archivedEventDate: string | null;
};

// Событие архивного вишлиста — только снимок D-44: разовое, с датой наступления (F9 R-11). Живое событие
// не показывается, даже если `event_id` остался после отката (F9 R-13).
export function archivedEvent(
  row: ArchivedEventColumns,
): NonNullable<SharedWishlistPage['wishlist']['event']> {
  // Исключает CHECK wishlist_archived_check.
  if (row.archivedEventTitle === null || row.archivedEventDate === null) {
    throw new Error('shared-wishlists: архивный вишлист без снимка события');
  }

  return { title: row.archivedEventTitle, date: row.archivedEventDate, yearly: false };
}

// Заголовок: название, текущее имя владельца (FR-032), событие вишлиста владельца той же семьи
// без id, type, createdAt (✅ Q-59, D-13); archived — только для SH-2 (F9 FR-018, FR-026). Нет доступа —
// null.
async function readHeader(
  db: Db,
  access: Access,
): Promise<RecipientWishlistPage['wishlist'] | null> {
  const [row] = await db
    .select({
      title: wishlist.title,
      ownerDisplayName: profile.displayName,
      event: { title: event.title, date: event.date, yearly: event.yearly },
      status: wishlist.status,
      archivedEventTitle: wishlist.archivedEventTitle,
      archivedEventDate: wishlist.archivedEventDate,
    })
    .from(wishlist)
    .innerJoin(
      profile,
      and(eq(profile.id, wishlist.ownerProfileId), eq(profile.familyId, wishlist.familyId)),
    )
    .leftJoin(
      event,
      and(
        eq(event.id, wishlist.eventId),
        eq(event.familyId, wishlist.familyId),
        eq(event.profileId, wishlist.ownerProfileId),
      ),
    )
    .where(access.condition)
    .limit(1);

  if (!row) return null;
  const { title, ownerDisplayName } = row;
  const archived = row.status === 'archived';

  return { title, ownerDisplayName, event: archived ? archivedEvent(row) : row.event, archived };
}

// Валюту в БД ограничивает CHECK, список — sharedWishSchema при сериализации ответа.
function toSharedWish(row: Omit<SharedWish, 'currency'> & { currency: string | null }): SharedWish {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    url: row.url,
    price: row.price,
    currency: row.currency as SharedWish['currency'],
    imageUrl: row.imageUrl,
    store: row.store,
  };
}

// Желания вишлиста в порядке position, ≤ 50; удалённые из пула не показываются (D-09, F4 R-12).
// С курсором — строки с position больше курсора; значение — параметр запроса (R-11).
async function readWishes(
  db: Db,
  access: Access,
  afterPosition: number | undefined,
): Promise<Pick<SharedWishlistPage, 'wishes' | 'nextCursor'>> {
  const rows = await db
    .select({
      id: wish.id,
      title: wish.title,
      description: wish.description,
      url: wish.url,
      price: wish.price,
      currency: wish.currency,
      imageUrl: wish.imageUrl,
      store: wish.store,
      position: wishlistItem.position,
    })
    .from(wishlistItem)
    .innerJoin(
      wishlist,
      and(eq(wishlist.id, wishlistItem.wishlistId), eq(wishlist.familyId, wishlistItem.familyId)),
    )
    .innerJoin(
      wish,
      and(
        eq(wish.id, wishlistItem.wishId),
        eq(wish.familyId, wishlistItem.familyId),
        eq(wish.ownerProfileId, wishlist.ownerProfileId),
        isNull(wish.deletedAt),
      ),
    )
    .where(
      and(
        eq(wishlistItem.familyId, access.familyId),
        access.condition,
        afterPosition === undefined ? undefined : gt(wishlistItem.position, afterPosition),
      ),
    )
    .orderBy(asc(wishlistItem.position))
    .limit(WISHLIST_WISHES_PAGE_SIZE + 1);

  const page = rows.slice(0, WISHLIST_WISHES_PAGE_SIZE);
  const last = page.at(-1);
  const nextCursor =
    rows.length > WISHLIST_WISHES_PAGE_SIZE && last ? encodePositionCursor(last.position) : null;

  return { wishes: page.map(toSharedWish), nextCursor };
}

async function readPage(
  db: Db,
  access: Access,
  afterPosition: number | undefined,
): Promise<RecipientWishlistPage | null> {
  const header = await readHeader(db, access);
  if (!header) return null;

  return { wishlist: header, ...(await readWishes(db, access, afterPosition)) };
}

// SH-2: вишлист, открытый профилю актора. Нет доступа, чужой, несуществующий — null (404).
export function recipientWishlistPage(
  db: Db,
  scope: RecipientScope,
  wishlistId: string,
  afterPosition?: number,
): Promise<RecipientWishlistPage | null> {
  return readPage(db, recipientAccess(db, scope, wishlistId), afterPosition);
}

// G-1: вишлист активной ссылки гостя. Ссылка отозвана, вишлист удалён — null (404).
// Признака архива в ответе нет (F9 FR-018).
export async function guestWishlistPage(
  db: Db,
  scope: GuestWishlistScope,
  afterPosition?: number,
): Promise<SharedWishlistPage | null> {
  const page = await readPage(db, guestAccess(db, scope), afterPosition);
  if (!page) return null;
  const { title, ownerDisplayName, event: wishlistEvent } = page.wishlist;

  return { ...page, wishlist: { title, ownerDisplayName, event: wishlistEvent } };
}
