import { randomUUID } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestContext, resetDb, type TestContext } from '../../test/factories.js';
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

  it('T011 I-1, FR-026: второй профиль с тем же user_id отклоняется', async () => {
    await ctx.db
      .insert(profile)
      .values({ familyId, userId, displayName: 'Первый', language: 'ru' });

    const result = await failureOf(
      ctx.db.insert(profile).values({ familyId, userId, displayName: 'Второй', language: 'en' }),
    );

    expect(result).toEqual({ code: '23505', constraint: 'profile_user_id_uidx' });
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
