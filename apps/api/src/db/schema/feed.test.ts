import { randomUUID } from 'node:crypto';

import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  addMember,
  addToWishlist,
  createChildProfile,
  createFamily,
  createTestContext,
  createWish,
  createWishlist,
  resetDb,
  shareWishlist,
  type TestContext,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';

// F14 T012: ограничения, индексы и каскады таблиц feed_entry и feed_mark
// (specs/009-updates-feed/data-model.md; research.md, R-3, R-7; I-1…I-3, I-6, S-1; D-01, D-28, D-29).
// Проверяются ограничения БД, поэтому строки вставляются прямым SQL: значения вне типов Drizzle
// (неизвестный вид, пропущенный столбец) иначе не записать. Имена ограничений спека не задаёт:
// нарушенный FK проверяется по определению.
// Коды Postgres: 23505 — unique_violation, 23514 — check_violation, 23503 — foreign_key_violation,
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

const ENTRY_PRIMARY_KEY = 'PRIMARY KEY (entry_id, wishlist_id, wish_id)';
const SHARE_FK =
  'FOREIGN KEY (wishlist_id, recipient_profile_id, family_id) REFERENCES wishlist_share(wishlist_id, recipient_profile_id, family_id) ON DELETE CASCADE';
const WISH_FK = 'FOREIGN KEY (wish_id, family_id) REFERENCES wish(id, family_id) ON DELETE CASCADE';
const ITEM_FK =
  'FOREIGN KEY (wishlist_id, live_wish_id) REFERENCES wishlist_item(wishlist_id, wish_id) ON DELETE CASCADE';
const MARK_PRIMARY_KEY = 'PRIMARY KEY (recipient_profile_id)';
const MARK_PROFILE_FK =
  'FOREIGN KEY (recipient_profile_id, family_id) REFERENCES profile(id, family_id) ON DELETE CASCADE';

const WISH_FIELD_NAMES = ['title', 'description', 'url', 'price', 'currency', 'imageUrl', 'store'];

const T0 = '2027-02-14T09:00:00.000Z';
const T1 = '2027-02-14T10:00:00.000Z';

type EntryColumns = {
  entry_id: string | null;
  wishlist_id: string | null;
  wish_id: string | null;
  recipient_profile_id: string | null;
  family_id: string | null;
  type: string | null;
  created_at: string | null;
  occurred_at: string | null;
  changed_fields: (string | null)[] | null;
  position: number | null;
  live_wish_id: string | null;
  wish_title: string | null;
  title_frozen_at: string | null;
};

const FROZEN = { live_wish_id: null, wish_title: 'Атлас мира', title_frozen_at: T1 };

function textArray(values: (string | null)[]): SQL {
  if (values.length === 0) return sql`'{}'::text[]`;
  return sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}::text`),
    sql`, `,
  )}]`;
}

