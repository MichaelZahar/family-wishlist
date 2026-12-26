import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import { ERROR_CODES, errorCodeSchema, errorEnvelopeSchema } from './errors.js';
import {
  displayNameSchema,
  displayNameValueSchema,
  emailSchema,
  familyNameInputSchema,
  familyNameSchema,
  familyRenameInputSchema,
  familySchema,
  INVITATION_HISTORY_PAGE_SIZE,
  INVITATION_STATUSES,
  invitationAcceptBodySchema,
  invitationCreatedSchema,
  invitationHistoryItemSchema,
  invitationHistoryQuerySchema,
  invitationHistoryResponseSchema,
  invitationLookupBodySchema,
  invitationLookupResponseSchema,
  invitationSchema,
  languageSchema,
  memberSchema,
  membersResponseSchema,
  meSchema,
  passwordResetLinkSchema,
  passwordSchema,
  registerBodySchema,
  roleInputSchema,
  roleSchema,
  updateMeBodySchema,
  type InvitationHistoryItem,
} from './schemas.js';

// Все значения фиктивные (C14): домен example.test, пароли и токены — заглушки.
const FAKE_EMAIL = 'anna@example.test';
const FAKE_PASSWORD = 'fake-pass-0123'; // 14 символов
const FAKE_TOKEN = 'fake-invitation-token';
const USER_ID = '11111111-1111-4111-8111-111111111111';
const PROFILE_ID = '22222222-2222-4222-8222-222222222222';
const FAMILY_ID = '33333333-3333-4333-8333-333333333333';
const INVITATION_ID = '44444444-4444-4444-8444-444444444444';
const CREATED_AT = '2026-01-01T10:00:00.000Z';
const EXPIRES_AT = '2026-01-08T10:00:00.000Z';

const me = {
  user: { id: USER_ID, email: FAKE_EMAIL },
  profile: { id: PROFILE_ID, displayName: 'Анна', language: 'ru' },
  family: { id: FAMILY_ID, name: 'Тестовая семья' },
  role: 'admin',
};

const member = { profileId: PROFILE_ID, displayName: 'Анна', role: 'member' };
const invitation = { id: INVITATION_ID, createdAt: CREATED_AT, expiresAt: EXPIRES_AT };

const registerBody = {
  email: FAKE_EMAIL,
  password: FAKE_PASSWORD,
  displayName: 'Анна',
  familyName: 'Тестовая семья',
  language: 'ru',
};

const acceptBody = {
  token: FAKE_TOKEN,
  email: FAKE_EMAIL,
  password: FAKE_PASSWORD,
  displayName: 'Борис',
  language: 'en',
};

/** Email заданной длины: локальная часть 64 символа, метки домена — не длиннее 63. */
function emailOfLength(length: number): string {
  const local = 'a'.repeat(64);
  const tld = '.test';
  let rest = length - local.length - 1 - tld.length;
  const labels: string[] = [];
  while (rest > 0) {
    const size = Math.min(63, rest);
    labels.push('b'.repeat(size));
    rest -= size + 1;
  }
  const email = `${local}@${labels.join('.')}${tld}`;
  expect(email).toHaveLength(length);
  return email;
}

function without<T extends Record<string, unknown>>(value: T, key: keyof T): Partial<T> {
  const copy: Partial<T> = { ...value };
  delete copy[key];
  return copy;
}

describe('T004 Language и Role', () => {
  it.each(['ru', 'en'])('T004, FR-028: language "%s" принимается', (value) => {
    expect(languageSchema.parse(value)).toBe(value);
  });

  it('T004, FR-028: language "de" отклоняется', () => {
    expect(languageSchema.safeParse('de').success).toBe(false);
  });

  it.each(['admin', 'member'])('T004: role "%s" принимается', (value) => {
    expect(roleSchema.parse(value)).toBe(value);
  });

  it('T004: неизвестная роль отклоняется', () => {
    expect(roleSchema.safeParse('child').success).toBe(false);
  });
});

describe('T004 Password (FR-004)', () => {
  it.each([
    [9, false],
    [10, true],
    [128, true],
    [129, false],
  ])('T004, FR-004: пароль длиной %i символов — принят: %s', (length, accepted) => {
    expect(passwordSchema.safeParse('p'.repeat(length)).success).toBe(accepted);
  });

  it('T004, FR-004: состав не проверяется — 10 одинаковых символов принимаются', () => {
    expect(passwordSchema.safeParse('aaaaaaaaaa').success).toBe(true);
  });

  it('T004, FR-004: пробелы не обрезаются и входят в длину', () => {
    const password = '  fake-pw  '; // 11 символов, без пробелов — 7

    expect(passwordSchema.parse(password)).toBe(password);
  });

  it('T004, FR-004: не строка отклоняется', () => {
    expect(passwordSchema.safeParse(1234567890).success).toBe(false);
  });
});

describe('T004 Email', () => {
  it('T004: корректный email принимается', () => {
    expect(emailSchema.safeParse(FAKE_EMAIL).success).toBe(true);
  });

  it('T004: email без "@" отклоняется', () => {
    expect(emailSchema.safeParse('anna.example.test').success).toBe(false);
  });

  it('T004: пустой email отклоняется', () => {
    expect(emailSchema.safeParse('').success).toBe(false);
  });

  it('T004: email длиной 254 символа принимается', () => {
    expect(emailSchema.safeParse(emailOfLength(254)).success).toBe(true);
  });

  it('T004: email длиной 255 символов отклоняется', () => {
    expect(emailSchema.safeParse(emailOfLength(255)).success).toBe(false);
  });
});

describe.each([
  ['DisplayName', displayNameSchema],
  ['FamilyName', familyNameSchema],
])('T004 %s', (_name, schema) => {
  it('T004: пробелы по краям обрезаются', () => {
    expect(schema.parse('  Анна  ')).toBe('Анна');
  });

  it('T004: пустая строка отклоняется', () => {
    expect(schema.safeParse('').success).toBe(false);
  });

  it('T004: строка из пробелов отклоняется', () => {
    expect(schema.safeParse('   ').success).toBe(false);
  });

  it('T004: 1 символ принимается', () => {
    expect(schema.parse('Я')).toBe('Я');
  });

  it('T004: 80 символов принимаются', () => {
    expect(schema.safeParse('я'.repeat(80)).success).toBe(true);
  });

  it('T004: 81 символ отклоняется', () => {
    expect(schema.safeParse('я'.repeat(81)).success).toBe(false);
  });

  it('T004: длина считается после обрезки — 80 символов с пробелами по краям принимаются', () => {
    const name = 'я'.repeat(80);

    expect(schema.parse(`  ${name}  `)).toBe(name);
  });
});

