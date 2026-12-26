import type { WishlistAccess } from '@family-wishlist/shared';
import { and, asc, eq, exists, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';

import type { ProfileScope } from '../../authz/policy.js';
import { lockOwnerProfile } from '../../authz/selected-profile.js';
import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/lock-limits.js';
import { member, profile, shareLink, wishlist, wishlistShare } from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';
import { archiveStateColumns, assertNotArchived, currentDay } from '../archive/state.js';
import { assertRecordAge, stampRecordTime } from '../feed/clock.js';
import { lockBudget } from '../feed/lock-budget.js';
import type { FeedLimits } from '../feed/record.js';

// Доступ к вишлисту владельца (specs/006-wishlist-access/research.md, R-2, R-8, R-10;
// data-model.md, «wishlist_share», «share_link»). Каждый метод принимает ProfileScope первым
// аргументом: вишлист ищется только среди вишлистов выбранного профиля (profileScope, F8 R-3) и фильтруется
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
              // Ссылка архивного вишлиста не действует (F9 R-13, S-4).
              eq(wishlist.status, 'active'),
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
// 0. строка владельца FOR NO KEY UPDATE (F14 R-3, S-8): изменения желаний этого владельца завершены до
//    открытия либо видят новый доступ; L-12 одного владельца идут по очереди (S-6). Управление
//    ребёнком сверяется под этой блокировкой (F8 R-7): снято — 404, ничего не создано;
// 1. строка вишлиста области FOR KEY SHARE — L-5 не удалит вишлист до вставки (иначе FK → 500);
// 2. допустимые получатели: взрослый профиль семьи актора, не владелец, с участием в семье
//    (строка member), не управляющий в области ребёнка (F8 D-25); найдено меньше различных profileIds — 404, ничего не создано (FR-005, AC-9);
// 3. вставка без изменения существующих доступов: created_at сохраняется (FR-004). Время нового
//    доступа — время записи ленты (F14 R-2, R-5), а не начало транзакции. Вставка ждёт
//    незавершённый L-13 того же доступа, поэтому предел соединения возвращается после неё (N-8).
// Вишлист вне области — false, в архиве или просрочен — 409 WISHLIST_ARCHIVED до поиска получателей (F9
// R-6, R-10). Недопустимый получатель — исключение `AppError('NOT_FOUND')`,
// транзакция откатывается. true — все получатели допустимы, доступы созданы или уже были.
async function shareWishlist(
  db: Db,
  feedLimits: FeedLimits,
  scope: ProfileScope,
  wishlistId: string,
  profileIds: readonly string[],
): Promise<boolean> {
  const ids = [...new Set(profileIds)];

  return db.transaction(async (tx) => {
    const budget = lockBudget(tx, { budgetMs: feedLimits.lockBudgetMs });
    await budget.beforeLock();
    await lockOwnerProfile(tx, scope, 'no key update');

    await budget.beforeLock();
    const [locked] = await tx
      .select({ id: wishlist.id, ...archiveStateColumns })
      .from(wishlist)
      .where(and(wishlistInScope(scope), eq(wishlist.id, wishlistId)))
      .for('key share');
    if (!locked) return false;
    assertNotArchived(locked, currentDay());

    await budget.beforeLock();
    const allowed = await tx
      .select({ id: profile.id })
      .from(profile)
      .where(
        and(
          eq(profile.familyId, scope.familyId),
          inArray(profile.id, ids),
          ne(profile.id, scope.profileId),
          scope.managerProfileId === null ? undefined : ne(profile.id, scope.managerProfileId),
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
      .orderBy(asc(profile.id))
      .for('key share', { of: profile });
    if (allowed.length < ids.length) throw new AppError('NOT_FOUND');

    const openedAt = await stampRecordTime(tx, scope.familyId);
    await budget.beforeLock();
    await tx
      .insert(wishlistShare)
      .values(
        allowed.map((row) => ({
          wishlistId: locked.id,
          recipientProfileId: row.id,
          familyId: scope.familyId,
          createdAt: openedAt,
        })),
      )
      .onConflictDoNothing({
        target: [wishlistShare.wishlistId, wishlistShare.recipientProfileId],
      });
    await budget.restore();
    await assertRecordAge(tx, openedAt, feedLimits.recordMaxAgeMs);

    return true;
  });
}

// L-13 (FR-006, R-8). Профиль не получатель этого вишлиста, вишлист вне области — false;
// обработчик отвечает 404. F14 R-3, ✅ Q-101, одна транзакция: строка владельца FOR KEY SHARE — E-12
// владельца и CH-5 ждут L-13 либо L-13 ждёт их, ещё не держа строк; иначе доступ и строки ленты
// берутся в порядке, встречном каскаду от wish. Затем доступ FOR UPDATE и DELETE: строки ленты удаляет
// каскад, предел ожидания на него не действует. Предел истёк — 500, доступ не отозван.
async function unshareWishlist(
  db: Db,
  feedLimits: FeedLimits,
  scope: ProfileScope,
  wishlistId: string,
  profileId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const budget = lockBudget(tx, { budgetMs: feedLimits.lockBudgetMs });
    await budget.beforeLock();
    await lockOwnerProfile(tx, scope, 'key share');

    const share = and(
      eq(wishlistShare.wishlistId, wishlistId),
      eq(wishlistShare.familyId, scope.familyId),
      eq(wishlistShare.recipientProfileId, profileId),
    );
    await budget.beforeLock();
    const [locked] = await tx
      .select({ profileId: wishlistShare.recipientProfileId })
      .from(wishlistShare)
      .where(
        and(
          share,
          exists(
            tx
              .select({ id: wishlist.id })
              .from(wishlist)
              .where(and(wishlistInScope(scope), eq(wishlist.id, wishlistId))),
          ),
        ),
      )
      .for('update');
    await budget.restore();
    if (!locked) return false;

    await tx.delete(wishlistShare).where(share);

    return true;
  });
}

type LockedWishlist = { id: string } & Parameters<typeof assertNotArchived>[0];

// Блокировки L-14 и L-15: строка владельца FOR SHARE — переход в архив ждёт либо его ждут, управление
// ребёнком снято — 404 (F9 R-5); затем строка вишлиста области FOR NO KEY UPDATE (R-9, S-3):
// одновременные L-14 и L-15 одного вишлиста выполняются по очереди. Предел ожидания один, истёк — 500.
// Вишлист вне области — null.
async function lockWishlist(
  tx: Tx,
  feedLimits: FeedLimits,
  scope: ProfileScope,
  wishlistId: string,
): Promise<LockedWishlist | null> {
  const budget = lockBudget(tx, { budgetMs: feedLimits.lockBudgetMs });
  await budget.beforeLock();
  await lockOwnerProfile(tx, scope, 'share');

  await budget.beforeLock();
  const [locked] = await tx
    .select({ id: wishlist.id, ...archiveStateColumns })
    .from(wishlist)
    .where(and(wishlistInScope(scope), eq(wishlist.id, wishlistId)))
    .for('no key update');
  await budget.restore();

  return locked ?? null;
}

// Отзыв активных ссылок вишлистов — L-14, L-15 и переход в архив (R-9, S-2; F9 R-4, S-8): время — statement_timestamp(), а не now() (начало
// транзакции); GREATEST с created_at сохраняет share_link_revoked_check при любом источнике
// времени. Строка остаётся (R-7).
export async function revokeActiveLinks(
  tx: Tx,
  familyId: string,
  wishlistIds: readonly string[],
): Promise<void> {
  await tx
    .update(shareLink)
    .set({ revokedAt: sql`GREATEST(statement_timestamp(), ${shareLink.createdAt})` })
    .where(
      and(
        inArray(shareLink.wishlistId, [...wishlistIds]),
        eq(shareLink.familyId, familyId),
        isNull(shareLink.revokedAt),
      ),
    );
}

// L-14 (R-4, R-9; D-21, I-3), одна транзакция: блокировка владельца и вишлиста области, отзыв активной
// ссылки, вставка новой с хешем токена. Токен в БД не попадает (I-4). Вишлист вне области — false,
// в архиве или просрочен — 409 WISHLIST_ARCHIVED. `created_at` — после ожидания блокировок, а не начало
// транзакции: от него считается срок FR-015 F9 (F9 R-6, S-2).
async function issueLink(
  db: Db,
  feedLimits: FeedLimits,
  scope: ProfileScope,
  wishlistId: string,
  tokenHash: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const locked = await lockWishlist(tx, feedLimits, scope, wishlistId);
    if (!locked) return false;
    assertNotArchived(locked, currentDay());

    await revokeActiveLinks(tx, scope.familyId, [locked.id]);
    await tx.insert(shareLink).values({
      wishlistId: locked.id,
      familyId: scope.familyId,
      tokenHash,
      createdAt: sql`statement_timestamp()`,
    });

    return true;
  });
}

