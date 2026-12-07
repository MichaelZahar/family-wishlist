import type { WishlistAccess } from '@family-wishlist/shared';
import { and, asc, eq, exists, inArray, isNotNull, isNull, ne } from 'drizzle-orm';

import type { ProfileScope } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { member, profile, shareLink, wishlist, wishlistShare } from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';

// Доступ к вишлисту владельца (specs/006-wishlist-access/research.md, R-2, R-8, R-10;
// data-model.md, «wishlist_share», «share_link»). Каждый метод принимает ProfileScope первым
// аргументом: вишлист ищется только среди вишлистов профиля актора (ownProfile) и фильтруется
// по family_id (C5, I-1). family_id новых строк — только из scope.

function wishlistInScope(scope: ProfileScope) {
  return and(eq(wishlist.familyId, scope.familyId), eq(wishlist.ownerProfileId, scope.profileId));
}

// L-11 (FR-002, R-10): получатели в порядке открытия (created_at, при равенстве profileId)
// с текущим display_name и признак активной ссылки. Токен, хеш и id ссылки не читаются (FR-017).
// Вишлист вне области — null; обработчик отвечает 404.
async function getAccess(
  db: Db,
  scope: ProfileScope,
  wishlistId: string,
): Promise<WishlistAccess | null> {
  const [found] = await db
    .select({
      id: wishlist.id,
      // Подзапрос через построитель: столбцы квалифицируются именем таблицы. В sql-шаблоне
      // запроса из одной таблицы Drizzle пишет "id" без таблицы — внутри подзапроса это id ссылки.
      linkActive: exists(
        db
          .select({ id: shareLink.id })
          .from(shareLink)
          .where(
            and(
              eq(shareLink.wishlistId, wishlist.id),
              eq(shareLink.familyId, scope.familyId),
              isNull(shareLink.revokedAt),
            ),
          ),
      ).mapWith(Boolean),
    })
    .from(wishlist)
    .where(and(wishlistInScope(scope), eq(wishlist.id, wishlistId)))
    .limit(1);
  if (!found) return null;

  const recipients = await db
    .select({ profileId: wishlistShare.recipientProfileId, displayName: profile.displayName })
    .from(wishlistShare)
    .innerJoin(
      profile,
      and(
        eq(profile.id, wishlistShare.recipientProfileId),
        eq(profile.familyId, wishlistShare.familyId),
      ),
    )
    .where(and(eq(wishlistShare.wishlistId, found.id), eq(wishlistShare.familyId, scope.familyId)))
    .orderBy(asc(wishlistShare.createdAt), asc(wishlistShare.recipientProfileId));

  return { recipients, link: { active: found.linkActive } };
}

// L-12 (R-8, S-9), одна транзакция:
// 1. строка вишлиста области FOR KEY SHARE — L-5 не удалит вишлист до вставки (иначе FK → 500);
// 2. допустимые получатели: взрослый профиль семьи актора, не владелец, с участием в семье
//    (строка member); найдено меньше различных profileIds — 404, ничего не создано (FR-005, AC-9);
// 3. вставка без изменения существующих доступов: created_at сохраняется (FR-004).
// Вишлист вне области — false.
async function shareWishlist(
  db: Db,
  scope: ProfileScope,
  wishlistId: string,
  profileIds: readonly string[],
): Promise<boolean> {
  const ids = [...new Set(profileIds)];

  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ id: wishlist.id })
      .from(wishlist)
      .where(and(wishlistInScope(scope), eq(wishlist.id, wishlistId)))
      .for('key share');
    if (!locked) return false;

    const allowed = await tx
      .select({ id: profile.id })
      .from(profile)
      .where(
        and(
          eq(profile.familyId, scope.familyId),
          inArray(profile.id, ids),
          ne(profile.id, scope.profileId),
          isNotNull(profile.userId),
          exists(
            tx
              .select({ id: member.id })
              .from(member)
              .where(
                and(eq(member.userId, profile.userId), eq(member.organizationId, profile.familyId)),
              ),
          ),
        ),
      )
      .for('key share', { of: profile });
    if (allowed.length < ids.length) throw new AppError('NOT_FOUND');

    await tx
      .insert(wishlistShare)
      .values(
        allowed.map((row) => ({
          wishlistId: locked.id,
          recipientProfileId: row.id,
          familyId: scope.familyId,
        })),
      )
      .onConflictDoNothing({
        target: [wishlistShare.wishlistId, wishlistShare.recipientProfileId],
      });

    return true;
  });
}

// L-13 (FR-006, R-8): условный DELETE доступа вишлиста области. Профиль не получатель этого
// вишлиста, вишлист вне области — false; обработчик отвечает 404.
async function unshareWishlist(
  db: Db,
  scope: ProfileScope,
  wishlistId: string,
  profileId: string,
): Promise<boolean> {
  const deleted = await db
    .delete(wishlistShare)
    .where(
      and(
        eq(wishlistShare.wishlistId, wishlistId),
        eq(wishlistShare.familyId, scope.familyId),
        eq(wishlistShare.recipientProfileId, profileId),
        exists(
          db
            .select({ id: wishlist.id })
            .from(wishlist)
            .where(and(wishlistInScope(scope), eq(wishlist.id, wishlistId))),
        ),
      ),
    )
    .returning({ profileId: wishlistShare.recipientProfileId });

  return deleted.length > 0;
}

export interface WishlistAccessRepository {
  getAccess(scope: ProfileScope, wishlistId: string): Promise<WishlistAccess | null>;
  shareWishlist(
    scope: ProfileScope,
    wishlistId: string,
    profileIds: readonly string[],
  ): Promise<boolean>;
  unshareWishlist(scope: ProfileScope, wishlistId: string, profileId: string): Promise<boolean>;
}

// Методы принимают ProfileScope первым аргументом; соединение с БД связано заранее.
export function createWishlistAccessRepository(db: Db): WishlistAccessRepository {
  return {
    getAccess: (scope, wishlistId) => getAccess(db, scope, wishlistId),
    shareWishlist: (scope, wishlistId, profileIds) =>
      shareWishlist(db, scope, wishlistId, profileIds),
    unshareWishlist: (scope, wishlistId, profileId) =>
      unshareWishlist(db, scope, wishlistId, profileId),
  };
}