describe('T004 Me, Member', () => {
  it('T004: Me из контракта принимается', () => {
    expect(meSchema.parse(me)).toEqual(me);
  });

  it.each(['user', 'profile', 'family', 'role'] as const)(
    'T004: Me без "%s" отклоняется',
    (key) => {
      expect(meSchema.safeParse(without(me, key)).success).toBe(false);
    },
  );

  it('T004: Me с profile.language "de" отклоняется', () => {
    const value = { ...me, profile: { ...me.profile, language: 'de' } };

    expect(meSchema.safeParse(value).success).toBe(false);
  });

  it('T004: Me с неизвестной ролью отклоняется', () => {
    expect(meSchema.safeParse({ ...me, role: 'owner' }).success).toBe(false);
  });

  it('T004, FR-030: Member { profileId, displayName, role } принимается', () => {
    expect(memberSchema.parse(member)).toEqual(member);
  });

  it.each(['profileId', 'displayName', 'role'] as const)(
    'T004, FR-030: Member без "%s" отклоняется',
    (key) => {
      expect(memberSchema.safeParse(without(member, key)).success).toBe(false);
    },
  );

  it('T004, E-4: ответ { members } принимается, в том числе пустой', () => {
    expect(membersResponseSchema.parse({ members: [member] })).toEqual({ members: [member] });
    expect(membersResponseSchema.safeParse({ members: [] }).success).toBe(true);
  });

  it('T004, E-4: ответ без members отклоняется', () => {
    expect(membersResponseSchema.safeParse({}).success).toBe(false);
  });
});

describe('T004 Invitation, InvitationCreated, PasswordResetLink', () => {
  it('T004, FR-038: Invitation { id, createdAt, expiresAt } принимается', () => {
    expect(invitationSchema.parse(invitation)).toEqual(invitation);
  });

  it.each(['id', 'createdAt', 'expiresAt'] as const)(
    'T004: Invitation без "%s" отклоняется',
    (key) => {
      expect(invitationSchema.safeParse(without(invitation, key)).success).toBe(false);
    },
  );

  it('T004: Invitation с датой не в ISO 8601 отклоняется', () => {
    expect(invitationSchema.safeParse({ ...invitation, expiresAt: 'завтра' }).success).toBe(false);
  });

  it('T004, E-7: InvitationCreated = Invitation + url', () => {
    const created = { ...invitation, url: `https://app.example.test/invite#${FAKE_TOKEN}` };

    expect(invitationCreatedSchema.parse(created)).toEqual(created);
  });

  it('T004, E-7: InvitationCreated без url отклоняется', () => {
    expect(invitationCreatedSchema.safeParse(invitation).success).toBe(false);
  });

  it('T004, E-5: PasswordResetLink { url, expiresAt } принимается', () => {
    const link = {
      url: 'https://app.example.test/reset-password#fake-reset-token',
      expiresAt: EXPIRES_AT,
    };

    expect(passwordResetLinkSchema.parse(link)).toEqual(link);
  });

  it.each(['url', 'expiresAt'] as const)(
    'T004, E-5: PasswordResetLink без "%s" отклоняется',
    (key) => {
      const link = {
        url: 'https://app.example.test/reset-password#fake-reset-token',
        expiresAt: EXPIRES_AT,
      };

      expect(passwordResetLinkSchema.safeParse(without(link, key)).success).toBe(false);
    },
  );

  it('T004, E-5: PasswordResetLink с датой не в ISO 8601 отклоняется', () => {
    const link = {
      url: 'https://app.example.test/reset-password#fake-reset-token',
      expiresAt: '08.01.2026',
    };

    expect(passwordResetLinkSchema.safeParse(link).success).toBe(false);
  });
});

describe('T004 E-1: тело POST /register', () => {
  it('T004, E-1: корректное тело принимается', () => {
    expect(registerBodySchema.parse(registerBody)).toEqual(registerBody);
  });

  it.each(['email', 'password', 'displayName', 'familyName', 'language'] as const)(
    'T004, E-1, FR-002: тело без "%s" отклоняется',
    (key) => {
      expect(registerBodySchema.safeParse(without(registerBody, key)).success).toBe(false);
    },
  );

  it('T004, E-1, FR-004: пароль из 9 символов отклоняется', () => {
    expect(registerBodySchema.safeParse({ ...registerBody, password: 'p'.repeat(9) }).success).toBe(
      false,
    );
  });

  it('T004, E-1: displayName и familyName обрезаются', () => {
    const parsed = registerBodySchema.parse({
      ...registerBody,
      displayName: '  Анна ',
      familyName: ' Тестовая семья  ',
    });

    expect(parsed.displayName).toBe('Анна');
    expect(parsed.familyName).toBe('Тестовая семья');
  });

  it('T004, E-1: familyName из пробелов отклоняется', () => {
    expect(registerBodySchema.safeParse({ ...registerBody, familyName: '   ' }).success).toBe(
      false,
    );
  });

  it('T004, E-1: language "de" отклоняется', () => {
    expect(registerBodySchema.safeParse({ ...registerBody, language: 'de' }).success).toBe(false);
  });

  it('T004, E-1: email без "@" отклоняется', () => {
    expect(registerBodySchema.safeParse({ ...registerBody, email: 'anna' }).success).toBe(false);
  });
});

