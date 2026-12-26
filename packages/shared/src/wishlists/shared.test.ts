import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
  recipientWishlistPageSchema,
  SHARED_WISHLISTS_PAGE_SIZE,
  sharedEventSchema,
  sharedWishlistHeaderSchema,
  sharedWishlistPageSchema,
  sharedWishlistSummarySchema,
  sharedWishlistsQuerySchema,
  sharedWishlistsResponseSchema,
  sharedWishSchema,
} from './shared.js';

// T005: specs/006-wishlist-access/contracts/api.md, «Типы», «Схемы `packages/shared`»;
// research.md, R-11, R-12, R-16; FR-011, FR-013, FR-026, FR-040. Значения фиктивные (C14).

const WISHLIST_ID = '88888888-8888-4888-8888-888888888888';
const EVENT_ID = '66666666-6666-4666-8666-666666666666';
const WISH_ID = '55555555-5555-4555-8555-555555555555';
const OTHER_ID = '77777777-7777-4777-8777-777777777777';
const CREATED_AT = '2026-01-01T10:00:00.000Z';

const sharedEvent = { title: 'День рождения', date: '2027-03-15', yearly: true };

const sharedWish = {
  id: WISH_ID,
  title: 'Настольная игра',
  description: 'Для четверых',
  url: 'https://example.test/game',
  price: '1500.00',
  currency: 'RUB',
  imageUrl: 'https://cdn.example.test/game.png',
  store: 'Example',
} as const;

const header = { title: 'На день рождения', ownerDisplayName: 'Анна', event: sharedEvent };
const summary = { id: WISHLIST_ID, ...header };

