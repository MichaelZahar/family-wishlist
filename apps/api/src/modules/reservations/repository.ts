import type { SharedReservation } from '@family-wishlist/shared';
import { and, eq, exists, isNull, ne, or } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type { CancelScope, RecipientScope, ReserverScope } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { applyLockLimits, restoreStatementTimeout, type Tx } from '../../db/lock-limits.js';
import {
  profile,
  reservation,
  wish,
  wishlist,
  wishlistItem,
  wishlistShare,
} from '../../db/schema/index.js';
import { wishFingerprint } from './fingerprint.js';

// Брони (specs/010-reservations/research.md, R-1, R-4, R-6, R-7; data-model.md, I-1…I-6). Методы
// принимают брендированную область authz первым аргументом; family_id — в условиях каждого запроса
// (C5, D-01).

// Состояния без имён: других вариантов SH-3 эта выборка не строит (FR-019).
type UnnamedReservation = Extract<SharedReservation, { state: 'mine' | 'taken' }>;

// SH-3 без имён (R-5, R-6): занятые желания вишлиста, открытого профилю актора; столбцы имени не
// выбираются. Удалённых и исключённых желаний нет. Доступ и брони — один запрос: вишлист без броней
// даёт строку с пустой бронью, вишлист вне области — ни одной строки, null (404).
async function listTaken(
  db: Db,
  scope: RecipientScope,
  wishlistId: string,
): Promise<UnnamedReservation[] | null> {
  const taken = db
    .select({
      reservationId: reservation.id,
      wishId: reservation.wishId,
      reserverProfileId: reservation.reserverProfileId,
      ownerProfileId: wish.ownerProfileId,
    })
    .from(wishlistItem)
    .innerJoin(
      wish,
      and(
        eq(wish.id, wishlistItem.wishId),
        eq(wish.familyId, wishlistItem.familyId),
        isNull(wish.deletedAt),
      ),
    )
    .innerJoin(
      reservation,
      and(eq(reservation.wishId, wish.id), eq(reservation.familyId, wish.familyId)),
    )
    .where(and(eq(wishlistItem.wishlistId, wishlistId), eq(wishlistItem.familyId, scope.familyId)))
    .as('taken');

  const rows = await db
    .select({
      reservationId: taken.reservationId,
      wishId: taken.wishId,
      reserverProfileId: taken.reserverProfileId,
    })
    .from(wishlistShare)
    .innerJoin(
      wishlist,
      and(eq(wishlist.id, wishlistShare.wishlistId), eq(wishlist.familyId, wishlistShare.familyId)),
    )
    .leftJoin(taken, eq(taken.ownerProfileId, wishlist.ownerProfileId))
    .where(
      and(
        eq(wishlistShare.wishlistId, wishlistId),
        eq(wishlistShare.familyId, scope.familyId),
        eq(wishlistShare.recipientProfileId, scope.profileId),
        // Владелец броней не видит (C13), даже если доступ к своему вишлисту появился в обход L-12.
        ne(wishlist.ownerProfileId, scope.profileId),
      ),
    );
  if (rows.length === 0) return null;

  return rows.flatMap(({ reservationId, wishId, reserverProfileId }): UnnamedReservation[] => {
    if (reservationId === null || wishId === null) return [];
    if (reserverProfileId === scope.profileId) return [{ wishId, state: 'mine', reservationId }];

    return [{ wishId, state: 'taken' }];
  });
}

const child = alias(profile, 'child');

