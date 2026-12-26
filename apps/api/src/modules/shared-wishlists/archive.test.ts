import {
  sharedWishlistsResponseSchema,
  type RecipientWishlistPage,
  type SharedWishlistsResponse,
} from '@family-wishlist/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  ARCHIVE_DAY,
  createArchivedList,
  createDatedList,
  DAY_BEFORE,
  dayStart,
  EVENT_DAY,
  getSharedArchive,
  LONG_AGO,
  setDay,
} from '../../test/archive.js';
import {
  addMember,
  createChildProfile,
  createEvent,
  createFamily,
  createTwoFamilies,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
} from '../../test/factories.js';
import { get, send } from '../../test/family-requests.js';
import { deleteWish, updateWish } from '../../test/feed-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { withQueries } from '../../test/owner-privacy.js';
import { encodeCursor } from '../wishes/cursor.js';

// F9 T039, архив получателя: SH-4, SH-1, SH-2. Источник: specs/011-gift-history/tasks.md T039; spec.md
// US4.1, US4.4, FR-026, FR-027, FR-044, FR-006; contracts/api.md SH-1, SH-2, SH-4, «Типы», «Изоляция»;
// research.md R-10, R-11; AC-8, AC-13; D-44; N-SEC-02, N-PERF-04. Архивные строки создаёт фабрика;
// переход — отдельный случай. Роута нет — SH-2 отвечает на `archive` 404: рядом с каждым «нет» — 200.

const PAGE = 50;
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const b64 = (value: string) => Buffer.from(value, 'utf8').toString('base64url');

