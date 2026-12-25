import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createFamily,
  createTestContext,
  createWish,
  resetDb,
  type TestContext,
  type TestFamily,
} from '../../test/factories.js';
import { todayUtcMinus12 } from '../../modules/events/dates.js';
import { event } from './event.js';
import { organization, profile } from './index.js';
import { wishlist, wishlistItem } from './wishlist.js';

// F4 T008: ограничения таблиц wishlist и wishlist_item (specs/003-wishlists/data-model.md,
// «wishlist», «wishlist_item», «Ограничения»; D-14; research.md, R-6). Проверяются ограничения БД,
// поэтому строки вставляются напрямую через Drizzle.
// Коды Postgres: 23514 — check_violation, 23505 — unique_violation, 23502 — not_null_violation.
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

describe('F4 T008 ограничения таблиц wishlist и wishlist_item', () => {
  let ctx: TestContext;
  let family: TestFamily;
  let familyId: string;
  let profileId: string;

  type WishlistInput = Partial<typeof wishlist.$inferInsert>;
  type WishlistItemInput = Partial<typeof wishlistItem.$inferInsert> & {
    wishlistId: string;
    wishId: string;
  };

  function insertWishlist(fields: WishlistInput = {}) {
    return ctx.db
      .insert(wishlist)
      .values({ familyId, ownerProfileId: profileId, title: 'На день рождения', ...fields })
      .returning();
  }

  function insertItem(fields: WishlistItemInput) {
    return ctx.db
      .insert(wishlistItem)
      .values({ familyId, position: 1, ...fields })
      .returning();
  }

  async function newWishlistId(): Promise<string> {
    const [row] = await insertWishlist();
    return row!.id;
  }

  async function newWishId(): Promise<string> {
    const row = await createWish(ctx, { family, profileId });
    return row.id;
  }

  async function newEventId(): Promise<string> {
    const [row] = await ctx.db
      .insert(event)
      .values({
        familyId,
        profileId,
        type: 'birthday',
        title: 'День рождения',
        date: '2027-03-15',
        yearly: true,
      })
      .returning();
    return row!.id;
  }

  function checkViolation(constraint: string): DbFailure {
    return { code: '23514', constraint };
  }

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);

    const created = await createFamily(ctx);
    family = created.family;
    familyId = created.family.id;
    profileId = created.admin.profileId;
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  describe('wishlist', () => {
    it('F4 T008 FR-005: вишлист без события и с событием вставляется', async () => {
      const eventId = await newEventId();

      await expect(failureOf(insertWishlist())).resolves.toBe('inserted');
      await expect(failureOf(insertWishlist({ eventId }))).resolves.toBe('inserted');
    });

    it('F4 T008 FR-005: границы title 1 и 200 символов принимаются', async () => {
      await expect(failureOf(insertWishlist({ title: 'В' }))).resolves.toBe('inserted');
      await expect(failureOf(insertWishlist({ title: 'В'.repeat(200) }))).resolves.toBe('inserted');
    });

    it.each([
      { label: 'пустой title', title: '' },
      { label: 'title из 201 символа', title: 'В'.repeat(201) },
      { label: 'пробел в начале title', title: ' На день рождения' },
      { label: 'пробел в конце title', title: 'На день рождения ' },
    ])('F4 T008 FR-005: $label отклоняется wishlist_title_check', async ({ title }) => {
      await expect(failureOf(insertWishlist({ title }))).resolves.toEqual(
        checkViolation('wishlist_title_check'),
      );
    });

    it('F4 T008 D-01 C5: строка без family_id отклоняется', async () => {
      // Тип вставки Drizzle требует family_id — вставка сырым SQL.
      const result = await failureOf(
        ctx.db.execute(
          sql`INSERT INTO wishlist (owner_profile_id, title)
              VALUES (${profileId}, ${'На день рождения'})`,
        ),
      );

      expect(result).toMatchObject({ code: '23502' });
    });

    it('F4 T008 I-7: id и created_at задаёт БД', async () => {
      const before = Date.now();
      const [row] = await insertWishlist();
      const after = Date.now();

      expect(row!.id).toMatch(UUID_RE);
      expect(row!.eventId).toBeNull();
      expect(row!.createdAt).toBeInstanceOf(Date);
      expect(row!.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect(row!.createdAt.getTime()).toBeLessThanOrEqual(after + 1000);
    });

    it('F4 T008 Q-38: created_at — timestamptz(3), значение хранится с точностью до миллисекунды', async () => {
      const { rows: columns } = await ctx.db.execute<{
        data_type: string;
        datetime_precision: number;
      }>(
        sql`SELECT data_type, datetime_precision FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'wishlist' AND column_name = 'created_at'`,
      );

      expect(columns).toEqual([{ data_type: 'timestamp with time zone', datetime_precision: 3 }]);

      const [row] = await insertWishlist();
      const { rows } = await ctx.db.execute<{ truncated: boolean }>(
        sql`SELECT created_at = date_trunc('milliseconds', created_at) AS truncated
            FROM wishlist WHERE id = ${row!.id}`,
      );

      expect(rows).toEqual([{ truncated: true }]);
    });

    it('F4 T008 D-14 Q-34: удаление события обнуляет wishlist.event_id (ON DELETE SET NULL)', async () => {
      const eventId = await newEventId();
      const [row] = await insertWishlist({ eventId });

      await ctx.db.delete(event).where(eq(event.id, eventId));

      const rows = await ctx.db
        .select({ id: wishlist.id, eventId: wishlist.eventId })
        .from(wishlist);
      expect(rows).toEqual([{ id: row!.id, eventId: null }]);
    });
  });

  describe('wishlist_item', () => {
    it('F4 T008 FR-012: желание добавляется в вишлист', async () => {
      const wishlistId = await newWishlistId();
      const wishId = await newWishId();

      await expect(failureOf(insertItem({ wishlistId, wishId, position: 1 }))).resolves.toBe(
        'inserted',
      );
    });

    it('F4 T008 R-6: position 0 отклоняется wishlist_item_position_check', async () => {
      const wishlistId = await newWishlistId();
      const wishId = await newWishId();

      await expect(failureOf(insertItem({ wishlistId, wishId, position: 0 }))).resolves.toEqual(
        checkViolation('wishlist_item_position_check'),
      );
    });

    it('F4 T008 FR-013 FR-019: повтор position в вишлисте отклоняется wishlist_item_position_uidx', async () => {
      const wishlistId = await newWishlistId();
      const firstWishId = await newWishId();
      const secondWishId = await newWishId();

      await insertItem({ wishlistId, wishId: firstWishId, position: 1 });

      await expect(
        failureOf(insertItem({ wishlistId, wishId: secondWishId, position: 1 })),
      ).resolves.toEqual({ code: '23505', constraint: 'wishlist_item_position_uidx' });
    });

    it('F4 T008 R-6: одинаковый position в разных вишлистах принимается', async () => {
      const firstWishlistId = await newWishlistId();
      const secondWishlistId = await newWishlistId();
      const wishId = await newWishId();

      await insertItem({ wishlistId: firstWishlistId, wishId, position: 1 });

      await expect(
        failureOf(insertItem({ wishlistId: secondWishlistId, wishId, position: 1 })),
      ).resolves.toBe('inserted');
    });

    it('F4 T008 FR-012: повтор желания в вишлисте отклоняется PK (wishlist_id, wish_id)', async () => {
      const wishlistId = await newWishlistId();
      const wishId = await newWishId();

      await insertItem({ wishlistId, wishId, position: 1 });

      const result = await failureOf(insertItem({ wishlistId, wishId, position: 2 }));

      expect(result).toMatchObject({ code: '23505' });
      expect(result).not.toMatchObject({ constraint: 'wishlist_item_position_uidx' });
    });

    it('F4 T008 D-01 C5: строка без family_id отклоняется', async () => {
      const wishlistId = await newWishlistId();
      const wishId = await newWishId();

      // Тип вставки Drizzle требует family_id — вставка сырым SQL.
      const result = await failureOf(
        ctx.db.execute(
          sql`INSERT INTO wishlist_item (wishlist_id, wish_id, position)
              VALUES (${wishlistId}, ${wishId}, ${1})`,
        ),
      );

      expect(result).toMatchObject({ code: '23502' });
    });

    // Находка ревью S-1 (решение человека): составной внешний ключ
    // wishlist_item(wishlist_id, family_id) → wishlist(id, family_id) ON DELETE CASCADE,
    // UNIQUE (id, family_id) на wishlist. family_id состава равен family_id вишлиста (C5, D-01).
    it('F4 S-1 C5: family_id другой семьи при существующих вишлисте и желании той семьи → 23503, строки нет', async () => {
      const wishlistId = await newWishlistId();
      const other = await createFamily(ctx);
      const otherWish = await createWish(ctx, {
        family: other.family,
        profileId: other.admin.profileId,
      });

      const result = await failureOf(
        insertItem({ wishlistId, wishId: otherWish.id, familyId: other.family.id, position: 1 }),
      );

      expect(result).toMatchObject({ code: '23503' });
      expect(await ctx.db.select().from(wishlistItem)).toEqual([]);
    });

    it('F4 S-1 C5: family_id другой семьи при желании своей семьи → 23503', async () => {
      const wishlistId = await newWishlistId();
      const wishId = await newWishId();
      const other = await createFamily(ctx);

      const result = await failureOf(
        insertItem({ wishlistId, wishId, familyId: other.family.id, position: 1 }),
      );

      expect(result).toMatchObject({ code: '23503' });
      expect(await ctx.db.select().from(wishlistItem)).toEqual([]);
    });

    it('F4 S-1: family_id, совпадающий с вишлистом, вставляется при существующей второй семье', async () => {
      const wishlistId = await newWishlistId();
      const wishId = await newWishId();
      await createFamily(ctx);

      await expect(
        failureOf(insertItem({ wishlistId, wishId, familyId, position: 1 })),
      ).resolves.toBe('inserted');
    });

    it('F4 S-1 D-14: при составном ключе удаление вишлиста по-прежнему удаляет только его состав', async () => {
      const keep = await newWishlistId();
      const removed = await newWishlistId();
      const wishId = await newWishId();
      await insertItem({ wishlistId: keep, wishId, position: 1 });
      await insertItem({ wishlistId: removed, wishId, position: 1 });

      await ctx.db.delete(wishlist).where(eq(wishlist.id, removed));

      const rows = await ctx.db.select({ wishlistId: wishlistItem.wishlistId }).from(wishlistItem);
      expect(rows).toEqual([{ wishlistId: keep }]);
    });

    it('F4 T008 D-14 Q-35: удаление вишлиста удаляет его состав (ON DELETE CASCADE)', async () => {
      const wishlistId = await newWishlistId();
      const wishId = await newWishId();
      await insertItem({ wishlistId, wishId, position: 1 });

      await ctx.db.delete(wishlist).where(eq(wishlist.id, wishlistId));

      const rows = await ctx.db.select({ wishId: wishlistItem.wishId }).from(wishlistItem);
      expect(rows).toEqual([]);
    });
  });

  describe('каскад от профиля и семьи', () => {
    async function fillProfile(): Promise<void> {
      const eventId = await newEventId();
      const [row] = await insertWishlist({ eventId });
      const wishId = await newWishId();
      await insertItem({ wishlistId: row!.id, wishId, position: 1 });
    }

    async function remaining() {
      return {
        events: await ctx.db.select({ id: event.id }).from(event),
        wishlists: await ctx.db.select({ id: wishlist.id }).from(wishlist),
        items: await ctx.db.select({ wishId: wishlistItem.wishId }).from(wishlistItem),
      };
    }

    it('F4 T008: удаление профиля удаляет его события, вишлисты и их состав', async () => {
      await fillProfile();

      await ctx.db.delete(profile).where(eq(profile.id, profileId));

      await expect(remaining()).resolves.toEqual({ events: [], wishlists: [], items: [] });
    });

    it('F4 T008: удаление семьи удаляет её события, вишлисты и их состав', async () => {
      await fillProfile();

      await ctx.db.delete(organization).where(eq(organization.id, familyId));

      await expect(remaining()).resolves.toEqual({ events: [], wishlists: [], items: [] });
    });
  });

  // F9 T005: specs/011-gift-history/data-model.md, «Изменения таблиц», «Миграция»; research.md, R-2,
  // R-13; D-44, D-46, N-BAK-03. Имена CHECK и индексов спека не задаёт: проверяются определения. Новые
  // столбцы — сырым SQL: так вставляет и прежний код, который о них не знает.
  describe('F9 T005 архив: столбцы wishlist и wishlist_item', () => {
    const ARCHIVED = {
      status: 'archived',
      archive_on: '2027-03-22',
      archived_event_title: 'День рождения',
      archived_event_date: '2027-03-15',
    };

    function insertRaw(fields: Record<string, string | null>) {
      const names = Object.keys(fields).map((name) => sql`, ${sql.identifier(name)}`);
      const values = Object.values(fields).map((value) => sql`, ${value}`);

      return ctx.db.execute(
        sql`INSERT INTO wishlist (family_id, owner_profile_id, title${sql.join(names)})
            VALUES (${familyId}, ${profileId}, ${'На день рождения'}${sql.join(values)})`,
      );
    }

    /** Определение нарушенного CHECK таблицы wishlist. */
    async function checkOf(failure: DbFailure | 'inserted'): Promise<string | undefined> {
      if (failure === 'inserted') return undefined;
      const { rows } = await ctx.db.execute<{ definition: string }>(
        sql`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
            WHERE conrelid = 'public.wishlist'::regclass AND contype = 'c'
              AND conname = ${failure.constraint}`,
      );
      return rows[0]?.definition;
    }

    async function wishlistCount(): Promise<number> {
      return (await ctx.db.select({ id: wishlist.id }).from(wishlist)).length;
    }

    it('F9 T005 N-BAK-03, D-48: вставка без новых столбцов — active, count_from «сегодня» UTC−12, дня архива и снимка нет', async () => {
      const before = todayUtcMinus12(new Date());
      await insertRaw({});
      const after = todayUtcMinus12(new Date());

      const { rows } = await ctx.db.execute<{ count_from: string }>(
        sql`SELECT status, count_from::text, archive_on::text, archived_event_title,
              archived_event_date::text FROM wishlist`,
      );

      expect(rows).toEqual([
        {
          status: 'active',
          count_from: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) as string,
          archive_on: null,
          archived_event_title: null,
          archived_event_date: null,
        },
      ]);
      // Два значения — на случай полуночи UTC−12 между запросами.
      expect([before, after]).toContain(rows[0]!.count_from);
    });

    it('F9 T005 N-BAK-03, FR-015: вставка в состав без added_on — «сегодня» UTC−12', async () => {
      const wishlistId = await newWishlistId();
      const wishId = await newWishId();
      const before = todayUtcMinus12(new Date());
      await ctx.db.execute(
        sql`INSERT INTO wishlist_item (wishlist_id, wish_id, family_id, position)
            VALUES (${wishlistId}, ${wishId}, ${familyId}, 1)`,
      );
      const after = todayUtcMinus12(new Date());

      const { rows } = await ctx.db.execute<{ added_on: string }>(
        sql`SELECT added_on::text FROM wishlist_item`,
      );

      expect(rows).toHaveLength(1);
      expect([before, after]).toContain(rows[0]!.added_on);
    });

    // «Сегодня» UTC−12 и дата в UTC совпадают половину суток: выражение по умолчанию вычисляется на
    // заданный момент, результат не зависит от времени прогона и пояса соединения.
    it.each([
      ['wishlist', 'count_from'],
      ['wishlist_item', 'added_on'],
    ])(
      'F9 T005 D-16, R-2: %s.%s — date NOT NULL, день по умолчанию меняется в 12:00 UTC',
      async (table, column) => {
        const { rows } = await ctx.db.execute<{
          data_type: string;
          is_nullable: string;
          column_default: string;
        }>(
          sql`SELECT data_type, is_nullable, column_default FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = ${table} AND column_name = ${column}`,
        );
        expect(rows).toMatchObject([{ data_type: 'date', is_nullable: 'NO' }]);

        const clock =
          /(now|statement_timestamp|transaction_timestamp|clock_timestamp)\(\)|CURRENT_TIMESTAMP/i;
        const expression = rows[0]!.column_default;
        expect(expression).toMatch(clock);

        const dayAt = async (moment: string) => {
          const at = expression.replace(clock, `'${moment}'::timestamptz`);
          return ctx.db.transaction(async (tx) => {
            // Дальше всего от UTC−12: дата в поясе соединения всегда другая.
            await tx.execute(sql`SET LOCAL TIME ZONE 'Pacific/Kiritimati'`);
            const result = await tx.execute<{ day: string }>(
              sql.raw(`SELECT (${at})::text AS day`),
            );
            return result.rows[0]!.day;
          });
        };

        await expect(dayAt('2027-03-22T11:59:59Z')).resolves.toBe('2027-03-21');
        await expect(dayAt('2027-03-22T12:00:00Z')).resolves.toBe('2027-03-22');
      },
    );

    it('F9 T005 D-44: архивный вишлист с днём архива и снимком события принимается', async () => {
      await expect(failureOf(insertRaw(ARCHIVED))).resolves.toBe('inserted');
    });

    it.each(['archive_on', 'archived_event_title', 'archived_event_date'])(
      'F9 T005 D-44, FR-009: archived без %s отклоняется CHECK',
      async (column) => {
        const failure = await failureOf(insertRaw({ ...ARCHIVED, [column]: null }));

        expect(failure).toMatchObject({ code: '23514' });
        await expect(checkOf(failure)).resolves.toContain(column);
        await expect(wishlistCount()).resolves.toBe(0);
      },
    );

    it.each(['', 'ARCHIVED', 'gifted'])(
      'F9 T005 D-44: status «%s» вне списка отклоняется CHECK',
      async (status) => {
        const failure = await failureOf(insertRaw({ ...ARCHIVED, status }));

        expect(failure).toMatchObject({ code: '23514' });
        await expect(checkOf(failure)).resolves.toContain('status');
        await expect(wishlistCount()).resolves.toBe(0);
      },
    );

    it('F9 T005: status NULL отклоняется', async () => {
      await expect(failureOf(insertRaw({ status: null }))).resolves.toMatchObject({
        code: '23502',
      });
    });

    it('F9 T005 R-3, L-17: два частичных индекса — проверка просроченных и список архива', async () => {
      const { rows } = await ctx.db.execute<{ indexdef: string }>(
        sql`SELECT indexdef FROM pg_indexes
            WHERE schemaname = 'public' AND tablename = 'wishlist' AND indexdef LIKE '%archive_on%'`,
      );

      const shapes = rows.map(({ indexdef }) =>
        indexdef.replace(/^CREATE INDEX \S+ ON \S+ USING btree /, '').replace(/[()]|::text/g, ''),
      );
      expect(shapes).toHaveLength(2);
      expect(shapes).toContainEqual(
        "family_id, owner_profile_id, archive_on DESC, id DESC WHERE status = 'archived'",
      );
      const due = shapes.find((shape) => shape.startsWith('family_id, archive_on WHERE '));
      expect(due).toContain("status = 'active'");
      expect(due).toContain('event_id IS NOT NULL');
    });
  });
});
