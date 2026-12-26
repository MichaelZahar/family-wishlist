import { randomUUID } from 'node:crypto';

import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  addMember,
  createChildProfile,
  createFamily,
  createTestContext,
  resetDb,
  type TestContext,
} from '../../test/factories.js';
import { organization, profile, user } from './index.js';

// T011: проверяются ограничения БД, поэтому строки вставляются напрямую через Drizzle.
// Код ошибки Postgres: 23514 — check_violation, 23505 — unique_violation.
type DbFailure = { code: string | undefined; constraint: string | undefined };

async function failureOf(query: PromiseLike<unknown>): Promise<DbFailure | 'inserted'> {
  try {
    await query;
    return 'inserted';
  } catch (error) {
    // Drizzle оборачивает ошибку драйвера: исходная лежит в cause.
    const source = error instanceof Error && error.cause ? error.cause : error;
    const { code, constraint } = source as { code?: string; constraint?: string };

    return { code, constraint };
  }
}

describe('T011 ограничения таблицы profile', () => {
  let ctx: TestContext;
  let familyId: string;
  let userId: string;

  async function insertUser(): Promise<string> {
    const [row] = await ctx.db
      .insert(user)
      .values({ name: 'Тест', email: `user-${randomUUID()}@example.test` })
      .returning({ id: user.id });

    return row!.id;
  }

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);

    const [family] = await ctx.db
      .insert(organization)
      .values({ name: 'Семья', slug: randomUUID(), createdAt: new Date() })
      .returning({ id: organization.id });

    familyId = family!.id;
    userId = await insertUser();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it('T011 D-06, D-11: корректный взрослый профиль вставляется', async () => {
    const rows = await ctx.db
      .insert(profile)
      .values({ familyId, userId, displayName: 'Анна', language: 'ru' })
      .returning();

    expect(rows).toEqual([
      expect.objectContaining({
        familyId,
        userId,
        managedByProfileId: null,
        displayName: 'Анна',
        language: 'ru',
      }),
    ]);
  });

  it('T011 D-06: корректный управляемый профиль (без аккаунта, с управляющим) вставляется', async () => {
    const [adult] = await ctx.db
      .insert(profile)
      .values({ familyId, userId, displayName: 'Анна', language: 'ru' })
      .returning({ id: profile.id });

    const result = await failureOf(
      ctx.db
        .insert(profile)
        .values({ familyId, managedByProfileId: adult!.id, displayName: 'Ребёнок' }),
    );

    expect(result).toBe('inserted');
  });

  it('T011 D-06: профиль с user_id и managed_by_profile_id одновременно отклоняется', async () => {
    const [adult] = await ctx.db
      .insert(profile)
      .values({ familyId, userId, displayName: 'Анна', language: 'ru' })
      .returning({ id: profile.id });
    const otherUserId = await insertUser();

    const result = await failureOf(
      ctx.db.insert(profile).values({
        familyId,
        userId: otherUserId,
        managedByProfileId: adult!.id,
        displayName: 'Двойной',
        language: 'ru',
      }),
    );

    expect(result).toEqual({ code: '23514', constraint: 'profile_adult_xor_managed_check' });
  });

  it('T011 D-06: профиль без user_id и без managed_by_profile_id отклоняется', async () => {
    const result = await failureOf(
      ctx.db.insert(profile).values({ familyId, displayName: 'Ничей', language: 'ru' }),
    );

    expect(result).toEqual({ code: '23514', constraint: 'profile_adult_xor_managed_check' });
  });

  it('T011 D-11: взрослый профиль без language отклоняется', async () => {
    const result = await failureOf(
      ctx.db.insert(profile).values({ familyId, userId, displayName: 'Без языка' }),
    );

    expect(result).toEqual({ code: '23514', constraint: 'profile_adult_language_check' });
  });

  it('T011 I-1, F12 D-62: второй профиль аккаунта в той же семье отклоняется, в другой — вставляется', async () => {
    await ctx.db
      .insert(profile)
      .values({ familyId, userId, displayName: 'Первый', language: 'ru' });

    const result = await failureOf(
      ctx.db.insert(profile).values({ familyId, userId, displayName: 'Второй', language: 'en' }),
    );

    expect(result).toEqual({ code: '23505', constraint: 'profile_user_id_family_uidx' });

    const [other] = await ctx.db
      .insert(organization)
      .values({ name: 'Другая', slug: randomUUID(), createdAt: new Date() })
      .returning({ id: organization.id });
    const elsewhere = {
      familyId: other!.id,
      userId,
      displayName: 'Второй',
      language: 'en',
    } as const;

    expect(await failureOf(ctx.db.insert(profile).values(elsewhere))).toBe('inserted');
  });

  it('T011 D-11: language вне ru и en отклоняется', async () => {
    // Тип колонки в Drizzle не пропускает чужое значение — вставка сырым SQL.
    const result = await failureOf(
      ctx.db.execute(
        sql`INSERT INTO profile (family_id, user_id, display_name, language)
            VALUES (${familyId}, ${userId}, ${'Немец'}, ${'de'})`,
      ),
    );

    expect(result).toEqual({ code: '23514', constraint: 'profile_language_check' });
  });
});