describe('T004 E-3: тело PATCH /me', () => {
  it('T004, E-3: тело без полей отклоняется', () => {
    expect(updateMeBodySchema.safeParse({}).success).toBe(false);
  });

  it('T004, E-3, FR-027: только displayName принимается и обрезается', () => {
    expect(updateMeBodySchema.parse({ displayName: ' Анна ' })).toEqual({ displayName: 'Анна' });
  });

  it('T004, E-3, FR-028: только language принимается', () => {
    expect(updateMeBodySchema.parse({ language: 'en' })).toEqual({ language: 'en' });
  });

  it('T004, E-3: оба поля принимаются', () => {
    const body = { displayName: 'Анна', language: 'en' };

    expect(updateMeBodySchema.parse(body)).toEqual(body);
  });

  it('T004, E-3, FR-027: displayName из пробелов отклоняется', () => {
    expect(updateMeBodySchema.safeParse({ displayName: '   ' }).success).toBe(false);
  });

  it('T004, E-3, FR-027: пустой displayName отклоняется', () => {
    expect(updateMeBodySchema.safeParse({ displayName: '' }).success).toBe(false);
  });

  it('T004, E-3, FR-028: language "de" отклоняется', () => {
    expect(updateMeBodySchema.safeParse({ language: 'de' }).success).toBe(false);
  });
});

describe('T004 E-9, E-10: приглашения', () => {
  it('T004, E-9: тело { token } принимается', () => {
    expect(invitationLookupBodySchema.parse({ token: FAKE_TOKEN })).toEqual({ token: FAKE_TOKEN });
  });

  it('T004, E-9: тело без token отклоняется', () => {
    expect(invitationLookupBodySchema.safeParse({}).success).toBe(false);
  });

  it('T004, E-9: ответ { familyName } принимается', () => {
    expect(invitationLookupResponseSchema.parse({ familyName: 'Тестовая семья' })).toEqual({
      familyName: 'Тестовая семья',
    });
  });

  it('T004, E-9: ответ без familyName отклоняется', () => {
    expect(invitationLookupResponseSchema.safeParse({}).success).toBe(false);
  });

  it('T004, E-10: корректное тело принимается, familyName не требуется', () => {
    expect(invitationAcceptBodySchema.parse(acceptBody)).toEqual(acceptBody);
  });

  it.each(['token', 'email', 'password', 'displayName', 'language'] as const)(
    'T004, E-10: тело без "%s" отклоняется',
    (key) => {
      expect(invitationAcceptBodySchema.safeParse(without(acceptBody, key)).success).toBe(false);
    },
  );

  it('T004, E-10, FR-004: пароль из 9 и из 129 символов отклоняется', () => {
    for (const length of [9, 129]) {
      const body = { ...acceptBody, password: 'p'.repeat(length) };

      expect(invitationAcceptBodySchema.safeParse(body).success).toBe(false);
    }
  });

  it('T004, E-10: displayName из пробелов отклоняется', () => {
    expect(invitationAcceptBodySchema.safeParse({ ...acceptBody, displayName: '  ' }).success).toBe(
      false,
    );
  });

  it('T004, E-10: language "de" отклоняется', () => {
    expect(invitationAcceptBodySchema.safeParse({ ...acceptBody, language: 'de' }).success).toBe(
      false,
    );
  });
});

describe('T004 коды и конверт ошибки', () => {
  // Таблица «Коды ошибок» из specs/001-auth-family/contracts/api.md;
  // F4: specs/003-wishlists/contracts/api.md, «Общие правила» (R-3).
  const contractCodes = [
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
    // F7: specs/005-admin-panel/contracts/api.md, «Коды ошибок» (R-5).
    'LAST_ADMIN',
    // F8: specs/007-child-profiles/contracts/api.md, «Коды ошибок» (R-4, R-13).
    'CHILD_PROFILE_LIMIT_REACHED',
    'MANAGES_CHILD_PROFILE',
    // F6: specs/010-reservations/contracts/api.md, «Общие правила» (R-8, FR-004).
    'WISH_ALREADY_RESERVED',
    // F9: specs/011-gift-history/contracts/api.md, «Общие правила» (FR-020, FR-028).
    'WISHLIST_ARCHIVED',
    'WISH_GIFTED',
    // F10: specs/012-emails/contracts/api.md.
    'EMAIL_UNAVAILABLE',
    'FAMILY_LIMIT_REACHED',
    'MEMBER_IN_OTHER_FAMILY',
    'GIFT_NOTE_LIMIT_REACHED',
  ];

  it('F8 T004, F6 T004 FR-004, F9 T003 FR-020 FR-028, F10, F12, F16: ERROR_CODES содержит ровно 25 кодов контракта — 22 после F10, два F12 и один F16, без повторов', () => {
    expect(ERROR_CODES).toHaveLength(25);
    expect(new Set(ERROR_CODES).size).toBe(25);
    expect([...ERROR_CODES].sort()).toEqual([...contractCodes].sort());
  });

  it.each(contractCodes)('T004: errorCodeSchema принимает %s', (code) => {
    expect(errorCodeSchema.parse(code)).toBe(code);
  });

  it('T004: errorCodeSchema отклоняет код вне контракта', () => {
    expect(errorCodeSchema.safeParse('SOMETHING_ELSE').success).toBe(false);
  });

  it('T004: конверт без fields принимается', () => {
    const envelope = { error: { code: 'EMAIL_TAKEN', message: 'email is taken' } };

    expect(errorEnvelopeSchema.parse(envelope)).toEqual(envelope);
  });

  it('T004: конверт VALIDATION_ERROR с fields принимается', () => {
    const envelope = {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'validation failed',
        fields: [{ path: 'password', code: 'too_small' }],
      },
    };

    expect(errorEnvelopeSchema.parse(envelope)).toEqual(envelope);
  });

  it('T004: конверт VALIDATION_ERROR с пустым fields принимается', () => {
    const envelope = {
      error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR', fields: [] },
    };

    expect(errorEnvelopeSchema.parse(envelope)).toEqual(envelope);
  });

  it('T004: конверт INTERNAL_ERROR принимается', () => {
    const envelope = { error: { code: 'INTERNAL_ERROR', message: 'INTERNAL_ERROR' } };

    expect(errorEnvelopeSchema.parse(envelope)).toEqual(envelope);
  });

  it('T004: конверт с кодом вне контракта отклоняется', () => {
    const envelope = { error: { code: 'SOMETHING_ELSE', message: 'x' } };

    expect(errorEnvelopeSchema.safeParse(envelope).success).toBe(false);
  });

  it('T004: конверт без message отклоняется', () => {
    expect(errorEnvelopeSchema.safeParse({ error: { code: 'NOT_FOUND' } }).success).toBe(false);
  });

  it('T004: элемент fields без path или code отклоняется', () => {
    const base = { code: 'VALIDATION_ERROR', message: 'validation failed' };

    expect(
      errorEnvelopeSchema.safeParse({ error: { ...base, fields: [{ path: 'password' }] } }).success,
    ).toBe(false);
    expect(
      errorEnvelopeSchema.safeParse({ error: { ...base, fields: [{ code: 'too_small' }] } })
        .success,
    ).toBe(false);
  });

  it('T004: формат Better Auth { code, message } без error — не конверт', () => {
    expect(errorEnvelopeSchema.safeParse({ code: 'NOT_FOUND', message: 'x' }).success).toBe(false);
  });
});

