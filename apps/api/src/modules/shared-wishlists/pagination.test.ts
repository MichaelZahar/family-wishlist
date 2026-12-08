import {
  SHARED_WISHLISTS_PAGE_SIZE,
  WISHLIST_WISHES_PAGE_SIZE,
  sharedWishlistPageSchema,
  sharedWishlistsResponseSchema,
  type ErrorEnvelope,
  type SharedWishlistPage,
  type SharedWishlistsResponse,
} from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
import { encodePositionCursor } from '../wishlists/cursor.js';

// F5 T064 · User Story 7, SH-1, SH-2 и G-1 с `cursor`. Источник: specs/006-wishlist-access/
// tasks.md T064; spec.md US7 (сценарии 1–3), Clarifications («повторно открытый — первым»),
// FR-008, FR-010, FR-023, FR-036, ✅ Q-58; AC-13; SC-009; contracts/api.md SH-1, SH-2, G-1,
// «Типы» (`SharedWishlistsResponse`, `SharedWishlistPage`), «Уточнения» («SH-1, SH-2, G-1: курсор
// не декодируется — 400 …; длиннее предела — too_big. Курсор проверяет схема query»), «Примеры
// ошибок валидации» (SH-1 `?cursor=%%%`), «Гостевой просмотр» (FR-028); research.md R-3, R-11,
// R-13, R-14; F4 FR-019 (повторно добавленное желание). Токены — значения фабрики (C14).

// Время открытия: группы по 4 вишлиста с одним `created_at` — граница страницы (50) делит группу,
// порядок внутри группы задаёт `wishlist_id` (✅ Q-58).
const BASE = Date.parse('2026-01-01T00:00:00.000Z');
const GROUP = 4;
// Предел страниц при обходе: курсор, который не сдвигает выборку, иначе зациклил бы тест.
const MAX_PAGES = 20;
const VALID_ID = '3f2b8c1e-7a4d-4e5f-9b6a-1c2d3e4f5a6b';
const GUEST_URL = '/api/public/wishlist';
const GUEST_LIMIT = 60;

function b64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}

function query(cursor: string | undefined): string {
  return cursor === undefined ? '' : `?${new URLSearchParams({ cursor }).toString()}`;
}

function ids(pages: { wishes: { id: string }[] }[]): string[] {
  return pages.flatMap((page) => page.wishes.map((item) => item.id));
}

function listIds(pages: SharedWishlistsResponse[]): string[] {
  return pages.flatMap((page) => page.wishlists.map((item) => item.id));
}

function expectCursorError(response: TestResponse, code: string): void {
  expectEnvelope(response, 400, 'VALIDATION_ERROR');
  expect(response.json<ErrorEnvelope>().error.fields).toEqual([{ path: 'cursor', code }]);
}

type Setup = {
  family: TestFamily;
  owners: TestUser[];
  recipient: TestUser;
  recipientCookie: string;
  ownerCookie: string;
};

