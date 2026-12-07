import type { SharedWishlistPage, SharedWishlistsResponse } from '@family-wishlist/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { runWithProfileInput } from '../../auth/profile-context.js';
import { member, profile, shareLink, wishlistShare } from '../../db/schema/index.js';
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
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';

// F5 T032, T043 · User Story 2: приватность открытых вишлистов. Источник: specs/006-wishlist-access/
// tasks.md T032; spec.md US2 (сценарии 1, 2, 7, 8), Edge Cases («Получатель удалён из семьи и снова
// приглашён»), FR-013, FR-038…FR-040, ✅ Q-41, ✅ Q-57; contracts/api.md SH-1, SH-2, L-11, L-12,
// «Изоляция»; research.md R-2, R-22; D-01; AC-2, AC-3, AC-16, AC-17; N-SEC-02.
// Код US1 уже ограничен областями: падение подтверждается временной поломкой продукта (P-8, P-10).
// Данные вымышленные (C14).

const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
// Поля брони в любом регистре и на любом уровне вложенности ответа (FR-040, C13).
const RESERVATION_KEY = /reserv|book|claim|бронь|занят/i;

describe('F5 T032 US2: приватность открытых вишлистов', () => {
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

  function get(url: string, cookie: string): Promise<TestResponse> {
    return ctx.app.inject({ method: 'GET', url, headers: { cookie } });
  }

  async function sharedIds(cookie: string): Promise<string[]> {
    const response = await get('/api/shared-wishlists', cookie);
    expect(response.statusCode).toBe(200);
    return response.json<SharedWishlistsResponse>().wishlists.map((item) => item.id);
  }

  async function expectNotFound(url: string, cookie: string): Promise<TestResponse> {
    const before = await dbSnapshot(ctx.db);
    const response = await get(url, cookie);

    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
    expect(await dbSnapshot(ctx.db)).toEqual(before);
    return response;
  }

  function keysDeep(value: unknown): string[] {
    if (Array.isArray(value)) return value.flatMap(keysDeep);
    if (typeof value !== 'object' || value === null) return [];
    return Object.entries(value).flatMap(([key, nested]) => [key, ...keysDeep(nested)]);
  }

  // Владелец — member; вишлист с двумя желаниями и событием.
  async function ownerWishlist(family: TestFamily, owner: TestUser) {
    const ownerEvent = await createEvent(ctx, { family, profileId: owner.profileId });
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Секретный вишлист',
      eventId: ownerEvent.id,
    });
    for (const title of ['Наушники', 'Книга']) {
      const wish = await createWish(ctx, { family, profileId: owner.profileId, title });
      await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    }
    return list;
  }

  describe('вишлист никому не открыт (AC-2, US2 сценарий 1, ✅ Q-41)', () => {
    it.each(['member', 'admin'] as const)(
      'F5 T032 AC-2, permissions.md «Вишлисты» × «Видеть вишлист» × «Член семьи» ❌ / «admin» «только если открыт ему»: %s семьи — SH-2, L-3, L-6 → 404, вишлиста нет в SH-1',
      async (who) => {
        const { family, admin } = await createFamily(ctx);
        const owner = await addMember(ctx, family);
        const other = who === 'admin' ? admin : await addMember(ctx, family);
        const list = await ownerWishlist(family, owner);
        const cookie = await sessionCookie(ctx, other);

        for (const url of [
          `/api/shared-wishlists/${list.id}`,
          `/api/wishlists/${list.id}`,
          `/api/wishlists/${list.id}/wishes`,
        ]) {
          const response = await expectNotFound(url, cookie);
          expect(response.body).not.toContain('Секретный вишлист');
        }
        expect(await sharedIds(cookie)).toEqual([]);

        // Контроль: владельцу вишлист доступен.
        expect(
          (await get(`/api/wishlists/${list.id}`, await sessionCookie(ctx, owner))).statusCode,
        ).toBe(200);
      },
    );
  });

  describe('вишлист открыт Б (AC-3, US2 сценарий 2)', () => {
    it.each(['member', 'admin'] as const)(
      'F5 T032 AC-3, permissions.md «Вишлисты» × «Видеть вишлист» × «Член семьи» ❌: член семьи В (%s) — SH-2 → 404, вишлиста нет в SH-1; Б — SH-2 → 200',
      async (who) => {
        const { family, admin } = await createFamily(ctx);
        const owner = await addMember(ctx, family);
        const recipient = await addMember(ctx, family);
        const outsider = who === 'admin' ? admin : await addMember(ctx, family);
        const list = await ownerWishlist(family, owner);
        await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });
        const outsiderCookie = await sessionCookie(ctx, outsider);

        const response = await expectNotFound(`/api/shared-wishlists/${list.id}`, outsiderCookie);
        expect(response.body).not.toContain('Секретный вишлист');
        expect(response.body).not.toContain('Наушники');
        expect(await sharedIds(outsiderCookie)).toEqual([]);

        const recipientCookie = await sessionCookie(ctx, recipient);
        const page = await get(`/api/shared-wishlists/${list.id}`, recipientCookie);
        expect(page.statusCode).toBe(200);
        expect(page.json<SharedWishlistPage>().wishlist.title).toBe('Секретный вишлист');
        expect(await sharedIds(recipientCookie)).toEqual([list.id]);
      },
    );
  });

  describe('две семьи (AC-16, D-01, N-SEC-02)', () => {
    it('F5 T032 AC-16, D-01, N-SEC-02: вишлист семьи А открыт пользователю семьи А — пользователь семьи Б: SH-2, L-11 → 404; L-12 со своим profileId → 404, строк не создано; SH-1 без вишлистов семьи А', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const list = await ownerWishlist(a.family, a.member);
      await shareWishlist(ctx, {
        family: a.family,
        wishlistId: list.id,
        profileId: a.admin.profileId,
      });

      for (const user of [b.admin, b.member]) {
        const cookie = await sessionCookie(ctx, user);

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: cookie,
          request: { method: 'GET', url: `/api/shared-wishlists/${list.id}` },
        });
        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: cookie,
          request: { method: 'GET', url: `/api/wishlists/${list.id}/access` },
        });
        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: cookie,
          request: {
            method: 'POST',
            url: `/api/wishlists/${list.id}/shares`,
            headers: { origin: ctx.config.appUrl },
            payload: { profileIds: [user.profileId] },
          },
        });
        expect(await sharedIds(cookie)).toEqual([]);
      }

      const rows = await ctx.db
        .select({ profileId: wishlistShare.recipientProfileId })
        .from(wishlistShare)
        .where(eq(wishlistShare.wishlistId, list.id));
      expect(rows).toEqual([{ profileId: a.admin.profileId }]);

      // Контроль: получатель семьи А видит вишлист, владелец — получателей.
      const recipientCookie = await sessionCookie(ctx, a.admin);
      expect((await get(`/api/shared-wishlists/${list.id}`, recipientCookie)).statusCode).toBe(200);
      expect(await sharedIds(recipientCookie)).toEqual([list.id]);
      const ownerCookie = await sessionCookie(ctx, a.member);
      expect((await get(`/api/wishlists/${list.id}/access`, ownerCookie)).statusCode).toBe(200);
    });

    it('F5 T032 AC-16, N-SEC-02: вишлисты семьи Б, открытые пользователю семьи Б, не видны в SH-1 пользователя семьи А', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const listB = await ownerWishlist(b.family, b.member);
      await shareWishlist(ctx, {
        family: b.family,
        wishlistId: listB.id,
        profileId: b.admin.profileId,
      });
      const listA = await ownerWishlist(a.family, a.member);
      await shareWishlist(ctx, {
        family: a.family,
        wishlistId: listA.id,
        profileId: a.admin.profileId,
      });

      expect(await sharedIds(await sessionCookie(ctx, a.admin))).toEqual([listA.id]);
      expect(await sharedIds(await sessionCookie(ctx, b.admin))).toEqual([listB.id]);
    });
  });

  describe('ссылка вишлиста другой семьи (F5 T043, US2 сценарий 7, AC-16)', () => {
    it('F5 T043 AC-16, N-SEC-02, US2 сценарий 7: пользователь семьи Б — L-14 и L-15 на вишлист семьи А → 404, ссылок не создано и не отозвано; владелец А → 201', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const list = await ownerWishlist(a.family, a.member);
      const existing = await createShareLink(ctx, { family: a.family, wishlistId: list.id });

      for (const user of [b.admin, b.member]) {
        const cookie = await sessionCookie(ctx, user);
        for (const method of ['POST', 'DELETE'] as const) {
          await expectIsolated({
            app: ctx.app,
            db: ctx.db,
            actorCookie: cookie,
            request: {
              method,
              url: `/api/wishlists/${list.id}/link`,
              headers: { origin: ctx.config.appUrl },
            },
          });
        }
      }

      const rows = await ctx.db.select().from(shareLink).where(eq(shareLink.wishlistId, list.id));
      expect(rows).toHaveLength(1);
      expect(rows[0]?.id).toBe(existing.id);
      expect(rows[0]?.revokedAt).toBeNull();

      // Контроль: владелец семьи А выпускает ссылку.
      const issued = await ctx.app.inject({
        method: 'POST',
        url: `/api/wishlists/${list.id}/link`,
        headers: { cookie: await sessionCookie(ctx, a.member), origin: ctx.config.appUrl },
      });
      expect(issued.statusCode).toBe(201);
    });
  });

  describe('профиль пересоздан (✅ Q-57, Edge Cases)', () => {
    // Исключения из семьи в F5 нет (F7): участие и профиль удаляются из БД; доступ профиля уходит
    // каскадом D-22. Повторное вступление — `auth.api.addMember`, как в фабрике `addMember`: хук
    // `afterAddMember` создаёт новый профиль.
    async function removeFromFamily(user: TestUser, family: TestFamily): Promise<void> {
      const removed = await ctx.db
        .delete(member)
        .where(and(eq(member.userId, user.userId), eq(member.organizationId, family.id)))
        .returning({ id: member.id });
      expect(removed).toHaveLength(1);
      await ctx.db.delete(profile).where(eq(profile.id, user.profileId));
    }

    async function rejoinFamily(user: TestUser, family: TestFamily): Promise<TestUser> {
      await runWithProfileInput({ displayName: user.displayName, language: user.language }, () =>
        ctx.auth.api.addMember({
          body: { userId: user.userId, organizationId: family.id, role: 'member' },
        }),
      );
      const [row] = await ctx.db
        .select({ id: profile.id })
        .from(profile)
        .where(eq(profile.userId, user.userId));
      expect(row).toBeDefined();
      return { ...user, profileId: row?.id ?? '', role: 'member' };
    }

    it('F5 T032 ✅ Q-57, Edge Cases, FR-003: получатель удалён из семьи и вступил снова — новый профиль доступа не имеет: SH-2 → 404, SH-1 пуст', async () => {
      const { family } = await createFamily(ctx);
      const owner = await addMember(ctx, family);
      const recipient = await addMember(ctx, family);
      // Второй получатель: доступ к вишлисту у семьи остаётся после удаления первого.
      const coRecipient = await addMember(ctx, family);
      const list = await ownerWishlist(family, owner);
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId: coRecipient.profileId });

      expect(await sharedIds(await sessionCookie(ctx, recipient))).toEqual([list.id]);

      await removeFromFamily(recipient, family);
      const rejoined = await rejoinFamily(recipient, family);
      expect(rejoined.profileId).not.toBe(recipient.profileId);
      const cookie = await sessionCookie(ctx, rejoined);

      const response = await expectNotFound(`/api/shared-wishlists/${list.id}`, cookie);
      expect(response.body).not.toContain('Секретный вишлист');
      expect(await sharedIds(cookie)).toEqual([]);
      const rows = await ctx.db
        .select({ profileId: wishlistShare.recipientProfileId })
        .from(wishlistShare)
        .where(eq(wishlistShare.wishlistId, list.id));
      expect(rows).toEqual([{ profileId: coRecipient.profileId }]);

      // Контроль: второй получатель по-прежнему видит вишлист.
      expect(await sharedIds(await sessionCookie(ctx, coRecipient))).toEqual([list.id]);
    });
  });

  describe('поля брони (FR-040, AC-17, C13)', () => {
    it('F5 T032 FR-040, AC-17: ответы SH-1, SH-2 получателю и L-11 владельцу не содержат полей брони', async () => {
      const { family } = await createFamily(ctx);
      const owner = await addMember(ctx, family);
      const recipient = await addMember(ctx, family);
      const list = await ownerWishlist(family, owner);
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });
      const recipientCookie = await sessionCookie(ctx, recipient);

      const responses = [
        await get('/api/shared-wishlists', recipientCookie),
        await get(`/api/shared-wishlists/${list.id}`, recipientCookie),
        await get(`/api/wishlists/${list.id}/access`, await sessionCookie(ctx, owner)),
      ];

      for (const response of responses) {
        expect(response.statusCode).toBe(200);
        const keys = keysDeep(response.json<unknown>());
        expect(keys.length).toBeGreaterThan(0);
        expect(keys.filter((key) => RESERVATION_KEY.test(key))).toEqual([]);
      }
    });
  });
});
