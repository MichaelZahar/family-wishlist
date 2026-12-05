import { describe, expect, it } from 'vitest';

import { AppError } from '../plugins/errors.js';
import { assertCan, can, ownPool, type Action, type Actor, type WishScope } from './policy.js';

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

// F2 T009: docs/permissions.md, блок «Пул желаний», столбец «Владелец» (research.md, R-1, R-18).
// Ячейки «Член семьи» ❌ и «admin» ❌ проверяются в тестах API через expectIsolated (R-1,
// «Перенос столбцов матрицы»): роль действие разрешает, чужой пул вне области ownPool.

interface OwnerCell {
  row: string;
  action: Action;
  role: Role;
}

const WISH_POOL_OWNER_CELLS: OwnerCell[] = [
  { row: 'Видеть весь пул', action: 'wishPool.view', role: 'member' },
  { row: 'Видеть весь пул', action: 'wishPool.view', role: 'admin' },
  { row: 'Создать / изменить / удалить желание', action: 'wishPool.edit', role: 'member' },
  { row: 'Создать / изменить / удалить желание', action: 'wishPool.edit', role: 'admin' },
];

describe('F2 T009 N-SEC-01 матрица прав «Пул желаний», столбец «Владелец»', () => {
  it.each(WISH_POOL_OWNER_CELLS)(
    'F2 T009 R-1 «Владелец» ✅ «$row» ($action), $role → can = true',
    ({ action, role }) => {
      expect(can(actorWith(role), action)).toBe(true);
    },
  );

  it.each(WISH_POOL_OWNER_CELLS)(
    'F2 T009 R-1 «Владелец» ✅ «$row» ($action), $role → assertCan не бросает',
    ({ action, role }) => {
      expect(() => assertCan(actorWith(role), action)).not.toThrow();
    },
  );

  it('F2 T009 N-SEC-01 покрыты 4 ячейки: 2 действия × 2 роли', () => {
    const keys = new Set(WISH_POOL_OWNER_CELLS.map((cell) => `${cell.action}:${cell.role}`));

    expect(keys.size).toBe(4);
  });
});

describe('F2 T009 R-1 область ownPool', () => {
  it.each(['member', 'admin'] as const)(
    'F2 T009 R-1 «Владелец»: ownPool(%s) — familyId и ownerProfileId актора',
    (role) => {
      const actor = actorWith(role);

      expect(ownPool(actor)).toEqual({
        familyId: actor.familyId,
        ownerProfileId: actor.profileId,
      });
    },
  );

  it('F2 T009 R-1: область зависит только от актора — другой профиль, другая область', () => {
    const owner = actorWith('member');
    const other: Actor = { ...owner, profileId: '00000000-0000-4000-8000-000000000004' };

    expect(ownPool(other)).toEqual({
      familyId: owner.familyId,
      ownerProfileId: '00000000-0000-4000-8000-000000000004',
    });
    expect(ownPool(other)).not.toEqual(ownPool(owner));
  });

  it('F2 T009 R-1: объектный литерал не присваивается брендированному WishScope', () => {
    // @ts-expect-error WishScope создаёт только authz через ownPool (R-1).
    const forged: WishScope = { familyId: 'f', ownerProfileId: 'p' };

    expect(forged).toBeDefined();
  });
});
