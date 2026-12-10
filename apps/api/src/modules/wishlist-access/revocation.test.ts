import type {
  SharedWishlistPage,
  SharedWishlistsResponse,
  Wishlist,
  WishlistsResponse,
} from '@family-wishlist/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { shareLink, wishlistShare } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createFamily,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';

// F5 T053 · User Story 4: отзыв доступа и ссылки действует со следующего запроса. Источник:
// specs/006-wishlist-access/tasks.md T053; spec.md US4 (сценарии 1–6), Edge Cases («Доступ отозван,
// пока страница открыта», «Ссылка отозвана или заменена, пока страница у гостя открыта»),
// Clarifications (повторное открытие — новый доступ, первым в «Открытые мне»); FR-006, FR-020…FR-022,
// FR-024, FR-035; AC-4, AC-6, AC-7; N-SEC-06; SC-004, SC-006; contracts/api.md L-12…L-15, SH-1,
// SH-2, G-1; research.md R-8, R-9, R-22; D-21.
// D-21 при одновременных L-14 — `link-issue.test.ts` (T037), здесь не повторяется.
// API реализован в US1 (L-13) и US3 (L-14, L-15): падение подтверждается временной поломкой (P-8).
// Токены — случайные значения API и фабрик (C14), в снимки не пишутся.

const GUEST_URL = '/api/public/wishlist';
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
// Токен верного формата, которого нет в БД (R-4).
const UNKNOWN_TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';
// Заголовки, зависящие от времени и счётчика лимита, а не от токена (R-22).
const VOLATILE_HEADERS = ['date', 'x-ratelimit-remaining', 'x-ratelimit-reset'];
// Желаний больше страницы SH-2 и G-1 (50): у первой страницы есть `nextCursor`.
const LONG_LIST = 51;
const HOUR_MS = 3_600_000;

type Setup = {
  family: TestFamily;
  owner: TestUser;
  boris: TestUser;
  vera: TestUser;
  wishlistId: string;
  ownerCookie: string;
};

function fingerprint(response: TestResponse) {
  const headers: Record<string, unknown> = { ...response.headers };
  for (const name of VOLATILE_HEADERS) delete headers[name];
  return { status: response.statusCode, headers, body: response.body };
}

