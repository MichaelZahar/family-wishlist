import { z } from 'zod';

// Контракт F1 «Auth и семья» — specs/001-auth-family/contracts/api.md.
export * from './auth/errors.js';
export * from './auth/schemas.js';

// Контракт F2 «Пул желаний» — specs/002-wish-pool/contracts/api.md.
export * from './wishes/currencies.js';
export * from './wishes/schemas.js';

// Контракт F3 «Разбор ссылок» — specs/004-link-parsing/contracts/api.md.
export * from './wishes/link-parse.js';
// Контракт F4 «Вишлисты» — specs/003-wishlists/contracts/api.md.
export * from './events/schemas.js';
export * from './wishlists/schemas.js';

// Контракт F5 «Доступ к вишлисту» — specs/006-wishlist-access/contracts/api.md.
export * from './text/invisible.js';
export * from './wishlists/access.js';
export * from './wishlists/shared.js';

// Контракт F8 «Детские профили» — specs/007-child-profiles/contracts/api.md.
export * from './profiles/children.js';
export * from './profiles/selected.js';

// Контракт F15 «Напоминания» — specs/008-event-reminders/contracts/api.md.
export * from './reminders/schemas.js';

// Контракт F14 «Лента обновлений» — specs/009-updates-feed/contracts/api.md.
export * from './feed/schemas.js';

// Контракт F6 «Бронирование» — specs/010-reservations/contracts/api.md.
export * from './reservations/schemas.js';

// Контракт F10 «Email-уведомления» — specs/012-emails/contracts/api.md.
export * from './emails/schemas.js';

// Контракт F13 «Вход через Google» — specs/014-google-sign-in/contracts/api.md.
export * from './google/schemas.js';

// Контракт F12 «Несколько семей на аккаунт» — specs/015-multiple-families/contracts/api.md.
export * from './families/schemas.js';

// Контракт F16 «Идеи подарков» — specs/016-gift-notes/contracts/api.md.
export * from './gift-notes/schemas.js';

// Контракт API (zod-схемы) живёт в этом пакете — см. docs/adr.md, ADR-001.
// Схема ниже — заглушка каркаса: проверяет, что zod и сборка пакета работают.
export const appInfoSchema = z.object({
  name: z.string().min(1),
});

export type AppInfo = z.infer<typeof appInfoSchema>;

export const APP_INFO: AppInfo = { name: 'Family Wishlist' };

// GET /api/health — проверка живости API и БД.
export const healthResponseSchema = z.object({
  status: z.enum(['ok', 'unavailable']),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
