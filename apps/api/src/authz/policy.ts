import { AppError } from '../plugins/errors.js';

// Единственное место проверки прав (конституция V, C12). Источник — docs/permissions.md, блоки «Семья»,
// «Пул желаний», «Вишлисты», «Брони», «События и напоминания».

export type Role = 'admin' | 'member';

export type Actor = {
  userId: string;
  profileId: string;
  familyId: string;
  role: Role;
};

export type Action =
  | 'member.list'
  | 'invitation.create'
  | 'invitation.list'
  | 'invitation.revoke'
  | 'passwordReset.issue'
  | 'member.changeRole'
  | 'member.remove'
  | 'family.rename'
  | 'childProfile.list'
  | 'childProfile.create'
  | 'childProfile.rename'
  | 'childProfile.changeManager'
  | 'childProfile.delete'
  | 'wishPool.view'
  | 'wishPool.edit'
  | 'wishlist.view'
  | 'wishlist.edit'
  | 'event.view'
  | 'event.edit'
  | 'wishlistAccess.view'
  | 'wishlistShare.edit'
  | 'shareLink.edit'
  | 'reminder.view'
  | 'reminder.hide'
  | 'feed.view'
  | 'reservation.view'
  | 'reservation.create'
  | 'reservation.viewOwn'
  | 'reservation.cancel'
  | 'giftNote.view'
  | 'giftNote.edit';

declare const guestBrand: unique symbol;

// Субъект «гость» — третий тип субъекта (ADR-005, ADR-009; specs/006-wishlist-access/research.md, R-2).
// Брендированный тип: единственный конструктор вне тестов — resolveGuest
// (apps/api/src/modules/public/guest.ts, S-5). Actor не меняется: поля kind у пользователя нет.
export type Guest = {
  readonly kind: 'guest';
  readonly shareLinkId: string;
  readonly wishlistId: string;
  readonly familyId: string;
  readonly [guestBrand]: true;
};

declare const reservationGuestBrand: unique symbol;

// Субъект «гость по токену брони» (specs/010-reservations/research.md, R-7): права только на одну
// бронь. Отдельный от Guest: гость ссылки права отмены не получает. Брендированный тип: единственный
// конструктор вне тестов — resolveReservationGuest (apps/api/src/modules/public/reservation-guest.ts).
export type ReservationGuest = {
  readonly kind: 'reservationGuest';
  readonly reservationId: string;
  readonly familyId: string;
  readonly [reservationGuestBrand]: true;
};

export type Subject = Actor | Guest | ReservationGuest;

export function isGuest(subject: Subject): subject is Guest {
  return 'kind' in subject && subject.kind === 'guest';
}

type SubjectKey = Role | Guest['kind'] | ReservationGuest['kind'];

// Таблица прав — данные: строка = действие, значение = роли и виды гостя, которым оно разрешено.
const PERMISSIONS: Record<Action, readonly SubjectKey[]> = {
  'member.list': ['member', 'admin'],
  'invitation.create': ['admin'],
  'invitation.list': ['admin'],
  'invitation.revoke': ['admin'],
  'passwordReset.issue': ['admin'],
  // docs/permissions.md, «Семья»: «Изменить роль / удалить участника…», «Переименовать семью»
  // (specs/005-admin-panel/research.md, R-6). «Кроме последнего admin» — инвариант D-19
  // в modules/family/membership.ts (R-4), не право.
  'member.changeRole': ['admin'],
  'member.remove': ['admin'],
  'family.rename': ['admin'],
  // docs/permissions.md, «Семья» — строки детских профилей (specs/007-child-profiles/research.md, R-3).
  // «Изменить имя»: «только управляющий» у member — область childProfilesOf, не роль (FR-034).
  'childProfile.list': ['member', 'admin'],
  'childProfile.create': ['admin'],
  'childProfile.rename': ['member', 'admin'],
  'childProfile.changeManager': ['admin'],
  'childProfile.delete': ['admin'],
  // Пул желаний: столбец «Владелец». Чужой пул вне области poolScope — 404 (specs/002-wish-pool/research.md, R-1).
  'wishPool.view': ['member', 'admin'],
  'wishPool.edit': ['member', 'admin'],
  // Вишлисты, события: столбец «Владелец». Чужой профиль вне области profileScope — 404
  // (specs/003-wishlists/research.md, R-1, R-22).
  // F5 R-2: «Видеть вишлист», «Видеть событие открытого вишлиста», «Видеть желание внутри открытого
  // вишлиста» — столбец «Гость» ✅: только G-1, только вишлист своей ссылки (область guestWishlist).
  'wishlist.view': ['member', 'admin', 'guest'],
  'wishlist.edit': ['member', 'admin'],
  'event.view': ['member', 'admin'],
  'event.edit': ['member', 'admin'],
  // F5 R-2: «Видеть получателей и ссылку вишлиста», «Открыть пользователю / отозвать»,
  // «Создать / отозвать ссылку» — столбец «Владелец»; вишлист вне области profileScope — 404.
  'wishlistAccess.view': ['member', 'admin'],
  'wishlistShare.edit': ['member', 'admin'],
  'shareLink.edit': ['member', 'admin'],
  // docs/permissions.md, «События и напоминания»: «Получать напоминание», «Скрыть своё напоминание»
  // (specs/008-event-reminders/research.md, R-6). «Только если вишлист открыт ему» — область
  // recipientOf, не право.
  'reminder.view': ['member', 'admin'],
  'reminder.hide': ['member', 'admin'],
  // docs/permissions.md, «Вишлисты»: «Видеть ленту изменений» — FD-1…FD-3
  // (specs/009-updates-feed/research.md, R-13). «Только если вишлист открыт ему» — область
  // recipientOf, не право.
  'feed.view': ['member', 'admin'],
  // docs/permissions.md, «Брони» (specs/010-reservations/research.md, R-7). Чьи брони и желания
  // доступны, видны ли имена — области reserverOf, namedReservationsOf, childReservations,
  // cancellableBy, не право.
  'reservation.view': ['member', 'admin', 'guest'],
  'reservation.create': ['member', 'admin', 'guest'],
  'reservation.viewOwn': ['member', 'admin', 'reservationGuest'],
  'reservation.cancel': ['member', 'admin', 'reservationGuest'],
  // docs/permissions.md, «Идеи подарков» (F16, D-63). «Только автор» — область giftNotesOf, не право:
  // роль admin доступа к чужим идеям не даёт.
  'giftNote.view': ['member', 'admin'],
  'giftNote.edit': ['member', 'admin'],
};

