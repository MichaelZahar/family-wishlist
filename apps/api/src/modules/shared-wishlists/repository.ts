import { SHARED_WISHLISTS_PAGE_SIZE, type SharedWishlistsResponse } from '@family-wishlist/shared';
import { and, desc, eq, lt, ne, or, type SQL } from 'drizzle-orm';

import type { RecipientScope } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { event, profile, wishlist, wishlistShare } from '../../db/schema/index.js';
import { encodeCursor, type WishCursor } from '../wishes/cursor.js';
import { archivedEvent } from './page.js';

// «Открытые мне» (specs/006-wishlist-access/research.md, R-2, R-11, R-12). Метод принимает
// RecipientScope первым аргументом: строки wishlist_share профиля актора в его семье; вишлист —
// join по (wishlist_id, family_id) (C5, I-1). Фильтров доступа вне репозитория нет.

// SH-1 (FR-008, FR-009, ✅ Q-58; F9 FR-026): активные вишлисты, открытые профилю актора, в порядке открытия
// по убыванию, при равенстве wishlist_id по убыванию; ≤ 50. Имя владельца — текущее (FR-032).
// Событие — только событие владельца вишлиста той же семьи (D-13). На одну строку больше
// страницы — признак следующей.
//
// Курсор — формат W-1 F2 (R-11): `(created_at, wishlist_id)` последней строки страницы.
// Следующая страница — `(created_at, wishlist_id) < (курсор)`; значения — параметры запроса.
// Условие — из сравнений построителя, без sql-шаблона: `created_at` есть и в wishlist, profile,
// event, построитель квалифицирует столбец таблицей. Открытие после курсора получает created_at
// больше курсора и на следующих страницах не появляется; отзыв удаляет строку (FR-036).
function afterCursor(cursor: WishCursor): SQL | undefined {
  return or(
    lt(wishlistShare.createdAt, cursor.createdAt),
    and(eq(wishlistShare.createdAt, cursor.createdAt), lt(wishlistShare.wishlistId, cursor.id)),
  );
}

async function listShared(
  db: Db,
  scope: RecipientScope,
  after: WishCursor | undefined,
): Promise<SharedWishlistsResponse> {
  const rows = await db
    .select({
      id: wishlist.id,
      title: wishlist.title,
      ownerDisplayName: profile.displayName,
      event: { title: event.title, date: event.date, yearly: event.yearly },
      sharedAt: wishlistShare.createdAt,
    })
    .from(wishlistShare)
    .innerJoin(
      wishlist,
      and(eq(wishlist.id, wishlistShare.wishlistId), eq(wishlist.familyId, wishlistShare.familyId)),
    )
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
    .where(
      and(
        eq(wishlistShare.familyId, scope.familyId),
        eq(wishlistShare.recipientProfileId, scope.profileId),
        // Свой вишлист — на L-3, не в «Открытые мне» (D-07).
        ne(wishlist.ownerProfileId, scope.profileId),
        eq(wishlist.status, 'active'),
        after === undefined ? undefined : afterCursor(after),
      ),
    )
    .orderBy(desc(wishlistShare.createdAt), desc(wishlistShare.wishlistId))
    .limit(SHARED_WISHLISTS_PAGE_SIZE + 1);

  const page = rows.slice(0, SHARED_WISHLISTS_PAGE_SIZE);
  const last = page.at(-1);
  const nextCursor =
    rows.length > SHARED_WISHLISTS_PAGE_SIZE && last
      ? encodeCursor({ createdAt: last.sharedAt, id: last.id })
      : null;

  return {
    wishlists: page.map((row) => ({
      id: row.id,
      title: row.title,
      ownerDisplayName: row.ownerDisplayName,
      event: row.event,
    })),
    nextCursor,
  };
}

// SH-4 (specs/011-gift-history/research.md, R-11; FR-026): архивные вишлисты, открытые профилю актора, день
// архива по убыванию, при равенстве — id; ≤ 50. Событие — снимок D-44; дня архива в ответе нет. Курсор —
// формат W-1, день архива в нём — полночь UTC, как у L-17.
async function listSharedArchived(
  db: Db,
  scope: RecipientScope,
  after: WishCursor | undefined,
): Promise<SharedWishlistsResponse> {
  const afterDay = after?.createdAt.toISOString().slice(0, 10);

  const rows = await db
    .select({
      id: wishlist.id,
      title: wishlist.title,
      ownerDisplayName: profile.displayName,
      archiveOn: wishlist.archiveOn,
      archivedEventTitle: wishlist.archivedEventTitle,
      archivedEventDate: wishlist.archivedEventDate,
    })
    .from(wishlistShare)
    .innerJoin(
      wishlist,
      and(eq(wishlist.id, wishlistShare.wishlistId), eq(wishlist.familyId, wishlistShare.familyId)),
    )
    .innerJoin(
      profile,
      and(eq(profile.id, wishlist.ownerProfileId), eq(profile.familyId, wishlist.familyId)),
    )
    .where(
      and(
        eq(wishlistShare.familyId, scope.familyId),
        eq(wishlistShare.recipientProfileId, scope.profileId),
        // Свой архив — на L-17 (D-07).
        ne(wishlist.ownerProfileId, scope.profileId),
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
    .limit(SHARED_WISHLISTS_PAGE_SIZE + 1);

  const page = rows.slice(0, SHARED_WISHLISTS_PAGE_SIZE);
  const last = page.at(-1);
  const hasMore = rows.length > SHARED_WISHLISTS_PAGE_SIZE;

  return {
    wishlists: page.map((row) => ({
      id: row.id,
      title: row.title,
      ownerDisplayName: row.ownerDisplayName,
      event: archivedEvent(row),
    })),
    // `archive_on` у архивного задан всегда: CHECK wishlist_archived_check.
    nextCursor:
      hasMore && last && last.archiveOn !== null
        ? encodeCursor({ createdAt: new Date(`${last.archiveOn}T00:00:00.000Z`), id: last.id })
        : null,
  };
}

export interface SharedWishlistRepository {
  listShared(scope: RecipientScope, after?: WishCursor): Promise<SharedWishlistsResponse>;
  listSharedArchived(scope: RecipientScope, after?: WishCursor): Promise<SharedWishlistsResponse>;
}

// Методы принимают RecipientScope первым аргументом; соединение с БД связано заранее.
export function createSharedWishlistRepository(db: Db): SharedWishlistRepository {
  return {
    listShared: (scope, after) => listShared(db, scope, after),
    listSharedArchived: (scope, after) => listSharedArchived(db, scope, after),
  };
}
