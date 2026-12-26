import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { organization } from './auth.js';
import { profile } from './profile.js';

// Идеи подарков (specs/016-gift-notes/plan.md, «Модель данных»; D-63…D-65). Ограничения — второй
// рубеж после zod-схем packages/shared.

export const giftNote = pgTable(
  'gift_note',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // D-01, C5: family_id — граница семьи.
    familyId: uuid('family_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    authorProfileId: uuid('author_profile_id').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    url: text('url'),
    // Адрес картинки с сайта магазина (ADR-008).
    imageUrl: text('image_url'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'gift_note_author_family_fk',
      columns: [table.authorProfileId, table.familyId],
      foreignColumns: [profile.id, profile.familyId],
    }).onDelete('cascade'),
    // Цель составного FK gift_note_recipient_note_family_fk.
    unique('gift_note_id_family_uidx').on(table.id, table.familyId),
    index('gift_note_author_idx').on(table.familyId, table.authorProfileId, table.createdAt),
    check('gift_note_title_check', sql`char_length(${table.title}) BETWEEN 1 AND 200`),
    check(
      'gift_note_description_check',
      sql`${table.description} IS NULL OR char_length(${table.description}) BETWEEN 1 AND 2000`,
    ),
    check(
      'gift_note_url_check',
      sql`${table.url} IS NULL OR (char_length(${table.url}) <= 2048 AND ${table.url} ~* '^https?://')`,
    ),
    check(
      'gift_note_image_url_check',
      sql`${table.imageUrl} IS NULL OR (${table.url} IS NOT NULL AND char_length(${table.imageUrl}) <= 2048 AND ${table.imageUrl} ~* '^https://')`,
    ),
  ],
);

// Кому подарить: профиль семьи или введённое имя (D-64).
export const giftNoteRecipient = pgTable(
  'gift_note_recipient',
  {
    noteId: uuid('note_id').notNull(),
    familyId: uuid('family_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    // Порядок ввода.
    position: smallint('position').notNull(),
    profileId: uuid('profile_id'),
    name: text('name'),
    // R-2: `giftNoteNameKey(name)`.
    nameKey: text('name_key'),
  },
  (table) => [
    primaryKey({ name: 'gift_note_recipient_pkey', columns: [table.noteId, table.position] }),
    foreignKey({
      name: 'gift_note_recipient_note_family_fk',
      columns: [table.noteId, table.familyId],
      foreignColumns: [giftNote.id, giftNote.familyId],
    }).onDelete('cascade'),
    // D-65: удаление получателя стирает только его строку.
    foreignKey({
      name: 'gift_note_recipient_profile_family_fk',
      columns: [table.profileId, table.familyId],
      foreignColumns: [profile.id, profile.familyId],
    }).onDelete('cascade'),
    index('gift_note_recipient_profile_idx').on(table.profileId),
    check(
      'gift_note_recipient_kind_check',
      sql`(${table.profileId} IS NULL) <> (${table.name} IS NULL) AND (${table.name} IS NULL) = (${table.nameKey} IS NULL)`,
    ),
    check(
      'gift_note_recipient_name_check',
      sql`${table.name} IS NULL OR char_length(${table.name}) BETWEEN 1 AND 80`,
    ),
  ],
);

// Имена, введённые автором раньше: подсказки поля «Кому» (R-1). С идеями не связаны.
export const giftNoteName = pgTable(
  'gift_note_name',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    familyId: uuid('family_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    authorProfileId: uuid('author_profile_id').notNull(),
    name: text('name').notNull(),
    nameKey: text('name_key').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true, precision: 3 }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'gift_note_name_author_family_fk',
      columns: [table.authorProfileId, table.familyId],
      foreignColumns: [profile.id, profile.familyId],
    }).onDelete('cascade'),
    unique('gift_note_name_author_key_uidx').on(table.authorProfileId, table.nameKey),
    check('gift_note_name_name_check', sql`char_length(${table.name}) BETWEEN 1 AND 80`),
  ],
);
