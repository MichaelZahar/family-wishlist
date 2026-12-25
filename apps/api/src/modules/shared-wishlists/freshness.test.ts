import type {
  SharedWishlistPage,
  SharedWishlistsResponse,
  WishlistAccess,
} from '@family-wishlist/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { member, profile, shareLink, wishlist, wishlistShare } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createEvent,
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

// F5 T057 · User Story 5: актуальность открытого вишлиста и удаление. Источник:
// specs/006-wishlist-access/tasks.md T057; spec.md US5 (сценарии 1–5), Edge Cases («Профиль
// владельца удалён», «Желание входит в два вишлиста, открытых Б», «Разовое событие прошло»),
// Assumptions (AC-12 до мержа F7 — на уровне данных); FR-032…FR-034; AC-10…AC-12; D-09, D-14, D-22;
// data-model.md I-5; contracts/api.md SH-1, SH-2, G-1, L-11.
// Реализация есть (SH-2, G-1 читают текущие данные; каскады — FK миграции F5): падение
// подтверждается временной поломкой (P-8, P-10). Каскады D-22 на уровне БД — T009.
// Каждая проверка после изменения идёт после запроса до изменения: устаревший источник (кэш,
// снимок) отдал бы прежнее состояние. Токены — случайные значения фабрики (C14).

const GUEST_URL = '/api/public/wishlist';
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
// Токен верного формата, которого нет в БД (R-4).
const UNKNOWN_TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';
const VOLATILE_HEADERS = ['date', 'x-ratelimit-remaining', 'x-ratelimit-reset'];

type Setup = {
  family: TestFamily;
  owner: TestUser;
  boris: TestUser;
  vera: TestUser;
  wishlistId: string;
  eventId: string;
  wishIds: string[];
  token: string;
  ownerCookie: string;
  borisCookie: string;
};

// Вид вишлиста получателем или гостем: заголовок и названия желаний по порядку.
type View = { header: SharedWishlistPage['wishlist']; titles: string[] };

function fingerprint(response: TestResponse) {
  const headers: Record<string, unknown> = { ...response.headers };
  for (const name of VOLATILE_HEADERS) delete headers[name];
  return { status: response.statusCode, headers, body: response.body };
}

function expectNotFound(response: TestResponse): void {
  expectEnvelope(response, 404, 'NOT_FOUND');
  expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
}

