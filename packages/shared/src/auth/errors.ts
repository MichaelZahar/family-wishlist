import { z } from 'zod';

// Контракт F1: specs/001-auth-family/contracts/api.md, «Общие правила» и «Коды ошибок».
// F4: specs/003-wishlists/contracts/api.md, «Общие правила» — коды лимитов, оба 409 (R-3).
// F7: specs/005-admin-panel/contracts/api.md, «Коды ошибок» — LAST_ADMIN, 409 (R-5).
// F8: specs/007-child-profiles/contracts/api.md, «Коды ошибок» — CHILD_PROFILE_LIMIT_REACHED,
// MANAGES_CHILD_PROFILE, оба 409 (R-4, R-13).
// F6: specs/010-reservations/contracts/api.md, «Общие правила» — WISH_ALREADY_RESERVED, 409 (R-8).
// F9: specs/011-gift-history/contracts/api.md, «Общие правила» — WISHLIST_ARCHIVED, WISH_GIFTED,
// оба 409 (R-10).
// F10: specs/012-emails/contracts/api.md — EMAIL_UNAVAILABLE, 503.
// F12: specs/015-multiple-families/contracts/api.md — FAMILY_LIMIT_REACHED, MEMBER_IN_OTHER_FAMILY,
// оба 409.
// F16: specs/016-gift-notes/contracts/api.md — GIFT_NOTE_LIMIT_REACHED, 409.

export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHENTICATED',
  'INVALID_EMAIL_OR_PASSWORD',
  'FORBIDDEN',
  'ORIGIN_NOT_ALLOWED',
  'NOT_FOUND',
  'EMAIL_TAKEN',
  'ALREADY_IN_FAMILY',
  'INVITATION_NOT_ACTIVE',
  'INVITATION_INVALID',
  'INVALID_TOKEN',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
  'WISHLIST_LIMIT_REACHED',
  'EVENT_LIMIT_REACHED',
  'LAST_ADMIN',
  'CHILD_PROFILE_LIMIT_REACHED',
  'MANAGES_CHILD_PROFILE',
  'WISH_ALREADY_RESERVED',
  'WISHLIST_ARCHIVED',
  'WISH_GIFTED',
  'EMAIL_UNAVAILABLE',
  'FAMILY_LIMIT_REACHED',
  'MEMBER_IN_OTHER_FAMILY',
  'GIFT_NOTE_LIMIT_REACHED',
] as const;

export const errorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

// Элемент `error.fields` при `400 VALIDATION_ERROR`.
// `path` — путь к полю через точку без ведущего разделителя; `code` — `issue.code` из zod 4.
export const errorFieldSchema = z.object({
  path: z.string(),
  code: z.string(),
});
export type ErrorField = z.infer<typeof errorFieldSchema>;

// Конверт ошибки собственных роутов. Роуты `/api/auth/*` отвечают в формате Better Auth.
// `message` ошибки без своего текста — код ошибки строкой.
export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
    fields: z.array(errorFieldSchema).optional(),
  }),
});
export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;
