import { createHash } from 'node:crypto';

import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  addMember,
  createFamily,
  createTestContext,
  createWishlist,
  resetDb,
  type TestContext,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { organization, profile, wishlist } from './index.js';
import { shareLink, wishlistShare } from './wishlist-access.js';

// F5 T009: ограничения и индексы таблиц wishlist_share и share_link
// (specs/006-wishlist-access/data-model.md, «wishlist_share», «share_link», «profile», «Ограничения»,
// «Индексы»; research.md, R-7; D-01, D-07, D-08, D-21, D-22; I-3, I-5, I-6). Проверяются ограничения
// БД, поэтому строки вставляются напрямую через Drizzle, как в wishlist.test.ts F4.
// Коды Postgres: 23514 — check_violation, 23505 — unique_violation, 23503 — foreign_key_violation,
// 23502 — not_null_violation.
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

let hashSequence = 0;

// Отозванная ссылка с явными created_at и revoked_at: `DEFAULT now()` берёт часы Postgres, они могут
// опережать `new Date()` процесса тестов, и share_link_revoked_check отклонил бы строку (R-9).
function revokedTimes(): { createdAt: Date; revokedAt: Date } {
  return {
    createdAt: new Date('2026-06-01T12:00:00.000Z'),
    revokedAt: new Date('2026-06-02T12:00:00.000Z'),
  };
}

// Хеш абстрактного значения в формате D-08: SHA-256, 64 символа hex. Настоящих токенов нет (C14).
function nextHash(): string {
  hashSequence += 1;
  return createHash('sha256').update(`t009-${hashSequence}`).digest('hex');
}