describe('F9 T039: архив вишлистов получателя', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function setup() {
    const { family, admin } = await createFamily(ctx, { admin: { displayName: 'Галина' } });
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const recipient = await addMember(ctx, family, { displayName: 'Борис' });
    const outsider = await addMember(ctx, family, { displayName: 'Вера' });

    return {
      family,
      admin,
      owner,
      recipient,
      outsider,
      by: { family, profileId: owner.profileId },
      cookie: await sessionCookie(ctx, recipient),
    };
  }

  function pageOf(response: TestResponse): SharedWishlistsResponse {
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json<SharedWishlistsResponse>();
    expect(Object.keys(body).sort()).toEqual(['nextCursor', 'wishlists']);
    expect(sharedWishlistsResponseSchema.safeParse(body).success).toBe(true);

    return body;
  }

  const idsOf = (response: TestResponse) => pageOf(response).wishlists.map(({ id }) => id);
  const archiveIds = async (cookie: string) => idsOf(await getSharedArchive(ctx, { cookie }));
  const activeIds = async (cookie: string) =>
    idsOf(await get(ctx, '/api/shared-wishlists', cookie));

  async function pageOfList(id: string, cookie: string): Promise<RecipientWishlistPage> {
    const response = await get(ctx, `/api/shared-wishlists/${id}`, cookie);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<RecipientWishlistPage>();
  }

  describe('SH-4 (FR-026)', () => {
    it('F9 T039 US4.1, FR-006, FR-026, D-44: элемент — ровно id, title, имя владельца и событие { title, наступление, yearly: false }; дня архива нет; no-store; БД прежняя', async () => {
      const s = await setup();
      const { list } = await createArchivedList(ctx, {
        ...s.by,
        title: 'Прошлый год',
        recipients: [s.recipient],
      });
      const before = await dbSnapshot(ctx.db);

      const response = await getSharedArchive(ctx, { cookie: s.cookie });

      expect(pageOf(response)).toEqual({
        wishlists: [
          {
            id: list.id,
            title: 'Прошлый год',
            ownerDisplayName: 'Анна',
            event: { title: 'Именины', date: '2026-03-15', yearly: false },
          },
        ],
        nextCursor: null,
      });
      expect(response.body).not.toContain('2026-03-22');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F9 T039 US4.1, AC-8, FR-026: активный вишлист — только в SH-1, архивный — только в SH-4; ничего не открыто → пустой архив', async () => {
      const s = await setup();
      const outsider = await sessionCookie(ctx, s.outsider);
      const active = await createWishlist(ctx, s.by);
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: active.id,
        profileId: s.recipient.profileId,
      });
      const { list } = await createArchivedList(ctx, { ...s.by, recipients: [s.recipient] });

      expect(await activeIds(s.cookie)).toEqual([active.id]);
      expect(await archiveIds(s.cookie)).toEqual([list.id]);
      expect(pageOf(await getSharedArchive(ctx, { cookie: outsider }))).toEqual({
        wishlists: [],
        nextCursor: null,
      });
    });

    it('F9 T039 US4.1, AC-8, FR-004, FR-026: накануне вишлист в SH-1, первый запрос дня архива — в SH-4 со снимком события, в SH-1 его нет', async () => {
      setDay(LONG_AGO);
      const s = await setup();
      const { list } = await createDatedList(ctx, {
        ...s.by,
        eventDate: '1990-03-15',
        yearly: true,
        recipients: [s.recipient],
      });
      setDay(DAY_BEFORE);
      const early = await sessionCookie(ctx, s.recipient);
      expect(await activeIds(early)).toEqual([list.id]);
      expect(await archiveIds(early)).toEqual([]);

      setDay(ARCHIVE_DAY);
      const cookie = await sessionCookie(ctx, s.recipient);
      expect(pageOf(await getSharedArchive(ctx, { cookie })).wishlists).toMatchObject([
        { id: list.id, event: { title: 'День рождения', date: EVENT_DAY, yearly: false } },
      ]);
      expect(await activeIds(cookie)).toEqual([]);
    });

    it('F9 T039 FR-026: порядок — день архива, затем id, по убыванию; время открытия и владелец не важны', async () => {
      const s = await setup();
      const add = async (eventDate: string, opened: string, profileId = s.owner.profileId) =>
        (
          await createArchivedList(ctx, {
            family: s.family,
            profileId,
            eventDate,
            recipients: [s.recipient],
            openedAt: dayStart(opened),
          })
        ).list.id;
      const oldest = await add('2024-02-29', '2026-05-05');
      const same = [
        await add('2026-03-15', '2026-01-03'),
        await add('2026-03-15', '2026-01-01', s.admin.profileId),
        await add('2026-03-15', '2026-01-02'),
      ];
      const latest = await add('2026-06-01', '2025-01-01');

      expect(await archiveIds(s.cookie)).toEqual([latest, ...same.sort().reverse(), oldest]);
    });

    it('F9 T039 FR-026, N-PERF-04: 50 вишлистов одного дня и более ранний — страницы 50 и 1; доступ к последнему на странице отозван — вторая прежняя, первая без курсора', async () => {
      const s = await setup();
      const ids: string[] = [];
      for (let index = 0; index < PAGE; index += 1) {
        const { list } = await createArchivedList(ctx, { ...s.by, recipients: [s.recipient] });
        ids.push(list.id);
      }
      const { list: earlier } = await createArchivedList(ctx, {
        ...s.by,
        eventDate: '2026-02-01',
        recipients: [s.recipient],
      });
      const order = ids.sort().reverse();

      const first = pageOf(await getSharedArchive(ctx, { cookie: s.cookie }));
      expect(first.wishlists.map(({ id }) => id)).toEqual(order);
      expect(first.nextCursor).not.toBeNull();
      const next = async () =>
        pageOf(await getSharedArchive(ctx, { cookie: s.cookie, cursor: first.nextCursor! }));
      const second = await next();
      expect(second).toMatchObject({ wishlists: [{ id: earlier.id }], nextCursor: null });

      const closed = await send(
        ctx,
        'DELETE',
        `/api/wishlists/${order.at(-1)!}/shares/${s.recipient.profileId}`,
        undefined,
        { cookie: await sessionCookie(ctx, s.owner) },
      );
      expect(closed.statusCode, closed.body).toBe(204);
      expect(await next()).toEqual(second);
      // Ровно 50 — следующей страницы нет.
      const again = pageOf(await getSharedArchive(ctx, { cookie: s.cookie }));
      expect(again.wishlists).toHaveLength(PAGE);
      expect(again.nextCursor).toBeNull();
    });

    it('F9 T039 FR-026: граница страниц внутри одного дня — 51 вишлист, повторов и пропусков нет', async () => {
      const s = await setup();
      const ids: string[] = [];
      for (let index = 0; index < PAGE + 1; index += 1) {
        const { list } = await createArchivedList(ctx, { ...s.by, recipients: [s.recipient] });
        ids.push(list.id);
      }

      const first = pageOf(await getSharedArchive(ctx, { cookie: s.cookie }));
      const second = pageOf(
        await getSharedArchive(ctx, { cookie: s.cookie, cursor: first.nextCursor! }),
      );

      expect([...first.wishlists, ...second.wishlists].map(({ id }) => id)).toEqual(
        ids.sort().reverse(),
      );
      expect(second.nextCursor).toBeNull();
    });

    it.each([
      ['не base64url', '!!!', 'invalid_format'],
      ['без разделителя', b64('2026-03-22'), 'invalid_format'],
      ['дата вне календаря', b64(`2026-13-45T00:00:00.000Z|${UNKNOWN_ID}`), 'invalid_format'],
      ['расширенный год', b64(`+275760-09-13T00:00:00.000Z|${UNKNOWN_ID}`), 'invalid_format'],
      ['невалидный UUID', b64('2026-03-22T00:00:00.000Z|not-a-uuid'), 'invalid_format'],
      ['129 символов', 'a'.repeat(129), 'too_big'],
    ])(
      'F9 T039 contracts SH-4, порядок отказов: cursor %s → 400, и без сессии; без курсора и сессии → 401, с сессией → 200',
      async (_case, cursor, code) => {
        const s = await setup();

        for (const cookie of [{ cookie: s.cookie }, {}]) {
          const response = await getSharedArchive(ctx, { ...cookie, cursor });
          expectEnvelope(response, 400, 'VALIDATION_ERROR');
          expect(response.json<unknown>()).toMatchObject({
            error: { fields: [{ path: 'cursor', code }] },
          });
          expect(response.body).not.toContain(cursor);
        }
        expectEnvelope(await getSharedArchive(ctx), 401, 'UNAUTHENTICATED');
        expect(await archiveIds(s.cookie)).toEqual([]);
      },
    );
  });

  describe('кто видит (FR-026, FR-044, N-SEC-02)', () => {
    it('F9 T039 FR-044, AC-13, матрица прав «Видеть архивный вишлист»: получатель и admin с доступом видят; владелец, член семьи и admin без доступа — нет ни в SH-4, ни в SH-2', async () => {
      const s = await setup();
      const coAdmin = await addMember(ctx, s.family, { role: 'admin' });
      const { list } = await createArchivedList(ctx, {
        ...s.by,
        recipients: [s.recipient, s.admin],
      });

      for (const [user, visible] of [
        [s.recipient, true],
        [s.admin, true],
        [s.owner, false],
        [s.outsider, false],
        [coAdmin, false],
      ] as const) {
        const cookie = await sessionCookie(ctx, user);
        expect(await archiveIds(cookie), user.displayName).toEqual(visible ? [list.id] : []);
        const page = await get(ctx, `/api/shared-wishlists/${list.id}`, cookie);
        expect(page.statusCode, user.displayName).toBe(visible ? 200 : 404);
      }
    });

    it('F9 T039 FR-044, D-07: доступ к своему архиву в обход L-12 вишлист в «Открытые мне» не добавляет', async () => {
      const s = await setup();
      const { list: own } = await createArchivedList(ctx, {
        family: s.family,
        profileId: s.recipient.profileId,
        recipients: [s.recipient],
      });
      const { list } = await createArchivedList(ctx, { ...s.by, recipients: [s.recipient] });

      expect(own.id).not.toBe(list.id);
      expect(await archiveIds(s.cookie)).toEqual([list.id]);
    });

    it('F9 T039 US3.6, FR-044, AC-13, N-SEC-02, C5: архив другой семьи — ни в SH-4, ни в SH-2, в том числе с курсором по чужому вишлисту; БД прежняя', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const own = await createArchivedList(ctx, {
        family: a.family,
        profileId: a.admin.profileId,
        recipients: [a.member],
      });
      const foreign = await createArchivedList(ctx, {
        family: b.family,
        profileId: b.admin.profileId,
        eventDate: '2026-02-01',
        recipients: [b.member],
      });
      const cookie = await sessionCookie(ctx, a.member);
      const before = await dbSnapshot(ctx.db);

      expect(await archiveIds(cookie)).toEqual([own.list.id]);
      const cursor = encodeCursor({
        createdAt: new Date('2026-05-01T00:00:00.000Z'),
        id: foreign.list.id,
      });
      expect(idsOf(await getSharedArchive(ctx, { cookie, cursor }))).toEqual([own.list.id]);
      const page = await get(ctx, `/api/shared-wishlists/${foreign.list.id}`, cookie);
      expectEnvelope(page, 404, 'NOT_FOUND');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F9 T039 contracts SH-4: X-Profile-Id не читается — ребёнка, чужой и не UUID: ответ тот же', async () => {
      const s = await setup();
      const child = await createChildProfile(ctx, s.family, s.recipient);
      await createArchivedList(ctx, { ...s.by, recipients: [s.recipient] });
      const plain = await getSharedArchive(ctx, { cookie: s.cookie });
      expect(pageOf(plain).wishlists).toHaveLength(1);

      for (const profileId of [child.profileId, s.owner.profileId, 'not-a-uuid']) {
        const response = await getSharedArchive(ctx, { cookie: s.cookie, profileId });
        expect(response.statusCode).toBe(200);
        expect(response.body).toBe(plain.body);
      }
    });

    // Соединение по одному recipient_profile_id вернуло бы то же: составной FK не даёт чужих строк.
    it('F9 T039 C5, I-5: запрос SH-4 ограничен family_id доступа и вишлиста, брони и ссылки не читает', async () => {
      const s = await setup();
      await createArchivedList(ctx, { ...s.by, recipients: [s.recipient] });

      const { result, queries } = await withQueries(() =>
        getSharedArchive(ctx, { cookie: s.cookie }),
      );

      expect(pageOf(result).wishlists).toHaveLength(1);
      const [list, ...rest] = queries.filter((text) => text.includes('"archived_event_title"'));
      expect(rest).toEqual([]);
      const where = list!.slice(list!.lastIndexOf(' where '));
      expect(where).toMatch(/"wishlist_share"\."family_id" = \$\d+/);
      expect(list).toMatch(
        /"wishlist"\."family_id" = "wishlist_share"\."family_id"|"wishlist_share"\."family_id" = "wishlist"\."family_id"/,
      );
      expect(queries.filter((text) => /"(reservation|share_link)"/.test(text))).toEqual([]);
    });
  });

  describe('SH-2 архивного вишлиста (FR-026, FR-027, FR-030, D-44)', () => {
    it('F9 T039 US4.1, FR-026, D-44: заголовок — archived: true и событие-снимок с yearly: false; у активного archived: false и живое событие', async () => {
      const s = await setup();
      const { list } = await createArchivedList(ctx, {
        ...s.by,
        title: 'Прошлый год',
        recipients: [s.recipient],
      });
      const event = await createEvent(ctx, { ...s.by, title: 'Юбилей', date: '1990-06-15' });
      const active = await createWishlist(ctx, { ...s.by, title: 'Новый', eventId: event.id });
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: active.id,
        profileId: s.recipient.profileId,
      });

      expect((await pageOfList(list.id, s.cookie)).wishlist).toEqual({
        title: 'Прошлый год',
        ownerDisplayName: 'Анна',
        event: { title: 'Именины', date: '2026-03-15', yearly: false },
        archived: true,
      });
      expect((await pageOfList(active.id, s.cookie)).wishlist).toEqual({
        title: 'Новый',
        ownerDisplayName: 'Анна',
        event: { title: 'Юбилей', date: '1990-06-15', yearly: true },
        archived: false,
      });
    });

    it('F9 T039 R-13, FR-009, D-44: у архивного вишлиста остался event_id — SH-2 и SH-4 берут событие только из снимка', async () => {
      const s = await setup();
      const event = await createEvent(ctx, { ...s.by, title: 'Живое событие', date: '1990-06-15' });
      const { list } = await createArchivedList(ctx, {
        ...s.by,
        eventId: event.id,
        recipients: [s.recipient],
      });
      expect(list.eventId).toBe(event.id);
      const snapshot = { title: 'Именины', date: '2026-03-15', yearly: false };

      expect((await pageOfList(list.id, s.cookie)).wishlist.event).toEqual(snapshot);
      const { wishlists } = pageOf(await getSharedArchive(ctx, { cookie: s.cookie }));
      expect(wishlists.map((item) => item.event)).toEqual([snapshot]);
    });

    it('F9 T039 FR-027, D-09: в архиве — текущие данные желаний, удалённое исчезло; «подарено» в SH-2 нет', async () => {
      const s = await setup();
      const wishes = [
        await createWish(ctx, { ...s.by, title: 'Книга' }),
        await createWish(ctx, { ...s.by, title: 'Плед' }),
      ] as const;
      const { list } = await createArchivedList(ctx, {
        ...s.by,
        wishes,
        recipients: [s.recipient],
      });
      const titles = async () =>
        (await pageOfList(list.id, s.cookie)).wishes.map(({ title }) => title);
      expect(await titles()).toEqual(['Книга', 'Плед']);
      const ownerCookie = await sessionCookie(ctx, s.owner);

      expect((await updateWish(ctx, ownerCookie, wishes[0], { title: 'Атлас' })).statusCode).toBe(
        200,
      );
      expect((await deleteWish(ctx, ownerCookie, wishes[1].id)).statusCode).toBe(204);

      expect(await titles()).toEqual(['Атлас']);
      const { body } = await get(ctx, `/api/shared-wishlists/${list.id}`, s.cookie);
      expect(body).not.toContain('gifted');
    });
  });
});
