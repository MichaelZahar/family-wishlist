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

// Успех RS-1 и RS-3 — `204` без тела.
export function noContentResponse(): Response {
  return new Response(null, { status: 204 });
}

export const RESERVATION_ID = '00000000-0000-4000-8000-000000000e01';

export function mine(wishId: string, reservationId = RESERVATION_ID): SharedReservation {
  return { wishId, state: 'mine', reservationId };
}

export function taken(wishId: string): SharedReservation {
  return { wishId, state: 'taken' };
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
