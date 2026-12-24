import { z } from 'zod';

import { displayNameValueSchema } from '../auth/schemas.js';
import { wishSchema, type WishInput } from '../wishes/schemas.js';
import { wishlistSchema } from '../wishlists/schemas.js';

// Контракт F14: specs/009-updates-feed/contracts/api.md, «Типы» и «Схемы `packages/shared`».
// Схемы ответа — без преобразований: сериализатор вызывает encode и отбрасывает поля вне схемы
// (F2 R-13). Данных о бронях, других получателях, ссылке и управляющем, идентификаторов желания
// и владельца нет (C13, FR-008, FR-016…FR-018).

// FD-1: записей на странице (N-PERF-04).
export const FEED_PAGE_SIZE = 50;

// Формат курсора проверяет API, как у SH-1.
const FEED_CURSOR_MAX = 128;

// FR-003: поля желания, о смене которых сообщает лента; порядок — порядок показа.
export const WISH_FIELDS = [
  'title',
  'description',
  'url',
  'price',
  'currency',
  'imageUrl',
  'store',
] as const satisfies readonly (keyof WishInput)[];
export const wishFieldSchema = z.enum(WISH_FIELDS);
export type WishField = z.infer<typeof wishFieldSchema>;

// --- Запросы ---

// FD-1 · GET /feed.
export const feedQuerySchema = z.object({
  cursor: z.string().min(1).max(FEED_CURSOR_MAX).optional(),
});
export type FeedQuery = z.infer<typeof feedQuerySchema>;

// FD-3 · PUT /feed/viewed: формат Date.toISOString(), год 0001…9999 — год 0000 отклоняет Postgres.
// `abort`: при ошибке формата год не проверяется — одна ошибка на поле.
export const feedViewedInputSchema = z.object({
  asOf: z.iso.datetime({ precision: 3, abort: true }).superRefine((value, ctx) => {
    if (value.startsWith('0000')) {
      ctx.addIssue({ code: 'invalid_format', format: 'datetime', input: value });
    }
  }),
});
export type FeedViewedInput = z.infer<typeof feedViewedInputSchema>;

// --- Ответы ---

const feedTimeSchema = z.iso.datetime({ precision: 3 });

export const feedWishlistSchema = wishlistSchema.pick({ id: true, title: true });
export type FeedWishlist = z.infer<typeof feedWishlistSchema>;

// wishlists — открытые последними первыми.
const feedEntryBaseSchema = z.object({
  id: z.uuid(),
  time: feedTimeSchema,
  ownerDisplayName: displayNameValueSchema,
  wishlists: z.array(feedWishlistSchema).min(1),
});

// «Открыт вишлист» и «добавлено» — всегда об одном вишлисте.
const singleWishlistSchema = z.array(feedWishlistSchema).length(1);

export const feedEntrySchema = z.discriminatedUnion('type', [
  feedEntryBaseSchema.extend({
    type: z.literal('wishlist_opened'),
    wishlists: singleWishlistSchema,
  }),
  // wishTitles — первые три в порядке вишлиста; wishCount — все желания записи (FR-036).
  feedEntryBaseSchema.extend({
    type: z.literal('wish_added'),
    wishlists: singleWishlistSchema,
    wishCount: z.number().int().min(1),
    wishTitles: z.array(wishSchema.shape.title).min(1).max(3),
  }),
  // changedFields — в порядке WISH_FIELDS; порядок задаёт API.
  feedEntryBaseSchema.extend({
    type: z.literal('wish_updated'),
    wishTitle: wishSchema.shape.title,
    changedFields: z.array(wishFieldSchema).min(1),
  }),
  feedEntryBaseSchema.extend({
    type: z.literal('wish_removed'),
    wishTitle: wishSchema.shape.title,
  }),
]);
export type FeedEntry = z.infer<typeof feedEntrySchema>;

// FD-1: time по убыванию, при равенстве id по убыванию. asOf — null на следующих страницах;
// viewedAt — отметка до этого открытия, null — ленту не открывали.
export const feedResponseSchema = z.object({
  entries: z.array(feedEntrySchema).max(FEED_PAGE_SIZE),
  nextCursor: z.string().min(1).max(FEED_CURSOR_MAX).nullable(),
  asOf: feedTimeSchema.nullable(),
  viewedAt: feedTimeSchema.nullable(),
});
export type FeedResponse = z.infer<typeof feedResponseSchema>;

// FD-2 · GET /feed/count.
export const feedCountResponseSchema = z.object({
  count: z.number().int().min(0),
});
export type FeedCountResponse = z.infer<typeof feedCountResponseSchema>;
