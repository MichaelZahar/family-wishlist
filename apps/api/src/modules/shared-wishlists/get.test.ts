import {
  errorEnvelopeSchema,
  recipientWishlistPageSchema,
  sharedEventSchema,
  sharedWishlistHeaderSchema,
  sharedWishlistPageSchema,
  sharedWishSchema,
  type SharedWishlistPage,
} from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createEvent,
  createFamily,
  createShareLink,
  createTwoFamilies,
  createWish,
  createWishlist,
  invitationTokenHash,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';

// F5 T021, SH-2, первая страница. Источник: specs/006-wishlist-access/tasks.md T021; spec.md US1
// (сценарии 1, 3, 4, 7), US2 (сценарии 1, 2, 6, 7, 9), FR-010, FR-011, FR-013, FR-015, FR-038…
// FR-040, ✅ Q-12, ✅ Q-59, ✅ Q-60, ✅ Q-64; contracts/api.md SH-2, «Типы», «Уточнения»,
// «Изоляция»; research.md R-3, R-12, R-22; D-09; N-SEC-02. `assertCan` настоящий.

const PAGE_KEYS = Object.keys(sharedWishlistPageSchema.shape).sort();
// F9 T008, FR-026: у SH-2 к заголовку F5 добавлен archived, у G-1 — нет.
const HEADER_KEYS = [...Object.keys(sharedWishlistHeaderSchema.shape), 'archived'].sort();
const WISH_KEYS = Object.keys(sharedWishSchema.shape).sort();
const EVENT_KEYS = Object.keys(sharedEventSchema.shape).sort();
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const NON_UUID_IDS = [
  ['слово', 'not-a-uuid'],
  ['UUID с лишним символом', `${UNKNOWN_ID}0`],
  ['кавычка и SQL', encodeURIComponent("' OR 1=1 --")],
  ['100 символов', 'a'.repeat(100)],
] as const;
const LONG_ID = 'a'.repeat(101);

// Владелец — member; получатель — второй member; член семьи без доступа — третий; admin без доступа.
type Setup = {
  family: TestFamily;
  admin: TestUser;
  owner: TestUser;
  recipient: TestUser;
  outsider: TestUser;
  wishlistId: string;
  recipientCookie: string;
};

