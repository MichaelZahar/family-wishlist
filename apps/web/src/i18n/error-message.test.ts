import { ERROR_CODES, type ErrorCode } from '@family-wishlist/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { authClient } from '../api/auth-client';
import { apiFetch } from '../api/client';
import { errorResponse, jsonResponse, translation } from '../test/render';
import { errorMessageKey, fieldErrorKey } from './error-message';

// contracts/api.md, «Коды ошибок».
const KEY_BY_CODE: Record<ErrorCode, string> = {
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
  // F9: specs/011-gift-history/contracts/api.md, «Общие правила», «Ключи i18n».
  WISHLIST_ARCHIVED: 'errors.wishlistArchived',
  WISH_GIFTED: 'errors.wishGifted',
  EMAIL_UNAVAILABLE: 'errors.emailUnavailable',
  FAMILY_LIMIT_REACHED: 'errors.familyLimitReached',
  MEMBER_IN_OTHER_FAMILY: 'errors.memberInOtherFamily',
  GIFT_NOTE_LIMIT_REACHED: 'errors.giftNoteLimitReached',
};

const FIELD_CODES_WITH_OWN_KEY = ['too_small', 'too_big', 'invalid_format'] as const;

// ApiError получается так же, как в приложении, — из ответа с конвертом.
async function apiErrorFor(status: number, code: ErrorCode): Promise<unknown> {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(errorResponse(status, code))),
  );
  try {
    await apiFetch('/api/me');
  } catch (error) {
    return error;
  }
  throw new Error('Ожидалось отклонение промиса');
}

