import {
  sharedReservationsResponseSchema,
  type SharedReservation,
  type SharedReservationsResponse,
} from '@family-wishlist/shared';

import { jsonResponse, type FetchHandler } from './render';

// F6 · помощники тестов броней (specs/010-reservations/contracts/api.md, SH-3, RS-1, RS-3).
// Заглушка SH-3 нужна каждому тесту, где рендерится `SharedWishlistPage`. Данные вымышленные (C14).

// SH-3 — состояния желаний открытого вишлиста.
export function sharedReservationsPath(wishlistId: string): string {
  return `/api/shared-wishlists/${wishlistId}/reservations`;
}

export function sharedReservationsRoute(wishlistId: string): string {
  return `GET ${sharedReservationsPath(wishlistId)}`;
}

// L-16 — состояния желаний вишлиста детского профиля, с именами (US5).
export function wishlistReservationsPath(wishlistId: string): string {
  return `/api/wishlists/${wishlistId}/reservations`;
}

export function wishlistReservationsRoute(wishlistId: string): string {
  return `GET ${wishlistReservationsPath(wishlistId)}`;
}

// RS-1 — бронь.
export const RESERVE_PATH = '/api/reservations';
export const RESERVE_ROUTE = `POST ${RESERVE_PATH}`;

// RS-3 — отмена брони.
export function cancelPath(reservationId: string): string {
  return `${RESERVE_PATH}/${reservationId}`;
}

export function cancelRoute(reservationId: string): string {
  return `DELETE ${cancelPath(reservationId)}`;
}

// RS-4 — «Подаренные» (F9). Нужна каждому тесту, где рендерится `MyReservationsPage`.
export const GIFTED_PATH = `${RESERVE_PATH}/gifted`;
export const GIFTED_ROUTE = `GET ${GIFTED_PATH}`;

// Успех RS-1 и RS-3 — `204` без тела.
export function noContentResponse(): Response {
  return new Response(null, { status: 204 });
}

// F9: `gifted` — обязательное поле каждого варианта (specs/011-gift-history/contracts/api.md).
export const RESERVATION_ID = '00000000-0000-4000-8000-000000000e01';

export function mine(wishId: string, reservationId = RESERVATION_ID): SharedReservation {
  return { wishId, state: 'mine', reservationId, gifted: false };
}

export function taken(wishId: string): SharedReservation {
  return { wishId, state: 'taken', gifted: false };
}

// Состояния с именем: SH-3 у admin, L-16 у управляющего (R-6).
export function takenByMember(wishId: string, reserverName: string): SharedReservation {
  return { wishId, state: 'takenByMember', reserverName, gifted: false };
}

export const GUEST_RESERVATION_ID = '00000000-0000-4000-8000-000000000e02';

export function takenByGuest(
  wishId: string,
  reserverName: string,
  reservationId = GUEST_RESERVATION_ID,
): SharedReservation {
  return { wishId, state: 'takenByGuest', reserverName, reservationId, gifted: false };
}

// Та же бронь после архива вишлиста (F9 FR-017).
export function gifted(reservation: SharedReservation): SharedReservation {
  return { ...reservation, gifted: true };
}

// Фикстура проходит схему контракта: иначе тест проверял бы ошибку разбора.
export function reservationsBody(...reservations: SharedReservation[]): SharedReservationsResponse {
  return sharedReservationsResponseSchema.parse({ reservations });
}

export function reservationsResponse(...reservations: SharedReservation[]): Response {
  return jsonResponse(200, reservationsBody(...reservations));
}

// Без аргументов — все желания свободны.
export function reservationsHandler(...reservations: SharedReservation[]): FetchHandler {
  return () => reservationsResponse(...reservations);
}