// T003 F7: specs/005-admin-panel/contracts/api.md, «Типы», «Схемы `packages/shared`»,
// «Примеры ошибок валидации»; research.md R-8, R-17 (FR-002, FR-020…FR-024, FR-028, FR-037).

type Field = { path: string; code: string };

/** `fields` конверта: путь через точку и код каждого нарушения. */
function fieldsOf(result: z.ZodSafeParseResult<unknown>): Field[] {
  if (result.success) return [];
  return result.error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    code: issue.code,
  }));
}

const NAME_80 = 'с'.repeat(80);
const NAME_81 = 'с'.repeat(81);

describe('T003 F7 RoleInput (E-11, FR-002)', () => {
  it.each(['admin', 'member'] as const)('T003, FR-002: { role: "%s" } принимается', (role) => {
    expect(roleInputSchema.parse({ role })).toEqual({ role });
  });

  it('T003, FR-002: E-11 { role: "owner" } → [{ path: "role", code: "invalid_value" }]', () => {
    expect(fieldsOf(roleInputSchema.safeParse({ role: 'owner' }))).toEqual([
      { path: 'role', code: 'invalid_value' },
    ]);
  });

  it('T003, FR-002: E-11 {} → [{ path: "role", code: "invalid_type" }]', () => {
    expect(fieldsOf(roleInputSchema.safeParse({}))).toEqual([
      { path: 'role', code: 'invalid_type' },
    ]);
  });

  it('T003, I-6: поля вне схемы (familyId, profileId) отбрасываются', () => {
    expect(
      roleInputSchema.parse({ role: 'member', familyId: FAMILY_ID, profileId: PROFILE_ID }),
    ).toEqual({ role: 'member' });
  });
});

describe('T003 F7 FamilyRenameInput (E-13, FR-028)', () => {
  it('T003, FR-028: E-13 "   " → [{ path: "name", code: "too_small" }]', () => {
    expect(fieldsOf(familyRenameInputSchema.safeParse({ name: '   ' }))).toEqual([
      { path: 'name', code: 'too_small' },
    ]);
  });

  it('T003, FR-028: E-13 81 символ → [{ path: "name", code: "too_big" }]', () => {
    expect(fieldsOf(familyRenameInputSchema.safeParse({ name: NAME_81 }))).toEqual([
      { path: 'name', code: 'too_big' },
    ]);
  });

  it('T003, FR-028: 80 символов принимается', () => {
    expect(familyRenameInputSchema.parse({ name: NAME_80 })).toEqual({ name: NAME_80 });
  });

  it('T003, FR-028: "  Семья  " обрезается до "Семья"', () => {
    expect(familyRenameInputSchema.parse({ name: '  Семья  ' })).toEqual({ name: 'Семья' });
  });

  it('T003, FR-028: 80 символов с пробелами по краям принимается — длина после обрезки', () => {
    expect(familyRenameInputSchema.parse({ name: `  ${NAME_80}  ` })).toEqual({ name: NAME_80 });
  });

  it('T003, I-6: familyId в теле отбрасывается', () => {
    expect(familyRenameInputSchema.parse({ name: 'Семья', familyId: FAMILY_ID })).toEqual({
      name: 'Семья',
    });
  });

  it.each([
    ['U+0000', 'a\u0000b'],
    ['табуляция', 'a\tb'],
    ['U+007F', 'a\u007Fb'],
  ])(
    'T003, R-17: E-13 управляющий символ %s внутри → [{ path: "name", code: "invalid_format" }]',
    (_, name) => {
      expect(fieldsOf(familyRenameInputSchema.safeParse({ name }))).toEqual([
        { path: 'name', code: 'invalid_format' },
      ]);
    },
  );

  it('T003, R-17: "  Семья\\n" → "Семья" — обрезка раньше проверки управляющих символов', () => {
    expect(familyRenameInputSchema.parse({ name: '  Семья\n' })).toEqual({ name: 'Семья' });
  });

  it('T003, R-17: E-1 registerBodySchema с familyName "a\\u0000b" → [{ path: "familyName", code: "invalid_format" }]', () => {
    expect(
      fieldsOf(registerBodySchema.safeParse({ ...registerBody, familyName: 'a\u0000b' })),
    ).toEqual([{ path: 'familyName', code: 'invalid_format' }]);
  });

  it('T003, R-17: схемы ответов не меняются — familyNameSchema и meSchema.family.name принимают "a\\u0000b"', () => {
    expect(familyNameSchema.parse('a\u0000b')).toBe('a\u0000b');
    expect(meSchema.parse({ ...me, family: { ...me.family, name: 'a\u0000b' } }).family.name).toBe(
      'a\u0000b',
    );
  });
});

describe('T003 F7 Family (E-13)', () => {
  const family = { id: FAMILY_ID, name: 'Тестовая семья' };

  it('T003: Family { id, name } принимается; ключи ровно id, name', () => {
    expect(familySchema.parse(family)).toEqual(family);
    expect(Object.keys(familySchema.shape).sort()).toEqual(['id', 'name']);
  });

  it('T003: Family с лишними полями — только id, name', () => {
    expect(familySchema.parse({ ...family, slug: 'x', createdAt: CREATED_AT })).toEqual(family);
  });

  it.each(['id', 'name'] as const)('T003: Family без "%s" отклоняется', (key) => {
    expect(familySchema.safeParse(without(family, key)).success).toBe(false);
  });

  it('T003: meSchema.family — та же форма, что familySchema', () => {
    expect(Object.keys(meSchema.shape.family.shape).sort()).toEqual(
      Object.keys(familySchema.shape).sort(),
    );
    expect(meSchema.shape.family.parse(family)).toEqual(familySchema.parse(family));
  });
});

