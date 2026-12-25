import {
  MY_RESERVATIONS_PAGE_SIZE,
  type CreateGuestReservationInput,
  type MyReservationsResponse,
  type NamedReservation,
  type ReservationView,
  type SharedReservation,
} from '@family-wishlist/shared';
import {
  and,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notExists,
  or,
  sql,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type {
  CancelScope,
  ChildReservationsScope,
  GuestWishlistScope,
  NamedReservationsScope,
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
import { giftTerm } from '../archive/day.js';
import { currentDay, isActiveOn } from '../archive/state.js';
import { hashToken } from '../invitations/token.js';
import { encodeCursor, type WishCursor } from '../wishes/cursor.js';
import { wishFingerprint } from './fingerprint.js';
import { reservationView } from './view.js';

// Брони (specs/010-reservations/research.md, R-1, R-4, R-6, R-7; data-model.md, I-1…I-6). Методы
// принимают брендированную область authz первым аргументом; family_id — в условиях каждого запроса
// (C5, D-01).

type Executor = Db | Tx;

// Метка броней семьи (specs/011-gift-history/research.md, R-4, R-5): переход в архив берёт её
// монопольно, RS-1, RS-3, G-3, G-5 — разделяемо, до COMMIT и раньше прочих блокировок. Друг друга брони
// не ждут. Предел ожидания ставит applyLockLimits до вызова.
const RESERVATION_MARK = 0xf09;

async function lockReservationMark(tx: Tx, familyId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock_shared(${RESERVATION_MARK}::int, hashtext(${familyId}::text))`,
  );
}

// Монопольный вариант — только переход в архив: ждёт начатые брони и отмены семьи, новые ждут его.
export async function lockReservationMarkExclusive(tx: Tx, familyId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(${RESERVATION_MARK}::int, hashtext(${familyId}::text))`,
  );
}

// Состояния без имён: других вариантов SH-3 выборка listTaken не строит (FR-019).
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
      status: reservation.status,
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
      status: taken.status,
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

  return rows.flatMap((row): UnnamedReservation[] => {
    const { reservationId, wishId, reserverProfileId } = row;
    if (reservationId === null || wishId === null) return [];
    const gifted = row.status === 'gifted';
    if (reserverProfileId === scope.profileId) {
      return [{ wishId, state: 'mine', reservationId, gifted }];
    }

    return [{ wishId, state: 'taken', gifted }];
  });
}

const child = alias(profile, 'child');

// Вишлист внешнего запроса открыт профилю (L-12); `openedBefore` — не позже срока FR-015 F9.
function sharedWith(
  db: Executor,
  familyId: string,
  recipientProfileId: string | SQLWrapper,
  openedBefore?: Date,
) {
  return exists(
    db
      .select({ wishlistId: wishlistShare.wishlistId })
      .from(wishlistShare)
      .where(
        and(
          eq(wishlistShare.wishlistId, wishlist.id),
          eq(wishlistShare.familyId, familyId),
          eq(wishlistShare.recipientProfileId, recipientProfileId),
          openedBefore && lt(wishlistShare.createdAt, openedBefore),
        ),
      ),
  );
}

// Вишлист внешнего запроса принадлежит ребёнку под управлением профиля.
function managedBy(db: Executor, familyId: string, managerProfileId: string | SQLWrapper) {
  return exists(
    db
      .select({ id: child.id })
      .from(child)
      .where(
        and(
          eq(child.id, wishlist.ownerProfileId),
          eq(child.familyId, familyId),
          eq(child.managedByProfileId, managerProfileId),
        ),
      ),
  );
}

