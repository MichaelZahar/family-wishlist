import { describe, expect, it } from 'vitest';

import { AppError } from '../plugins/errors.js';
import {
  assertCan,
  can,
  ownPool,
  ownProfile,
  type Action,
  type Actor,
  type ProfileScope,
  type WishScope,
} from './policy.js';

// Источник: docs/permissions.md, блок «Семья». Каждая ячейка — отдельный случай (N-SEC-01).
// F7 T009: строки «Изменить роль / удалить участника…» и «Переименовать семью»
// (specs/005-admin-panel/research.md, R-6, FR-032); строки F1 переименованы по docs/permissions.md.

type Role = Actor['role'];

interface Cell {
  row: string;
  action: Action;
  role: Role;
  allowed: boolean;
}

const CHANGE_ROW = 'Изменить роль / удалить участника, в том числе admin и себя (R-FAM-01…03)';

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
    row: 'Видеть историю приглашений (R-FAM-05)',
    action: 'invitation.list',
    role: 'member',
    allowed: false,
  },
  {
    row: 'Видеть историю приглашений (R-FAM-05)',
    action: 'invitation.list',
    role: 'admin',
    allowed: true,
  },
  {
    row: 'Отозвать приглашение из истории',
    action: 'invitation.revoke',
    role: 'member',
    allowed: false,
  },
  {
    row: 'Отозвать приглашение из истории',
    action: 'invitation.revoke',
    role: 'admin',
    allowed: true,
  },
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
  // «Кроме последнего admin» — инвариант D-19 сервиса membership.ts, не ячейка authz (R-4, R-6).
  { row: CHANGE_ROW, action: 'member.changeRole', role: 'member', allowed: false },
  { row: CHANGE_ROW, action: 'member.changeRole', role: 'admin', allowed: true },
  { row: CHANGE_ROW, action: 'member.remove', role: 'member', allowed: false },
  { row: CHANGE_ROW, action: 'member.remove', role: 'admin', allowed: true },
  {
    row: 'Переименовать семью (R-FAM-06)',
    action: 'family.rename',
    role: 'member',
    allowed: false,
  },
  { row: 'Переименовать семью (R-FAM-06)', action: 'family.rename', role: 'admin', allowed: true },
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
  it('T009 F7 N-SEC-01 покрыты все 16 ячеек: 8 действий × 2 роли', () => {
    const keys = new Set(CELLS.map((cell) => `${cell.action}:${cell.role}`));

    expect(CELLS).toHaveLength(16);
    expect(keys.size).toBe(16);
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

// F4 T012: docs/permissions.md, блоки «Вишлисты» и «События и напоминания», столбец «Владелец»
// (specs/003-wishlists/research.md, R-1, R-22). Ячейки «Член семьи» ❌ и «admin» ❌ проверяются
// в тестах API через expectIsolated: роль действие разрешает, чужой профиль вне области ownProfile.

const WISHLIST_EVENT_OWNER_CELLS: OwnerCell[] = [
  { row: 'Вишлисты: Видеть вишлист', action: 'wishlist.view', role: 'member' },
  { row: 'Вишлисты: Видеть вишлист', action: 'wishlist.view', role: 'admin' },
  { row: 'Вишлисты: Создать / изменить / удалить', action: 'wishlist.edit', role: 'member' },
  { row: 'Вишлисты: Создать / изменить / удалить', action: 'wishlist.edit', role: 'admin' },
  { row: 'События и напоминания: Видеть события', action: 'event.view', role: 'member' },
  { row: 'События и напоминания: Видеть события', action: 'event.view', role: 'admin' },
  {
    row: 'События и напоминания: Создать / изменить / удалить событие',
    action: 'event.edit',
    role: 'member',
  },
  {
    row: 'События и напоминания: Создать / изменить / удалить событие',
    action: 'event.edit',
    role: 'admin',
  },
];

describe('F4 T012 N-SEC-01 матрица прав «Вишлисты», «События и напоминания», столбец «Владелец»', () => {
  it.each(WISHLIST_EVENT_OWNER_CELLS)(
    'F4 T012 R-1 «Владелец» ✅ «$row» ($action), $role → can = true',
    ({ action, role }) => {
      expect(can(actorWith(role), action)).toBe(true);
    },
  );

  it.each(WISHLIST_EVENT_OWNER_CELLS)(
    'F4 T012 R-1 «Владелец» ✅ «$row» ($action), $role → assertCan не бросает',
    ({ action, role }) => {
      expect(() => assertCan(actorWith(role), action)).not.toThrow();
    },
  );

  it('F4 T012 N-SEC-01 покрыты 8 ячеек: 4 действия × 2 роли', () => {
    const keys = new Set(WISHLIST_EVENT_OWNER_CELLS.map((cell) => `${cell.action}:${cell.role}`));

    expect(keys.size).toBe(8);
  });
});

describe('F4 T012 R-1 область ownProfile', () => {
  it.each(['member', 'admin'] as const)(
    'F4 T012 R-1 «Владелец»: ownProfile(%s) — familyId и profileId актора',
    (role) => {
      const actor = actorWith(role);

      expect(ownProfile(actor)).toEqual({
        familyId: actor.familyId,
        profileId: actor.profileId,
      });
    },
  );

  it('F4 T012 R-1: область зависит только от актора — другой профиль, другая область', () => {
    const owner = actorWith('member');
    const other: Actor = { ...owner, profileId: '00000000-0000-4000-8000-000000000004' };

    expect(ownProfile(other)).toEqual({
      familyId: owner.familyId,
      profileId: '00000000-0000-4000-8000-000000000004',
    });
    expect(ownProfile(other)).not.toEqual(ownProfile(owner));
  });

  it('F4 T012 R-1: объектный литерал не присваивается брендированному ProfileScope', () => {
    // @ts-expect-error ProfileScope создаёт только authz через ownProfile (R-1).
    const forged: ProfileScope = { familyId: 'f', profileId: 'p' };

    expect(forged).toBeDefined();
  });
});
