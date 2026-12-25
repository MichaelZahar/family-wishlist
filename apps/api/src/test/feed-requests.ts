import type { FeedEntry, FeedResponse, WishInput } from '@family-wishlist/shared';
import { feedCountResponseSchema, feedResponseSchema } from '@family-wishlist/shared';
import { asc, eq, sql } from 'drizzle-orm';
import { expect } from 'vitest';

import { feedEntry, feedMark } from '../db/schema/index.js';
import type { TestApp } from './app.js';
import type { TestFeedEntry, TestWish } from './factories.js';
import { send, type SendOptions } from './family-requests.js';
import type { TestResponse } from './http.js';

// Запросы тестов ленты F14 (specs/009-updates-feed/contracts/api.md): FD-1…FD-3 и роуты, которые пишут
// ленту, — W-4, W-5, L-7, L-8, L-12, L-13, а также L-5. Данные вымышленные (C14).

export const DAY_MS = 24 * 60 * 60 * 1000;
export const HOUR_MS = 60 * 60 * 1000;

// Адрес, `Origin` и выбранный профиль запроса; cookie — отдельный аргумент.
export type FeedRequestOptions = Omit<SendOptions, 'cookie'>;

// Открытие доступа старше срока ленты (90 дней): записи «вам открыли вишлист» US4 в тест не попадают
// (specs/009-updates-feed/tasks.md, «Правила выполнения»).
export function longAgo(): Date {
  return new Date(Date.now() - 100 * DAY_MS);
}

