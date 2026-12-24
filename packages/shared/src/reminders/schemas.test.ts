import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
  hideReminderInputSchema,
  reminderSchema,
  remindersQuerySchema,
  remindersResponseSchema,
} from './schemas.js';

// F15 T003: specs/008-event-reminders/contracts/api.md, «Типы», «Ошибки валидации»,
// «Схемы `packages/shared`»; research.md, R-4, R-7; FR-012, FR-013, FR-029, N-SEC-03.
// Значения фиктивные (C14).

const EVENT_ID = '66666666-6666-4666-8666-666666666666';
const WISHLIST_ID = '77777777-7777-4777-8777-777777777777';
const OTHER_ID = '88888888-8888-4888-8888-888888888888';

const reminder = {
  eventId: EVENT_ID,
  eventTitle: 'День рождения',
  yearly: true,
  occurrenceDate: '2027-02-28',
  daysLeft: 14,
  ownerDisplayName: 'Анна',
  wishlists: [{ id: WISHLIST_ID, title: 'Книги' }],
};

const hideInput = { today: '2027-02-14', occurrenceDate: '2027-02-28' };

type Field = { path: string; code: string };

/** `fields` конверта: путь через точку и код каждого нарушения. */
function fieldsOf(result: z.ZodSafeParseResult<unknown>): Field[] {
  if (result.success) return [];
  return result.error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    code: issue.code,
  }));
}

const INVALID_DATES = [
  ['2027-02-29', 'invalid_format'],
  ['x', 'invalid_format'],
  ['', 'invalid_format'],
  ['2027-02-14T00:00:00Z', 'invalid_format'],
  ['1899-12-31', 'too_small'],
  ['2101-01-01', 'too_big'],
] as const;

const BOUNDARY_DATES = ['1900-01-01', '2100-12-31', '2028-02-29'];

describe('F15 T003 RemindersQuery, RM-1 (R-4, N-SEC-03)', () => {
  it('F15 T003, R-4: без today → invalid_type', () => {
    expect(fieldsOf(remindersQuerySchema.safeParse({}))).toEqual([
      { path: 'today', code: 'invalid_type' },
    ]);
  });

  it.each(INVALID_DATES)('F15 T003, R-4: today %j → %s', (today, code) => {
    expect(fieldsOf(remindersQuerySchema.safeParse({ today }))).toEqual([{ path: 'today', code }]);
  });

  it.each(BOUNDARY_DATES)('F15 T003, R-4: today %s принимается', (today) => {
    expect(remindersQuerySchema.parse({ today })).toEqual({ today });
  });

  it('F15 T003, N-SEC-03: поля вне схемы отбрасываются', () => {
    expect(remindersQuerySchema.parse({ today: '2027-02-14', profileId: OTHER_ID })).toEqual({
      today: '2027-02-14',
    });
  });
});

describe('F15 T003 HideReminderInput, RM-2 (R-4, N-SEC-03)', () => {
  it('F15 T003: тело из контракта принимается, поля вне схемы отбрасываются', () => {
    expect(
      hideReminderInputSchema.parse({ ...hideInput, recipientProfileId: OTHER_ID, offsetDays: 3 }),
    ).toEqual(hideInput);
  });

  describe.each(['today', 'occurrenceDate'] as const)('поле %s', (field) => {
    it(`F15 T003: без ${field} → invalid_type`, () => {
      const body: Partial<typeof hideInput> = { ...hideInput };
      delete body[field];

      expect(fieldsOf(hideReminderInputSchema.safeParse(body))).toEqual([
        { path: field, code: 'invalid_type' },
      ]);
    });

    it.each(INVALID_DATES)(`F15 T003: ${field} %j → %s`, (date, code) => {
      expect(fieldsOf(hideReminderInputSchema.safeParse({ ...hideInput, [field]: date }))).toEqual([
        { path: field, code },
      ]);
    });

    it.each(BOUNDARY_DATES)(`F15 T003: ${field} %s принимается`, (date) => {
      const body = { ...hideInput, [field]: date };

      expect(hideReminderInputSchema.parse(body)).toEqual(body);
    });
  });
});

describe('F15 T003 Reminder (FR-012, FR-013, FR-029)', () => {
  it('F15 T003, FR-029: ключи — ровно поля контракта', () => {
    expect(Object.keys(reminderSchema.shape).sort()).toEqual(
      [
        'daysLeft',
        'eventId',
        'eventTitle',
        'occurrenceDate',
        'ownerDisplayName',
        'wishlists',
        'yearly',
      ].sort(),
    );
  });

  it.each(Object.keys(reminder))('F15 T003, FR-012: без %s → invalid_type', (key) => {
    const body: Record<string, unknown> = { ...reminder };
    delete body[key];

    expect(fieldsOf(reminderSchema.safeParse(body))).toEqual([{ path: key, code: 'invalid_type' }]);
  });

  it.each([0, 3, 14])('F15 T003, FR-013: daysLeft %d принимается', (daysLeft) => {
    expect(reminderSchema.parse({ ...reminder, daysLeft })).toEqual({ ...reminder, daysLeft });
  });

  it.each([
    [-1, 'too_small'],
    [15, 'too_big'],
    [1.5, 'invalid_type'],
    ['14', 'invalid_type'],
  ])('F15 T003, FR-013: daysLeft %j → %s', (daysLeft, code) => {
    expect(fieldsOf(reminderSchema.safeParse({ ...reminder, daysLeft }))).toEqual([
      { path: 'daysLeft', code },
    ]);
  });

  it('F15 T003, FR-012: wishlists пуст → too_small', () => {
    expect(fieldsOf(reminderSchema.safeParse({ ...reminder, wishlists: [] }))).toEqual([
      { path: 'wishlists', code: 'too_small' },
    ]);
  });

  it('F15 T003, FR-012: несколько вишлистов сохраняют порядок', () => {
    const wishlists = [
      { id: OTHER_ID, title: 'Игры' },
      { id: WISHLIST_ID, title: 'Книги' },
    ];

    expect(reminderSchema.parse({ ...reminder, wishlists }).wishlists).toEqual(wishlists);
  });

  it('F15 T003: occurrenceDate 2101-01-05 допустима — без границ', () => {
    const body = { ...reminder, occurrenceDate: '2101-01-05' };

    expect(reminderSchema.encode(body)).toEqual(body);
  });

  it('F15 T003: occurrenceDate 2027-02-29 → invalid_format', () => {
    expect(
      fieldsOf(reminderSchema.safeParse({ ...reminder, occurrenceDate: '2027-02-29' })),
    ).toEqual([{ path: 'occurrenceDate', code: 'invalid_format' }]);
  });
});

describe('F15 T003 RemindersResponse (R-7, FR-029)', () => {
  it('F15 T003, R-7: пустой список принимается', () => {
    expect(remindersResponseSchema.parse({ reminders: [] })).toEqual({ reminders: [] });
  });

  it('F15 T003, FR-029: .encode отбрасывает поля вне схемы на всех уровнях', () => {
    const source = {
      reminders: [
        {
          ...reminder,
          familyId: OTHER_ID,
          ownerProfileId: OTHER_ID,
          reservedBy: OTHER_ID,
          wishlists: [{ id: WISHLIST_ID, title: 'Книги', isOpen: true, recipients: [OTHER_ID] }],
        },
      ],
      hiddenCount: 1,
    };

    expect(remindersResponseSchema.encode(source)).toEqual({ reminders: [reminder] });
  });
});
