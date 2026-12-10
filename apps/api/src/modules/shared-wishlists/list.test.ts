import {
  sharedEventSchema,
  sharedWishlistsResponseSchema,
  sharedWishlistSummarySchema,
  type SharedWishlistsResponse,
} from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createEvent,
  createFamily,
  createShareLink,
  createTwoFamilies,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';

// F5 T020, SH-1, первая страница. Источник: specs/006-wishlist-access/tasks.md T020; spec.md US1
// (сценарии 1, 2, 6, 8), US2 (сценарии 2, 6, 7), FR-008, FR-009, FR-013, ✅ Q-58; contracts/api.md
// SH-1, «Типы», «Изоляция» («SH-1 не показывает вишлисты, открытые профилю другой семьи и другим
// профилям»); research.md R-11, R-12; N-SEC-02. Курсор и > 50 — US7.

const RESPONSE_KEYS = Object.keys(sharedWishlistsResponseSchema.shape).sort();
const SUMMARY_KEYS = Object.keys(sharedWishlistSummarySchema.shape).sort();
const EVENT_KEYS = Object.keys(sharedEventSchema.shape).sort();

type Setup = {
  family: TestFamily;
  admin: TestUser;
  owner: TestUser;
  recipient: TestUser;
  recipientCookie: string;
};

