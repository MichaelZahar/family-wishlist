import { describe, expect, it } from 'vitest';

import { AppError } from '../plugins/errors.js';
import { assertCan, can, type Action, type Actor } from './policy.js';

// Источник: docs/permissions.md, блок «Семья». Каждая ячейка — отдельный случай (N-SEC-01).

type Role = Actor['role'];

interface Cell {
  row: string;
  action: Action;
  role: Role;
  allowed: boolean;
}

const CELLS: Cell[] = [
  {
    row: 'Видеть список участников (имя, роль)',
    action: 'member.list',
    role: 'member',
    allowed: true,
  },
  {
    row: 'Видеть список участников (имя, роль)',
    action: 'member.list',
    role: 'admin',
    allowed: true,
  },
  { row: 'Пригласить участника', action: 'invitation.create', role: 'member', allowed: false },
  { row: 'Пригласить участника', action: 'invitation.create', role: 'admin', allowed: true },
  {
    row: 'Видеть список действующих приглашений',
    action: 'invitation.list',
    role: 'member',
    allowed: false,
  },
  {
    row: 'Видеть список действующих приглашений',
    action: 'invitation.list',
    role: 'admin',
    allowed: true,
  },
  { row: 'Отозвать приглашение', action: 'invitation.revoke', role: 'member', allowed: false },
  { row: 'Отозвать приглашение', action: 'invitation.revoke', role: 'admin', allowed: true },
  {
    row: 'Выпустить ссылку сброса пароля участнику',
    action: 'passwordReset.issue',
    role: 'member',
    allowed: false,
  },
  {
    row: 'Выпустить ссылку сброса пароля участнику',
    action: 'passwordReset.issue',
    role: 'admin',
    allowed: true,
  },
];

function actorWith(role: Role): Actor {
  return {
    userId: '00000000-0000-4000-8000-000000000001',
    profileId: '00000000-0000-4000-8000-000000000002',
    familyId: '00000000-0000-4000-8000-000000000003',
    role,
  };
}

describe('T014 N-SEC-01 матрица прав «Семья»: can', () => {
  it.each(CELLS)(
    'T014 N-SEC-01 «$row» ($action), $role → can = $allowed',
    ({ action, role, allowed }) => {
      expect(can(actorWith(role), action)).toBe(allowed);
    },
  );
});

describe('T014 N-SEC-01 матрица прав «Семья»: assertCan', () => {
  it.each(CELLS.filter((cell) => cell.allowed))(
    'T014 N-SEC-01 «$row» ($action), $role → assertCan не бросает',
    ({ action, role }) => {
      expect(() => assertCan(actorWith(role), action)).not.toThrow();
    },
  );

  it.each(CELLS.filter((cell) => !cell.allowed))(
    'T014 N-SEC-01 FR-012 «$row» ($action), $role → assertCan бросает AppError FORBIDDEN',
    ({ action, role }) => {
      let thrown: unknown;
      try {
        assertCan(actorWith(role), action);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(AppError);
      expect((thrown as AppError).code).toBe('FORBIDDEN');
      expect((thrown as AppError).statusCode).toBe(403);
    },
  );
});

describe('T014 полнота матрицы', () => {
  it('T014 N-SEC-01 покрыты все 10 ячеек: 5 действий × 2 роли', () => {
    const keys = new Set(CELLS.map((cell) => `${cell.action}:${cell.role}`));

    expect(CELLS).toHaveLength(10);
    expect(keys.size).toBe(10);
  });
});
