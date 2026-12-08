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
  | 'event.edit';

// Таблица прав — данные: строка = действие, значение = роли, которым оно разрешено.
const PERMISSIONS: Record<Action, readonly Role[]> = {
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
  'wishlist.view': ['member', 'admin'],
  'wishlist.edit': ['member', 'admin'],
  'event.view': ['member', 'admin'],
  'event.edit': ['member', 'admin'],
};

export function can(actor: Actor, action: Action): boolean {
  return PERMISSIONS[action].includes(actor.role);
}

export function assertCan(actor: Actor, action: Action): void {
  if (!can(actor, action)) {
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