describe('F5 T021 SH-2 GET /api/shared-wishlists/:wishlistId', () => {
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

  function getShared(wishlistId: string, cookie?: string) {
    return ctx.app.inject({
      method: 'GET',
      url: `/api/shared-wishlists/${wishlistId}`,
      headers: cookie ? { cookie } : {},
    });
  }

  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const recipient = await addMember(ctx, family, { displayName: 'Борис' });
    const outsider = await addMember(ctx, family, { displayName: 'Вера' });
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      title: 'На день рождения',
    });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });

    return {
      family,
      admin,
      owner,
      recipient,
      outsider,
      wishlistId: list.id,
      recipientCookie: await sessionCookie(ctx, recipient),
    };
  }

  function expectPage(response: TestResponse): SharedWishlistPage {
    expect(response.statusCode).toBe(200);
    const body = response.json<SharedWishlistPage>();

    // Строгие ключи: id вишлиста, isOpen, получателей, ссылки, parseStatus, createdAt и полей брони
    // нет (FR-013, FR-040, R-12).
    expect(Object.keys(body).sort()).toEqual(PAGE_KEYS);
    expect(Object.keys(body.wishlist).sort()).toEqual(HEADER_KEYS);
    if (body.wishlist.event) expect(Object.keys(body.wishlist.event).sort()).toEqual(EVENT_KEYS);
    for (const wish of body.wishes) {
      expect(Object.keys(wish).sort()).toEqual(WISH_KEYS);
    }
    expect(recipientWishlistPageSchema.safeParse(body).success).toBe(true);

    return body;
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  describe('получатель (FR-010, FR-011)', () => {
    it('F5 T021 FR-010, FR-011, ✅ Q-59, ✅ Q-60: получатель → 200 SharedWishlistPage: заголовок, событие, желания со всеми полями в порядке position; Cache-Control: no-store', async () => {
      const { family, owner, recipient, recipientCookie } = await setup();
      const event = await createEvent(ctx, {
        family,
        profileId: owner.profileId,
        type: 'birthday',
        title: 'День рождения Анны',
        date: '1990-06-15',
        yearly: true,
      });
      const withEvent = await createWishlist(ctx, {
        family,
        profileId: owner.profileId,
        title: 'К дню рождения',
        eventId: event.id,
      });
      await shareWishlist(ctx, {
        family,
        wishlistId: withEvent.id,
        profileId: recipient.profileId,
      });
      const full = await createWish(ctx, {
        family,
        profileId: owner.profileId,
        title: 'Наушники',
        description: 'Беспроводные, чёрные',
        url: 'https://shop.example.test/item/1',
        price: '12990.00',
        currency: 'RUB',
        imageUrl: 'https://img.example.test/1.jpg',
        store: 'Магазин',
        parseStatus: 'success',
        createdAt: new Date('2026-12-01T10:00:00.000Z'),
      });
      const bare = await createWish(ctx, { family, profileId: owner.profileId, title: 'Чай' });
      // Порядок position, а не время создания: второе добавлено первым.
      await addToWishlist(ctx, {
        wishlistId: withEvent.id,
        wishId: bare.id,
        familyId: family.id,
        position: 1,
      });
      await addToWishlist(ctx, {
        wishlistId: withEvent.id,
        wishId: full.id,
        familyId: family.id,
        position: 2,
      });

      const response = await getShared(withEvent.id, recipientCookie);

      expect(expectPage(response)).toEqual({
        wishlist: {
          title: 'К дню рождения',
          ownerDisplayName: 'Анна',
          event: { title: 'День рождения Анны', date: '1990-06-15', yearly: true },
          archived: false,
        },
        wishes: [
          {
            id: bare.id,
            title: 'Чай',
            description: null,
            url: null,
            price: null,
            currency: null,
            imageUrl: null,
            store: null,
          },
          {
            id: full.id,
            title: 'Наушники',
            description: 'Беспроводные, чёрные',
            url: 'https://shop.example.test/item/1',
            price: '12990.00',
            currency: 'RUB',
            imageUrl: 'https://img.example.test/1.jpg',
            store: 'Магазин',
          },
        ],
        nextCursor: null,
      });
      expect(response.headers['cache-control']).toBe('no-store');
      // Идентификатор вишлиста и события в ответе не нужен (R-12).
      expect(response.body).not.toContain(event.id);
    });

    it('F5 T021 D-09, FR-032: желание, удалённое из пула, не показывается', async () => {
      const { family, owner, wishlistId, recipientCookie } = await setup();
      const kept = await createWish(ctx, {
        family,
        profileId: owner.profileId,
        title: 'Оставлено',
      });
      const removed = await createWish(ctx, {
        family,
        profileId: owner.profileId,
        title: 'Удалено',
        deletedAt: new Date('2026-12-02T10:00:00.000Z'),
      });
      await addToWishlist(ctx, { wishlistId, wishId: removed.id, familyId: family.id });
      await addToWishlist(ctx, { wishlistId, wishId: kept.id, familyId: family.id });

      const response = await getShared(wishlistId, recipientCookie);

      expect(expectPage(response).wishes.map((wish) => wish.id)).toEqual([kept.id]);
      expect(response.body).not.toContain(removed.id);
      expect(response.body).not.toContain('Удалено');
    });

    it('F5 T021 FR-015, US1 сценарий 7: пустой вишлист → wishes: [], nextCursor: null, event: null', async () => {
      const { wishlistId, recipientCookie } = await setup();

      expect(expectPage(await getShared(wishlistId, recipientCookie))).toEqual({
        wishlist: {
          title: 'На день рождения',
          ownerDisplayName: 'Анна',
          event: null,
          archived: false,
        },
        wishes: [],
        nextCursor: null,
      });
    });

    it('F5 T021 FR-013, ✅ Q-59, ✅ Q-64, US2 сценарий 6: вишлист открыт Б, В и по ссылке — ответ Б без В, ссылки и других событий владельца', async () => {
      const { family, owner, recipient, outsider, recipientCookie } = await setup();
      const listEvent = await createEvent(ctx, {
        family,
        profileId: owner.profileId,
        title: 'Событие вишлиста',
        date: '2027-01-07',
        yearly: false,
        type: 'custom',
      });
      const otherEvent = await createEvent(ctx, {
        family,
        profileId: owner.profileId,
        title: 'Другое событие владельца',
      });
      const list = await createWishlist(ctx, {
        family,
        profileId: owner.profileId,
        eventId: listEvent.id,
      });
      const pooled = await createWish(ctx, {
        family,
        profileId: owner.profileId,
        title: 'Желание пула вне вишлиста',
      });
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId: outsider.profileId });
      const link = await createShareLink(ctx, { family, wishlistId: list.id });

      const response = await getShared(list.id, recipientCookie);

      expect(expectPage(response).wishlist.event).toEqual({
        title: 'Событие вишлиста',
        date: '2027-01-07',
        yearly: false,
      });
      for (const secret of [
        outsider.profileId,
        outsider.displayName,
        recipient.profileId,
        link.id,
        link.token,
        invitationTokenHash(link.token),
        otherEvent.id,
        otherEvent.title,
        listEvent.id,
        pooled.id,
        pooled.title,
        owner.profileId,
        family.id,
      ]) {
        expect(response.body).not.toContain(secret);
      }
    });

    it('F5 T021 ✅ Q-12: admin с доступом → 200, как получатель', async () => {
      const { family, admin, wishlistId } = await setup();
      await shareWishlist(ctx, { family, wishlistId, profileId: admin.profileId });

      const body = expectPage(await getShared(wishlistId, await sessionCookie(ctx, admin)));

      expect(body.wishlist.title).toBe('На день рождения');
    });
  });

  describe('нет доступа: владелец, член семьи без доступа, admin без доступа — 404 (✅ Q-64, US2 сценарии 1, 2)', () => {
    it.each(['owner', 'outsider', 'admin'] as const)(
      'F5 T021 AC-3, ✅ Q-64, N-SEC-02: %s открывает вишлист через SH-2 → 404, данных нет, БД без изменений; получатель → 200',
      async (who) => {
        const users = await setup();
        const wish = await createWish(ctx, {
          family: users.family,
          profileId: users.owner.profileId,
          title: 'Секретное желание',
        });
        await addToWishlist(ctx, {
          wishlistId: users.wishlistId,
          wishId: wish.id,
          familyId: users.family.id,
        });

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[who]),
          request: { method: 'GET', url: `/api/shared-wishlists/${users.wishlistId}` },
        });

        expect(response.body).not.toContain('На день рождения');
        expect(response.body).not.toContain('Секретное желание');
        // Тот же запрос под получателем проходит: 404 выше — из-за области, а не отсутствия роута.
        expect(
          expectPage(await getShared(users.wishlistId, users.recipientCookie)).wishes.map(
            (item) => item.id,
          ),
        ).toEqual([wish.id]);
      },
    );
  });

  describe('изоляция семей (AC-16, US2 сценарий 7, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
      ['member', 'member'],
      ['admin', 'admin'],
    ] as const)(
      'F5 T021 AC-16, N-SEC-02: %s семьи А открывает вишлист %s семьи Б, открытый получателю Б → 404, данных нет; получатель → 200',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const owner = b[ownerRole];
        const recipient = ownerRole === 'admin' ? b.member : b.admin;
        const list = await createWishlist(ctx, {
          family: b.family,
          profileId: owner.profileId,
          title: 'Вишлист семьи Б',
        });
        await shareWishlist(ctx, {
          family: b.family,
          wishlistId: list.id,
          profileId: recipient.profileId,
        });
        await createShareLink(ctx, { family: b.family, wishlistId: list.id });

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: { method: 'GET', url: `/api/shared-wishlists/${list.id}` },
        });

        expect(response.body).not.toContain('Вишлист семьи Б');
        expect(
          expectPage(await getShared(list.id, await sessionCookie(ctx, recipient))).wishlist.title,
        ).toBe('Вишлист семьи Б');
      },
    );
  });

  describe('единый 404 (FR-038, FR-039)', () => {
    it('F5 T021 FR-038: несуществующий UUID → 404; открытый вишлист → 200', async () => {
      const { wishlistId, recipientCookie } = await setup();

      expectNotFound(await getShared(UNKNOWN_ID, recipientCookie));
      expectPage(await getShared(wishlistId, recipientCookie));
    });

    it.each(NON_UUID_IDS)(
      'F5 T021 FR-039, C19: wishlistId не в формате UUID (%s) → 404, БД без изменений; открытый вишлист → 200',
      async (_title, rawId) => {
        const { wishlistId, recipientCookie } = await setup();
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await getShared(rawId, recipientCookie));
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expectPage(await getShared(wishlistId, recipientCookie));
      },
    );

    it('F5 T021 FR-038: тела ответов на свой, неоткрытый в семье, чужой семьи, несуществующий и не-UUID вишлист равны', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const own = await createWishlist(ctx, { family: a.family, profileId: a.member.profileId });
      const unshared = await createWishlist(ctx, {
        family: a.family,
        profileId: a.admin.profileId,
      });
      const otherFamily = await createWishlist(ctx, {
        family: b.family,
        profileId: b.admin.profileId,
      });
      await shareWishlist(ctx, {
        family: b.family,
        wishlistId: otherFamily.id,
        profileId: b.member.profileId,
      });
      const cookie = await sessionCookie(ctx, a.member);

      const responses = [
        await getShared(own.id, cookie),
        await getShared(unshared.id, cookie),
        await getShared(otherFamily.id, cookie),
        await getShared(UNKNOWN_ID, cookie),
        await getShared('not-a-uuid', cookie),
      ];

      for (const response of responses) expectNotFound(response);
      expect(new Set(responses.map((response) => response.body)).size).toBe(1);

      await shareWishlist(ctx, {
        family: a.family,
        wishlistId: unshared.id,
        profileId: a.member.profileId,
      });
      expectPage(await getShared(unshared.id, cookie));
    });
  });

  describe('порядок отказов (R-3, C19)', () => {
    it('F5 T021 FR-042: без сессии → 401 UNAUTHENTICATED, данных нет; получатель → 200', async () => {
      const { wishlistId, recipientCookie } = await setup();

      const response = await getShared(wishlistId);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(response.body).not.toContain('На день рождения');
      expectPage(await getShared(wishlistId, recipientCookie));
    });

    it.each([
      ['не в формате UUID', 'not-a-uuid'],
      ['несуществующий UUID', UNKNOWN_ID],
    ])('F5 T021 C19, R-3: wishlistId %s без сессии → 401, а не 404', async (_title, rawId) => {
      const { wishlistId, recipientCookie } = await setup();

      expectEnvelope(await getShared(rawId), 401, 'UNAUTHENTICATED');
      expectPage(await getShared(wishlistId, recipientCookie));
    });

    it.each([
      ['с сессией', true],
      ['без сессии', false],
    ])(
      'F5 T021 contracts/api.md «Уточнения»: wishlistId 101 символ %s → 400 VALIDATION_ERROR, fields: [], без эха; открытый вишлист → 200',
      async (_title, withSession) => {
        const { wishlistId, recipientCookie } = await setup();

        const response = await getShared(LONG_ID, withSession ? recipientCookie : undefined);
        const body = response.json<Record<string, unknown>>();

        expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
        expect(response.statusCode).toBe(400);
        expect(body).toEqual({
          error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR', fields: [] },
        });
        expect(response.body).not.toContain(LONG_ID);
        expectPage(await getShared(wishlistId, recipientCookie));
      },
    );
  });
});
