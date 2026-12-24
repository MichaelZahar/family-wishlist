import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  smallint,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

import { organization } from './auth.js';
import { event } from './event.js';
import { profile } from './profile.js';

// specs/008-event-reminders/data-model.md, «hidden_reminder». Строка — напоминание, скрытое
// получателем; сами напоминания не хранятся (research.md, R-1, R-2).
export const hiddenReminder = pgTable(
  'hidden_reminder',
  {
    // FR-024: удаление события удаляет скрытия — составной FK ниже.
    eventId: uuid('event_id').notNull(),
    // Строка YYYY-MM-DD, как event.date.
    occurrenceDate: date('occurrence_date', { mode: 'string' }).notNull(),
    // D-20, FR-024: удаление получателя удаляет скрытия — составной FK ниже.
    recipientProfileId: uuid('recipient_profile_id').notNull(),
    offsetDays: smallint('offset_days').notNull(),
    // D-01, C5: family_id — граница семьи.
    familyId: uuid('family_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    hiddenAt: timestamp('hidden_at', { withTimezone: true, precision: 3 }).defaultNow().notNull(),
  },
  (table) => [
    // D-26, FR-020, FR-022, I-2; каскад от event.
    primaryKey({
      name: 'hidden_reminder_pkey',
      columns: [table.eventId, table.occurrenceDate, table.recipientProfileId, table.offsetDays],
    }),
    // FR-024, D-01, I-1.
    foreignKey({
      name: 'hidden_reminder_event_family_fk',
      columns: [table.eventId, table.familyId],
      foreignColumns: [event.id, event.familyId],
    }).onDelete('cascade'),
    // FR-024, D-20, I-1.
    foreignKey({
      name: 'hidden_reminder_recipient_family_fk',
      columns: [table.recipientProfileId, table.familyId],
      foreignColumns: [profile.id, profile.familyId],
    }).onDelete('cascade'),
    // D-26: сроки 14 и 3 дня.
    check('hidden_reminder_offset_days_check', sql`${table.offsetDays} IN (14, 3)`),
    // Чтение RM-1 (R-7); каскад от profile.
    index('hidden_reminder_recipient_idx').on(
      table.familyId,
      table.recipientProfileId,
      table.occurrenceDate,
    ),
  ],
);
