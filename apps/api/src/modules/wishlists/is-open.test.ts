import { wishlistSchema, type Wishlist, type WishlistsResponse } from '@family-wishlist/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wishlistShare } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createShareLink,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import type { TestResponse } from '../../test/http.js';

// F5 T015, поле `isOpen` в ответах L-1…L-4. Источник: specs/006-wishlist-access/tasks.md T015;
// spec.md FR-007; research.md R-10; data-model.md, «Состояния» («Личный» — нет строк wishlist_share
// и строки share_link с revoked_at IS NULL; «Открыт» — есть строка wishlist_share или активная
// share_link); contracts/api.md, `wishlistSchema`. Состояние создаётся фабриками F5 (T014).

const WISHLIST_KEYS = Object.keys(wishlistSchema.shape).sort();

type Setup = {
  family: TestFamily;
  owner: TestUser;
  recipient: TestUser;
  wishlistId: string;
};

type State = {
  label: string;
  isOpen: boolean;
  arrange: (ctx: TestApp, setup: Setup) => Promise<void>;
};

const STATES: State[] = [
  {
    label: 'без доступов и ссылок («Личный»)',
    isOpen: false,
    arrange: async () => {},
  },
  {
    label: 'строка wishlist_share',
    isOpen: true,
    arrange: async (ctx, { family, recipient, wishlistId }) => {
      await shareWishlist(ctx, { family, wishlistId, profileId: recipient.profileId });
    },
  },
  {
    label: 'активная share_link',
    isOpen: true,
    arrange: async (ctx, { family, wishlistId }) => {
      await createShareLink(ctx, { family, wishlistId });
    },
  },
  {
    label: 'одна отозванная share_link',
    isOpen: false,
    arrange: async (ctx, { family, wishlistId }) => {
      await createShareLink(ctx, {
        family,
        wishlistId,
        revokedAt: new Date('2026-06-02T12:00:00.000Z'),
      });
    },
  },
  {
    label: 'отозванная и активная share_link',
    isOpen: true,
    arrange: async (ctx, { family, wishlistId }) => {
      await createShareLink(ctx, {
        family,
        wishlistId,
        revokedAt: new Date('2026-06-02T12:00:00.000Z'),
      });
      await createShareLink(ctx, { family, wishlistId });
    },
  },
  {
    label: 'строка wishlist_share и активная share_link',
    isOpen: true,
    arrange: async (ctx, { family, recipient, wishlistId }) => {
      await shareWishlist(ctx, { family, wishlistId, profileId: recipient.profileId });
      await createShareLink(ctx, { family, wishlistId });
    },
  },
  {
    label: 'доступ удалён (FR-006)',
    isOpen: false,
    arrange: async (ctx, { family, recipient, wishlistId }) => {
      await shareWishlist(ctx, { family, wishlistId, profileId: recipient.profileId });
      // Отзыв доступа удаляет строку (data-model.md, «Доступ пользователю»): L-13 ещё нет.
      await ctx.db
        .delete(wishlistShare)
        .where(
          and(
            eq(wishlistShare.wishlistId, wishlistId),
            eq(wishlistShare.recipientProfileId, recipient.profileId),
          ),
        );
    },
  },
];

