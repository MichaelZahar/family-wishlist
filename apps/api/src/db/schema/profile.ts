import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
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
    // F8, D-23: FK — составной profile_managed_by_family_fk ниже.
    managedByProfileId: uuid('managed_by_profile_id'),
    displayName: text('display_name').notNull(),
    language: text('language', { enum: ['ru', 'en'] }),
    avatarUrl: text('avatar_url'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    // F12 (specs/015-multiple-families/plan.md, R-8): новая сессия открывает семью с последним
    // значением. NULL — семью не открывали переключателем.
    lastOpenedAt: timestamp('last_opened_at', { withTimezone: true }),
  },
  (table) => [
    // F12, D-62: один профиль на аккаунт в семье.
    uniqueIndex('profile_user_id_family_uidx').on(table.userId, table.familyId),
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
    // F8, D-23, D-01: управляющий — профиль той же семьи; цель — profile_id_family_uidx
    // (specs/007-child-profiles/data-model.md, «Ограничения»; research.md, R-5).
    foreignKey({
      name: 'profile_managed_by_family_fk',
      columns: [table.managedByProfileId, table.familyId],
      foreignColumns: [table.id, table.familyId],
    }).onDelete('no action'),
    // F8, D-23, R-CHD-04: профиль не управляет сам собой.
    check('profile_not_self_managed_check', sql`${table.managedByProfileId} <> ${table.id}`),
  ],
);
