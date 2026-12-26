import {
  archivedWishlistsResponseSchema,
  type ArchivedWishlistsResponse,
  type WishlistPoolResponse,
  type Wishlist,
  type WishlistAccess,
  type WishlistsResponse,
  type WishlistWishesResponse,
  type WishWishlistsResponse,
  wishlistSchema,
} from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createFamily,
  createTwoFamilies,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import { get, send } from '../../test/family-requests.js';
import { deleteWish, updateWish } from '../../test/feed-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { encodeCursor } from '../wishes/cursor.js';
import { withQueries } from '../../test/owner-privacy.js';

// F9 T021, чтение архива владельцем и управляющим. Источник: specs/011-gift-history/tasks.md T021;
// spec.md FR-009, FR-026, FR-027, FR-044, SC-009, US3.6; contracts/api.md L-17, L-1, L-3, L-6, L-9…
// L-11; data-model.md, индекс `wishlist_archive_idx`; AC-9, AC-13; N-SEC-02. Переход здесь не нужен:
// архивные строки создаёт фабрика.

const URL = '/api/wishlists/archive';
const PAGE = 50;
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

type By = { family: TestFamily; profileId: string };

describe('F9 T021: архив вишлистов владельца', () => {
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

  async function actor() {
    const { family, admin } = await createFamily(ctx);
    const giver = await addMember(ctx, family);

    return {
      by: { family, profileId: admin.profileId },
      family,
      admin,
      giver,
      cookie: await sessionCookie(ctx, admin),
    };
  }

  function archivedList(by: By, eventDate = '2026-03-15', title = 'Прошлый год') {
    return createWishlist(ctx, { ...by, title, archived: { eventTitle: 'Именины', eventDate } });
  }

  function put(list: TestWishlist, wish: TestWish) {
    return addToWishlist(ctx, {
      wishlistId: list.id,
      wishId: wish.id,
      familyId: list.familyId,
    });
  }

  function readArchive(cookie: string, cursor?: string, profileId?: string) {
    const query = cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`;
    return send(ctx, 'GET', `${URL}${query}`, undefined, {
      cookie,
      origin: null,
      ...(profileId === undefined ? {} : { profileId }),
    });
  }

  function readAnonymous(query = '') {
    return send(ctx, 'GET', `${URL}${query}`, undefined, { origin: null });
  }

  function pageOf(response: TestResponse): ArchivedWishlistsResponse {
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json<ArchivedWishlistsResponse>();
    expect(archivedWishlistsResponseSchema.safeParse(body).success).toBe(true);
    expect(Object.keys(body).sort()).toEqual(['nextCursor', 'wishlists']);
    for (const list of body.wishlists) {
      expect(Object.keys(list).sort()).toEqual(Object.keys(wishlistSchema.shape).sort());
    }
    return body;
  }

  async function ok<T>(url: string, cookie: string): Promise<T> {
    const response = await get(ctx, url, cookie);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<T>();
  }

  describe('L-17 (FR-026)', () => {
    it('F9 T021 FR-009, FR-026: вишлист архива — снимок события, event и archivesOn null; активных в ответе нет; Cache-Control: no-store', async () => {
      const { by, cookie } = await actor();
      const list = await archivedList(by);
      await createWishlist(ctx, by);

      const response = await readArchive(cookie);

      expect(pageOf(response)).toEqual({
        wishlists: [
          {
            id: list.id,
            title: 'Прошлый год',
            event: null,
            createdAt: list.createdAt.toISOString(),
            isOpen: false,
            archivesOn: null,
            archive: { eventTitle: 'Именины', eventDate: '2026-03-15' },
          },
        ],
        nextCursor: null,
      });
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('F9 T021 FR-026: архив пуст → 200, wishlists [], nextCursor null', async () => {
      const { by, cookie } = await actor();
      await createWishlist(ctx, by);

      expect(pageOf(await readArchive(cookie))).toEqual({ wishlists: [], nextCursor: null });
    });

    it('F9 T021 FR-026: порядок — день архива, затем id, по убыванию; дата создания не важна', async () => {
      const { by, cookie } = await actor();
      const old = await archivedList(by, '2025-05-01');
      const same = [
        await archivedList(by, '2026-03-15'),
        await archivedList(by, '2026-03-15'),
        await archivedList(by, '2026-03-15'),
      ];
      const latest = await archivedList(by, '2026-06-01');
      const oldest = await archivedList(by, '2024-02-29');

      expect(pageOf(await readArchive(cookie)).wishlists.map(({ id }) => id)).toEqual([
        latest.id,
        ...same
          .map(({ id }) => id)
          .sort()
          .reverse(),
        old.id,
        oldest.id,
      ]);
    });

    it('F9 T021 FR-026, SC-009: 51 вишлист с одним днём архива — страницы 50 и 1 без повторов и пропусков; удаление последнего вишлиста страницы курсор не ломает', async () => {
      const { by, cookie } = await actor();
      const ids: string[] = [];
      for (let index = 0; index < PAGE + 1; index += 1) ids.push((await archivedList(by)).id);
      const order = [...ids].sort().reverse();

      const first = pageOf(await readArchive(cookie));
      expect(first.wishlists.map(({ id }) => id)).toEqual(order.slice(0, PAGE));
      expect(first.nextCursor).not.toBeNull();
      const second = pageOf(await readArchive(cookie, first.nextCursor!));
      expect(second).toMatchObject({ wishlists: [{ id: order[PAGE] }], nextCursor: null });

      const removed = await send(ctx, 'DELETE', `/api/wishlists/${order[PAGE - 1]}`, undefined, {
        cookie,
      });
      expect(removed.statusCode).toBe(204);
      expect(pageOf(await readArchive(cookie, first.nextCursor!))).toEqual(second);
      // Ровно 50 — следующей страницы нет.
      expect(pageOf(await readArchive(cookie)).nextCursor).toBeNull();
    });

    it('F9 T021 FR-026: граница страниц между днями архива — вторая страница продолжает более ранним днём', async () => {
      const { by, cookie } = await actor();
      for (let index = 0; index < PAGE; index += 1) await archivedList(by, '2026-06-01');
      const earlier = await archivedList(by, '2026-03-15');

      const first = pageOf(await readArchive(cookie));
      const second = pageOf(await readArchive(cookie, first.nextCursor!));

      expect(second.wishlists.map(({ id }) => id)).toEqual([earlier.id]);
    });

    it.each([
      ['не base64url', '!!!'],
      ['без разделителя', Buffer.from('2026-03-22').toString('base64url')],
      ['дата вне календаря', b64(`2026-13-45T00:00:00.000Z|${UNKNOWN_ID}`)],
      ['расширенный год', b64(`+275760-09-13T00:00:00.000Z|${UNKNOWN_ID}`)],
      ['невалидный UUID', b64('2026-03-22T00:00:00.000Z|not-a-uuid')],
    ])(
      'F9 T021 contracts L-17, порядок отказов: cursor %s → 400, и без сессии; значения в ответе нет',
      async (_case, cursor) => {
        const { cookie } = await actor();

        for (const response of [
          await readArchive(cookie, cursor),
          await readAnonymous(`?cursor=${encodeURIComponent(cursor)}`),
        ]) {
          expectEnvelope(response, 400, 'VALIDATION_ERROR');
          expect(response.json<unknown>()).toMatchObject({
            error: { fields: [{ path: 'cursor', code: 'invalid_format' }] },
          });
          expect(response.body).not.toContain(cursor);
        }
      },
    );

    it('F9 T021 contracts L-17: cursor длиннее 128 символов → 400 too_big; без сессии → 401', async () => {
      const { cookie } = await actor();

      const long = await readArchive(cookie, 'a'.repeat(129));
      expectEnvelope(long, 400, 'VALIDATION_ERROR');
      expect(long.json<unknown>()).toMatchObject({
        error: { fields: [{ path: 'cursor', code: 'too_big' }] },
      });
      expectEnvelope(await readAnonymous(), 401, 'UNAUTHENTICATED');
    });

    it('F9 T021 FR-026, FR-044: управляющий с выбранным ребёнком — архив ребёнка; без заголовка — свой', async () => {
      const { family, by, admin, cookie } = await actor();
      const child = await createChildProfile(ctx, family, admin, 'Маша');
      const own = await archivedList(by);
      const childs = await archivedList({ family, profileId: child.profileId });

      const read = async (profileId?: string) =>
        pageOf(await readArchive(cookie, undefined, profileId)).wishlists.map(({ id }) => id);
      expect(await read(child.profileId)).toEqual([childs.id]);
      expect(await read()).toEqual([own.id]);
    });

    it('F9 T021 US3.6, AC-13, FR-044, N-SEC-02: в архиве — только свои: ни вишлистов другого участника, ни другой семьи; курсор чужого вишлиста их не открывает', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const own = await archivedList({ family: a.family, profileId: a.admin.profileId });
      const foreign = [
        await archivedList({ family: a.family, profileId: a.member.profileId }, '2026-02-01'),
        await archivedList({ family: b.family, profileId: b.admin.profileId }, '2026-02-01'),
      ];
      const cookie = await sessionCookie(ctx, a.admin);
      const before = await dbSnapshot(ctx.db);

      expect(pageOf(await readArchive(cookie)).wishlists.map(({ id }) => id)).toEqual([own.id]);
      for (const { id } of [...foreign, { id: UNKNOWN_ID }]) {
        const cursor = encodeCursor({ createdAt: new Date('2026-05-01T00:00:00.000Z'), id });
        expect(pageOf(await readArchive(cookie, cursor)).wishlists.map((list) => list.id)).toEqual([
          own.id,
        ]);
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  describe('роуты F4, F5 (FR-020, FR-026, FR-027)', () => {
    it('F9 T021 FR-026, FR-020: L-1 и L-10 — только активные вишлисты', async () => {
      const { by, cookie } = await actor();
      const wish = await createWish(ctx, by);
      const active = await createWishlist(ctx, by);
      const archived = await archivedList(by);
      await put(active, wish);
      await put(archived, wish);

      const { wishlists } = await ok<WishlistsResponse>('/api/wishlists', cookie);
      expect(wishlists.map(({ id }) => id)).toEqual([active.id]);
      const listed = await ok<WishWishlistsResponse>(`/api/wishes/${wish.id}/wishlists`, cookie);
      expect(listed.wishlistIds).toEqual([active.id]);
    });

    it('F9 T021 FR-009, FR-026, FR-027: L-3, L-6, L-9, L-11 читают архивный вишлист; isOpen — по получателям, link.active false', async () => {
      const { by, family, giver, cookie } = await actor();
      const wish = await createWish(ctx, { ...by, title: 'Книга' });
      const loose = await createWish(ctx, { ...by, title: 'Плед' });
      const list = await archivedList(by);
      await put(list, wish);
      const url = `/api/wishlists/${list.id}`;
      expect(await ok<Wishlist>(url, cookie)).toMatchObject({
        id: list.id,
        event: null,
        isOpen: false,
        archivesOn: null,
        archive: { eventTitle: 'Именины', eventDate: '2026-03-15' },
      });

      await shareWishlist(ctx, { family, wishlistId: list.id, profileId: giver.profileId });

      expect(await ok<Wishlist>(url, cookie)).toMatchObject({ isOpen: true });
      expect(pageOf(await readArchive(cookie)).wishlists).toMatchObject([{ isOpen: true }]);
      const contents = await ok<WishlistWishesResponse>(`${url}/wishes`, cookie);
      expect(contents.wishes).toMatchObject([{ id: wish.id, title: 'Книга', gifted: false }]);
      const pool = await ok<WishlistPoolResponse>(`${url}/pool`, cookie);
      expect(Object.fromEntries(pool.wishes.map(({ id, inWishlist }) => [id, inWishlist]))).toEqual(
        { [wish.id]: true, [loose.id]: false },
      );
      const access = await ok<WishlistAccess>(`${url}/access`, cookie);
      expect(access.link).toMatchObject({ active: false });
      expect(access.recipients).toMatchObject([{ profileId: giver.profileId }]);
    });

    it('F9 T021 FR-027: изменённое через W-4 желание в L-6 архива — с новыми полями, удалённое через W-5 — исчезает; порядок прежний', async () => {
      const { by, cookie } = await actor();
      const wishes = [
        await createWish(ctx, { ...by, title: 'Первое' }),
        await createWish(ctx, { ...by, title: 'Второе' }),
        await createWish(ctx, { ...by, title: 'Третье' }),
      ] as const;
      const list = await archivedList(by);
      for (const wish of wishes) await put(list, wish);
      const titles = async () =>
        (await ok<WishlistWishesResponse>(`/api/wishlists/${list.id}/wishes`, cookie)).wishes.map(
          ({ title }) => title,
        );
      const before = await titles();
      expect([...before].sort()).toEqual(['Второе', 'Первое', 'Третье']);

      expect((await updateWish(ctx, cookie, wishes[0], { title: 'Новое' })).statusCode).toBe(200);
      expect((await deleteWish(ctx, cookie, wishes[1].id)).statusCode).toBe(204);

      expect(await titles()).toEqual(
        before.filter((title) => title !== 'Второе').map((t) => (t === 'Первое' ? 'Новое' : t)),
      );
    });
  });

  // Ревью безопасности: условие по семье не видно по ответу — профиль владельца его уже задаёт (C5).
  it('F9 T021 FR-044, N-SEC-02, C5, D-01: запрос L-17 к wishlist содержит условие family_id, с курсором тоже', async () => {
    const { by, cookie } = await actor();
    const list = await archivedList(by);
    const cursor = encodeCursor({
      createdAt: new Date('2027-01-01T00:00:00.000Z'),
      id: UNKNOWN_ID,
    });

    for (const value of [undefined, cursor]) {
      const { result, queries } = await withQueries(() => readArchive(cookie, value));
      expect(result.statusCode, result.body).toBe(200);
      expect(result.body).toContain(list.id);
      const reads = queries.filter((text) => text.includes('"archived_event_title"'));
      expect(reads).toHaveLength(1);
      const where = reads[0]!.slice(reads[0]!.lastIndexOf(' where '));
      expect(where).toMatch(/"wishlist"\."family_id" = \$\d+|(?<![."])"family_id" = \$\d+/);
    }
  });
});

function b64(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}
