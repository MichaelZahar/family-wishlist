import type { ErrorCode } from '@family-wishlist/shared';

// contracts/api.md, «Коды ошибок»: код → ключ i18n.
const KEY_BY_CODE = {
  VALIDATION_ERROR: 'errors.validation.generic',
  UNAUTHENTICATED: 'errors.unauthenticated',
  INVALID_EMAIL_OR_PASSWORD: 'errors.invalidCredentials',
  FORBIDDEN: 'errors.forbidden',
  ORIGIN_NOT_ALLOWED: 'errors.generic',
  NOT_FOUND: 'errors.notFound',
  EMAIL_TAKEN: 'errors.emailTaken',
  ALREADY_IN_FAMILY: 'errors.alreadyInFamily',
  INVITATION_NOT_ACTIVE: 'errors.invitationNotActive',
  INVITATION_INVALID: 'errors.invitationInvalid',
  INVALID_TOKEN: 'errors.resetLinkInvalid',
  RATE_LIMITED: 'errors.rateLimited',
  INTERNAL_ERROR: 'errors.generic',
  // F4: specs/003-wishlists/contracts/api.md, «Коды ошибок конверта».
  WISHLIST_LIMIT_REACHED: 'errors.wishlistLimitReached',
  EVENT_LIMIT_REACHED: 'errors.eventLimitReached',
  // F7: specs/005-admin-panel/contracts/api.md, «Коды ошибок».
  LAST_ADMIN: 'errors.lastAdmin',
  // F8: specs/007-child-profiles/contracts/api.md, «Коды ошибок».
  CHILD_PROFILE_LIMIT_REACHED: 'errors.childProfileLimitReached',
  MANAGES_CHILD_PROFILE: 'errors.managesChildProfile',
  // F6: specs/010-reservations/contracts/api.md.
  WISH_ALREADY_RESERVED: 'errors.wishAlreadyReserved',
  // F9: specs/011-gift-history/contracts/api.md.
  WISHLIST_ARCHIVED: 'errors.wishlistArchived',
  WISH_GIFTED: 'errors.wishGifted',
  // F10: specs/012-emails/contracts/api.md.
  EMAIL_UNAVAILABLE: 'errors.emailUnavailable',
  // F12: specs/015-multiple-families/contracts/api.md.
  FAMILY_LIMIT_REACHED: 'errors.familyLimitReached',
  MEMBER_IN_OTHER_FAMILY: 'errors.memberInOtherFamily',
  // F16: specs/016-gift-notes/contracts/api.md.
  GIFT_NOTE_LIMIT_REACHED: 'errors.giftNoteLimitReached',
} as const satisfies Record<ErrorCode, string>;

// contracts/api.md, «Код B-4»: коды Better Auth, которых нет в `ERROR_CODES`.
const KEY_BY_BETTER_AUTH_CODE = {
  PASSWORD_TOO_SHORT: 'errors.validation.too_small',
  PASSWORD_TOO_LONG: 'errors.validation.too_big',
} as const;

// Коды zod-проверок со своим текстом; остальные — общий текст.
const KEY_BY_FIELD_CODE = {
  too_small: 'errors.validation.too_small',
  too_big: 'errors.validation.too_big',
  invalid_format: 'errors.validation.invalid_format',
} as const;

export type ErrorMessageKey =
  | (typeof KEY_BY_CODE)[ErrorCode]
  | (typeof KEY_BY_BETTER_AUTH_CODE)[keyof typeof KEY_BY_BETTER_AUTH_CODE];
export type FieldErrorKey =
  (typeof KEY_BY_FIELD_CODE)[keyof typeof KEY_BY_FIELD_CODE] | 'errors.validation.generic';

function hasOwn<T extends object>(table: T, key: string): key is Extract<keyof T, string> {
  return Object.hasOwn(table, key);
}

function stringCode(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('code' in value)) return undefined;
  return typeof value.code === 'string' ? value.code : undefined;
}

// Код ошибки: `error.code` (`ApiError`, формат Better Auth), при его отсутствии — `error.error.code`
// (конверт слоя Fastify внутри ошибки `authClient`). contracts/api.md, «Страницы web»; R-20.
function errorCode(error: unknown): string | undefined {
  const own = stringCode(error);
  if (own !== undefined) return own;
  if (typeof error !== 'object' || error === null || !('error' in error)) return undefined;
  return stringCode(error.error);
}

export function errorMessageKey(error: unknown): ErrorMessageKey {
  const code = errorCode(error);
  if (code !== undefined) {
    if (hasOwn(KEY_BY_CODE, code)) return KEY_BY_CODE[code];
    if (hasOwn(KEY_BY_BETTER_AUTH_CODE, code)) return KEY_BY_BETTER_AUTH_CODE[code];
  }
  return 'errors.generic';
}

export function fieldErrorKey(code: string): FieldErrorKey {
  return hasOwn(KEY_BY_FIELD_CODE, code) ? KEY_BY_FIELD_CODE[code] : 'errors.validation.generic';
}
