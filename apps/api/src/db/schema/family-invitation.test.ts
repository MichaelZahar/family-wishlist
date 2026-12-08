import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  addMember,
  createFamily,
  createTestContext,
  resetDb,
  type TestContext,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { familyInvitation } from './family-invitation.js';
import { profile, user } from './index.js';

// F7 T005: изменения таблицы family_invitation (specs/005-admin-panel/data-model.md,
// «`family_invitation`: изменения», «Миграция»; research.md R-8, R-9; FR-015, D-20, I-4, N-BAK-03).
// Проверяются ограничения БД, поэтому приглашения вставляются напрямую через Drizzle.
// Коды Postgres: 23503 — foreign_key_violation.
type DbFailure = { code: string | undefined };

async function failureOf(query: PromiseLike<unknown>): Promise<DbFailure | 'done'> {
  try {
    await query;
    return 'done';
  } catch (error) {
    // Drizzle оборачивает ошибку драйвера: исходная лежит в cause.
    const source = error instanceof Error && error.cause ? error.cause : error;
    const { code } = source as { code?: string };

    return { code };
  }
}

const UNKNOWN_PROFILE_ID = '00000000-0000-4000-8000-000000000000';
const DAY_MS = 86_400_000;

let tokenSequence = 0;

function nextTokenHash(): string {
  tokenSequence += 1;
  return `fake-token-hash-${tokenSequence}`;
}

