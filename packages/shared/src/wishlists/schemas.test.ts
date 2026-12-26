import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
  WISHLIST_LIMIT,
  WISHLIST_WISHES_PAGE_SIZE,
  addWishesInputSchema,
  archivedWishlistsQuerySchema,
  archivedWishlistsResponseSchema,
  wishWishlistsResponseSchema,
  wishlistInputSchema,
  wishlistPoolResponseSchema,
  wishlistSchema,
  wishlistTitleSchema,
  wishlistWishesQuerySchema,
  wishlistWishesResponseSchema,
  wishlistsResponseSchema,
} from './schemas.js';

// T003: contracts/api.md, «Типы», «Схемы `packages/shared`», «Примеры ошибок валидации»;
// research.md, R-5, R-6, R-10; FR-005. Значения фиктивные (C14): домен example.test.

const WISHLIST_ID = '88888888-8888-4888-8888-888888888888';
const EVENT_ID = '66666666-6666-4666-8666-666666666666';
const WISH_ID = '55555555-5555-4555-8555-555555555555';
const OTHER_ID = '77777777-7777-4777-8777-777777777777';
const CREATED_AT = '2026-01-01T10:00:00.000Z';

const event = {
  id: EVENT_ID,
  type: 'custom',
  title: 'Новоселье',
  date: '2027-05-01',
  yearly: false,
  createdAt: CREATED_AT,
};

const wishlist = {
  id: WISHLIST_ID,
  title: 'На день рождения',
  event,
  createdAt: CREATED_AT,
  isOpen: false,
  // F9 FR-006, FR-009: обязательные поля ответа.
  archivesOn: '2027-05-08',
  archive: null,
};

const wish = {
  id: WISH_ID,
  title: 'Настольная игра',
  description: null,
  url: 'https://example.test/game',
  price: '1500.00',
  currency: 'RUB',
  imageUrl: null,
  store: null,
  parseStatus: 'not_parsed',
  createdAt: CREATED_AT,
  gifted: false,
};

const newEvent = { type: 'birthday', title: 'ДР', date: '2027-03-15', yearly: true };

/** UUID v4 с номером `n` в последней группе. */
function uuid(n: number): string {
  return `99999999-9999-4999-8999-${n.toString(16).padStart(12, '0')}`;
}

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

describe('T003 константы (D-15, R-5)', () => {
  it('T003, D-15: WISHLIST_LIMIT — 50', () => {
    expect(WISHLIST_LIMIT).toBe(50);
  });

  it('T003, R-5: WISHLIST_WISHES_PAGE_SIZE — 50', () => {
    expect(WISHLIST_WISHES_PAGE_SIZE).toBe(50);
  });
});

describe('T003 WishlistTitle (FR-005)', () => {
  it('T003, FR-005: пробелы по краям обрезаются', () => {
    expect(wishlistTitleSchema.parse('  Новый год  ')).toBe('Новый год');
  });

  it('T003, FR-005: "   " → too_small', () => {
    expect(codesOf(wishlistTitleSchema.safeParse('   '))).toEqual(['too_small']);
  });

  it('T003, FR-005: 200 символов после обрезки принимается', () => {
    const title = 'в'.repeat(200);

    expect(wishlistTitleSchema.parse(`  ${title}  `)).toBe(title);
  });

  it('T003, FR-005: 201 символ → too_big', () => {
    expect(codesOf(wishlistTitleSchema.safeParse('в'.repeat(201)))).toEqual(['too_big']);
  });

  it('T003, R-20 F2: U+0000 → invalid_format', () => {
    expect(codesOf(wishlistTitleSchema.safeParse('a\u0000b'))).toEqual(['invalid_format']);
  });
});