// Занятые желания с именами дарящих (R-6): SH-3 для admin и L-16. `access` — условие области на
// строку wishlist, `viewerProfileId` — чьи брони `mine`. Имя участника — текущее (FR-020). Вишлист
// вне области — null (404), без броней — [].
async function selectNamed(
  db: Db,
  familyId: string,
  wishlistId: string,
  viewerProfileId: string,
  access: SQL | undefined,
): Promise<NamedReservation[] | null> {
  // and() с аргументами всегда даёт SQL; пустое условие открыло бы имена — отказ.
  if (!access) throw new Error('reservations: пустое условие доступа');

  const taken = takenWishes(db, familyId, wishlistId);

  const rows = await db
    .select({
      reservationId: taken.reservationId,
      wishId: taken.wishId,
      reserverProfileId: taken.reserverProfileId,
      memberName: profile.displayName,
      guestName: reservation.guestName,
      status: taken.status,
    })
    .from(wishlist)
    .leftJoin(taken, eq(taken.ownerProfileId, wishlist.ownerProfileId))
    .leftJoin(
      reservation,
      and(eq(reservation.id, taken.reservationId), eq(reservation.familyId, familyId)),
    )
    .leftJoin(profile, and(eq(profile.id, taken.reserverProfileId), eq(profile.familyId, familyId)))
    .where(and(eq(wishlist.id, wishlistId), eq(wishlist.familyId, familyId), access));
  if (rows.length === 0) return null;

  return rows.flatMap((row): NamedReservation[] => {
    const { reservationId, wishId, reserverProfileId } = row;
    if (reservationId === null || wishId === null) return [];
    const gifted = row.status === 'gifted';
    if (reserverProfileId === viewerProfileId) {
      return [{ wishId, state: 'mine', reservationId, gifted }];
    }

    const reserverName = reserverProfileId === null ? row.guestName : row.memberName;
    // Обезличенная: дарящий удалён, имени нет (F9 FR-041, I-7).
    if (gifted && reserverProfileId === null && reserverName === null) {
      return [{ wishId, state: 'taken', gifted }];
    }
    // Исключают CHECK и FK таблицы reservation (data-model.md, I-1).
    if (reserverName === null) throw new Error('reservations: бронь без имени дарящего');

    // Бронь участника — без reservationId: отменить её может только он (FR-036).
    return reserverProfileId === null
      ? [{ wishId, state: 'takenByGuest', reserverName, reservationId, gifted }]
      : [{ wishId, state: 'takenByMember', reserverName, gifted }];
  });
}

// SH-3 с именами: вишлист открыт admin; свой вишлист исключён, как в listTaken (C13).
function listNamed(
  db: Db,
  scope: NamedReservationsScope,
  wishlistId: string,
): Promise<NamedReservation[] | null> {
  return selectNamed(
    db,
    scope.familyId,
    wishlistId,
    scope.profileId,
    and(
      ne(wishlist.ownerProfileId, scope.profileId),
      sharedWith(db, scope.familyId, scope.profileId),
    ),
  );
}

// L-16: вишлист выбранного ребёнка. Управление проверяет и сам запрос: CH-4 мог пройти после
// resolveSelectedProfile. `mine` — брони управляющего (FR-002).
function listNamedOfChild(
  db: Db,
  scope: ChildReservationsScope,
  wishlistId: string,
): Promise<NamedReservation[] | null> {
  return selectNamed(
    db,
    scope.familyId,
    wishlistId,
    scope.managerProfileId,
    and(
      eq(wishlist.ownerProfileId, scope.profileId),
      managedBy(db, scope.familyId, scope.managerProfileId),
    ),
  );
}

// Строка `wish` внешнего запроса входит в вишлист своего владельца, для которого верно `access`.
// Своё желание исключено явно (D-05, I-3, S-6). Удалённое желание отсекает вызывающий.
function visibleWish(
  db: Executor,
  scope: ReserverScope | CancelScope,
  access: SQL | undefined,
): SQL | undefined {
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
            access,
          ),
        ),
    ),
  );
}

// Желание видно дарящему (R-7, D-40): вишлист открыт актору или принадлежит ребёнку под его
// управлением. `state` — условие на состояние вишлиста: RS-1 бронирует только через активный (F9 FR-030),
// RS-2 показывает желание и через архивный.
function visibleToReserver(db: Executor, scope: ReserverScope, state?: SQL) {
  return visibleWish(
    db,
    scope,
    and(
      or(
        sharedWith(db, scope.familyId, scope.profileId),
        managedBy(db, scope.familyId, scope.profileId),
      ),
      state,
    ),
  );
}

export type ReserveResult = 'reserved' | 'not_found' | 'taken';

