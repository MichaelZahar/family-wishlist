import { describe, expect, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';

import * as shared from '../index.js';
import {
  CHILD_PROFILES_MAX,
  childProfileCreateInputSchema,
  childProfileManagerInputSchema,
  childProfileManagerSchema,
  childProfileRenameInputSchema,
  childProfileSchema,
  childProfilesResponseSchema,
  type ChildProfile,
  type ChildProfileCreateInput,
  type ChildProfileManager,
  type ChildProfileManagerInput,
  type ChildProfileRenameInput,
  type ChildProfilesResponse,
} from './children.js';

// F8 T003: specs/007-child-profiles/contracts/api.md, «Типы», «Схемы `packages/shared`», «Примеры
// ошибок валидации»; research.md, R-1, R-4, R-10; FR-002, FR-006, FR-035; AC-18.
// Значения фиктивные (C14).

const CHILD_ID = '11111111-1111-4111-8111-111111111111';
const MANAGER_ID = '22222222-2222-4222-8222-222222222222';
const FAMILY_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';
const CREATED_AT = '2026-01-01T10:00:00.000Z';

const manager = { profileId: MANAGER_ID, displayName: 'Борис' };
const child = { id: CHILD_ID, displayName: 'Маша', manager };

type Field = { path: string; code: string };

/** `fields` конверта: путь через точку и код каждого нарушения. */
function fieldsOf(result: z.ZodSafeParseResult<unknown>): Field[] {
  if (result.success) return [];
  return result.error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    code: issue.code,
  }));
}

/** Ключи схемы объекта по алфавиту. */
function keysOf(schema: { shape: Record<string, unknown> }): string[] {
  return Object.keys(schema.shape).sort();
}

function childAt(index: number): ChildProfile {
  const suffix = String(index).padStart(12, '0');
  return { id: `55555555-5555-4555-8555-${suffix}`, displayName: `Ребёнок ${index}`, manager };
}

describe('F8 T003 CHILD_PROFILES_MAX (R-CHD-07, FR-005)', () => {
  it('F8 T003, FR-005: CHILD_PROFILES_MAX === 20', () => {
    expect(CHILD_PROFILES_MAX).toBe(20);
  });
});

describe('F8 T003 ChildProfileCreateInput — { displayName: DisplayName, managerProfileId: uuid } (CH-2)', () => {
  it('F8 T003, FR-001: пример принимается', () => {
    expect(
      childProfileCreateInputSchema.parse({ displayName: 'Маша', managerProfileId: MANAGER_ID }),
    ).toEqual({ displayName: 'Маша', managerProfileId: MANAGER_ID });
  });

  it.each<[string, unknown, Field[]]>([
    [
      '{ "displayName": "  ", "managerProfileId": "<uuid>" }',
      { displayName: '  ', managerProfileId: MANAGER_ID },
      [{ path: 'displayName', code: 'too_small' }],
    ],
    [
      '{ "displayName": "<81 символ>", "managerProfileId": "<uuid>" }',
      { displayName: 'а'.repeat(81), managerProfileId: MANAGER_ID },
      [{ path: 'displayName', code: 'too_big' }],
    ],
    [
      '{ "displayName": "\\u200B\\u202E", "managerProfileId": "<uuid>" }',
      { displayName: '\u200B\u202E', managerProfileId: MANAGER_ID },
      [{ path: 'displayName', code: 'too_small' }],
    ],
    [
      '{ "displayName": "Маша" }',
      { displayName: 'Маша' },
      [{ path: 'managerProfileId', code: 'invalid_type' }],
    ],
    [
      '{ "displayName": "Маша", "managerProfileId": "x" }',
      { displayName: 'Маша', managerProfileId: 'x' },
      [{ path: 'managerProfileId', code: 'invalid_format' }],
    ],
  ])('F8 T003, «Примеры ошибок валидации» CH-2 %s → ровно указанные fields', (_, body, fields) => {
    expect(fieldsOf(childProfileCreateInputSchema.safeParse(body))).toEqual(fields);
  });

  it('F8 T003, AC-18: "Ма\\u202Eша" → "Маша"', () => {
    expect(
      childProfileCreateInputSchema.parse({
        displayName: 'Ма\u202Eша',
        managerProfileId: MANAGER_ID,
      }).displayName,
    ).toBe('Маша');
  });

  it('F8 T003, FR-006: имя обрезается', () => {
    expect(
      childProfileCreateInputSchema.parse({ displayName: '  Маша ', managerProfileId: MANAGER_ID })
        .displayName,
    ).toBe('Маша');
  });

  it('F8 T003, FR-006: 80 видимых символов с U+200B внутри принимаются, 81 видимый → too_big', () => {
    const name = 'а'.repeat(80);

    expect(
      childProfileCreateInputSchema.parse({
        displayName: `${name.slice(0, 40)}\u200B${name.slice(40)}`,
        managerProfileId: MANAGER_ID,
      }).displayName,
    ).toBe(name);
    expect(
      fieldsOf(
        childProfileCreateInputSchema.safeParse({
          displayName: `а${name}\u200B`,
          managerProfileId: MANAGER_ID,
        }),
      ),
    ).toEqual([{ path: 'displayName', code: 'too_big' }]);
  });

  it.each([
    ['U+0000', 'a\u0000b'],
    ['U+007F', 'a\u007Fb'],
  ])(
    'F8 T003, FR-006, F7 FR-044: управляющий символ ASCII %s → [{ path: "displayName", code: "invalid_format" }]',
    (_, displayName) => {
      expect(
        fieldsOf(
          childProfileCreateInputSchema.safeParse({ displayName, managerProfileId: MANAGER_ID }),
        ),
      ).toEqual([{ path: 'displayName', code: 'invalid_format' }]);
    },
  );

  it('F8 T003, FR-002: familyId, userId, language, avatarUrl в теле отбрасываются', () => {
    expect(
      childProfileCreateInputSchema.parse({
        displayName: 'Маша',
        managerProfileId: MANAGER_ID,
        familyId: FAMILY_ID,
        userId: USER_ID,
        language: 'en',
        avatarUrl: 'https://example.test/a.png',
      }),
    ).toEqual({ displayName: 'Маша', managerProfileId: MANAGER_ID });
  });

  it('F8 T003: ключи схемы ровно displayName, managerProfileId', () => {
    expect(keysOf(childProfileCreateInputSchema)).toEqual(['displayName', 'managerProfileId']);
  });
});