describe('T003 WishlistInput (R-10)', () => {
  it('T003, R-10: без eventId принимается', () => {
    expect(wishlistInputSchema.parse({ title: 'A' })).toEqual({ title: 'A' });
  });

  it('T003, R-10: eventId null принимается', () => {
    expect(wishlistInputSchema.parse({ title: 'A', eventId: null })).toEqual({
      title: 'A',
      eventId: null,
    });
  });

  it('T003, R-10: eventId UUID принимается', () => {
    expect(wishlistInputSchema.parse({ title: 'A', eventId: EVENT_ID })).toEqual({
      title: 'A',
      eventId: EVENT_ID,
    });
  });

  it('T003, R-10: eventId не UUID → invalid_format', () => {
    expect(fieldsOf(wishlistInputSchema.safeParse({ title: 'A', eventId: 'not-a-uuid' }))).toEqual([
      { path: 'eventId', code: 'invalid_format' },
    ]);
  });

  it('T003, R-10: newEvent принимается и разбирается схемой EventInput', () => {
    expect(
      wishlistInputSchema.parse({ title: 'A', newEvent: { ...newEvent, title: '  ДР  ' } }),
    ).toEqual({ title: 'A', newEvent });
  });

  it('T003, R-10: ошибка в newEvent.title — путь newEvent.title', () => {
    expect(
      fieldsOf(
        wishlistInputSchema.safeParse({ title: 'A', newEvent: { ...newEvent, title: ' ' } }),
      ),
    ).toEqual([{ path: 'newEvent.title', code: 'too_small' }]);
  });

  it('T003, R-10: поля вне схемы отбрасываются', () => {
    const parsed = wishlistInputSchema.parse({
      title: 'A',
      familyId: OTHER_ID,
      ownerProfileId: OTHER_ID,
    });

    expect(Object.keys(parsed)).toEqual(['title']);
  });

  it.each([
    [{ title: '   ' }, [{ path: 'title', code: 'too_small' }]],
    [{ title: 'A', eventId: EVENT_ID, newEvent }, [{ path: 'newEvent', code: 'custom' }]],
  ])('T003, «Примеры ошибок валидации» L-2: %j → %j', (body, fields) => {
    expect(fieldsOf(wishlistInputSchema.safeParse(body))).toEqual(fields);
  });
});

describe('T003 AddWishesInput (R-6)', () => {
  it('T003, R-6: 50 UUID принимаются', () => {
    const wishIds = Array.from({ length: 50 }, (_, i) => uuid(i));

    expect(addWishesInputSchema.parse({ wishIds })).toEqual({ wishIds });
  });

  it('T003, R-6: 51 UUID → too_big', () => {
    const wishIds = Array.from({ length: 51 }, (_, i) => uuid(i));

    expect(fieldsOf(addWishesInputSchema.safeParse({ wishIds }))).toEqual([
      { path: 'wishIds', code: 'too_big' },
    ]);
  });

  it('T003, R-6: повтор UUID принимается', () => {
    expect(addWishesInputSchema.safeParse({ wishIds: [WISH_ID, WISH_ID] }).success).toBe(true);
  });

  it.each([
    [{ wishIds: [] }, [{ path: 'wishIds', code: 'too_small' }]],
    [{ wishIds: ['not-a-uuid'] }, [{ path: 'wishIds.0', code: 'invalid_format' }]],
  ])('T003, «Примеры ошибок валидации» L-7: %j → %j', (body, fields) => {
    expect(fieldsOf(addWishesInputSchema.safeParse(body))).toEqual(fields);
  });
});

describe('T003 Wishlist (R-13 F2)', () => {
  // F9 T003: archivesOn, archive — specs/011-gift-history/contracts/api.md, «Типы».
  it('T003, F5 T005 (R-10), F9 T003: ключи — ровно id, title, event, createdAt, isOpen, archivesOn, archive', () => {
    expect(Object.keys(wishlistSchema.shape).sort()).toEqual(
      ['archive', 'archivesOn', 'createdAt', 'event', 'id', 'isOpen', 'title'].sort(),
    );
  });

  it.each([true, false])('F5 T005, FR-007: isOpen %s принимается', (isOpen) => {
    const value = { ...wishlist, isOpen };

    expect(wishlistSchema.parse(value)).toEqual(value);
    expect(wishlistSchema.encode(value as z.input<typeof wishlistSchema>)).toEqual(value);
  });

  it.each([undefined, null, 'true', 1])('F5 T005, R-10: isOpen %j отклоняется', (isOpen) => {
    expect(wishlistSchema.safeParse({ ...wishlist, isOpen }).success).toBe(false);
  });

  it('T003: вишлист с событием принимается', () => {
    expect(wishlistSchema.parse(wishlist)).toEqual(wishlist);
  });

  it('T003: вишлист без события — event: null', () => {
    const withoutEvent = { ...wishlist, event: null };

    expect(wishlistSchema.parse(withoutEvent)).toEqual(withoutEvent);
  });

  it('T003: .encode отбрасывает familyId, ownerProfileId', () => {
    const encoded = wishlistSchema.encode({
      ...wishlist,
      familyId: OTHER_ID,
      ownerProfileId: OTHER_ID,
    } as z.input<typeof wishlistSchema>);

    expect(encoded).toEqual(wishlist);
  });

  it('T003, R-4: WishlistsResponse — не больше WISHLIST_LIMIT', () => {
    const wishlists = Array.from({ length: WISHLIST_LIMIT }, () => wishlist);

    expect(wishlistsResponseSchema.safeParse({ wishlists }).success).toBe(true);
    expect(wishlistsResponseSchema.safeParse({ wishlists: [...wishlists, wishlist] }).success).toBe(
      false,
    );
  });
});

