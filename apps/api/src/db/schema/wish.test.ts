import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createFamily,
  createTestContext,
  resetDb,
  type TestContext,
} from '../../test/factories.js';
import { organization, profile } from './index.js';
import { wish } from './wish.js';

// F2 T006: ограничения таблицы wish (data-model.md, I-1, I-4, D-09; research.md, R-4, R-5).
// Проверяются ограничения БД, поэтому желания вставляются напрямую через Drizzle.
// Коды Postgres: 23514 — check_violation, 23502 — not_null_violation, 22003 — numeric_value_out_of_range.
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

describe('F2 T006 ограничения таблицы wish', () => {
  let ctx: TestContext;
  let familyId: string;
  let ownerProfileId: string;

  type WishInput = Partial<typeof wish.$inferInsert>;

  function insertWish(fields: WishInput = {}) {
    return ctx.db
      .insert(wish)
      .values({ familyId, ownerProfileId, title: 'Книга', ...fields })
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
    ownerProfileId = admin.profileId;
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it('F2 T006 I-1: корректное абстрактное и конкретное желание вставляются', async () => {
    await expect(failureOf(insertWish())).resolves.toBe('inserted');
    await expect(
      failureOf(
        insertWish({
          title: 'Наушники',
          description: 'Беспроводные',
          url: 'https://shop.example.test/item/1',
          price: '1500.50',
          currency: 'EUR',
        }),
      ),
    ).resolves.toBe('inserted');
  });

  it('F2 T006 FR-006: границы title 1 и 200 символов принимаются', async () => {
    await expect(failureOf(insertWish({ title: 'К' }))).resolves.toBe('inserted');
    await expect(failureOf(insertWish({ title: 'К'.repeat(200) }))).resolves.toBe('inserted');
  });

  it.each([
    { label: 'пустой title', title: '' },
    { label: 'title из 201 символа', title: 'К'.repeat(201) },
    { label: 'пробел в начале title', title: ' Книга' },
    { label: 'пробел в конце title', title: 'Книга ' },
  ])('F2 T006 FR-006: $label отклоняется wish_title_check', async ({ title }) => {
    await expect(failureOf(insertWish({ title }))).resolves.toEqual(
      checkViolation('wish_title_check'),
    );
  });

  it('F2 T006 FR-007: description из 2000 символов принимается', async () => {
    await expect(failureOf(insertWish({ description: 'о'.repeat(2000) }))).resolves.toBe(
      'inserted',
    );
  });

  it.each([
    { label: 'пустой description', description: '' },
    { label: 'description из 2001 символа', description: 'о'.repeat(2001) },
  ])('F2 T006 FR-007: $label отклоняется wish_description_check', async ({ description }) => {
    await expect(failureOf(insertWish({ description }))).resolves.toEqual(
      checkViolation('wish_description_check'),
    );
  });

  it('F2 T006 FR-008: url http:// длиной 2048 принимается', async () => {
    const prefix = 'http://shop.example.test/';
    const url = prefix + 'a'.repeat(2048 - prefix.length);

    await expect(failureOf(insertWish({ url }))).resolves.toBe('inserted');
  });

  it.each([
    { label: 'url со схемой ftp', url: 'ftp://shop.example.test/item' },
    {
      label: 'url длиной 2049',
      url: 'https://shop.example.test/' + 'a'.repeat(2049 - 'https://shop.example.test/'.length),
    },
  ])('F2 T006 FR-008: $label отклоняется wish_url_check', async ({ url }) => {
    await expect(failureOf(insertWish({ url }))).resolves.toEqual(checkViolation('wish_url_check'));
  });

  it.each(['0', '999999999', '999999999.00'])(
    'F2 T006 FR-009: цена %s принимается',
    async (price) => {
      await expect(failureOf(insertWish({ price, currency: 'RUB' }))).resolves.toBe('inserted');
    },
  );

  it.each(['-1', '999999999.5'])(
    'F2 T006 FR-009: цена %s отклоняется wish_price_check',
    async (price) => {
      await expect(failureOf(insertWish({ price, currency: 'RUB' }))).resolves.toEqual(
        checkViolation('wish_price_check'),
      );
    },
  );

  it('F2 T006 FR-009 R-5: цена 1000000000 отклоняется переполнением numeric(11, 2), код 22003', async () => {
    const result = await failureOf(insertWish({ price: '1000000000', currency: 'RUB' }));

    expect(result).toMatchObject({ code: '22003' });
  });

  it.each([
    { label: 'цена без валюты', fields: { price: '100' } },
    { label: 'валюта без цены', fields: { currency: 'RUB' } },
  ])('F2 T006 FR-010: $label отклоняется wish_price_currency_check', async ({ fields }) => {
    await expect(failureOf(insertWish(fields))).resolves.toEqual(
      checkViolation('wish_price_currency_check'),
    );
  });

  it('F2 T006 FR-011: валюта в нижнем регистре отклоняется wish_currency_check', async () => {
    await expect(failureOf(insertWish({ price: '100', currency: 'usd' }))).resolves.toEqual(
      checkViolation('wish_currency_check'),
    );
  });

  it('F2 T006 D-01 C5: строка без family_id отклоняется', async () => {
    // Тип вставки Drizzle требует family_id — вставка сырым SQL.
    const result = await failureOf(
      ctx.db.execute(
        sql`INSERT INTO wish (owner_profile_id, title) VALUES (${ownerProfileId}, ${'Книга'})`,
      ),
    );

    expect(result).toMatchObject({ code: '23502' });
  });

  it('F2 T006 D-01: строка без owner_profile_id отклоняется', async () => {
    const result = await failureOf(
      ctx.db.execute(sql`INSERT INTO wish (family_id, title) VALUES (${familyId}, ${'Книга'})`),
    );

    expect(result).toMatchObject({ code: '23502' });
  });

  it('F2 T006 I-4: id и created_at задаёт БД', async () => {
    const before = Date.now();
    const [row] = await insertWish();
    const after = Date.now();

    expect(row!.id).toMatch(UUID_RE);
    expect(row!.createdAt).toBeInstanceOf(Date);
    expect(row!.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row!.createdAt.getTime()).toBeLessThanOrEqual(after + 1000);
    expect(row!.deletedAt).toBeNull();
  });

  it('F2 T006 R-4: created_at — timestamptz(3), значение хранится с точностью до миллисекунды', async () => {
    const { rows: columns } = await ctx.db.execute<{
      data_type: string;
      datetime_precision: number;
    }>(
      sql`SELECT data_type, datetime_precision FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'wish' AND column_name = 'created_at'`,
    );

    expect(columns).toEqual([{ data_type: 'timestamp with time zone', datetime_precision: 3 }]);

    const [row] = await insertWish();
    const { rows } = await ctx.db.execute<{ truncated: boolean }>(
      sql`SELECT created_at = date_trunc('milliseconds', created_at) AS truncated
          FROM wish WHERE id = ${row!.id}`,
    );

    expect(rows).toEqual([{ truncated: true }]);
  });

  it('F2 T006 D-09: удаление семьи удаляет её желания (ON DELETE CASCADE)', async () => {
    await insertWish();

    await ctx.db.delete(organization).where(eq(organization.id, familyId));

    const rows = await ctx.db.select({ id: wish.id }).from(wish);
    expect(rows).toEqual([]);
  });

  it('F2 T006 D-09: удаление профиля удаляет его желания (ON DELETE CASCADE)', async () => {
    await insertWish();

    await ctx.db.delete(profile).where(eq(profile.id, ownerProfileId));

    const rows = await ctx.db.select({ id: wish.id }).from(wish);
    expect(rows).toEqual([]);
  });
});
