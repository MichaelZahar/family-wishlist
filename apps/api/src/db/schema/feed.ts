import type { WishField } from '@family-wishlist/shared';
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
  uuid,
} from 'drizzle-orm/pg-core';

import { profile } from './profile.js';
import { wish } from './wish.js';
import { wishlistShare } from './wishlist-access.js';
import { wishlistItem } from './wishlist.js';

// specs/009-updates-feed/data-model.md, «feed_entry», «feed_mark»; ADR-010. Время задаёт код
// (research.md, R-5): `DEFAULT now()` нет.

// Строка — изменение одного желания в одном вишлисте для одного получателя; строки с общим
// entry_id — одна запись ленты (R-1, R-4).
export const feedEntry = pgTable(
  'feed_entry',
  {
    // FR-017: у каждого получателя свой.
    entryId: uuid('entry_id').notNull(),
    wishlistId: uuid('wishlist_id').notNull(),
    wishId: uuid('wish_id').notNull(),
    recipientProfileId: uuid('recipient_profile_id').notNull(),
    // D-01, C5: family_id — граница семьи. Прямого FK на organization нет: принадлежность и каскад
    // даёт wishlist_share (R-3).
    familyId: uuid('family_id').notNull(),
    type: text('type', { enum: ['wish_added', 'wish_updated', 'wish_removed'] }).notNull(),
    // Первое изменение строки — начало 24 часов (R-4).
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
    // Последнее изменение — время записи.
    occurredAt: timestamp('occurred_at', { withTimezone: true, precision: 3 }).notNull(),
    // R-6: только wish_updated.
    changedFields: text('changed_fields').array().$type<WishField[]>(),
    // Только wish_added: место в вишлисте при добавлении.
    position: integer('position'),
    // R-7: равен wish_id, пока желание в вишлисте.
    liveWishId: uuid('live_wish_id'),
    // R-7, FR-007: название на момент исчезновения.
    wishTitle: text('wish_title'),
    titleFrozenAt: timestamp('title_frozen_at', { withTimezone: true, precision: 3 }),
  },
  (table) => [
    primaryKey({
      name: 'feed_entry_pkey',
      columns: [table.entryId, table.wishlistId, table.wishId],
    }),
    // D-28, D-29, D-01, I-1, I-2: отзыв доступа удаляет строки.
    foreignKey({
      name: 'feed_entry_share_fk',
      columns: [table.wishlistId, table.recipientProfileId, table.familyId],
      foreignColumns: [
        wishlistShare.wishlistId,
        wishlistShare.recipientProfileId,
        wishlistShare.familyId,
      ],
    }).onDelete('cascade'),
    // D-01, I-2.
    foreignKey({
      name: 'feed_entry_wish_family_fk',
      columns: [table.wishId, table.familyId],
      foreignColumns: [wish.id, wish.familyId],
    }).onDelete('cascade'),
    // S-1, I-3: незафиксированная строка не переживает строку состава.
    foreignKey({
      name: 'feed_entry_live_item_fk',
      columns: [table.wishlistId, table.liveWishId],
      foreignColumns: [wishlistItem.wishlistId, wishlistItem.wishId],
    }).onDelete('cascade'),
    // I-3, R-7: желание либо в вишлисте, либо название зафиксировано.
    check(
      'feed_entry_live_xor_title_check',
      sql`(${table.liveWishId} IS NULL) = (${table.wishTitle} IS NOT NULL)`,
    ),
    check(
      'feed_entry_live_wish_check',
      sql`${table.liveWishId} IS NULL OR ${table.liveWishId} = ${table.wishId}`,
    ),
    check(
      'feed_entry_title_frozen_check',
      sql`(${table.wishTitle} IS NULL) = (${table.titleFrozenAt} IS NULL)`,
    ),
    check('feed_entry_occurred_check', sql`${table.occurredAt} >= ${table.createdAt}`),
    check(
      'feed_entry_type_check',
      sql`${table.type} IN ('wish_added', 'wish_updated', 'wish_removed')`,
    ),
    check(
      'feed_entry_type_changed_fields_check',
      sql`(${table.type} = 'wish_updated') = (${table.changedFields} IS NOT NULL)`,
    ),
    // R-6: непустой набор из WISH_FIELDS packages/shared. cardinality, а не array_length: у пустого
    // массива array_length — NULL, и CHECK его пропускает. NULL внутри массива отклоняет `<@`.
    check(
      'feed_entry_changed_fields_check',
      sql`${table.changedFields} IS NULL OR (cardinality(${table.changedFields}) > 0 AND ${table.changedFields} <@ ARRAY['title', 'description', 'url', 'price', 'currency', 'imageUrl', 'store']::text[])`,
    ),
    check(
      'feed_entry_type_position_check',
      sql`(${table.type} = 'wish_added') = (${table.position} IS NOT NULL)`,
    ),
    // FR-007.
    check(
      'feed_entry_removed_title_check',
      sql`${table.type} <> 'wish_removed' OR ${table.wishTitle} IS NOT NULL`,
    ),
    // FD-1, FD-2 только по индексу (R-10); предел 20 000 строк (R-11).
    index('feed_entry_recipient_idx').on(
      table.familyId,
      table.recipientProfileId,
      table.occurredAt,
      table.entryId,
      table.type,
    ),
    // Объединение (R-4); каскад от wish.
    index('feed_entry_wish_idx').on(table.wishId, table.wishlistId, table.recipientProfileId),
    // Каскад от wishlist_share.
    index('feed_entry_share_idx').on(table.wishlistId, table.recipientProfileId),
    // Фиксация названия (R-7); каскад от wishlist_item.
    index('feed_entry_live_idx')
      .on(table.wishlistId, table.liveWishId)
      .where(sql`${table.liveWishId} IS NOT NULL`),
    // purgeExpiredFeed (R-11).
    index('feed_entry_occurred_idx').on(table.occurredAt, table.entryId),
  ],
);

// Отметка просмотра: одна на взрослый профиль (FR-026).
export const feedMark = pgTable(
  'feed_mark',
  {
    recipientProfileId: uuid('recipient_profile_id').primaryKey(),
    // D-01, C5.
    familyId: uuid('family_id').notNull(),
    // Только растёт (R-5).
    viewedAt: timestamp('viewed_at', { withTimezone: true, precision: 3 }).notNull(),
  },
  (table) => [
    // N-PRV-06, D-01.
    foreignKey({
      name: 'feed_mark_profile_family_fk',
      columns: [table.recipientProfileId, table.familyId],
      foreignColumns: [profile.id, profile.familyId],
    }).onDelete('cascade'),
  ],
);