// L-15 (R-9, S-3), одна транзакция: блокировка владельца и вишлиста области, отзыв активной ссылки. Активной
// ссылки нет — true, состояние не меняется. Вишлист вне области — false.
async function revokeLink(
  db: Db,
  feedLimits: FeedLimits,
  scope: ProfileScope,
  wishlistId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const locked = await lockWishlist(tx, feedLimits, scope, wishlistId);
    if (!locked) return false;

    await revokeActiveLinks(tx, scope.familyId, [locked.id]);

    return true;
  });
}

export interface WishlistAccessRepository {
  getAccess(scope: ProfileScope, wishlistId: string): Promise<WishlistAccess | null>;
  shareWishlist(
    scope: ProfileScope,
    wishlistId: string,
    profileIds: readonly string[],
  ): Promise<boolean>;
  unshareWishlist(scope: ProfileScope, wishlistId: string, profileId: string): Promise<boolean>;
  issueLink(scope: ProfileScope, wishlistId: string, tokenHash: string): Promise<boolean>;
  revokeLink(scope: ProfileScope, wishlistId: string): Promise<boolean>;
}

// Методы принимают ProfileScope первым аргументом; соединение с БД связано заранее.
export function createWishlistAccessRepository(
  db: Db,
  feedLimits: FeedLimits = {},
): WishlistAccessRepository {
  return {
    getAccess: (scope, wishlistId) => getAccess(db, scope, wishlistId),
    shareWishlist: (scope, wishlistId, profileIds) =>
      shareWishlist(db, feedLimits, scope, wishlistId, profileIds),
    unshareWishlist: (scope, wishlistId, profileId) =>
      unshareWishlist(db, feedLimits, scope, wishlistId, profileId),
    issueLink: (scope, wishlistId, tokenHash) =>
      issueLink(db, feedLimits, scope, wishlistId, tokenHash),
    revokeLink: (scope, wishlistId) => revokeLink(db, feedLimits, scope, wishlistId),
  };
}
