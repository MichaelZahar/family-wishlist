import { randomUUID } from 'node:crypto';

import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  addMember,
  createFamily,
  createShareLink,
  createTestContext,
  createWish,
  createWishlist,
  resetDb,
  type TestContext,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { organization, profile, reservation, shareLink, wish } from './index.js';

// F6 T008: ограничения, индексы и каскады таблицы reservation (specs/010-reservations/data-model.md,
// «Ограничения», «Индекс», «Каскады», I-1, I-2; research.md, R-1; FR-003, FR-045, FR-046; D-01, D-03,
// D-04, D-08, D-09, D-41, D-42). Проверяются ограничения БД, поэтому строки вставляются напрямую
// через Drizzle. Имена ограничений спека не задаёт: нарушенное ограничение проверяется по определению.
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

const WISH_FK = 'FOREIGN KEY (wish_id, family_id) REFERENCES wish(id, family_id) ON DELETE CASCADE';
const RESERVER_FK =
  'FOREIGN KEY (reserver_profile_id, family_id) REFERENCES profile(id, family_id) ON DELETE CASCADE';
const FAMILY_FK = 'FOREIGN KEY (family_id) REFERENCES organization(id) ON DELETE CASCADE';

// Хеши фиктивные (C14): 64 символа hex.
const FINGERPRINT = '0123456789abcdef'.repeat(4);
const TOKEN_HASH = 'a'.repeat(64);