describe('F7 T005 таблица family_invitation: SET NULL и timestamptz(3)', () => {
  let ctx: TestContext;
  let family: TestFamily;
  let admin: TestUser;

  type InvitationInput = Partial<typeof familyInvitation.$inferInsert>;

  async function insertInvitation(fields: InvitationInput = {}) {
    const [row] = await ctx.db
      .insert(familyInvitation)
      .values({
        familyId: family.id,
        tokenHash: nextTokenHash(),
        createdByProfileId: admin.profileId,
        expiresAt: new Date(Date.now() + 7 * DAY_MS),
        ...fields,
      })
      .returning();

    if (!row) throw new Error('Приглашение не вставлено');
    return row;
  }

  async function readInvitation(id: string) {
    const [row] = await ctx.db.select().from(familyInvitation).where(eq(familyInvitation.id, id));
    return row;
  }

  // Микросекунды внутри секунды: при timestamptz(3) кратны 1000.
  async function microsecondsOf(id: string): Promise<number> {
    const { rows } = await ctx.db.execute<{ us: string }>(
      sql`SELECT (extract(microseconds FROM created_at) % 1000000)::bigint::text AS us
          FROM family_invitation WHERE id = ${id}`,
    );
    return Number(rows[0]?.us);
  }

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    ({ family, admin } = await createFamily(ctx));
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it('F7 T005 data-model: схема БД — created_by_profile_id NULL, обе ссылки ON DELETE SET NULL, created_at timestamptz(3) DEFAULT now()', async () => {
    const { rows: columns } = await ctx.db.execute<{
      column_name: string;
      is_nullable: string;
      datetime_precision: number | null;
      column_default: string | null;
    }>(
      sql`SELECT column_name, is_nullable, datetime_precision, column_default
          FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'family_invitation'
            AND column_name IN ('created_by_profile_id', 'used_by_profile_id', 'created_at')
          ORDER BY column_name`,
    );
    const { rows: rules } = await ctx.db.execute<{ column_name: string; delete_rule: string }>(
      sql`SELECT kcu.column_name, rc.delete_rule
          FROM information_schema.referential_constraints rc
          JOIN information_schema.key_column_usage kcu
            ON kcu.constraint_name = rc.constraint_name AND kcu.constraint_schema = rc.constraint_schema
          WHERE kcu.table_schema = 'public' AND kcu.table_name = 'family_invitation'
            AND kcu.column_name IN ('created_by_profile_id', 'used_by_profile_id')
          ORDER BY kcu.column_name`,
    );

    expect(columns).toEqual([
      expect.objectContaining({
        column_name: 'created_at',
        is_nullable: 'NO',
        datetime_precision: 3,
        column_default: 'now()',
      }),
      expect.objectContaining({ column_name: 'created_by_profile_id', is_nullable: 'YES' }),
      expect.objectContaining({ column_name: 'used_by_profile_id', is_nullable: 'YES' }),
    ]);
    expect(rules).toEqual([
      { column_name: 'created_by_profile_id', delete_rule: 'SET NULL' },
      { column_name: 'used_by_profile_id', delete_rule: 'SET NULL' },
    ]);
  });

  it('F7 T005 FR-015: строка с created_by_profile_id = NULL (автор удалён) вставляется', async () => {
    const row = await insertInvitation({ createdByProfileId: null });

    expect((await readInvitation(row.id))?.createdByProfileId).toBeNull();
  });

  it('F7 T005 I-4, D-20: DELETE FROM profile автора обнуляет created_by_profile_id; token_hash, даты и family_id прежние', async () => {
    const author = await addMember(ctx, family);
    const invitation = await insertInvitation({ createdByProfileId: author.profileId });

    await expect(
      failureOf(ctx.db.delete(profile).where(eq(profile.id, author.profileId))),
    ).resolves.toBe('done');

    expect(await readInvitation(invitation.id)).toEqual({
      ...invitation,
      createdByProfileId: null,
    });
  });

  it('F7 T005 I-4, FR-015: DELETE FROM profile вступившего обнуляет used_by_profile_id, used_at не меняется', async () => {
    const joined = await addMember(ctx, family);
    const usedAt = new Date('2026-12-07T09:00:00.000Z');
    const invitation = await insertInvitation({ usedAt, usedByProfileId: joined.profileId });

    await expect(
      failureOf(ctx.db.delete(profile).where(eq(profile.id, joined.profileId))),
    ).resolves.toBe('done');

    const row = await readInvitation(invitation.id);

    expect(row).toEqual({ ...invitation, usedByProfileId: null });
    expect(row?.usedAt).toEqual(usedAt);
  });

  it('F7 T005 R-2: удаление user автора каскадом через profile обнуляет created_by_profile_id, строка остаётся', async () => {
    const author = await addMember(ctx, family);
    const invitation = await insertInvitation({ createdByProfileId: author.profileId });

    await expect(failureOf(ctx.db.delete(user).where(eq(user.id, author.userId)))).resolves.toBe(
      'done',
    );

    expect(await ctx.db.select().from(profile).where(eq(profile.id, author.profileId))).toEqual([]);
    expect(await readInvitation(invitation.id)).toEqual({
      ...invitation,
      createdByProfileId: null,
    });
  });

  // Страж: ограничение FK сохраняется после смены ON DELETE; проходит и до миграции.
  it('F7 T005: ссылка на несуществующий профиль по-прежнему отклоняется — 23503', async () => {
    await expect(
      failureOf(insertInvitation({ createdByProfileId: UNKNOWN_PROFILE_ID })),
    ).resolves.toEqual({ code: '23503' });
    await expect(
      failureOf(insertInvitation({ usedAt: new Date(), usedByProfileId: UNKNOWN_PROFILE_ID })),
    ).resolves.toEqual({ code: '23503' });
  });

  it('F7 T005 R-8: created_at хранит миллисекунды — .123 читается обратно, микросекунды отбрасываются', async () => {
    // Значение с микросекундами задаётся литералом SQL: Date их не хранит.
    const [row] = await ctx.db
      .insert(familyInvitation)
      .values({
        familyId: family.id,
        tokenHash: nextTokenHash(),
        createdByProfileId: admin.profileId,
        createdAt: sql`'2026-12-07T10:00:00.123456Z'::timestamptz`,
        expiresAt: new Date('2026-12-14T10:00:00.000Z'),
      })
      .returning({ id: familyInvitation.id });
    if (!row) throw new Error('Приглашение не вставлено');

    const read = await readInvitation(row.id);

    expect(read?.createdAt.toISOString()).toBe('2026-12-07T10:00:00.123Z');
    expect(await microsecondsOf(row.id)).toBe(123_000);
  });

  it('F7 T005 R-8: created_at без значения задаёт БД (DEFAULT now()) с точностью до миллисекунд', async () => {
    const before = Date.now();
    const row = await insertInvitation();
    const after = Date.now();

    expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row.createdAt.getTime()).toBeLessThanOrEqual(after + 1000);
    expect((await microsecondsOf(row.id)) % 1000).toBe(0);
  });
});
