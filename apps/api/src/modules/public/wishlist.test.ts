import {
  sharedEventSchema,
  sharedWishlistHeaderSchema,
  sharedWishlistPageSchema,
  sharedWishSchema,
  type SharedWishlistPage,
} from '@family-wishlist/shared';
import type { InjectOptions } from 'fastify';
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
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { expectEnvelope, setCookies, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';

// F5 T039, G-1 GET /api/public/wishlist, первая страница. Источник: specs/006-wishlist-access/
// tasks.md T039; spec.md US3 (сценарии 3–5), FR-023…FR-026, FR-028, FR-036, FR-039; AC-5, AC-14,
// AC-15, AC-16; SC-005; contracts/api.md G-1, «Гостевой просмотр», «Типы», «Уточнения»;
// research.md R-4, R-5, R-12, R-13, R-14, R-22 (S-7); ADR-005, ADR-009; docs/permissions.md,
// «Пул желаний» × «Гость» × «Видеть весь пул» ❌. Токены — случайные значения фабрики (C14).

const GUEST_URL = '/api/public/wishlist';
const PAGE_KEYS = Object.keys(sharedWishlistPageSchema.shape).sort();
const HEADER_KEYS = Object.keys(sharedWishlistHeaderSchema.shape).sort();
const WISH_KEYS = Object.keys(sharedWishSchema.shape).sort();
const EVENT_KEYS = Object.keys(sharedEventSchema.shape).sort();
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
// Токен верного формата, которого нет в БД (R-4).
const UNKNOWN_TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';
// Заголовки, зависящие от времени и порядка запросов в счётчике лимита, а не от токена (S-7).
const VOLATILE_HEADERS = ['date', 'x-ratelimit-remaining', 'x-ratelimit-reset'];
const IP = '203.0.113.150';

type Setup = {
  family: TestFamily;
  admin: TestUser;
  owner: TestUser;
  recipient: TestUser;
  outsider: TestUser;
  wishlistId: string;
  eventId: string;
  inList: string[];
  poolOnlyTitle: string;
  token: string;
};

function stableHeaders(response: TestResponse): Record<string, unknown> {
  const headers: Record<string, unknown> = { ...response.headers };
  for (const name of VOLATILE_HEADERS) delete headers[name];
  return headers;
}

// Ответ без изменяющихся заголовков: статус, заголовки, тело (SC-005, S-7).
function fingerprint(response: TestResponse) {
  return { status: response.statusCode, headers: stableHeaders(response), body: response.body };
}

function expectTokenHeaders(response: TestResponse): void {
  expect(response.headers['referrer-policy']).toBe('no-referrer');
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.headers['x-robots-tag']).toBe('noindex');
}

