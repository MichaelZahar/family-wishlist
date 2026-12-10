import { AppError } from '../plugins/errors.js';

// Единственное место проверки прав (конституция V, C12). Источник — docs/permissions.md, блоки «Семья»,
// «Пул желаний», «Вишлисты», «События и напоминания».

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
  | 'wishPool.view'
  | 'wishPool.edit'
  | 'wishlist.view'
  | 'wishlist.edit'
  | 'event.view'
  | 'event.edit'
  | 'wishlistAccess.view'
  | 'wishlistShare.edit'
  | 'shareLink.edit';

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

export type Subject = Actor | Guest;

export function isGuest(subject: Subject): subject is Guest {
  return 'kind' in subject && subject.kind === 'guest';
}

type SubjectKey = Role | 'guest';

// Таблица прав — данные: строка = действие, значение = роли и 'guest', которым оно разрешено.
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
  // Пул желаний: столбец «Владелец». Чужой пул вне области ownPool — 404 (specs/002-wish-pool/research.md, R-1).
  'wishPool.view': ['member', 'admin'],
  'wishPool.edit': ['member', 'admin'],
  // Вишлисты, события: столбец «Владелец». Чужой профиль вне области ownProfile — 404
  // (specs/003-wishlists/research.md, R-1, R-22).
  // F5 R-2: «Видеть вишлист», «Видеть событие открытого вишлиста», «Видеть желание внутри открытого
  // вишлиста» — столбец «Гость» ✅: только G-1, только вишлист своей ссылки (область guestWishlist).
  'wishlist.view': ['member', 'admin', 'guest'],
  'wishlist.edit': ['member', 'admin'],
  'event.view': ['member', 'admin'],
  'event.edit': ['member', 'admin'],
  // F5 R-2: «Видеть получателей и ссылку вишлиста», «Открыть пользователю / отозвать»,
  // «Создать / отозвать ссылку» — столбец «Владелец»; вишлист вне области ownProfile — 404.
  'wishlistAccess.view': ['member', 'admin'],
  'wishlistShare.edit': ['member', 'admin'],
  'shareLink.edit': ['member', 'admin'],
};

export function can(subject: Subject, action: Action): boolean {
  const key: SubjectKey = isGuest(subject) ? 'guest' : subject.role;

  return PERMISSIONS[action].includes(key);
}

export function assertCan(subject: Subject, action: Action): void {
  if (!can(subject, action)) {
    throw new AppError('FORBIDDEN');
  }
}

declare const wishScopeBrand: unique symbol;

// Область поиска желаний: только свой пул (R-1, ✅ Q-30). Брендированный тип — значение создаёт
// только authz через ownPool; репозиторий желаний принимает его первым аргументом.
export type WishScope = {
  readonly familyId: string;
  readonly ownerProfileId: string;
  readonly [wishScopeBrand]: true;
};

export function ownPool(actor: Actor): WishScope {
  return { familyId: actor.familyId, ownerProfileId: actor.profileId } as WishScope;
}

declare const profileScopeBrand: unique symbol;

// Область поиска вишлистов и событий: только свой профиль (specs/003-wishlists/research.md, R-1;
// ✅ Q-40, ✅ Q-41). Брендированный тип — значение создаёт только authz через ownProfile;
// репозитории вишлистов и событий принимают его первым аргументом.
export type ProfileScope = {
  readonly familyId: string;
  readonly profileId: string;
  readonly [profileScopeBrand]: true;
};

export function ownProfile(actor: Actor): ProfileScope {
  return { familyId: actor.familyId, profileId: actor.profileId } as ProfileScope;
}

declare const recipientScopeBrand: unique symbol;

// Область поиска вишлистов, открытых пользователю: строки wishlist_share профиля актора
// (specs/006-wishlist-access/research.md, R-2). Отдельный бренд: область владельца ownProfile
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