describe('F5 T064 SH-1, SH-2, G-1 с cursor — постраничная загрузка (US7)', () => {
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

  // Каждый тест G-1 — с нового адреса: 60 запросов в минуту на адрес (R-13).
  let ipSequence = 0;
  function nextIp(): string {
    ipSequence += 1;
    return `198.51.100.${ipSequence % 250}`;
  }

  // Владельцы — admin и два member; получатель — отдельный member той же семьи.
  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx, { admin: { displayName: 'Анна' } });
    const second = await addMember(ctx, family, { displayName: 'Вера' });
    const third = await addMember(ctx, family, { displayName: 'Глеб' });
    const recipient = await addMember(ctx, family, { displayName: 'Борис' });

    return {
      family,
      owners: [admin, second, third],
      recipient,
      recipientCookie: await sessionCookie(ctx, recipient),
      ownerCookie: await sessionCookie(ctx, admin),
    };
  }

  function send(method: 'POST' | 'DELETE', url: string, cookie: string, payload?: object) {
    return ctx.app.inject({
      method,
      url,
      headers: { cookie, origin: ctx.config.appUrl },
      ...(payload ? { payload } : {}),
    });
  }

  // --- SH-1 ---

  function getShared(cursor?: string, cookie?: string) {
    return ctx.app.inject({
      method: 'GET',
      url: `/api/shared-wishlists${query(cursor)}`,
      headers: cookie ? { cookie } : {},
    });
  }

  function expectSharedPage(response: TestResponse): SharedWishlistsResponse {
    expect(response.statusCode).toBe(200);
    const body = response.json<SharedWishlistsResponse>();

    expect(sharedWishlistsResponseSchema.safeParse(body).success).toBe(true);
    expect(body.wishlists.length).toBeLessThanOrEqual(SHARED_WISHLISTS_PAGE_SIZE);
    if (body.nextCursor !== null) expect(body.nextCursor.length).toBeLessThanOrEqual(128);

    return body;
  }

  async function allSharedPages(cookie: string): Promise<SharedWishlistsResponse[]> {
    const pages: SharedWishlistsResponse[] = [];
    let cursor: string | undefined;

    do {
      const page = expectSharedPage(await getShared(cursor, cookie));
      pages.push(page);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined && pages.length < MAX_PAGES);

    expect(pages.at(-1)?.nextCursor).toBeNull();

    return pages;
  }

  // n вишлистов трёх владельцев, открытых получателю фабрикой. Возвращает id в ожидаемом порядке
  // SH-1: `created_at` доступа по убыванию, при равенстве `wishlist_id` по убыванию (✅ Q-58).
  async function seedShared(s: Setup, n: number): Promise<string[]> {
    const rows = await Promise.all(
      Array.from({ length: n }, async (_, i) => {
        const owner = s.owners[i % s.owners.length]!;
        const list = await createWishlist(ctx, { family: s.family, profileId: owner.profileId });
        const createdAt = new Date(BASE + Math.floor(i / GROUP) * 1000);
        await shareWishlist(ctx, {
          family: s.family,
          wishlistId: list.id,
          profileId: s.recipient.profileId,
          createdAt,
        });

        return { id: list.id, at: createdAt.getTime() };
      }),
    );

    return rows
      .sort((left, right) =>
        left.at !== right.at ? right.at - left.at : right.id < left.id ? -1 : 1,
      )
      .map((row) => row.id);
  }

  // Вишлист admin (owners[0]): L-12, L-13 — от его сессии.
  async function seedOwnShared(s: Setup, n: number): Promise<string[]> {
    return seedShared({ ...s, owners: [s.owners[0]!] }, n);
  }

  describe('SH-1: страницы (AC-13, FR-008, ✅ Q-58, R-11)', () => {
    it(
      'F5 T064 AC-13, US7 сценарий 3, ✅ Q-58: 120 открытых вишлистов → страницы 50, 50, 20; каждый один раз; порядок created_at, wishlist_id по убыванию',
      { timeout: 30_000 },
      async () => {
        const s = await setup();
        const order = await seedShared(s, 120);

        const pages = await allSharedPages(s.recipientCookie);

        expect(pages.map((page) => page.wishlists.length)).toEqual([50, 50, 20]);
        expect(pages.map((page) => page.nextCursor === null)).toEqual([false, false, true]);
        const seen = listIds(pages);
        expect(seen).toEqual(order);
        expect(new Set(seen).size).toBe(120);
      },
    );

    it('F5 T064 R-11: ровно 50 открытых вишлистов → одна страница, nextCursor: null', async () => {
      const s = await setup();
      const order = await seedShared(s, 50);

      const pages = await allSharedPages(s.recipientCookie);

      expect(pages).toHaveLength(1);
      expect(listIds(pages)).toEqual(order);
    });

    it('F5 T064 R-11: 51 открытый вишлист → страницы 50 и 1; вторая — открытый раньше всех', async () => {
      const s = await setup();
      const order = await seedShared(s, 51);

      const pages = await allSharedPages(s.recipientCookie);

      expect(pages.map((page) => page.wishlists.length)).toEqual([50, 1]);
      expect(pages[1]?.wishlists[0]?.id).toBe(order[50]);
    });
  });

  describe('SH-1: изменения между запросами страниц (FR-036, Clarifications)', () => {
    it(
      'F5 T064 FR-036: вишлист, открытый между запросами (L-12), на следующих страницах не появляется; на новой первой странице — первый',
      { timeout: 30_000 },
      async () => {
        const s = await setup();
        const order = await seedShared(s, 120);
        const first = expectSharedPage(await getShared(undefined, s.recipientCookie));
        expect(listIds([first])).toEqual(order.slice(0, 50));

        const fresh = await createWishlist(ctx, {
          family: s.family,
          profileId: s.owners[0]!.profileId,
        });
        expect(
          (
            await send('POST', `/api/wishlists/${fresh.id}/shares`, s.ownerCookie, {
              profileIds: [s.recipient.profileId],
            })
          ).statusCode,
        ).toBe(204);

        const second = expectSharedPage(await getShared(first.nextCursor!, s.recipientCookie));
        const third = expectSharedPage(await getShared(second.nextCursor!, s.recipientCookie));

        expect(listIds([second])).toEqual(order.slice(50, 100));
        expect(listIds([third])).toEqual(order.slice(100));
        expect(third.nextCursor).toBeNull();
        expect(listIds([second, third])).not.toContain(fresh.id);

        const again = expectSharedPage(await getShared(undefined, s.recipientCookie));
        expect(again.wishlists[0]?.id).toBe(fresh.id);
      },
    );

    it(
      'F5 T064 FR-036: доступ отозван между запросами (L-13) — вишлист выпадает без пропусков и повторов остальных',
      { timeout: 30_000 },
      async () => {
        const s = await setup();
        const order = await seedOwnShared(s, 120);
        const first = expectSharedPage(await getShared(undefined, s.recipientCookie));
        // Отозваны: вишлист, от которого выдан курсор (последний первой страницы), и первый
        // вишлист следующей страницы.
        const revoked = [order[49]!, order[50]!];

        for (const wishlistId of revoked) {
          expect(
            (
              await send(
                'DELETE',
                `/api/wishlists/${wishlistId}/shares/${s.recipient.profileId}`,
                s.ownerCookie,
              )
            ).statusCode,
          ).toBe(204);
        }

        const second = expectSharedPage(await getShared(first.nextCursor!, s.recipientCookie));
        const third = expectSharedPage(await getShared(second.nextCursor!, s.recipientCookie));

        expect(listIds([second])).toEqual(order.slice(51, 101));
        expect(listIds([third])).toEqual(order.slice(101));
        expect(third.nextCursor).toBeNull();
        const seen = listIds([first, second, third]);
        expect(new Set(seen).size).toBe(seen.length);
        expect(listIds([second, third])).not.toContain(order[49]);
        expect(seen).not.toContain(order[50]);
      },
    );

    it(
      'F5 T064 Clarifications, US2 сценарий 6: доступ отозван и открыт снова между запросами — на следующих страницах его нет, на новой первой странице он первый',
      { timeout: 30_000 },
      async () => {
        const s = await setup();
        const order = await seedOwnShared(s, 120);
        const first = expectSharedPage(await getShared(undefined, s.recipientCookie));
        const reopened = order[70]!;

        expect(
          (
            await send(
              'DELETE',
              `/api/wishlists/${reopened}/shares/${s.recipient.profileId}`,
              s.ownerCookie,
            )
          ).statusCode,
        ).toBe(204);
        expect(
          (
            await send('POST', `/api/wishlists/${reopened}/shares`, s.ownerCookie, {
              profileIds: [s.recipient.profileId],
            })
          ).statusCode,
        ).toBe(204);

        const second = expectSharedPage(await getShared(first.nextCursor!, s.recipientCookie));
        const third = expectSharedPage(await getShared(second.nextCursor!, s.recipientCookie));

        const rest = order.slice(50).filter((id) => id !== reopened);
        expect(listIds([second, third])).toEqual(rest);
        expect(third.nextCursor).toBeNull();

        const again = expectSharedPage(await getShared(undefined, s.recipientCookie));
        expect(again.wishlists[0]?.id).toBe(reopened);
      },
    );
  });

  describe('SH-1: невалидный курсор (R-3, R-11)', () => {
    const INVALID_CURSORS = [
      ['%%% (пример контракта)', '%%%'],
      ['не base64url', '!!!не-base64url!!!'],
      ['без разделителя |', b64(`2026-01-01T00:00:00.000Z${VALID_ID}`)],
      ['дата вне календаря', b64(`2026-13-45T00:00:00.000Z|${VALID_ID}`)],
      ['SQL вместо UUID', b64("2026-01-01T00:00:00.000Z|' OR 1=1 --")],
      ['курсор SH-2 (позиция)', encodePositionCursor(50)],
    ] as const;

    it.each(INVALID_CURSORS)(
      'F5 T064 R-11, contracts «Примеры ошибок валидации»: cursor %s → 400 [{ cursor, invalid_format }]; без сессии — тот же 400, не 401 (R-3)',
      async (_title, cursor) => {
        const s = await setup();
        await seedShared(s, 3);

        const withSession = await getShared(cursor, s.recipientCookie);
        const anonymous = await getShared(cursor);

        expectCursorError(withSession, 'invalid_format');
        expect(withSession.body).not.toContain(cursor);
        expect(anonymous.statusCode).toBe(400);
        expect(anonymous.body).toBe(withSession.body);
      },
    );

    it('F5 T064 R-11: cursor длиннее 128 символов → 400 [{ cursor, too_big }], с сессией и без', async () => {
      const s = await setup();
      const cursor = 'a'.repeat(129);

      expectCursorError(await getShared(cursor, s.recipientCookie), 'too_big');
      expectCursorError(await getShared(cursor), 'too_big');
    });
  });

  // --- SH-2 и G-1 ---

  // Вишлист admin с n желаниями на позициях 1…n, открытый получателю и по ссылке. createdAt
  // желаний убывает с позицией: порядок по createdAt или id дал бы другой порядок, чем position.
  async function seedWishlist(
    s: Setup,
    n: number,
  ): Promise<{ id: string; order: string[]; token: string }> {
    const owner = { family: s.family, profileId: s.owners[0]!.profileId };
    const list = await createWishlist(ctx, owner);
    const wishes = await Promise.all(
      Array.from({ length: n }, (_, i) =>
        createWish(ctx, { ...owner, createdAt: new Date(BASE - i * 1000) }),
      ),
    );
    await Promise.all(
      wishes.map((item, i) =>
        addToWishlist(ctx, {
          wishlistId: list.id,
          wishId: item.id,
          familyId: s.family.id,
          position: i + 1,
        }),
      ),
    );
    await shareWishlist(ctx, {
      family: s.family,
      wishlistId: list.id,
      profileId: s.recipient.profileId,
    });
    const link = await createShareLink(ctx, { family: s.family, wishlistId: list.id });

    return { id: list.id, order: wishes.map((item) => item.id), token: link.token };
  }

  type Reader = {
    name: string;
    read(
      s: Setup,
      list: { id: string; token: string },
      cursor?: string,
      ip?: string,
    ): Promise<TestResponse>;
  };

  const SH2: Reader = {
    name: 'SH-2',
    read: (s, list, cursor) =>
      ctx.app.inject({
        method: 'GET',
        url: `/api/shared-wishlists/${list.id}${query(cursor)}`,
        headers: { cookie: s.recipientCookie },
      }),
  };

  const G1: Reader = {
    name: 'G-1',
    read: (_s, list, cursor, ip) =>
      ctx.app.inject({
        method: 'GET',
        url: `${GUEST_URL}${query(cursor)}`,
        headers: { authorization: `Bearer ${list.token}` },
        remoteAddress: ip ?? nextIp(),
      }),
  };

  function expectWishesPage(response: TestResponse): SharedWishlistPage {
    expect(response.statusCode).toBe(200);
    const body = response.json<SharedWishlistPage>();

    expect(sharedWishlistPageSchema.safeParse(body).success).toBe(true);
    expect(body.wishes.length).toBeLessThanOrEqual(WISHLIST_WISHES_PAGE_SIZE);
    if (body.nextCursor !== null) expect(body.nextCursor.length).toBeLessThanOrEqual(32);

    return body;
  }

  async function allWishesPages(
    reader: Reader,
    s: Setup,
    list: { id: string; token: string },
  ): Promise<SharedWishlistPage[]> {
    const ip = nextIp();
    const pages: SharedWishlistPage[] = [];
    let cursor: string | undefined;

    do {
      const page = expectWishesPage(await reader.read(s, list, cursor, ip));
      pages.push(page);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined && pages.length < MAX_PAGES);

    expect(pages.at(-1)?.nextCursor).toBeNull();
    // Заголовок вишлиста одинаков на каждой странице.
    for (const page of pages) expect(page.wishlist).toEqual(pages[0]?.wishlist);

    return pages;
  }

  describe.each([SH2, G1])('$name: страницы желаний (AC-13, FR-010, FR-023, R-11)', (reader) => {
    it(
      `F5 T064 AC-13, US7 сценарий 1, SC-009: ${reader.name} — 120 желаний → страницы 50, 50, 20; каждое один раз; порядок position`,
      { timeout: 30_000 },
      async () => {
        const s = await setup();
        const list = await seedWishlist(s, 120);

        const pages = await allWishesPages(reader, s, list);

        expect(pages.map((page) => page.wishes.length)).toEqual([50, 50, 20]);
        expect(pages.map((page) => page.nextCursor === null)).toEqual([false, false, true]);
        const seen = ids(pages);
        expect(seen).toEqual(list.order);
        expect(new Set(seen).size).toBe(120);
      },
    );

    it(
      `F5 T064 SC-009, N-PERF-04: ${reader.name} — 500 желаний → каждая страница ≤ 50, все 500 ровно один раз в порядке position`,
      { timeout: 60_000 },
      async () => {
        const s = await setup();
        const list = await seedWishlist(s, 500);

        const pages = await allWishesPages(reader, s, list);

        expect(pages).toHaveLength(10);
        for (const page of pages) {
          expect(page.wishes.length).toBeLessThanOrEqual(WISHLIST_WISHES_PAGE_SIZE);
        }
        const seen = ids(pages);
        expect(new Set(seen).size).toBe(500);
        expect(seen).toEqual(list.order);
      },
    );

    it(`F5 T064 R-11: ${reader.name} — ровно 50 желаний → одна страница, nextCursor: null`, async () => {
      const s = await setup();
      const list = await seedWishlist(s, 50);

      const pages = await allWishesPages(reader, s, list);

      expect(pages).toHaveLength(1);
      expect(ids(pages)).toEqual(list.order);
    });
  });

  describe.each([SH2, G1])(
    '$name: изменения между запросами страниц (FR-036, F4 FR-019)',
    (reader) => {
      it(
        `F5 T064 FR-036, US7 сценарий 2: ${reader.name} — желание, добавленное владельцем между запросами (L-7), — на последней странице; без пропусков и повторов`,
        { timeout: 30_000 },
        async () => {
          const s = await setup();
          const list = await seedWishlist(s, 120);
          const ip = nextIp();
          const first = expectWishesPage(await reader.read(s, list, undefined, ip));
          expect(ids([first])).toEqual(list.order.slice(0, 50));

          const added = await createWish(ctx, {
            family: s.family,
            profileId: s.owners[0]!.profileId,
          });
          expect(
            (
              await send('POST', `/api/wishlists/${list.id}/wishes`, s.ownerCookie, {
                wishIds: [added.id],
              })
            ).statusCode,
          ).toBe(204);

          const second = expectWishesPage(await reader.read(s, list, first.nextCursor!, ip));
          const third = expectWishesPage(await reader.read(s, list, second.nextCursor!, ip));

          expect(ids([second])).toEqual(list.order.slice(50, 100));
          expect(ids([third])).toEqual([...list.order.slice(100), added.id]);
          expect(third.nextCursor).toBeNull();
          const seen = ids([first, second, third]);
          expect(new Set(seen).size).toBe(seen.length);
        },
      );

      it(
        `F5 T064 FR-036, F4 FR-019: ${reader.name} — желание исключено (L-8) и снова добавлено (L-7) между запросами — на новом месте в конце`,
        { timeout: 30_000 },
        async () => {
          const s = await setup();
          const list = await seedWishlist(s, 120);
          const ip = nextIp();
          const first = expectWishesPage(await reader.read(s, list, undefined, ip));
          const readded = list.order[9]!;
          expect(ids([first])).toContain(readded);

          expect(
            (await send('DELETE', `/api/wishlists/${list.id}/wishes/${readded}`, s.ownerCookie))
              .statusCode,
          ).toBe(204);
          expect(
            (
              await send('POST', `/api/wishlists/${list.id}/wishes`, s.ownerCookie, {
                wishIds: [readded],
              })
            ).statusCode,
          ).toBe(204);

          const second = expectWishesPage(await reader.read(s, list, first.nextCursor!, ip));
          const third = expectWishesPage(await reader.read(s, list, second.nextCursor!, ip));

          expect(ids([second])).toEqual(list.order.slice(50, 100));
          expect(ids([third])).toEqual([...list.order.slice(100), readded]);
          expect(third.nextCursor).toBeNull();
        },
      );
    },
  );

  describe.each([SH2, G1])('$name: невалидный курсор (R-3, R-11)', (reader) => {
    const INVALID_CURSORS = [
      ['%%%', '%%%'],
      ['не base64url', '!!!не-base64url!!!'],
      ['0', b64('0')],
      ['не число', b64('abc')],
      ['SQL вместо числа', b64('1 OR 1=1')],
      ['больше integer', b64('2147483648')],
    ] as const;

    it.each(INVALID_CURSORS)(
      `F5 T064 R-11: ${reader.name} — cursor %s → 400 [{ cursor, invalid_format }], не 500`,
      async (_title, cursor) => {
        const s = await setup();
        const list = await seedWishlist(s, 3);

        const response = await reader.read(s, list, cursor);

        expectCursorError(response, 'invalid_format');
        expect(response.body).not.toContain(cursor);
      },
    );

    it(`F5 T064 R-11: ${reader.name} — cursor длиннее 32 символов → 400 [{ cursor, too_big }]`, async () => {
      const s = await setup();
      const list = await seedWishlist(s, 3);

      expectCursorError(await reader.read(s, list, 'a'.repeat(33)), 'too_big');
    });
  });

  describe('SH-2: 400 по query раньше 401 (R-3)', () => {
    it.each([
      ['invalid_format', '%%%'],
      ['too_big', 'a'.repeat(33)],
    ])(
      'F5 T064 R-3: SH-2 без сессии с курсором (%s) → тот же 400, что с сессией, не 401',
      async (code, cursor) => {
        const s = await setup();
        const list = await seedWishlist(s, 3);

        const withSession = await SH2.read(s, list, cursor);
        const anonymous = await ctx.app.inject({
          method: 'GET',
          url: `/api/shared-wishlists/${list.id}${query(cursor)}`,
        });

        expectCursorError(withSession, code);
        expect(anonymous.statusCode).toBe(400);
        expect(anonymous.body).toBe(withSession.body);
      },
    );
  });

  describe('G-1: ответ 400 по курсору (FR-028, R-13, R-14)', () => {
    it.each([
      ['invalid_format', '%%%'],
      ['too_big', 'a'.repeat(33)],
    ])(
      'F5 T064 FR-028: G-1 с курсором (%s) → 400 с Referrer-Policy: no-referrer, Cache-Control: no-store, X-Robots-Tag: noindex',
      async (code, cursor) => {
        const s = await setup();
        const list = await seedWishlist(s, 3);

        const response = await G1.read(s, list, cursor);

        expectCursorError(response, code);
        expect(response.headers['referrer-policy']).toBe('no-referrer');
        expect(response.headers['cache-control']).toBe('no-store');
        expect(response.headers['x-robots-tag']).toBe('noindex');
      },
    );

    it(
      'F5 T064 R-13: 400 по курсору счётчик лимита G-1 не увеличивает — после пяти 400 ещё 60 запросов → 200, 61-й → 429',
      { timeout: 30_000 },
      async () => {
        const s = await setup();
        const list = await seedWishlist(s, 3);
        const ip = nextIp();

        for (const cursor of ['%%%', 'a'.repeat(33), b64('0'), '%%%', 'a'.repeat(33)]) {
          expect((await G1.read(s, list, cursor, ip)).statusCode).toBe(400);
        }
        for (let attempt = 1; attempt <= GUEST_LIMIT; attempt += 1) {
          expect((await G1.read(s, list, undefined, ip)).statusCode, `запрос № ${attempt}`).toBe(
            200,
          );
        }

        expectEnvelope(await G1.read(s, list, undefined, ip), 429, 'RATE_LIMITED');
      },
    );
  });
});
