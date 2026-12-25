import {
  feedCountResponseSchema,
  feedResponseSchema,
  type FeedEntry,
  type FeedResponse,
  type Me,
} from '@family-wishlist/shared';

import { jsonBody, requestsTo } from './page';
import {
  jsonResponse,
  makeMe,
  type FetchHandler,
  type FetchHandlers,
  type FetchMock,
} from './render';

// F14 · помощники тестов ленты (specs/009-updates-feed/contracts/api.md, FD-1…FD-3; research.md,
// R-14). Данные вымышленные (C14).

export const FEED_PATH = '/api/feed';
export const FEED_ROUTE = `GET ${FEED_PATH}`;
export const FEED_COUNT_PATH = '/api/feed/count';
export const FEED_COUNT_ROUTE = `GET ${FEED_COUNT_PATH}`;
export const FEED_VIEWED_PATH = '/api/feed/viewed';
export const FEED_VIEWED_ROUTE = `PUT ${FEED_VIEWED_PATH}`;

export type WishAddedEntry = Extract<FeedEntry, { type: 'wish_added' }>;
export type WishUpdatedEntry = Extract<FeedEntry, { type: 'wish_updated' }>;
export type WishRemovedEntry = Extract<FeedEntry, { type: 'wish_removed' }>;
export type WishlistOpenedEntry = Extract<FeedEntry, { type: 'wishlist_opened' }>;

// SR-3: А открыл вкладку, Б вошёл в другой вкладке того же браузера.
export const FIRST_ME: Me = makeMe({ role: 'member' });
export const SECOND_ME: Me = makeMe({
  user: { id: '00000000-0000-4000-8000-000000001431', email: 'boris@example.test' },
  profile: {
    id: '00000000-0000-4000-8000-000000001432',
    displayName: 'Борис',
    language: 'ru',
  },
  role: 'member',
});

export function makeAddedEntry(overrides: Partial<WishAddedEntry> = {}): WishAddedEntry {
  return {
    id: '00000000-0000-4000-8000-000000001401',
    type: 'wish_added',
    time: '2027-02-14T09:30:00.120Z',
    ownerDisplayName: 'Галина',
    wishlists: [{ id: '00000000-0000-4000-8000-000000001411', title: 'Книги' }],
    wishCount: 1,
    wishTitles: ['Атлас мира'],
    ...overrides,
  };
}

export function makeUpdatedEntry(overrides: Partial<WishUpdatedEntry> = {}): WishUpdatedEntry {
  return {
    id: '00000000-0000-4000-8000-000000001402',
    type: 'wish_updated',
    time: '2027-02-13T18:05:00.000Z',
    ownerDisplayName: 'Борис',
    wishlists: [{ id: '00000000-0000-4000-8000-000000001412', title: 'На Новый год' }],
    wishTitle: 'Настольная игра',
    changedFields: ['url', 'price'],
    ...overrides,
  };
}

export function makeRemovedEntry(overrides: Partial<WishRemovedEntry> = {}): WishRemovedEntry {
  return {
    id: '00000000-0000-4000-8000-000000001403',
    type: 'wish_removed',
    time: '2027-02-12T07:00:00.000Z',
    ownerDisplayName: 'Виктор',
    wishlists: [{ id: '00000000-0000-4000-8000-000000001413', title: 'Для дачи' }],
    wishTitle: 'Гамак',
    ...overrides,
  };
}

// `id` записи равен `id` вишлиста (contracts/api.md, «Уточнения»).
export function makeOpenedEntry(overrides: Partial<WishlistOpenedEntry> = {}): WishlistOpenedEntry {
  return {
    id: '00000000-0000-4000-8000-000000001414',
    type: 'wishlist_opened',
    time: '2027-02-11T12:15:00.000Z',
    ownerDisplayName: 'Дарья',
    wishlists: [{ id: '00000000-0000-4000-8000-000000001414', title: 'Для кухни' }],
    ...overrides,
  };
}

// Фикстура проходит схему контракта. `asOf` на следующих страницах — `null`: передаётся явно.
export function feedResponse(
  entries: FeedEntry[] = [],
  overrides: Partial<Omit<FeedResponse, 'entries'>> = {},
): FeedResponse {
  return feedResponseSchema.parse({
    entries,
    nextCursor: null,
    asOf: '2027-02-14T10:00:00.004Z',
    viewedAt: '2027-02-14T09:59:00.000Z',
    ...overrides,
  });
}

// FD-2. Заглушка нужна каждому тесту, где рендерится `Layout`.
export function feedCountHandler(count = 0): FetchHandler {
  return () => jsonResponse(200, feedCountResponseSchema.parse({ count }));
}

// Успех FD-3 — `204` без тела.
export function viewedResponse(): Response {
  return new Response(null, { status: 204 });
}

// Тела отправленных FD-3 по порядку.
export function viewedBodies(fetchMock: FetchMock): Record<string, unknown>[] {
  return requestsTo(fetchMock, 'PUT', FEED_VIEWED_PATH).map(jsonBody);
}

// Роуты FD-1…FD-3. По умолчанию новых записей нет, FD-3 успешен.
export function feedHandlers(
  feed: FetchHandler = () => jsonResponse(200, feedResponse()),
): FetchHandlers {
  return {
    [FEED_ROUTE]: feed,
    [FEED_COUNT_ROUTE]: feedCountHandler(),
    [FEED_VIEWED_ROUTE]: viewedResponse,
  };
}
