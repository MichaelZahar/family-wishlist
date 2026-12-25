import { sql } from 'drizzle-orm';
import { check, index, numeric, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

import { organization } from './auth.js';
import { profile } from './profile.js';

// specs/002-wish-pool/data-model.md, «wish». Ограничения — второй рубеж после zod-схем
// packages/shared.
export const wish = pgTable(
  'wish',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // D-01, C5: family_id — граница семьи.
    familyId: uuid('family_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    // Владелец пула.
    ownerProfileId: uuid('owner_profile_id')
      .notNull()
      .references(() => profile.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    description: text('description'),
    // R-8: хранится как пришло.
    url: text('url'),
    // R-5: numeric(11, 2), в API — строка.
    price: numeric('price', { precision: 11, scale: 2 }),
    currency: text('currency'),
    // specs/004-link-parsing/data-model.md, «wish: новые столбцы». R-17: хранится как пришло.
    imageUrl: text('image_url'),
    // R-16.
    store: text('store'),
    // R-5, N-OBS-03.
    parseStatus: text('parse_status').default('not_parsed').notNull(),
    // R-4: точность до миллисекунды — как у Date и курсора.
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).defaultNow().notNull(),
    // D-09: мягкое удаление.
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    // R-11: страницы пула и поиск в области poolScope; удалённые строки в индекс не входят.
    index('wish_pool_idx')
      .on(
        table.familyId,
        table.ownerProfileId,
        table.createdAt.desc().nullsFirst(),
        table.id.desc().nullsFirst(),
      )
      .where(sql`${table.deletedAt} IS NULL`),
    // D-01: цель составных FK feed_entry_wish_family_fk (F14, specs/009-updates-feed/data-model.md,
    // «Изменения таблиц») и reservation_wish_family_fk (F6, D-42,
    // specs/010-reservations/data-model.md, «wish»).
    unique('wish_id_family_uidx').on(table.id, table.familyId),
    // FR-006.
    check(
      'wish_title_check',
      sql`char_length(${table.title}) BETWEEN 1 AND 200 AND ${table.title} = btrim(${table.title})`,
    ),
    // FR-007.
    check(
      'wish_description_check',
      sql`${table.description} IS NULL OR char_length(${table.description}) BETWEEN 1 AND 2000`,
    ),
    // FR-008.
    check(
      'wish_url_check',
      sql`${table.url} IS NULL OR (char_length(${table.url}) <= 2048 AND ${table.url} ~* '^https?://')`,
    ),
    // FR-009, R-5.
    check(
      'wish_price_check',
      sql`${table.price} IS NULL OR ${table.price} BETWEEN 0 AND 999999999`,
    ),
    // FR-010.
    check('wish_price_currency_check', sql`(${table.price} IS NULL) = (${table.currency} IS NULL)`),
    // FR-011: полный список валют — в packages/shared (R-6).
    check(
      'wish_currency_check',
      sql`${table.currency} IS NULL OR ${table.currency} ~ '^[A-Z]{3}$'`,
    ),
    // F3 FR-025. Правила между столбцами — только в zod (R-18, N-BAK-03).
    check(
      'wish_image_url_check',
      sql`${table.imageUrl} IS NULL OR (char_length(${table.imageUrl}) <= 2048 AND ${table.imageUrl} ~* '^https://')`,
    ),
    // F3 FR-023.
    check(
      'wish_store_check',
      sql`${table.store} IS NULL OR (char_length(${table.store}) BETWEEN 1 AND 100 AND ${table.store} = btrim(${table.store}))`,
    ),
    // F3 R-5.
    check(
      'wish_parse_status_check',
      sql`${table.parseStatus} IN ('not_parsed', 'success', 'partial', 'failed')`,
    ),
  ],
);
