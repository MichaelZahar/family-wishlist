import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createFamily,
  createTestContext,
  resetDb,
  type TestContext,
} from '../../test/factories.js';
import { event } from './event.js';
import { organization, profile } from './index.js';

// F4 T008: ограничения таблицы event (specs/003-wishlists/data-model.md, «event», «Ограничения»;
// research.md, R-8, R-9). Проверяются ограничения БД, поэтому события вставляются напрямую через Drizzle.
// Коды Postgres: 23514 — check_violation, 23502 — not_null_violation.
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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('F4 T008 ограничения таблицы event', () => {
  let ctx: TestContext;
  let familyId: string;
  let profileId: string;

  type EventInput = Partial<typeof event.$inferInsert>;

  function insertEvent(fields: EventInput = {}) {
    return ctx.db
      .insert(event)
      .values({
        familyId,
        profileId,
        type: 'birthday',
        title: 'День рождения',
        date: '2027-03-15',
        yearly: true,
        ...fields,
      })
      .returning();
  }

  function checkViolation(constraint: string): DbFailure {
    return { code: '23514', constraint };
  }

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);

    const { family, admin } = await createFamily(ctx);
    familyId = family.id;
    profileId = admin.profileId;
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it.each(['birthday', 'anniversary', 'custom'])(
    'F4 T008 FR-031 R-9: тип %s вставляется',
    async (type) => {
      await expect(failureOf(insertEvent({ type }))).resolves.toBe('inserted');
    },
  );

  it('F4 T008 FR-031 R-9: тип holiday отклоняется event_type_check', async () => {
    await expect(failureOf(insertEvent({ type: 'holiday' }))).resolves.toEqual(
      checkViolation('event_type_check'),
    );
  });

  it('F4 T008 FR-031: границы title 1 и 200 символов принимаются', async () => {
    await expect(failureOf(insertEvent({ title: 'Д' }))).resolves.toBe('inserted');
    await expect(failureOf(insertEvent({ title: 'Д'.repeat(200) }))).resolves.toBe('inserted');
  });

  it.each([
    { label: 'пустой title', title: '' },
    { label: 'title из 201 символа', title: 'Д'.repeat(201) },
    { label: 'пробел в начале title', title: ' День рождения' },
    { label: 'пробел в конце title', title: 'День рождения ' },
  ])('F4 T008 FR-031: $label отклоняется event_title_check', async ({ title }) => {
    await expect(failureOf(insertEvent({ title }))).resolves.toEqual(
      checkViolation('event_title_check'),
    );
  });

  it.each(['1900-01-01', '2100-12-31'])(
    'F4 T008 R-8: граничная дата %s принимается',
    async (date) => {
      await expect(failureOf(insertEvent({ date }))).resolves.toBe('inserted');
    },
  );

  it.each(['1899-12-31', '2101-01-01'])(
    'F4 T008 R-8: дата %s отклоняется event_date_check',
    async (date) => {
      await expect(failureOf(insertEvent({ date }))).resolves.toEqual(
        checkViolation('event_date_check'),
      );
    },
  );

  it('F4 T008 Q-46: строка без yearly отклоняется — значения по умолчанию в БД нет', async () => {
    // Тип вставки Drizzle требует yearly — вставка сырым SQL.
    const result = await failureOf(
      ctx.db.execute(
        sql`INSERT INTO event (family_id, profile_id, type, title, date)
            VALUES (${familyId}, ${profileId}, ${'birthday'}, ${'День рождения'}, ${'2027-03-15'})`,
      ),
    );

    expect(result).toMatchObject({ code: '23502' });
  });

  it('F4 T008 D-01 C5: строка без family_id отклоняется', async () => {
    const result = await failureOf(
      ctx.db.execute(
        sql`INSERT INTO event (profile_id, type, title, date, yearly)
            VALUES (${profileId}, ${'birthday'}, ${'День рождения'}, ${'2027-03-15'}, ${true})`,
      ),
    );

    expect(result).toMatchObject({ code: '23502' });
  });

  it('F4 T008 I-7: id и created_at задаёт БД; date — строка YYYY-MM-DD', async () => {
    const before = Date.now();
    const [row] = await insertEvent({ date: '2028-02-29' });
    const after = Date.now();

    expect(row!.id).toMatch(UUID_RE);
    expect(row!.date).toBe('2028-02-29');
    expect(row!.createdAt).toBeInstanceOf(Date);
    expect(row!.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row!.createdAt.getTime()).toBeLessThanOrEqual(after + 1000);
  });

  it('F4 T008 Q-43: created_at — timestamptz(3), значение хранится с точностью до миллисекунды', async () => {
    const { rows: columns } = await ctx.db.execute<{
      data_type: string;
      datetime_precision: number;
    }>(
      sql`SELECT data_type, datetime_precision FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'event' AND column_name = 'created_at'`,
    );

    expect(columns).toEqual([{ data_type: 'timestamp with time zone', datetime_precision: 3 }]);

    const [row] = await insertEvent();
    const { rows } = await ctx.db.execute<{ truncated: boolean }>(
      sql`SELECT created_at = date_trunc('milliseconds', created_at) AS truncated
          FROM event WHERE id = ${row!.id}`,
    );

    expect(rows).toEqual([{ truncated: true }]);
  });

  it('F4 T008: удаление семьи удаляет её события (ON DELETE CASCADE)', async () => {
    await insertEvent();

    await ctx.db.delete(organization).where(eq(organization.id, familyId));

    const rows = await ctx.db.select({ id: event.id }).from(event);
    expect(rows).toEqual([]);
  });

  it('F4 T008: удаление профиля удаляет его события (ON DELETE CASCADE)', async () => {
    await insertEvent();

    await ctx.db.delete(profile).where(eq(profile.id, profileId));

    const rows = await ctx.db.select({ id: event.id }).from(event);
    expect(rows).toEqual([]);
  });
});