describe('T003 WishlistWishesQuery (R-5)', () => {
  it('T003, R-5: без cursor принимается', () => {
    expect(wishlistWishesQuerySchema.parse({})).toEqual({});
  });

  it.each([1, 32])('T003, R-5: cursor длиной %i принимается', (length) => {
    const cursor = 'c'.repeat(length);

    expect(wishlistWishesQuerySchema.parse({ cursor })).toEqual({ cursor });
  });

  it.each([
    ['', 'too_small'],
    ['c'.repeat(33), 'too_big'],
  ])('T003, R-5: cursor %j → %s', (cursor, code) => {
    expect(codesOf(wishlistWishesQuerySchema.safeParse({ cursor }))).toEqual([code]);
  });
});

describe('T003 WishlistWishesResponse (R-5)', () => {
  it('T003, R-5: страница с курсором принимается', () => {
    const response = { wishes: [wish], nextCursor: 'c'.repeat(32) };

    expect(wishlistWishesResponseSchema.parse(response)).toEqual(response);
  });

  it('T003, R-5: последняя страница — nextCursor: null', () => {
    const response = { wishes: [], nextCursor: null };

    expect(wishlistWishesResponseSchema.parse(response)).toEqual(response);
  });

  it('T003, R-5: не больше WISHLIST_WISHES_PAGE_SIZE желаний', () => {
    const wishes = Array.from({ length: WISHLIST_WISHES_PAGE_SIZE }, () => wish);

    expect(wishlistWishesResponseSchema.safeParse({ wishes, nextCursor: null }).success).toBe(true);
    expect(
      wishlistWishesResponseSchema.safeParse({ wishes: [...wishes, wish], nextCursor: null })
        .success,
    ).toBe(false);
  });

  it('T003, R-5: nextCursor длиннее 32 отклоняется', () => {
    expect(
      wishlistWishesResponseSchema.safeParse({ wishes: [], nextCursor: 'c'.repeat(33) }).success,
    ).toBe(false);
  });

  it('T003, C13: элемент — Wish F2, поля брони отбрасываются при encode', () => {
    const encoded = wishlistWishesResponseSchema.encode({
      wishes: [{ ...wish, reservedBy: OTHER_ID, familyId: OTHER_ID }],
      nextCursor: null,
    } as unknown as z.input<typeof wishlistWishesResponseSchema>);

    expect(encoded).toEqual({ wishes: [wish], nextCursor: null });
  });
});

describe('T003 WishlistPoolResponse (FR-020)', () => {
  it('T003, FR-020: элемент — Wish F2 + inWishlist', () => {
    const response = {
      wishes: [
        { ...wish, inWishlist: true },
        { ...wish, id: OTHER_ID, inWishlist: false },
      ],
      nextCursor: 'c'.repeat(128),
    };

    expect(wishlistPoolResponseSchema.parse(response)).toEqual(response);
  });

  it('T003, FR-020: без inWishlist отклоняется', () => {
    expect(wishlistPoolResponseSchema.safeParse({ wishes: [wish], nextCursor: null }).success).toBe(
      false,
    );
  });
});

describe('T003 WishWishlistsResponse (R-14)', () => {
  it('T003: список UUID принимается', () => {
    const response = { wishlistIds: [WISHLIST_ID, OTHER_ID] };

    expect(wishWishlistsResponseSchema.parse(response)).toEqual(response);
  });

  it('T003: не больше 50', () => {
    const wishlistIds = Array.from({ length: 50 }, (_, i) => uuid(i));

    expect(wishWishlistsResponseSchema.safeParse({ wishlistIds }).success).toBe(true);
    expect(
      wishWishlistsResponseSchema.safeParse({ wishlistIds: [...wishlistIds, uuid(50)] }).success,
    ).toBe(false);
  });

  it('T003: не UUID отклоняется', () => {
    expect(wishWishlistsResponseSchema.safeParse({ wishlistIds: ['x'] }).success).toBe(false);
  });
});