describe('F5 T015 R-10 isOpen в ответах L-1…L-4', () => {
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

  async function setup(): Promise<Setup & { cookie: string }> {
    const { family, admin } = await createFamily(ctx);
    const recipient = await addMember(ctx, family);
    const list = await createWishlist(ctx, { family, profileId: admin.profileId });

    return {
      family,
      owner: admin,
      recipient,
      wishlistId: list.id,
      cookie: await sessionCookie(ctx, admin),
    };
  }

  function expectWishlist(response: TestResponse, status: number): Wishlist {
    expect(response.statusCode).toBe(status);
    const body = response.json<Wishlist>();

    expect(Object.keys(body).sort()).toEqual(WISHLIST_KEYS);
    expect(wishlistSchema.safeParse(body).success).toBe(true);

    return body;
  }

  async function listItem(cookie: string, wishlistId: string): Promise<Wishlist | undefined> {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/wishlists',
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<WishlistsResponse>();
    for (const item of body.wishlists) {
      expect(Object.keys(item).sort()).toEqual(WISHLIST_KEYS);
    }

    return body.wishlists.find((item) => item.id === wishlistId);
  }

  async function getOne(cookie: string, wishlistId: string): Promise<Wishlist> {
    return expectWishlist(
      await ctx.app.inject({
        method: 'GET',
        url: `/api/wishlists/${wishlistId}`,
        headers: { cookie },
      }),
      200,
    );
  }

  async function putOne(cookie: string, wishlistId: string): Promise<Wishlist> {
    return expectWishlist(
      await ctx.app.inject({
        method: 'PUT',
        url: `/api/wishlists/${wishlistId}`,
        headers: { cookie, origin: ctx.config.appUrl },
        payload: { title: 'Новое название' },
      }),
      200,
    );
  }

  describe.each(STATES)('$label → isOpen: $isOpen', ({ isOpen, arrange }) => {
    it(`F5 T015 R-10 FR-007 L-1: элемент списка — isOpen: ${String(isOpen)}`, async () => {
      const { cookie, ...rest } = await setup();
      await arrange(ctx, rest);

      expect((await listItem(cookie, rest.wishlistId))?.isOpen).toBe(isOpen);
    });

    it(`F5 T015 R-10 FR-007 L-3: isOpen: ${String(isOpen)}`, async () => {
      const { cookie, ...rest } = await setup();
      await arrange(ctx, rest);

      expect((await getOne(cookie, rest.wishlistId)).isOpen).toBe(isOpen);
    });

    it(`F5 T015 R-10 FR-007 L-4: isOpen: ${String(isOpen)}`, async () => {
      const { cookie, ...rest } = await setup();
      await arrange(ctx, rest);

      const body = await putOne(cookie, rest.wishlistId);

      expect(body.title).toBe('Новое название');
      expect(body.isOpen).toBe(isOpen);
    });
  });

  it('F5 T015 R-10 L-2: новый вишлист → 201, isOpen: false', async () => {
    const { cookie } = await setup();

    const body = expectWishlist(
      await ctx.app.inject({
        method: 'POST',
        url: '/api/wishlists',
        headers: { cookie, origin: ctx.config.appUrl },
        payload: { title: 'На день рождения' },
      }),
      201,
    );

    expect(body.isOpen).toBe(false);
  });

  it('F5 T015 R-10: пометка относится к своему вишлисту — другие вишлисты владельца остаются isOpen: false', async () => {
    const { cookie, family, owner, recipient, wishlistId } = await setup();
    const shared = await createWishlist(ctx, { family, profileId: owner.profileId });
    const linked = await createWishlist(ctx, { family, profileId: owner.profileId });
    await shareWishlist(ctx, { family, wishlistId: shared.id, profileId: recipient.profileId });
    await createShareLink(ctx, { family, wishlistId: linked.id });

    expect((await listItem(cookie, wishlistId))?.isOpen).toBe(false);
    expect((await listItem(cookie, shared.id))?.isOpen).toBe(true);
    expect((await listItem(cookie, linked.id))?.isOpen).toBe(true);
    expect((await getOne(cookie, wishlistId)).isOpen).toBe(false);
  });

  it('F5 T015 R-10: доступ к вишлисту другого участника не помечает вишлисты получателя', async () => {
    const { family, recipient, wishlistId } = await setup();
    const own = await createWishlist(ctx, { family, profileId: recipient.profileId });
    await shareWishlist(ctx, { family, wishlistId, profileId: recipient.profileId });
    const recipientCookie = await sessionCookie(ctx, recipient);

    expect((await listItem(recipientCookie, own.id))?.isOpen).toBe(false);
    expect(await listItem(recipientCookie, wishlistId)).toBeUndefined();
  });
});