// RS-1 (R-4), одна транзакция:
// 1. видимое желание и профиль дарящего — FOR KEY SHARE с пределом ожидания (P-23): удаление любого
//    из них ждёт COMMIT; действия владельца с желанием не ждут (FR-014). Нет строки — not_found до
//    чтения reservation: ответ владельцу от брони не зависит (FR-013, R-10);
// 2. вставка; единственность держит UNIQUE (wish_id) (D-03, I-2);
// 3. строка не вставлена — чтение брони желания: своя активная — reserved без изменений (FR-009), чужая,
//    подаренная (F9 FR-019) или уже исчезнувшая — taken, без цикла.
// «Сегодня» — после метки броней: просроченный вишлист активным не считается (F9 R-6).
async function reserve(db: Db, scope: ReserverScope, wishId: string): Promise<ReserveResult> {
  return db.transaction(async (tx) => {
    await applyLockLimits(tx);
    await lockReservationMark(tx, scope.familyId);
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
      .where(
        and(
          eq(wish.id, wishId),
          isNull(wish.deletedAt),
          visibleToReserver(tx, scope, isActiveOn(currentDay())),
        ),
      )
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
      .select({ reserverProfileId: reservation.reserverProfileId, status: reservation.status })
      .from(reservation)
      .where(and(eq(reservation.wishId, wishId), eq(reservation.familyId, scope.familyId)));

    return existing?.reserverProfileId === scope.profileId && existing.status === 'active'
      ? 'reserved'
      : 'taken';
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

// Ссылка гостя действует на момент запроса данных (S-6, I-1). Запрос соединён с `wishlist`: ссылка
// архивного вишлиста не действует, даже если не отозвана (F9 R-13, S-4).
function activeLink(scope: GuestWishlistScope) {
  return and(
    eq(shareLink.id, scope.shareLinkId),
    eq(shareLink.wishlistId, scope.wishlistId),
    eq(shareLink.familyId, scope.familyId),
    isNull(shareLink.revokedAt),
    eq(wishlist.status, 'active'),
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
    await lockReservationMark(tx, scope.familyId);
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
          isActiveOn(currentDay()),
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
      .select({ guestTokenHash: reservation.guestTokenHash, status: reservation.status })
      .from(reservation)
      .where(and(eq(reservation.wishId, wishId), eq(reservation.familyId, scope.familyId)));

    return existing?.guestTokenHash === guestTokenHash && existing.status === 'active'
      ? 'reserved'
      : 'taken';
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
        status: reservation.status,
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

// RS-2 — активные, RS-4 — подаренные (R-7, R-11; FR-039; F9 FR-036): брони профиля актора в состоянии
// `status`, новые первыми, ≤ 50. Архивный вишлист открывает желание (F9 FR-037). Видимость желания на состав
// списка не влияет. На одну строку больше страницы — признак следующей. Курсор — формат W-1 F2.
async function listOwn(
  db: Db,
  scope: ReserverScope,
  status: 'active' | 'gifted',
  after: WishCursor | undefined,
): Promise<MyReservationsResponse> {
  const rows = await selectViews(db, visibleToReserver(db, scope))
    .where(
      and(
        eq(reservation.familyId, scope.familyId),
        eq(reservation.reserverProfileId, scope.profileId),
        eq(reservation.status, status),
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
    reservations: page.map(({ id, ...row }) => ({
      id,
      ...reservationView({ ...row, viewer: 'member' }),
    })),
    nextCursor:
      rows.length > MY_RESERVATIONS_PAGE_SIZE && last
        ? encodeCursor({ createdAt: last.reservation.createdAt, id: last.id })
        : null,
  };
}

// G-4 (R-7, R-11; FR-033): одна бронь субъекта. Желание видно, пока ссылка, по которой гость
// бронировал, активна, её вишлист не в архиве и желание в него входит (FR-042; F9 R-13). Бронь стёрта после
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
          eq(wishlist.status, 'active'),
          eq(wishlistItem.wishId, wish.id),
          eq(wishlist.ownerProfileId, wish.ownerProfileId),
        ),
      ),
  );

  const [row] = await selectViews(db, visible)
    .where(and(eq(reservation.id, guest.reservationId), eq(reservation.familyId, guest.familyId)))
    .limit(1);

  return row ? reservationView({ ...row, viewer: 'guest' }) : null;
}

// Чужая гостевая бронь, которую вправе снять актор (R-7, FR-035): желание живое и видимое —
// в вишлисте ребёнка под его управлением, у admin также в открытом ему вишлисте. Бронь участника
// условие не проходит (FR-036). Гостевая — по хешу токена, а не по пустому дарящему: обезличенную
// подаренную не снимает никто (F9 FR-035, D-47).
function foreignGuestReservation(db: Executor, scope: CancelScope) {
  const managed = managedBy(db, scope.familyId, scope.profileId);
  const access = scope.guestInShared
    ? or(sharedWith(db, scope.familyId, scope.profileId), managed)
    : managed;

  return and(
    isNotNull(reservation.guestTokenHash),
    exists(
      db
        .select({ id: wish.id })
        .from(wish)
        .where(
          and(
            eq(wish.id, reservation.wishId),
            isNull(wish.deletedAt),
            visibleWish(db, scope, access),
          ),
        ),
    ),
  );
}

// Удаление одной брони (R-4): один DELETE, желание не блокируется. Предел statement_timeout не
// снимается: DELETE — и ожидание блокировки, и последний запрос транзакции. false — 404.
async function deleteReservation(
  db: Db,
  familyId: string,
  reservationId: string,
  condition?: (tx: Tx) => SQL | undefined,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await applyLockLimits(tx);
    await lockReservationMark(tx, familyId);
    const deleted = await tx
      .delete(reservation)
      .where(
        and(eq(reservation.id, reservationId), eq(reservation.familyId, familyId), condition?.(tx)),
      )
      .returning({ id: reservation.id });

    return deleted.length > 0;
  });
}

