import { AppError } from '../plugins/errors.js';

// Единственное место проверки прав (конституция V, C12). Источник — docs/permissions.md, блок «Семья».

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
  | 'passwordReset.issue';

// Таблица прав — данные: строка = действие, значение = роли, которым оно разрешено.
const PERMISSIONS: Record<Action, readonly Role[]> = {
  'member.list': ['member', 'admin'],
  'invitation.create': ['admin'],
  'invitation.list': ['admin'],
  'invitation.revoke': ['admin'],
  'passwordReset.issue': ['admin'],
};

export function can(actor: Actor, action: Action): boolean {
  return PERMISSIONS[action].includes(actor.role);
}

export function assertCan(actor: Actor, action: Action): void {
  if (!can(actor, action)) {
    throw new AppError('FORBIDDEN');
  }
}
