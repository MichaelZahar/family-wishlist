import { randomUUID } from 'node:crypto';

import { eq } from 'drizzle-orm';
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
import { type Actor, profileScope, type ProfileScope } from './policy.js';
import { lockSelectedProfile, resolveSelectedProfile } from './selected-profile.js';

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
  const error = await rejectionOf(promise);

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
