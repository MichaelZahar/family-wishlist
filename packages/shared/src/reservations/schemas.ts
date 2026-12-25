import { z } from 'zod';

import { displayNameValueSchema } from '../auth/schemas.js';
import { stripInvisible } from '../text/invisible.js';
import { CONTROL_CHAR_PATTERN, rejectPattern } from '../wishes/rules.js';
import { sharedWishSchema } from '../wishlists/shared.js';

// Контракт F6: specs/010-reservations/contracts/api.md, «Типы» и «Схемы `packages/shared`»;
// research.md, R-3, R-5, R-6, R-11.
// F9: specs/011-gift-history/contracts/api.md, «Типы» — gifted во всех вариантах, taken в L-16.
// Схемы ответа — без преобразований: сериализатор вызывает encode и отбрасывает поля вне схемы
// (F2 R-13).

// RS-2: броней на странице «Мои брони».
export const MY_RESERVATIONS_PAGE_SIZE = 50;

// RS-2: курсор — формат W-1 F2, ≤ 128 символов.
const MY_RESERVATIONS_CURSOR_MAX = 128;

// --- Запросы ---

// RS-1 · POST /reservations. Дарящий — из сессии (FR-002).
export const createReservationInputSchema = z.object({
  wishId: z.uuid(),
});
export type CreateReservationInput = z.infer<typeof createReservationInputSchema>;

// RS-2 · GET /reservations. Содержимое курсора проверяет API.
export const myReservationsQuerySchema = z.object({
  cursor: z.string().min(1).max(MY_RESERVATIONS_CURSOR_MAX).optional(),
});
export type MyReservationsQuery = z.infer<typeof myReservationsQuerySchema>;

// FR-022: как displayNameSchema F1, предел 50: удаление символов FR-043 F5 → обрезка → 1…50 →
// управляющие символы ASCII — invalid_format.
export const guestNameSchema = z
  .string()
  .overwrite(stripInvisible)
  .trim()
  .min(1)
  .max(50)
  .superRefine(rejectPattern(CONTROL_CHAR_PATTERN));

// R-3: 32 случайных байта в base64url, создаёт браузер. Значение не меняется.
export const reservationTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

// G-3 · POST /public/reservations.
export const createGuestReservationInputSchema = z.object({
  wishId: z.uuid(),
  guestName: guestNameSchema,
  reservationToken: reservationTokenSchema,
});
export type CreateGuestReservationInput = z.infer<typeof createGuestReservationInputSchema>;

// --- Состояние желаний вишлиста ---

// reserverName — значение как хранится: имя профиля ≤ 80, имя гостя ≤ 50.
// Времени брони нет ни в одном варианте (FR-019, FR-020).
// gifted — бронь подарена (F9 FR-017).
const mineSchema = z.object({
  wishId: z.uuid(),
  state: z.literal('mine'),
  reservationId: z.uuid(),
  gifted: z.boolean(),
});
const takenSchema = z.object({
  wishId: z.uuid(),
  state: z.literal('taken'),
  gifted: z.boolean(),
});
const takenByMemberSchema = z.object({
  wishId: z.uuid(),
  state: z.literal('takenByMember'),
  reserverName: displayNameValueSchema,
  gifted: z.boolean(),
});
const takenByGuestSchema = z.object({
  wishId: z.uuid(),
  state: z.literal('takenByGuest'),
  reserverName: displayNameValueSchema,
  reservationId: z.uuid(),
  gifted: z.boolean(),
});

// SH-3 · GET /shared-wishlists/:wishlistId/reservations: только занятые желания, без страниц.
// takenByMember и takenByGuest — только admin (R-6). taken — member; admin — только у
// обезличенной подаренной брони (F9 FR-041).
export const sharedReservationsResponseSchema = z.object({
  reservations: z.array(
    z.discriminatedUnion('state', [
      mineSchema,
      takenSchema,
      takenByMemberSchema,
      takenByGuestSchema,
    ]),
  ),
});
export type SharedReservationsResponse = z.infer<typeof sharedReservationsResponseSchema>;
export type SharedReservation = SharedReservationsResponse['reservations'][number];

// L-16 · GET /wishlists/:wishlistId/reservations: управляющий детским профилем.
// taken — только обезличенная подаренная бронь: дарящий удалён (F9 FR-041).
export const wishlistReservationsResponseSchema = z.object({
  reservations: z.array(
    z.discriminatedUnion('state', [
      mineSchema,
      takenSchema,
      takenByMemberSchema,
      takenByGuestSchema,
    ]),
  ),
});
export type WishlistReservationsResponse = z.infer<typeof wishlistReservationsResponseSchema>;
export type NamedReservation = WishlistReservationsResponse['reservations'][number];

// G-2 · GET /public/wishlist/reserved: имён и состояний нет (FR-019).
export const reservedWishesResponseSchema = z.object({
  wishIds: z.array(z.uuid()),
});
export type ReservedWishesResponse = z.infer<typeof reservedWishesResponseSchema>;

// --- «Мои брони» и личная ссылка ---

const reservedAtSchema = z.iso.datetime({ precision: 3 });

// R-11: title — текущее название; адреса картинки нет (FR-040).
// У подаренной changed — всегда false (F9 R-11).
const availableViewSchema = sharedWishSchema
  .pick({ title: true, price: true, currency: true, store: true, url: true })
  .extend({
    status: z.literal('available'),
    changed: z.boolean(),
    ownerDisplayName: displayNameValueSchema,
    reservedAt: reservedAtSchema,
    gifted: z.boolean(),
  });

// R-11: title — на момент брони; текущих полей желания и changed нет (FR-043).
const closedViewSchema = z.object({
  status: z.enum(['unavailable', 'deleted']),
  title: sharedWishSchema.shape.title,
  ownerDisplayName: displayNameValueSchema,
  reservedAt: reservedAtSchema,
  gifted: z.boolean(),
});

// G-4 · GET /public/reservation: id, имени гостя и wishId нет.
export const reservationViewSchema = z.discriminatedUnion('status', [
  availableViewSchema,
  closedViewSchema,
]);
export type ReservationView = z.infer<typeof reservationViewSchema>;

// RS-2, RS-4 (F9): reservedAt по убыванию, при равенстве — id по убыванию.
export const myReservationsResponseSchema = z.object({
  reservations: z
    .array(
      z.discriminatedUnion('status', [
        availableViewSchema.extend({ id: z.uuid() }),
        closedViewSchema.extend({ id: z.uuid() }),
      ]),
    )
    .max(MY_RESERVATIONS_PAGE_SIZE),
  nextCursor: z.string().min(1).max(MY_RESERVATIONS_CURSOR_MAX).nullable(),
});
export type MyReservationsResponse = z.infer<typeof myReservationsResponseSchema>;
export type MyReservation = MyReservationsResponse['reservations'][number];