/** Ключи схемы объекта по алфавиту. */
function keysOf(schema: { shape: Record<string, unknown> }): string[] {
  return Object.keys(schema.shape).sort();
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

describe('T005 SHARED_WISHLISTS_PAGE_SIZE (R-11)', () => {
  it('T005, R-11: размер страницы SH-1 — 50', () => {
    expect(SHARED_WISHLISTS_PAGE_SIZE).toBe(50);
  });
});

describe('T005 SharedEvent (R-12, ✅ Q-59)', () => {
  it('T005: ключи ровно title, date, yearly', () => {
    expect(keysOf(sharedEventSchema)).toEqual(['date', 'title', 'yearly']);
  });

  it('T005: пример принимается и кодируется без изменений', () => {
    expect(sharedEventSchema.parse(sharedEvent)).toEqual(sharedEvent);
    expect(sharedEventSchema.encode(sharedEvent)).toEqual(sharedEvent);
  });

  it.each(['15.03.2027', '2027-02-30', '2027-03-15T00:00:00Z'])(
    'T005: date %j отклоняется',
    (date) => {
      expect(sharedEventSchema.safeParse({ ...sharedEvent, date }).success).toBe(false);
    },
  );

  it('T005, ✅ Q-59: .encode отбрасывает id, type, createdAt', () => {
    const encoded = sharedEventSchema.encode({
      ...sharedEvent,
      id: EVENT_ID,
      type: 'birthday',
      createdAt: CREATED_AT,
    } as z.input<typeof sharedEventSchema>);

    expect(encoded).toEqual(sharedEvent);
  });
});

describe('T005 SharedWish (R-12, FR-011, FR-040)', () => {
  it('T005: ключи ровно id, title, description, url, price, currency, imageUrl, store', () => {
    expect(keysOf(sharedWishSchema)).toEqual(
      ['currency', 'description', 'id', 'imageUrl', 'price', 'store', 'title', 'url'].sort(),
    );
  });

  it('T005: пример принимается и кодируется без изменений', () => {
    expect(sharedWishSchema.parse(sharedWish)).toEqual(sharedWish);
    expect(sharedWishSchema.encode(sharedWish)).toEqual(sharedWish);
  });

  it('T005: необязательные поля — null', () => {
    const minimal = {
      ...sharedWish,
      description: null,
      url: null,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
    };

    expect(sharedWishSchema.parse(minimal)).toEqual(minimal);
  });

  it('T005, R-12: правила полей — Wish F2, F3 (цена с двумя знаками, imageUrl https)', () => {
    expect(sharedWishSchema.safeParse({ ...sharedWish, price: '1500' }).success).toBe(false);
    expect(
      sharedWishSchema.safeParse({ ...sharedWish, imageUrl: 'http://cdn.example.test/a.png' })
        .success,
    ).toBe(false);
  });

  it('T005, FR-040, C13: .encode отбрасывает parseStatus, createdAt, familyId, поле брони', () => {
    const encoded = sharedWishSchema.encode({
      ...sharedWish,
      parseStatus: 'success',
      createdAt: CREATED_AT,
      familyId: OTHER_ID,
      reservedByProfileId: OTHER_ID,
    } as z.input<typeof sharedWishSchema>);

    expect(encoded).toEqual(sharedWish);
  });
});

describe('T005 SharedWishlistHeader (R-12, FR-013, FR-026)', () => {
  it('T005: ключи ровно title, ownerDisplayName, event', () => {
    expect(keysOf(sharedWishlistHeaderSchema)).toEqual(['event', 'ownerDisplayName', 'title']);
  });

  it('T005: event — SharedEvent или null', () => {
    const withoutEvent = { ...header, event: null };

    expect(sharedWishlistHeaderSchema.parse(header)).toEqual(header);
    expect(sharedWishlistHeaderSchema.parse(withoutEvent)).toEqual(withoutEvent);
  });

  it('T005, FR-013, FR-026, ✅ Q-64: .encode отбрасывает id, isOpen, получателей, ссылку', () => {
    const encoded = sharedWishlistHeaderSchema.encode({
      ...header,
      id: WISHLIST_ID,
      isOpen: true,
      createdAt: CREATED_AT,
      recipients: [{ profileId: OTHER_ID, displayName: 'Борис' }],
      link: { active: true },
    } as z.input<typeof sharedWishlistHeaderSchema>);

    expect(encoded).toEqual(header);
  });

  it('T005, ✅ Q-59: .encode события отбрасывает id, type, createdAt', () => {
    const encoded = sharedWishlistHeaderSchema.encode({
      ...header,
      event: { ...sharedEvent, id: EVENT_ID, type: 'birthday', createdAt: CREATED_AT },
    } as z.input<typeof sharedWishlistHeaderSchema>);

    expect(encoded).toEqual(header);
  });

  it('T005, R-16: ownerDisplayName из одних символов FR-043 (строка до F5) кодируется без изменений', () => {
    const value = { ...header, ownerDisplayName: '\u200B\u202E' };

    expect(sharedWishlistHeaderSchema.encode(value)).toEqual(value);
  });

  it('T005, R-16: схема ответа не меняет значения при .encode', () => {
    const value = {
      title: ' \u200BНа праздник ',
      ownerDisplayName: ' Анна\uFEFF ',
      event: { ...sharedEvent, title: ' \u2060ДР ' },
    };

    expect(sharedWishlistHeaderSchema.encode(value)).toEqual(value);
  });
});

describe('T005 SharedWishlistPage (SH-2, G-1; R-11, R-12)', () => {
  it('T005: ключи ровно wishlist, wishes, nextCursor', () => {
    expect(keysOf(sharedWishlistPageSchema)).toEqual(['nextCursor', 'wishes', 'wishlist']);
  });

  it('T005: страница с курсором принимается и кодируется без изменений', () => {
    const page = { wishlist: header, wishes: [sharedWish], nextCursor: 'c'.repeat(32) };

    expect(sharedWishlistPageSchema.parse(page)).toEqual(page);
    expect(sharedWishlistPageSchema.encode(page)).toEqual(page);
  });

  it('T005: последняя страница — nextCursor: null', () => {
    const page = { wishlist: header, wishes: [], nextCursor: null };

    expect(sharedWishlistPageSchema.parse(page)).toEqual(page);
  });

  it('T005, R-11: не больше 50 желаний', () => {
    const wishes = Array.from({ length: 50 }, () => sharedWish);

    expect(
      sharedWishlistPageSchema.safeParse({ wishlist: header, wishes, nextCursor: null }).success,
    ).toBe(true);
    expect(
      sharedWishlistPageSchema.safeParse({
        wishlist: header,
        wishes: [...wishes, sharedWish],
        nextCursor: null,
      }).success,
    ).toBe(false);
  });

  it('T005, R-11: nextCursor длиннее 32 и пустой отклоняются', () => {
    for (const nextCursor of ['c'.repeat(33), '']) {
      expect(
        sharedWishlistPageSchema.safeParse({ wishlist: header, wishes: [], nextCursor }).success,
      ).toBe(false);
    }
  });

  it('T005, FR-026, FR-040: .encode отбрасывает id вишлиста, поля желаний вне SharedWish', () => {
    const encoded = sharedWishlistPageSchema.encode({
      wishlist: { ...header, id: WISHLIST_ID, isOpen: true },
      wishes: [
        { ...sharedWish, parseStatus: 'success', createdAt: CREATED_AT, reservedBy: OTHER_ID },
      ],
      nextCursor: null,
    } as unknown as z.input<typeof sharedWishlistPageSchema>);

    expect(encoded).toEqual({ wishlist: header, wishes: [sharedWish], nextCursor: null });
  });
});

describe('T005 SharedWishlistSummary, SharedWishlistsResponse (SH-1; R-11, R-12)', () => {
  it('T005: SharedWishlistSummary — ключи ровно id, title, ownerDisplayName, event', () => {
    expect(keysOf(sharedWishlistSummarySchema)).toEqual([
      'event',
      'id',
      'ownerDisplayName',
      'title',
    ]);
  });

  it('T005: элемент принимается и кодируется без изменений', () => {
    expect(sharedWishlistSummarySchema.parse(summary)).toEqual(summary);
    expect(sharedWishlistSummarySchema.encode(summary)).toEqual(summary);
  });

  it('T005, ✅ Q-64: .encode отбрасывает isOpen, createdAt, получателей, ссылку', () => {
    const encoded = sharedWishlistSummarySchema.encode({
      ...summary,
      isOpen: true,
      createdAt: CREATED_AT,
      recipients: [],
      link: { active: true },
    } as z.input<typeof sharedWishlistSummarySchema>);

    expect(encoded).toEqual(summary);
  });

  it('T005, R-16: ownerDisplayName из одних символов FR-043 кодируется без изменений', () => {
    const value = { ...summary, ownerDisplayName: '\uFEFF' };

    expect(sharedWishlistSummarySchema.encode(value)).toEqual(value);
  });

  it('T005, FR-009: пустой ответ принимается', () => {
    const empty = { wishlists: [], nextCursor: null };

    expect(sharedWishlistsResponseSchema.parse(empty)).toEqual(empty);
  });

  it('T005, R-11: не больше SHARED_WISHLISTS_PAGE_SIZE вишлистов', () => {
    const wishlists = Array.from({ length: SHARED_WISHLISTS_PAGE_SIZE }, () => summary);

    expect(
      sharedWishlistsResponseSchema.safeParse({ wishlists, nextCursor: 'c'.repeat(128) }).success,
    ).toBe(true);
    expect(
      sharedWishlistsResponseSchema.safeParse({
        wishlists: [...wishlists, summary],
        nextCursor: null,
      }).success,
    ).toBe(false);
  });

  it('T005, R-11: nextCursor длиннее 128 и пустой отклоняются', () => {
    for (const nextCursor of ['c'.repeat(129), '']) {
      expect(sharedWishlistsResponseSchema.safeParse({ wishlists: [], nextCursor }).success).toBe(
        false,
      );
    }
  });
});

describe('T005 SharedWishlistsQuery (SH-1; R-11)', () => {
  it('T005: без cursor принимается', () => {
    expect(sharedWishlistsQuerySchema.parse({})).toEqual({});
  });

  it.each([1, 128])('T005: cursor длиной %i принимается', (length) => {
    const cursor = 'c'.repeat(length);

    expect(sharedWishlistsQuerySchema.parse({ cursor })).toEqual({ cursor });
  });

  it.each([
    ['', 'too_small'],
    ['c'.repeat(129), 'too_big'],
  ])('T005, R-11: cursor %j → %s', (cursor, code) => {
    expect(fieldsOf(sharedWishlistsQuerySchema.safeParse({ cursor }))).toEqual([
      { path: 'cursor', code },
    ]);
  });
});

// F9 T003: specs/011-gift-history/contracts/api.md, «Типы», «Уточнения»; FR-006, FR-016, FR-018,
// FR-026.
const F9_OWNER_FIELDS = {
  archived: true,
  archivesOn: '2027-03-22',
  archiveOn: '2027-03-22',
  archive: { eventTitle: 'День рождения', eventDate: '2027-03-15' },
  status: 'archived',
};

describe('F9 T003 RecipientWishlistPage (SH-2; FR-026)', () => {
  const page = {
    wishlist: { ...header, archived: false },
    wishes: [sharedWish],
    nextCursor: 'c'.repeat(32),
  };

  it.each([true, false])('F9 T003 FR-026: archived %s принимается и кодируется', (archived) => {
    const value = { ...page, wishlist: { ...header, archived } };

    expect(recipientWishlistPageSchema.parse(value)).toEqual(value);
    expect(recipientWishlistPageSchema.encode(value)).toEqual(value);
  });

  it.each([undefined, null, 'true'])('F9 T003 FR-026: archived %j отклоняется', (archived) => {
    expect(recipientWishlistPageSchema.safeParse(page).success).toBe(true);
    expect(
      fieldsOf(
        recipientWishlistPageSchema.safeParse({ ...page, wishlist: { ...header, archived } }),
      ),
    ).toEqual([{ path: 'wishlist.archived', code: 'invalid_type' }]);
  });

  it('F9 T003 FR-006, FR-016: .encode отбрасывает archivesOn, archive и gifted', () => {
    const encoded = recipientWishlistPageSchema.encode({
      ...page,
      wishlist: { ...header, ...F9_OWNER_FIELDS },
      wishes: [{ ...sharedWish, gifted: true }],
    } as unknown as z.input<typeof recipientWishlistPageSchema>);

    expect(encoded).toEqual({ ...page, wishlist: { ...header, archived: true } });
  });

  it('F9 T003, F5 R-11: не больше 50 желаний, курсор ≤ 32', () => {
    const wishes = Array.from({ length: 51 }, () => sharedWish);

    expect(
      recipientWishlistPageSchema.safeParse({ ...page, wishes: wishes.slice(1) }).success,
    ).toBe(true);
    expect(recipientWishlistPageSchema.safeParse({ ...page, wishes }).success).toBe(false);
    expect(
      recipientWishlistPageSchema.safeParse({ ...page, nextCursor: 'c'.repeat(33) }).success,
    ).toBe(false);
  });
});

describe('F9 T003 SH-1, SH-4, G-1 без полей F9 (FR-006, FR-018)', () => {
  it('F9 T003 FR-016, FR-018: в sharedWishSchema нет gifted — .encode отбрасывает', () => {
    expect(keysOf(sharedWishSchema)).not.toContain('gifted');
    expect(
      sharedWishSchema.encode({ ...sharedWish, gifted: true } as z.input<typeof sharedWishSchema>),
    ).toEqual(sharedWish);
  });

  it('F9 T003 FR-006, FR-018: G-1 отбрасывает archived, archivesOn, archive, gifted', () => {
    const encoded = sharedWishlistPageSchema.encode({
      wishlist: { ...header, ...F9_OWNER_FIELDS },
      wishes: [{ ...sharedWish, gifted: true }],
      nextCursor: null,
    } as unknown as z.input<typeof sharedWishlistPageSchema>);

    expect(encoded).toEqual({ wishlist: header, wishes: [sharedWish], nextCursor: null });
  });

  it('F9 T003 FR-006: SH-1 и SH-4 отбрасывают archived, archivesOn, archive', () => {
    const encoded = sharedWishlistsResponseSchema.encode({
      wishlists: [{ ...summary, ...F9_OWNER_FIELDS }],
      nextCursor: null,
    });

    expect(encoded).toEqual({ wishlists: [summary], nextCursor: null });
  });
});