// FD-1 `GET /api/feed`.
export function requestFeed(
  ctx: TestApp,
  cookie: string,
  cursor?: string,
  options: FeedRequestOptions = {},
): Promise<TestResponse> {
  const query = cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`;
  return send(ctx, 'GET', `/api/feed${query}`, undefined, { origin: null, ...options, cookie });
}

// Страница FD-1: ответ, отличный от 200, или тело не по контракту — падение теста.
export async function feedPage(
  ctx: TestApp,
  cookie: string,
  cursor?: string,
): Promise<FeedResponse> {
  const response = await requestFeed(ctx, cookie, cursor);
  expect(response.statusCode, 'GET /api/feed').toBe(200);

  return feedResponseSchema.parse(response.json<unknown>());
}

export async function feedEntries(ctx: TestApp, cookie: string): Promise<FeedEntry[]> {
  return (await feedPage(ctx, cookie)).entries;
}

// Все страницы FD-1: записи, новые первыми, и `viewedAt` первой страницы.
export async function wholeFeed(
  ctx: TestApp,
  cookie: string,
): Promise<{ entries: FeedEntry[]; viewedAt: string | null }> {
  const first = await feedPage(ctx, cookie);
  const entries = [...first.entries];
  for (let cursor = first.nextCursor; cursor !== null;) {
    const next = await feedPage(ctx, cookie, cursor);
    entries.push(...next.entries);
    cursor = next.nextCursor;
  }

  return { entries, viewedAt: first.viewedAt };
}

// Новые записи по FD-1: `time > viewedAt`; отметки нет — все (FR-026).
export async function newEntries(ctx: TestApp, cookie: string): Promise<FeedEntry[]> {
  const { entries, viewedAt } = await wholeFeed(ctx, cookie);

  return entries.filter(({ time }) => viewedAt === null || new Date(time) > new Date(viewedAt));
}

// FD-2 `GET /api/feed/count`.
export function requestCount(
  ctx: TestApp,
  cookie: string,
  options: FeedRequestOptions = {},
): Promise<TestResponse> {
  return send(ctx, 'GET', '/api/feed/count', undefined, { origin: null, ...options, cookie });
}

// Число FD-2: ответ, отличный от 200, или тело не по контракту — падение теста.
export async function feedCount(ctx: TestApp, cookie: string): Promise<number> {
  const response = await requestCount(ctx, cookie);
  expect(response.statusCode, 'GET /api/feed/count').toBe(200);

  return feedCountResponseSchema.parse(response.json<unknown>()).count;
}

// FD-3 `PUT /api/feed/viewed`; тело — как есть.
export function markViewed(
  ctx: TestApp,
  cookie: string,
  payload: unknown,
  options: FeedRequestOptions = {},
): Promise<TestResponse> {
  return send(ctx, 'PUT', '/api/feed/viewed', payload, { ...options, cookie });
}

// «Открыть ленту», как web: FD-1, затем FD-3 с `asOf` первой страницы (R-14). Возвращает страницу.
export async function openFeed(ctx: TestApp, cookie: string): Promise<FeedResponse> {
  const page = await feedPage(ctx, cookie);
  await expectStatus(markViewed(ctx, cookie, { asOf: page.asOf }), 204);

  return page;
}

// Отметка просмотра в БД; `null` — её нет.
export async function markOf(ctx: TestApp, profileId: string): Promise<Date | null> {
  const [mark] = await ctx.db
    .select({ viewedAt: feedMark.viewedAt })
    .from(feedMark)
    .where(eq(feedMark.recipientProfileId, profileId));

  return mark?.viewedAt ?? null;
}

// Тело W-4 с текущими полями желания: отличие от строки БД — только `changes`.
export function wishBody(
  wish: TestWish,
  changes: Partial<Record<keyof WishInput, unknown>> = {},
): Record<string, unknown> {
  const { title, description, url, price, currency, imageUrl, store, parseStatus } = wish;
  return { title, description, url, price, currency, imageUrl, store, parseStatus, ...changes };
}

// W-4 `PUT /api/wishes/:wishId`.
export function updateWish(
  ctx: TestApp,
  cookie: string,
  wish: TestWish,
  changes: Partial<Record<keyof WishInput, unknown>>,
  options: FeedRequestOptions = {},
): Promise<TestResponse> {
  return send(ctx, 'PUT', `/api/wishes/${wish.id}`, wishBody(wish, changes), {
    ...options,
    cookie,
  });
}

// W-5 `DELETE /api/wishes/:wishId`.
export function deleteWish(
  ctx: TestApp,
  cookie: string,
  wishId: string,
  options: FeedRequestOptions = {},
): Promise<TestResponse> {
  return send(ctx, 'DELETE', `/api/wishes/${wishId}`, undefined, { ...options, cookie });
}

// L-7 `POST /api/wishlists/:wishlistId/wishes`.
export function addWishes(
  ctx: TestApp,
  cookie: string,
  wishlistId: string,
  wishIds: string[],
  options: FeedRequestOptions = {},
): Promise<TestResponse> {
  return send(
    ctx,
    'POST',
    `/api/wishlists/${wishlistId}/wishes`,
    { wishIds },
    { ...options, cookie },
  );
}

// L-8 `DELETE /api/wishlists/:wishlistId/wishes/:wishId`.
export function excludeWish(
  ctx: TestApp,
  cookie: string,
  wishlistId: string,
  wishId: string,
  options: FeedRequestOptions = {},
): Promise<TestResponse> {
  return send(ctx, 'DELETE', `/api/wishlists/${wishlistId}/wishes/${wishId}`, undefined, {
    ...options,
    cookie,
  });
}

// L-5 `DELETE /api/wishlists/:wishlistId`.
export function deleteWishlist(
  ctx: TestApp,
  cookie: string,
  wishlistId: string,
  options: FeedRequestOptions = {},
): Promise<TestResponse> {
  return send(ctx, 'DELETE', `/api/wishlists/${wishlistId}`, undefined, { ...options, cookie });
}

// L-12 `POST /api/wishlists/:wishlistId/shares`.
export function openTo(
  ctx: TestApp,
  cookie: string,
  wishlistId: string,
  profileIds: string[],
  options: FeedRequestOptions = {},
): Promise<TestResponse> {
  return send(
    ctx,
    'POST',
    `/api/wishlists/${wishlistId}/shares`,
    { profileIds },
    { ...options, cookie },
  );
}

// L-13 `DELETE /api/wishlists/:wishlistId/shares/:profileId`.
export function closeTo(
  ctx: TestApp,
  cookie: string,
  wishlistId: string,
  profileId: string,
  options: FeedRequestOptions = {},
): Promise<TestResponse> {
  return send(ctx, 'DELETE', `/api/wishlists/${wishlistId}/shares/${profileId}`, undefined, {
    ...options,
    cookie,
  });
}

// Успех роута с проверкой статуса: подготовка сценария не должна молча провалиться.
export async function expectStatus(
  pending: Promise<TestResponse>,
  status: number,
): Promise<TestResponse> {
  const response = await pending;
  expect(response.statusCode, response.body).toBe(status);

  return response;
}

// Строки `feed_entry`; с `profileId` — только этого получателя.
export async function feedRows(ctx: TestApp, profileId?: string): Promise<TestFeedEntry[]> {
  return ctx.db
    .select()
    .from(feedEntry)
    .where(profileId === undefined ? undefined : eq(feedEntry.recipientProfileId, profileId))
    .orderBy(asc(feedEntry.type), asc(feedEntry.wishlistId), asc(feedEntry.occurredAt));
}

// Время БД: часы процесса тестов могут от него отличаться.
export async function databaseNow(ctx: TestApp): Promise<Date> {
  const { rows } = await ctx.db.execute<{ ms: number }>(
    sql`SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms`,
  );

  return new Date(rows[0]!.ms);
}
