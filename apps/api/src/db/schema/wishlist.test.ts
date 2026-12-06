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
});