describe('F8 T003 ChildProfileRenameInput — { displayName: DisplayName } (CH-3)', () => {
  it('F8 T003, «Примеры ошибок валидации» CH-3 {} → [{ path: "displayName", code: "invalid_type" }]', () => {
    expect(fieldsOf(childProfileRenameInputSchema.safeParse({}))).toEqual([
      { path: 'displayName', code: 'invalid_type' },
    ]);
  });

  it('F8 T003, AC-18: "Ма\\u202Eша" → "Маша"', () => {
    expect(childProfileRenameInputSchema.parse({ displayName: 'Ма\u202Eша' })).toEqual({
      displayName: 'Маша',
    });
  });

  it.each<[string, Field[]]>([
    ['  ', [{ path: 'displayName', code: 'too_small' }]],
    ['а'.repeat(81), [{ path: 'displayName', code: 'too_big' }]],
    ['a\u0000b', [{ path: 'displayName', code: 'invalid_format' }]],
  ])('F8 T003, FR-006: displayName %j → %j', (displayName, fields) => {
    expect(fieldsOf(childProfileRenameInputSchema.safeParse({ displayName }))).toEqual(fields);
  });

  it('F8 T003: ключи схемы ровно displayName', () => {
    expect(keysOf(childProfileRenameInputSchema)).toEqual(['displayName']);
  });
});

describe('F8 T003 ChildProfileManagerInput — { managerProfileId: uuid } (CH-4)', () => {
  it('F8 T003: пример принимается', () => {
    expect(childProfileManagerInputSchema.parse({ managerProfileId: MANAGER_ID })).toEqual({
      managerProfileId: MANAGER_ID,
    });
  });

  it('F8 T003, «Примеры ошибок валидации» CH-4 { "managerProfileId": 1 } → [{ path: "managerProfileId", code: "invalid_type" }]', () => {
    expect(fieldsOf(childProfileManagerInputSchema.safeParse({ managerProfileId: 1 }))).toEqual([
      { path: 'managerProfileId', code: 'invalid_type' },
    ]);
  });

  it('F8 T003: managerProfileId не UUID → invalid_format', () => {
    expect(fieldsOf(childProfileManagerInputSchema.safeParse({ managerProfileId: 'x' }))).toEqual([
      { path: 'managerProfileId', code: 'invalid_format' },
    ]);
  });

  it('F8 T003, FR-002: поля вне схемы отбрасываются', () => {
    expect(
      childProfileManagerInputSchema.parse({ managerProfileId: MANAGER_ID, familyId: FAMILY_ID }),
    ).toEqual({ managerProfileId: MANAGER_ID });
  });
});

describe('F8 T003 ChildProfileManager (R-10)', () => {
  it('F8 T003: ключи ровно profileId, displayName', () => {
    expect(keysOf(childProfileManagerSchema)).toEqual(['displayName', 'profileId']);
  });

  it('F8 T003: пример принимается и кодируется без изменений', () => {
    expect(childProfileManagerSchema.parse(manager)).toEqual(manager);
    expect(childProfileManagerSchema.encode(manager)).toEqual(manager);
  });

  it('F8 T003: profileId не UUID отклоняется', () => {
    expect(childProfileManagerSchema.safeParse({ ...manager, profileId: 'x' }).success).toBe(false);
  });
});

