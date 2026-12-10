import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
  EVENT_DATE_MAX,
  EVENT_DATE_MIN,
  EVENT_LIMIT,
  EVENT_TYPES,
  defaultYearly,
  eventDateSchema,
  eventInputSchema,
  eventSchema,
  eventTitleSchema,
  eventTypeSchema,
  eventsResponseSchema,
} from './schemas.js';

// T002: contracts/api.md, «Типы», «Схемы `packages/shared`», «Примеры ошибок валидации»;
// research.md, R-8, R-9; FR-031, FR-049. Значения фиктивные (C14).

const EVENT_ID = '66666666-6666-4666-8666-666666666666';
const OTHER_ID = '77777777-7777-4777-8777-777777777777';
const CREATED_AT = '2026-01-01T10:00:00.000Z';

const event = {
  id: EVENT_ID,
  type: 'birthday',
  title: 'День рождения',
  date: '2027-03-15',
  yearly: true,
  createdAt: CREATED_AT,
};

const input = { type: 'custom', title: 'A', date: '2027-01-01', yearly: false };

type Field = { path: string; code: string };

/** `fields` конверта: путь через точку и код каждого нарушения. */
function fieldsOf(result: z.ZodSafeParseResult<unknown>): Field[] {
  if (result.success) return [];
  return result.error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    code: issue.code,
  }));
}

function codesOf(result: z.ZodSafeParseResult<unknown>): string[] {
  return fieldsOf(result).map((field) => field.code);
}

describe('T002 константы (D-17, R-8)', () => {
  it('T002, D-17: EVENT_LIMIT — 50', () => {
    expect(EVENT_LIMIT).toBe(50);
  });

  it('T002, R-8: границы даты — 1900-01-01…2100-12-31', () => {
    expect(EVENT_DATE_MIN).toBe('1900-01-01');
    expect(EVENT_DATE_MAX).toBe('2100-12-31');
  });

  it('T002, R-9: EVENT_TYPES — birthday, anniversary, custom', () => {
    expect([...EVENT_TYPES]).toEqual(['birthday', 'anniversary', 'custom']);
  });
});

describe('T002 EventType (R-9)', () => {
  it.each(['birthday', 'anniversary', 'custom'])('T002, R-9: %s принимается', (type) => {
    expect(eventTypeSchema.parse(type)).toBe(type);
  });

  it.each(['holiday', ''])('T002, R-9: %j → invalid_value', (type) => {
    expect(codesOf(eventTypeSchema.safeParse(type))).toEqual(['invalid_value']);
  });
});

describe('T002 EventTitle (FR-031, R-9)', () => {
  it('T002, FR-031: пробелы по краям обрезаются', () => {
    expect(eventTitleSchema.parse('  Юбилей  ')).toBe('Юбилей');
  });

  it('T002, FR-031: "   " → too_small', () => {
    expect(codesOf(eventTitleSchema.safeParse('   '))).toEqual(['too_small']);
  });

  it('T002, FR-031: 200 символов после обрезки принимается', () => {
    const title = 'с'.repeat(200);

    expect(eventTitleSchema.parse(`  ${title}  `)).toBe(title);
  });

  it('T002, FR-031: 201 символ → too_big', () => {
    expect(codesOf(eventTitleSchema.safeParse('с'.repeat(201)))).toEqual(['too_big']);
  });

  it.each([
    ['U+0000', 'a\u0000b'],
    ['U+007F', 'a\u007Fb'],
  ])('T002, R-9: название с %s → invalid_format', (_case, title) => {
    expect(codesOf(eventTitleSchema.safeParse(title))).toEqual(['invalid_format']);
  });
});

describe('T002 EventDate (R-8)', () => {
  it.each(['2028-02-29', '1900-01-01', '2100-12-31'])('T002, R-8: %s принимается', (date) => {
    expect(eventDateSchema.parse(date)).toBe(date);
  });

  it.each(['2027-02-29', '2027-13-01', '27-01-01'])('T002, R-8: %s → invalid_format', (date) => {
    expect(codesOf(eventDateSchema.safeParse(date))).toEqual(['invalid_format']);
  });

  it('T002, R-8: 1899-12-31 → too_small', () => {
    expect(codesOf(eventDateSchema.safeParse('1899-12-31'))).toEqual(['too_small']);
  });

  it('T002, R-8: 2101-01-01 → too_big', () => {
    expect(codesOf(eventDateSchema.safeParse('2101-01-01'))).toEqual(['too_big']);
  });

  it('T002, R-8: прошедшая дата схемой не отклоняется — правило в API', () => {
    expect(eventInputSchema.safeParse({ ...input, date: '2000-01-01' }).success).toBe(true);
  });
});