// RS-3 (FR-007, FR-035, FR-036): своя бронь в любом состоянии желания (FR-043) или чужая гостевая; активная
// и подаренная — одинаково (F9 FR-032, FR-034).
function cancel(db: Db, scope: CancelScope, reservationId: string): Promise<boolean> {
  return deleteReservation(db, scope.familyId, reservationId, (tx) =>
    or(eq(reservation.reserverProfileId, scope.profileId), foreignGuestReservation(tx, scope)),
  );
}

// G-5 (FR-032, FR-037): бронь субъекта в любом состоянии желания и ссылки. Бронь стёрта после
// resolveReservationGuest — false (404).
function cancelForGuest(db: Db, guest: ReservationGuest): Promise<boolean> {
  return deleteReservation(db, guest.familyId, guest.reservationId);
}

// Вишлист внешнего запроса виден дарящему строки `reservation` (F9 R-7): открыт участнику, принадлежит
// ребёнку под его управлением или открыт ссылкой гостя, в том числе отозванной. `openedBefore` — срок
// открытия; управляющему не проверяется: момент получения управления не хранится (В-2).
function visibleToGiver(tx: Tx, familyId: string, openedBefore?: Date) {
  return or(
    sharedWith(tx, familyId, reservation.reserverProfileId, openedBefore),
    managedBy(tx, familyId, reservation.reserverProfileId),
    exists(
      tx
        .select({ id: shareLink.id })
        .from(shareLink)
        .where(
          and(
            eq(shareLink.id, reservation.shareLinkId),
            eq(shareLink.wishlistId, wishlist.id),
            eq(shareLink.familyId, familyId),
            openedBefore && lt(shareLink.createdAt, openedBefore),
          ),
        ),
    ),
  );
}

// Активные вишлисты семьи с живым желанием строки `reservation`, для которых верно `condition`.
function listsWithWish(tx: Tx, familyId: string, condition: SQL | undefined) {
  return tx
    .select({ id: wishlist.id })
    .from(wishlist)
    .innerJoin(
      wishlistItem,
      and(eq(wishlistItem.wishlistId, wishlist.id), eq(wishlistItem.familyId, wishlist.familyId)),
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
        eq(wishlist.familyId, familyId),
        eq(wishlist.status, 'active'),
        eq(wishlistItem.wishId, reservation.wishId),
        condition,
      ),
    );
}

