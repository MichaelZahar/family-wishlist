import { z } from 'zod';

import { displayNameValueSchema } from '../auth/schemas.js';
import { eventSchema } from '../events/schemas.js';
import { wishSchema } from '../wishes/schemas.js';
import {
  WISHLIST_WISHES_PAGE_SIZE,
  wishlistSchema,
  wishlistWishesResponseSchema,
} from './schemas.js';

// Контракт F5: specs/006-wishlist-access/contracts/api.md, «Типы» и «Схемы `packages/shared`»;
// research.md, R-11, R-12. DTO получателя (SH-1, SH-2) и гостя (G-1).
// Без .transform() и .overwrite(): сериализатор вызывает encode и отбрасывает поля вне схемы
// (F2 R-13, F5 R-16). Данных о бронях, получателей, ссылки, isOpen нет (C13, FR-013, FR-040).
// F9: gifted, archivesOn, archive нет ни в одном DTO; archived — только в SH-2
// (specs/011-gift-history/contracts/api.md, «Типы»).

// SH-1: вишлистов на странице (R-11).
export const SHARED_WISHLISTS_PAGE_SIZE = 50;

// R-11: курсор SH-1 — формат W-1 F2, ≤ 128 символов.
const SHARED_WISHLISTS_CURSOR_MAX = 128;

// Событие вишлиста без id, type, createdAt (✅ Q-59).
export const sharedEventSchema = eventSchema.pick({ title: true, date: true, yearly: true });
export type SharedEvent = z.infer<typeof sharedEventSchema>;

// Желание без parseStatus, createdAt (FR-011, FR-040); правила полей — Wish F2, F3.
export const sharedWishSchema = wishSchema.pick({
  id: true,
  title: true,
  description: true,
  url: true,
  price: true,
  currency: true,
  imageUrl: true,
  store: true,
});
export type SharedWish = z.infer<typeof sharedWishSchema>;

// Заголовок SH-2, G-1: без id (FR-026), isOpen, получателей, ссылки (FR-013, ✅ Q-64).
// ownerDisplayName — текущее имя владельца (FR-032), значение как есть.
export const sharedWishlistHeaderSchema = z.object({
  title: wishlistSchema.shape.title,
  ownerDisplayName: displayNameValueSchema,
  event: sharedEventSchema.nullable(),
});
export type SharedWishlistHeader = z.infer<typeof sharedWishlistHeaderSchema>;

// G-1 · GET /public/wishlist. SH-2 — recipientWishlistPageSchema (F9).
// Желания — порядок position, ≤ 50; курсор L-6 F4, ≤ 32 (R-11). Query — wishlistWishesQuerySchema F4.
export const sharedWishlistPageSchema = z.object({
  wishlist: sharedWishlistHeaderSchema,
  wishes: z.array(sharedWishSchema).max(WISHLIST_WISHES_PAGE_SIZE),
  nextCursor: wishlistWishesResponseSchema.shape.nextCursor,
});
export type SharedWishlistPage = z.infer<typeof sharedWishlistPageSchema>;

// Заголовок SH-2: archived — вишлист в архиве (F9 FR-026). У гостя поля нет (F9 FR-018).
export const recipientWishlistHeaderSchema = sharedWishlistHeaderSchema.extend({
  archived: z.boolean(),
});
export type RecipientWishlistHeader = z.infer<typeof recipientWishlistHeaderSchema>;

// SH-2 · GET /shared-wishlists/:wishlistId: страница G-1 с заголовком участника (F9).
export const recipientWishlistPageSchema = sharedWishlistPageSchema.extend({
  wishlist: recipientWishlistHeaderSchema,
});
export type RecipientWishlistPage = z.infer<typeof recipientWishlistPageSchema>;

// Элемент SH-1: id нужен ссылке на /shared/:wishlistId (R-12).
export const sharedWishlistSummarySchema = sharedWishlistHeaderSchema.extend({
  id: z.uuid(),
});
export type SharedWishlistSummary = z.infer<typeof sharedWishlistSummarySchema>;

// SH-1 · GET /shared-wishlists: created_at доступа по убыванию, при равенстве wishlistId
// по убыванию (✅ Q-58); ≤ 50.
export const sharedWishlistsResponseSchema = z.object({
  wishlists: z.array(sharedWishlistSummarySchema).max(SHARED_WISHLISTS_PAGE_SIZE),
  nextCursor: z.string().min(1).max(SHARED_WISHLISTS_CURSOR_MAX).nullable(),
});
export type SharedWishlistsResponse = z.infer<typeof sharedWishlistsResponseSchema>;

// SH-1: содержимое курсора проверяет API (`apps/api/src/modules/wishes/cursor.ts`).
export const sharedWishlistsQuerySchema = z.object({
  cursor: z.string().min(1).max(SHARED_WISHLISTS_CURSOR_MAX).optional(),
});
export type SharedWishlistsQuery = z.infer<typeof sharedWishlistsQuerySchema>;