describe('F5 T057 US5: актуальность и удаление', () => {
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
  let ip = '';
  beforeEach(() => {
    ipSequence += 1;
    ip = `192.0.2.${ipSequence % 250}`;
  });

  function get(url: string, cookie: string): Promise<TestResponse> {
    return ctx.app.inject({ method: 'GET', url, headers: { cookie } });
  }

  function send(
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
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

  function guest(token: string): Promise<TestResponse> {
    return ctx.app.inject({
      method: 'GET',
      url: GUEST_URL,
      headers: { authorization: `Bearer ${token}` },
      remoteAddress: ip,
    });
  }

  function viewOf(response: TestResponse): View {
    expect(response.statusCode).toBe(200);
    const body = response.json<SharedWishlistPage>();
    return { header: body.wishlist, titles: body.wishes.map((wish) => wish.title) };
  }

  async function recipientView(wishlistId: string, cookie: string): Promise<View> {
    const view = viewOf(await get(`/api/shared-wishlists/${wishlistId}`, cookie));
    // F9: `archived` — только в SH-2 (specs/011-gift-history/contracts/api.md); остальной заголовок
    // сравнивается с SH-1 и G-1 целиком.
    const { archived, ...header } = view.header as View['header'] & { archived: boolean };
    expect(archived).toBe(false);
    return { ...view, header };
  }

  async function guestView(token: string): Promise<View> {
    return viewOf(await guest(token));
  }

  async function sharedList(cookie: string): Promise<SharedWishlistsResponse['wishlists']> {
    const response = await get('/api/shared-wishlists', cookie);
    expect(response.statusCode).toBe(200);
    return response.json<SharedWishlistsResponse>().wishlists;
  }

  async function shareRows(where: { wishlistId?: string; profileId?: string }) {
    return ctx.db
      .select({ wishlistId: wishlistShare.wishlistId, profileId: wishlistShare.recipientProfileId })
      .from(wishlistShare)
      .where(
        where.wishlistId
          ? eq(wishlistShare.wishlistId, where.wishlistId)
          : eq(wishlistShare.recipientProfileId, where.profileId ?? ''),
      );
  }

  async function linkRows(wishlistId: string) {
    return ctx.db
      .select({ id: shareLink.id })
      .from(shareLink)
      .where(eq(shareLink.wishlistId, wishlistId));
  }

  // Удаление участника из семьи на уровне данных до мержа F7 (spec.md, Assumptions), как ✅ Q-57
  // в `privacy.test.ts`: строка участия и профиль; связанные строки уходят каскадами D-22.
  async function removeFromFamily(user: TestUser, family: TestFamily): Promise<void> {
    const removed = await ctx.db
      .delete(member)
      .where(and(eq(member.userId, user.userId), eq(member.organizationId, family.id)))
      .returning({ id: member.id });
    expect(removed).toHaveLength(1);
    const deleted = await ctx.db
      .delete(profile)
      .where(eq(profile.id, user.profileId))
      .returning({ id: profile.id });
    expect(deleted).toHaveLength(1);
  }

  // Владелец — member «Анна» с событием; вишлист из четырёх желаний открыт Б и по ссылке; В —
  // участник семьи. Б и гость открыли вишлист до изменений.
  async function setup(): Promise<Setup> {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const boris = await addMember(ctx, family, { displayName: 'Борис' });
    const vera = await addMember(ctx, family, { displayName: 'Вера' });
    const ownerEvent = await createEvent(ctx, {
      family,
      profileId: owner.profileId,
      type: 'birthday',
      title: 'День рождения Анны',
      date: '1990-06-15',
      yearly: true,
    });
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Вишлист Анны',
      eventId: ownerEvent.id,
    });
    const wishIds: string[] = [];
    for (const title of ['Наушники', 'Книга', 'Шарф', 'Кружка']) {
      const wish = await createWish(ctx, { family, profileId: owner.profileId, title });
      await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
      wishIds.push(wish.id);
    }
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: boris.profileId });
    const link = await createShareLink(ctx, { family, wishlistId: list.id });

    return {
      family,
      owner,
      boris,
      vera,
      wishlistId: list.id,
      eventId: ownerEvent.id,
      wishIds,
      token: link.token,
      ownerCookie: await sessionCookie(ctx, owner),
      borisCookie: await sessionCookie(ctx, boris),
    };
  }

  // Вид до изменений: Б (SH-1, SH-2) и гость (G-1) видят исходное состояние.
  async function expectInitial(s: Setup): Promise<void> {
    const initial: View = {
      header: {
        title: 'Вишлист Анны',
        ownerDisplayName: 'Анна',
        event: { title: 'День рождения Анны', date: '1990-06-15', yearly: true },
      },
      titles: ['Наушники', 'Книга', 'Шарф', 'Кружка'],
    };
    expect(await recipientView(s.wishlistId, s.borisCookie)).toEqual(initial);
    expect(await guestView(s.token)).toEqual(initial);
    expect(await sharedList(s.borisCookie)).toEqual([{ id: s.wishlistId, ...initial.header }]);
  }

  describe('состав (AC-10, FR-032, D-09, US5 сценарий 1)', () => {
    it('F5 T057 AC-10, FR-032, D-09: L-7 добавляет желание, W-4 меняет второе, L-8 исключает третье, W-5 удаляет четвёртое — следующие SH-2 и G-1 показывают текущий состав без исключённого и удалённого', async () => {
      const s = await setup();
      await expectInitial(s);
      const [, second, third, fourth] = s.wishIds;
      const added = await createWish(ctx, {
        family: s.family,
        profileId: s.owner.profileId,
        title: 'Плед',
      });

      const responses = [
        await send('POST', `/api/wishlists/${s.wishlistId}/wishes`, s.ownerCookie, {
          wishIds: [added.id],
        }),
        await send('PUT', `/api/wishes/${second}`, s.ownerCookie, {
          title: 'Книга в твёрдой обложке',
        }),
        await send('DELETE', `/api/wishlists/${s.wishlistId}/wishes/${third}`, s.ownerCookie),
        await send('DELETE', `/api/wishes/${fourth}`, s.ownerCookie),
      ];
      expect(responses.map((response) => response.statusCode)).toEqual([204, 200, 204, 204]);

      const expected = ['Наушники', 'Книга в твёрдой обложке', 'Плед'];
      const recipient = await recipientView(s.wishlistId, s.borisCookie);
      const visitor = await guestView(s.token);
      expect(recipient.titles).toEqual(expected);
      expect(visitor.titles).toEqual(expected);
      for (const view of [recipient, visitor]) {
        expect(view.titles).not.toContain('Шарф');
        expect(view.titles).not.toContain('Кружка');
        expect(view.titles).not.toContain('Книга');
      }
    });
  });

  describe('название, событие, имя владельца (US5 сценарий 2, FR-032)', () => {
    it('F5 T057 US5 сценарий 2, FR-032: L-4 меняет название и событие, E-3 меняет имя владельца — SH-1, SH-2, G-1 показывают новые значения', async () => {
      const s = await setup();
      await expectInitial(s);
      const newEvent = await createEvent(ctx, {
        family: s.family,
        profileId: s.owner.profileId,
        type: 'anniversary',
        title: 'Годовщина',
        date: '2015-09-01',
        yearly: true,
      });

      const renamed = await send('PUT', `/api/wishlists/${s.wishlistId}`, s.ownerCookie, {
        title: 'Новое название',
        eventId: newEvent.id,
      });
      expect(renamed.statusCode).toBe(200);
      const me = await send('PATCH', '/api/me', s.ownerCookie, { displayName: 'Аня' });
      expect(me.statusCode).toBe(200);

      const header = {
        title: 'Новое название',
        ownerDisplayName: 'Аня',
        event: { title: 'Годовщина', date: '2015-09-01', yearly: true },
      };
      expect((await recipientView(s.wishlistId, s.borisCookie)).header).toEqual(header);
      expect((await guestView(s.token)).header).toEqual(header);
      expect(await sharedList(s.borisCookie)).toEqual([{ id: s.wishlistId, ...header }]);
    });
  });

  describe('событие отвязано или удалено (US5 сценарий 5)', () => {
    it('F5 T057 US5 сценарий 5: L-4 отвязывает событие — SH-1, SH-2, G-1 → event: null', async () => {
      const s = await setup();
      await expectInitial(s);

      const response = await send('PUT', `/api/wishlists/${s.wishlistId}`, s.ownerCookie, {
        title: 'Вишлист Анны',
        eventId: null,
      });
      expect(response.statusCode).toBe(200);

      expect((await recipientView(s.wishlistId, s.borisCookie)).header.event).toBeNull();
      expect((await guestView(s.token)).header.event).toBeNull();
      expect((await sharedList(s.borisCookie))[0]?.event).toBeNull();
    });

    it('F5 T057 US5 сценарий 5: EV-5 удаляет событие — SH-1, SH-2, G-1 → event: null; вишлист по-прежнему открыт', async () => {
      const s = await setup();
      await expectInitial(s);

      expect((await send('DELETE', `/api/events/${s.eventId}`, s.ownerCookie)).statusCode).toBe(
        204,
      );

      const recipient = await recipientView(s.wishlistId, s.borisCookie);
      const visitor = await guestView(s.token);
      expect(recipient.header.event).toBeNull();
      expect(visitor.header.event).toBeNull();
      expect(recipient.header.title).toBe('Вишлист Анны');
      expect(visitor.titles).toEqual(['Наушники', 'Книга', 'Шарф', 'Кружка']);
      expect((await sharedList(s.borisCookie))[0]?.event).toBeNull();
    });
  });

  describe('удаление вишлиста (AC-11, FR-033, D-14, D-22, I-5, US5 сценарий 3)', () => {
    it('F5 T057 AC-11, FR-033, D-22, I-5: L-5 — SH-2 Б → 404, G-1 → 404 побайтно как несуществующий токен; SH-1 Б пуст; строк wishlist_share и share_link вишлиста нет', async () => {
      const s = await setup();
      await expectInitial(s);
      // Отозванная ранее ссылка тоже удаляется (D-22).
      expect(
        (await send('DELETE', `/api/wishlists/${s.wishlistId}/link`, s.ownerCookie)).statusCode,
      ).toBe(204);
      const active = await createShareLink(ctx, { family: s.family, wishlistId: s.wishlistId });
      expect(await linkRows(s.wishlistId)).toHaveLength(2);
      expect((await guestView(active.token)).titles).toHaveLength(4);

      expect(
        (await send('DELETE', `/api/wishlists/${s.wishlistId}`, s.ownerCookie)).statusCode,
      ).toBe(204);

      const recipient = await get(`/api/shared-wishlists/${s.wishlistId}`, s.borisCookie);
      expectNotFound(recipient);
      expect(recipient.body).not.toContain('Вишлист Анны');
      const visitor = await guest(active.token);
      expectNotFound(visitor);
      expect(fingerprint(visitor)).toEqual(fingerprint(await guest(UNKNOWN_TOKEN)));
      expect(await sharedList(s.borisCookie)).toEqual([]);
      expect(await shareRows({ wishlistId: s.wishlistId })).toEqual([]);
      expect(await linkRows(s.wishlistId)).toEqual([]);
    });
  });

  describe('удаление профиля (AC-12, FR-034, D-22; до мержа F7 — на уровне данных)', () => {
    it('F5 T057 AC-12, FR-034, D-22: профиль получателя Б удалён — строк wishlist_share Б нет; L-11 владельца без Б, В на месте; вишлист и ссылка остаются', async () => {
      const s = await setup();
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.wishlistId,
        profileId: s.vera.profileId,
      });
      const accessUrl = `/api/wishlists/${s.wishlistId}/access`;
      const before = await get(accessUrl, s.ownerCookie);
      expect(before.statusCode).toBe(200);
      expect(
        before
          .json<WishlistAccess>()
          .recipients.map((item) => item.profileId)
          .sort(),
      ).toEqual([s.boris.profileId, s.vera.profileId].sort());

      await removeFromFamily(s.boris, s.family);

      expect(await shareRows({ profileId: s.boris.profileId })).toEqual([]);
      const after = await get(accessUrl, s.ownerCookie);
      expect(after.statusCode).toBe(200);
      expect(after.json<WishlistAccess>()).toEqual({
        recipients: [{ profileId: s.vera.profileId, displayName: 'Вера' }],
        link: { active: true },
      });
      expect(after.body).not.toContain('Борис');
      expect((await guestView(s.token)).header.title).toBe('Вишлист Анны');
    });

    it('F5 T057 Edge Cases «Профиль владельца удалён», D-14, D-22: вишлисты владельца, их доступы и ссылки удалены; G-1 → 404 как несуществующий токен; SH-2 Б → 404, SH-1 Б пуст', async () => {
      const s = await setup();
      const second = await createWishlist(ctx, {
        family: s.family,
        profileId: s.owner.profileId,
        title: 'Второй вишлист Анны',
      });
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: second.id,
        profileId: s.vera.profileId,
      });
      const secondLink = await createShareLink(ctx, { family: s.family, wishlistId: second.id });
      await expectInitial(s);

      await removeFromFamily(s.owner, s.family);

      const owned = await ctx.db
        .select({ id: wishlist.id })
        .from(wishlist)
        .where(eq(wishlist.ownerProfileId, s.owner.profileId));
      expect(owned).toEqual([]);
      for (const wishlistId of [s.wishlistId, second.id]) {
        expect(await shareRows({ wishlistId })).toEqual([]);
        expect(await linkRows(wishlistId)).toEqual([]);
      }
      const unknown = fingerprint(await guest(UNKNOWN_TOKEN));
      for (const token of [s.token, secondLink.token]) {
        const response = await guest(token);
        expectNotFound(response);
        expect(fingerprint(response)).toEqual(unknown);
      }
      expectNotFound(await get(`/api/shared-wishlists/${s.wishlistId}`, s.borisCookie));
      expect(await sharedList(s.borisCookie)).toEqual([]);
      expect(await sharedList(await sessionCookie(ctx, s.vera))).toEqual([]);
    });
  });

  describe('Edge Cases: общее желание и прошедшее событие', () => {
    it('F5 T057 Edge Cases «Желание входит в два вишлиста, открытых Б»: желание — в SH-2 обоих вишлистов и в G-1 по ссылке каждого', async () => {
      const s = await setup();
      const second = await createWishlist(ctx, {
        family: s.family,
        profileId: s.owner.profileId,
        title: 'Второй вишлист Анны',
      });
      const [common] = s.wishIds;
      const own = await createWish(ctx, {
        family: s.family,
        profileId: s.owner.profileId,
        title: 'Только во втором',
      });
      for (const wishId of [own.id, common ?? '']) {
        await addToWishlist(ctx, { wishlistId: second.id, wishId, familyId: s.family.id });
      }
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: second.id,
        profileId: s.boris.profileId,
      });
      const secondLink = await createShareLink(ctx, { family: s.family, wishlistId: second.id });

      const first = await recipientView(s.wishlistId, s.borisCookie);
      const other = await recipientView(second.id, s.borisCookie);
      expect(first.header.title).toBe('Вишлист Анны');
      expect(first.titles).toEqual(['Наушники', 'Книга', 'Шарф', 'Кружка']);
      expect(other.header.title).toBe('Второй вишлист Анны');
      expect(other.titles).toEqual(['Только во втором', 'Наушники']);
      expect((await guestView(s.token)).titles).toEqual(first.titles);
      expect(await guestView(secondLink.token)).toEqual(other);
    });

    it('F5 T057 Edge Cases «Разовое событие вишлиста прошло»: название и дата прошедшего разового события — в SH-1, SH-2 и G-1', async () => {
      const s = await setup();
      const past = await createEvent(ctx, {
        family: s.family,
        profileId: s.owner.profileId,
        type: 'custom',
        title: 'Новоселье',
        date: '2020-03-01',
        yearly: false,
      });
      const list = await createWishlist(ctx, {
        family: s.family,
        profileId: s.owner.profileId,
        title: 'К новоселью',
        eventId: past.id,
      });
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: list.id,
        profileId: s.boris.profileId,
      });
      const link = await createShareLink(ctx, { family: s.family, wishlistId: list.id });

      const event = { title: 'Новоселье', date: '2020-03-01', yearly: false };
      expect((await recipientView(list.id, s.borisCookie)).header.event).toEqual(event);
      expect((await guestView(link.token)).header.event).toEqual(event);
      expect((await sharedList(s.borisCookie)).find((item) => item.id === list.id)?.event).toEqual(
        event,
      );
    });
  });
});