describe('T003 F7 InvitationStatus, INVITATION_HISTORY_PAGE_SIZE (R-8)', () => {
  it('T003, FR-021: INVITATION_STATUSES — ровно active, used, revoked, expired', () => {
    expect(INVITATION_STATUSES).toHaveLength(4);
    expect([...INVITATION_STATUSES].sort()).toEqual(['active', 'expired', 'revoked', 'used']);
  });

  it('T003, FR-022: INVITATION_HISTORY_PAGE_SIZE — 50', () => {
    expect(INVITATION_HISTORY_PAGE_SIZE).toBe(50);
  });
});

describe('T003 F7 InvitationHistoryItem (E-6, FR-020…FR-024)', () => {
  const USED_AT = '2026-01-02T10:00:00.000Z';
  const REVOKED_AT = '2026-01-03T10:00:00.000Z';
  const base = {
    id: INVITATION_ID,
    createdAt: CREATED_AT,
    expiresAt: EXPIRES_AT,
    createdByName: 'Анна',
  };
  const active = { ...base, status: 'active', usedAt: null, revokedAt: null, usedByName: null };
  const used = { ...base, status: 'used', usedAt: USED_AT, revokedAt: null, usedByName: 'Борис' };
  const revoked = {
    ...base,
    status: 'revoked',
    usedAt: null,
    revokedAt: REVOKED_AT,
    usedByName: null,
  };
  const expired = { ...base, status: 'expired', usedAt: null, revokedAt: null, usedByName: null };

  it('T003, R-8: схема — z.discriminatedUnion по status', () => {
    expect(invitationHistoryItemSchema.def.type).toBe('union');
    expect((invitationHistoryItemSchema.def as { discriminator?: unknown }).discriminator).toBe(
      'status',
    );
  });

  it.each([
    ['active', active],
    ['used', used],
    ['revoked', revoked],
    ['expired', expired],
  ])('T003, FR-021: состояние %s по таблице InvitationHistoryItem принимается', (_, item) => {
    expect(invitationHistoryItemSchema.parse(item)).toEqual(item);
  });

  it('T003, FR-023: used с usedByName: null (вступивший удалён) принимается', () => {
    const item = { ...used, usedByName: null };

    expect(invitationHistoryItemSchema.parse(item)).toEqual(item);
  });

  it('T003, FR-019, FR-023: createdByName: null (автор удалён) принимается в любом состоянии', () => {
    for (const item of [active, used, revoked, expired]) {
      const value = { ...item, createdByName: null };

      expect(invitationHistoryItemSchema.parse(value)).toEqual(value);
    }
  });

  it.each([
    ['active с usedAt', { ...active, usedAt: USED_AT }],
    ['active с revokedAt', { ...active, revokedAt: REVOKED_AT }],
    ['active с usedByName', { ...active, usedByName: 'Борис' }],
    ['used без usedAt', { ...used, usedAt: null }],
    ['used с revokedAt', { ...used, revokedAt: REVOKED_AT }],
    ['revoked без revokedAt', { ...revoked, revokedAt: null }],
    ['revoked с usedAt', { ...revoked, usedAt: USED_AT }],
    ['revoked с usedByName', { ...revoked, usedByName: 'Борис' }],
    ['expired с usedAt', { ...expired, usedAt: USED_AT }],
    ['expired с revokedAt', { ...expired, revokedAt: REVOKED_AT }],
    ['expired с usedByName', { ...expired, usedByName: 'Борис' }],
    ['неизвестный status', { ...active, status: 'pending' }],
  ])('T003, FR-021: нарушение таблицы — %s → ошибка разбора', (_, item) => {
    expect(invitationHistoryItemSchema.safeParse(item).success).toBe(false);
  });

  it.each([
    'id',
    'createdAt',
    'expiresAt',
    'createdByName',
    'usedAt',
    'revokedAt',
    'usedByName',
  ] as const)('T003: элемент без "%s" отклоняется', (key) => {
    expect(invitationHistoryItemSchema.safeParse(without(active, key)).success).toBe(false);
  });

  it('T003: id не UUID отклоняется', () => {
    expect(invitationHistoryItemSchema.safeParse({ ...active, id: 'not-a-uuid' }).success).toBe(
      false,
    );
  });

  it.each([
    ['без миллисекунд', '2026-01-01T10:00:00Z'],
    ['со смещением', '2026-01-01T13:00:00.000+03:00'],
    ['не ISO 8601', '01.01.2026'],
  ])('T003: дата %s отклоняется — ISO 8601, UTC, с миллисекундами и Z', (_, date) => {
    expect(invitationHistoryItemSchema.safeParse({ ...active, createdAt: date }).success).toBe(
      false,
    );
    expect(invitationHistoryItemSchema.safeParse({ ...active, expiresAt: date }).success).toBe(
      false,
    );
    expect(invitationHistoryItemSchema.safeParse({ ...used, usedAt: date }).success).toBe(false);
    expect(invitationHistoryItemSchema.safeParse({ ...revoked, revokedAt: date }).success).toBe(
      false,
    );
  });

  it('T003, FR-024, C13: .encode отбрасывает token, tokenHash, url, familyId, createdByProfileId, usedByProfileId, email и поле брони', () => {
    const encoded = invitationHistoryItemSchema.encode({
      ...used,
      token: 'fake-invitation-token',
      tokenHash: 'fake-hash',
      url: 'https://app.example.test/invite#fake-invitation-token',
      familyId: FAMILY_ID,
      createdByProfileId: PROFILE_ID,
      usedByProfileId: PROFILE_ID,
      email: FAKE_EMAIL,
      reservedByProfileId: PROFILE_ID,
    } as z.input<typeof invitationHistoryItemSchema>);

    expect(encoded).toEqual(used);
    expect(Object.keys(encoded).sort()).toEqual(Object.keys(used).sort());
  });

  // Имя, принятое до F5, — с пробелами по краям или из одних символов FR-043. Ответ отдаёт его как
  // хранится: обрезка и удаление невидимых — только на входе (F5 R-16, F7 research R-18).
  it.each([
    ['пробелы по краям', ' Анна '],
    ['только U+200B', '\u200B'],
  ])(
    'T003, F5 R-16, F7 R-18: E-6 не меняет имя на выходе — %s в createdByName и usedByName',
    (_, name) => {
      const item: InvitationHistoryItem = {
        ...used,
        status: 'used',
        createdByName: name,
        usedByName: name,
      };

      expect(invitationHistoryItemSchema.encode(item)).toEqual(item);
      expect(
        invitationHistoryResponseSchema.encode({ invitations: [item], nextCursor: null }),
      ).toEqual({ invitations: [item], nextCursor: null });
    },
  );
});

