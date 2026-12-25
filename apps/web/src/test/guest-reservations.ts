import {
  reservationViewSchema,
  reservedWishesResponseSchema,
  type ReservationView,
} from '@family-wishlist/shared';
import { expect } from 'vitest';

import type { SentRequest } from './page';
import { errorResponse, jsonResponse, type FetchHandler } from './render';

// F6 · помощники тестов гостевой брони (specs/010-reservations/contracts/api.md, G-2…G-5;
// research.md, R-3, R-12). Пути, ключ хранилища и формат записи — литералы документов, не импорт из
// продукта: расхождение роняет тест. Данные вымышленные (C14).

export const RESERVED_PATH = '/api/public/wishlist/reserved';
export const RESERVED_ROUTE = `GET ${RESERVED_PATH}`;
export const GUEST_RESERVE_PATH = '/api/public/reservations';
export const GUEST_RESERVE_ROUTE = `POST ${GUEST_RESERVE_PATH}`;
export const GUEST_RESERVATION_PATH = '/api/public/reservation';
export const GUEST_RESERVATION_ROUTE = `GET ${GUEST_RESERVATION_PATH}`;
export const GUEST_CANCEL_ROUTE = `DELETE ${GUEST_RESERVATION_PATH}`;

export const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;
export const STORAGE_KEY = 'family-wishlist.guest-reservations';

// Запись R-12; `sentAt` — `Date.now()` отправки G-3, миллисекунды.
export interface StoredRecord {
  token: string;
  sentAt: number;
  confirmed: boolean;
}

// Токены формата R-3: 43 символа base64url.
export const OWN_TOKEN = 'fake-reservation-token-AAAAAAAAAAAAAAAAAAAA';
export const SECOND_OWN_TOKEN = 'fake-reservation-token-BBBBBBBBBBBBBBBBBBBB';

export const MINUTE = 60_000;

export function record(overrides: Partial<StoredRecord> = {}): StoredRecord {
  return { token: OWN_TOKEN, sentAt: Date.now() - 60 * MINUTE, confirmed: true, ...overrides };
}

export function seedRecords(records: Record<string, StoredRecord>): void {
  for (const { token } of Object.values(records)) expect(token).toMatch(TOKEN_FORMAT);
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
}

export function storedRecords(): Record<string, StoredRecord> {
  return JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<
    string,
    StoredRecord
  >;
}

export function bearerOf(request: SentRequest | undefined): string | null {
  expect(request, 'запрос не отправлен').toBeDefined();
  return new Headers(request?.init.headers).get('Authorization');
}

export function reservedResponse(...wishIds: string[]): Response {
  return jsonResponse(200, reservedWishesResponseSchema.parse({ wishIds }));
}

// `available`, без пометки; поля вне схемы — ошибка фикстуры.
export function availableView(
  overrides: Partial<Extract<ReservationView, { status: 'available' }>> = {},
): ReservationView {
  return reservationViewSchema.parse({
    status: 'available',
    changed: false,
    title: 'Чайник',
    price: '1234.50',
    currency: 'RUB',
    store: 'Посудная лавка',
    url: 'https://shop.example.test/item/7',
    ownerDisplayName: 'Галина',
    reservedAt: '2027-03-14T09:26:00.000Z',
    // F9: обязательное поле обоих вариантов (specs/011-gift-history/contracts/api.md).
    gifted: false,
    ...overrides,
  });
}

export function closedView(
  status: 'unavailable' | 'deleted',
  title = 'Чайник на момент брони',
): ReservationView {
  return reservationViewSchema.parse({
    status,
    title,
    ownerDisplayName: 'Галина',
    reservedAt: '2027-03-14T09:26:00.000Z',
    gifted: false,
  });
}

// G-4 подаренной брони: всегда `unavailable`, у удалённого желания тоже (F9 R-11, S-3).
export function giftedGuestView(title = 'Чайник на момент брони'): ReservationView {
  return { ...closedView('unavailable', title), gifted: true };
}

export function viewResponse(view: ReservationView = availableView()): Response {
  return jsonResponse(200, view);
}

// G-4 различает брони только по токену. Неизвестный токен — `404`, как у сервера.
export function guestReservationHandler(
  views: Record<string, () => Response | Promise<Response>>,
): FetchHandler {
  return (init) => {
    const token = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '') ?? '';
    return views[token]?.() ?? errorResponse(404, 'NOT_FOUND');
  };
}

// Значения нет ни в одном атрибуте документа, в том числе `value` (R-14). Свойство `value` поля
// допустимо: в разметку оно не попадает.
export function expectNotInAttributes(value: string): void {
  const found = Array.from(document.querySelectorAll('*')).flatMap((element) =>
    Array.from(element.attributes)
      .filter((attribute) => attribute.value.includes(value))
      .map((attribute) => `<${element.tagName.toLowerCase()} ${attribute.name}>`),
  );
  expect(found, 'значение в атрибутах').toEqual([]);
}

// Дата брони, как её форматирует `DateTime`, с обычными пробелами.
export function dateTimeText(locale: string, value: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' })
    .format(new Date(value))
    .replace(/[\u00A0\u202F]/g, ' ');
}
