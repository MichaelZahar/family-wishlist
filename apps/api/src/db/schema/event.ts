import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { organization } from './auth.js';
import { profile } from './profile.js';

// specs/003-wishlists/data-model.md, «event». Ограничения — второй рубеж после zod-схем
// packages/shared.
export const event = pgTable(
  'event',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // D-01, C5: family_id — граница семьи.
    familyId: uuid('family_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    // Владелец события (✅ Q-07).
    profileId: uuid('profile_id')
      .notNull()
      .references(() => profile.id, { onDelete: 'cascade' }),
    // R-9: birthday, anniversary, custom.
    type: text('type').notNull(),
    title: text('title').notNull(),
    // R-8: строка YYYY-MM-DD без перевода в Date и часовых поясов.
    date: date('date', { mode: 'string' }).notNull(),
    // ✅ Q-46: без значения по умолчанию.
    yearly: boolean('yearly').notNull(),
    // ✅ Q-43: порядок списка; точность до миллисекунды.
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).defaultNow().notNull(),
  },
  (table) => [
    // EV-1; поиск и счёт в области profileScope (R-4, R-7).
    index('event_owner_idx').on(
      table.familyId,
      table.profileId,
      table.createdAt.desc().nullsFirst(),
      table.id.desc().nullsFirst(),
    ),
    // F15, FR-024, D-01: цель составного FK hidden_reminder_event_family_fk
    // (specs/008-event-reminders/data-model.md, «event»).
    unique('event_id_family_uidx').on(table.id, table.familyId),
    // FR-031, R-9.
    check('event_type_check', sql`${table.type} IN ('birthday', 'anniversary', 'custom')`),
    // FR-031.
    check(
      'event_title_check',
      sql`char_length(${table.title}) BETWEEN 1 AND 200 AND ${table.title} = btrim(${table.title})`,
    ),
    // R-8.
    check('event_date_check', sql`${table.date} BETWEEN '1900-01-01' AND '2100-12-31'`),
  ],
);