describe('F5 T020 SH-1 GET /api/shared-wishlists', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function getShared(cookie?: string) {
    return ctx.app.inject({
      method: 'GET',
      url: '/api/shared-wishlists',
      headers: cookie ? { cookie } : {},
    });
  }

  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const recipient = await addMember(ctx, family, { displayName: 'Борис' });

    return {
      family,
      admin,
      owner,
      recipient,
      recipientCookie: await sessionCookie(ctx, recipient),
    };
  }

  function expectList(response: TestResponse): SharedWishlistsResponse {
    expect(response.statusCode).toBe(200);
    const body = response.json<SharedWishlistsResponse>();

    expect(Object.keys(body).sort()).toEqual(RESPONSE_KEYS);
    for (const item of body.wishlists) {
      // Строгие ключи: isOpen, createdAt, получателей, ссылки, полей брони нет (FR-013, FR-040).
      expect(Object.keys(item).sort()).toEqual(SUMMARY_KEYS);
      if (item.event) expect(Object.keys(item.event).sort()).toEqual(EVENT_KEYS);
    }
    expect(sharedWishlistsResponseSchema.safeParse(body).success).toBe(true);

    return body;
  }

  it('F5 T020 FR-009, US1 сценарий 6: ничего не открыто → 200 { wishlists: [], nextCursor: null }, Cache-Control: no-store', async () => {
    const { recipientCookie } = await setup();

    const response = await getShared(recipientCookie);

    expect(expectList(response)).toEqual({ wishlists: [], nextCursor: null });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('F5 T020 FR-008, R-12, ✅ Q-59: элемент — id, title, ownerDisplayName, event { title, date, yearly } или null', async () => {
    const { family, owner, recipient, recipientCookie } = await setup();
    const event = await createEvent(ctx, {
      family,
      profileId: owner.profileId,
      type: 'custom',
      title: 'Новый год',
      date: '2027-12-31',
      yearly: false,
    });
    const withEvent = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      title: 'К празднику',
      eventId: event.id,
    });
    const withoutEvent = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Просто так',
    });
    await shareWishlist(ctx, {
      family,
      wishlistId: withEvent.id,
      profileId: recipient.profileId,
      createdAt: new Date('2026-12-02T10:00:00.000Z'),
    });
    await shareWishlist(ctx, {
      family,
      wishlistId: withoutEvent.id,
      profileId: recipient.profileId,
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
    });

    const response = await getShared(recipientCookie);

    expect(expectList(response)).toEqual({
      wishlists: [
        {
          id: withEvent.id,
          title: 'К празднику',
          ownerDisplayName: 'Анна',
          event: { title: 'Новый год', date: '2027-12-31', yearly: false },
        },
        { id: withoutEvent.id, title: 'Просто так', ownerDisplayName: 'Анна', event: null },
      ],
      nextCursor: null,
    });
    expect(response.body).not.toContain(event.id);
  });

  it('F5 T020 FR-008, ✅ Q-58, US1 сценарий 2: порядок — created_at доступа по убыванию, при равенстве wishlist_id по убыванию', async () => {
    const { family, owner, admin, recipient, recipientCookie } = await setup();
    const early = new Date('2026-12-01T10:00:00.000Z');
    const late = new Date('2026-12-03T10:00:00.000Z');
    // Вишлисты двух владельцев: порядок — время открытия, а не владелец и не время создания.
    const lists = [
      await createWishlist(ctx, {
        family,
        profileId: owner.profileId,
        createdAt: new Date('2026-11-30T00:00:00.000Z'),
      }),
      await createWishlist(ctx, { family, profileId: admin.profileId }),
      await createWishlist(ctx, { family, profileId: owner.profileId }),
      await createWishlist(ctx, { family, profileId: admin.profileId }),
    ];
    const [lateList, ...earlyLists] = lists as [
      (typeof lists)[number],
      ...(typeof lists)[number][],
    ];

    for (const list of earlyLists) {
      await shareWishlist(ctx, {
        family,
        wishlistId: list.id,
        profileId: recipient.profileId,
        createdAt: early,
      });
    }
    await shareWishlist(ctx, {
      family,
      wishlistId: lateList.id,
      profileId: recipient.profileId,
      createdAt: late,
    });

    const body = expectList(await getShared(recipientCookie));

    const earlyIds = earlyLists.map((list) => list.id).sort((x, y) => y.localeCompare(x));
    expect(body.wishlists.map((item) => item.id)).toEqual([lateList.id, ...earlyIds]);
    expect(body.nextCursor).toBeNull();
  });

  it('F5 T020 FR-008, FR-013, US2 сценарий 2: только вишлисты, открытые профилю актора; открытые другим и свои — не видны', async () => {
    const { family, owner, admin, recipient, recipientCookie } = await setup();
    const other = await addMember(ctx, family);
    const mine = await createWishlist(ctx, { family, profileId: owner.profileId, title: 'Мой' });
    const notMine = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Открыт другому',
    });
    const unshared = await createWishlist(ctx, {
      family,
      profileId: admin.profileId,
      title: 'Никому не открыт',
    });
    // Свой вишлист получателя, открытый другому и по ссылке: в «Открытые мне» не попадает.
    const own = await createWishlist(ctx, {
      family,
      profileId: recipient.profileId,
      title: 'Свой вишлист',
    });
    await shareWishlist(ctx, { family, wishlistId: mine.id, profileId: recipient.profileId });
    await shareWishlist(ctx, { family, wishlistId: notMine.id, profileId: other.profileId });
    await shareWishlist(ctx, { family, wishlistId: own.id, profileId: other.profileId });
    await createShareLink(ctx, { family, wishlistId: own.id });
    await createShareLink(ctx, { family, wishlistId: unshared.id });

    const response = await getShared(recipientCookie);

    expect(expectList(response).wishlists.map((item) => item.id)).toEqual([mine.id]);
    for (const hidden of [notMine, unshared, own]) {
      expect(response.body).not.toContain(hidden.id);
      expect(response.body).not.toContain(hidden.title);
    }
  });

  it('F5 T020 N-SEC-02, «Изоляция»: вишлисты, открытые профилю другой семьи, не видны; получатель семьи Б видит свой', async () => {
    const { a, b } = await createTwoFamilies(ctx);
    const listA = await createWishlist(ctx, { family: a.family, profileId: a.admin.profileId });
    const listB = await createWishlist(ctx, {
      family: b.family,
      profileId: b.admin.profileId,
      title: 'Вишлист семьи Б',
    });
    await shareWishlist(ctx, {
      family: a.family,
      wishlistId: listA.id,
      profileId: a.member.profileId,
    });
    await shareWishlist(ctx, {
      family: b.family,
      wishlistId: listB.id,
      profileId: b.member.profileId,
    });

    const responseA = await getShared(await sessionCookie(ctx, a.member));

    expect(expectList(responseA).wishlists.map((item) => item.id)).toEqual([listA.id]);
    expect(responseA.body).not.toContain(listB.id);
    expect(responseA.body).not.toContain('Вишлист семьи Б');
    expect(responseA.body).not.toContain(b.admin.displayName);

    const responseB = await getShared(await sessionCookie(ctx, b.member));
    expect(expectList(responseB).wishlists.map((item) => item.id)).toEqual([listB.id]);
  });

  it('F5 T020 FR-004, US1 сценарий 8: повторный L-12 тому же профилю место вишлиста не меняет', async () => {
    const { family, owner, recipient, recipientCookie } = await setup();
    const older = await createWishlist(ctx, { family, profileId: owner.profileId });
    const newer = await createWishlist(ctx, { family, profileId: owner.profileId });
    await shareWishlist(ctx, {
      family,
      wishlistId: older.id,
      profileId: recipient.profileId,
      createdAt: new Date('2026-12-01T10:00:00.000Z'),
    });
    await shareWishlist(ctx, {
      family,
      wishlistId: newer.id,
      profileId: recipient.profileId,
      createdAt: new Date('2026-12-02T10:00:00.000Z'),
    });
    expect(expectList(await getShared(recipientCookie)).wishlists.map((item) => item.id)).toEqual([
      newer.id,
      older.id,
    ]);

    const reshare = await ctx.app.inject({
      method: 'POST',
      url: `/api/wishlists/${older.id}/shares`,
      headers: { cookie: await sessionCookie(ctx, owner), origin: ctx.config.appUrl },
      payload: { profileIds: [recipient.profileId] },
    });
    expect(reshare.statusCode).toBe(204);

    expect(expectList(await getShared(recipientCookie)).wishlists.map((item) => item.id)).toEqual([
      newer.id,
      older.id,
    ]);
  });

  it('F5 T020 FR-042: без сессии → 401 UNAUTHENTICATED; с сессией → 200', async () => {
    const { family, owner, recipient, recipientCookie } = await setup();
    const list = await createWishlist(ctx, { family, profileId: owner.profileId });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });

    const response = await getShared();

    expectEnvelope(response, 401, 'UNAUTHENTICATED');
    expect(response.body).not.toContain(list.id);
    expectList(await getShared(recipientCookie));
  });
});