export function can(subject: Subject, action: Action): boolean {
  const key: SubjectKey = 'kind' in subject ? subject.kind : subject.role;

  return PERMISSIONS[action].includes(key);
}

export function assertCan(subject: Subject, action: Action): void {
  if (!can(subject, action)) {
    throw new AppError('FORBIDDEN');
  }
}

declare const selectedProfileBrand: unique symbol;

// Выбранный профиль (specs/007-child-profiles/research.md, R-2, R-3): свой профиль актора
// (`managerProfileId: null`) или детский профиль под его управлением (`managerProfileId` —
// profileId актора). Брендированный тип: единственный конструктор вне тестов —
// resolveSelectedProfile (apps/api/src/authz/selected-profile.ts).
export type SelectedProfile = {
  readonly familyId: string;
  readonly profileId: string;
  readonly managerProfileId: string | null;
  readonly [selectedProfileBrand]: true;
};

declare const wishScopeBrand: unique symbol;

// Область поиска желаний: пул выбранного профиля (R-1, ✅ Q-30; F8 R-3). Брендированный тип —
// значение создаёт только authz через poolScope; репозиторий желаний принимает его первым аргументом.
// F14 R-3, S-5: `managerProfileId` — как у ProfileScope; его сверяет lockOwnerProfile.
export type WishScope = {
  readonly familyId: string;
  readonly ownerProfileId: string;
  readonly managerProfileId: string | null;
  readonly [wishScopeBrand]: true;
};

// Пул выбранного профиля (F8 R-3): прежнее условие F2 для владельца — выбранного профиля.
export function poolScope(selected: SelectedProfile): WishScope {
  return {
    familyId: selected.familyId,
    ownerProfileId: selected.profileId,
    managerProfileId: selected.managerProfileId,
  } as WishScope;
}

declare const profileScopeBrand: unique symbol;

// Область поиска вишлистов и событий: выбранный профиль (specs/003-wishlists/research.md, R-1;
// ✅ Q-40, ✅ Q-41; F8 R-3). Брендированный тип — значение создаёт только authz через profileScope;
// репозитории вишлистов и событий принимают его первым аргументом.
// F8 R-3, R-7: `managerProfileId` — управляющий, если выбран детский профиль; `null` — свой профиль.
// Используется в lockOwnerProfile (F14 R-3) и в L-12 (исключение управляющего из получателей).
export type ProfileScope = {
  readonly familyId: string;
  readonly profileId: string;
  readonly managerProfileId: string | null;
  readonly [profileScopeBrand]: true;
};

// Вишлисты и события выбранного профиля (F8 R-3): прежнее условие F4, F5 для владельца —
// выбранного профиля.
export function profileScope(selected: SelectedProfile): ProfileScope {
  return {
    familyId: selected.familyId,
    profileId: selected.profileId,
    managerProfileId: selected.managerProfileId,
  } as ProfileScope;
}

// Профиль — владелец области пула или вишлистов.
export function ownerProfileIdOf(scope: ProfileScope | WishScope): string {
  return 'ownerProfileId' in scope ? scope.ownerProfileId : scope.profileId;
}

declare const childScopeBrand: unique symbol;

// Область поиска детских профилей CH-3 (F8 R-3, R-8): admin — все детские профили семьи
// (`managerProfileId: null`); member — только под своим управлением (FR-034).
export type ChildScope = {
  readonly familyId: string;
  readonly managerProfileId: string | null;
  readonly [childScopeBrand]: true;
};