describe('T003 F7 InvitationHistoryQuery (E-6)', () => {
  it('T003: cursor отсутствует — принимается', () => {
    expect(invitationHistoryQuerySchema.parse({})).toEqual({});
  });

  it('T003: содержимое курсора не проверяется — 1 и 128 символов принимаются', () => {
    for (const cursor of ['%', 'c'.repeat(128)]) {
      expect(invitationHistoryQuerySchema.parse({ cursor })).toEqual({ cursor });
    }
  });

  it('T003: cursor "" → [{ path: "cursor", code: "too_small" }]', () => {
    expect(fieldsOf(invitationHistoryQuerySchema.safeParse({ cursor: '' }))).toEqual([
      { path: 'cursor', code: 'too_small' },
    ]);
  });

  it('T003: cursor 129 символов → [{ path: "cursor", code: "too_big" }]', () => {
    expect(fieldsOf(invitationHistoryQuerySchema.safeParse({ cursor: 'c'.repeat(129) }))).toEqual([
      { path: 'cursor', code: 'too_big' },
    ]);
  });
});

describe('T003 F7 InvitationHistoryResponse (E-6, FR-022)', () => {
  const item = {
    id: INVITATION_ID,
    createdAt: CREATED_AT,
    expiresAt: EXPIRES_AT,
    createdByName: 'Анна',
    status: 'active',
    usedAt: null,
    revokedAt: null,
    usedByName: null,
  };

  it('T003: { invitations, nextCursor: null } принимается, в том числе пустой', () => {
    expect(
      invitationHistoryResponseSchema.parse({ invitations: [item], nextCursor: null }),
    ).toEqual({ invitations: [item], nextCursor: null });
    expect(
      invitationHistoryResponseSchema.safeParse({ invitations: [], nextCursor: null }).success,
    ).toBe(true);
  });

  it('T003: nextCursor — строка до 128 символов', () => {
    const value = { invitations: [item], nextCursor: 'c'.repeat(128) };

    expect(invitationHistoryResponseSchema.parse(value)).toEqual(value);
  });

  it('T003: nextCursor 129 символов → [{ path: "nextCursor", code: "too_big" }]', () => {
    expect(
      fieldsOf(
        invitationHistoryResponseSchema.safeParse({
          invitations: [item],
          nextCursor: 'c'.repeat(129),
        }),
      ),
    ).toEqual([{ path: 'nextCursor', code: 'too_big' }]);
  });

  it('T003, FR-022: 50 приглашений принимаются, 51 → [{ path: "invitations", code: "too_big" }]', () => {
    expect(
      invitationHistoryResponseSchema.safeParse({
        invitations: Array.from({ length: 50 }, () => item),
        nextCursor: null,
      }).success,
    ).toBe(true);
    expect(
      fieldsOf(
        invitationHistoryResponseSchema.safeParse({
          invitations: Array.from({ length: 51 }, () => item),
          nextCursor: null,
        }),
      ),
    ).toEqual([{ path: 'invitations', code: 'too_big' }]);
  });

  it.each(['invitations', 'nextCursor'] as const)('T003: ответ без "%s" отклоняется', (key) => {
    expect(
      invitationHistoryResponseSchema.safeParse(
        without({ invitations: [item], nextCursor: null }, key),
      ).success,
    ).toBe(false);
  });
});

// F5 T004: specs/006-wishlist-access/contracts/api.md, «Невидимые символы», «Схемы
// `packages/shared`», «Примеры ошибок валидации»; research.md F5, R-16; FR-043…FR-045.

describe('F5 T004 DisplayName: невидимые символы (FR-043…FR-045)', () => {
  it('F5 T004, AC-18: "А\\u202EБ\\u200BВ" → "АБВ"', () => {
    expect(displayNameSchema.parse('А\u202EБ\u200BВ')).toBe('АБВ');
  });

  it('F5 T004, R-16: "\\u200B a" → "a"', () => {
    expect(displayNameSchema.parse('\u200B a')).toBe('a');
  });

  it('F5 T004, FR-045: 80 видимых символов с U+200B принимаются, 81 → too_big', () => {
    const name = 'а'.repeat(80);

    expect(displayNameSchema.parse(`${name.slice(0, 40)}\u200B${name.slice(40)}`)).toBe(name);
    expect(displayNameSchema.safeParse(`а${name}\u200B`).error?.issues.map((i) => i.code)).toEqual([
      'too_big',
    ]);
  });

  it.each(['\u200B\u202E', '\uFEFF '])('F5 T004, FR-045: %j → too_small', (value) => {
    expect(displayNameSchema.safeParse(value).error?.issues.map((i) => i.code)).toEqual([
      'too_small',
    ]);
  });

  it.each(['a\u200Cb', 'a\u200Db', 'a\u00ADb', '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'])(
    'F5 T004, FR-044: %j сохраняется',
    (value) => {
      expect(displayNameSchema.parse(value)).toBe(value);
    },
  );

  it('F5 T004, E-1: displayName очищается в registerBodySchema', () => {
    expect(
      registerBodySchema.parse({ ...registerBody, displayName: '\u200BАн\u202Eна ' }).displayName,
    ).toBe('Анна');
  });

  it('F5 T004, E-1: displayName из одних символов FR-043 отклоняется', () => {
    expect(
      registerBodySchema
        .safeParse({ ...registerBody, displayName: '\u200B\u2060' })
        .error?.issues.map((i) => ({ path: i.path.join('.'), code: i.code })),
    ).toEqual([{ path: 'displayName', code: 'too_small' }]);
  });

  it('F5 T004, E-3: displayName очищается в updateMeBodySchema', () => {
    expect(updateMeBodySchema.parse({ displayName: '\uFEFFАнна\u200F' })).toEqual({
      displayName: 'Анна',
    });
  });

  it('F5 T004, «Примеры ошибок валидации» E-3: { displayName: "\\uFEFF " } → too_small', () => {
    expect(
      updateMeBodySchema
        .safeParse({ displayName: '\uFEFF ' })
        .error?.issues.map((i) => ({ path: i.path.join('.'), code: i.code })),
    ).toEqual([{ path: 'displayName', code: 'too_small' }]);
  });

  it('F5 T004, E-10: displayName очищается в invitationAcceptBodySchema', () => {
    expect(
      invitationAcceptBodySchema.parse({ ...acceptBody, displayName: 'Бо\u200Bрис' }).displayName,
    ).toBe('Борис');
  });

  it('F5 T004, E-10: displayName из одних символов FR-043 отклоняется', () => {
    expect(
      invitationAcceptBodySchema
        .safeParse({ ...acceptBody, displayName: '\u202A\u202C' })
        .error?.issues.map((i) => ({ path: i.path.join('.'), code: i.code })),
    ).toEqual([{ path: 'displayName', code: 'too_small' }]);
  });
});

