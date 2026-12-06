import type { Wishlist, WishlistPoolResponse, WishlistsResponse } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wishlist, wishlistItem } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  createTwoFamilies,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';

// F4 T041 · User Story 2. Источник: specs/003-wishlists/tasks.md T041; spec.md US2 (сценарии 2, 6),
// FR-039…FR-043, SC-003; contracts/api.md L-1, L-2, L-7, L-9, «Изоляция» («Идентификаторы в теле —
// отдельными тестами: L-7 с чужим wishId»); research.md R-1, R-6, R-13; data-model.md I-1, I-3;
// D-02; ✅ Q-40; AC-12, AC-14. Код US1 уже ограничен областью: падение подтверждается временной
// поломкой продукта (P-8).

const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };

type Family = { family: TestFamily; admin: TestUser; member: TestUser };

describe('F4 T041 US2: приватность вишлистов', () => {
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

  function inject(method: 'GET' | 'POST', url: string, cookie: string, payload?: object) {
    return ctx.app.inject({
      method,
      url,
      headers: { cookie, origin: ctx.config.appUrl },
      ...(payload ? { payload } : {}),
    });
  }

  async function listIds(cookie: string): Promise<string[]> {
    const response = await inject('GET', '/api/wishlists', cookie);
    expect(response.statusCode).toBe(200);
    return response.json<WishlistsResponse>().wishlists.map((item) => item.id);
  }

  async function itemsOf(wishlistId: string): Promise<string[]> {
    const rows = await ctx.db
      .select({ wishId: wishlistItem.wishId })
      .from(wishlistItem)
      .where(eq(wishlistItem.wishlistId, wishlistId));
    return rows.map((row) => row.wishId);
  }

  function owner(family: Family, role: 'admin' | 'member') {
    return { family: family.family, profileId: family[role].profileId };
  }

  describe('L-1: сценарий 6, ✅ Q-40', () => {
    it('F4 T041 US2-6, FR-039: member и admin одной семьи видят в L-1 только свои вишлисты; вишлистов другой семьи нет', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const memberList = await createWishlist(ctx, owner(a, 'member'));
      const adminList = await createWishlist(ctx, owner(a, 'admin'));
      await createWishlist(ctx, owner(b, 'admin'));
      await createWishlist(ctx, owner(b, 'member'));

      expect(await listIds(await sessionCookie(ctx, a.member))).toEqual([memberList.id]);
      expect(await listIds(await sessionCookie(ctx, a.admin))).toEqual([adminList.id]);
    });
  });

  describe('L-2: I-1', () => {
    it.each([
      ['другого профиля той же семьи', 'sameFamily'],
      ['профиля другой семьи', 'otherFamily'],
    ] as const)(
      'F4 T041 I-1, D-01: familyId и ownerProfileId %s в теле — вишлист создан в профиле актора',
      async (_title, kind) => {
        const { a, b } = await createTwoFamilies(ctx);
        const foreign = kind === 'sameFamily' ? owner(a, 'admin') : owner(b, 'admin');
        const cookie = await sessionCookie(ctx, a.member);

        const response = await inject('POST', '/api/wishlists', cookie, {
          title: 'Подмена владельца',
          familyId: foreign.family.id,
          ownerProfileId: foreign.profileId,
          profileId: foreign.profileId,
        });

        expect(response.statusCode).toBe(201);
        const created = response.json<Wishlist>();
        const [row] = await ctx.db.select().from(wishlist).where(eq(wishlist.id, created.id));
        expect(row).toMatchObject({ familyId: a.family.id, ownerProfileId: a.member.profileId });
        expect(await listIds(cookie)).toEqual([created.id]);
        expect(await listIds(await sessionCookie(ctx, a.admin))).toEqual([]);
      },
    );
  });

  describe('L-7: чужое желание в теле (сценарий 2, AC-12, D-02)', () => {
    it.each([
      ['желание другого профиля той же семьи (admin)', 'sameFamilyAdmin'],
      ['желание другой семьи', 'otherFamily'],
    ] as const)(
      'F4 T041 US2-2, AC-12, D-02: %s → 404, БД без изменений; своё желание → 204',
      async (_title, kind) => {
        const { a, b } = await createTwoFamilies(ctx);
        const cookie = await sessionCookie(ctx, a.member);
        const list = await createWishlist(ctx, owner(a, 'member'));
        const own = await createWish(ctx, owner(a, 'member'));
        const foreign = await createWish(
          ctx,
          kind === 'sameFamilyAdmin' ? owner(a, 'admin') : owner(b, 'admin'),
        );
        const before = await dbSnapshot(ctx.db);

        const response = await inject('POST', `/api/wishlists/${list.id}/wishes`, cookie, {
          wishIds: [foreign.id],
        });

        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
        expect(response.body).not.toContain(foreign.title);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect(await itemsOf(list.id)).toEqual([]);

        // Контроль: тот же запрос со своим желанием проходит.
        const control = await inject('POST', `/api/wishlists/${list.id}/wishes`, cookie, {
          wishIds: [own.id],
        });
        expect(control.statusCode).toBe(204);
        expect(await itemsOf(list.id)).toEqual([own.id]);
      },
    );

    it('F4 T041 AC-12, D-02: admin добавляет в свой вишлист желание member своей семьи → 404', async () => {
      const { a } = await createTwoFamilies(ctx);
      const cookie = await sessionCookie(ctx, a.admin);
      const list = await createWishlist(ctx, owner(a, 'admin'));
      const foreign = await createWish(ctx, owner(a, 'member'));
      const before = await dbSnapshot(ctx.db);

      const response = await inject('POST', `/api/wishlists/${list.id}/wishes`, cookie, {
        wishIds: [foreign.id],
      });

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it.each([
      ['своё + желание другого профиля семьи', 'sameFamily'],
      ['своё + желание другой семьи', 'otherFamily'],
    ] as const)(
      'F4 T041 AC-12, R-6: пакет «%s» → 404, своё не добавлено, БД без изменений',
      async (_title, kind) => {
        const { a, b } = await createTwoFamilies(ctx);
        const cookie = await sessionCookie(ctx, a.member);
        const list = await createWishlist(ctx, owner(a, 'member'));
        const own = await createWish(ctx, owner(a, 'member'));
        const foreign = await createWish(
          ctx,
          kind === 'sameFamily' ? owner(a, 'admin') : owner(b, 'member'),
        );
        const before = await dbSnapshot(ctx.db);

        const response = await inject('POST', `/api/wishlists/${list.id}/wishes`, cookie, {
          wishIds: [own.id, foreign.id],
        });

        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect(await itemsOf(list.id)).toEqual([]);
      },
    );
  });

  describe('L-9: только свои желания (FR-039, I-2)', () => {
    it('F4 T041 FR-039: пул для выбора не показывает желаний другого профиля семьи и другой семьи', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const cookie = await sessionCookie(ctx, a.member);
      const list = await createWishlist(ctx, owner(a, 'member'));
      const own = await createWish(ctx, owner(a, 'member'));
      const sameFamily = await createWish(ctx, { ...owner(a, 'admin'), title: 'Желание admin' });
      const otherFamily = await createWish(ctx, {
        ...owner(b, 'member'),
        title: 'Желание другой семьи',
      });

      const response = await inject('GET', `/api/wishlists/${list.id}/pool`, cookie);

      expect(response.statusCode).toBe(200);
      const body = response.json<WishlistPoolResponse>();
      expect(body.wishes.map((item) => item.id)).toEqual([own.id]);
      expect(response.body).not.toContain(sameFamily.title);
      expect(response.body).not.toContain(otherFamily.title);
    });
  });
});