// F5 T004: specs/006-wishlist-access/contracts/api.md, «Невидимые символы»; research.md F5, R-16;
// FR-043…FR-045. `title` вишлиста и `newEvent.title` — правила `title` желания.

describe('F5 T004 WishlistInput: невидимые символы (FR-043…FR-045)', () => {
  it('F5 T004, AC-18: title "А\\u202EБ\\u200BВ" → "АБВ"', () => {
    expect(wishlistInputSchema.parse({ title: 'А\u202EБ\u200BВ' })).toEqual({ title: 'АБВ' });
  });

  it('F5 T004, R-16: title "\\u200B a" → "a"', () => {
    expect(wishlistInputSchema.parse({ title: '\u200B a' })).toEqual({ title: 'a' });
  });

  it('F5 T004, FR-045: 200 видимых символов с U+200B принимаются, 201 → too_big', () => {
    const title = 'в'.repeat(200);

    expect(wishlistInputSchema.parse({ title: `\u200B${title}` })).toEqual({ title });
    expect(fieldsOf(wishlistInputSchema.safeParse({ title: `\u200B${title}в` }))).toEqual([
      { path: 'title', code: 'too_big' },
    ]);
  });

  it.each(['\u200B\u202E', '\uFEFF '])('F5 T004, FR-045: title %j → too_small', (title) => {
    expect(fieldsOf(wishlistInputSchema.safeParse({ title }))).toEqual([
      { path: 'title', code: 'too_small' },
    ]);
  });

  it('F5 T004, Edge Cases: title с U+007F → invalid_format', () => {
    expect(fieldsOf(wishlistInputSchema.safeParse({ title: 'a\u007Fb' }))).toEqual([
      { path: 'title', code: 'invalid_format' },
    ]);
  });

  it.each(['a\u200Cb', 'a\u200Db', 'a\u00ADb', '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'])(
    'F5 T004, FR-044: title %j сохраняется',
    (title) => {
      expect(wishlistInputSchema.parse({ title })).toEqual({ title });
    },
  );

  it('F5 T004, FR-043: newEvent.title очищается', () => {
    expect(
      wishlistInputSchema.parse({ title: 'A', newEvent: { ...newEvent, title: '\u200BД\u202EР' } }),
    ).toEqual({ title: 'A', newEvent });
  });

  it('F5 T004, FR-045: newEvent.title из одних символов FR-043 → too_small', () => {
    expect(
      fieldsOf(
        wishlistInputSchema.safeParse({ title: 'A', newEvent: { ...newEvent, title: '\uFEFF ' } }),
      ),
    ).toEqual([{ path: 'newEvent.title', code: 'too_small' }]);
  });
});

// F9 T003: specs/011-gift-history/contracts/api.md, «Типы», «Схемы `packages/shared`»; FR-006,
// FR-009, FR-016, FR-026; N-PERF-04.
describe('F9 T003 Wishlist: archivesOn, archive (FR-006, FR-009)', () => {
  const archived = {
    ...wishlist,
    event: null,
    archivesOn: null,
    archive: { eventTitle: 'Новоселье', eventDate: '2027-05-01' },
  };

  it('F9 T003 FR-006: активный с событием — archivesOn, без события — null', () => {
    const withoutEvent = { ...wishlist, event: null, archivesOn: null };

    for (const value of [wishlist, withoutEvent]) {
      expect(wishlistSchema.parse(value)).toEqual(value);
      expect(wishlistSchema.encode(value as z.input<typeof wishlistSchema>)).toEqual(value);
    }
  });

  it('F9 T003 FR-009: архивный — название события и дата наступления', () => {
    expect(wishlistSchema.parse(archived)).toEqual(archived);
    expect(wishlistSchema.encode(archived as z.input<typeof wishlistSchema>)).toEqual(archived);
  });

  it.each<[string, object, string]>([
    ['без archivesOn', { archivesOn: undefined }, 'archivesOn'],
    ['archivesOn со временем', { archivesOn: '2027-05-08T00:00:00.000Z' }, 'archivesOn'],
    ['archivesOn — несуществующая дата', { archivesOn: '2027-02-30' }, 'archivesOn'],
    ['без archive', { archive: undefined }, 'archive'],
    ['archive без eventTitle', { archive: { eventDate: '2027-05-01' } }, 'archive.eventTitle'],
    ['archive без eventDate', { archive: { eventTitle: 'ДР' } }, 'archive.eventDate'],
    [
      'archive.eventDate со временем',
      { archive: { eventTitle: 'ДР', eventDate: '2027-05-01T00:00:00.000Z' } },
      'archive.eventDate',
    ],
  ])('F9 T003 FR-006, FR-009: %s отклоняется', (_label, fields, path) => {
    const result = wishlistSchema.safeParse({ ...wishlist, ...fields });

    expect(wishlistSchema.safeParse(wishlist).success).toBe(true);
    expect(fieldsOf(result).map((field) => field.path)).toEqual([path]);
  });

  it('F9 T003 FR-005, C13: .encode отбрасывает служебные поля архива и всё о бронях', () => {
    const encoded = wishlistSchema.encode({
      ...archived,
      archive: { ...archived.archive, archivedAt: CREATED_AT, giftedCount: 1 },
      status: 'archived',
      archiveOn: '2027-05-08',
      countFrom: '2027-01-01',
      giftedCount: 1,
    } as z.input<typeof wishlistSchema>);

    expect(encoded).toEqual(archived);
  });
});

