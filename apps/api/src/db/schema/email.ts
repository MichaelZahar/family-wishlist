import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { organization } from './auth.js';
import { event } from './event.js';
import { profile } from './profile.js';

// specs/012-emails/plan.md, «Модель данных».

// Согласие на письма (D-49): строки нет — письма выключены; есть `token_hash` — ждёт подтверждения.
export const emailSubscription = pgTable(
  'email_subscription',
  {
    recipientProfileId: uuid('recipient_profile_id').primaryKey(),
    // D-01, C5: family_id — граница семьи.
    familyId: uuid('family_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    // D-08: SHA-256 токена подтверждения, hex.
    tokenHash: text('token_hash'),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true, precision: 3 }),
    timeZone: text('time_zone').notNull(),
    // Записи ленты позже этого момента ещё не были в письме (R-6).
    updatesFrom: timestamp('updates_from', { withTimezone: true, precision: 3 })
      .defaultNow()
      .notNull(),
    // Местная дата последней успешной проверки (R-8).
    checkedOn: date('checked_on', { mode: 'string' }),
  },
  (table) => [
    unique('email_subscription_token_hash_uidx').on(table.tokenHash),
    foreignKey({
      name: 'email_subscription_recipient_family_fk',
      columns: [table.recipientProfileId, table.familyId],
      foreignColumns: [profile.id, profile.familyId],
    }).onDelete('cascade'),
    check(
      'email_subscription_token_check',
      sql`(${table.tokenHash} IS NULL) = (${table.tokenExpiresAt} IS NULL)`,
    ),
    check(
      'email_subscription_time_zone_check',
      sql`char_length(${table.timeZone}) BETWEEN 1 AND 64`,
    ),
  ],
);

// Напоминание, о котором письмо уже отправлено (D-50). Ключ и каскады — как у hidden_reminder.
export const emailedReminder = pgTable(
  'emailed_reminder',
  {
    recipientProfileId: uuid('recipient_profile_id').notNull(),
    eventId: uuid('event_id').notNull(),
    occurrenceDate: date('occurrence_date', { mode: 'string' }).notNull(),
    offsetDays: smallint('offset_days').notNull(),
    familyId: uuid('family_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({
      name: 'emailed_reminder_pkey',
      columns: [table.recipientProfileId, table.eventId, table.occurrenceDate, table.offsetDays],
    }),
    foreignKey({
      name: 'emailed_reminder_event_family_fk',
      columns: [table.eventId, table.familyId],
      foreignColumns: [event.id, event.familyId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'emailed_reminder_recipient_family_fk',
      columns: [table.recipientProfileId, table.familyId],
      foreignColumns: [profile.id, profile.familyId],
    }).onDelete('cascade'),
    check('emailed_reminder_offset_days_check', sql`${table.offsetDays} IN (14, 3)`),
  ],
);
