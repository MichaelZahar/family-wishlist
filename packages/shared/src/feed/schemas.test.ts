import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  FEED_PAGE_SIZE,
  feedCountResponseSchema,
  feedEntrySchema,
  feedQuerySchema,
  feedResponseSchema,
  feedViewedInputSchema,
  WISH_FIELDS,
} from './schemas.js';

// F14 T004: specs/009-updates-feed/contracts/api.md, «Типы», «Ошибки валидации»,
// «Схемы `packages/shared`»; FR-003, FR-006, FR-017, FR-018, N-SEC-03.
// Значения фиктивные (C14).

const ENTRY_ID = '66666666-6666-4666-8666-666666666666';
const WISHLIST_ID = '77777777-7777-4777-8777-777777777777';
const OTHER_ID = '88888888-8888-4888-8888-888888888888';

const base = {
  id: ENTRY_ID,
  time: '2027-02-14T09:30:00.120Z',
  ownerDisplayName: 'Анна',
  wishlists: [{ id: WISHLIST_ID, title: 'Книги' }],
};
const opened = { ...base, type: 'wishlist_opened' };
const added = {
  ...base,
  type: 'wish_added',
  wishCount: 5,
  wishTitles: ['Атлас', 'Лупа', 'Глобус'],
};
const updated = {
  ...base,
  type: 'wish_updated',
  wishTitle: 'Атлас мира',
  changedFields: ['url', 'price'],
};
const removed = { ...base, type: 'wish_removed', wishTitle: 'Атлас мира' };

const KINDS = [
  ['wishlist_opened', opened],
  ['wish_added', added],
  ['wish_updated', updated],
  ['wish_removed', removed],
] as const;

const response = {
  entries: [updated],
  nextCursor: null,
  asOf: '2027-02-14T10:00:00.004Z',
  viewedAt: '2027-02-13T18:12:45.300Z',
};

type Field = { path: string; code: string };

/** `fields` конверта: путь через точку и код каждого нарушения. */
function fieldsOf(result: z.ZodSafeParseResult<unknown>): Field[] {
  if (result.success) return [];
  return result.error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    code: issue.code,
  }));
}

describe('F14 T004 WISH_FIELDS, FEED_PAGE_SIZE', () => {
  it('F14 T004, FR-003: семь полей в порядке WishField', () => {
    expect(WISH_FIELDS).toEqual([
      'title',
      'description',
      'url',
      'price',
      'currency',
      'imageUrl',
      'store',
    ]);
  });

  it('F14 T004: страница — 50 записей', () => {
    expect(FEED_PAGE_SIZE).toBe(50);
  });
});

describe('F14 T004 feedQuerySchema, FD-1 (N-SEC-03)', () => {
  it('F14 T004: cursor необязателен, поля вне схемы отбрасываются', () => {
    expect(feedQuerySchema.parse({})).toEqual({});
    expect(feedQuerySchema.parse({ cursor: 'abc', profileId: OTHER_ID })).toEqual({
      cursor: 'abc',
    });
  });

  it('F14 T004: cursor из 128 символов принимается, из 129 → too_big', () => {
    expect(feedQuerySchema.safeParse({ cursor: 'a'.repeat(128) }).success).toBe(true);
    expect(fieldsOf(feedQuerySchema.safeParse({ cursor: 'a'.repeat(129) }))).toEqual([
      { path: 'cursor', code: 'too_big' },
    ]);
  });
});