describe('F5 T004 DisplayNameValue: поле ответов (R-16)', () => {
  it('F5 T004, R-16: 1…80 без обрезки и удаления', () => {
    expect(displayNameValueSchema.parse(' Анна ')).toBe(' Анна ');
    expect(displayNameValueSchema.parse('\u200B')).toBe('\u200B');
    expect(displayNameValueSchema.parse('а'.repeat(80))).toBe('а'.repeat(80));
  });

  it('F5 T004, R-16: пустая строка и 81 символ отклоняются', () => {
    expect(displayNameValueSchema.safeParse('').error?.issues.map((i) => i.code)).toEqual([
      'too_small',
    ]);
    expect(
      displayNameValueSchema.safeParse('а'.repeat(81)).error?.issues.map((i) => i.code),
    ).toEqual(['too_big']);
  });

  it('F5 T004, R-16: meSchema.encode имени "\\u200B" (строка до F5) не меняет значение', () => {
    const value = { ...me, profile: { ...me.profile, displayName: '\u200B' } };

    expect(meSchema.encode(value as Parameters<typeof meSchema.encode>[0])).toEqual(value);
  });

  it('F5 T004, R-16: memberSchema.encode имени "\\u200B" (строка до F5) не меняет значение', () => {
    const value = { ...member, displayName: '\u200B' };

    expect(memberSchema.encode(value as Parameters<typeof memberSchema.encode>[0])).toEqual(value);
  });

  it('F5 T004, R-16: meSchema.encode имени с пробелами по краям не меняет значение', () => {
    const value = { ...me, profile: { ...me.profile, displayName: ' Анна ' } };

    expect(meSchema.encode(value as Parameters<typeof meSchema.encode>[0])).toEqual(value);
  });
});

// F7 T067: specs/005-admin-panel/contracts/api.md, «Имена на входе», «Примеры ошибок валидации»,
// «Схемы `packages/shared`»; research.md R-19; spec.md FR-043, FR-044, SC-012, US6 сценарии 3, 4,
// Edge Cases. Порядок обоих полей: stripInvisible → trim → min(1) → max(80) → управляющие символы.

/** Коды нарушений по порядку. */
function codesOf(result: z.ZodSafeParseResult<unknown>): string[] {
  return fieldsOf(result).map((field) => field.code);
}

// FR-044 F5: символы вне набора FR-043 F5 сохраняются.
const KEPT_FAMILY_NAMES = [
  ['U+200C', 'Се\u200Cмья'],
  ['U+200D', 'Се\u200Dмья'],
  ['U+00AD', 'Се\u00ADмья'],
  ['эмодзи «семья»', 'Семья \u{1F468}\u200D\u{1F469}\u200D\u{1F467}'],
] as const;

describe('F7 T067 FamilyNameInput: невидимые символы на входе (FR-043, R-19)', () => {
  it('T067 US6 сценарий 3, FR-043: "Семья\\u200B\\u202E" → "Семья"', () => {
    expect(familyNameInputSchema.parse('Семья\u200B\u202E')).toBe('Семья');
  });

  it('T067 FR-043, R-19: " \\u200BСемья " → "Семья" — удаление до обрезки', () => {
    expect(familyNameInputSchema.parse(' \u200BСемья ')).toBe('Семья');
  });

  it('T067 FR-043, FR-045 F5: 80 видимых символов с U+200B внутри принимаются, 81 → too_big — длина после удаления', () => {
    const name = 'с'.repeat(80);

    expect(familyNameInputSchema.parse(`${name.slice(0, 40)}\u200B${name.slice(40)}`)).toBe(name);
    expect(codesOf(familyNameInputSchema.safeParse(`с${name}\u200B`))).toEqual(['too_big']);
  });

  it.each([
    ['U+200B U+2060 и пробел', '\u200B\u2060 '],
    ['U+FEFF U+200B', '\uFEFF\u200B'],
  ])('T067 US6 сценарий 4, FR-043: только символы FR-043 F5 — %s → too_small', (_, value) => {
    expect(codesOf(familyNameInputSchema.safeParse(value))).toEqual(['too_small']);
  });

  it('T067 R-19, Edge Cases: "\\u200B\\u0000" → invalid_format — нулевой символ остаётся после удаления', () => {
    expect(codesOf(familyNameInputSchema.safeParse('\u200B\u0000'))).toEqual(['invalid_format']);
  });

  it('T067 R-19, Edge Cases: "\\u200B\\n" → too_small — перевод строки обрезан после удаления', () => {
    expect(codesOf(familyNameInputSchema.safeParse('\u200B\n'))).toEqual(['too_small']);
  });

  it.each(KEPT_FAMILY_NAMES)('T067 FR-044 F5: %s сохраняется', (_, value) => {
    expect(familyNameInputSchema.parse(value)).toBe(value);
  });

  it('T067 FR-043, E-1: registerBodySchema.familyName — "Семья\\u200B\\u202E" → "Семья", "\\uFEFF\\u200B" → too_small, "\\u200B\\u0000" → invalid_format', () => {
    expect(
      registerBodySchema.parse({ ...registerBody, familyName: 'Семья\u200B\u202E' }).familyName,
    ).toBe('Семья');
    expect(
      fieldsOf(registerBodySchema.safeParse({ ...registerBody, familyName: '\uFEFF\u200B' })),
    ).toEqual([{ path: 'familyName', code: 'too_small' }]);
    expect(
      fieldsOf(registerBodySchema.safeParse({ ...registerBody, familyName: '\u200B\u0000' })),
    ).toEqual([{ path: 'familyName', code: 'invalid_format' }]);
  });

  it('T067 FR-043, E-13: familyRenameInputSchema.name — "Семья\\u200B\\u202E" → "Семья", "\\u200B\\u2060 " → too_small, "\\u200B\\u0000" → invalid_format', () => {
    expect(familyRenameInputSchema.parse({ name: 'Семья\u200B\u202E' })).toEqual({
      name: 'Семья',
    });
    expect(fieldsOf(familyRenameInputSchema.safeParse({ name: '\u200B\u2060 ' }))).toEqual([
      { path: 'name', code: 'too_small' },
    ]);
    expect(fieldsOf(familyRenameInputSchema.safeParse({ name: '\u200B\u0000' }))).toEqual([
      { path: 'name', code: 'invalid_format' },
    ]);
  });

  it.each(KEPT_FAMILY_NAMES)(
    'T067 FR-044 F5: %s сохраняется в registerBodySchema и familyRenameInputSchema',
    (_, value) => {
      expect(registerBodySchema.parse({ ...registerBody, familyName: value }).familyName).toBe(
        value,
      );
      expect(familyRenameInputSchema.parse({ name: value })).toEqual({ name: value });
    },
  );
});

