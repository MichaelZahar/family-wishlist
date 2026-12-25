import { sql } from 'drizzle-orm';
import {
  check,
  date,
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

// D-16: «сегодня» — дата в UTC−12 («Etc/GMT+12» — это UTC−12: знак в имени пояса обратный).
const todayDefault = sql`(now() AT TIME ZONE 'Etc/GMT+12')::date`;

// specs/003-wishlists/data-model.md, «wishlist», «wishlist_item». Ограничения — второй рубеж после
// zod-схем packages/shared. Архив — specs/011-gift-history/data-model.md. D-02 и D-13 держит путь записи (R-13); равенство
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
    // F9 D-44: `archived` ставит только modules/archive (I-1).
    status: text('status', { enum: ['active', 'archived'] })
      .default('active')
      .notNull(),
    // R-HIS-02: начало отсчёта до архива. У прежних строк — день миграции (F9 R-2).
    countFrom: date('count_from').default(todayDefault).notNull(),
    // День архива. NULL при заданном event_id — не рассчитан (F9 R-2).
    archiveOn: date('archive_on'),
    // D-44: снимок события архивного вишлиста — название и дата наступления.
    archivedEventTitle: text('archived_event_title'),
    archivedEventDate: date('archived_event_date'),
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
    // F9 R-3: есть ли у семьи нерассчитанные и просроченные вишлисты.
    index('wishlist_archive_due_idx')
      .on(table.familyId, table.archiveOn)
      .where(sql`${table.status} = 'active' AND ${table.eventId} IS NOT NULL`),
    // F9 L-17: архив профиля, новые первыми.
    index('wishlist_archive_idx')
      .on(
        table.familyId,
        table.ownerProfileId,
        table.archiveOn.desc().nullsFirst(),
        table.id.desc().nullsFirst(),
      )
      .where(sql`${table.status} = 'archived'`),
    // S-1, R-13: цель составного FK wishlist_item_wishlist_family_fk.
    unique('wishlist_id_family_uidx').on(table.id, table.familyId),
    // FR-005.
    check(
      'wishlist_title_check',
      sql`char_length(${table.title}) BETWEEN 1 AND 200 AND ${table.title} = btrim(${table.title})`,
    ),
    // F9 D-44.
    check('wishlist_status_check', sql`${table.status} IN ('active', 'archived')`),
    check(
      'wishlist_archived_check',
      sql`${table.status} <> 'archived' OR num_nulls(${table.archiveOn}, ${table.archivedEventTitle}, ${table.archivedEventDate}) = 0`,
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
    // F9 FR-015: день добавления желания. У прежних строк — день миграции (F9 R-2).
    addedOn: date('added_on').default(todayDefault).notNull(),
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
