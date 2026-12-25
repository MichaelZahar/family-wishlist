import {
  MY_RESERVATIONS_PAGE_SIZE,
  type CreateGuestReservationInput,
  type MyReservationsResponse,
  type ReservationView,
  type SharedReservation,
} from '@family-wishlist/shared';
import { and, desc, eq, exists, isNull, lt, ne, or, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type {
  CancelScope,
  GuestWishlistScope,
  RecipientScope,
  ReservationGuest,
  ReserverScope,
} from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { applyLockLimits, restoreStatementTimeout, type Tx } from '../../db/lock-limits.js';
import {
  profile,
  reservation,
  shareLink,
  wish,
  wishlist,
  wishlistItem,
  wishlistShare,
} from '../../db/schema/index.js';
import { hashToken } from '../invitations/token.js';
import { encodeCursor, type WishCursor } from '../wishes/cursor.js';
import { wishFingerprint } from './fingerprint.js';
import { reservationView } from './view.js';

// Брони (specs/010-reservations/research.md, R-1, R-4, R-6, R-7; data-model.md, I-1…I-6). Методы
// принимают брендированную область authz первым аргументом; family_id — в условиях каждого запроса
// (C5, D-01).

type Executor = Db | Tx;

// Состояния без имён: других вариантов SH-3 эта выборка не строит (FR-019).
type UnnamedReservation = Extract<SharedReservation, { state: 'mine' | 'taken' }>;

// Занятые живые желания из состава вишлиста; удалённых и исключённых нет. Доступ к вишлисту и
// владельца желания проверяет внешний запрос.
function takenWishes(db: Db, familyId: string, wishlistId: string) {
  return db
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
    .where(and(eq(wishlistItem.wishlistId, wishlistId), eq(wishlistItem.familyId, familyId)))
    .as('taken');
}

// SH-3 без имён (R-5, R-6): занятые желания вишлиста, открытого профилю актора; столбцы имени не
// выбираются. Доступ и брони — один запрос: вишлист без броней даёт строку с пустой бронью, вишлист
// вне области — ни одной строки, null (404).
async function listTaken(
  db: Db,
  scope: RecipientScope,
  wishlistId: string,
): Promise<UnnamedReservation[] | null> {
  const taken = takenWishes(db, scope.familyId, wishlistId);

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

// Строка `wish` внешнего запроса видна дарящему (R-7, D-40): входит в вишлист своего владельца,
// который открыт актору или принадлежит ребёнку под его управлением. Своё желание исключено явно
// (D-05, I-3, S-6). Удалённое желание отсекает вызывающий.
function visibleToReserver(db: Executor, scope: ReserverScope) {
  const shared = db
    .select({ wishlistId: wishlistShare.wishlistId })
    .from(wishlistShare)
    .where(
      and(
        eq(wishlistShare.wishlistId, wishlist.id),
        eq(wishlistShare.familyId, scope.familyId),
        eq(wishlistShare.recipientProfileId, scope.profileId),
      ),
    );
  const managed = db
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
    eq(wish.familyId, scope.familyId),
    ne(wish.ownerProfileId, scope.profileId),
    exists(
      db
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
      .where(and(eq(wish.id, wishId), isNull(wish.deletedAt), visibleToReserver(tx, scope)))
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

// G-2 (R-4, R-5, R-6): занятые желания вишлиста ссылки — только идентификаторы. Условия ссылки — в
// этом же запросе: её могли отозвать после resolveGuest (S-6). Нет занятых — [], ссылка
// недействительна — null (404).
async function listTakenForGuest(db: Db, scope: GuestWishlistScope): Promise<string[] | null> {
  const taken = takenWishes(db, scope.familyId, scope.wishlistId);

  const rows = await db
    .select({ wishId: taken.wishId })
    .from(shareLink)
    .innerJoin(
      wishlist,
      and(eq(wishlist.id, shareLink.wishlistId), eq(wishlist.familyId, shareLink.familyId)),
    )
    .leftJoin(taken, eq(taken.ownerProfileId, wishlist.ownerProfileId))
    .where(activeLink(scope));
  if (rows.length === 0) return null;

  return rows.flatMap(({ wishId }) => (wishId === null ? [] : [wishId]));
}

// Ссылка гостя действует на момент запроса данных (S-6, I-1).
function activeLink(scope: GuestWishlistScope) {
  return and(
    eq(shareLink.id, scope.shareLinkId),
    eq(shareLink.wishlistId, scope.wishlistId),
    eq(shareLink.familyId, scope.familyId),
    isNull(shareLink.revokedAt),
  );
}

// G-3 (R-3, R-4), одна транзакция, шаги — как у RS-1. Блокируется только желание: действия владельца
// с вишлистом, составом и ссылкой бронь не ждут (FR-014). Своя бронь — с тем же токеном: повтор —
// reserved, имя и время прежние (FR-030). Токен, уже занятый бронью другого желания, — taken:
// вставку отклоняет UNIQUE (guest_token_hash).
async function reserveAsGuest(
  db: Db,
  scope: GuestWishlistScope,
  { wishId, guestName, reservationToken }: CreateGuestReservationInput,
): Promise<ReserveResult> {
  const guestTokenHash = hashToken(reservationToken);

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
      .innerJoin(
        wishlistItem,
        and(eq(wishlistItem.wishId, wish.id), eq(wishlistItem.familyId, wish.familyId)),
      )
      .innerJoin(
        wishlist,
        and(
          eq(wishlist.id, wishlistItem.wishlistId),
          eq(wishlist.familyId, wishlistItem.familyId),
          eq(wishlist.ownerProfileId, wish.ownerProfileId),
        ),
      )
      .innerJoin(
        shareLink,
        and(eq(shareLink.wishlistId, wishlist.id), eq(shareLink.familyId, wishlist.familyId)),
      )
      .where(
        and(
          eq(wish.id, wishId),
          eq(wish.familyId, scope.familyId),
          isNull(wish.deletedAt),
          activeLink(scope),
        ),
      )
      .for('key share', { of: wish });
    await restoreStatementTimeout(tx);
    if (!locked) return 'not_found';

    const inserted = await tx
      .insert(reservation)
      .values({
        familyId: scope.familyId,
        wishId,
        guestName,
        guestTokenHash,
        shareLinkId: scope.shareLinkId,
        wishTitle: locked.title,
        wishFingerprint: wishFingerprint(locked),
      })
      .onConflictDoNothing()
      .returning({ id: reservation.id });
    if (inserted.length > 0) return 'reserved';

    const [existing] = await tx
      .select({ guestTokenHash: reservation.guestTokenHash })
      .from(reservation)
      .where(and(eq(reservation.wishId, wishId), eq(reservation.familyId, scope.familyId)));

    return existing?.guestTokenHash === guestTokenHash ? 'reserved' : 'taken';
  });
}

// Бронь с текущим желанием, именем владельца и видимостью — вход reservationView (R-11).
function selectViews(db: Db, visible: SQL | undefined) {
  // and() с аргументами всегда даёт SQL; пустое условие открыло бы данные желания — отказ.
  if (!visible) throw new Error('reservations: пустое условие видимости');

  return db
    .select({
      id: reservation.id,
      reservation: {
        wishTitle: reservation.wishTitle,
        wishFingerprint: reservation.wishFingerprint,
        createdAt: reservation.createdAt,
      },
      wish: {
        title: wish.title,
        description: wish.description,
        url: wish.url,
        price: wish.price,
        currency: wish.currency,
        store: wish.store,
        deletedAt: wish.deletedAt,
      },
      ownerDisplayName: profile.displayName,
      visible: visible.mapWith(Boolean),
    })
    .from(reservation)
    .innerJoin(wish, and(eq(wish.id, reservation.wishId), eq(wish.familyId, reservation.familyId)))
    .innerJoin(
      profile,
      and(eq(profile.id, wish.ownerProfileId), eq(profile.familyId, wish.familyId)),
    );
}

// RS-2 (R-7, R-11; FR-039): брони профиля актора, новые первыми, ≤ 50. Видимость желания на состав
// списка не влияет. На одну строку больше страницы — признак следующей. Курсор — формат W-1 F2.
async function listOwn(
  db: Db,
  scope: ReserverScope,
  after: WishCursor | undefined,
): Promise<MyReservationsResponse> {
  const rows = await selectViews(db, visibleToReserver(db, scope))
    .where(
      and(
        eq(reservation.familyId, scope.familyId),
        eq(reservation.reserverProfileId, scope.profileId),
        after &&
          or(
            lt(reservation.createdAt, after.createdAt),
            and(eq(reservation.createdAt, after.createdAt), lt(reservation.id, after.id)),
          ),
      ),
    )
    .orderBy(desc(reservation.createdAt), desc(reservation.id))
    .limit(MY_RESERVATIONS_PAGE_SIZE + 1);

  const page = rows.slice(0, MY_RESERVATIONS_PAGE_SIZE);
  const last = page.at(-1);

  return {
    reservations: page.map(({ id, ...row }) => ({ id, ...reservationView(row) })),
    nextCursor:
      rows.length > MY_RESERVATIONS_PAGE_SIZE && last
        ? encodeCursor({ createdAt: last.reservation.createdAt, id: last.id })
        : null,
  };
}

// G-4 (R-7, R-11; FR-033): одна бронь субъекта. Желание видно, пока ссылка, по которой гость
// бронировал, активна и желание входит в её вишлист (FR-042). Бронь стёрта после
// resolveReservationGuest — null (404).
async function findForGuest(db: Db, guest: ReservationGuest): Promise<ReservationView | null> {
  const visible = exists(
    db
      .select({ id: shareLink.id })
      .from(shareLink)
      .innerJoin(
        wishlist,
        and(eq(wishlist.id, shareLink.wishlistId), eq(wishlist.familyId, shareLink.familyId)),
      )
      .innerJoin(
        wishlistItem,
        and(eq(wishlistItem.wishlistId, wishlist.id), eq(wishlistItem.familyId, wishlist.familyId)),
      )
      .where(
        and(
          eq(shareLink.id, reservation.shareLinkId),
          eq(shareLink.familyId, guest.familyId),
          isNull(shareLink.revokedAt),
          eq(wishlistItem.wishId, wish.id),
          eq(wishlist.ownerProfileId, wish.ownerProfileId),
        ),
      ),
  );

  const [row] = await selectViews(db, visible)
    .where(and(eq(reservation.id, guest.reservationId), eq(reservation.familyId, guest.familyId)))
    .limit(1);

  return row ? reservationView(row) : null;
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
  listOwn(scope: ReserverScope, after?: WishCursor): Promise<MyReservationsResponse>;
  listTakenForGuest(scope: GuestWishlistScope): Promise<string[] | null>;
  reserveAsGuest(
    scope: GuestWishlistScope,
    input: CreateGuestReservationInput,
  ): Promise<ReserveResult>;
  findForGuest(guest: ReservationGuest): Promise<ReservationView | null>;
}

// Соединение с БД связано заранее.
export function createReservationRepository(db: Db): ReservationRepository {
  return {
    listTaken: (scope, wishlistId) => listTaken(db, scope, wishlistId),
    reserve: (scope, wishId) => reserve(db, scope, wishId),
    cancel: (scope, reservationId) => cancel(db, scope, reservationId),
    listOwn: (scope, after) => listOwn(db, scope, after),
    listTakenForGuest: (scope) => listTakenForGuest(db, scope),
    reserveAsGuest: (scope, input) => reserveAsGuest(db, scope, input),
    findForGuest: (guest) => findForGuest(db, guest),
  };
}