describe('errorMessageKey', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('T024: таблица теста покрывает все коды ERROR_CODES', () => {
    expect(Object.keys(KEY_BY_CODE).sort()).toEqual([...ERROR_CODES].sort());
  });

  it.each(Object.entries(KEY_BY_CODE))('T024: код %s → ключ %s', (code, key) => {
    expect(errorMessageKey({ code })).toBe(key);
  });

  it('T024: ApiError → ключ по его code', async () => {
    expect(errorMessageKey(await apiErrorFor(409, 'EMAIL_TAKEN'))).toBe('errors.emailTaken');
    expect(errorMessageKey(await apiErrorFor(429, 'RATE_LIMITED'))).toBe('errors.rateLimited');
  });

  it.each([
    [409, 'WISHLIST_LIMIT_REACHED', 'errors.wishlistLimitReached'],
    [409, 'EVENT_LIMIT_REACHED', 'errors.eventLimitReached'],
  ] as const)(
    'F4 T021 «Коды ошибок конверта»: ApiError %i %s → ключ %s',
    async (status, code, key) => {
      expect(errorMessageKey(await apiErrorFor(status, code))).toBe(key);
    },
  );

  it('F7 T013 «Коды ошибок»: ApiError 409 LAST_ADMIN → ключ errors.lastAdmin', async () => {
    expect(errorMessageKey(await apiErrorFor(409, 'LAST_ADMIN'))).toBe('errors.lastAdmin');
  });

  it.each(['ru', 'en'] as const)(
    'F7 T013 C15: ключ errors.lastAdmin есть в локали %s и не пуст',
    (language) => {
      expect(translation(language, 'errors.lastAdmin')?.trim()).toBeTruthy();
    },
  );

  it('F7 T013 C15: тексты errors.lastAdmin в ru и en различаются', () => {
    expect(translation('ru', 'errors.lastAdmin')).not.toBe(translation('en', 'errors.lastAdmin'));
  });

  it.each([
    [409, 'CHILD_PROFILE_LIMIT_REACHED', 'errors.childProfileLimitReached'],
    [409, 'MANAGES_CHILD_PROFILE', 'errors.managesChildProfile'],
  ] as const)('F8 «Коды ошибок»: ApiError %i %s → ключ %s', async (status, code, key) => {
    expect(errorMessageKey(await apiErrorFor(status, code))).toBe(key);
  });

  it.each([
    ['ru', 'errors.childProfileLimitReached'],
    ['en', 'errors.childProfileLimitReached'],
    ['ru', 'errors.managesChildProfile'],
    ['en', 'errors.managesChildProfile'],
  ] as const)('F8 C15: в локали %s ключ %s есть и не пуст', (language, key) => {
    expect(translation(language, key)?.trim()).toBeTruthy();
  });

  it.each(['errors.childProfileLimitReached', 'errors.managesChildProfile'])(
    'F8 C15: тексты %s в ru и en различаются',
    (key) => {
      expect(translation('ru', key)).not.toBe(translation('en', key));
    },
  );

  it('F6 T004 FR-004, P-30: ApiError 409 WISH_ALREADY_RESERVED → ключ errors.wishAlreadyReserved', async () => {
    expect(errorMessageKey(await apiErrorFor(409, 'WISH_ALREADY_RESERVED'))).toBe(
      'errors.wishAlreadyReserved',
    );
  });

  it.each([
    ['ru', 'Желание уже занято.'],
    ['en', 'This wish is already taken.'],
  ] as const)(
    'F6 T004 FR-004, FR-051, C15: errors.wishAlreadyReserved в локали %s — «%s»',
    (language, message) => {
      expect(translation(language, 'errors.wishAlreadyReserved')).toBe(message);
    },
  );

  it.each([
    ['WISHLIST_ARCHIVED', 'errors.wishlistArchived'],
    ['WISH_GIFTED', 'errors.wishGifted'],
    ['EMAIL_UNAVAILABLE', 'errors.emailUnavailable'],
  ] as const)('F9 T004 FR-020, FR-028, P-30: ApiError 409 %s → ключ %s', async (code, key) => {
    expect(errorMessageKey(await apiErrorFor(409, code))).toBe(key);
  });

  it('T024: ApiError с кодом UNKNOWN → errors.generic', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))),
    );

    const error: unknown = await apiFetch('/api/me').catch((reason: unknown) => reason);

    expect(errorMessageKey(error)).toBe('errors.generic');
  });

  it('T024: ошибка клиента Better Auth (объект с полем code) → ключ по code', () => {
    const betterAuthError = {
      code: 'INVALID_EMAIL_OR_PASSWORD',
      message: 'Invalid email or password',
      status: 401,
      statusText: 'Unauthorized',
    };

    expect(errorMessageKey(betterAuthError)).toBe('errors.invalidCredentials');
  });

  it.each([
    ['неизвестный код', { code: 'SOMETHING_NEW' }],
    ['код UNKNOWN', { code: 'UNKNOWN' }],
    ['код не строка', { code: 42 }],
    ['имя свойства Object.prototype как код', { code: 'toString' }],
    ['объект без code', { message: 'boom' }],
    ['Error', new Error('boom')],
    ['строка', 'EMAIL_TAKEN'],
    ['null', null],
    ['undefined', undefined],
  ])('T024: %s → errors.generic', (_name, error) => {
    expect(errorMessageKey(error)).toBe('errors.generic');
  });
});

// contracts/api.md, «Код B-4»: коды Better Auth, которых нет в ERROR_CODES.
const KEY_BY_BETTER_AUTH_CODE = {
  PASSWORD_TOO_SHORT: 'errors.validation.too_small',
  PASSWORD_TOO_LONG: 'errors.validation.too_big',
} as const;

// Ошибка `authClient` получается так же, как в приложении, — из ответа роута `/api/auth/*`.
async function authClientErrorFor(response: Response): Promise<unknown> {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(response)),
  );
  const { error } = await authClient.signIn.email({
    email: 'anna@example.test',
    password: 'abcdefghij',
  });
  expect(error).not.toBeNull();
  return error;
}