// Желание, видимое дарящему (R-7, D-40): живое, входит в вишлист своего владельца, который открыт
// актору или принадлежит ребёнку под его управлением. Своё желание исключено явно (D-05, I-3, S-6).
function visibleToReserver(tx: Tx, scope: ReserverScope, wishId: string) {
  const shared = tx
    .select({ wishlistId: wishlistShare.wishlistId })
    .from(wishlistShare)
    .where(
      and(
        eq(wishlistShare.wishlistId, wishlist.id),
        eq(wishlistShare.familyId, scope.familyId),
        eq(wishlistShare.recipientProfileId, scope.profileId),
      ),
    );
  const managed = tx
    .select({ id: child.id })
    .from(child)
    .where(
      and(
        eq(child.id, wishlist.ownerProfileId),
        eq(child.familyId, scope.familyId),
        eq(child.managedByProfileId, scope.profileId),
      ),
    );

  return and(
    eq(wish.id, wishId),
    eq(wish.familyId, scope.familyId),
    isNull(wish.deletedAt),
    ne(wish.ownerProfileId, scope.profileId),
    exists(
      tx
        .select({ wishId: wishlistItem.wishId })
        .from(wishlistItem)
        .innerJoin(
          wishlist,
          and(
            eq(wishlist.id, wishlistItem.wishlistId),
            eq(wishlist.familyId, wishlistItem.familyId),
          ),
        )
        .where(
          and(
            eq(wishlistItem.wishId, wish.id),
            eq(wishlistItem.familyId, scope.familyId),
            eq(wishlist.ownerProfileId, wish.ownerProfileId),
            or(exists(shared), exists(managed)),
          ),
        ),
    ),
  );
}

export type ReserveResult = 'reserved' | 'not_found' | 'taken';

// RS-1 (R-4), одна транзакция:
// 1. видимое желание и профиль дарящего — FOR KEY SHARE с пределом ожидания (P-23): удаление любого
//    из них ждёт COMMIT; действия владельца с желанием не ждут (FR-014). Нет строки — not_found до
//    чтения reservation: ответ владельцу от брони не зависит (FR-013, R-10);
// 2. вставка; единственность держит UNIQUE (wish_id) (D-03, I-2);
// 3. строка не вставлена — чтение брони желания: своя — reserved без изменений (FR-009), чужая или
//    уже исчезнувшая — taken, без цикла.
async function reserve(db: Db, scope: ReserverScope, wishId: string): Promise<ReserveResult> {
  return db.transaction(async (tx) => {
    await applyLockLimits(tx);
    const [locked] = await tx
      .select({
        title: wish.title,
        description: wish.description,
        url: wish.url,
        price: wish.price,
        currency: wish.currency,
      })
      .from(wish)
      .innerJoin(profile, and(eq(profile.id, scope.profileId), eq(profile.familyId, wish.familyId)))
      .where(visibleToReserver(tx, scope, wishId))
      .for('key share', { of: [wish, profile] });
    await restoreStatementTimeout(tx);
    if (!locked) return 'not_found';

    const inserted = await tx
      .insert(reservation)
      .values({
        familyId: scope.familyId,
        wishId,
        reserverProfileId: scope.profileId,
        wishTitle: locked.title,
        wishFingerprint: wishFingerprint(locked),
      })
      .onConflictDoNothing()
      .returning({ id: reservation.id });
    if (inserted.length > 0) return 'reserved';

    const [existing] = await tx
      .select({ reserverProfileId: reservation.reserverProfileId })
      .from(reservation)
      .where(and(eq(reservation.wishId, wishId), eq(reservation.familyId, scope.familyId)));

    return existing?.reserverProfileId === scope.profileId ? 'reserved' : 'taken';
  });
}

// RS-3 (R-4, FR-007, FR-036): своя бронь в любом состоянии желания (FR-043). Предел statement_timeout
// не снимается: DELETE — и ожидание блокировки, и последний запрос транзакции. false — 404.
async function cancel(db: Db, scope: CancelScope, reservationId: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    await applyLockLimits(tx);
    const deleted = await tx
      .delete(reservation)
      .where(
        and(
          eq(reservation.id, reservationId),
          eq(reservation.familyId, scope.familyId),
          eq(reservation.reserverProfileId, scope.profileId),
        ),
      )
      .returning({ id: reservation.id });

    return deleted.length > 0;
  });
}

export interface ReservationRepository {
  listTaken(scope: RecipientScope, wishlistId: string): Promise<UnnamedReservation[] | null>;
  reserve(scope: ReserverScope, wishId: string): Promise<ReserveResult>;
  cancel(scope: CancelScope, reservationId: string): Promise<boolean>;
}

// Соединение с БД связано заранее.
export function createReservationRepository(db: Db): ReservationRepository {
  return {
    listTaken: (scope, wishlistId) => listTaken(db, scope, wishlistId),
    reserve: (scope, wishId) => reserve(db, scope, wishId),
    cancel: (scope, reservationId) => cancel(db, scope, reservationId),
  };
}
