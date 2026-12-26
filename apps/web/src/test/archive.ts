import {
  archivedWishlistsResponseSchema,
  wishlistSchema,
  type ArchivedWishlistsResponse,
  type Wishlist,
} from '@family-wishlist/shared';

import { eventDateText, text, type Language } from './page';
import { jsonResponse } from './render';

// F9 · помощники тестов архива владельца (specs/011-gift-history/contracts/api.md, L-17, «Страницы
// web»). Данные вымышленные (C14).

export const ARCHIVE_PATH = '/api/wishlists/archive';
export const ARCHIVE_ROUTE = `GET ${ARCHIVE_PATH}`;

// SH-4 — архив получателя.
export const SHARED_ARCHIVE_PATH = '/api/shared-wishlists/archive';
export const SHARED_ARCHIVE_ROUTE = `GET ${SHARED_ARCHIVE_PATH}`;

export const ARCHIVE_EVENT = { eventTitle: 'Юбилей', eventDate: '2027-03-15' };

// Архивный вишлист: события и дня архива нет, есть снимок события (FR-009).
export function archivedWishlist(id: string, overrides: Partial<Wishlist> = {}): Wishlist {
  return wishlistSchema.parse({
    id,
    title: 'На день рождения',
    event: null,
    createdAt: '2026-12-05T10:00:00.000Z',
    isOpen: false,
    archivesOn: null,
    archive: ARCHIVE_EVENT,
    ...overrides,
  });
}

export function archiveResponse(wishlists: Wishlist[], nextCursor: string | null = null): Response {
  const body: ArchivedWishlistsResponse = archivedWishlistsResponseSchema.parse({
    wishlists,
    nextCursor,
  });
  return jsonResponse(200, body);
}

// «Уйдёт в архив …»: полная дата по локали (FR-006, N-UX-05).
export function archivesOnText(language: Language, date: string): string {
  return text(language, 'history.archive.on').replace(
    '{{date}}',
    eventDateText(language, date, false),
  );
}

// Начало строки «Уйдёт в архив …» — для проверки, что её нет.
export function archivesOnPrefix(language: Language): string {
  return text(language, 'history.archive.on').replace('{{date}}', '').trim();
}