describe('F14 T012 таблицы feed_entry и feed_mark', () => {
  let ctx: TestContext;
  let family: TestFamily;
  let owner: TestUser;
  let recipient: TestUser;
  let wishlistId: string;
  let wishId: string;

  function insertEntry(fields: Partial<EntryColumns> = {}) {
    // Без переопределений — действительная незафиксированная запись о правке цены.
    const values: EntryColumns = {
      entry_id: randomUUID(),
      wishlist_id: wishlistId,
      wish_id: wishId,
      recipient_profile_id: recipient.profileId,
      family_id: family.id,
      type: 'wish_updated',
      created_at: T0,
      occurred_at: T0,
      changed_fields: ['price'],
      position: null,
      live_wish_id: fields.wish_id ?? wishId,
      wish_title: null,
      title_frozen_at: null,
      ...fields,
    };

    return ctx.db.execute(sql`
      INSERT INTO feed_entry (entry_id, wishlist_id, wish_id, recipient_profile_id, family_id, type,
        created_at, occurred_at, changed_fields, position, live_wish_id, wish_title, title_frozen_at)
      VALUES (${values.entry_id}, ${values.wishlist_id}, ${values.wish_id},
        ${values.recipient_profile_id}, ${values.family_id}, ${values.type}, ${values.created_at},
        ${values.occurred_at},
        ${values.changed_fields === null ? sql`NULL` : textArray(values.changed_fields)},
        ${values.position}, ${values.live_wish_id}, ${values.wish_title}, ${values.title_frozen_at})`);
  }

  const added = { type: 'wish_added', changed_fields: null, position: 1 };
  const removed = { type: 'wish_removed', changed_fields: null, ...FROZEN };

  function insertMark(profileId: string | null, familyId: string | null, viewedAt: string | null) {
    return ctx.db.execute(sql`
      INSERT INTO feed_mark (recipient_profile_id, family_id, viewed_at)
      VALUES (${profileId}, ${familyId}, ${viewedAt})`);
  }

  async function entryIds(): Promise<string[]> {
    const { rows } = await ctx.db.execute<{ entry_id: string }>(
      sql`SELECT entry_id FROM feed_entry ORDER BY entry_id`,
    );
    return rows.map(({ entry_id }) => entry_id);
  }

  async function markedProfiles(): Promise<string[]> {
    const { rows } = await ctx.db.execute<{ recipient_profile_id: string }>(
      sql`SELECT recipient_profile_id FROM feed_mark ORDER BY recipient_profile_id`,
    );
    return rows.map(({ recipient_profile_id }) => recipient_profile_id);
  }

  async function definitionsOf(table: string, types: string[]): Promise<string[]> {
    const { rows } = await ctx.db.execute<{ definition: string }>(
      sql`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
          WHERE conrelid = to_regclass(${`public.${table}`})
            AND contype::text = ANY (${textArray(types)})
          ORDER BY 1`,
    );
    return rows.map(({ definition }) => definition);
  }

  async function definitionOf(failure: DbFailure | 'inserted'): Promise<string | undefined> {
    if (failure === 'inserted') return undefined;

    const { rows } = await ctx.db.execute<{ definition: string }>(
      sql`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
          WHERE conrelid IN (to_regclass('public.feed_entry'), to_regclass('public.feed_mark'))
            AND conname = ${failure.constraint ?? ''}`,
    );
    return rows[0]?.definition;
  }

  // Вишлист владельца, открытый получателю, с одним желанием.
  async function sharedWishlist(input: {
    family: TestFamily;
    ownerId: string;
    recipientId: string;
  }): Promise<{ wishlistId: string; wishId: string }> {
    const { family: inFamily, ownerId, recipientId } = input;
    const list = await createWishlist(ctx, { family: inFamily, profileId: ownerId });
    const item = await createWish(ctx, { family: inFamily, profileId: ownerId });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: item.id, familyId: inFamily.id });
    await shareWishlist(ctx, { family: inFamily, wishlistId: list.id, profileId: recipientId });

    return { wishlistId: list.id, wishId: item.id };
  }

  async function otherFamily() {
    const created = await createFamily(ctx);
    const member = await addMember(ctx, created.family);
    const shared = await sharedWishlist({
      family: created.family,
      ownerId: created.admin.profileId,
      recipientId: member.profileId,
    });

    return { family: created.family, owner: created.admin, recipient: member, ...shared };
  }

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);

    const created = await createFamily(ctx);
    family = created.family;
    owner = created.admin;
    recipient = await addMember(ctx, family);
    ({ wishlistId, wishId } = await sharedWishlist({
      family,
      ownerId: owner.profileId,
      recipientId: recipient.profileId,
    }));
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  describe('действительные строки', () => {
    it.each([
      ['wish_added, желание в вишлисте', added],
      ['wish_added, желание исчезло', { ...added, ...FROZEN }],
      ['wish_updated, желание в вишлисте', {}],
      ['wish_updated, желание исчезло', FROZEN],
      ['wish_updated, все семь полей R-6', { changed_fields: WISH_FIELD_NAMES }],
      ['wish_removed', removed],
      ['occurred_at позже created_at', { occurred_at: T1 }],
    ])('F14 T012: %s — вставляется', async (_name, fields) => {
      await expect(failureOf(insertEntry(fields))).resolves.toBe('inserted');
      await expect(entryIds()).resolves.toHaveLength(1);
    });

    it('F14 T012 FR-037: одна запись — строки двух вишлистов с общим entry_id', async () => {
      const entryId = randomUUID();
      const second = await createWishlist(ctx, { family, profileId: owner.profileId });
      await addToWishlist(ctx, { wishlistId: second.id, wishId, familyId: family.id });
      await shareWishlist(ctx, {
        family,
        wishlistId: second.id,
        profileId: recipient.profileId,
      });

      await insertEntry({ entry_id: entryId });

      await expect(
        failureOf(insertEntry({ entry_id: entryId, wishlist_id: second.id })),
      ).resolves.toBe('inserted');
    });
  });

  describe('ключ и обязательные столбцы', () => {
    it('F14 T012: повтор (entry_id, wishlist_id, wish_id) отклоняется первичным ключом', async () => {
      const entryId = randomUUID();
      await insertEntry({ entry_id: entryId });

      const failure = await failureOf(insertEntry({ entry_id: entryId }));

      expect(failure).toMatchObject({ code: '23505' });
      await expect(definitionOf(failure)).resolves.toBe(ENTRY_PRIMARY_KEY);
    });

    it.each([
      'entry_id',
      'wishlist_id',
      'wish_id',
      'recipient_profile_id',
      'family_id',
      'type',
      'created_at',
      'occurred_at',
    ] as const)('F14 T012 C5: %s NULL отклоняется', async (column) => {
      // `live_wish_id` не выводится из NULL: строка нарушает только NOT NULL.
      await expect(
        failureOf(insertEntry({ live_wish_id: wishId, [column]: null })),
      ).resolves.toMatchObject({ code: '23502' });
    });
  });

  describe('CHECK (data-model.md, «Ограничения»)', () => {
    it.each<[string, Partial<EntryColumns>]>([
      [
        'I-3 S-1: нет ни live_wish_id, ни wish_title — строка без названия и без состава',
        { live_wish_id: null },
      ],
      ['I-3: заданы и live_wish_id, и wish_title', { wish_title: 'Атлас', title_frozen_at: T1 }],
      ['R-7: wish_title без title_frozen_at', { ...FROZEN, title_frozen_at: null }],
      ['R-7: title_frozen_at без wish_title', { title_frozen_at: T1 }],
      ['неизвестный вид wishlist_opened', { type: 'wishlist_opened', changed_fields: null }],
      ['R-6: wish_updated без changed_fields', { changed_fields: null }],
      ['R-6: wish_updated с пустым changed_fields', { changed_fields: [] }],
      ['R-6 Q-89: неизвестное поле parseStatus', { changed_fields: ['price', 'parseStatus'] }],
      ['R-6: NULL внутри changed_fields', { changed_fields: ['price', null] }],
      ['wish_updated с position', { position: 1 }],
      ['wish_added с changed_fields', { type: 'wish_added', position: 1 }],
      ['wish_added без position', { type: 'wish_added', changed_fields: null }],
      ['wish_removed с changed_fields', { ...FROZEN, type: 'wish_removed' }],
      [
        'wish_removed с position',
        { ...FROZEN, type: 'wish_removed', changed_fields: null, position: 1 },
      ],
      ['FR-007: wish_removed без wish_title', { type: 'wish_removed', changed_fields: null }],
      ['occurred_at раньше created_at', { created_at: T1, occurred_at: T0 }],
    ])('F14 T012 %s — отклоняется CHECK', async (_name, fields) => {
      await expect(failureOf(insertEntry(fields))).resolves.toMatchObject({ code: '23514' });
      await expect(entryIds()).resolves.toEqual([]);
    });

    it('F14 T012 R-7: live_wish_id другого желания того же вишлиста отклоняется CHECK', async () => {
      const another = await createWish(ctx, { family, profileId: owner.profileId });
      await addToWishlist(ctx, { wishlistId, wishId: another.id, familyId: family.id });

      await expect(failureOf(insertEntry({ live_wish_id: another.id }))).resolves.toMatchObject({
        code: '23514',
      });
    });
  });

  describe('внешние ключи и граница семьи (I-1, I-2, D-01, D-28)', () => {
    it('F14 T012 I-1 D-28: вишлист не открыт получателю — отклоняется FK на wishlist_share', async () => {
      const stranger = await addMember(ctx, family);

      const failure = await failureOf(insertEntry({ recipient_profile_id: stranger.profileId }));

      expect(failure).toMatchObject({ code: '23503' });
      await expect(definitionOf(failure)).resolves.toBe(SHARE_FK);
    });

    it('F14 T012 I-2 D-01: получатель другой семьи отклоняется FK на wishlist_share', async () => {
      const other = await otherFamily();

      const failure = await failureOf(
        insertEntry({ recipient_profile_id: other.recipient.profileId }),
      );

      expect(failure).toMatchObject({ code: '23503' });
      await expect(definitionOf(failure)).resolves.toBe(SHARE_FK);
    });

    it('F14 T012 I-2 D-01: вишлист другой семьи отклоняется FK на wishlist_share', async () => {
      const other = await otherFamily();

      const failure = await failureOf(insertEntry({ ...FROZEN, wishlist_id: other.wishlistId }));

      expect(failure).toMatchObject({ code: '23503' });
      await expect(definitionOf(failure)).resolves.toBe(SHARE_FK);
    });

    it('F14 T012 I-2 D-01: желание другой семьи отклоняется FK на wish', async () => {
      const other = await otherFamily();

      // Строка зафиксирована: FK на состав не участвует.
      const failure = await failureOf(insertEntry({ ...FROZEN, wish_id: other.wishId }));

      expect(failure).toMatchObject({ code: '23503' });
      await expect(definitionOf(failure)).resolves.toBe(WISH_FK);
    });

    it('F14 T012 I-2 C5: family_id другой семьи при своих вишлисте, желании и получателе отклоняется', async () => {
      const other = await otherFamily();

      await expect(failureOf(insertEntry({ family_id: other.family.id }))).resolves.toMatchObject({
        code: '23503',
      });
      await expect(entryIds()).resolves.toEqual([]);
    });

    it('F14 T012 I-3 S-1: незафиксированная строка без строки состава отклоняется FK на wishlist_item', async () => {
      const outside = await createWish(ctx, { family, profileId: owner.profileId });

      const failure = await failureOf(insertEntry({ wish_id: outside.id }));

      expect(failure).toMatchObject({ code: '23503' });
      await expect(definitionOf(failure)).resolves.toBe(ITEM_FK);
    });
  });

  describe('определения (data-model.md)', () => {
    it('F14 T012 R-3: feed_entry — первичный ключ и ровно три внешних ключа', async () => {
      const found = await definitionsOf('feed_entry', ['p', 'f']);

      expect([...found].sort()).toEqual([ENTRY_PRIMARY_KEY, SHARE_FK, WISH_FK, ITEM_FK].sort());
    });

    it('F14 T012 N-PRV-06: feed_mark — первичный ключ и ровно один внешний ключ', async () => {
      const found = await definitionsOf('feed_mark', ['p', 'f']);

      expect([...found].sort()).toEqual([MARK_PRIMARY_KEY, MARK_PROFILE_FK].sort());
    });

    it.each([
      ['wish', 'UNIQUE (id, family_id)'],
      ['wishlist_share', 'UNIQUE (wishlist_id, recipient_profile_id, family_id)'],
    ])('F14 T012 I-2: %s — %s, цель FK', async (table, definition) => {
      await expect(definitionsOf(table, ['u'])).resolves.toEqual([definition]);
    });

    it.each([
      [
        'feed_entry_recipient_idx',
        '(family_id, recipient_profile_id, occurred_at, entry_id, type)',
      ],
      ['feed_entry_wish_idx', '(wish_id, wishlist_id, recipient_profile_id)'],
      ['feed_entry_share_idx', '(wishlist_id, recipient_profile_id)'],
      ['feed_entry_live_idx', '(wishlist_id, live_wish_id) WHERE (live_wish_id IS NOT NULL)'],
      ['feed_entry_occurred_idx', '(occurred_at, entry_id)'],
    ])('F14 T012 R-10, R-11: индекс %s', async (name, columns) => {
      const { rows } = await ctx.db.execute<{ indexdef: string }>(
        sql`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = ${name}`,
      );

      expect(rows).toEqual([
        { indexdef: `CREATE INDEX ${name} ON public.feed_entry USING btree ${columns}` },
      ]);
    });

    it('F14 T012 I-6 R-5 D-10: столбцы — только из data-model.md; время — timestamptz(3) без DEFAULT', async () => {
      const { rows } = await ctx.db.execute<{ definition: string }>(
        sql`SELECT c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
              || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END
              || CASE WHEN a.atthasdef THEN ' DEFAULT' ELSE '' END AS definition
            FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
            WHERE c.oid IN (to_regclass('public.feed_entry'), to_regclass('public.feed_mark'))
              AND a.attnum > 0 AND NOT a.attisdropped`,
      );

      expect(rows.map(({ definition }) => definition).sort()).toEqual(
        [
          'feed_entry.entry_id uuid NOT NULL',
          'feed_entry.wishlist_id uuid NOT NULL',
          'feed_entry.wish_id uuid NOT NULL',
          'feed_entry.recipient_profile_id uuid NOT NULL',
          'feed_entry.family_id uuid NOT NULL',
          'feed_entry.type text NOT NULL',
          'feed_entry.created_at timestamp(3) with time zone NOT NULL',
          'feed_entry.occurred_at timestamp(3) with time zone NOT NULL',
          'feed_entry.changed_fields text[]',
          'feed_entry.position integer',
          'feed_entry.live_wish_id uuid',
          'feed_entry.wish_title text',
          'feed_entry.title_frozen_at timestamp(3) with time zone',
          'feed_mark.recipient_profile_id uuid NOT NULL',
          'feed_mark.family_id uuid NOT NULL',
          'feed_mark.viewed_at timestamp(3) with time zone NOT NULL',
        ].sort(),
      );
    });
  });

  describe('feed_mark (FR-026)', () => {
    it('F14 T012 FR-026: одна отметка на профиль — повтор отклоняется первичным ключом', async () => {
      await insertMark(recipient.profileId, family.id, T0);

      const failure = await failureOf(insertMark(recipient.profileId, family.id, T1));

      expect(failure).toMatchObject({ code: '23505' });
      await expect(definitionOf(failure)).resolves.toBe(MARK_PRIMARY_KEY);
    });

    it('F14 T012 D-01 C5: family_id другой семьи отклоняется FK на profile', async () => {
      const other = await otherFamily();

      const failure = await failureOf(insertMark(recipient.profileId, other.family.id, T0));

      expect(failure).toMatchObject({ code: '23503' });
      await expect(definitionOf(failure)).resolves.toBe(MARK_PROFILE_FK);
    });

    it('F14 T012 C5: family_id и viewed_at обязательны', async () => {
      await expect(failureOf(insertMark(recipient.profileId, null, T0))).resolves.toMatchObject({
        code: '23502',
      });
      await expect(
        failureOf(insertMark(recipient.profileId, family.id, null)),
      ).resolves.toMatchObject({ code: '23502' });
    });
  });

  describe('каскады (data-model.md, «Каскады»)', () => {
    it('F14 T012 I-1 FR-012: удаление wishlist_share удаляет все строки этого получателя; строки другого остаются', async () => {
      const second = await addMember(ctx, family);
      await shareWishlist(ctx, { family, wishlistId, profileId: second.profileId });
      await insertEntry();
      await insertEntry(removed);
      const kept = randomUUID();
      await insertEntry({ entry_id: kept, recipient_profile_id: second.profileId });

      await ctx.db.execute(
        sql`DELETE FROM wishlist_share
            WHERE wishlist_id = ${wishlistId} AND recipient_profile_id = ${recipient.profileId}`,
      );

      await expect(entryIds()).resolves.toEqual([kept]);
    });

    it('F14 T012 S-1 I-3: удаление wishlist_item удаляет незафиксированные строки пары, зафиксированные и строки другого вишлиста остаются', async () => {
      const second = await createWishlist(ctx, { family, profileId: owner.profileId });
      await addToWishlist(ctx, { wishlistId: second.id, wishId, familyId: family.id });
      await shareWishlist(ctx, { family, wishlistId: second.id, profileId: recipient.profileId });
      const frozenId = randomUUID();
      const otherListId = randomUUID();
      await insertEntry();
      await insertEntry(added);
      await insertEntry({ entry_id: frozenId, ...FROZEN });
      await insertEntry({ entry_id: otherListId, wishlist_id: second.id });

      await ctx.db.execute(
        sql`DELETE FROM wishlist_item WHERE wishlist_id = ${wishlistId} AND wish_id = ${wishId}`,
      );

      await expect(entryIds()).resolves.toEqual([frozenId, otherListId].sort());
    });

    it('F14 T012 FR-013: удаление вишлиста удаляет его строки, в том числе зафиксированные', async () => {
      await insertEntry();
      await insertEntry(removed);

      await ctx.db.execute(sql`DELETE FROM wishlist WHERE id = ${wishlistId}`);

      await expect(entryIds()).resolves.toEqual([]);
    });

    it('F14 T012 D-01: удаление строки wish удаляет и зафиксированные строки', async () => {
      await insertEntry();
      await insertEntry(removed);

      await ctx.db.execute(sql`DELETE FROM wish WHERE id = ${wishId}`);

      await expect(entryIds()).resolves.toEqual([]);
    });

    it('F14 T012 N-PRV-06: удаление профиля получателя удаляет его строки и feed_mark; отметка владельца остаётся', async () => {
      await insertEntry();
      await insertEntry(removed);
      await insertMark(recipient.profileId, family.id, T0);
      await insertMark(owner.profileId, family.id, T0);

      await ctx.db.execute(sql`DELETE FROM profile WHERE id = ${recipient.profileId}`);

      await expect(entryIds()).resolves.toEqual([]);
      await expect(markedProfiles()).resolves.toEqual([owner.profileId]);
    });

    it('F14 T012 FR-013: удаление профиля владельца удаляет строки о его вишлистах; отметка получателя остаётся', async () => {
      await insertEntry();
      await insertEntry(removed);
      await insertMark(recipient.profileId, family.id, T0);

      await ctx.db.execute(sql`DELETE FROM profile WHERE id = ${owner.profileId}`);

      await expect(entryIds()).resolves.toEqual([]);
      await expect(markedProfiles()).resolves.toEqual([recipient.profileId]);
    });

    it('F14 T012 FR-013 D-29: удаление organization с детским профилем удаляет строки и отметки семьи; другая семья цела', async () => {
      const child = await createChildProfile(ctx, family, owner);
      const childList = await sharedWishlist({
        family,
        ownerId: child.profileId,
        recipientId: recipient.profileId,
      });
      const aboutChild = { wishlist_id: childList.wishlistId, wish_id: childList.wishId };
      await insertEntry();
      await insertEntry(aboutChild);
      await insertEntry({ ...aboutChild, ...removed });
      await insertMark(owner.profileId, family.id, T0);
      await insertMark(recipient.profileId, family.id, T0);

      const other = await otherFamily();
      const kept = [randomUUID(), randomUUID()].sort();
      const aboutOther = {
        wishlist_id: other.wishlistId,
        wish_id: other.wishId,
        recipient_profile_id: other.recipient.profileId,
        family_id: other.family.id,
      };
      await insertEntry({ ...aboutOther, entry_id: kept[0]! });
      await insertEntry({ ...aboutOther, ...removed, entry_id: kept[1]! });
      await insertMark(other.recipient.profileId, other.family.id, T0);

      await ctx.db.execute(sql`DELETE FROM organization WHERE id = ${family.id}`);

      await expect(entryIds()).resolves.toEqual(kept);
      await expect(markedProfiles()).resolves.toEqual([other.recipient.profileId]);
    });
  });
});
