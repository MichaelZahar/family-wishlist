import { randomUUID } from 'node:crypto';

import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Db } from '../db/client.js';
import * as schema from '../db/schema/index.js';
import { profile } from '../db/schema/index.js';
import { AppError } from '../plugins/errors.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  createTestContext,
  resetDb,
  type TestChildProfile,
  type TestContext,
  type TestFamily,
  type TestUser,
} from '../test/factories.js';
import { sessionSettings } from '../test/settings-probe.js';
import { waitForLockWaitOrSettle } from '../test/tx-gate.js';
import {
  type Actor,
  poolScope,
  profileScope,
  type ProfileScope,
  type WishScope,
} from './policy.js';
import {
  lockOwnerProfile,
  lockSelectedProfile,
  resolveSelectedProfile,
} from './selected-profile.js';

// F8 T009: resolveSelectedProfile(db, actor, header) и lockSelectedProfile(tx, scope).
// Источник: specs/007-child-profiles/contracts/api.md, «Выбранный профиль»; research.md, R-2, R-3,
// R-7, R-9; spec.md FR-011, FR-016, FR-033; /speckit-analyze, D1. Предел ожидания — R-7, P-23
// (решение владельца 2026-12-22), по образцу теста lockFamily F7 (modules/family/last-admin.test.ts,
// T027 R-4, S-6). Данные вымышленные (C14).

const LOCK_TIMEOUT_MS = 5000;
const LOCK_SLACK_MS = 2000;

type LockTx = Parameters<typeof lockSelectedProfile>[0];

// Заглушка БД: любое обращение — падение теста. Так проверяется «без запроса к БД».
function throwingDb<T>(): T {
  return new Proxy(
    {},
    {
      get(_target, property) {
        throw new Error(`Запрос к БД не ожидался: ${String(property)}`);
      },
    },
  ) as T;
}

function actorOf(user: TestUser, family: TestFamily): Actor {
  return {
    userId: user.userId,
    profileId: user.profileId,
    familyId: family.id,
    role: user.role,
  };
}

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => 'resolved',
    (error: unknown) => error,
  );
}

// FR-033: один ответ для всех недопустимых значений — AppError NOT_FOUND с сообщением по умолчанию.
async function expectNotFound(promise: Promise<unknown>): Promise<void> {
  expectNotFoundError(await rejectionOf(promise));
}

function expectNotFoundError(error: unknown): void {
  expect(error).toBeInstanceOf(AppError);
  const { code, statusCode, message, fields } = error as AppError;
  expect({ code, statusCode, message, fields }).toEqual({
    code: 'NOT_FOUND',
    statusCode: 404,
    message: 'NOT_FOUND',
    fields: undefined,
  });
}

// Drizzle оборачивает ошибку драйвера: исходная лежит в cause.
function pgCodeOf(error: unknown): string | undefined {
  const source = error instanceof Error && error.cause ? error.cause : error;
  return (source as { code?: string } | undefined)?.code;
}

type Setup = {
  family: TestFamily;
  admin: TestUser;
  manager: TestUser;
  actor: Actor;
  child: TestChildProfile;
  childOfOther: TestChildProfile;
  otherFamily: TestFamily;
  otherAdmin: TestUser;
  otherFamilyChild: TestChildProfile;
};