// F8 T006: specs/007-child-profiles/data-model.md, «Ограничения»; research.md, R-5; D-23, D-01,
// R-CHD-04. Ограничения БД — прямые вставки Drizzle. 23503 — foreign_key_violation.
describe('F8 T006 ограничения D-23 таблицы profile', () => {
  let ctx: TestContext;
  let familyId: string;
  let otherFamilyId: string;
  let managerId: string;
  let otherFamilyAdultId: string;

  async function insertFamily(): Promise<string> {
    const [row] = await ctx.db
      .insert(organization)
      .values({ name: 'Семья', slug: randomUUID(), createdAt: new Date() })
      .returning({ id: organization.id });

    return row!.id;
  }

  async function insertAdult(family: string, displayName: string): Promise<string> {
    const [account] = await ctx.db
      .insert(user)
      .values({ name: displayName, email: `user-${randomUUID()}@example.test` })
      .returning({ id: user.id });
    const [row] = await ctx.db
      .insert(profile)
      .values({ familyId: family, userId: account!.id, displayName, language: 'ru' })
      .returning({ id: profile.id });

    return row!.id;
  }

  async function insertChild(family: string, manager: string): Promise<string> {
    const [row] = await ctx.db
      .insert(profile)
      .values({ familyId: family, managedByProfileId: manager, displayName: 'Маша' })
      .returning({ id: profile.id });

    return row!.id;
  }

  async function constraintsOfProfile(): Promise<
    { name: string; definition: string; deleteAction: string; matchType: string }[]
  > {
    const result = await ctx.db.execute<{
      name: string;
      definition: string;
      deleteAction: string;
      matchType: string;
    }>(
      sql`SELECT conname AS name, pg_get_constraintdef(oid) AS definition,
                 confdeltype AS "deleteAction", confmatchtype AS "matchType"
          FROM pg_constraint
          WHERE conrelid = 'profile'::regclass`,
    );

    return result.rows;
  }

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);

    familyId = await insertFamily();
    otherFamilyId = await insertFamily();
    managerId = await insertAdult(familyId, 'Борис');
    otherFamilyAdultId = await insertAdult(otherFamilyId, 'Чужой');
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it('F8 T006 D-06, D-11, D-23: ребёнок с user_id, language, avatar_url = NULL и управляющим той же семьи вставляется', async () => {
    const rows = await ctx.db
      .insert(profile)
      .values({ familyId, managedByProfileId: managerId, displayName: 'Маша' })
      .returning();

    expect(rows).toEqual([
      expect.objectContaining({
        familyId,
        userId: null,
        managedByProfileId: managerId,
        displayName: 'Маша',
        language: null,
        avatarUrl: null,
      }),
    ]);
  });

  it('F8 T006 D-23, D-01: детский профиль с управляющим другой семьи → 23503 profile_managed_by_family_fk', async () => {
    const result = await failureOf(
      ctx.db
        .insert(profile)
        .values({ familyId, managedByProfileId: otherFamilyAdultId, displayName: 'Маша' }),
    );

    expect(result).toEqual({ code: '23503', constraint: 'profile_managed_by_family_fk' });
  });

  it('F8 T006 D-23: перенос ребёнка к управляющему другой семьи через UPDATE → 23503 profile_managed_by_family_fk', async () => {
    const childId = await insertChild(familyId, managerId);

    const result = await failureOf(
      ctx.db
        .update(profile)
        .set({ managedByProfileId: otherFamilyAdultId })
        .where(eq(profile.id, childId)),
    );

    expect(result).toEqual({ code: '23503', constraint: 'profile_managed_by_family_fk' });
  });

  it('F8 T006 D-23, R-CHD-06: удаление профиля управляющего, пока он управляет, → 23503 profile_managed_by_family_fk, ребёнок на месте', async () => {
    const childId = await insertChild(familyId, managerId);

    const result = await failureOf(ctx.db.delete(profile).where(eq(profile.id, managerId)));

    expect(result).toEqual({ code: '23503', constraint: 'profile_managed_by_family_fk' });
    const rows = await ctx.db
      .select({ id: profile.id, managedByProfileId: profile.managedByProfileId })
      .from(profile)
      .where(eq(profile.id, childId));
    expect(rows).toEqual([{ id: childId, managedByProfileId: managerId }]);
  });

  it('F8 T006 D-23, R-CHD-04: UPDATE ребёнка на самого себя → 23514 profile_not_self_managed_check', async () => {
    const childId = await insertChild(familyId, managerId);

    const result = await failureOf(
      ctx.db.update(profile).set({ managedByProfileId: childId }).where(eq(profile.id, childId)),
    );

    expect(result).toEqual({ code: '23514', constraint: 'profile_not_self_managed_check' });
  });

  it('F8 T006 R-5: ограничения profile_managed_by_profile_id_profile_id_fk F1 в pg_constraint нет', async () => {
    const names = (await constraintsOfProfile()).map((row) => row.name);

    expect(names).not.toContain('profile_managed_by_profile_id_profile_id_fk');
  });

  it('F8 T006 R-5: profile_managed_by_family_fk — (managed_by_profile_id, family_id) → profile (id, family_id), ON DELETE NO ACTION, MATCH SIMPLE', async () => {
    const fk = (await constraintsOfProfile()).find(
      (row) => row.name === 'profile_managed_by_family_fk',
    );

    expect(fk).toEqual({
      name: 'profile_managed_by_family_fk',
      definition:
        'FOREIGN KEY (managed_by_profile_id, family_id) REFERENCES profile(id, family_id)',
      // pg_constraint: confdeltype 'a' — NO ACTION, confmatchtype 's' — MATCH SIMPLE.
      deleteAction: 'a',
      matchType: 's',
    });
  });

  it('F8 T006 R-5: profile_not_self_managed_check — managed_by_profile_id <> id', async () => {
    const check = (await constraintsOfProfile()).find(
      (row) => row.name === 'profile_not_self_managed_check',
    );

    expect(check?.definition).toBe('CHECK ((managed_by_profile_id <> id))');
  });

  it('F8 T006 R-5, MATCH SIMPLE: у взрослого managed_by_profile_id IS NULL — FK не проверяется, профиль вставляется', async () => {
    const adultId = await insertAdult(familyId, 'Анна');

    const rows = await ctx.db
      .select({ managedByProfileId: profile.managedByProfileId })
      .from(profile)
      .where(eq(profile.id, adultId));
    expect(rows).toEqual([{ managedByProfileId: null }]);
  });

  it('F8 T006 D-06: profile_adult_xor_managed_check по-прежнему действует — ребёнок с user_id → 23514', async () => {
    const [account] = await ctx.db
      .insert(user)
      .values({ name: 'Двойной', email: `user-${randomUUID()}@example.test` })
      .returning({ id: user.id });

    const result = await failureOf(
      ctx.db.insert(profile).values({
        familyId,
        userId: account!.id,
        managedByProfileId: managerId,
        displayName: 'Двойной',
        language: 'ru',
      }),
    );

    expect(result).toEqual({ code: '23514', constraint: 'profile_adult_xor_managed_check' });
  });

  it('F8 T006 D-11: profile_adult_language_check по-прежнему действует — взрослый без language → 23514', async () => {
    const [account] = await ctx.db
      .insert(user)
      .values({ name: 'Без языка', email: `user-${randomUUID()}@example.test` })
      .returning({ id: user.id });

    const result = await failureOf(
      ctx.db.insert(profile).values({ familyId, userId: account!.id, displayName: 'Без языка' }),
    );

    expect(result).toEqual({ code: '23514', constraint: 'profile_adult_language_check' });
  });

  it('F8 T006 D-23: фабрика createChildProfile F7 совместима с составным FK', async () => {
    const { family } = await createFamily(ctx);
    const manager = await addMember(ctx, family);

    const child = await createChildProfile(ctx, family, manager, 'Маша');

    const rows = await ctx.db
      .select({
        familyId: profile.familyId,
        userId: profile.userId,
        managedByProfileId: profile.managedByProfileId,
      })
      .from(profile)
      .where(eq(profile.id, child.profileId));
    expect(rows).toEqual([
      { familyId: family.id, userId: null, managedByProfileId: manager.profileId },
    ]);
  });
});