describe('T002 EventInput (FR-031)', () => {
  it('T002, FR-031: тело со всеми полями принимается, поля вне схемы отбрасываются', () => {
    const parsed = eventInputSchema.parse({
      ...input,
      title: '  A  ',
      familyId: OTHER_ID,
      profileId: OTHER_ID,
    });

    expect(parsed).toEqual(input);
  });

  it('T002, FR-031: yearly отсутствует → invalid_type', () => {
    const body: Partial<typeof input> = { ...input };
    delete body.yearly;

    expect(fieldsOf(eventInputSchema.safeParse(body))).toEqual([
      { path: 'yearly', code: 'invalid_type' },
    ]);
  });

  it.each([
    [
      { type: 'holiday', title: 'A', date: '2027-01-01', yearly: false },
      [{ path: 'type', code: 'invalid_value' }],
    ],
    [
      { type: 'custom', title: 'A', date: '2027-02-29', yearly: false },
      [{ path: 'date', code: 'invalid_format' }],
    ],
    [
      { type: 'custom', title: 'A', date: '2027-01-01' },
      [{ path: 'yearly', code: 'invalid_type' }],
    ],
  ])('T002, «Примеры ошибок валидации» EV-2: %j → %j', (body, fields) => {
    expect(fieldsOf(eventInputSchema.safeParse(body))).toEqual(fields);
  });
});

describe('T002 Event (R-13 F2)', () => {
  it('T002: ключи — ровно id, type, title, date, yearly, createdAt', () => {
    expect(Object.keys(eventSchema.shape).sort()).toEqual(
      ['createdAt', 'date', 'id', 'title', 'type', 'yearly'].sort(),
    );
  });

  it('T002: событие из контракта принимается', () => {
    expect(eventSchema.parse(event)).toEqual(event);
  });

  it('T002: .encode отбрасывает familyId, profileId', () => {
    const encoded = eventSchema.encode({
      ...event,
      familyId: OTHER_ID,
      profileId: OTHER_ID,
    } as z.input<typeof eventSchema>);

    expect(encoded).toEqual(event);
  });

  it('T002, R-4: EventsResponse — не больше EVENT_LIMIT', () => {
    const events = Array.from({ length: EVENT_LIMIT }, () => event);

    expect(eventsResponseSchema.safeParse({ events }).success).toBe(true);
    expect(eventsResponseSchema.safeParse({ events: [...events, event] }).success).toBe(false);
  });
});

describe('T002 defaultYearly (FR-049, R-9)', () => {
  it.each([
    ['birthday', true],
    ['anniversary', true],
    ['custom', false],
  ] as const)('T002, FR-049: %s → %s', (type, yearly) => {
    expect(defaultYearly(type)).toBe(yearly);
  });
});

// F5 T004: specs/006-wishlist-access/contracts/api.md, «Невидимые символы»; research.md F5, R-16;
// FR-043…FR-045. Правила — как `title` желания.

describe('F5 T004 EventInput.title: невидимые символы (FR-043…FR-045)', () => {
  it('F5 T004, AC-18: "А\\u202EБ\\u200BВ" → "АБВ"', () => {
    expect(eventInputSchema.parse({ ...input, title: 'А\u202EБ\u200BВ' })).toMatchObject({
      title: 'АБВ',
    });
  });

  it('F5 T004, R-16: "\\u200B a" → "a"', () => {
    expect(eventInputSchema.parse({ ...input, title: '\u200B a' })).toMatchObject({ title: 'a' });
  });

  it('F5 T004, FR-045: 200 видимых символов с U+200B принимаются, 201 → too_big', () => {
    const title = 'д'.repeat(200);

    expect(eventInputSchema.parse({ ...input, title: `${title}\u200B` })).toMatchObject({ title });
    expect(fieldsOf(eventInputSchema.safeParse({ ...input, title: `д${title}\u200B` }))).toEqual([
      { path: 'title', code: 'too_big' },
    ]);
  });

  it.each(['\u200B\u202E', '\uFEFF '])('F5 T004, FR-045: title %j → too_small', (title) => {
    expect(fieldsOf(eventInputSchema.safeParse({ ...input, title }))).toEqual([
      { path: 'title', code: 'too_small' },
    ]);
  });

  it('F5 T004, Edge Cases: U+0000 → invalid_format', () => {
    expect(fieldsOf(eventInputSchema.safeParse({ ...input, title: 'a\u0000b' }))).toEqual([
      { path: 'title', code: 'invalid_format' },
    ]);
  });

  it.each(['a\u200Cb', 'a\u200Db', 'a\u00ADb', '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'])(
    'F5 T004, FR-044: %j сохраняется',
    (title) => {
      expect(eventInputSchema.parse({ ...input, title })).toMatchObject({ title });
    },
  );
});