// FR-044: управляющие символы ASCII внутри значения после удаления и обрезки.
const CONTROL_DISPLAY_NAMES = [
  ['U+0000', 'a\u0000b'],
  ['ESC-последовательность', 'Имя\u001B[31m'],
  ['перевод строки внутри', 'Имя\nФамилия'],
  ['U+007F', 'a\u007Fb'],
] as const;

describe('F7 T067 DisplayName: управляющие символы на входе (FR-044, R-19)', () => {
  it.each(CONTROL_DISPLAY_NAMES)('T067 FR-044: %s → invalid_format', (_, value) => {
    expect(codesOf(displayNameSchema.safeParse(value))).toEqual(['invalid_format']);
  });

  it('T067 R-19, Edge Cases: "\\u200B\\u0000" → invalid_format — нулевой символ остаётся после удаления', () => {
    expect(codesOf(displayNameSchema.safeParse('\u200B\u0000'))).toEqual(['invalid_format']);
  });

  it('T067 R-19, Edge Cases: "\\u200B\\n" → too_small — перевод строки обрезан после удаления', () => {
    expect(codesOf(displayNameSchema.safeParse('\u200B\n'))).toEqual(['too_small']);
  });

  it('T067 R-19: "\\n Имя \\t" → "Имя" — управляющие символы по краям обрезаются', () => {
    expect(displayNameSchema.parse('\n Имя \t')).toBe('Имя');
  });

  it('T067 R-19, contracts «Имена на входе»: "\\u0000" + 80 × "a" → too_big и invalid_format — выполняются все проверки', () => {
    expect(codesOf(displayNameSchema.safeParse(`\u0000${'a'.repeat(80)}`))).toEqual([
      'too_big',
      'invalid_format',
    ]);
  });

  it.each(CONTROL_DISPLAY_NAMES)(
    'T067 FR-044, E-1: registerBodySchema.displayName %s → [{ displayName, invalid_format }]',
    (_, displayName) => {
      expect(fieldsOf(registerBodySchema.safeParse({ ...registerBody, displayName }))).toEqual([
        { path: 'displayName', code: 'invalid_format' },
      ]);
    },
  );

  it.each(CONTROL_DISPLAY_NAMES)(
    'T067 FR-044, E-3: updateMeBodySchema.displayName %s → [{ displayName, invalid_format }]',
    (_, displayName) => {
      expect(fieldsOf(updateMeBodySchema.safeParse({ displayName }))).toEqual([
        { path: 'displayName', code: 'invalid_format' },
      ]);
    },
  );

  it.each(CONTROL_DISPLAY_NAMES)(
    'T067 FR-044, E-10: invitationAcceptBodySchema.displayName %s → [{ displayName, invalid_format }]',
    (_, displayName) => {
      expect(
        fieldsOf(invitationAcceptBodySchema.safeParse({ ...acceptBody, displayName })),
      ).toEqual([{ path: 'displayName', code: 'invalid_format' }]);
    },
  );
});

describe('F7 T067 схемы ответов не меняются (FR-043, FR-044, R-19)', () => {
  // Строки, сохранённые до правки, отдаются как есть; тест проходит и до T069 (R-18).
  it.each(['a\u0000b', '\u200B'])(
    'T067 R-19: meSchema, memberSchema, familySchema, invitationHistoryItemSchema — .encode значения %j проходит и не меняет его',
    (value) => {
      const meValue = {
        ...me,
        profile: { ...me.profile, displayName: value },
        family: { ...me.family, name: value },
      };
      const memberValue = { ...member, displayName: value };
      const familyValue = { id: FAMILY_ID, name: value };
      const historyValue = {
        id: INVITATION_ID,
        createdAt: CREATED_AT,
        expiresAt: EXPIRES_AT,
        createdByName: value,
        status: 'used',
        usedAt: CREATED_AT,
        revokedAt: null,
        usedByName: value,
      };

      expect(meSchema.encode(meValue as Parameters<typeof meSchema.encode>[0])).toEqual(meValue);
      expect(memberSchema.encode(memberValue as Parameters<typeof memberSchema.encode>[0])).toEqual(
        memberValue,
      );
      expect(familySchema.encode(familyValue)).toEqual(familyValue);
      expect(
        invitationHistoryItemSchema.encode(
          historyValue as Parameters<typeof invitationHistoryItemSchema.encode>[0],
        ),
      ).toEqual(historyValue);
    },
  );
});