describe('F8 T003 ChildProfile (R-10, FR-035, I-8)', () => {
  it('F8 T003: ключи ровно id, displayName, manager', () => {
    expect(keysOf(childProfileSchema)).toEqual(['displayName', 'id', 'manager']);
  });

  it('F8 T003: пример принимается и кодируется без изменений', () => {
    expect(childProfileSchema.parse(child)).toEqual(child);
    expect(childProfileSchema.encode(child)).toEqual(child);
  });

  it('F8 T003, R-CHD-06: manager: null не проходит — «manager не бывает null»', () => {
    expect(childProfileSchema.safeParse({ ...child, manager: null }).success).toBe(false);
  });

  it('F8 T003: id не UUID отклоняется', () => {
    expect(childProfileSchema.safeParse({ ...child, id: 'x' }).success).toBe(false);
  });

  it('F8 T003, FR-035, C13: .encode отбрасывает language, createdAt, familyId, userId и поле брони', () => {
    const encoded = childProfileSchema.encode({
      ...child,
      language: 'ru',
      createdAt: CREATED_AT,
      familyId: FAMILY_ID,
      userId: USER_ID,
      reservedByProfileId: MANAGER_ID,
      manager: { ...manager, language: 'ru', familyId: FAMILY_ID, userId: USER_ID },
    } as z.input<typeof childProfileSchema>);

    expect(encoded).toEqual(child);
  });

  it('F8 T003, F5 R-16: displayName ответа из одних символов FR-043 (строка до F5) сериализуется без изменений', () => {
    const value = {
      ...child,
      displayName: '\u200B',
      manager: { ...manager, displayName: '\u200B' },
    };

    expect(childProfileSchema.encode(value)).toEqual(value);
  });

  it('F8 T003, F5 R-16: displayName ответа с пробелами по краям не обрезается', () => {
    const value = { ...child, displayName: ' Маша ' };

    expect(childProfileSchema.encode(value)).toEqual(value);
  });
});

describe('F8 T003 ChildProfilesResponse — { children: ChildProfile[] }, ≤ 20 (CH-1)', () => {
  it('F8 T003: ключи ровно children', () => {
    expect(keysOf(childProfilesResponseSchema)).toEqual(['children']);
  });

  it('F8 T003: пустой список принимается', () => {
    expect(childProfilesResponseSchema.parse({ children: [] })).toEqual({ children: [] });
  });

  it('F8 T003, FR-005: 20 элементов принимаются', () => {
    const children = Array.from({ length: CHILD_PROFILES_MAX }, (_, i) => childAt(i));

    expect(childProfilesResponseSchema.parse({ children })).toEqual({ children });
  });

  it('F8 T003, FR-005: 21 элемент → [{ path: "children", code: "too_big" }]', () => {
    const children = Array.from({ length: 21 }, (_, i) => childAt(i));

    expect(fieldsOf(childProfilesResponseSchema.safeParse({ children }))).toEqual([
      { path: 'children', code: 'too_big' },
    ]);
  });

  it('F8 T003, Edge Cases: одинаковые имена у двух элементов допустимы', () => {
    const children = [
      { ...childAt(1), displayName: 'Маша' },
      { ...childAt(2), displayName: 'Маша' },
    ];

    expect(childProfilesResponseSchema.parse({ children })).toEqual({ children });
  });

  it('F8 T003, FR-035: .encode отбрасывает поля вне схемы у элементов', () => {
    const encoded = childProfilesResponseSchema.encode({
      children: [{ ...child, language: 'ru', familyId: FAMILY_ID }],
    } as unknown as z.input<typeof childProfilesResponseSchema>);

    expect(encoded).toEqual({ children: [child] });
  });
});

describe('F8 T003 типы контракта', () => {
  it('F8 T003: типы совпадают с таблицей «Типы»', () => {
    expectTypeOf<ChildProfileManager>().toEqualTypeOf<{ profileId: string; displayName: string }>();
    expectTypeOf<ChildProfile>().toEqualTypeOf<{
      id: string;
      displayName: string;
      manager: { profileId: string; displayName: string };
    }>();
    expectTypeOf<ChildProfilesResponse>().toEqualTypeOf<{ children: ChildProfile[] }>();
    expectTypeOf<ChildProfileCreateInput>().toEqualTypeOf<{
      displayName: string;
      managerProfileId: string;
    }>();
    expectTypeOf<ChildProfileRenameInput>().toEqualTypeOf<{ displayName: string }>();
    expectTypeOf<ChildProfileManagerInput>().toEqualTypeOf<{ managerProfileId: string }>();
  });

  it('F8 T003: реэкспорт из packages/shared/src/index.ts', () => {
    expect(shared.CHILD_PROFILES_MAX).toBe(20);
    expect(shared.childProfileManagerSchema).toBe(childProfileManagerSchema);
    expect(shared.childProfileSchema).toBe(childProfileSchema);
    expect(shared.childProfilesResponseSchema).toBe(childProfilesResponseSchema);
    expect(shared.childProfileCreateInputSchema).toBe(childProfileCreateInputSchema);
    expect(shared.childProfileRenameInputSchema).toBe(childProfileRenameInputSchema);
    expect(shared.childProfileManagerInputSchema).toBe(childProfileManagerInputSchema);
  });
});
