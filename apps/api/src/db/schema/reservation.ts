import { eq, sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgTable,
  pgView,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

import { organization } from './auth.js';
import { profile } from './profile.js';
import { wish } from './wish.js';

// specs/010-reservations/data-model.md, «reservation». Строка — бронь, активная или подаренная
// (specs/011-gift-history/data-model.md); отмена удаляет строку (research.md, R-1). Читают таблицу только modules/reservations и роуты G-2…G-5 (I-6, C13);
// запросы владельца — только представление gifted_wish.
export const reservation = pgTable(
  'reservation',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    // D-01, C5: family_id — граница семьи.
    familyId: uuid('family_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    wishId: uuid('wish_id').notNull(),
    // Дарящий — участник; NULL у гостевой (D-04) и обезличенной подаренной брони (F9 I-7).
    reserverProfileId: uuid('reserver_profile_id'),
    // FR-022; NULL у брони участника.
    guestName: text('guest_name'),
    // D-08: SHA-256 токена брони, hex. Сам токен не хранится.
    guestTokenHash: text('guest_token_hash'),
    // Ссылка, по которой бронировал гость. FK нет: отзыв и удаление ссылки бронь не меняют (R-1, D-41).
    shareLinkId: uuid('share_link_id'),
    // FR-043: название на момент брони.
    wishTitle: text('wish_title').notNull(),
    // R-2: отпечаток значений на момент брони — modules/reservations/fingerprint.ts.
    wishFingerprint: text('wish_fingerprint').notNull(),
    // Точность до миллисекунды — как у Date и курсора RS-2.
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).defaultNow().notNull(),
    // F9 D-46: `gifted` ставит только modules/archive (I-1).
    status: text('status', { enum: ['active', 'gifted'] })
      .default('active')
      .notNull(),
  },
  (table) => [
    // D-03, FR-003, I-2.
    unique('reservation_wish_uidx').on(table.wishId),
    // D-08: токен — одна бронь.
    unique('reservation_guest_token_hash_uidx').on(table.guestTokenHash),
    // D-01, D-42, FR-046, I-1.
    foreignKey({
      name: 'reservation_wish_family_fk',
      columns: [table.wishId, table.familyId],
      foreignColumns: [wish.id, wish.familyId],
    }).onDelete('cascade'),
    // D-01, D-42, FR-045, I-1.
    foreignKey({
      name: 'reservation_reserver_family_fk',
      columns: [table.reserverProfileId, table.familyId],
      foreignColumns: [profile.id, profile.familyId],
    }).onDelete('cascade'),
    // F9 D-46.
    check('reservation_status_check', sql`${table.status} IN ('active', 'gifted')`),
    // D-04: дарящий — ровно один, участник или гость; у подаренной — не больше одного (F9 I-7).
    check(
      'reservation_reserver_check',
      sql`num_nonnulls(${table.reserverProfileId}, ${table.guestName}) = 1 OR (${table.status} = 'gifted' AND num_nonnulls(${table.reserverProfileId}, ${table.guestName}) = 0)`,
    ),
    // D-04, D-43: данные гостя заданы или пусты вместе.
    check(
      'reservation_guest_check',
      sql`num_nonnulls(${table.guestName}, ${table.guestTokenHash}, ${table.shareLinkId}) IN (0, 3)`,
    ),
    // FR-022.
    check(
      'reservation_guest_name_check',
      sql`${table.guestName} IS NULL OR char_length(${table.guestName}) BETWEEN 1 AND 50`,
    ),
    // D-08, N-SEC-05.
    check(
      'reservation_guest_token_hash_check',
      sql`${table.guestTokenHash} IS NULL OR ${table.guestTokenHash} ~ '^[0-9a-f]{64}$'`,
    ),
    // FR-043.
    check('reservation_wish_title_check', sql`char_length(${table.wishTitle}) BETWEEN 1 AND 200`),
    // R-2.
    check('reservation_wish_fingerprint_check', sql`${table.wishFingerprint} ~ '^[0-9a-f]{64}$'`),
    // Страницы RS-2 и каскад от profile.
    index('reservation_reserver_idx').on(
      table.familyId,
      table.reserverProfileId,
      table.createdAt.desc().nullsFirst(),
      table.id.desc().nullsFirst(),
    ),
  ],
);

// F9 R-8, I-5: «Подарено» для запросов владельца. Имени, времени и активных броней здесь нет (C13).
// Соединение — по обоим столбцам (C5).
export const giftedWish = pgView('gifted_wish').as((qb) =>
  qb
    .select({ wishId: reservation.wishId, familyId: reservation.familyId })
    .from(reservation)
    .where(eq(reservation.status, 'gifted')),
);