describe('F8 T009 resolveSelectedProfile и lockSelectedProfile (R-2, R-3, R-7, R-9)', () => {
  let ctx: TestContext;
  let setup: Setup;

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);

    const { family, admin } = await createFamily(ctx, { familyName: 'Семья А' });
    const manager = await addMember(ctx, family, { displayName: 'Борис' });
    const child = await createChildProfile(ctx, family, manager, 'Маша');
    const childOfOther = await createChildProfile(ctx, family, admin, 'Петя');
    const other = await createFamily(ctx, { familyName: 'Семья Б' });
    const otherFamilyChild = await createChildProfile(ctx, other.family, other.admin, 'Оля');

    setup = {
      family,
      admin,
      manager,
      actor: actorOf(manager, family),
      child,
      childOfOther,
      otherFamily: other.family,
      otherAdmin: other.admin,
      otherFamilyChild,
    };
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  describe('F8 T009 resolveSelectedProfile', () => {
    it('F8 T009 R-2, FR-011: нет заголовка → свой профиль { familyId, profileId, managerProfileId: null } без запроса к БД', async () => {
      const { actor } = setup;

      expect(await resolveSelectedProfile(throwingDb<Db>(), actor, undefined)).toEqual({
        familyId: actor.familyId,
        profileId: actor.profileId,
        managerProfileId: null,
      });
    });

    it('F8 T009 R-2: заголовок = actor.profileId → свой профиль без запроса к БД', async () => {
      const { actor } = setup;

      expect(await resolveSelectedProfile(throwingDb<Db>(), actor, actor.profileId)).toEqual({
        familyId: actor.familyId,
        profileId: actor.profileId,
        managerProfileId: null,
      });
    });

    it('F8 T009 R-2, FR-012: id детского профиля семьи актора под его управлением → { profileId: ребёнок, managerProfileId: actor.profileId }', async () => {
      const { actor, child } = setup;

      expect(await resolveSelectedProfile(ctx.db, actor, child.profileId)).toEqual({
        familyId: actor.familyId,
        profileId: child.profileId,
        managerProfileId: actor.profileId,
      });
    });

    const INVALID: { name: string; header: (s: Setup) => string | string[] }[] = [
      { name: 'не UUID', header: () => 'not-a-uuid' },
      { name: 'пустая строка', header: () => '' },
      {
        name: 'два значения через ", " (Node склеивает повтор)',
        header: (s) => `${s.child.profileId}, ${s.child.profileId}`,
      },
      { name: 'массив значений', header: (s) => [s.child.profileId, s.child.profileId] },
      { name: 'взрослый участник семьи', header: (s) => s.admin.profileId },
      {
        name: 'детский профиль под управлением другого',
        header: (s) => s.childOfOther.profileId,
      },
      { name: 'детский профиль другой семьи', header: (s) => s.otherFamilyChild.profileId },
      { name: 'взрослый другой семьи', header: (s) => s.otherAdmin.profileId },
      { name: 'несуществующий UUID', header: () => randomUUID() },
    ];

    it.each(INVALID)(
      'F8 T009 R-2, FR-033: $name → AppError NOT_FOUND, одно тело',
      async ({ header }) => {
        await expectNotFound(resolveSelectedProfile(ctx.db, setup.actor, header(setup)));
      },
    );

    it('F8 T009 R-9, FR-016: без кэша — после прямого UPDATE managed_by_profile_id следующий вызов → NOT_FOUND', async () => {
      const { actor, admin, child } = setup;

      await resolveSelectedProfile(ctx.db, actor, child.profileId);
      await ctx.db
        .update(profile)
        .set({ managedByProfileId: admin.profileId })
        .where(eq(profile.id, child.profileId));

      await expectNotFound(resolveSelectedProfile(ctx.db, actor, child.profileId));
    });

    it('F8 T009 R-9, FR-016: без кэша — после удаления ребёнка следующий вызов → NOT_FOUND', async () => {
      const { actor, child } = setup;

      await resolveSelectedProfile(ctx.db, actor, child.profileId);
      await ctx.db.delete(profile).where(eq(profile.id, child.profileId));

      await expectNotFound(resolveSelectedProfile(ctx.db, actor, child.profileId));
    });

    it('F8 T009 R-2: новый управляющий получает область ребёнка со следующего вызова', async () => {
      const { admin, family, child } = setup;
      const adminActor = actorOf(admin, family);

      await expectNotFound(resolveSelectedProfile(ctx.db, adminActor, child.profileId));
      await ctx.db
        .update(profile)
        .set({ managedByProfileId: admin.profileId })
        .where(eq(profile.id, child.profileId));

      expect(await resolveSelectedProfile(ctx.db, adminActor, child.profileId)).toEqual({
        familyId: family.id,
        profileId: child.profileId,
        managerProfileId: admin.profileId,
      });
    });
  });

  describe('F8 T009 lockSelectedProfile (R-7; /speckit-analyze, D1)', () => {
    async function childScope(): Promise<ProfileScope> {
      return profileScope(await resolveSelectedProfile(ctx.db, setup.actor, setup.child.profileId));
    }

    it('F8 T009 R-7: своя область (managerProfileId: null) — без запроса к БД', async () => {
      const own = profileScope(
        await resolveSelectedProfile(throwingDb<Db>(), setup.actor, undefined),
      );

      expect(await rejectionOf(lockSelectedProfile(throwingDb<LockTx>(), own))).toBe('resolved');
    });

    it('F8 T009 R-7: область ребёнка под управлением актора — успех', async () => {
      const scope = await childScope();

      const outcome = await rejectionOf(
        ctx.db.transaction(async (tx) => {
          await lockSelectedProfile(tx, scope);
        }),
      );

      expect(outcome).toBe('resolved');
    });

    it('F8 T009 R-7, D-25: строка ребёнка удерживается FOR SHARE — параллельный UPDATE profile той же строки ждёт до COMMIT', async () => {
      const scope = await childScope();
      const other = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
      let release!: () => void;
      const hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      let markLocked!: () => void;
      const locked = new Promise<void>((resolve) => {
        markLocked = resolve;
      });

      await other.connect();
      try {
        const transaction = ctx.db.transaction(async (tx) => {
          await lockSelectedProfile(tx, scope);
          markLocked();
          await hold;
        });
        await locked;

        const update = other.query('UPDATE profile SET display_name = $1 WHERE id = $2', [
          'Мария',
          setup.child.profileId,
        ]);

        expect(await waitForLockWaitOrSettle(ctx.db, update)).toBe('lock-wait');

        release();
        await transaction;
        await update;
      } finally {
        release();
        await other.end();
      }

      const [row] = await ctx.db
        .select({ displayName: profile.displayName })
        .from(profile)
        .where(eq(profile.id, setup.child.profileId));
      expect(row?.displayName).toBe('Мария');
    });

    it('F8 T009 R-7, FR-016: после прямого UPDATE managed_by_profile_id → AppError NOT_FOUND', async () => {
      const scope = await childScope();
      await ctx.db
        .update(profile)
        .set({ managedByProfileId: setup.admin.profileId })
        .where(eq(profile.id, setup.child.profileId));

      await expectNotFound(ctx.db.transaction((tx) => lockSelectedProfile(tx, scope)));
    });

    it('F8 T009 R-7, FR-016: после удаления ребёнка → AppError NOT_FOUND', async () => {
      const scope = await childScope();
      await ctx.db.delete(profile).where(eq(profile.id, setup.child.profileId));

      await expectNotFound(ctx.db.transaction((tx) => lockSelectedProfile(tx, scope)));
    });

    it('F8 T009 R-7, C5: запрос фильтрует family_id = scope.familyId — область с чужой семьёй → NOT_FOUND', async () => {
      const scope = await childScope();
      const forged: ProfileScope = { ...scope, familyId: setup.otherFamily.id };

      await expectNotFound(ctx.db.transaction((tx) => lockSelectedProfile(tx, forged)));
    });

    describe('F8 T009 R-7, P-23: предел ожидания FOR SHARE', () => {
      let single: { db: Db; pool: pg.Pool };

      beforeAll(() => {
        // Одно соединение: настройки после отказа читаются с того же соединения, что и запрос.
        const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL_TEST, max: 1 });
        single = { db: drizzle(pool, { schema }), pool };
      });

      afterAll(async () => {
        await single.pool.end();
      });

      it('F8 T009 R-7, P-23: второе соединение держит строку ребёнка FOR UPDATE дольше 5 с → lockSelectedProfile отклоняется с 55P03 через 5…7 с; statement_timeout соединения после отказа — прежний', async () => {
        const scope = await childScope();
        const before = await sessionSettings(single.db);

        expect(before.statementTimeout).not.toBe('5500ms');

        const holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
        await holder.connect();
        let error: unknown;
        let elapsed: number | undefined;
        try {
          await holder.query('BEGIN');
          await holder.query('SELECT id FROM profile WHERE id = $1 FOR UPDATE', [
            setup.child.profileId,
          ]);

          const started = performance.now();
          error = await rejectionOf(single.db.transaction((tx) => lockSelectedProfile(tx, scope)));
          elapsed = performance.now() - started;
        } finally {
          await holder.query('ROLLBACK');
          await holder.end();
        }

        expect(error).toBeInstanceOf(Error);
        expect(pgCodeOf(error)).toBe('55P03');
        expect(elapsed).toBeGreaterThanOrEqual(LOCK_TIMEOUT_MS - 100);
        expect(elapsed).toBeLessThanOrEqual(LOCK_TIMEOUT_MS + LOCK_SLACK_MS);
        expect(await sessionSettings(single.db)).toEqual(before);
      }, 20_000);
    });
  });
});