describe('F14 T004 feedEntrySchema (FR-003, FR-006, FR-017, FR-018)', () => {
  it.each(KINDS)(
    'F14 T004: %s — запись контракта без изменений, parse и encode',
    (_type, entry) => {
      expect(feedEntrySchema.parse(entry)).toEqual(entry);
      expect(z.encode(feedEntrySchema, feedEntrySchema.parse(entry))).toEqual(entry);
    },
  );

  it.each(KINDS)('F14 T004, FR-017, FR-018: %s — лишние поля отбрасываются', (_type, entry) => {
    const extra = {
      ...entry,
      wishId: OTHER_ID,
      ownerProfileId: OTHER_ID,
      managerDisplayName: 'Борис',
      recipients: [OTHER_ID],
      reservation: { status: 'reserved' },
      linkActive: true,
      oldPrice: '10.00',
      wishlists: [{ ...base.wishlists[0], isOpen: true, familyId: OTHER_ID }],
    };

    expect(feedEntrySchema.parse(extra)).toEqual(entry);
    expect(z.encode(feedEntrySchema, extra as unknown as z.output<typeof feedEntrySchema>)).toEqual(
      entry,
    );
  });

  it('F14 T004: поля другого вида записи отбрасываются', () => {
    expect(
      feedEntrySchema.parse({
        ...removed,
        changedFields: ['url'],
        wishCount: 1,
        wishTitles: ['А'],
      }),
    ).toEqual(removed);
  });

  it('F14 T004: неизвестный вид записи отклоняется', () => {
    expect(fieldsOf(feedEntrySchema.safeParse({ ...base, type: 'wish_reserved' }))).toEqual([
      { path: 'type', code: 'invalid_union' },
    ]);
  });

  it.each(KINDS)('F14 T004: %s — wishlists пуст → too_small', (_type, entry) => {
    expect(fieldsOf(feedEntrySchema.safeParse({ ...entry, wishlists: [] }))).toEqual([
      { path: 'wishlists', code: 'too_small' },
    ]);
  });

  it.each(KINDS)('F14 T004: %s — два вишлиста только у правки и исчезновения', (type, entry) => {
    const wishlists = [...base.wishlists, { id: OTHER_ID, title: 'Море' }];
    const single = type === 'wishlist_opened' || type === 'wish_added';

    expect(fieldsOf(feedEntrySchema.safeParse({ ...entry, wishlists }))).toEqual(
      single ? [{ path: 'wishlists', code: 'too_big' }] : [],
    );
  });

  it.each([
    [0, 'too_small'],
    [4, 'too_big'],
  ])('F14 T004: wishTitles — %i названий → %s', (length, code) => {
    const wishTitles = Array.from({ length }, () => 'Атлас');

    expect(fieldsOf(feedEntrySchema.safeParse({ ...added, wishTitles }))).toEqual([
      { path: 'wishTitles', code },
    ]);
  });

  it.each([1, 3])('F14 T004: wishTitles — %i названий принимается', (length) => {
    const wishTitles = Array.from({ length }, () => 'Атлас');

    expect(feedEntrySchema.safeParse({ ...added, wishTitles }).success).toBe(true);
  });

  it('F14 T004: changedFields пуст → too_small; поле вне списка → invalid_value', () => {
    expect(fieldsOf(feedEntrySchema.safeParse({ ...updated, changedFields: [] }))).toEqual([
      { path: 'changedFields', code: 'too_small' },
    ]);
    expect(
      fieldsOf(feedEntrySchema.safeParse({ ...updated, changedFields: ['parseStatus'] })),
    ).toEqual([{ path: 'changedFields.0', code: 'invalid_value' }]);
  });

  it('F14 T004: time без миллисекунд → invalid_format', () => {
    expect(
      fieldsOf(feedEntrySchema.safeParse({ ...opened, time: '2027-02-14T09:30:00Z' })),
    ).toEqual([{ path: 'time', code: 'invalid_format' }]);
  });
});

describe('F14 T004 feedResponseSchema, FD-1', () => {
  it('F14 T004: ответ контракта без изменений, поля вне схемы отбрасываются', () => {
    expect(feedResponseSchema.parse({ ...response, total: 7 })).toEqual(response);
  });

  it('F14 T004: пустая следующая страница — nextCursor, asOf, viewedAt равны null', () => {
    const empty = { entries: [], nextCursor: null, asOf: null, viewedAt: null };

    expect(feedResponseSchema.parse(empty)).toEqual(empty);
  });

  it('F14 T004: 50 записей принимаются, 51 → too_big', () => {
    const page = (length: number) => ({
      ...response,
      entries: Array.from({ length }, () => opened),
    });

    expect(feedResponseSchema.safeParse(page(50)).success).toBe(true);
    expect(fieldsOf(feedResponseSchema.safeParse(page(51)))).toEqual([
      { path: 'entries', code: 'too_big' },
    ]);
  });
});

describe('F14 T004 feedCountResponseSchema, FD-2', () => {
  it.each([0, 1, 20_000])('F14 T004: count %i принимается', (count) => {
    expect(feedCountResponseSchema.parse({ count, profileId: OTHER_ID })).toEqual({ count });
  });

  it.each([
    [-1, 'too_small'],
    [1.5, 'invalid_type'],
  ])('F14 T004: count %d → %s', (count, code) => {
    expect(fieldsOf(feedCountResponseSchema.safeParse({ count }))).toEqual([
      { path: 'count', code },
    ]);
  });
});

describe('F14 T004 feedViewedInputSchema, FD-3 (N-SEC-03)', () => {
  it('F14 T004: без asOf → invalid_type', () => {
    expect(fieldsOf(feedViewedInputSchema.safeParse({}))).toEqual([
      { path: 'asOf', code: 'invalid_type' },
    ]);
  });

  it.each([
    '2027-02-14',
    '',
    '2027-02-14T10:00:00Z',
    '2027-02-14T10:00:00.0041Z',
    '2027-02-14T10:00:00.004+03:00',
    '2027-02-30T10:00:00.004Z',
    '0000-01-01T00:00:00.000Z',
    '0000-13-01T00:00:00.000Z',
    '+010000-01-01T00:00:00.000Z',
  ])('F14 T004: asOf %j → одна ошибка invalid_format', (asOf) => {
    expect(fieldsOf(feedViewedInputSchema.safeParse({ asOf }))).toEqual([
      { path: 'asOf', code: 'invalid_format' },
    ]);
  });

  it.each(['0001-01-01T00:00:00.000Z', '2027-02-14T10:00:00.004Z', '9999-12-31T23:59:59.999Z'])(
    'F14 T004: asOf %s принимается, поля вне схемы отбрасываются',
    (asOf) => {
      expect(
        feedViewedInputSchema.parse({ asOf, profileId: OTHER_ID, familyId: OTHER_ID }),
      ).toEqual({ asOf });
    },
  );
});
