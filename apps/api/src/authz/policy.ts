import { AppError } from '../plugins/errors.js';

// Единственное место проверки прав (конституция V, C12). Источник — docs/permissions.md, блоки «Семья»
// и «Пул желаний».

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
  | 'wishPool.view'
  | 'wishPool.edit';

// Таблица прав — данные: строка = действие, значение = роли, которым оно разрешено.
const PERMISSIONS: Record<Action, readonly Role[]> = {
  'member.list': ['member', 'admin'],
  'invitation.create': ['admin'],
  'invitation.list': ['admin'],
  'invitation.revoke': ['admin'],
  'passwordReset.issue': ['admin'],
  // Пул желаний: столбец «Владелец». Чужой пул вне области ownPool — 404 (specs/002-wish-pool/research.md, R-1).
  'wishPool.view': ['member', 'admin'],
  'wishPool.edit': ['member', 'admin'],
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
