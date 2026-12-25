import { z } from 'zod';

import { eventInputSchema, eventSchema } from '../events/schemas.js';
import { WISH_POOL_PAGE_SIZE, wishSchema, wishTitleSchema } from '../wishes/schemas.js';

// Контракт F4: specs/003-wishlists/contracts/api.md, «Типы» и «Схемы `packages/shared`».

// D-15: вишлистов в профиле не больше 50 (R-7).
export const WISHLIST_LIMIT = 50;

// L-6: желаний на странице вишлиста (R-5).
export const WISHLIST_WISHES_PAGE_SIZE = 50;

// L-7: желаний в одном запросе — размер страницы пула для выбора (R-6).
const ADD_WISHES_MAX = 50;

// R-5: курсор L-6 — base64url номера позиции, ≤ 32 символов.
const WISHLIST_WISHES_CURSOR_MAX = 32;

// L-17: архивных вишлистов на странице (F9, contracts/api.md, «Новые роуты»).
export const ARCHIVED_WISHLISTS_PAGE_SIZE = 50;

// L-17: курсор — формат W-1 F2, ≤ 128 символов (F9 R-11).
const ARCHIVED_WISHLISTS_CURSOR_MAX = 128;

// --- Поля WishlistInput ---

// FR-005: правила названия желания F2 — обрезка, 1…200, без управляющих символов ASCII.
export const wishlistTitleSchema = wishTitleSchema;

// --- Тела запросов ---

// L-2 · POST /wishlists, L-4 · PUT /wishlists/:wishlistId (R-10).
// eventId: null или отсутствие — «без события»; newEvent создаётся в той же транзакции.
// eventId и newEvent вместе — ошибка на newEvent. Поля вне схемы отбрасываются.
export const wishlistInputSchema = z
  .object({
    title: wishlistTitleSchema,
    eventId: z.uuid().nullish(),
    newEvent: eventInputSchema.optional(),
  })
  .superRefine(({ eventId, newEvent }, ctx) => {
    if (eventId != null && newEvent !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['newEvent'],
        message: 'eventId and newEvent are mutually exclusive',
      });
    }
  });
// Входной тип — тело запроса; результат разбора — z.output<typeof wishlistInputSchema>.
export type WishlistInput = z.input<typeof wishlistInputSchema>;

// L-7 · POST /wishlists/:wishlistId/wishes: 1…50 UUID; повтор — одно желание (R-6).
export const addWishesInputSchema = z.object({
  wishIds: z.array(z.uuid()).min(1).max(ADD_WISHES_MAX),
});
export type AddWishesInput = z.infer<typeof addWishesInputSchema>;

// L-6: содержимое курсора проверяет API (`apps/api/src/modules/wishlists/cursor.ts`).
export const wishlistWishesQuerySchema = z.object({
  cursor: z.string().min(1).max(WISHLIST_WISHES_CURSOR_MAX).optional(),
});
export type WishlistWishesQuery = z.infer<typeof wishlistWishesQuerySchema>;

// L-17 · GET /wishlists/archive. Содержимое курсора проверяет API.
export const archivedWishlistsQuerySchema = z.object({
  cursor: z.string().min(1).max(ARCHIVED_WISHLISTS_CURSOR_MAX).optional(),
});
export type ArchivedWishlistsQuery = z.infer<typeof archivedWishlistsQuerySchema>;

// --- Ответы ---

// Снимок события архивного вишлиста: название и дата наступления (F9 FR-009, D-44).
export const wishlistArchiveSchema = z.object({
  eventTitle: eventSchema.shape.title,
  eventDate: z.iso.date(),
});
export type WishlistArchive = z.infer<typeof wishlistArchiveSchema>;

// L-1…L-4, L-17. Без .transform(): сериализатор вызывает encode (F2, R-13).
// Полей familyId, ownerProfileId нет.
// F5 R-10, FR-007: isOpen — есть получатель или активная ссылка; вычисляется, не хранится.
// F9 FR-006: archivesOn — день архива активного вишлиста с событием, иначе null.
// F9 FR-009: archive задан ⇔ вишлист в архиве; event у архивного — null.
export const wishlistSchema = z.object({
  id: z.uuid(),
  title: z.string().min(1).max(200),
  event: eventSchema.nullable(),
  createdAt: z.iso.datetime({ precision: 3 }),
  isOpen: z.boolean(),
  archivesOn: z.iso.date().nullable(),
  archive: wishlistArchiveSchema.nullable(),
});
export type Wishlist = z.infer<typeof wishlistSchema>;

// L-1: createdAt по убыванию, при равенстве — id по убыванию (✅ Q-38, R-4).
export const wishlistsResponseSchema = z.object({
  wishlists: z.array(wishlistSchema).max(WISHLIST_LIMIT),
});
export type WishlistsResponse = z.infer<typeof wishlistsResponseSchema>;

// L-17: день архива по убыванию, при равенстве — id по убыванию (F9 FR-026).
export const archivedWishlistsResponseSchema = z.object({
  wishlists: z.array(wishlistSchema).max(ARCHIVED_WISHLISTS_PAGE_SIZE),
  nextCursor: z.string().min(1).max(ARCHIVED_WISHLISTS_CURSOR_MAX).nullable(),
});
export type ArchivedWishlistsResponse = z.infer<typeof archivedWishlistsResponseSchema>;

// L-6: желания F2 в порядке добавления (R-5). Данных о бронях нет (C13, R-17).
export const wishlistWishesResponseSchema = z.object({
  wishes: z.array(wishSchema).max(WISHLIST_WISHES_PAGE_SIZE),
  nextCursor: z.string().min(1).max(WISHLIST_WISHES_CURSOR_MAX).nullable(),
});
export type WishlistWishesResponse = z.infer<typeof wishlistWishesResponseSchema>;

// L-9: желание пула F2 + отметка «уже в вишлисте» (FR-020).
export const wishlistPoolWishSchema = wishSchema.extend({
  inWishlist: z.boolean(),
});
export type WishlistPoolWish = z.infer<typeof wishlistPoolWishSchema>;

// L-9: порядок, размер страницы и курсор — W-1 F2; query — wishPoolQuerySchema F2.
export const wishlistPoolResponseSchema = z.object({
  wishes: z.array(wishlistPoolWishSchema).max(WISH_POOL_PAGE_SIZE),
  nextCursor: z.string().min(1).max(128).nullable(),
});
export type WishlistPoolResponse = z.infer<typeof wishlistPoolResponseSchema>;

// L-10: вишлисты актора, в которые входит желание; порядок не задан.
export const wishWishlistsResponseSchema = z.object({
  wishlistIds: z.array(z.uuid()).max(WISHLIST_LIMIT),
});
export type WishWishlistsResponse = z.infer<typeof wishWishlistsResponseSchema>;
