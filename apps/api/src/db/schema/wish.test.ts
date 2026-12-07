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

// F3 T008: новые столбцы wish (specs/004-link-parsing/data-model.md, «`wish`: новые столбцы»,
// «Ограничения БД»; research.md, R-5, R-16, R-17; N-BAK-03). Вставка напрямую через Drizzle —
// проверяются ограничения БД, а не zod.
describe('F3 T008 новые столбцы wish: image_url, store, parse_status', () => {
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

  const IMAGE_PREFIX = 'https://img.example.test/';

  // Принятая строка: вставка прошла и значения новых столбцов сохранены как пришли.
  // Одного «вставилось» мало: Drizzle молча отбрасывает поля, которых нет в схеме.
  async function expectStored(fields: WishInput) {
    await expect(failureOf(insertWish(fields))).resolves.toBe('inserted');
    const rows = await ctx.db.select().from(wish);

    expect(rows.at(-1)).toMatchObject(fields);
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

  it('F3 T008 FR-020, R-5: строка без новых столбцов получает image_url = NULL, store = NULL, parse_status = not_parsed', async () => {
    const [row] = await insertWish();

    expect(row).toMatchObject({ imageUrl: null, store: null, parseStatus: 'not_parsed' });
  });

  it('F3 T008 FR-020, N-BAK-03: INSERT без новых столбцов (как код F2) получает значения по умолчанию', async () => {
    // Сырой SQL F2: новые столбцы не названы.
    await ctx.db.execute(
      sql`INSERT INTO wish (family_id, owner_profile_id, title) VALUES (${familyId}, ${ownerProfileId}, ${'Книга F2'})`,
    );
    const { rows } = await ctx.db.execute<{
      image_url: string | null;
      store: string | null;
      parse_status: string;
    }>(sql`SELECT image_url, store, parse_status FROM wish`);

    expect(rows).toEqual([{ image_url: null, store: null, parse_status: 'not_parsed' }]);
  });

  it('F3 T008 R-5: parse_status = NULL отклоняется (text, NOT NULL)', async () => {
    const result = await failureOf(
      ctx.db.execute(
        sql`INSERT INTO wish (family_id, owner_profile_id, title, parse_status)
            VALUES (${familyId}, ${ownerProfileId}, ${'Книга'}, NULL)`,
      ),
    );

    expect(result).toMatchObject({ code: '23502' });
  });

  it('F3 T008 R-5: новые столбцы — text; parse_status NOT NULL DEFAULT not_parsed; image_url и store допускают NULL', async () => {
    const { rows } = await ctx.db.execute<{
      column_name: string;
      data_type: string;
      is_nullable: string;
      column_default: string | null;
    }>(
      sql`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = 'wish'
            AND column_name IN ('image_url', 'store', 'parse_status')
          ORDER BY column_name`,
    );

    expect(rows).toEqual([
      { column_name: 'image_url', data_type: 'text', is_nullable: 'YES', column_default: null },
      {
        column_name: 'parse_status',
        data_type: 'text',
        is_nullable: 'NO',
        column_default: "'not_parsed'::text",
      },
      { column_name: 'store', data_type: 'text', is_nullable: 'YES', column_default: null },
    ]);
  });

  it.each(['not_parsed', 'success', 'partial', 'failed'])(
    'F3 T008 R-5: parse_status = %s принимается',
    async (parseStatus) => {
      await expectStored({ parseStatus });
    },
  );

  it.each(['ok', '', 'SUCCESS'])(
    'F3 T008 R-5: parse_status = "%s" отклоняется wish_parse_status_check',
    async (parseStatus) => {
      await expect(failureOf(insertWish({ parseStatus }))).resolves.toEqual(
        checkViolation('wish_parse_status_check'),
      );
    },
  );

  it('F3 T008 FR-025, R-17: image_url https длиной 2048 принимается', async () => {
    const imageUrl = IMAGE_PREFIX + 'a'.repeat(2048 - IMAGE_PREFIX.length);

    await expectStored({ url: 'https://shop.example.test/1', imageUrl, parseStatus: 'success' });
  });

  it('F3 T008 FR-025, R-17: image_url HTTPS://… принимается (~*, без учёта регистра) и хранится как пришло', async () => {
    const imageUrl = 'HTTPS://Img.example.test/A.png';
    const [row] = await insertWish({
      url: 'https://shop.example.test/1',
      imageUrl,
      parseStatus: 'success',
    });

    expect(row!.imageUrl).toBe(imageUrl);
  });

  it.each([
    {
      label: 'image_url длиной 2049',
      imageUrl: IMAGE_PREFIX + 'a'.repeat(2049 - IMAGE_PREFIX.length),
    },
    { label: 'image_url со схемой http', imageUrl: 'http://img.example.test/a' },
    { label: 'image_url без схемы', imageUrl: 'img.example.test/a' },
  ])('F3 T008 FR-025, R-17: $label отклоняется wish_image_url_check', async ({ imageUrl }) => {
    await expect(
      failureOf(
        insertWish({ url: 'https://shop.example.test/1', imageUrl, parseStatus: 'success' }),
      ),
    ).resolves.toEqual(checkViolation('wish_image_url_check'));
  });

  it.each([
    { label: 'store из 1 символа', store: 'S' },
    { label: 'store из 100 символов', store: 'м'.repeat(100) },
    { label: 'store с пробелом внутри', store: 'Мой магазин' },
  ])('F3 T008 FR-023, R-16: $label принимается', async ({ store }) => {
    await expectStored({ url: 'https://shop.example.test/1', store });
  });

  it.each([
    { label: 'пустой store', store: '' },
    { label: 'пробел в начале store', store: ' a' },
    { label: 'пробел в конце store', store: 'a ' },
    { label: 'store из 101 символа', store: 'м'.repeat(101) },
  ])('F3 T008 FR-023, R-16: $label отклоняется wish_store_check', async ({ store }) => {
    await expect(
      failureOf(insertWish({ url: 'https://shop.example.test/1', store })),
    ).resolves.toEqual(checkViolation('wish_store_check'));
  });

  it('F3 T008 data-model «Ограничения БД»: правила между столбцами БД не проверяет — url = NULL и store = Shop вставляется', async () => {
    await expectStored({ url: null, store: 'Shop' });
  });

  it('F3 T008 data-model «Ограничения БД»: картинка при parse_status = not_parsed и без url — БД не проверяет (только zod, R-18)', async () => {
    await expectStored({
      url: null,
      imageUrl: 'https://img.example.test/a.png',
      parseStatus: 'not_parsed',
    });
  });

  it('F3 T008 R-5: ограничения новых столбцов названы как в data-model.md', async () => {
    const { rows } = await ctx.db.execute<{ conname: string }>(
      sql`SELECT conname FROM pg_constraint
          WHERE conrelid = 'public.wish'::regclass AND contype = 'c'
            AND conname IN ('wish_image_url_check', 'wish_store_check', 'wish_parse_status_check')
          ORDER BY conname`,
    );

    expect(rows.map((row) => row.conname)).toEqual([
      'wish_image_url_check',
      'wish_parse_status_check',
      'wish_store_check',
    ]);
  });
});