describe('F5 T039 G-1 GET /api/public/wishlist', () => {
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

  // Каждый тест — с нового адреса: 60 запросов в минуту на адрес (R-13) тест не исчерпывает.
  let ipSequence = 0;
  function nextIp(): string {
    ipSequence += 1;
    return `198.51.100.${ipSequence % 250}`;
  }

  function guest(
    authorization: string | undefined,
    options: { url?: string; cookie?: string; method?: InjectOptions['method']; ip?: string } = {},
  ) {
    const headers: Record<string, string> = {};
    if (authorization !== undefined) headers.authorization = authorization;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method: options.method ?? 'GET',
      url: options.url ?? GUEST_URL,
      headers,
      remoteAddress: options.ip ?? IP,
    });
  }

  // Владелец — member с событием и вишлистом из двух желаний; желание пула вне вишлиста; вишлист
  // открыт получателю и по ссылке; член семьи без доступа и admin — для проверки cookie.
  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const recipient = await addMember(ctx, family, { displayName: 'Получатель Борис' });
    const outsider = await addMember(ctx, family, { displayName: 'Вера' });
    const event = await createEvent(ctx, {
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
      title: 'На день рождения',
      eventId: event.id,
    });
    const first = await createWish(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Наушники',
      description: 'Беспроводные',
      url: 'https://shop.example.test/item/1',
      price: '12990.00',
      currency: 'RUB',
      imageUrl: 'https://img.example.test/1.jpg',
      store: 'Магазин',
      parseStatus: 'success',
    });
    const second = await createWish(ctx, { family, profileId: owner.profileId, title: 'Книга' });
    const poolOnlyTitle = 'Только в пуле';
    await createWish(ctx, { family, profileId: owner.profileId, title: poolOnlyTitle });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: first.id, familyId: family.id });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: second.id, familyId: family.id });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });
    const link = await createShareLink(ctx, { family, wishlistId: list.id });

    return {
      family,
      admin,
      owner,
      recipient,
      outsider,
      wishlistId: list.id,
      eventId: event.id,
      inList: [first.id, second.id],
      poolOnlyTitle,
      token: link.token,
    };
  }

  function expectPage(response: TestResponse): SharedWishlistPage {
    expect(response.statusCode).toBe(200);
    const body = response.json<SharedWishlistPage>();

    expect(Object.keys(body).sort()).toEqual(PAGE_KEYS);
    expect(Object.keys(body.wishlist).sort()).toEqual(HEADER_KEYS);
    if (body.wishlist.event) expect(Object.keys(body.wishlist.event).sort()).toEqual(EVENT_KEYS);
    for (const wish of body.wishes) expect(Object.keys(wish).sort()).toEqual(WISH_KEYS);
    expect(sharedWishlistPageSchema.safeParse(body).success).toBe(true);

    return body;
  }

  describe('действующий токен (FR-023, AC-5, R-12)', () => {
    it('F5 T039 FR-023, AC-5, ✅ Q-60: 200 SharedWishlistPage — название, имя владельца, событие, желания в порядке position; тот же ответ, что SH-2 получателю', async () => {
      const s = await setup();

      const response = await guest(`Bearer ${s.token}`, { ip: nextIp() });
      const page = expectPage(response);

      expect(page.wishlist).toEqual({
        title: 'На день рождения',
        ownerDisplayName: 'Анна',
        event: { title: 'День рождения Анны', date: '1990-06-15', yearly: true },
      });
      expect(page.wishes.map((wish) => wish.id)).toEqual(s.inList);
      expect(page.wishes[0]).toEqual({
        id: s.inList[0],
        title: 'Наушники',
        description: 'Беспроводные',
        url: 'https://shop.example.test/item/1',
        price: '12990.00',
        currency: 'RUB',
        imageUrl: 'https://img.example.test/1.jpg',
        store: 'Магазин',
      });
      expect(page.nextCursor).toBeNull();

      // Одна страница для получателя и гостя (R-12, S-4). F9: `archived` — только в SH-2
      // (specs/011-gift-history/contracts/api.md).
      const shared = await ctx.app.inject({
        method: 'GET',
        url: `/api/shared-wishlists/${s.wishlistId}`,
        headers: { cookie: await sessionCookie(ctx, s.recipient) },
      });
      expect(shared.statusCode).toBe(200);
      expect(shared.json<unknown>()).toEqual({
        ...page,
        wishlist: { ...page.wishlist, archived: false },
      });
    });

    it('F5 T039 FR-026, FR-013, ✅ Q-64, «Видеть весь пул» ❌: в ответе нет id вишлиста и события, получателей, факта других ссылок, желаний пула вне вишлиста', async () => {
      const s = await setup();
      // Отозванная ссылка того же вишлиста: её факт ответ не раскрывает.
      await createShareLink(ctx, {
        family: s.family,
        wishlistId: s.wishlistId,
        revokedAt: new Date(Date.now() - 60_000),
      });

      const response = await guest(`Bearer ${s.token}`, { ip: nextIp() });

      expectPage(response);
      expect(response.body).not.toContain(s.wishlistId);
      expect(response.body).not.toContain(s.eventId);
      expect(response.body).not.toContain(s.family.id);
      expect(response.body).not.toContain(s.owner.profileId);
      expect(response.body).not.toContain('Получатель Борис');
      expect(response.body).not.toContain(s.recipient.profileId);
      expect(response.body).not.toContain(s.poolOnlyTitle);
      expect(response.body).not.toContain(s.token);
      expect(response.body).not.toMatch(/share|link|token|recipient|isOpen|revoked/i);
    });

    it('F5 T039 FR-025, R-5: запрос G-1 не меняет БД', async () => {
      const s = await setup();
      const before = await dbSnapshot(ctx.db);

      expectPage(await guest(`Bearer ${s.token}`, { ip: nextIp() }));

      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  describe('недействительная ссылка — один ответ (FR-024, SC-005, S-7)', () => {
    it('F5 T039 FR-024, SC-005, S-7: отозванный, несуществующий, повреждённый (42 символа, схема Basic) токен и запрос без заголовка → 404, совпадают побайтно: статус, заголовки, тело (без date, x-ratelimit-remaining, x-ratelimit-reset)', async () => {
      const s = await setup();
      const revoked = await createShareLink(ctx, {
        family: s.family,
        wishlistId: s.wishlistId,
        revokedAt: new Date(Date.now() - 60_000),
      });
      const ip = nextIp();

      // Контроль: действующий токен с того же адреса → 200.
      expectPage(await guest(`Bearer ${s.token}`, { ip }));

      const responses = [
        await guest(`Bearer ${revoked.token}`, { ip }),
        await guest(`Bearer ${UNKNOWN_TOKEN}`, { ip }),
        await guest(`Bearer ${s.token.slice(0, 42)}`, { ip }),
        await guest(`Basic ${s.token}`, { ip }),
        await guest(undefined, { ip }),
      ];

      const [reference, ...others] = responses.map(fingerprint);
      for (const response of responses) {
        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
      }
      for (const [index, other] of others.entries()) {
        expect(other, `ответ № ${index + 2}`).toEqual(reference);
      }
    });
  });

  describe('изоляция (AC-16, FR-039, N-SEC-02)', () => {
    it('F5 T039 AC-16: токен вишлиста А отдаёт только вишлист А; query с wishlistId вишлиста Б ответ не меняет', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const listA = await createWishlist(ctx, {
        family: a.family,
        profileId: a.member.profileId,
        title: 'Вишлист А',
      });
      const wishA = await createWish(ctx, {
        family: a.family,
        profileId: a.member.profileId,
        title: 'Желание А',
      });
      await addToWishlist(ctx, { wishlistId: listA.id, wishId: wishA.id, familyId: a.family.id });
      const listB = await createWishlist(ctx, {
        family: b.family,
        profileId: b.member.profileId,
        title: 'Вишлист Б',
      });
      const wishB = await createWish(ctx, {
        family: b.family,
        profileId: b.member.profileId,
        title: 'Желание Б',
      });
      await addToWishlist(ctx, { wishlistId: listB.id, wishId: wishB.id, familyId: b.family.id });
      // Второй вишлист семьи А, тоже по ссылке: токен А его не открывает.
      const listA2 = await createWishlist(ctx, {
        family: a.family,
        profileId: a.member.profileId,
        title: 'Вишлист А2',
      });
      await createShareLink(ctx, { family: a.family, wishlistId: listA2.id });
      await createShareLink(ctx, { family: b.family, wishlistId: listB.id });
      const linkA = await createShareLink(ctx, { family: a.family, wishlistId: listA.id });
      const ip = nextIp();

      const plain = await guest(`Bearer ${linkA.token}`, { ip });
      const page = expectPage(plain);
      expect(page.wishlist.title).toBe('Вишлист А');
      expect(page.wishes.map((wish) => wish.id)).toEqual([wishA.id]);
      expect(plain.body).not.toContain('Вишлист Б');
      expect(plain.body).not.toContain('Вишлист А2');

      for (const url of [
        `${GUEST_URL}?wishlistId=${listB.id}`,
        `${GUEST_URL}?wishlistId=${listA2.id}`,
        `${GUEST_URL}?id=${listB.id}&familyId=${b.family.id}`,
      ]) {
        const response = await guest(`Bearer ${linkA.token}`, { url, ip });
        expect(response.statusCode, url).toBe(200);
        expect(response.body, url).toBe(plain.body);
      }
    });

    it('F5 T039 FR-039: путь с идентификатором вишлиста не принимается — /api/public/wishlist/:id → 404 и с действующим токеном', async () => {
      const s = await setup();
      const ip = nextIp();

      expectPage(await guest(`Bearer ${s.token}`, { ip }));
      expectEnvelope(
        await guest(`Bearer ${s.token}`, { url: `${GUEST_URL}/${s.wishlistId}`, ip }),
        404,
        'NOT_FOUND',
      );
    });
  });

  describe('сессия не участвует (FR-026, ADR-005, R-5)', () => {
    it.each(['owner', 'admin', 'recipient', 'outsider'] as const)(
      'F5 T039 FR-026, ADR-005: запрос с cookie сессии (%s) — тот же ответ, что без cookie; Set-Cookie нет',
      async (who) => {
        const s = await setup();
        const ip = nextIp();
        const cookie = await sessionCookie(ctx, s[who]);

        const anonymous = await guest(`Bearer ${s.token}`, { ip });
        const withCookie = await guest(`Bearer ${s.token}`, { ip, cookie });

        expectPage(anonymous);
        expect(withCookie.statusCode).toBe(200);
        expect(withCookie.body).toBe(anonymous.body);
        expect(setCookies(withCookie)).toEqual([]);
      },
    );

    it('F5 T039 FR-024, R-5: недействительный токен с cookie владельца → тот же 404, что без cookie', async () => {
      const s = await setup();
      const ip = nextIp();
      const cookie = await sessionCookie(ctx, s.owner);

      expectPage(await guest(`Bearer ${s.token}`, { ip, cookie }));
      const anonymous = await guest(`Bearer ${UNKNOWN_TOKEN}`, { ip });
      const withCookie = await guest(`Bearer ${UNKNOWN_TOKEN}`, { ip, cookie });

      expectEnvelope(withCookie, 404, 'NOT_FOUND');
      expect(fingerprint(withCookie)).toEqual(fingerprint(anonymous));
    });
  });

  describe('заголовки защиты токена (FR-028, AC-15, R-14)', () => {
    it('F5 T039 FR-028, AC-15: Referrer-Policy: no-referrer, Cache-Control: no-store, X-Robots-Tag: noindex — при 200, 404 и 400 (невалидный курсор)', async () => {
      const s = await setup();
      const ip = nextIp();

      const ok = await guest(`Bearer ${s.token}`, { ip });
      expectPage(ok);
      expectTokenHeaders(ok);

      const notFound = await guest(`Bearer ${UNKNOWN_TOKEN}`, { ip });
      expectEnvelope(notFound, 404, 'NOT_FOUND');
      expectTokenHeaders(notFound);

      const missing = await guest(undefined, { ip });
      expectEnvelope(missing, 404, 'NOT_FOUND');
      expectTokenHeaders(missing);

      const invalid = await guest(`Bearer ${s.token}`, {
        url: `${GUEST_URL}?cursor=%25%25%25`,
        ip,
      });
      expectEnvelope(invalid, 400, 'VALIDATION_ERROR');
      expectTokenHeaders(invalid);
    });
  });

  describe('курсор (R-11, contracts «Уточнения»)', () => {
    it.each([
      ['не декодируется', '%25%25%25', 'invalid_format'],
      ['длиннее 32 символов', 'a'.repeat(33), 'too_big'],
    ])(
      'F5 T039 R-11: курсор %s → 400 VALIDATION_ERROR, fields: cursor %s; без курсора → 200',
      async (_title, cursor, code) => {
        const s = await setup();
        const ip = nextIp();

        expectPage(await guest(`Bearer ${s.token}`, { ip }));
        const response = await guest(`Bearer ${s.token}`, {
          url: `${GUEST_URL}?cursor=${cursor}`,
          ip,
        });

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(response.json<{ error: { fields?: unknown } }>().error.fields).toEqual([
          { path: 'cursor', code },
        ]);
      },
    );
  });

  describe('HEAD не открыт (R-13)', () => {
    it('F5 T039 R-13: HEAD /api/public/wishlist → 404; GET с тем же токеном → 200', async () => {
      const s = await setup();
      const ip = nextIp();

      expectPage(await guest(`Bearer ${s.token}`, { ip }));
      const head = await guest(`Bearer ${s.token}`, { method: 'HEAD', ip });

      expect(head.statusCode).toBe(404);
    });
  });
});