export function childProfilesOf(actor: Actor): ChildScope {
  return {
    familyId: actor.familyId,
    managerProfileId: actor.role === 'admin' ? null : actor.profileId,
  } as ChildScope;
}

declare const recipientScopeBrand: unique symbol;

// Область поиска вишлистов, открытых пользователю: строки wishlist_share профиля актора
// (specs/006-wishlist-access/research.md, R-2). Отдельный бренд: область владельца profileScope
// сюда не подставляется. Репозиторий SH-1, SH-2 принимает её первым аргументом.
export type RecipientScope = {
  readonly familyId: string;
  readonly profileId: string;
  readonly [recipientScopeBrand]: true;
};

export function recipientOf(actor: Actor): RecipientScope {
  return { familyId: actor.familyId, profileId: actor.profileId } as RecipientScope;
}

declare const guestWishlistScopeBrand: unique symbol;

// Область гостя: только вишлист активной ссылки, по которой установлен субъект (R-2, R-4).
// Репозиторий G-1 принимает её первым аргументом.
export type GuestWishlistScope = {
  readonly familyId: string;
  readonly wishlistId: string;
  readonly shareLinkId: string;
  readonly [guestWishlistScopeBrand]: true;
};

export function guestWishlist(guest: Guest): GuestWishlistScope {
  return {
    familyId: guest.familyId,
    wishlistId: guest.wishlistId,
    shareLinkId: guest.shareLinkId,
  } as GuestWishlistScope;
}

declare const reserverScopeBrand: unique symbol;

// Область дарящего (specs/010-reservations/research.md, R-7): RS-1 — желания, видимые актору
// (вишлист открыт ему или принадлежит ребёнку под его управлением), RS-2 — его брони.
// Запрос RS-1 ДОЛЖЕН содержать `wish.owner_profile_id <> profileId` (D-05, I-3).
export type ReserverScope = {
  readonly familyId: string;
  readonly profileId: string;
  readonly [reserverScopeBrand]: true;
};

export function reserverOf(actor: Actor): ReserverScope {
  return { familyId: actor.familyId, profileId: actor.profileId } as ReserverScope;
}

declare const namedReservationsScopeBrand: unique symbol;

// Область SH-3 с именами дарящих: только admin-получатель (F6 R-6, R-7). `null` — имена не видны,
// SH-3 читает область recipientOf без столбцов имени (FR-019).
export type NamedReservationsScope = {
  readonly familyId: string;
  readonly profileId: string;
  readonly [namedReservationsScopeBrand]: true;
};

export function namedReservationsOf(actor: Actor): NamedReservationsScope | null {
  if (actor.role !== 'admin') return null;

  return { familyId: actor.familyId, profileId: actor.profileId } as NamedReservationsScope;
}

declare const childReservationsScopeBrand: unique symbol;

// Область L-16: вишлисты детского профиля `profileId` под управлением `managerProfileId` (F6 R-7).
// `null` — свой профиль: владелец броней не видит (C13, FR-013), роут отвечает 404.
export type ChildReservationsScope = {
  readonly familyId: string;
  readonly profileId: string;
  readonly managerProfileId: string;
  readonly [childReservationsScopeBrand]: true;
};

export function childReservations(selected: SelectedProfile): ChildReservationsScope | null {
  if (selected.managerProfileId === null) return null;

  return {
    familyId: selected.familyId,
    profileId: selected.profileId,
    managerProfileId: selected.managerProfileId,
  } as ChildReservationsScope;
}

declare const cancelScopeBrand: unique symbol;

// Область отмены RS-3 (F6 R-7): своя бронь; гостевая бронь желания ребёнка под управлением актора;
// при `guestInShared` (только admin) — гостевая бронь желания из открытого актору вишлиста
// (FR-035, FR-036). Обе чужие ветви запроса ДОЛЖНЫ содержать `wish.owner_profile_id <> profileId`
// (D-05, I-3).
export type CancelScope = {
  readonly familyId: string;
  readonly profileId: string;
  readonly guestInShared: boolean;
  readonly [cancelScopeBrand]: true;
};

export function cancellableBy(actor: Actor): CancelScope {
  return {
    familyId: actor.familyId,
    profileId: actor.profileId,
    guestInShared: actor.role === 'admin',
  } as CancelScope;
}

declare const giftNoteScopeBrand: unique symbol;

// Область идей подарков и запомненных имён: только их автор — сам актор (F16, D-63, FR-001). GN-7
// по ней же находит вишлист: открыт актору или принадлежит ребёнку под его управлением.
export type GiftNoteScope = {
  readonly familyId: string;
  readonly authorProfileId: string;
  readonly [giftNoteScopeBrand]: true;
};

export function giftNotesOf(actor: Actor): GiftNoteScope {
  return { familyId: actor.familyId, authorProfileId: actor.profileId } as GiftNoteScope;
}
