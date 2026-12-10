import { describe, expect, it } from 'vitest';
import type { z } from 'zod';

import {
  SHARE_PROFILES_MAX,
  shareLinkCreatedSchema,
  shareWishlistInputSchema,
  wishlistAccessSchema,
  wishlistRecipientSchema,
} from './access.js';

// T005: specs/006-wishlist-access/contracts/api.md, «Типы», «Схемы `packages/shared`»,
// «Примеры ошибок валидации»; research.md, R-10, R-16. Значения фиктивные (C14):
// домен example.test, токен — заглушка.

const PROFILE_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ID = '77777777-7777-4777-8777-777777777777';
const FAKE_LINK = `https://example.test/s#${'t'.repeat(43)}`;

const recipient = { profileId: PROFILE_ID, displayName: 'Анна' };
const access = { recipients: [recipient], link: { active: true } };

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

describe('T005 SHARE_PROFILES_MAX', () => {
  it('T005: SHARE_PROFILES_MAX — 50', () => {
    expect(SHARE_PROFILES_MAX).toBe(50);
  });
});

describe('T005 ShareWishlistInput (L-12)', () => {
  it('T005: 1 UUID принимается', () => {
    expect(shareWishlistInputSchema.parse({ profileIds: [PROFILE_ID] })).toEqual({
      profileIds: [PROFILE_ID],
    });
  });

  it('T005: SHARE_PROFILES_MAX UUID принимаются', () => {
    const profileIds = Array.from({ length: SHARE_PROFILES_MAX }, (_, i) => uuid(i));

    expect(shareWishlistInputSchema.parse({ profileIds })).toEqual({ profileIds });
  });

  it('T005: повтор UUID принимается', () => {
    expect(
      shareWishlistInputSchema.safeParse({ profileIds: [PROFILE_ID, PROFILE_ID] }).success,
    ).toBe(true);
  });

  it('T005: поля вне схемы отбрасываются', () => {
    const parsed = shareWishlistInputSchema.parse({
      profileIds: [PROFILE_ID],
      familyId: OTHER_ID,
      wishlistId: OTHER_ID,
    });

    expect(Object.keys(parsed)).toEqual(['profileIds']);
  });

  it.each([
    [{ profileIds: [] }, [{ path: 'profileIds', code: 'too_small' }]],
    [{ profileIds: ['not-a-uuid'] }, [{ path: 'profileIds.0', code: 'invalid_format' }]],
    [
      { profileIds: Array.from({ length: 51 }, (_, i) => uuid(i)) },
      [{ path: 'profileIds', code: 'too_big' }],
    ],
  ])('T005, «Примеры ошибок валидации» L-12: %j → %j', (body, fields) => {
    expect(fieldsOf(shareWishlistInputSchema.safeParse(body))).toEqual(fields);
  });

  it('T005: без profileIds отклоняется', () => {
    expect(fieldsOf(shareWishlistInputSchema.safeParse({}))).toEqual([
      { path: 'profileIds', code: 'invalid_type' },
    ]);
  });
});

describe('T005 WishlistRecipient, WishlistAccess (L-11)', () => {
  it('T005: WishlistRecipient — ключи ровно profileId, displayName', () => {
    expect(Object.keys(wishlistRecipientSchema.shape).sort()).toEqual(
      ['displayName', 'profileId'].sort(),
    );
  });

  it('T005: WishlistAccess — ключи ровно recipients, link; link — ровно active', () => {
    expect(Object.keys(wishlistAccessSchema.shape).sort()).toEqual(['link', 'recipients'].sort());
    expect(Object.keys(wishlistAccessSchema.shape.link.shape)).toEqual(['active']);
  });

  it('T005: пример ответа принимается и кодируется без изменений', () => {
    expect(wishlistAccessSchema.parse(access)).toEqual(access);
    expect(wishlistAccessSchema.encode(access)).toEqual(access);
  });

  it('T005, FR-009: без получателей и ссылки принимается', () => {
    const empty = { recipients: [], link: { active: false } };

    expect(wishlistAccessSchema.parse(empty)).toEqual(empty);
  });

  it('T005: profileId не UUID отклоняется', () => {
    expect(
      wishlistRecipientSchema.safeParse({ ...recipient, profileId: 'not-a-uuid' }).success,
    ).toBe(false);
  });

  it('T005, C13: .encode отбрасывает поля вне схемы', () => {
    const encoded = wishlistAccessSchema.encode({
      recipients: [{ ...recipient, familyId: OTHER_ID, createdAt: '2026-01-01T10:00:00.000Z' }],
      link: { active: true, tokenHash: 'x', revokedAt: null },
      wishlistId: OTHER_ID,
    } as unknown as z.input<typeof wishlistAccessSchema>);

    expect(encoded).toEqual(access);
  });

  it('T005, R-16: displayName из одних символов FR-043 (строка до F5) кодируется без изменений', () => {
    const value = {
      recipients: [{ ...recipient, displayName: '\u200B' }],
      link: { active: false },
    };

    expect(wishlistAccessSchema.encode(value)).toEqual(value);
  });
});

describe('T005 ShareLinkCreated (L-14)', () => {
  it('T005: ключи ровно url', () => {
    expect(Object.keys(shareLinkCreatedSchema.shape)).toEqual(['url']);
  });

  it('T005: ссылка с токеном во фрагменте кодируется без изменений', () => {
    const value = { url: FAKE_LINK };

    expect(shareLinkCreatedSchema.parse(value)).toEqual(value);
    expect(shareLinkCreatedSchema.encode(value)).toEqual(value);
  });

  it('T005: .encode отбрасывает поля вне схемы', () => {
    const encoded = shareLinkCreatedSchema.encode({
      url: FAKE_LINK,
      token: 'x',
      tokenHash: 'y',
    } as z.input<typeof shareLinkCreatedSchema>);

    expect(encoded).toEqual({ url: FAKE_LINK });
  });
});