// F14 T010: lockOwnerProfile(tx, scope, strength) — первая блокировка W-4, W-5, L-7, L-8, L-12, L-13
// (specs/009-updates-feed/research.md, R-3; S-5, S-8, P-24, ✅ Q-101). Строка `profile` владельца
// области: и детский, и свой профиль. Предел ожидания ставит `lockBudget`, а не эта функция (S-7).

type OwnerLockStrength = Parameters<typeof lockOwnerProfile>[2];

const STRENGTHS: OwnerLockStrength[] = ['share', 'no key update', 'key share'];

describe('F14 T010 lockOwnerProfile (R-3, S-5, S-8, Q-101)', () => {
  let ctx: TestContext;
  let family: TestFamily;
  let otherFamily: TestFamily;
  let admin: TestUser;
  let manager: TestUser;
  let child: TestChildProfile;
  // Без детских профилей: строку можно удалить.
  let owner: TestUser;

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);

    ({ family, admin } = await createFamily(ctx));
    manager = await addMember(ctx, family);
    owner = await addMember(ctx, family);
    child = await createChildProfile(ctx, family, manager);
    otherFamily = (await createFamily(ctx)).family;
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function childSelection() {
    return resolveSelectedProfile(ctx.db, actorOf(manager, family), child.profileId);
  }

  async function childScope(): Promise<ProfileScope> {
    return profileScope(await childSelection());
  }

  async function ownScope(): Promise<ProfileScope> {
    return profileScope(await resolveSelectedProfile(ctx.db, actorOf(owner, family), undefined));
  }

  function lock(scope: ProfileScope | WishScope, strength: OwnerLockStrength): Promise<void> {
    return ctx.db.transaction((tx) => lockOwnerProfile(tx, scope, strength));
  }

  async function setManager(profileId: string): Promise<void> {
    await ctx.db
      .update(profile)
      .set({ managedByProfileId: profileId })
      .where(eq(profile.id, child.profileId));
  }

  // Второе соединение выполняет `statement` и держит блокировку; операция начинается после него.
  // `reached` — ждёт ли операция держателя; `outcome` — её итог после `end` держателя.
  async function againstHolder(
    statement: { text: string; values: string[] },
    end: 'COMMIT' | 'ROLLBACK',
    operation: () => Promise<void>,
  ): Promise<{ reached: 'lock-wait' | 'settled'; outcome: unknown }> {
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(statement);

      const outcome = rejectionOf(operation());
      const reached = await waitForLockWaitOrSettle(ctx.db, outcome);
      await holder.query(end);

      return { reached, outcome: await outcome };
    } finally {
      await holder.end();
    }
  }

  describe('сверка управляющего (S-5)', () => {
    it.each(STRENGTHS)(
      'F14 T010 S-5: %s — свой профиль и детский профиль под управлением актора, обе области — успех',
      async (strength) => {
        const selected = await childSelection();
        const own = await resolveSelectedProfile(ctx.db, actorOf(owner, family), undefined);

        for (const scope of [
          profileScope(own),
          poolScope(own),
          profileScope(selected),
          poolScope(selected),
        ]) {
          expect(await rejectionOf(lock(scope, strength))).toBe('resolved');
        }
      },
    );

    it.each(STRENGTHS)(
      'F14 T010 S-5: %s — управляющий сменился → NOT_FOUND, обе области',
      async (strength) => {
        const selected = await childSelection();
        await setManager(admin.profileId);

        await expectNotFound(lock(profileScope(selected), strength));
        await expectNotFound(lock(poolScope(selected), strength));
      },
    );

    it.each(STRENGTHS)(
      'F14 T010 S-5: %s — профиль удалён → NOT_FOUND, свой и детский',
      async (strength) => {
        const ofChild = await childScope();
        const own = await ownScope();
        await ctx.db.delete(profile).where(eq(profile.id, child.profileId));
        await ctx.db.delete(profile).where(eq(profile.id, owner.profileId));

        await expectNotFound(lock(ofChild, strength));
        await expectNotFound(lock(own, strength));
      },
    );

    it('F14 T010 S-5: NULL — только с обеих сторон: область без управляющего на детский профиль и с управляющим на взрослый → NOT_FOUND', async () => {
      const ofChild = await childScope();
      const own = await ownScope();

      await expectNotFound(lock({ ...ofChild, managerProfileId: null }, 'share'));
      await expectNotFound(lock({ ...own, managerProfileId: manager.profileId }, 'share'));
    });

    it('F14 T010 C5 D-01: область с чужой семьёй → NOT_FOUND', async () => {
      await expectNotFound(lock({ ...(await childScope()), familyId: otherFamily.id }, 'share'));
      await expectNotFound(lock({ ...(await ownScope()), familyId: otherFamily.id }, 'share'));
    });
  });

  describe('сила блокировки (S-8, Q-101)', () => {
    const HELD = ['KEY SHARE', 'SHARE', 'NO KEY UPDATE', 'UPDATE'] as const;
    // Таблица совместимости блокировок строк PostgreSQL: по ней сила определяется однозначно.
    const WAITS_FOR: Record<OwnerLockStrength, readonly (typeof HELD)[number][]> = {
      'key share': ['UPDATE'],
      share: ['NO KEY UPDATE', 'UPDATE'],
      'no key update': ['SHARE', 'NO KEY UPDATE', 'UPDATE'],
    };
    const CASES = STRENGTHS.flatMap((strength) =>
      HELD.map((held) => {
        const waits = WAITS_FOR[strength].includes(held);
        return { strength, held, waits, verdict: waits ? 'ждёт' : 'не ждёт' };
      }),
    );

    it.each(CASES)(
      'F14 T010 R-3 S-8 Q-101: $strength $verdict держателя FOR $held — свой и детский профиль',
      async ({ strength, held, waits }) => {
        for (const scope of [await ownScope(), await childScope()]) {
          const result = await againstHolder(
            {
              text: `SELECT id FROM profile WHERE id = $1 FOR ${held}`,
              values: [scope.profileId],
            },
            'COMMIT',
            () => lock(scope, strength),
          );

          expect(result).toEqual({
            reached: waits ? 'lock-wait' : 'settled',
            outcome: 'resolved',
          });
        }
      },
    );
  });

  describe('проверка — после ожидания (P-24)', () => {
    const changeManager = () => ({
      text: 'UPDATE profile SET managed_by_profile_id = $1 WHERE id = $2',
      values: [admin.profileId, child.profileId],
    });
    const deleteProfile = (profileId: string) => ({
      text: 'DELETE FROM profile WHERE id = $1',
      values: [profileId],
    });

    it.each(['share', 'no key update'] as const)(
      'F14 T010 S-5 P-24: %s ждёт незавершённую смену управляющего (CH-4), после COMMIT — NOT_FOUND',
      async (strength) => {
        const scope = await childScope();

        const { reached, outcome } = await againstHolder(changeManager(), 'COMMIT', () =>
          lock(scope, strength),
        );

        expect(reached).toBe('lock-wait');
        expectNotFoundError(outcome);
      },
    );

    it('F14 T010 Q-101: key share не ждёт незавершённую смену управляющего (CH-4) — успех', async () => {
      const scope = await childScope();

      await expect(
        againstHolder(changeManager(), 'COMMIT', () => lock(scope, 'key share')),
      ).resolves.toEqual({ reached: 'settled', outcome: 'resolved' });
    });

    it.each(STRENGTHS)(
      'F14 T010 Q-101 P-24: %s ждёт незавершённое удаление профиля, после COMMIT — NOT_FOUND',
      async (strength) => {
        for (const scope of [await childScope(), await ownScope()]) {
          const { reached, outcome } = await againstHolder(
            deleteProfile(scope.profileId),
            'COMMIT',
            () => lock(scope, strength),
          );

          expect(reached).toBe('lock-wait');
          expectNotFoundError(outcome);
        }
      },
    );

    it('F14 T010 Q-101: удаление профиля отменено — key share после ожидания успешна', async () => {
      const scope = await ownScope();

      await expect(
        againstHolder(deleteProfile(scope.profileId), 'ROLLBACK', () => lock(scope, 'key share')),
      ).resolves.toEqual({ reached: 'lock-wait', outcome: 'resolved' });
    });
  });

  it.each(STRENGTHS)(
    'F14 T010 S-7: %s — пределы ожидания транзакции не меняются: их ставит lockBudget',
    async (strength) => {
      const scope = await childScope();

      const settings = await ctx.db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL statement_timeout = '7s'`);
        await tx.execute(sql`SET LOCAL lock_timeout = '6s'`);
        await lockOwnerProfile(tx, scope, strength);
        const { rows } = await tx.execute<{ statement: string; lock: string }>(
          sql`SELECT current_setting('statement_timeout') AS statement,
                     current_setting('lock_timeout') AS lock`,
        );
        return rows[0];
      });

      expect(settings).toEqual({ statement: '7s', lock: '6s' });
    },
  );
});
