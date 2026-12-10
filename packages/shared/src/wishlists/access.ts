import { z } from 'zod';

import { displayNameValueSchema } from '../auth/schemas.js';

// Контракт F5: specs/006-wishlist-access/contracts/api.md, «Типы» и «Схемы `packages/shared`».

// L-12: профилей в одном запросе.
export const SHARE_PROFILES_MAX = 50;

// --- Тела запросов ---

// L-12 · POST /wishlists/:wishlistId/shares: 1…50 UUID; повтор — один профиль.
// Недопустимый профиль — 404 в API (FR-005, R-8). Поля вне схемы отбрасываются.
export const shareWishlistInputSchema = z.object({
  profileIds: z.array(z.uuid()).min(1).max(SHARE_PROFILES_MAX),
});
export type ShareWishlistInput = z.infer<typeof shareWishlistInputSchema>;

// --- Ответы ---
// Без .transform() и .overwrite(): сериализатор вызывает encode (F2 R-13, F5 R-16).

// Получатель вишлиста; displayName — текущее имя профиля (FR-002), значение как есть.
export const wishlistRecipientSchema = z.object({
  profileId: z.uuid(),
  displayName: displayNameValueSchema,
});
export type WishlistRecipient = z.infer<typeof wishlistRecipientSchema>;

// L-11 · GET /wishlists/:wishlistId/access. Порядок получателей — порядок открытия.
// Токена и его хеша нет: ссылка показывается один раз в ответе L-14 (FR-017).
export const wishlistAccessSchema = z.object({
  recipients: z.array(wishlistRecipientSchema),
  link: z.object({ active: z.boolean() }),
});
export type WishlistAccess = z.infer<typeof wishlistAccessSchema>;

// L-14 · POST /wishlists/:wishlistId/link: `${APP_URL}/s#<token>` (ADR-009, R-4).
export const shareLinkCreatedSchema = z.object({
  url: z.url(),
});
export type ShareLinkCreated = z.infer<typeof shareLinkCreatedSchema>;