describe('F5 T009 ограничения таблиц wishlist_share и share_link', () => {
  let ctx: TestContext;
  let family: TestFamily;
  let familyId: string;
  let owner: TestUser;
  let recipient: TestUser;
  let wishlistId: string;

  type ShareInput = Partial<typeof wishlistShare.$inferInsert>;
  type LinkInput = Partial<typeof shareLink.$inferInsert>;

  function insertShare(fields: ShareInput = {}) {
    return ctx.db
      .insert(wishlistShare)
      .values({ wishlistId, recipientProfileId: recipient.profileId, familyId, ...fields })
      .returning();
  }

  function insertLink(fields: LinkInput = {}) {
    return ctx.db
      .insert(shareLink)
      .values({ wishlistId, familyId, tokenHash: nextHash(), ...fields })
      .returning();
  }

  async function newWishlistId(): Promise<string> {
    const row = await createWishlist(ctx, { family, profileId: owner.profileId });
    return row.id;
  }

  async function otherFamily(): Promise<{ family: TestFamily; admin: TestUser; member: TestUser }> {
    const created = await createFamily(ctx);
    const member = await addMember(ctx, created.family);

    return { ...created, member };
  }

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);

    const created = await createFamily(ctx);
    family = created.family;
    familyId = created.family.id;
    owner = created.admin;
    recipient = await addMember(ctx, family);
    wishlistId = await newWishlistId();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  describe('profile', () => {
    it('F5 T009 D-07: profile_id_family_uidx — UNIQUE (id, family_id) на profile', async () => {
      const { rows } = await ctx.db.execute<{ contype: string; definition: string }>(
        sql`SELECT contype, pg_get_constraintdef(oid) AS definition FROM pg_constraint
            WHERE conrelid = 'public.profile'::regclass AND conname = 'profile_id_family_uidx'`,
      );

      expect(rows).toEqual([{ contype: 'u', definition: 'UNIQUE (id, family_id)' }]);
    });
  });

  describe('wishlist_share', () => {
    it('F5 T009 FR-001: доступ получателю той же семьи вставляется', async () => {
      await expect(failureOf(insertShare())).resolves.toBe('inserted');
    });

    it('F5 T009 FR-004: повтор (wishlist_id, recipient_profile_id) отклоняется wishlist_share_pkey', async () => {
      await insertShare();

      await expect(failureOf(insertShare())).resolves.toEqual({
        code: '23505',
        constraint: 'wishlist_share_pkey',
      });
    });

    it('F5 T009 FR-004: один профиль получает доступ к разным вишлистам, вишлист — разным профилям', async () => {
      const secondWishlistId = await newWishlistId();
      const secondRecipient = await addMember(ctx, family);

      await insertShare();
      await expect(failureOf(insertShare({ wishlistId: secondWishlistId }))).resolves.toBe(
        'inserted',
      );
      await expect(
        failureOf(insertShare({ recipientProfileId: secondRecipient.profileId })),
      ).resolves.toBe('inserted');
    });

    it('F5 T009 D-01 C5: family_id, отличный от family_id вишлиста, → 23503 wishlist_share_wishlist_family_fk', async () => {
      // Получатель и family_id — другой семьи: составной FK на profile выполнен, нарушен FK на wishlist.
      const other = await otherFamily();

      const result = await failureOf(
        insertShare({ recipientProfileId: other.member.profileId, familyId: other.family.id }),
      );

      expect(result).toEqual({ code: '23503', constraint: 'wishlist_share_wishlist_family_fk' });
      expect(await ctx.db.select().from(wishlistShare)).toEqual([]);
    });

    it('F5 T009 D-07: профиль другой семьи → 23503 wishlist_share_recipient_family_fk', async () => {
      const other = await otherFamily();

      const result = await failureOf(insertShare({ recipientProfileId: other.member.profileId }));

      expect(result).toEqual({ code: '23503', constraint: 'wishlist_share_recipient_family_fk' });
      expect(await ctx.db.select().from(wishlistShare)).toEqual([]);
    });

    it('F5 T009 D-01 C5: строка без family_id отклоняется', async () => {
      // Тип вставки Drizzle требует family_id — вставка сырым SQL.
      const result = await failureOf(
        ctx.db.execute(
          sql`INSERT INTO wishlist_share (wishlist_id, recipient_profile_id)
              VALUES (${wishlistId}, ${recipient.profileId})`,
        ),
      );

      expect(result).toMatchObject({ code: '23502' });
    });

    it('F5 T009 I-6: created_at задаёт БД', async () => {
      const before = Date.now();
      const [row] = await insertShare();
      const after = Date.now();

      expect(row!.createdAt).toBeInstanceOf(Date);
      expect(row!.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect(row!.createdAt.getTime()).toBeLessThanOrEqual(after + 1000);
    });
  });

  describe('share_link', () => {
    it('F5 T009 FR-016: активная ссылка вишлиста вставляется; id и created_at задаёт БД, revoked_at — NULL', async () => {
      const before = Date.now();
      const [row] = await insertLink();
      const after = Date.now();

      expect(row!.id).toMatch(UUID_RE);
      expect(row!.revokedAt).toBeNull();
      expect(row!.createdAt).toBeInstanceOf(Date);
      expect(row!.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect(row!.createdAt.getTime()).toBeLessThanOrEqual(after + 1000);
    });

    it('F5 T009 D-01 C5: family_id другой семьи → 23503 share_link_wishlist_family_fk', async () => {
      const other = await otherFamily();

      const result = await failureOf(insertLink({ familyId: other.family.id }));

      expect(result).toEqual({ code: '23503', constraint: 'share_link_wishlist_family_fk' });
      expect(await ctx.db.select().from(shareLink)).toEqual([]);
    });

    it('F5 T009 FR-016 ADR-005: повтор token_hash → 23505 share_link_token_hash_uidx', async () => {
      const tokenHash = nextHash();
      const secondWishlistId = await newWishlistId();
      await insertLink({ tokenHash });

      await expect(
        failureOf(insertLink({ wishlistId: secondWishlistId, tokenHash })),
      ).resolves.toEqual({ code: '23505', constraint: 'share_link_token_hash_uidx' });
    });

    it.each([
      { label: '63 символа', tokenHash: 'a'.repeat(63) },
      { label: '65 символов', tokenHash: 'a'.repeat(65) },
      { label: 'hex в верхнем регистре', tokenHash: 'A'.repeat(64) },
      { label: 'символы вне hex', tokenHash: 'g'.repeat(64) },
      { label: 'пустая строка', tokenHash: '' },
    ])(
      'F5 T009 D-08: token_hash — $label → 23514 share_link_token_hash_check',
      async ({ tokenHash }) => {
        await expect(failureOf(insertLink({ tokenHash }))).resolves.toEqual({
          code: '23514',
          constraint: 'share_link_token_hash_check',
        });
      },
    );

    it('F5 T009 D-08: SHA-256 в hex (64 символа 0-9a-f) принимается', async () => {
      await expect(
        failureOf(insertLink({ tokenHash: '0123456789abcdef'.repeat(4) })),
      ).resolves.toBe('inserted');
    });

    it('F5 T009 D-21 I-3: вторая активная ссылка вишлиста → 23505 share_link_active_uidx', async () => {
      await insertLink();

      await expect(failureOf(insertLink())).resolves.toEqual({
        code: '23505',
        constraint: 'share_link_active_uidx',
      });
      expect(await ctx.db.select().from(shareLink)).toHaveLength(1);
    });

    it('F5 T009 D-21 I-3: отозванная и активная ссылки одного вишлиста принимаются; отозванных — сколько угодно', async () => {
      await expect(failureOf(insertLink(revokedTimes()))).resolves.toBe('inserted');
      await expect(failureOf(insertLink(revokedTimes()))).resolves.toBe('inserted');
      await expect(failureOf(insertLink())).resolves.toBe('inserted');
    });

    it('F5 T009 D-21: активные ссылки разных вишлистов принимаются', async () => {
      const secondWishlistId = await newWishlistId();
      await insertLink();

      await expect(failureOf(insertLink({ wishlistId: secondWishlistId }))).resolves.toBe(
        'inserted',
      );
    });

    it('F5 T009 R-9: revoked_at раньше created_at → 23514 share_link_revoked_check', async () => {
      const createdAt = new Date('2026-06-01T12:00:00.500Z');

      await expect(
        failureOf(insertLink({ createdAt, revokedAt: new Date('2026-06-01T12:00:00.499Z') })),
      ).resolves.toEqual({ code: '23514', constraint: 'share_link_revoked_check' });
    });

    it('F5 T009 R-9: revoked_at, равный created_at, принимается', async () => {
      const createdAt = new Date('2026-06-01T12:00:00.500Z');

      await expect(failureOf(insertLink({ createdAt, revokedAt: createdAt }))).resolves.toBe(
        'inserted',
      );
    });

    it('F5 T009 D-01 C5: строка без family_id отклоняется', async () => {
      // Тип вставки Drizzle требует family_id — вставка сырым SQL.
      const result = await failureOf(
        ctx.db.execute(
          sql`INSERT INTO share_link (wishlist_id, token_hash) VALUES (${wishlistId}, ${nextHash()})`,
        ),
      );

      expect(result).toMatchObject({ code: '23502' });
    });
  });

  describe('время с точностью до миллисекунды', () => {
    it.each([
      { table: 'wishlist_share', column: 'created_at' },
      { table: 'share_link', column: 'created_at' },
      { table: 'share_link', column: 'revoked_at' },
    ])('F5 T009: $table.$column — timestamptz(3)', async ({ table, column }) => {
      const { rows } = await ctx.db.execute<{ data_type: string; datetime_precision: number }>(
        sql`SELECT data_type, datetime_precision FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = ${table} AND column_name = ${column}`,
      );

      expect(rows).toEqual([{ data_type: 'timestamp with time zone', datetime_precision: 3 }]);
    });

    it('F5 T009: created_at, заданное БД, хранится с точностью до миллисекунды', async () => {
      await insertShare();
      const [link] = await insertLink();

      const { rows } = await ctx.db.execute<{ truncated: boolean }>(
        sql`SELECT created_at = date_trunc('milliseconds', created_at) AS truncated
            FROM wishlist_share
            UNION ALL
            SELECT created_at = date_trunc('milliseconds', created_at)
            FROM share_link WHERE id = ${link!.id}`,
      );

      expect(rows).toEqual([{ truncated: true }, { truncated: true }]);
    });
  });

  describe('индексы (data-model.md, «Индексы»)', () => {
    it.each([
      {
        name: 'wishlist_share_recipient_idx',
        definition:
          'CREATE INDEX wishlist_share_recipient_idx ON public.wishlist_share USING btree (family_id, recipient_profile_id, created_at DESC, wishlist_id DESC)',
      },
      {
        name: 'share_link_token_hash_uidx',
        definition:
          'CREATE UNIQUE INDEX share_link_token_hash_uidx ON public.share_link USING btree (token_hash)',
      },
      {
        name: 'share_link_active_uidx',
        definition:
          'CREATE UNIQUE INDEX share_link_active_uidx ON public.share_link USING btree (wishlist_id) WHERE (revoked_at IS NULL)',
      },
      {
        name: 'share_link_wishlist_idx',
        definition:
          'CREATE INDEX share_link_wishlist_idx ON public.share_link USING btree (wishlist_id, family_id)',
      },
      {
        name: 'wishlist_share_pkey',
        definition:
          'CREATE UNIQUE INDEX wishlist_share_pkey ON public.wishlist_share USING btree (wishlist_id, recipient_profile_id)',
      },
    ])('F5 T009 R-10 R-11: индекс $name', async ({ name, definition }) => {
      const { rows } = await ctx.db.execute<{ indexdef: string }>(
        sql`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ${name}`,
      );

      expect(rows).toEqual([{ indexdef: definition }]);
    });
  });

  describe('каскады (D-22, I-5)', () => {
    async function fill(): Promise<{ keptWishlistId: string }> {
      const keptWishlistId = await newWishlistId();

      await insertShare();
      await insertLink(revokedTimes());
      await insertLink();
      await insertShare({ wishlistId: keptWishlistId });
      await insertLink({ wishlistId: keptWishlistId });

      return { keptWishlistId };
    }

    async function remaining() {
      return {
        shares: await ctx.db
          .select({
            wishlistId: wishlistShare.wishlistId,
            recipientProfileId: wishlistShare.recipientProfileId,
          })
          .from(wishlistShare),
        links: await ctx.db.select({ wishlistId: shareLink.wishlistId }).from(shareLink),
      };
    }

    it('F5 T009 D-22 I-5: удаление вишлиста удаляет его wishlist_share и share_link, чужие строки остаются', async () => {
      const { keptWishlistId } = await fill();

      await ctx.db.delete(wishlist).where(eq(wishlist.id, wishlistId));

      await expect(remaining()).resolves.toEqual({
        shares: [{ wishlistId: keptWishlistId, recipientProfileId: recipient.profileId }],
        links: [{ wishlistId: keptWishlistId }],
      });
    });

    it('F5 T009 D-22 I-5: удаление профиля получателя удаляет его wishlist_share; ссылки и доступы других профилей остаются', async () => {
      const other = await addMember(ctx, family);
      await fill();
      await insertShare({ recipientProfileId: other.profileId });

      await ctx.db.delete(profile).where(eq(profile.id, recipient.profileId));

      const left = await remaining();
      expect(left.shares).toEqual([{ wishlistId, recipientProfileId: other.profileId }]);
      expect(left.links).toHaveLength(3);
    });

    it('F5 T009 D-22 I-5: удаление профиля владельца удаляет все строки F5 его вишлистов', async () => {
      await fill();

      await ctx.db.delete(profile).where(eq(profile.id, owner.profileId));

      await expect(remaining()).resolves.toEqual({ shares: [], links: [] });
    });

    it('F5 T009 D-22: удаление семьи удаляет все строки F5', async () => {
      await fill();

      await ctx.db.delete(organization).where(eq(organization.id, familyId));

      await expect(remaining()).resolves.toEqual({ shares: [], links: [] });
    });
  });
});
