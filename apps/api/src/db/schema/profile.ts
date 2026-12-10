import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  check,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { organization, user } from './auth.js';

// specs/001-auth-family/data-model.md, «profile».
export const profile = pgTable(
  'profile',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // D-01, C5: family_id — граница семьи.
    familyId: uuid('family_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').references(() => user.id, { onDelete: 'cascade' }),
    managedByProfileId: uuid('managed_by_profile_id').references((): AnyPgColumn => profile.id),
    displayName: text('display_name').notNull(),
    language: text('language', { enum: ['ru', 'en'] }),
    avatarUrl: text('avatar_url'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // FR-026, I-1: один профиль на аккаунт.
    uniqueIndex('profile_user_id_uidx').on(table.userId),
    // D-06: профиль либо взрослый (есть аккаунт), либо управляемый (есть управляющий профиль).
    check(
      'profile_adult_xor_managed_check',
      sql`(${table.userId} IS NULL) = (${table.managedByProfileId} IS NOT NULL)`,
    ),
    // D-11, FR-028: у взрослого профиля язык обязателен.
    check(
      'profile_adult_language_check',
      sql`${table.userId} IS NULL OR ${table.language} IS NOT NULL`,
    ),
    check('profile_language_check', sql`${table.language} IN ('ru', 'en')`),
    // F5, D-07: цель составного FK wishlist_share_recipient_family_fk
    // (specs/006-wishlist-access/data-model.md, «profile»).
    unique('profile_id_family_uidx').on(table.id, table.familyId),
  ],
);
