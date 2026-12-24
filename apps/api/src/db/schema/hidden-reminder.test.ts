import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  addMember,
  createEvent,
  createFamily,
  createTestContext,
  resetDb,
  type TestContext,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { event, hiddenReminder, organization, profile } from './index.js';

// F15 T009: ограничения, индекс и каскады таблицы hidden_reminder
// (specs/008-event-reminders/data-model.md, «hidden_reminder», «Каскады», I-1, I-2; research.md, R-2;
// FR-022, FR-024, D-20, D-26). Проверяются ограничения БД, поэтому строки вставляются напрямую через
// Drizzle. Имена ограничений спека не задаёт: нарушенное ограничение проверяется по определению.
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

const PRIMARY_KEY = 'PRIMARY KEY (event_id, occurrence_date, recipient_profile_id, offset_days)';
const EVENT_FK =
  'FOREIGN KEY (event_id, family_id) REFERENCES event(id, family_id) ON DELETE CASCADE';
const RECIPIENT_FK =
  'FOREIGN KEY (recipient_profile_id, family_id) REFERENCES profile(id, family_id) ON DELETE CASCADE';
const FAMILY_FK = 'FOREIGN KEY (family_id) REFERENCES organization(id) ON DELETE CASCADE';

describe('F15 T009 ограничения таблицы hidden_reminder', () => {
  let ctx: TestContext;
  let family: TestFamily;
  let owner: TestUser;
  let recipient: TestUser;
  let eventId: string;

  type HiddenInput = Partial<typeof hiddenReminder.$inferInsert>;

  function insertHidden(fields: HiddenInput = {}) {
    return ctx.db
      .insert(hiddenReminder)
      .values({
        eventId,
        occurrenceDate: '2027-06-15',
        recipientProfileId: recipient.profileId,
        offsetDays: 14,
        familyId: family.id,
        ...fields,
      })
      .returning();
  }

  function rows() {
    return ctx.db.select().from(hiddenReminder);
  }

  async function definitionOf(failure: DbFailure | 'inserted'): Promise<string | undefined> {
    if (failure === 'inserted') return undefined;

    const { rows: found } = await ctx.db.execute<{ definition: string }>(
      sql`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
          WHERE conrelid = 'public.hidden_reminder'::regclass AND conname = ${failure.constraint}`,
    );

    return found[0]?.definition;
  }

  async function otherFamily() {
    const created = await createFamily(ctx);
    const member = await addMember(ctx, created.family);
    const foreignEvent = await createEvent(ctx, {
      family: created.family,
      profileId: created.admin.profileId,
    });

    return { family: created.family, member, eventId: foreignEvent.id };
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
    eventId = (await createEvent(ctx, { family, profileId: owner.profileId })).id;
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  describe('строка и ключ', () => {
    it('F15 T009 D-26: строка вставляется; hidden_at задаёт БД, occurrence_date — строка YYYY-MM-DD', async () => {
      const before = Date.now();
      const [row] = await insertHidden({ occurrenceDate: '2028-02-29' });
      const after = Date.now();

      expect(row).toMatchObject({
        eventId,
        occurrenceDate: '2028-02-29',
        recipientProfileId: recipient.profileId,
        offsetDays: 14,
        familyId: family.id,
      });
      expect(row!.hiddenAt).toBeInstanceOf(Date);
      expect(row!.hiddenAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect(row!.hiddenAt.getTime()).toBeLessThanOrEqual(after + 1000);
    });

    it('F15 T009 I-2 FR-022 D-26: повтор ключа отклоняется первичным ключом', async () => {
      await insertHidden();

      const failure = await failureOf(insertHidden());

      expect(failure).toMatchObject({ code: '23505' });
      await expect(definitionOf(failure)).resolves.toBe(PRIMARY_KEY);
      await expect(rows()).resolves.toHaveLength(1);
    });

    it('F15 T009 D-26 FR-020: другой offset_days — отдельная строка', async () => {
      await insertHidden({ offsetDays: 14 });

      await expect(failureOf(insertHidden({ offsetDays: 3 }))).resolves.toBe('inserted');
      await expect(rows()).resolves.toHaveLength(2);
    });

    it('F15 T009 D-26 FR-020: другой occurrence_date — отдельная строка', async () => {
      await insertHidden({ occurrenceDate: '2027-06-15' });

      await expect(failureOf(insertHidden({ occurrenceDate: '2028-06-15' }))).resolves.toBe(
        'inserted',
      );
      await expect(rows()).resolves.toHaveLength(2);
    });

    it('F15 T009 D-26: другой получатель и другое событие — отдельные строки', async () => {
      const second = await addMember(ctx, family);
      const secondEvent = await createEvent(ctx, { family, profileId: owner.profileId });
      await insertHidden();

      await expect(failureOf(insertHidden({ recipientProfileId: second.profileId }))).resolves.toBe(
        'inserted',
      );
      await expect(failureOf(insertHidden({ eventId: secondEvent.id }))).resolves.toBe('inserted');
      await expect(rows()).resolves.toHaveLength(3);
    });

    it.each([7, 0, -3])('F15 T009 D-26: offset_days %i отклоняется CHECK', async (offsetDays) => {
      const failure = await failureOf(insertHidden({ offsetDays }));

      expect(failure).toMatchObject({ code: '23514' });
      await expect(definitionOf(failure)).resolves.toContain('offset_days');
      await expect(rows()).resolves.toEqual([]);
    });

    it('F15 T009 D-01 C5: строка без family_id отклоняется', async () => {
      // Тип вставки Drizzle требует family_id — вставка сырым SQL.
      const failure = await failureOf(
        ctx.db.execute(
          sql`INSERT INTO hidden_reminder (event_id, occurrence_date, recipient_profile_id, offset_days)
              VALUES (${eventId}, ${'2027-06-15'}, ${recipient.profileId}, ${14})`,
        ),
      );

      expect(failure).toMatchObject({ code: '23502' });
    });
  });

  describe('граница семьи (I-1, D-01)', () => {
    it('F15 T009 I-1 FR-024: событие другой семьи отклоняется FK на event', async () => {
      const other = await otherFamily();

      const failure = await failureOf(insertHidden({ eventId: other.eventId }));

      expect(failure).toMatchObject({ code: '23503' });
      await expect(definitionOf(failure)).resolves.toBe(EVENT_FK);
      await expect(rows()).resolves.toEqual([]);
    });

    it('F15 T009 I-1 FR-024: получатель другой семьи отклоняется FK на profile', async () => {
      const other = await otherFamily();

      const failure = await failureOf(insertHidden({ recipientProfileId: other.member.profileId }));

      expect(failure).toMatchObject({ code: '23503' });
      await expect(definitionOf(failure)).resolves.toBe(RECIPIENT_FK);
      await expect(rows()).resolves.toEqual([]);
    });

    it('F15 T009 I-1: family_id другой семьи при своих событии и получателе отклоняется', async () => {
      const other = await otherFamily();

      await expect(failureOf(insertHidden({ familyId: other.family.id }))).resolves.toMatchObject({
        code: '23503',
      });
      await expect(rows()).resolves.toEqual([]);
    });
  });

  describe('определения (data-model.md, «Ограничения», «Индексы»)', () => {
    it('F15 T009 D-26 FR-024 C5: первичный ключ и три внешних ключа', async () => {
      const { rows: found } = await ctx.db.execute<{ definition: string }>(
        sql`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
            WHERE conrelid = to_regclass('public.hidden_reminder') AND contype IN ('p', 'f')`,
      );

      expect(found.map(({ definition }) => definition).sort()).toEqual(
        [PRIMARY_KEY, EVENT_FK, RECIPIENT_FK, FAMILY_FK].sort(),
      );
    });

    it('F15 T009 FR-024: UNIQUE (id, family_id) на event', async () => {
      const { rows: found } = await ctx.db.execute<{ definition: string }>(
        sql`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
            WHERE conrelid = 'public.event'::regclass AND contype = 'u'`,
      );

      expect(found).toEqual([{ definition: 'UNIQUE (id, family_id)' }]);
    });

    it('F15 T009 R-7: индекс hidden_reminder_recipient_idx', async () => {
      const { rows: found } = await ctx.db.execute<{ indexdef: string }>(
        sql`SELECT indexdef FROM pg_indexes
            WHERE schemaname = 'public' AND indexname = 'hidden_reminder_recipient_idx'`,
      );

      expect(found).toEqual([
        {
          indexdef:
            'CREATE INDEX hidden_reminder_recipient_idx ON public.hidden_reminder USING btree (family_id, recipient_profile_id, occurrence_date)',
        },
      ]);
    });

    it('F15 T009: типы столбцов; hidden_at — timestamptz(3)', async () => {
      const { rows: found } = await ctx.db.execute<{
        column_name: string;
        data_type: string;
        is_nullable: string;
        datetime_precision: number | null;
      }>(
        sql`SELECT column_name, data_type, is_nullable, datetime_precision
            FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'hidden_reminder'
              AND column_name IN ('occurrence_date', 'offset_days', 'hidden_at')
            ORDER BY column_name`,
      );

      expect(found).toEqual([
        {
          column_name: 'hidden_at',
          data_type: 'timestamp with time zone',
          is_nullable: 'NO',
          datetime_precision: 3,
        },
        expect.objectContaining({
          column_name: 'occurrence_date',
          data_type: 'date',
          is_nullable: 'NO',
        }),
        expect.objectContaining({
          column_name: 'offset_days',
          data_type: 'smallint',
          is_nullable: 'NO',
        }),
      ]);
    });
  });

  describe('каскады (FR-024, D-20)', () => {
    // Скрытия другой семьи: остаются при любом удалении в первой.
    async function fillOtherFamily(): Promise<string> {
      const other = await otherFamily();
      await insertHidden({
        eventId: other.eventId,
        recipientProfileId: other.member.profileId,
        familyId: other.family.id,
      });

      return other.eventId;
    }

    async function remaining() {
      const left = await ctx.db
        .select({
          eventId: hiddenReminder.eventId,
          recipientProfileId: hiddenReminder.recipientProfileId,
        })
        .from(hiddenReminder);

      return left.map((row) => `${row.eventId}:${row.recipientProfileId}`).sort();
    }

    it('F15 T009 FR-024: удаление события удаляет его скрытия; скрытия другого события остаются', async () => {
      const kept = await createEvent(ctx, { family, profileId: owner.profileId });
      await insertHidden({ offsetDays: 14 });
      await insertHidden({ offsetDays: 3 });
      await insertHidden({ eventId: kept.id });

      await ctx.db.delete(event).where(eq(event.id, eventId));

      await expect(remaining()).resolves.toEqual([`${kept.id}:${recipient.profileId}`]);
    });

    it('F15 T009 FR-024 D-20: удаление получателя удаляет его скрытия; скрытия другого получателя остаются', async () => {
      const second = await addMember(ctx, family);
      await insertHidden();
      await insertHidden({ recipientProfileId: second.profileId });

      await ctx.db.delete(profile).where(eq(profile.id, recipient.profileId));

      await expect(remaining()).resolves.toEqual([`${eventId}:${second.profileId}`]);
    });

    it('F15 T009 FR-024 D-20: удаление владельца события удаляет скрытия его событий; событий других — остаются', async () => {
      const secondOwner = await addMember(ctx, family);
      const kept = await createEvent(ctx, { family, profileId: secondOwner.profileId });
      await insertHidden();
      await insertHidden({ eventId: kept.id });

      await ctx.db.delete(profile).where(eq(profile.id, owner.profileId));

      await expect(remaining()).resolves.toEqual([`${kept.id}:${recipient.profileId}`]);
    });

    it('F15 T009 C5 FR-024: удаление семьи удаляет её скрытия; скрытия другой семьи остаются', async () => {
      const otherEventId = await fillOtherFamily();
      await insertHidden();

      await ctx.db.delete(organization).where(eq(organization.id, family.id));

      const left = await rows();
      expect(left.map((row) => row.eventId)).toEqual([otherEventId]);
    });
  });
});