describe('F6 T008 таблица reservation', () => {
  let ctx: TestContext;
  let family: TestFamily;
  let owner: TestUser;
  let reserver: TestUser;
  let wishId: string;

  type ReservationInput = Partial<typeof reservation.$inferInsert>;

  // Гостевая бронь: профиля нет, имя, хеш токена и ссылка заданы вместе.
  function guestFields(fields: ReservationInput = {}): ReservationInput {
    return {
      reserverProfileId: null,
      guestName: 'Вера',
      guestTokenHash: TOKEN_HASH,
      shareLinkId: randomUUID(),
      ...fields,
    };
  }

  function insertReservation(fields: ReservationInput = {}) {
    return ctx.db
      .insert(reservation)
      .values({
        familyId: family.id,
        wishId,
        reserverProfileId: reserver.profileId,
        wishTitle: 'Настольная игра',
        wishFingerprint: FINGERPRINT,
        ...fields,
      })
      .returning();
  }

  function rows() {
    return ctx.db.select().from(reservation);
  }

  async function newWish(owned: { family: TestFamily; profileId: string }): Promise<string> {
    return (await createWish(ctx, owned)).id;
  }

  async function remainingWishIds(): Promise<string[]> {
    return (await rows()).map((row) => row.wishId).sort();
  }

  /** Определение ограничения или уникального индекса, которое нарушила вставка. */
  async function definitionOf(failure: DbFailure | 'inserted'): Promise<string | undefined> {
    if (failure === 'inserted') return undefined;

    const { rows: found } = await ctx.db.execute<{ definition: string }>(
      sql`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
          WHERE conrelid = to_regclass('public.reservation') AND conname = ${failure.constraint}`,
    );

    return found[0]?.definition;
  }

  async function otherFamily() {
    const created = await createFamily(ctx);
    const member = await addMember(ctx, created.family);

    return {
      family: created.family,
      owner: created.admin,
      member,
      wishId: await newWish({ family: created.family, profileId: created.admin.profileId }),
    };
  }

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);

    const created = await createFamily(ctx);
    family = created.family;
    owner = created.admin;
    reserver = await addMember(ctx, family);
    wishId = await newWish({ family, profileId: owner.profileId });
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  describe('строка', () => {
    it('F6 T008 D-04: бронь участника; id и created_at задаёт БД, полей гостя нет', async () => {
      const before = Date.now();
      const [row] = await insertReservation();
      const after = Date.now();

      expect(row).toEqual({
        id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
        familyId: family.id,
        wishId,
        reserverProfileId: reserver.profileId,
        guestName: null,
        guestTokenHash: null,
        shareLinkId: null,
        wishTitle: 'Настольная игра',
        wishFingerprint: FINGERPRINT,
        createdAt: expect.any(Date) as Date,
        // F9 D-46: состояние по умолчанию.
        status: 'active',
      });
      expect(row!.createdAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect(row!.createdAt.getTime()).toBeLessThanOrEqual(after + 1000);
    });

    it('F6 T008 D-04 D-08: гостевая бронь — имя, хеш токена и ссылка без профиля', async () => {
      const fields = guestFields();
      const [row] = await insertReservation(fields);

      expect(row).toMatchObject(fields);
    });

    it('F6 T008: created_at хранится до миллисекунд — микросекунды округляются', async () => {
      await ctx.db.execute(
        sql`INSERT INTO reservation
              (family_id, wish_id, reserver_profile_id, wish_title, wish_fingerprint, created_at)
            VALUES (${family.id}, ${wishId}, ${reserver.profileId}, ${'Книга'}, ${FINGERPRINT},
              ${'2026-01-01T10:00:00.123456Z'})`,
      );

      const { rows: found } = await ctx.db.execute<{ exact: boolean }>(
        sql`SELECT created_at = '2026-01-01T10:00:00.123Z'::timestamptz AS exact FROM reservation`,
      );

      expect(found).toEqual([{ exact: true }]);
    });

    it('F6 T008 D-01 C5: строка без family_id отклоняется', async () => {
      // Тип вставки Drizzle требует family_id — вставка сырым SQL.
      const failure = await failureOf(
        ctx.db.execute(
          sql`INSERT INTO reservation (wish_id, reserver_profile_id, wish_title, wish_fingerprint)
              VALUES (${wishId}, ${reserver.profileId}, ${'Книга'}, ${FINGERPRINT})`,
        ),
      );

      expect(failure).toMatchObject({ code: '23502' });
    });
  });

  describe('уникальность (I-2, D-03, D-08)', () => {
    it.each([
      ['другого участника', false],
      ['гостя', true],
    ])(
      'F6 T008 I-2 D-03 FR-003: вторая бронь желания — %s — отклоняется',
      async (_label, byGuest) => {
        const second = await addMember(ctx, family);
        const [first] = await insertReservation();

        const failure = await failureOf(
          insertReservation(byGuest ? guestFields() : { reserverProfileId: second.profileId }),
        );

        expect(failure).toMatchObject({ code: '23505' });
        await expect(rows()).resolves.toEqual([first]);
      },
    );

    it('F6 T008 D-03: после удаления строки желание бронируется снова', async () => {
      await insertReservation();
      await ctx.db.delete(reservation).where(eq(reservation.wishId, wishId));

      await expect(failureOf(insertReservation(guestFields()))).resolves.toBe('inserted');
    });

    it('F6 T008 D-08: повтор guest_token_hash у другого желания отклоняется', async () => {
      const secondWishId = await newWish({ family, profileId: owner.profileId });
      await insertReservation(guestFields());

      const failure = await failureOf(insertReservation(guestFields({ wishId: secondWishId })));

      expect(failure).toMatchObject({ code: '23505' });
      await expect(remainingWishIds()).resolves.toEqual([wishId]);
    });

    it('F6 T008 FR-011: один участник бронирует несколько желаний', async () => {
      const secondWishId = await newWish({ family, profileId: owner.profileId });
      await insertReservation();

      await expect(failureOf(insertReservation({ wishId: secondWishId }))).resolves.toBe(
        'inserted',
      );
      await expect(rows()).resolves.toHaveLength(2);
    });
  });

  describe('дарящий: участник или гость (D-04)', () => {
    // `mentions` — столбец из определения нарушенного CHECK.
    it.each<{ label: string; mentions: string; fields: () => ReservationInput }>([
      {
        label: 'без дарящего',
        mentions: 'reserver_profile_id',
        fields: () => ({ reserverProfileId: null }),
      },
      {
        label: 'с профилем и полными данными гостя',
        mentions: 'reserver_profile_id',
        fields: () => guestFields({ reserverProfileId: reserver.profileId }),
      },
      {
        label: 'с именем без хеша токена',
        mentions: 'guest_token_hash',
        fields: () => guestFields({ guestTokenHash: null }),
      },
      {
        label: 'с именем без share_link_id',
        mentions: 'share_link_id',
        fields: () => guestFields({ shareLinkId: null }),
      },
      {
        label: 'с именем без хеша и share_link_id',
        mentions: 'guest_token_hash',
        fields: () => guestFields({ guestTokenHash: null, shareLinkId: null }),
      },
      {
        label: 'с профилем и хешем токена без имени',
        mentions: 'guest_token_hash',
        fields: () => ({ guestTokenHash: TOKEN_HASH }),
      },
      {
        label: 'с профилем и share_link_id без имени',
        mentions: 'share_link_id',
        fields: () => ({ shareLinkId: randomUUID() }),
      },
    ])('F6 T008 D-04: строка $label отклоняется CHECK', async ({ mentions, fields }) => {
      const failure = await failureOf(insertReservation(fields()));

      expect(failure).toMatchObject({ code: '23514' });
      await expect(definitionOf(failure)).resolves.toContain(mentions);
      await expect(rows()).resolves.toEqual([]);
    });
  });

  describe('границы полей', () => {
    it.each<[string, () => ReservationInput]>([
      ['guest_name из 1 символа', () => guestFields({ guestName: 'Я' })],
      ['guest_name из 50 символов', () => guestFields({ guestName: 'я'.repeat(50) })],
      ['wish_title из 1 символа', () => ({ wishTitle: 'К' })],
      ['wish_title из 200 символов', () => ({ wishTitle: 'к'.repeat(200) })],
    ])('F6 T008 FR-022 FR-043: %s принимается', async (_label, fields) => {
      await expect(failureOf(insertReservation(fields()))).resolves.toBe('inserted');
    });

    it.each<[string, string, () => ReservationInput]>([
      ['guest_name пустое', 'guest_name', () => guestFields({ guestName: '' })],
      ['guest_name из 51 символа', 'guest_name', () => guestFields({ guestName: 'я'.repeat(51) })],
      ['wish_title пустое', 'wish_title', () => ({ wishTitle: '' })],
      ['wish_title из 201 символа', 'wish_title', () => ({ wishTitle: 'к'.repeat(201) })],
    ])('F6 T008: %s отклоняется CHECK длины %s', async (_label, column, fields) => {
      const failure = await failureOf(insertReservation(fields()));

      expect(failure).toMatchObject({ code: '23514' });
      await expect(definitionOf(failure)).resolves.toContain(`char_length(${column})`);
    });

    const BAD_HASHES = [
      ['63 символа', 'a'.repeat(63)],
      ['65 символов', 'a'.repeat(65)],
      ['верхний регистр', 'A'.repeat(64)],
      ['не hex', 'g'.repeat(64)],
      ['пустая строка', ''],
    ] as const;

    it.each(BAD_HASHES)(
      'F6 T008 D-08 N-SEC-05: guest_token_hash — %s — отклоняется CHECK',
      async (_label, guestTokenHash) => {
        const failure = await failureOf(insertReservation(guestFields({ guestTokenHash })));

        expect(failure).toMatchObject({ code: '23514' });
        await expect(definitionOf(failure)).resolves.toMatch(/guest_token_hash.*\{64\}/);
      },
    );

    it.each(BAD_HASHES)(
      'F6 T008 R-2: wish_fingerprint — %s — отклоняется CHECK',
      async (_label, wishFingerprint) => {
        const failure = await failureOf(insertReservation({ wishFingerprint }));

        expect(failure).toMatchObject({ code: '23514' });
        await expect(definitionOf(failure)).resolves.toMatch(/wish_fingerprint.*\{64\}/);
      },
    );
  });

  describe('граница семьи (I-1, D-01)', () => {
    it('F6 T008 I-1 D-42: желание другой семьи отклоняется FK на wish', async () => {
      const other = await otherFamily();

      const failure = await failureOf(insertReservation({ wishId: other.wishId }));

      expect(failure).toMatchObject({ code: '23503' });
      await expect(definitionOf(failure)).resolves.toBe(WISH_FK);
      await expect(rows()).resolves.toEqual([]);
    });

    it('F6 T008 I-1 D-42: дарящий другой семьи отклоняется FK на profile', async () => {
      const other = await otherFamily();

      const failure = await failureOf(
        insertReservation({ reserverProfileId: other.member.profileId }),
      );

      expect(failure).toMatchObject({ code: '23503' });
      await expect(definitionOf(failure)).resolves.toBe(RESERVER_FK);
      await expect(rows()).resolves.toEqual([]);
    });

    it('F6 T008 I-1: family_id другой семьи у гостевой брони отклоняется FK на wish', async () => {
      const other = await otherFamily();

      const failure = await failureOf(
        insertReservation(guestFields({ familyId: other.family.id })),
      );

      expect(failure).toMatchObject({ code: '23503' });
      await expect(definitionOf(failure)).resolves.toBe(WISH_FK);
      await expect(rows()).resolves.toEqual([]);
    });
  });

  describe('определения (data-model.md, «Ограничения», «Индекс»)', () => {
    it('F6 T008 D-42 C5 R-1: ровно три внешних ключа; у share_link_id FK нет', async () => {
      const { rows: found } = await ctx.db.execute<{ definition: string }>(
        sql`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
            WHERE conrelid = to_regclass('public.reservation') AND contype = 'f'`,
      );

      expect(found.map(({ definition }) => definition).sort()).toEqual(
        [WISH_FK, RESERVER_FK, FAMILY_FK].sort(),
      );
    });

    it('F6 T008 R-1: UNIQUE (id, family_id) на wish', async () => {
      const { rows: found } = await ctx.db.execute<{ definition: string }>(
        sql`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
            WHERE conrelid = 'public.wish'::regclass AND contype = 'u'`,
      );

      expect(found).toEqual([{ definition: 'UNIQUE (id, family_id)' }]);
    });

    it('F6 T008 D-03 D-08: индексы — PK, UNIQUE (wish_id), UNIQUE (guest_token_hash), индекс RS-2', async () => {
      const { rows: found } = await ctx.db.execute<{ indexdef: string }>(
        sql`SELECT indexdef FROM pg_indexes
            WHERE schemaname = 'public' AND tablename = 'reservation'`,
      );

      // Имя индекса спека не задаёт: сравнивается вид индекса и столбцы.
      const shapes = found.map(({ indexdef }) =>
        indexdef.replace(/^CREATE (UNIQUE )?INDEX \S+ ON \S+ USING btree /, '$1'),
      );
      expect(shapes.sort()).toEqual(
        [
          'UNIQUE (id)',
          'UNIQUE (wish_id)',
          'UNIQUE (guest_token_hash)',
          '(family_id, reserver_profile_id, created_at DESC, id DESC)',
        ].sort(),
      );
    });

    it('F6 T008: created_at — timestamptz(3) NOT NULL', async () => {
      const { rows: found } = await ctx.db.execute(
        sql`SELECT data_type, is_nullable, datetime_precision FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'reservation'
              AND column_name = 'created_at'`,
      );

      expect(found).toEqual([
        { data_type: 'timestamp with time zone', is_nullable: 'NO', datetime_precision: 3 },
      ]);
    });
  });

  describe('каскады (D-42, FR-045, FR-046)', () => {
    it('F6 T008 FR-045 D-42: удаление дарящего стирает его брони; брони других и гостя остаются', async () => {
      const second = await addMember(ctx, family);
      const secondWishId = await newWish({ family, profileId: owner.profileId });
      const guestWishId = await newWish({ family, profileId: owner.profileId });
      await insertReservation();
      await insertReservation({ wishId: secondWishId, reserverProfileId: second.profileId });
      await insertReservation(guestFields({ wishId: guestWishId }));

      await ctx.db.delete(profile).where(eq(profile.id, reserver.profileId));

      await expect(remainingWishIds()).resolves.toEqual([secondWishId, guestWishId].sort());
    });

    it('F6 T008 FR-046 D-42: удаление владельца стирает брони его желаний; брони чужих желаний остаются', async () => {
      const secondOwner = await addMember(ctx, family);
      const keptWishId = await newWish({ family, profileId: secondOwner.profileId });
      const guestWishId = await newWish({ family, profileId: owner.profileId });
      await insertReservation();
      await insertReservation(guestFields({ wishId: guestWishId }));
      await insertReservation({ wishId: keptWishId });

      await ctx.db.delete(profile).where(eq(profile.id, owner.profileId));

      await expect(remainingWishIds()).resolves.toEqual([keptWishId]);
    });

    it('F6 T008 D-42: физическое удаление желания стирает его бронь; бронь другого остаётся', async () => {
      const keptWishId = await newWish({ family, profileId: owner.profileId });
      await insertReservation();
      await insertReservation({ wishId: keptWishId });

      await ctx.db.delete(wish).where(eq(wish.id, wishId));

      await expect(remainingWishIds()).resolves.toEqual([keptWishId]);
    });

    it('F6 T008 C5 D-42: удаление семьи стирает её брони; брони другой семьи остаются', async () => {
      const other = await otherFamily();
      await insertReservation();
      await insertReservation({
        familyId: other.family.id,
        wishId: other.wishId,
        reserverProfileId: other.member.profileId,
      });

      await ctx.db.delete(organization).where(eq(organization.id, family.id));

      await expect(remainingWishIds()).resolves.toEqual([other.wishId]);
    });

    it('F6 T008 FR-003 D-09 D-41: мягкое удаление желания строку не меняет', async () => {
      const before = await insertReservation();

      await ctx.db.update(wish).set({ deletedAt: new Date() }).where(eq(wish.id, wishId));

      await expect(rows()).resolves.toEqual(before);
    });

    it('F6 T008 FR-003 D-41 R-1: удаление share_link строку гостя не меняет', async () => {
      const list = await createWishlist(ctx, { family, profileId: owner.profileId });
      const link = await createShareLink(ctx, { family, wishlistId: list.id });
      const before = await insertReservation(guestFields({ shareLinkId: link.id }));

      await ctx.db.delete(shareLink).where(eq(shareLink.id, link.id));

      await expect(rows()).resolves.toEqual(before);
      expect(before[0]!.shareLinkId).toBe(link.id);
    });
  });

  // F9 T005: specs/011-gift-history/data-model.md, «reservation», «gifted_wish»; I-2, I-7; D-04, D-46;
  // R-8, R-9, R-13; FR-016, FR-041; N-BAK-03.
  describe('F9 T005 status и gifted_wish', () => {
    function statuses() {
      return ctx.db.execute<{ status: string }>(sql`SELECT status FROM reservation`);
    }

    function giftedWishes() {
      return ctx.db.execute<{ wish_id: string; family_id: string }>(
        sql`SELECT * FROM gifted_wish ORDER BY wish_id`,
      );
    }

    it('F9 T005 N-BAK-03: вставка без status — active', async () => {
      await ctx.db.execute(
        sql`INSERT INTO reservation (family_id, wish_id, reserver_profile_id, wish_title, wish_fingerprint)
            VALUES (${family.id}, ${wishId}, ${reserver.profileId}, ${'Книга'}, ${FINGERPRINT})`,
      );

      expect((await statuses()).rows).toEqual([{ status: 'active' }]);
    });

    it.each<[string, () => ReservationInput]>([
      ['участника', () => ({})],
      ['гостя', () => guestFields()],
      ['без дарящего', () => ({ reserverProfileId: null })],
    ])('F9 T005 D-04, I-7, FR-041: gifted — бронь %s — принимается', async (_label, fields) => {
      await expect(failureOf(insertReservation({ ...fields(), status: 'gifted' }))).resolves.toBe(
        'inserted',
      );
      expect((await statuses()).rows).toEqual([{ status: 'gifted' }]);
    });

    it.each<[string, 'active' | 'gifted', () => ReservationInput]>([
      ['без дарящего', 'active', () => ({ reserverProfileId: null })],
      ['с двумя дарящими', 'active', () => guestFields({ reserverProfileId: reserver.profileId })],
      ['с двумя дарящими', 'gifted', () => guestFields({ reserverProfileId: reserver.profileId })],
    ])('F9 T005 D-04, I-7: %s при status %s отклоняется CHECK', async (_label, status, fields) => {
      // Допустимая бронь того же состояния проходит: причина отказа — дарящий.
      await expect(failureOf(insertReservation({ status }))).resolves.toBe('inserted');
      expect((await statuses()).rows).toEqual([{ status }]);
      await ctx.db.delete(reservation);

      const failure = await failureOf(insertReservation({ ...fields(), status }));

      expect(failure).toMatchObject({ code: '23514' });
      await expect(definitionOf(failure)).resolves.toContain('reserver_profile_id');
      await expect(rows()).resolves.toEqual([]);
    });

    it.each(['', 'GIFTED', 'archived'])(
      'F9 T005 D-46: status «%s» вне списка отклоняется CHECK',
      async (status) => {
        const failure = await failureOf(insertReservation({ status } as ReservationInput));

        expect(failure).toMatchObject({ code: '23514' });
        await expect(definitionOf(failure)).resolves.toContain('status');
        await expect(rows()).resolves.toEqual([]);
      },
    );

    it.each<[string, () => ReservationInput, () => ReservationInput]>([
      ['active при gifted', () => ({ status: 'gifted' }), () => ({ status: 'active' })],
      ['gifted при active', () => ({ status: 'active' }), () => ({ status: 'gifted' })],
      ['gifted при gifted', () => ({ status: 'gifted' }), () => ({ status: 'gifted' })],
      [
        'active при обезличенной',
        () => ({ status: 'gifted', reserverProfileId: null }),
        () => ({ status: 'active' }),
      ],
    ])(
      'F9 T005 I-2, D-46, FR-019: вторая бронь желания — %s — отклоняется',
      async (_label, first, second) => {
        const [kept] = await insertReservation(first());
        // Первая строка действительно в этом состоянии.
        expect((await statuses()).rows).toEqual([{ status: first().status }]);

        const failure = await failureOf(insertReservation(guestFields(second())));

        expect(failure).toMatchObject({ code: '23505' });
        await expect(definitionOf(failure)).resolves.toBe('UNIQUE (wish_id)');
        await expect(rows()).resolves.toEqual([kept]);
      },
    );

    it('F9 T005 FR-016, R-8, C13: столбцы gifted_wish — ровно wish_id и family_id', async () => {
      const { rows: columns } = await ctx.db.execute<{ column_name: string }>(
        sql`SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'gifted_wish'`,
      );

      expect(columns.map(({ column_name }) => column_name).sort()).toEqual([
        'family_id',
        'wish_id',
      ]);
    });

    it('F9 T005 FR-022, I-5: в gifted_wish — только gifted, с family_id своей семьи', async () => {
      const other = await otherFamily();
      const activeWishId = await newWish({ family, profileId: owner.profileId });
      const anonymousWishId = await newWish({ family, profileId: owner.profileId });
      await insertReservation({ status: 'gifted' });
      await insertReservation({ wishId: activeWishId });
      await insertReservation({
        wishId: anonymousWishId,
        status: 'gifted',
        reserverProfileId: null,
      });
      await insertReservation({
        familyId: other.family.id,
        wishId: other.wishId,
        reserverProfileId: other.member.profileId,
        status: 'gifted',
      });

      const expected = [
        { wish_id: wishId, family_id: family.id },
        { wish_id: anonymousWishId, family_id: family.id },
        { wish_id: other.wishId, family_id: other.family.id },
      ].sort((a, b) => (a.wish_id < b.wish_id ? -1 : 1));
      expect((await giftedWishes()).rows).toEqual(expected);
    });
  });
});