function expectNotFound(response: TestResponse): void {
  expectEnvelope(response, 404, 'NOT_FOUND');
  expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

describe('F5 T053 US4: отзыв доступа и ссылки', () => {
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

  // Каждый тест — со своего адреса: лимит G-1 — 60 в минуту на адрес (R-13).
  let ipSequence = 0;
  function nextIp(): string {
    ipSequence += 1;
    return `198.51.100.${ipSequence % 250}`;
  }

  function get(url: string, cookie: string): Promise<TestResponse> {
    return ctx.app.inject({ method: 'GET', url, headers: { cookie } });
  }

  function send(
    method: 'POST' | 'DELETE',
    url: string,
    cookie: string,
    payload?: object,
  ): Promise<TestResponse> {
    return ctx.app.inject({
      method,
      url,
      headers: { cookie, origin: ctx.config.appUrl },
      ...(payload === undefined ? {} : { payload }),
    });
  }

  function guest(token: string, ip: string, cursor?: string): Promise<TestResponse> {
    return ctx.app.inject({
      method: 'GET',
      url: cursor === undefined ? GUEST_URL : `${GUEST_URL}?cursor=${encodeURIComponent(cursor)}`,
      headers: { authorization: `Bearer ${token}` },
      remoteAddress: ip,
    });
  }

  function unshare(wishlistId: string, profileId: string, cookie: string) {
    return send('DELETE', `/api/wishlists/${wishlistId}/shares/${profileId}`, cookie);
  }

  function share(wishlistId: string, profileIds: string[], cookie: string) {
    return send('POST', `/api/wishlists/${wishlistId}/shares`, cookie, { profileIds });
  }

  function issueLink(wishlistId: string, cookie: string) {
    return send('POST', `/api/wishlists/${wishlistId}/link`, cookie);
  }

  function revokeLink(wishlistId: string, cookie: string) {
    return send('DELETE', `/api/wishlists/${wishlistId}/link`, cookie);
  }

  // Токен из `url` ответа L-14: `${APP_URL}/s#<43 символа base64url>` (R-4).
  function tokenOf(response: TestResponse): string {
    expect(response.statusCode).toBe(201);
    const { url } = response.json<{ url: string }>();
    const match = new RegExp(`^${escapeRegExp(ctx.config.appUrl)}/s#([A-Za-z0-9_-]{43})$`).exec(
      url,
    );
    expect(match, 'url ответа L-14 — APP_URL/s#<43 символа base64url>').not.toBeNull();
    return match?.[1] ?? '';
  }

  function expectPage(response: TestResponse): SharedWishlistPage {
    expect(response.statusCode).toBe(200);
    return response.json<SharedWishlistPage>();
  }

  async function sharedIds(cookie: string): Promise<string[]> {
    const response = await get('/api/shared-wishlists', cookie);
    expect(response.statusCode).toBe(200);
    return response.json<SharedWishlistsResponse>().wishlists.map((item) => item.id);
  }

  async function activeLinks(wishlistId: string) {
    return ctx.db
      .select({ id: shareLink.id })
      .from(shareLink)
      .where(and(eq(shareLink.wishlistId, wishlistId), isNull(shareLink.revokedAt)));
  }

  async function shareRows(wishlistId: string) {
    return ctx.db
      .select({ profileId: wishlistShare.recipientProfileId, createdAt: wishlistShare.createdAt })
      .from(wishlistShare)
      .where(eq(wishlistShare.wishlistId, wishlistId));
  }

  // Владелец — member; Б и В — участники семьи; вишлист из `wishCount` желаний.
  async function setup(wishCount = 2): Promise<Setup> {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const boris = await addMember(ctx, family, { displayName: 'Борис' });
    const vera = await addMember(ctx, family, { displayName: 'Вера' });
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Вишлист Анны',
    });
    for (let index = 0; index < wishCount; index += 1) {
      const wish = await createWish(ctx, {
        family,
        profileId: owner.profileId,
        title: `Желание ${index + 1}`,
      });
      await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    }

    return {
      family,
      owner,
      boris,
      vera,
      wishlistId: list.id,
      ownerCookie: await sessionCookie(ctx, owner),
    };
  }

  describe('отзыв доступа получателя (AC-4, FR-006, N-SEC-06, US4 сценарий 1)', () => {
    it('F5 T053 AC-4, FR-006, N-SEC-06, SC-004: после L-13 следующий SH-2 Б с той же cookie → 404, тело — только конверт; SH-1 Б без вишлиста; доступа Б в БД нет', async () => {
      const s = await setup();
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.wishlistId,
        profileId: s.boris.profileId,
      });
      const borisCookie = await sessionCookie(ctx, s.boris);

      // Б открыл вишлист до отзыва.
      expect(
        expectPage(await get(`/api/shared-wishlists/${s.wishlistId}`, borisCookie)).wishes,
      ).toHaveLength(2);
      expect(await sharedIds(borisCookie)).toEqual([s.wishlistId]);

      const revoked = await unshare(s.wishlistId, s.boris.profileId, s.ownerCookie);
      expect(revoked.statusCode).toBe(204);

      // Та же cookie, без повторного входа.
      const before = await dbSnapshot(ctx.db);
      const response = await get(`/api/shared-wishlists/${s.wishlistId}`, borisCookie);
      expectNotFound(response);
      expect(response.body).not.toContain('Вишлист Анны');
      expect(response.body).not.toContain('Желание 1');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await sharedIds(borisCookie)).toEqual([]);
      expect(await shareRows(s.wishlistId)).toEqual([]);
    });

    it('F5 T053 AC-4, Edge Cases «Доступ отозван, пока страница открыта»: первая страница SH-2 Б с nextCursor; после L-13 следующая страница по курсору → 404', async () => {
      const s = await setup(LONG_LIST);
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.wishlistId,
        profileId: s.boris.profileId,
      });
      const borisCookie = await sessionCookie(ctx, s.boris);

      const first = expectPage(await get(`/api/shared-wishlists/${s.wishlistId}`, borisCookie));
      expect(first.wishes).toHaveLength(50);
      expect(first.nextCursor).not.toBeNull();
      const cursor = first.nextCursor ?? '';
      const nextUrl = `/api/shared-wishlists/${s.wishlistId}?cursor=${encodeURIComponent(cursor)}`;

      // Контроль: до отзыва запрос следующей страницы отдаётся. Состав следующей страницы SH-2 —
      // T064 (курсор SH-2 — T066, US7).
      expectPage(await get(nextUrl, borisCookie));

      expect((await unshare(s.wishlistId, s.boris.profileId, s.ownerCookie)).statusCode).toBe(204);

      const response = await get(nextUrl, borisCookie);
      expectNotFound(response);
      expect(response.body).not.toContain(`Желание ${LONG_LIST}`);
    });
  });

  describe('отзыв ссылки (AC-6, FR-021, FR-024, US4 сценарий 2)', () => {
    it('F5 T053 AC-6, FR-021, FR-024, N-SEC-06, SC-006: после L-15 G-1 с прежним токеном → 404, побайтно равный ответу на несуществующий токен (без date, x-ratelimit-*)', async () => {
      const s = await setup();
      const token = tokenOf(await issueLink(s.wishlistId, s.ownerCookie));
      const ip = nextIp();

      // Гость открыл ссылку до отзыва.
      expect(expectPage(await guest(token, ip)).wishlist.title).toBe('Вишлист Анны');

      const revoked = await revokeLink(s.wishlistId, s.ownerCookie);
      expect(revoked.statusCode).toBe(204);

      const afterRevoke = await guest(token, ip);
      const unknown = await guest(UNKNOWN_TOKEN, ip);
      expectNotFound(afterRevoke);
      expectNotFound(unknown);
      expect(afterRevoke.body).not.toContain('Вишлист Анны');
      expect(fingerprint(afterRevoke)).toEqual(fingerprint(unknown));
      expect(await activeLinks(s.wishlistId)).toEqual([]);
    });

    it('F5 T053 AC-6, Edge Cases «Ссылка отозвана, пока страница у гостя открыта»: первая страница G-1 с nextCursor; после L-15 следующая страница по курсору → 404, как несуществующий токен', async () => {
      const s = await setup(LONG_LIST);
      const token = tokenOf(await issueLink(s.wishlistId, s.ownerCookie));
      const ip = nextIp();

      const first = expectPage(await guest(token, ip));
      expect(first.wishes).toHaveLength(50);
      expect(first.nextCursor).not.toBeNull();
      const cursor = first.nextCursor ?? '';
      expect(expectPage(await guest(token, ip, cursor)).wishes).toHaveLength(1);

      expect((await revokeLink(s.wishlistId, s.ownerCookie)).statusCode).toBe(204);

      const afterRevoke = await guest(token, ip, cursor);
      expectNotFound(afterRevoke);
      expect(fingerprint(afterRevoke)).toEqual(fingerprint(await guest(UNKNOWN_TOKEN, ip, cursor)));
    });

    it('F5 T053 AC-6, FR-021: отозвана ссылка, созданная фабрикой, — G-1 → 404, побайтно как несуществующий токен', async () => {
      const s = await setup();
      const link = await createShareLink(ctx, { family: s.family, wishlistId: s.wishlistId });
      const ip = nextIp();
      expectPage(await guest(link.token, ip));

      expect((await revokeLink(s.wishlistId, s.ownerCookie)).statusCode).toBe(204);

      const afterRevoke = await guest(link.token, ip);
      expectNotFound(afterRevoke);
      expect(fingerprint(afterRevoke)).toEqual(fingerprint(await guest(UNKNOWN_TOKEN, ip)));
    });
  });

  // F5 T077, /verify-spec. Источник: spec.md FR-022 — ссылка действует до отзыва, срока нет.
  // Возраст ссылки задаётся прямым UPDATE: через L-14 ссылку пятилетней давности не получить.
  describe('без срока действия (FR-022)', () => {
    it('F5 T077 FR-022: ссылка L-14, created_at сдвинут на 5 лет назад — G-1 с тем же токеном → 200 с тем же вишлистом; L-11 link.active: true', async () => {
      const s = await setup();
      const token = tokenOf(await issueLink(s.wishlistId, s.ownerCookie));
      const ip = nextIp();

      const aged = await ctx.db
        .update(shareLink)
        .set({ createdAt: sql`now() - interval '5 years'` })
        .where(eq(shareLink.wishlistId, s.wishlistId))
        .returning({ createdAt: shareLink.createdAt, revokedAt: shareLink.revokedAt });
      expect(aged).toHaveLength(1);
      expect(aged[0]?.revokedAt).toBeNull();
      const fourYearsAgo = Date.now() - 4 * 365 * 24 * HOUR_MS;
      expect(aged[0]?.createdAt.getTime()).toBeLessThan(fourYearsAgo);

      const page = expectPage(await guest(token, ip));
      expect(page.wishlist.title).toBe('Вишлист Анны');
      expect(page.wishes.map((wish) => wish.title).sort()).toEqual(['Желание 1', 'Желание 2']);

      const access = await get(`/api/wishlists/${s.wishlistId}/access`, s.ownerCookie);
      expect(access.statusCode).toBe(200);
      expect(access.json<{ link: { active: boolean } }>().link).toEqual({ active: true });
      expect(await activeLinks(s.wishlistId)).toHaveLength(1);
    });
  });

  describe('«Новая ссылка» (AC-7, FR-020, D-21, US4 сценарий 3)', () => {
    it('F5 T053 AC-7, FR-020, D-21, N-SEC-06: после второго L-14 прежний токен → 404, побайтно как несуществующий; новый → 200; активная ссылка одна', async () => {
      const s = await setup();
      const oldToken = tokenOf(await issueLink(s.wishlistId, s.ownerCookie));
      const ip = nextIp();
      expectPage(await guest(oldToken, ip));

      const newToken = tokenOf(await issueLink(s.wishlistId, s.ownerCookie));
      expect(newToken).not.toBe(oldToken);

      const old = await guest(oldToken, ip);
      expectNotFound(old);
      expect(old.body).not.toContain('Вишлист Анны');
      expect(fingerprint(old)).toEqual(fingerprint(await guest(UNKNOWN_TOKEN, ip)));
      expect(expectPage(await guest(newToken, ip)).wishlist.title).toBe('Вишлист Анны');
      expect(await activeLinks(s.wishlistId)).toHaveLength(1);
    });

    it('F5 T053 AC-7, FR-021, US4 Independent Test: «Новая ссылка», затем L-15 — не работают ни прежняя, ни новая ссылка', async () => {
      const s = await setup();
      const oldToken = tokenOf(await issueLink(s.wishlistId, s.ownerCookie));
      const newToken = tokenOf(await issueLink(s.wishlistId, s.ownerCookie));
      const ip = nextIp();
      expectPage(await guest(newToken, ip));

      expect((await revokeLink(s.wishlistId, s.ownerCookie)).statusCode).toBe(204);

      const unknown = fingerprint(await guest(UNKNOWN_TOKEN, ip));
      for (const token of [oldToken, newToken]) {
        const response = await guest(token, ip);
        expectNotFound(response);
        expect(fingerprint(response)).toEqual(unknown);
      }
      expect(await activeLinks(s.wishlistId)).toEqual([]);
    });
  });

  describe('пометка «Открыт» (US4 сценарий 4, FR-007, R-10)', () => {
    async function isOpen(wishlistId: string, cookie: string): Promise<boolean[]> {
      const list = await get('/api/wishlists', cookie);
      const one = await get(`/api/wishlists/${wishlistId}`, cookie);
      expect(list.statusCode).toBe(200);
      expect(one.statusCode).toBe(200);
      const fromList = list
        .json<WishlistsResponse>()
        .wishlists.find((item) => item.id === wishlistId);
      expect(fromList).toBeDefined();
      return [fromList?.isOpen ?? true, one.json<Wishlist>().isOpen];
    }

    it('F5 T053 US4 сценарий 4, FR-007: вишлист открыт Б и по ссылке — после L-13 ещё открыт (ссылка), после L-15 isOpen: false в L-1 и L-3', async () => {
      const s = await setup();
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.wishlistId,
        profileId: s.boris.profileId,
      });
      tokenOf(await issueLink(s.wishlistId, s.ownerCookie));
      expect(await isOpen(s.wishlistId, s.ownerCookie)).toEqual([true, true]);

      expect((await unshare(s.wishlistId, s.boris.profileId, s.ownerCookie)).statusCode).toBe(204);
      expect(await isOpen(s.wishlistId, s.ownerCookie)).toEqual([true, true]);

      expect((await revokeLink(s.wishlistId, s.ownerCookie)).statusCode).toBe(204);
      expect(await isOpen(s.wishlistId, s.ownerCookie)).toEqual([false, false]);
    });

    it('F5 T053 US4 сценарий 4, FR-007: порядок обратный — после L-15 ещё открыт (Б), после L-13 isOpen: false', async () => {
      const s = await setup();
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.wishlistId,
        profileId: s.boris.profileId,
      });
      await createShareLink(ctx, { family: s.family, wishlistId: s.wishlistId });

      expect((await revokeLink(s.wishlistId, s.ownerCookie)).statusCode).toBe(204);
      expect(await isOpen(s.wishlistId, s.ownerCookie)).toEqual([true, true]);

      expect((await unshare(s.wishlistId, s.boris.profileId, s.ownerCookie)).statusCode).toBe(204);
      expect(await isOpen(s.wishlistId, s.ownerCookie)).toEqual([false, false]);
    });
  });

  describe('другой получатель (US4 сценарий 5)', () => {
    it('F5 T053 US4 сценарий 5, FR-006: вишлист открыт Б и В; после отзыва Б — В: SH-2 → 200, вишлист в SH-1; Б → 404; доступ В в БД на месте', async () => {
      const s = await setup();
      for (const user of [s.boris, s.vera]) {
        await shareWishlist(ctx, {
          family: s.family,
          wishlistId: s.wishlistId,
          profileId: user.profileId,
        });
      }
      const borisCookie = await sessionCookie(ctx, s.boris);
      const veraCookie = await sessionCookie(ctx, s.vera);
      expectPage(await get(`/api/shared-wishlists/${s.wishlistId}`, veraCookie));

      expect((await unshare(s.wishlistId, s.boris.profileId, s.ownerCookie)).statusCode).toBe(204);

      expectNotFound(await get(`/api/shared-wishlists/${s.wishlistId}`, borisCookie));
      const page = expectPage(await get(`/api/shared-wishlists/${s.wishlistId}`, veraCookie));
      expect(page.wishlist.title).toBe('Вишлист Анны');
      expect(page.wishes).toHaveLength(2);
      expect(await sharedIds(veraCookie)).toEqual([s.wishlistId]);
      expect((await shareRows(s.wishlistId)).map((row) => row.profileId)).toEqual([
        s.vera.profileId,
      ]);
    });
  });

  describe('повторное открытие после отзыва (US4 сценарий 6, Clarifications, ✅ Q-58)', () => {
    it('F5 T053 US4 сценарий 6, FR-006, Clarifications: L-13, затем L-12 — новая строка доступа с created_at позже прежнего; вишлист первым в SH-1 Б', async () => {
      const s = await setup();
      const second = await createWishlist(ctx, {
        family: s.family,
        profileId: s.owner.profileId,
        title: 'Второй вишлист',
      });
      const now = Date.now();
      // Первый вишлист открыт Б раньше второго: в SH-1 он второй.
      const original = await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.wishlistId,
        profileId: s.boris.profileId,
        createdAt: new Date(now - 2 * HOUR_MS),
      });
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: second.id,
        profileId: s.boris.profileId,
        createdAt: new Date(now - HOUR_MS),
      });
      const borisCookie = await sessionCookie(ctx, s.boris);
      expect(await sharedIds(borisCookie)).toEqual([second.id, s.wishlistId]);

      expect((await unshare(s.wishlistId, s.boris.profileId, s.ownerCookie)).statusCode).toBe(204);
      expect(await sharedIds(borisCookie)).toEqual([second.id]);

      expect((await share(s.wishlistId, [s.boris.profileId], s.ownerCookie)).statusCode).toBe(204);

      const rows = await shareRows(s.wishlistId);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.profileId).toBe(s.boris.profileId);
      expect(rows[0]?.createdAt.getTime()).toBeGreaterThan(original.createdAt.getTime());
      expect(rows[0]?.createdAt.getTime()).toBeGreaterThan(now - HOUR_MS);
      expect(await sharedIds(borisCookie)).toEqual([s.wishlistId, second.id]);
      expectPage(await get(`/api/shared-wishlists/${s.wishlistId}`, borisCookie));
    });
  });

  describe('без условий о бронях (FR-035; полная проверка — F6)', () => {
    it('F5 T053 FR-035: открытый Б и по ссылке вишлист — L-13 → 204, L-14 → 201, L-15 → 204, L-5 → 204 без тела запроса и без подтверждения', async () => {
      const s = await setup();
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.wishlistId,
        profileId: s.boris.profileId,
      });
      await createShareLink(ctx, { family: s.family, wishlistId: s.wishlistId });

      expect((await unshare(s.wishlistId, s.boris.profileId, s.ownerCookie)).statusCode).toBe(204);
      tokenOf(await issueLink(s.wishlistId, s.ownerCookie));
      expect((await revokeLink(s.wishlistId, s.ownerCookie)).statusCode).toBe(204);

      // Вишлист снова открыт Б и по ссылке: удаление открытого вишлиста не требует условий.
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.wishlistId,
        profileId: s.boris.profileId,
      });
      tokenOf(await issueLink(s.wishlistId, s.ownerCookie));
      const deleted = await send('DELETE', `/api/wishlists/${s.wishlistId}`, s.ownerCookie);
      expect(deleted.statusCode).toBe(204);
      expect(await shareRows(s.wishlistId)).toEqual([]);
    });
  });
});
