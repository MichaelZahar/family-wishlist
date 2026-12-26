import { describe, expect, it } from 'vitest';

import { AppError } from '../plugins/errors.js';
import * as policy from './policy.js';
import {
  assertCan,
  can,
  cancellableBy,
  childProfilesOf,
  childReservations,
  guestWishlist,
  isGuest,
  namedReservationsOf,
  poolScope,
  profileScope,
  recipientOf,
  reserverOf,
  type Action,
  type Actor,
  type ChildScope,
  type Guest,
  type ProfileScope,
  type ReservationGuest,
  type SelectedProfile,
  type Subject,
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

// SelectedProfile создаёт только resolveSelectedProfile (F8 R-3; тест — selected-profile.test.ts);
// чистые функции областей проверяются на значении, построенном приведением типа, как гость F5.
function ownSelected(actor: Actor): SelectedProfile {
  return {
    familyId: actor.familyId,
    profileId: actor.profileId,
    managerProfileId: null,
  } as SelectedProfile;
}

const CHILD_PROFILE_ID = '00000000-0000-4000-8000-000000000005';

function childSelected(manager: Actor): SelectedProfile {
  return {
    familyId: manager.familyId,
    profileId: CHILD_PROFILE_ID,
    managerProfileId: manager.profileId,
  } as SelectedProfile;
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

// F8 T008: ownPool(actor) заменён poolScope(selected) (specs/007-child-profiles/research.md, R-3):
// проверки F2 T009 — для своего профиля (`managerProfileId: null`).
describe('F2 T009, F8 T008 R-1, R-3 область poolScope своего профиля', () => {
  it.each(['member', 'admin'] as const)(
    'F2 T009 R-1 «Владелец»: poolScope(свой профиль %s) — familyId и ownerProfileId актора; F14 T010 S-5: managerProfileId: null',
    (role) => {
      const actor = actorWith(role);

      expect(poolScope(ownSelected(actor))).toEqual({
        familyId: actor.familyId,
        ownerProfileId: actor.profileId,
        managerProfileId: null,
      });
    },
  );

  it('F2 T009 R-1: область зависит только от профиля — другой профиль, другая область', () => {
    const owner = actorWith('member');
    const other: Actor = { ...owner, profileId: '00000000-0000-4000-8000-000000000004' };

    expect(poolScope(ownSelected(other))).toEqual({
      familyId: owner.familyId,
      ownerProfileId: '00000000-0000-4000-8000-000000000004',
      managerProfileId: null,
    });
    expect(poolScope(ownSelected(other))).not.toEqual(poolScope(ownSelected(owner)));
  });

  it('F2 T009 R-1: объектный литерал не присваивается брендированному WishScope', () => {
    // @ts-expect-error WishScope создаёт только authz через poolScope (R-1, F8 R-3).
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

// F8 T008: ownProfile(actor) заменён profileScope(selected) (specs/007-child-profiles/research.md,
// R-3): проверки F4 T012 — для своего профиля (`managerProfileId: null`).
describe('F4 T012, F8 T008 R-1, R-3 область profileScope своего профиля', () => {
  it.each(['member', 'admin'] as const)(
    'F4 T012 R-1 «Владелец»: profileScope(свой профиль %s) — familyId и profileId актора, managerProfileId: null',
    (role) => {
      const actor = actorWith(role);

      expect(profileScope(ownSelected(actor))).toEqual({
        familyId: actor.familyId,
        profileId: actor.profileId,
        managerProfileId: null,
      });
    },
  );

  it('F4 T012 R-1: область зависит только от профиля — другой профиль, другая область', () => {
    const owner = actorWith('member');
    const other: Actor = { ...owner, profileId: '00000000-0000-4000-8000-000000000004' };

    expect(profileScope(ownSelected(other))).toEqual({
      familyId: owner.familyId,
      profileId: '00000000-0000-4000-8000-000000000004',
      managerProfileId: null,
    });
    expect(profileScope(ownSelected(other))).not.toEqual(profileScope(ownSelected(owner)));
  });

  it('F4 T012 R-1: объектный литерал не присваивается брендированному ProfileScope', () => {
    // @ts-expect-error ProfileScope создаёт только authz через profileScope (R-1, F8 R-3).
    const forged: ProfileScope = { familyId: 'f', profileId: 'p' };

    expect(forged).toBeDefined();
  });
});

// F5 T012: docs/permissions.md, блоки «Вишлисты» и «Пул желаний» (specs/006-wishlist-access/
// research.md, R-2, R-22; N-SEC-01). Субъект «гость» — третий тип субъекта (ADR-005, ADR-009).
// Столбцы «Получатель», «Член семьи», «admin» без доступа проверяются в тестах API: роль действие
// разрешает, вишлист вне области recipientOf / ownProfile — 404.

// Гость создаётся только resolveGuest (S-5); тест строит значение приведением типа.
function guestSubject(): Guest {
  return {
    kind: 'guest',
    shareLinkId: '00000000-0000-4000-8000-000000000011',
    wishlistId: '00000000-0000-4000-8000-000000000012',
    familyId: '00000000-0000-4000-8000-000000000013',
  } as Guest;
}

type SubjectKind = Role | 'guest';

function subjectOf(kind: SubjectKind): Subject {
  return kind === 'guest' ? guestSubject() : actorWith(kind);
}

interface SubjectCell {
  row: string;
  action: Action;
  subject: SubjectKind;
  allowed: boolean;
}

const F5_ROWS: { row: string; action: Action; allowed: Record<SubjectKind, boolean> }[] = [
  {
    row: 'Вишлисты: Видеть вишлист; Видеть событие открытого вишлиста; Пул желаний: Видеть желание внутри открытого вишлиста',
    action: 'wishlist.view',
    allowed: { member: true, admin: true, guest: true },
  },
  {
    row: 'Вишлисты: Видеть получателей и ссылку вишлиста',
    action: 'wishlistAccess.view',
    allowed: { member: true, admin: true, guest: false },
  },
  {
    row: 'Вишлисты: Открыть пользователю / отозвать',
    action: 'wishlistShare.edit',
    allowed: { member: true, admin: true, guest: false },
  },
  {
    row: 'Вишлисты: Создать / отозвать ссылку',
    action: 'shareLink.edit',
    allowed: { member: true, admin: true, guest: false },
  },
];

const F5_CELLS: SubjectCell[] = F5_ROWS.flatMap(({ row, action, allowed }) =>
  (['member', 'admin', 'guest'] as const).map((subject) => ({
    row,
    action,
    subject,
    allowed: allowed[subject],
  })),
);

// Все ключи Action F1–F8, F14, F15 и F16. Record<Action, true> не даёт пропустить действие: новое действие без
// строки здесь — ошибка tsc.
const ALL_ACTIONS: Record<Action, true> = {
  'member.list': true,
  'invitation.create': true,
  'invitation.list': true,
  'invitation.revoke': true,
  'passwordReset.issue': true,
  'member.changeRole': true,
  'member.remove': true,
  'family.rename': true,
  'wishPool.view': true,
  'wishPool.edit': true,
  'wishlist.view': true,
  'wishlist.edit': true,
  'event.view': true,
  'event.edit': true,
  'wishlistAccess.view': true,
  'wishlistShare.edit': true,
  'shareLink.edit': true,
  // F8 T008: specs/007-child-profiles/research.md, R-3.
  'childProfile.list': true,
  'childProfile.create': true,
  'childProfile.rename': true,
  'childProfile.changeManager': true,
  'childProfile.delete': true,
  // F15 T007: specs/008-event-reminders/research.md, R-6.
  'reminder.view': true,
  'reminder.hide': true,
  // F14 T008: specs/009-updates-feed/research.md, R-13.
  'feed.view': true,
  // F6 T012: specs/010-reservations/research.md, R-7.
  'reservation.view': true,
  'reservation.create': true,
  'reservation.viewOwn': true,
  'reservation.cancel': true,
  // F16 T002: specs/016-gift-notes/plan.md.
  'giftNote.view': true,
  'giftNote.edit': true,
};

// F6 T012: столбец «Гость», гость ссылки — ровно три права (specs/010-reservations/research.md, R-7).
const LINK_GUEST_ACTIONS: readonly Action[] = [
  'wishlist.view',
  'reservation.view',
  'reservation.create',
];

function expectForbidden(run: () => void): void {
  let thrown: unknown;
  try {
    run();
  } catch (error) {
    thrown = error;
  }

  expect(thrown).toBeInstanceOf(AppError);
  expect((thrown as AppError).code).toBe('FORBIDDEN');
  expect((thrown as AppError).statusCode).toBe(403);
}

describe('F5 T012 N-SEC-01 матрица прав «Вишлисты», «Пул желаний»: столбцы «Владелец» и «Гость»', () => {
  it.each(F5_CELLS)(
    'F5 T012 R-2 «$row» ($action), $subject → can = $allowed',
    ({ action, subject, allowed }) => {
      expect(can(subjectOf(subject), action)).toBe(allowed);
    },
  );

  it.each(F5_CELLS.filter((cell) => cell.allowed))(
    'F5 T012 R-2 «$row» ($action), $subject → assertCan не бросает',
    ({ action, subject }) => {
      expect(() => assertCan(subjectOf(subject), action)).not.toThrow();
    },
  );

  it.each(F5_CELLS.filter((cell) => !cell.allowed))(
    'F5 T012 R-2 «Гость» ❌ «$row» ($action), $subject → assertCan бросает AppError FORBIDDEN',
    ({ action, subject }) => {
      expectForbidden(() => assertCan(subjectOf(subject), action));
    },
  );

  it('F5 T012 R-2 S-5: assertCan(guest, shareLink.edit) бросает AppError FORBIDDEN', () => {
    expectForbidden(() => assertCan(guestSubject(), 'shareLink.edit'));
  });

  it('F5 T012 N-SEC-01 покрыты 12 ячеек: 4 действия × 3 субъекта', () => {
    const keys = new Set(F5_CELLS.map((cell) => `${cell.action}:${cell.subject}`));

    expect(keys.size).toBe(12);
  });
});

describe('F5 T012 R-2 столбец «Гость»: каждое действие F1–F8, F14 и F15, кроме трёх прав гостя ссылки, запрещено', () => {
  const actions = Object.keys(ALL_ACTIONS) as Action[];

  it.each(actions.filter((action) => !LINK_GUEST_ACTIONS.includes(action)))(
    'F5 T012 R-2 «Гость» ❌ %s → can = false, assertCan бросает FORBIDDEN',
    (action) => {
      expect(can(guestSubject(), action)).toBe(false);
      expectForbidden(() => assertCan(guestSubject(), action));
    },
  );

  it('F5 T012 R-2, F6 T012 R-7 «Гость» ✅ только wishlist.view, reservation.view, reservation.create', () => {
    expect(actions.filter((action) => can(guestSubject(), action))).toEqual(LINK_GUEST_ACTIONS);
  });

  it('F5 T012, F8 T008, F15 T007, F14 T008, F6 T012, F16 T002 N-SEC-01: перебор — 31 действие F1–F8, F14, F15 и F16', () => {
    expect(actions).toHaveLength(31);
  });
});

describe('F5 T012 R-2 isGuest', () => {
  it('F5 T012 R-2: гость → true', () => {
    expect(isGuest(guestSubject())).toBe(true);
  });

  it.each(['member', 'admin'] as const)('F5 T012 R-2: Actor (%s) без поля kind → false', (role) => {
    const actor = actorWith(role);

    expect('kind' in actor).toBe(false);
    expect(isGuest(actor)).toBe(false);
  });
});

describe('F5 T012 R-2 область recipientOf', () => {
  it.each(['member', 'admin'] as const)(
    'F5 T012 R-2 «Получатель»: recipientOf(%s) — familyId и profileId актора',
    (role) => {
      const actor = actorWith(role);

      expect(recipientOf(actor)).toEqual({
        familyId: actor.familyId,
        profileId: actor.profileId,
      });
    },
  );

  it('F5 T012 R-2: область зависит только от актора — другой профиль, другая область', () => {
    const recipient = actorWith('member');
    const other: Actor = { ...recipient, profileId: '00000000-0000-4000-8000-000000000004' };

    expect(recipientOf(other)).toEqual({
      familyId: recipient.familyId,
      profileId: '00000000-0000-4000-8000-000000000004',
    });
    expect(recipientOf(other)).not.toEqual(recipientOf(recipient));
  });

  it('F5 T012 R-2: объектный литерал не присваивается брендированной области recipientOf', () => {
    // @ts-expect-error Область получателя создаёт только authz через recipientOf (R-2).
    const forged: ReturnType<typeof recipientOf> = { familyId: 'f', profileId: 'p' };

    expect(forged).toBeDefined();
  });

  it('F5 T012 R-2: область profileScope не присваивается области recipientOf', () => {
    // @ts-expect-error Области владельца и получателя — разные брендированные типы (R-2).
    const forged: ReturnType<typeof recipientOf> = profileScope(ownSelected(actorWith('member')));

    expect(forged).toBeDefined();
  });
});

describe('F5 T012 R-2 область guestWishlist', () => {
  it('F5 T012 R-2 «Гость»: guestWishlist(guest) — familyId, wishlistId, shareLinkId гостя', () => {
    const guest = guestSubject();

    expect(guestWishlist(guest)).toEqual({
      familyId: guest.familyId,
      wishlistId: guest.wishlistId,
      shareLinkId: guest.shareLinkId,
    });
  });

  it('F5 T012 R-2: объектный литерал не присваивается брендированной области guestWishlist', () => {
    // @ts-expect-error Область гостя создаёт только authz через guestWishlist (R-2).
    const forged: ReturnType<typeof guestWishlist> = {
      familyId: 'f',
      wishlistId: 'w',
      shareLinkId: 's',
    };

    expect(forged).toBeDefined();
  });

  it('F5 T012 S-5: литерал { kind: guest, … } не присваивается брендированному Guest', () => {
    // @ts-expect-error Guest создаёт только resolveGuest (S-5).
    const forged: Guest = { kind: 'guest', shareLinkId: 's', wishlistId: 'w', familyId: 'f' };

    expect(forged).toBeDefined();
  });
});

// F8 T008: specs/007-child-profiles/research.md, R-3; contracts/api.md, «Права»; docs/permissions.md,
// «Семья» — строки детских профилей. Каждая ячейка — отдельный случай (N-SEC-01). «Только
// управляющий» у member для «Изменить имя» — область childProfilesOf, не роль (R-3): can = true.

const CHILD_ROWS: { row: string; action: Action; allowed: Record<Role, boolean> }[] = [
  {
    row: 'Видеть детские профили и их управляющих (Q-71)',
    action: 'childProfile.list',
    allowed: { member: true, admin: true },
  },
  {
    row: 'Создать детский профиль, назначить управляющего',
    action: 'childProfile.create',
    allowed: { member: false, admin: true },
  },
  {
    row: 'Изменить имя детского профиля (R-CHD-05)',
    action: 'childProfile.rename',
    allowed: { member: true, admin: true },
  },
  {
    row: 'Сменить управляющего детского профиля (R-CHD-03)',
    action: 'childProfile.changeManager',
    allowed: { member: false, admin: true },
  },
  {
    row: 'Удалить детский профиль (R-CHD-05)',
    action: 'childProfile.delete',
    allowed: { member: false, admin: true },
  },
];

const CHILD_CELLS: Cell[] = CHILD_ROWS.flatMap(({ row, action, allowed }) =>
  (['member', 'admin'] as const).map((role) => ({ row, action, role, allowed: allowed[role] })),
);

const CHILD_ACTIONS = CHILD_ROWS.map(({ action }) => action);

describe('F8 T008 N-SEC-01 матрица прав «Семья»: детские профили', () => {
  it.each(CHILD_CELLS)(
    'F8 T008 R-3 «$row» ($action), $role → can = $allowed',
    ({ action, role, allowed }) => {
      expect(can(actorWith(role), action)).toBe(allowed);
    },
  );

  it.each(CHILD_CELLS.filter((cell) => cell.allowed))(
    'F8 T008 R-3 «$row» ($action), $role → assertCan не бросает',
    ({ action, role }) => {
      expect(() => assertCan(actorWith(role), action)).not.toThrow();
    },
  );

  it.each(CHILD_CELLS.filter((cell) => !cell.allowed))(
    'F8 T008 R-3, FR-003 «$row» ($action), $role → assertCan бросает AppError FORBIDDEN',
    ({ action, role }) => {
      expectForbidden(() => assertCan(actorWith(role), action));
    },
  );

  it("F8 T008 AC-2, FR-003: assertCan(member, 'childProfile.create') бросает AppError FORBIDDEN", () => {
    expectForbidden(() => assertCan(actorWith('member'), 'childProfile.create'));
  });

  it.each(CHILD_ACTIONS)(
    'F8 T008 R-3 «Гость» ❌ %s → can = false, assertCan бросает FORBIDDEN',
    (action) => {
      expect(can(guestSubject(), action)).toBe(false);
      expectForbidden(() => assertCan(guestSubject(), action));
    },
  );

  it('F8 T008 N-SEC-01 покрыты 10 ячеек: 5 действий × 2 роли', () => {
    const keys = new Set(CHILD_CELLS.map((cell) => `${cell.action}:${cell.role}`));

    expect(keys.size).toBe(10);
  });
});

describe('F8 T008 R-3 область childProfilesOf (CH-3)', () => {
  it('F8 T008 R-3, FR-029: childProfilesOf(admin) — { familyId, managerProfileId: null }, все детские профили семьи', () => {
    const admin = actorWith('admin');

    expect(childProfilesOf(admin)).toEqual({ familyId: admin.familyId, managerProfileId: null });
  });

  it('F8 T008 R-3, FR-034: childProfilesOf(member) — { familyId, managerProfileId: actor.profileId }', () => {
    const member = actorWith('member');

    expect(childProfilesOf(member)).toEqual({
      familyId: member.familyId,
      managerProfileId: member.profileId,
    });
  });

  it('F8 T008 R-3: объектный литерал не присваивается брендированному ChildScope', () => {
    // @ts-expect-error ChildScope создаёт только authz через childProfilesOf (R-3).
    const forged: ChildScope = { familyId: 'f', managerProfileId: null };

    expect(forged).toBeDefined();
  });
});

describe('F8 T008 R-3 области выбранного профиля: poolScope, profileScope', () => {
  it('F8 T008 R-3, FR-012: poolScope(ребёнок) — WishScope { familyId, ownerProfileId: selected.profileId }; F14 T010 S-5: managerProfileId — управляющий', () => {
    const manager = actorWith('member');

    expect(poolScope(childSelected(manager))).toEqual({
      familyId: manager.familyId,
      ownerProfileId: CHILD_PROFILE_ID,
      managerProfileId: manager.profileId,
    });
  });

  it('F8 T008 R-3, R-7: profileScope(ребёнок) — ProfileScope { familyId, profileId, managerProfileId }', () => {
    const manager = actorWith('admin');

    expect(profileScope(childSelected(manager))).toEqual({
      familyId: manager.familyId,
      profileId: CHILD_PROFILE_ID,
      managerProfileId: manager.profileId,
    });
  });

  it('F8 T008 R-3: объектный литерал не присваивается брендированному SelectedProfile', () => {
    // @ts-expect-error SelectedProfile создаёт только resolveSelectedProfile (R-3).
    const forged: SelectedProfile = { familyId: 'f', profileId: 'p', managerProfileId: null };

    expect(forged).toBeDefined();
  });

  it('F8 T008 R-3: объектный литерал с managerProfileId не присваивается брендированному ProfileScope', () => {
    // @ts-expect-error ProfileScope создаёт только authz через profileScope (R-3).
    const forged: ProfileScope = { familyId: 'f', profileId: 'p', managerProfileId: null };

    expect(forged).toBeDefined();
  });

  it('F8 T008 R-3: область ChildScope не присваивается ProfileScope', () => {
    // @ts-expect-error Области — разные брендированные типы (R-3).
    const forged: ProfileScope = childProfilesOf(actorWith('admin'));

    expect(forged).toBeDefined();
  });
});

describe('F8 T008 R-3: ownPool и ownProfile удалены (зеленеет в T019)', () => {
  it('F8 T008 R-3: модуль policy не экспортирует ownPool и ownProfile', () => {
    const keys = Object.keys(policy);

    expect(keys).not.toContain('ownPool');
    expect(keys).not.toContain('ownProfile');
  });
});

// F15 T007: docs/permissions.md, «События и напоминания», строки напоминаний
// (specs/008-event-reminders/research.md, R-6; FR-025, FR-032). «Только если вишлист открыт ему»,
// «Управляющий» ❌ и «Член семьи» ❌ — область recipientOf и WishlistShare, проверяются в тестах API.

const REMINDER_ROWS: { row: string; action: Action; allowed: Record<SubjectKind, boolean> }[] = [
  {
    row: 'Получать напоминание (R-EVT-01)',
    action: 'reminder.view',
    allowed: { member: true, admin: true, guest: false },
  },
  {
    row: 'Скрыть своё напоминание (R-EVT-04)',
    action: 'reminder.hide',
    allowed: { member: true, admin: true, guest: false },
  },
];

const REMINDER_CELLS: SubjectCell[] = REMINDER_ROWS.flatMap(({ row, action, allowed }) =>
  (['member', 'admin', 'guest'] as const).map((subject) => ({
    row,
    action,
    subject,
    allowed: allowed[subject],
  })),
);

describe('F15 T007 N-SEC-01 матрица прав «События и напоминания»: напоминания', () => {
  it.each(REMINDER_CELLS)(
    'F15 T007 R-6 FR-025 FR-032 «$row» ($action), $subject → can = $allowed',
    ({ action, subject, allowed }) => {
      expect(can(subjectOf(subject), action)).toBe(allowed);
    },
  );

  it.each(REMINDER_CELLS.filter((cell) => cell.allowed))(
    'F15 T007 R-6 FR-032 «$row» ($action), $subject → assertCan не бросает',
    ({ action, subject }) => {
      expect(() => assertCan(subjectOf(subject), action)).not.toThrow();
    },
  );

  it.each(REMINDER_CELLS.filter((cell) => !cell.allowed))(
    'F15 T007 R-6 FR-025 «Гость» ❌ «$row» ($action), $subject → assertCan бросает AppError FORBIDDEN',
    ({ action, subject }) => {
      expectForbidden(() => assertCan(subjectOf(subject), action));
    },
  );
});

// F14 T008: docs/permissions.md, «Вишлисты», «Видеть ленту изменений»
// (specs/009-updates-feed/research.md, R-13; FR-014, FR-015). «Только если вишлист открыт ему» —
// область recipientOf и wishlist_share, не право: проверяется в тестах API.

const FEED_ROW = 'Видеть ленту изменений (R-FEED-01)';

describe('F14 T008 N-SEC-01 матрица прав «Вишлисты»: лента обновлений', () => {
  it.each(['member', 'admin'] as const)(
    `F14 T008 R-13 FR-014 «${FEED_ROW}» (feed.view), %s → can = true, assertCan не бросает`,
    (role) => {
      expect(can(actorWith(role), 'feed.view')).toBe(true);
      expect(() => assertCan(actorWith(role), 'feed.view')).not.toThrow();
    },
  );

  it(`F14 T008 R-13 FR-015 «Гость» ❌ «${FEED_ROW}» (feed.view) → can = false`, () => {
    expect(can(guestSubject(), 'feed.view')).toBe(false);
  });

  it(`F14 T008 R-13 FR-015 «Гость» ❌ «${FEED_ROW}» (feed.view) → assertCan бросает AppError FORBIDDEN`, () => {
    expectForbidden(() => assertCan(guestSubject(), 'feed.view'));
  });
});

// F6 T012: docs/permissions.md, «Брони»; specs/010-reservations/research.md, R-7. Роль и субъект
// разрешают действие; столбцы «Владелец», «Член семьи», «admin» без доступа — области и тесты API.

// Гость по токену брони создаётся только resolveReservationGuest (R-7); тест строит значение
// приведением типа, как гостя ссылки.
function reservationGuestSubject(): ReservationGuest {
  return {
    kind: 'reservationGuest',
    reservationId: '00000000-0000-4000-8000-000000000021',
    familyId: '00000000-0000-4000-8000-000000000013',
  } as ReservationGuest;
}

type ReservationSubjectKind = SubjectKind | 'reservationGuest';

function reservationSubjectOf(kind: ReservationSubjectKind): Subject {
  return kind === 'reservationGuest' ? reservationGuestSubject() : subjectOf(kind);
}

const RESERVATION_ROWS: {
  row: string;
  action: Action;
  allowed: Record<ReservationSubjectKind, boolean>;
}[] = [
  {
    row: 'Видеть «занято»',
    action: 'reservation.view',
    allowed: { member: true, admin: true, guest: true, reservationGuest: false },
  },
  {
    row: 'Забронировать',
    action: 'reservation.create',
    allowed: { member: true, admin: true, guest: true, reservationGuest: false },
  },
  {
    row: 'Видеть свою бронь (R-RES-10)',
    action: 'reservation.viewOwn',
    allowed: { member: true, admin: true, guest: false, reservationGuest: true },
  },
  {
    row: 'Отменить бронь (R-RES-10, R-RES-15)',
    action: 'reservation.cancel',
    allowed: { member: true, admin: true, guest: false, reservationGuest: true },
  },
];

const RESERVATION_CELLS = RESERVATION_ROWS.flatMap(({ row, action, allowed }) =>
  (['member', 'admin', 'guest', 'reservationGuest'] as const).map((subject) => ({
    row,
    action,
    subject,
    allowed: allowed[subject],
  })),
);

describe('F6 T012 N-SEC-01 матрица прав «Брони»', () => {
  it.each(RESERVATION_CELLS)(
    'F6 T012 R-7 FR-001 «$row» ($action), $subject → can = $allowed',
    ({ action, subject, allowed }) => {
      expect(can(reservationSubjectOf(subject), action)).toBe(allowed);
    },
  );

  it.each(RESERVATION_CELLS.filter((cell) => cell.allowed))(
    'F6 T012 R-7 FR-001 «$row» ($action), $subject → assertCan не бросает',
    ({ action, subject }) => {
      expect(() => assertCan(reservationSubjectOf(subject), action)).not.toThrow();
    },
  );

  it.each(RESERVATION_CELLS.filter((cell) => !cell.allowed))(
    'F6 T012 R-7 ❌ «$row» ($action), $subject → assertCan бросает AppError FORBIDDEN',
    ({ action, subject }) => {
      expectForbidden(() => assertCan(reservationSubjectOf(subject), action));
    },
  );

  it('F6 T012 N-SEC-01 покрыты 16 ячеек: 4 действия × 4 субъекта', () => {
    const keys = new Set(RESERVATION_CELLS.map((cell) => `${cell.action}:${cell.subject}`));

    expect(keys.size).toBe(16);
  });
});

describe('F6 T012 R-7 гость по токену брони (ReservationGuest)', () => {
  const actions = Object.keys(ALL_ACTIONS) as Action[];
  const allowed: readonly Action[] = ['reservation.viewOwn', 'reservation.cancel'];

  it('F6 T012 R-7 ✅ ровно reservation.viewOwn и reservation.cancel', () => {
    expect(actions.filter((action) => can(reservationGuestSubject(), action))).toEqual(allowed);
  });

  it.each(actions.filter((action) => !allowed.includes(action)))(
    'F6 T012 R-7 ❌ %s → can = false, assertCan бросает FORBIDDEN',
    (action) => {
      expect(can(reservationGuestSubject(), action)).toBe(false);
      expectForbidden(() => assertCan(reservationGuestSubject(), action));
    },
  );

  it('F6 T012 R-7: гость по токену брони — не гость ссылки: isGuest → false', () => {
    expect(isGuest(reservationGuestSubject())).toBe(false);
  });

  it('F6 T012 R-7: объектный литерал не присваивается брендированному ReservationGuest', () => {
    // @ts-expect-error ReservationGuest создаёт только resolveReservationGuest (R-7).
    const forged: ReservationGuest = {
      kind: 'reservationGuest',
      reservationId: 'r',
      familyId: 'f',
    };

    expect(forged).toBeDefined();
  });
});

describe('F6 T012 R-7 область reserverOf (RS-1, RS-2)', () => {
  it.each(['member', 'admin'] as const)(
    'F6 T012 FR-001 FR-002 D-05: reserverOf(%s) — familyId и profileId актора; роль область не меняет',
    (role) => {
      const actor = actorWith(role);

      expect(reserverOf(actor)).toEqual({ familyId: actor.familyId, profileId: actor.profileId });
    },
  );

  it('F6 T012 R-7: область recipientOf не присваивается области reserverOf', () => {
    // @ts-expect-error Области — разные брендированные типы (R-7).
    const forged: ReturnType<typeof reserverOf> = recipientOf(actorWith('member'));

    expect(forged).toBeDefined();
  });
});

describe('F6 T012 R-7 область namedReservationsOf (SH-3 с именами)', () => {
  it('F6 T012 FR-019 FR-021 «Видеть, кто забронировал», «Получатель» ❌: namedReservationsOf(member) — null', () => {
    expect(namedReservationsOf(actorWith('member'))).toBeNull();
  });

  it('F6 T012 R-RES-03 «Видеть, кто забронировал», admin ✅: familyId и profileId актора', () => {
    const admin = actorWith('admin');

    expect(namedReservationsOf(admin)).toEqual({
      familyId: admin.familyId,
      profileId: admin.profileId,
    });
  });

  it('F6 T012 FR-019: область без имён recipientOf не присваивается области с именами', () => {
    // @ts-expect-error Имена читает только область namedReservationsOf (R-6, R-7).
    const forged: NonNullable<ReturnType<typeof namedReservationsOf>> = recipientOf(
      actorWith('member'),
    );

    expect(forged).toBeDefined();
  });
});

describe('F6 T012 R-7 область childReservations (L-16)', () => {
  it.each(['member', 'admin'] as const)(
    'F6 T012 FR-013 «Владелец» ❌: childReservations(свой профиль %s) — null',
    (role) => {
      expect(childReservations(ownSelected(actorWith(role)))).toBeNull();
    },
  );

  it.each(['member', 'admin'] as const)(
    'F6 T012 R-RES-09 «Управляющий» ✅: childReservations(ребёнок, управляющий %s) — familyId, profileId ребёнка, managerProfileId актора',
    (role) => {
      const manager = actorWith(role);

      expect(childReservations(childSelected(manager))).toEqual({
        familyId: manager.familyId,
        profileId: CHILD_PROFILE_ID,
        managerProfileId: manager.profileId,
      });
    },
  );

  it('F6 T012 FR-013: область владельца profileScope не присваивается области childReservations', () => {
    // @ts-expect-error Область владельца к броням не подставляется (R-7, C13).
    const forged: NonNullable<ReturnType<typeof childReservations>> = profileScope(
      ownSelected(actorWith('member')),
    );

    expect(forged).toBeDefined();
  });
});

describe('F6 T012 R-7 область cancellableBy (RS-3)', () => {
  it('F6 T012 FR-036 «Отменить чужую гостевую бронь», «Получатель» ❌: member — guestInShared: false', () => {
    const member = actorWith('member');

    expect(cancellableBy(member)).toEqual({
      familyId: member.familyId,
      profileId: member.profileId,
      guestInShared: false,
    });
  });

  it('F6 T012 FR-035 «Отменить чужую гостевую бронь», admin ✅ в открытых ему: guestInShared: true', () => {
    const admin = actorWith('admin');

    expect(cancellableBy(admin)).toEqual({
      familyId: admin.familyId,
      profileId: admin.profileId,
      guestInShared: true,
    });
  });

  it('F6 T012 R-7: область reserverOf не присваивается области cancellableBy', () => {
    // @ts-expect-error Области — разные брендированные типы (R-7).
    const forged: ReturnType<typeof cancellableBy> = reserverOf(actorWith('admin'));

    expect(forged).toBeDefined();
  });
});