// Перевод броней в «подарено» в день архива `day` (specs/011-gift-history/research.md, R-7; FR-012…FR-015).
// Вызывает только переход modules/archive: под меткой броней и блокировкой владельцев, пока вишлисты дня
// `wishlistIds` ещё активны. Бронь переводится, если:
// - её желание — в вишлисте дня, видимом дарящему; добавлено и открыто не позже чем за 7 дней;
// - нет видимого дарящему вишлиста с этим желанием и более поздним днём: он удерживает бронь, даже если
//   сам её не переведёт.
export async function giftOnArchive(
  tx: Tx,
  familyId: string,
  day: string,
  wishlistIds: readonly string[],
): Promise<void> {
  const { addedOn, openedBefore } = giftTerm(day);

  await tx
    .update(reservation)
    .set({ status: 'gifted' })
    .where(
      and(
        eq(reservation.familyId, familyId),
        eq(reservation.status, 'active'),
        exists(
          listsWithWish(
            tx,
            familyId,
            and(
              inArray(wishlist.id, [...wishlistIds]),
              lte(wishlistItem.addedOn, addedOn),
              visibleToGiver(tx, familyId, openedBefore),
            ),
          ),
        ),
        notExists(
          listsWithWish(
            tx,
            familyId,
            and(
              isNotNull(wishlist.eventId),
              gt(wishlist.archiveOn, day),
              visibleToGiver(tx, familyId),
            ),
          ),
        ),
      ),
    );
}

// E-12 (F9 R-9; FR-041, D-42): подаренные брони удаляемого профиля остаются без дарящего — отметка у
// владельца сохраняется. Активные стирает каскад `profile`. Вызывается под `lockFamily`, до `DELETE "user"`;
// запрос один и тот же при любых бронях (FR-042).
export async function anonymizeGifted(tx: Tx, familyId: string, profileId: string): Promise<void> {
  await tx
    .update(reservation)
    .set({ reserverProfileId: null })
    .where(
      and(
        eq(reservation.familyId, familyId),
        eq(reservation.reserverProfileId, profileId),
        eq(reservation.status, 'gifted'),
      ),
    );
}

export interface ReservationRepository {
  listTaken(scope: RecipientScope, wishlistId: string): Promise<UnnamedReservation[] | null>;
  listNamed(scope: NamedReservationsScope, wishlistId: string): Promise<NamedReservation[] | null>;
  listNamedOfChild(
    scope: ChildReservationsScope,
    wishlistId: string,
  ): Promise<NamedReservation[] | null>;
  reserve(scope: ReserverScope, wishId: string): Promise<ReserveResult>;
  cancel(scope: CancelScope, reservationId: string): Promise<boolean>;
  listOwn(scope: ReserverScope, after?: WishCursor): Promise<MyReservationsResponse>;
  listOwnGifted(scope: ReserverScope, after?: WishCursor): Promise<MyReservationsResponse>;
  listTakenForGuest(scope: GuestWishlistScope): Promise<string[] | null>;
  reserveAsGuest(
    scope: GuestWishlistScope,
    input: CreateGuestReservationInput,
  ): Promise<ReserveResult>;
  findForGuest(guest: ReservationGuest): Promise<ReservationView | null>;
  cancelForGuest(guest: ReservationGuest): Promise<boolean>;
}

// Соединение с БД связано заранее.
export function createReservationRepository(db: Db): ReservationRepository {
  return {
    listTaken: (scope, wishlistId) => listTaken(db, scope, wishlistId),
    listNamed: (scope, wishlistId) => listNamed(db, scope, wishlistId),
    listNamedOfChild: (scope, wishlistId) => listNamedOfChild(db, scope, wishlistId),
    reserve: (scope, wishId) => reserve(db, scope, wishId),
    cancel: (scope, reservationId) => cancel(db, scope, reservationId),
    listOwn: (scope, after) => listOwn(db, scope, 'active', after),
    listOwnGifted: (scope, after) => listOwn(db, scope, 'gifted', after),
    listTakenForGuest: (scope) => listTakenForGuest(db, scope),
    reserveAsGuest: (scope, input) => reserveAsGuest(db, scope, input),
    findForGuest: (guest) => findForGuest(db, guest),
    cancelForGuest: (guest) => cancelForGuest(db, guest),
  };
}