// contracts/api.md, «Страницы web»: код ошибки `authClient` — `error.code`, при его отсутствии —
// `error.error.code` (конверт слоя Fastify). research.md, R-20.
describe('errorMessageKey: ошибки authClient', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    [401, 'INVALID_EMAIL_OR_PASSWORD', 'errors.invalidCredentials'],
    [400, 'INVALID_TOKEN', 'errors.resetLinkInvalid'],
    [400, 'PASSWORD_TOO_SHORT', 'errors.validation.too_small'],
    [400, 'PASSWORD_TOO_LONG', 'errors.validation.too_big'],
    // `INVALID_EMAIL` в «Коды ошибок» не входит: общий текст.
    [400, 'INVALID_EMAIL', 'errors.generic'],
    [400, 'SOMETHING_NEW', 'errors.generic'],
  ])('T039, R-20: ответ Better Auth %i { code: %s } → ключ %s', async (status, code, key) => {
    const error = await authClientErrorFor(jsonResponse(status, { code, message: code }));

    expect(errorMessageKey(error)).toBe(key);
  });

  it.each(Object.entries(KEY_BY_BETTER_AUTH_CODE))(
    'T039, B-4: код Better Auth %s → ключ %s',
    (code, key) => {
      expect(errorMessageKey({ code, message: code, status: 400, statusText: '' })).toBe(key);
    },
  );

  it.each([
    [429, 'RATE_LIMITED', 'errors.rateLimited'],
    [403, 'ORIGIN_NOT_ALLOWED', 'errors.generic'],
    [404, 'NOT_FOUND', 'errors.notFound'],
    [400, 'VALIDATION_ERROR', 'errors.validation.generic'],
    [500, 'INTERNAL_ERROR', 'errors.generic'],
  ] as const)(
    'T039, R-20: ответ слоя Fastify %i с конвертом { error: { code: %s } } → ключ %s',
    async (status, code, key) => {
      const error = await authClientErrorFor(errorResponse(status, code));

      expect(errorMessageKey(error)).toBe(key);
    },
  );

  it.each(Object.entries(KEY_BY_CODE))(
    'T039, R-20: конверт внутри ошибки authClient, код %s → ключ %s',
    (code, key) => {
      const error = { error: { code, message: code }, status: 400, statusText: '' };

      expect(errorMessageKey(error)).toBe(key);
    },
  );

  it('T039, R-20: error.code важнее error.error.code', () => {
    const error = {
      code: 'INVALID_EMAIL_OR_PASSWORD',
      error: { code: 'RATE_LIMITED', message: 'RATE_LIMITED' },
      status: 401,
      statusText: '',
    };

    expect(errorMessageKey(error)).toBe('errors.invalidCredentials');
  });

  it.each([
    ['конверт с неизвестным кодом', { error: { code: 'SOMETHING_NEW' }, status: 400 }],
    ['код конверта не строка', { error: { code: 42 }, status: 400 }],
    ['имя свойства Object.prototype как код конверта', { error: { code: 'toString' } }],
    ['конверт без code', { error: { message: 'boom' }, status: 500 }],
    ['error — строка', { error: 'RATE_LIMITED', status: 429 }],
    ['error — null', { error: null, status: 500 }],
    ['ошибка без тела', { status: 500, statusText: '' }],
  ])('T039, R-20: %s → errors.generic', (_name, error) => {
    expect(errorMessageKey(error)).toBe('errors.generic');
  });
});

describe('fieldErrorKey', () => {
  it.each(FIELD_CODES_WITH_OWN_KEY)('T024: код поля %s → errors.validation.%s', (code) => {
    expect(fieldErrorKey(code)).toBe(`errors.validation.${code}`);
  });

  it.each(['invalid_type', 'custom', '', 'toString', 'too_small.nested'])(
    'T024: код поля «%s» без своего ключа → errors.validation.generic',
    (code) => {
      expect(fieldErrorKey(code)).toBe('errors.validation.generic');
    },
  );
});

describe('ключи ошибок в локалях', () => {
  const keys = [
    ...new Set([
      'errors.generic',
      ...ERROR_CODES.map((code) => errorMessageKey({ code })),
      ...FIELD_CODES_WITH_OWN_KEY.map((code) => fieldErrorKey(code)),
      fieldErrorKey('custom'),
    ]),
  ];

  it.each(['ru', 'en'] as const)(
    'T024, N-UX-04: каждый ключ ошибки есть в локали %s и не пуст',
    (language) => {
      const missing = keys.filter((key) => !translation(language, key)?.trim());

      expect(missing).toEqual([]);
    },
  );

  it('T024, N-UX-04: тексты ошибок в ru и en различаются', () => {
    const same = keys.filter((key) => translation('ru', key) === translation('en', key));

    expect(same).toEqual([]);
  });
});
