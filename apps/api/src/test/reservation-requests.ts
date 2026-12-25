import {
  SELECTED_PROFILE_HEADER,
  sharedReservationsResponseSchema,
  wishlistReservationsResponseSchema,
  type NamedReservation,
  type SharedReservation,
  type SharedReservationsResponse,
  type WishlistReservationsResponse,
} from '@family-wishlist/shared';
import { asc } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import { expect } from 'vitest';

import { reservation } from '../db/schema/index.js';
import type { TestApp } from './app.js';
import {
  addToWishlist,
  createWish,
  createWishlist,
  shareWishlist,
  type TestFamily,
  type TestReservation,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from './factories.js';
import { nextIp, type SendOptions } from './family-requests.js';
import { expectEnvelope, type TestResponse } from './http.js';

// Запросы и данные тестов броней F6 (specs/010-reservations/contracts/api.md, SH-3, L-16, RS-1…RS-3).
// Данные вымышленные (C14).

// `profileId` — значение заголовка `X-Profile-Id`: L-16 его читает, SH-3 и RS-1…RS-3 игнорируют
// (✅ Q-68).
export type ReservationRequestOptions = SendOptions & { profileId?: string };

function request(
  ctx: TestApp,
  method: NonNullable<InjectOptions['method']>,
  url: string,
  payload: unknown,
  { cookie, origin, ip, profileId }: ReservationRequestOptions,
): Promise<TestResponse> {
  const headers: Record<string, string> = {};

  if (origin !== null) headers.origin = origin ?? ctx.config.appUrl;
  if (cookie) headers.cookie = cookie;
  if (profileId !== undefined) headers[SELECTED_PROFILE_HEADER] = profileId;

  return ctx.app.inject({
    method,
    url,
    headers,
    remoteAddress: ip ?? nextIp(),
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
}

// RS-1 с произвольным телом.
export function postReservation(
  ctx: TestApp,
  payload: unknown,
  options: ReservationRequestOptions = {},
): Promise<TestResponse> {
  return request(ctx, 'POST', '/api/reservations', payload, options);
}

// RS-1 `POST /api/reservations`.
export function reserve(
  ctx: TestApp,
  wishId: string,
  options: ReservationRequestOptions = {},
): Promise<TestResponse> {
  return postReservation(ctx, { wishId }, options);
}

// RS-3 `DELETE /api/reservations/:reservationId`; `reservationId` — уже сегмент URL.
export function cancelReservation(
  ctx: TestApp,
  reservationId: string,
  options: ReservationRequestOptions = {},
): Promise<TestResponse> {
  return request(ctx, 'DELETE', `/api/reservations/${reservationId}`, undefined, options);
}

// RS-2 `GET /api/reservations`.
export function getMyReservations(
  ctx: TestApp,
  options: ReservationRequestOptions & { cursor?: string } = {},
): Promise<TestResponse> {
  const { cursor, ...rest } = options;
  const query = cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`;

  return request(ctx, 'GET', `/api/reservations${query}`, undefined, rest);
}

export const GIFTED_RESERVATIONS_URL = '/api/reservations/gifted';

// RS-4 `GET /api/reservations/gifted` (F9).
export function getGiftedReservations(
  ctx: TestApp,
  options: ReservationRequestOptions & { cursor?: string } = {},
): Promise<TestResponse> {
  const { cursor, ...rest } = options;
  const query = cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`;

  return request(ctx, 'GET', `${GIFTED_RESERVATIONS_URL}${query}`, undefined, rest);
}

export function sharedReservationsUrl(wishlistId: string): string {
  return `/api/shared-wishlists/${wishlistId}/reservations`;
}

// SH-3 `GET /api/shared-wishlists/:wishlistId/reservations`; `wishlistId` — уже сегмент URL.
export function getSharedReservations(
  ctx: TestApp,
  wishlistId: string,
  options: ReservationRequestOptions = {},
): Promise<TestResponse> {
  return request(ctx, 'GET', sharedReservationsUrl(wishlistId), undefined, options);
}

// Успешный ответ SH-3. Порядок контрактом не определён: сортировка — по `wishId`. Значения — как в
// ответе, без разбора схемой: лишний ключ остаётся виден тесту.
export function reservationsOf(response: TestResponse): SharedReservation[] {
  expect(response.statusCode, response.body).toBe(200);
  const body = response.json<SharedReservationsResponse>();

  expect(Object.keys(body)).toEqual(['reservations']);
  expect(sharedReservationsResponseSchema.safeParse(body).success).toBe(true);

  return byWishId(body.reservations);
}

export function wishlistReservationsUrl(wishlistId: string): string {
  return `/api/wishlists/${wishlistId}/reservations`;
}

// L-16 `GET /api/wishlists/:wishlistId/reservations`; `wishlistId` — уже сегмент URL.
export function getWishlistReservations(
  ctx: TestApp,
  wishlistId: string,
  options: ReservationRequestOptions = {},
): Promise<TestResponse> {
  return request(ctx, 'GET', wishlistReservationsUrl(wishlistId), undefined, options);
}

// Успешный ответ L-16: как `reservationsOf`, схема — без `taken`.
export function wishlistReservationsOf(response: TestResponse): NamedReservation[] {
  expect(response.statusCode, response.body).toBe(200);
  const body = response.json<WishlistReservationsResponse>();

  expect(Object.keys(body)).toEqual(['reservations']);
  expect(wishlistReservationsResponseSchema.safeParse(body).success).toBe(true);

  return byWishId(body.reservations);
}

export function byWishId<T extends { wishId: string }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => (a.wishId < b.wishId ? -1 : a.wishId > b.wishId ? 1 : 0));
}

// SH-3 получателя: ответ, отличный от 200, — падение теста.
export async function reservationsFor(
  ctx: TestApp,
  wishlistId: string,
  cookie: string,
): Promise<SharedReservation[]> {
  return reservationsOf(await getSharedReservations(ctx, wishlistId, { cookie }));
}

export async function reservationRows(ctx: TestApp): Promise<TestReservation[]> {
  return ctx.db.select().from(reservation).orderBy(asc(reservation.wishId));
}

// Успех RS-1 и RS-3: `204` без тела.
export function expectNoContent(response: TestResponse): void {
  expect(response.statusCode, response.body).toBe(204);
  expect(response.body).toBe('');
}

// Отказ с точным телом: ничего, кроме кода (FR-004, FR-010).
export function expectRefusal(
  response: TestResponse,
  status: 401 | 403 | 404 | 409,
  code:
    'UNAUTHENTICATED' | 'FORBIDDEN' | 'ORIGIN_NOT_ALLOWED' | 'NOT_FOUND' | 'WISH_ALREADY_RESERVED',
): void {
  expectEnvelope(response, status, code);
  expect(response.json<unknown>()).toEqual({ error: { code, message: code } });
}

export type OpenedWish = { list: TestWishlist; wish: TestWish };

// Вишлист профиля с одним желанием, открытый `recipients`.
export async function createOpenedWish(
  ctx: TestApp,
  opts: {
    family: TestFamily;
    profileId: string;
    recipients: readonly Pick<TestUser, 'profileId'>[];
    title?: string;
  },
): Promise<OpenedWish> {
  const { family, profileId, recipients, title } = opts;
  const wish = await createWish(ctx, { family, profileId, ...(title ? { title } : {}) });
  const list = await createWishlist(ctx, { family, profileId });

  await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
  for (const recipient of recipients) {
    await shareWishlist(ctx, {
      family,
      wishlistId: list.id,
      profileId: recipient.profileId,
    });
  }

  return { list, wish };
}
