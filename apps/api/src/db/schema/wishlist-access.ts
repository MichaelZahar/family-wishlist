import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { organization } from './auth.js';
import { profile } from './profile.js';
import { wishlist } from './wishlist.js';

// specs/006-wishlist-access/data-model.md, «wishlist_share», «share_link», «Ограничения», «Индексы».
// Ограничения — второй рубеж после zod-схем packages/shared и пути записи (R-7). Получатель ≠ владелец
// и получатель взрослый держит путь записи L-12 (R-8).
export const wishlistShare = pgTable(
  'wishlist_share',
  {
    // D-22: удаление вишлиста удаляет доступы — составной FK ниже.
    wishlistId: uuid('wishlist_id').notNull(),
    // D-07, D-22: получатель — профиль той же семьи; удаление профиля удаляет доступы.
    recipientProfileId: uuid('recipient_profile_id').notNull(),
    // D-01, C5: family_id — граница семьи.
    familyId: uuid('family_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    // ✅ Q-58, I-6: время открытия — порядок «Открытые мне».
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).defaultNow().notNull(),
  },
  (table) => [
    // FR-004: один доступ профиля к вишлисту.
    primaryKey({
      name: 'wishlist_share_pkey',
      columns: [table.wishlistId, table.recipientProfileId],
    }),
    // F14, D-01, D-28: цель составного FK feed_entry_share_fk (specs/009-updates-feed/data-model.md,
    // «Изменения таблиц»).
    unique('wishlist_share_recipient_family_uidx').on(
      table.wishlistId,
      table.recipientProfileId,
      table.familyId,
    ),
    // D-01, D-22.
    foreignKey({
      name: 'wishlist_share_wishlist_family_fk',
      columns: [table.wishlistId, table.familyId],
      foreignColumns: [wishlist.id, wishlist.familyId],
    }).onDelete('cascade'),
    // D-07, D-22.
    foreignKey({
      name: 'wishlist_share_recipient_family_fk',
      columns: [table.recipientProfileId, table.familyId],
      foreignColumns: [profile.id, profile.familyId],
    }).onDelete('cascade'),
    // SH-1 страницы (R-11); каскад от profile.
    index('wishlist_share_recipient_idx').on(
      table.familyId,
      table.recipientProfileId,
      table.createdAt.desc().nullsFirst(),
      table.wishlistId.desc().nullsFirst(),
    ),
  ],
);

export const shareLink = pgTable(
  'share_link',
  {
    // shareLinkId субъекта «гость» (R-2).
    id: uuid('id').defaultRandom().primaryKey(),
    // D-22: составной FK ниже.
    wishlistId: uuid('wishlist_id').notNull(),
    // D-01, C5.
    familyId: uuid('family_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    // D-08, N-SEC-05: SHA-256 токена в hex; токен не хранится (I-4).
    tokenHash: text('token_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).defaultNow().notNull(),
    // R-9: задан — ссылка отозвана; значение — GREATEST(statement_timestamp(), created_at).
    revokedAt: timestamp('revoked_at', { withTimezone: true, precision: 3 }),
  },
  (table) => [
    // D-01, D-22.
    foreignKey({
      name: 'share_link_wishlist_family_fk',
      columns: [table.wishlistId, table.familyId],
      foreignColumns: [wishlist.id, wishlist.familyId],
    }).onDelete('cascade'),
    // FR-016, ADR-005; G-1 — поиск по хешу (R-4).
    uniqueIndex('share_link_token_hash_uidx').on(table.tokenHash),
    // D-08.
    check('share_link_token_hash_check', sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
    // D-21, FR-019, I-3: у вишлиста не больше одной активной ссылки.
    uniqueIndex('share_link_active_uidx')
      .on(table.wishlistId)
      .where(sql`${table.revokedAt} IS NULL`),
    // R-9.
    check(
      'share_link_revoked_check',
      sql`${table.revokedAt} IS NULL OR ${table.revokedAt} >= ${table.createdAt}`,
    ),
    // Каскад от wishlist; F6.
    index('share_link_wishlist_idx').on(table.wishlistId, table.familyId),
  ],
);
