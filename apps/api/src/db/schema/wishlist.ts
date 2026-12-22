import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { organization } from './auth.js';
import { event } from './event.js';
import { profile } from './profile.js';
import { wish } from './wish.js';

// specs/003-wishlists/data-model.md, «wishlist», «wishlist_item». Ограничения — второй рубеж после
// zod-схем packages/shared. D-02 и D-13 держит путь записи (R-13); равенство
// wishlist_item.family_id = wishlist.family_id — составной FK (R-13, ✅ Решение S-1).
export const wishlist = pgTable(
  'wishlist',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // D-01, C5: family_id — граница семьи.
    familyId: uuid('family_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    ownerProfileId: uuid('owner_profile_id')
      .notNull()
      .references(() => profile.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    // D-13; ✅ Q-34, D-14: удаление события снимает привязку.
    eventId: uuid('event_id').references(() => event.id, { onDelete: 'set null' }),
    // ✅ Q-38: порядок списка; точность до миллисекунды.
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).defaultNow().notNull(),
  },
  (table) => [
    // L-1; поиск и счёт в области profileScope (R-4, R-7).
    index('wishlist_owner_idx').on(
      table.familyId,
      table.ownerProfileId,
      table.createdAt.desc().nullsFirst(),
      table.id.desc().nullsFirst(),
    ),
    // ON DELETE SET NULL при EV-5.
    index('wishlist_event_idx')
      .on(table.eventId)
      .where(sql`${table.eventId} IS NOT NULL`),
    // S-1, R-13: цель составного FK wishlist_item_wishlist_family_fk.
    unique('wishlist_id_family_uidx').on(table.id, table.familyId),
    // FR-005.
    check(
      'wishlist_title_check',
      sql`char_length(${table.title}) BETWEEN 1 AND 200 AND ${table.title} = btrim(${table.title})`,
    ),
  ],
);

export const wishlistItem = pgTable(
  'wishlist_item',
  {
    // ✅ Q-35, D-14: удаление вишлиста удаляет состав.
    wishlistId: uuid('wishlist_id')
      .notNull()
      .references(() => wishlist.id, { onDelete: 'cascade' }),
    // D-09: желание удаляется мягко; каскад — только при удалении профиля или семьи.
    wishId: uuid('wish_id')
      .notNull()
      .references(() => wish.id, { onDelete: 'cascade' }),
    // D-01, C5.
    familyId: uuid('family_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    // ✅ Q-37, R-6: порядок добавления.
    position: integer('position').notNull(),
  },
  (table) => [
    // FR-012: желание входит в вишлист не больше одного раза.
    primaryKey({ columns: [table.wishlistId, table.wishId] }),
    // S-1, R-13, C5: family_id состава равен family_id вишлиста. Одиночный FK по wishlist_id
    // остаётся: миграция 0003 только добавляет ограничения (N-BAK-03).
    foreignKey({
      name: 'wishlist_item_wishlist_family_fk',
      columns: [table.wishlistId, table.familyId],
      foreignColumns: [wishlist.id, wishlist.familyId],
    }).onDelete('cascade'),
    // FR-013, FR-019; страницы L-6 и max(position) в L-7 (R-5, R-6).
    uniqueIndex('wishlist_item_position_uidx').on(table.wishlistId, table.position),
    // L-10, inWishlist в L-9; каскад от wish.
    index('wishlist_item_wish_idx').on(table.wishId),
    // R-6.
    check('wishlist_item_position_check', sql`${table.position} > 0`),
  ],
);