describe('F9 T003 L-17: ArchivedWishlistsResponse, ArchivedWishlistsQuery (FR-026, N-PERF-04)', () => {
  const item = {
    ...wishlist,
    event: null,
    archivesOn: null,
    archive: { eventTitle: 'Новоселье', eventDate: '2027-05-01' },
  };

  it('F9 T003 FR-026: страница с курсором 128 символов и пустая страница принимаются', () => {
    const page = { wishlists: [item], nextCursor: 'c'.repeat(128) };
    const empty = { wishlists: [], nextCursor: null };

    expect(archivedWishlistsResponseSchema.parse(page)).toEqual(page);
    expect(archivedWishlistsResponseSchema.encode(page)).toEqual(page);
    expect(archivedWishlistsResponseSchema.parse(empty)).toEqual(empty);
  });

  it('F9 T003 N-PERF-04: 50 вишлистов принимаются, 51 — нет', () => {
    const page = (length: number) => ({
      wishlists: Array.from({ length }, () => item),
      nextCursor: null,
    });

    expect(archivedWishlistsResponseSchema.safeParse(page(50)).success).toBe(true);
    expect(archivedWishlistsResponseSchema.safeParse(page(51)).success).toBe(false);
  });

  it('F9 T003 FR-026: nextCursor пустой, длиннее 128 и отсутствующий отклоняются', () => {
    for (const nextCursor of ['', 'c'.repeat(129), undefined]) {
      expect(archivedWishlistsResponseSchema.safeParse({ wishlists: [], nextCursor }).success).toBe(
        false,
      );
    }
  });

  it('F9 T003 FR-026: без cursor и с cursor длиной 1 и 128 принимается', () => {
    expect(archivedWishlistsQuerySchema.parse({})).toEqual({});
    for (const cursor of ['c', 'c'.repeat(128)]) {
      expect(archivedWishlistsQuerySchema.parse({ cursor })).toEqual({ cursor });
    }
  });

  it.each([
    ['', 'too_small'],
    ['c'.repeat(129), 'too_big'],
  ])('F9 T003 FR-026: cursor %j → %s', (cursor, code) => {
    expect(fieldsOf(archivedWishlistsQuerySchema.safeParse({ cursor }))).toEqual([
      { path: 'cursor', code },
    ]);
  });
});

describe('F9 T003 L-6, L-9: gifted у желаний (FR-016)', () => {
  it('F9 T003 FR-016: L-6 и L-9 сохраняют gifted', () => {
    const gifted = { ...wish, gifted: true };
    const wishes = { wishes: [gifted], nextCursor: null };
    const pool = { wishes: [{ ...gifted, inWishlist: false }], nextCursor: null };

    expect(wishlistWishesResponseSchema.parse(wishes)).toEqual(wishes);
    expect(wishlistPoolResponseSchema.parse(pool)).toEqual(pool);
  });

  it('F9 T003 FR-016: L-6 и L-9 без gifted отклоняются', () => {
    const withoutGifted = Object.fromEntries(
      Object.entries(wish).filter(([key]) => key !== 'gifted'),
    );

    expect(
      wishlistWishesResponseSchema.safeParse({ wishes: [withoutGifted], nextCursor: null }).success,
    ).toBe(false);
    expect(
      wishlistPoolResponseSchema.safeParse({
        wishes: [{ ...withoutGifted, inWishlist: false }],
        nextCursor: null,
      }).success,
    ).toBe(false);
  });
});
