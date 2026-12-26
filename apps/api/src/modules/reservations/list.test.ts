import {
  MY_RESERVATIONS_PAGE_SIZE,
  myReservationsResponseSchema,
  SELECTED_PROFILE_HEADER,
  type ErrorEnvelope,
  type MyReservation,
  type MyReservationsResponse,
} from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createFamily,
  createGuestReservation,
  createReservation,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestReservation,
  type TestUser,
  type TestWish,
} from '../../test/factories.js';
import { send } from '../../test/family-requests.js';
import { addListedWish } from '../../test/guest-reservation-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import {
  cancelReservation,
  expectNoContent,
  expectRefusal,
  getMyReservations,
  reservationRows,
  reservationsFor,
  reserve,
  getGiftedReservations,
} from '../../test/reservation-requests.js';
import { createArchivedList } from '../../test/archive.js';

// F6 T061, RS-2 `GET /api/reservations` — «Мои брони». Источник: specs/010-reservations/tasks.md T061;
// spec.md US4 (сценарии 1–7, 9), US2.7, FR-011, FR-038…FR-044, FR-049, SC-008, AC-1, AC-6…AC-8, AC-18;
// contracts/api.md RS-2, `MyReservation`, «Уточнения», «Порядок отказов»; research.md R-2, R-7, R-11;
// D-01, D-09, D-41; N-SEC-02, N-SEC-06, N-PERF-04; ✅ Q-68, ✅ Q-105, ✅ Q-106. Действия владельца — через
// роуты продукта.

const FIELDS = {
  title: 'Наушники',
  description: 'Описание-образец',
  url: 'https://shop.example.test/item',
  price: '1990.00',
  currency: 'RUB',
  imageUrl: 'https://images.example.test/item.png',
  store: 'Магазин',
  parseStatus: 'success',
} as const;
type Fields = Record<keyof typeof FIELDS, string>;
const EDITED = {
  title: 'Новое название',
  description: 'Новое описание',
  url: 'https://shop.example.test/new',
  price: '2490.00',
  currency: 'EUR',
  imageUrl: 'https://images.example.test/new.png',
  store: 'Новый магазин',
} as const;
const VALID_ID = '3f2b8c1e-7a4d-4e5f-9b6a-1c2d3e4f5a6b';

const b64 = (text: string) => Buffer.from(text, 'utf8').toString('base64url');

describe('F6 T061 RS-2: «Мои брони»', () => {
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

  // Вишлист Анны открыт Борису и Вере; Борис забронировал желание через RS-1.
  async function setup() {
    const { family, admin } = await createFamily(ctx, { admin: { displayName: 'Галина' } });
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const giver = await addMember(ctx, family, { displayName: 'Борис' });
    const second = await addMember(ctx, family, { displayName: 'Вера' });
    const list = await createWishlist(ctx, { family, profileId: owner.profileId });
    const wish = await addListedWish(ctx, { family, list }, FIELDS);
    for (const { profileId } of [giver, second]) {
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId });
    }
    const cookies = {
      admin: await sessionCookie(ctx, admin),
      owner: await sessionCookie(ctx, owner),
      giver: await sessionCookie(ctx, giver),
      second: await sessionCookie(ctx, second),
    };
    expectNoContent(await reserve(ctx, wish.id, { cookie: cookies.giver }));
    const [row] = await reservationRows(ctx);
    if (!row) throw new Error('бронь не создана');

    return { family, admin, owner, giver, second, list, wish, cookies, row };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  function pageOf(response: TestResponse): MyReservationsResponse {
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json<MyReservationsResponse>();
    expect(Object.keys(body).sort()).toEqual(['nextCursor', 'reservations']);
    expect(myReservationsResponseSchema.safeParse(body).success).toBe(true);

    return body;
  }

  async function mine(cookie: string): Promise<MyReservation[]> {
    const page = pageOf(await getMyReservations(ctx, { cookie }));
    expect(page.nextCursor).toBeNull();

    return page.reservations;
  }

  function available(row: TestReservation, fields: Fields | typeof EDITED, changed = false) {
    return {
      id: row.id,
      status: 'available',
      changed,
      title: fields.title,
      price: fields.price,
      currency: fields.currency,
      store: fields.store,
      url: fields.url,
      ownerDisplayName: 'Анна',
      reservedAt: row.createdAt.toISOString(),
      // F9 T008, FR-037.
      gifted: false,
    };
  }

  function closed(status: 'unavailable' | 'deleted', row: TestReservation) {
    return {
      id: row.id,
      status,
      title: FIELDS.title,
      ownerDisplayName: 'Анна',
      reservedAt: row.createdAt.toISOString(),
      // F9 T008, FR-037.
      gifted: false,
    };
  }

  async function byOwner(
    s: Setup,
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    status: number,
    payload?: unknown,
  ): Promise<void> {
    const response = await send(ctx, method, url, payload, { cookie: s.cookies.owner });
    expect(response.statusCode, `${method} ${url}: ${response.body}`).toBe(status);
  }

  const edit = (s: Setup, fields: Partial<Fields>) =>
    byOwner(s, 'PUT', `/api/wishes/${s.wish.id}`, 200, { ...FIELDS, ...fields });
  const exclude = (s: Setup, wishlistId = s.list.id) =>
    byOwner(s, 'DELETE', `/api/wishlists/${wishlistId}/wishes/${s.wish.id}`, 204);
  const include = (s: Setup, wishlistId = s.list.id) =>
    byOwner(s, 'POST', `/api/wishlists/${wishlistId}/wishes`, 204, { wishIds: [s.wish.id] });
  const unshare = (s: Setup) =>
    byOwner(s, 'DELETE', `/api/wishlists/${s.list.id}/shares/${s.giver.profileId}`, 204);

  describe('элемент (FR-038, FR-040)', () => {
    it('F6 T061 US4.1, AC-1, FR-038, FR-040: 200 — ровно поля контракта, nextCursor null, no-store; wishId, описания, картинки нет; БД прежняя', async () => {
      const s = await setup();
      const before = await dbSnapshot(ctx.db);

      const response = await getMyReservations(ctx, { cookie: s.cookies.giver });

      // Точное равенство: лишний ключ — падение.
      expect(pageOf(response)).toEqual({
        reservations: [available(s.row, FIELDS)],
        nextCursor: null,
      });
      expect(response.headers['cache-control']).toBe('no-store');
      for (const value of [s.wish.id, FIELDS.description, FIELDS.imageUrl]) {
        expect(response.body.includes(value), value).toBe(false);
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F6 T061 FR-038: необязательных полей у желания нет → null; имя владельца — текущее', async () => {
      const s = await setup();
      const wish = await addListedWish(ctx, s, { title: 'Книга' });
      expectNoContent(await reserve(ctx, wish.id, { cookie: s.cookies.second }));
      await byOwner(s, 'PATCH', '/api/me', 200, { displayName: 'Анна Новая' });

      expect(await mine(s.cookies.second)).toEqual([
        {
          id: expect.any(String) as string,
          status: 'available',
          changed: false,
          title: 'Книга',
          price: null,
          currency: null,
          store: null,
          url: null,
          ownerDisplayName: 'Анна Новая',
          reservedAt: expect.any(String) as string,
          // F9 T008, FR-037.
          gifted: false,
        },
      ]);
    });

    it('F6 T061 FR-039: броней нет → пустой список и nextCursor null; после отмены своей — тоже', async () => {
      const s = await setup();
      expect(await mine(s.cookies.second)).toEqual([]);
      expect(await mine(s.cookies.giver)).toHaveLength(1);

      expectNoContent(await cancelReservation(ctx, s.row.id, { cookie: s.cookies.giver }));

      expect(await mine(s.cookies.giver)).toEqual([]);
    });
  });

  describe('«изменено» (FR-044, ✅ Q-106)', () => {
    it.each(['title', 'description', 'url', 'price', 'currency'] as const)(
      'F6 T061 US4.2, AC-6, FR-044, R-2: W-4 меняет %s → changed: true и текущие данные; возврат прежнего → changed: false',
      async (field) => {
        const s = await setup();

        await edit(s, { [field]: EDITED[field] });
        expect(await mine(s.cookies.giver)).toEqual([
          available(s.row, { ...FIELDS, [field]: EDITED[field] }, true),
        ]);

        await edit(s, {});
        expect(await mine(s.cookies.giver)).toEqual([available(s.row, FIELDS)]);
      },
    );

    it.each(['imageUrl', 'store'] as const)(
      'F6 T061 FR-044, ✅ Q-106: W-4 меняет только %s → changed: false',
      async (field) => {
        const s = await setup();

        await edit(s, { [field]: EDITED[field] });

        expect(await mine(s.cookies.giver)).toEqual([
          available(s.row, { ...FIELDS, [field]: EDITED[field] }),
        ]);
      },
    );
  });

  describe('«недоступно» и «удалено» (FR-041…FR-043, D-09, D-41)', () => {
    it('F6 T061 US4.3, AC-6, FR-041, D-09, SC-008: W-4, затем W-5 → deleted с названием на момент брони; бронь в списке, пока дарящий её не отменит', async () => {
      const s = await setup();
      await edit(s, EDITED);
      await byOwner(s, 'DELETE', `/api/wishes/${s.wish.id}`, 204);

      expect(await mine(s.cookies.giver)).toEqual([closed('deleted', s.row)]);
      expect(await reservationRows(ctx)).toEqual([s.row]);

      expectNoContent(await cancelReservation(ctx, s.row.id, { cookie: s.cookies.giver }));
      expect(await mine(s.cookies.giver)).toEqual([]);
    });

    it('F6 T061 US4.4, AC-7, FR-042, ✅ Q-105: L-8 единственного открытого вишлиста → unavailable; возврат L-7 → available; бронь прежняя', async () => {
      const s = await setup();

      await exclude(s);
      expect(await mine(s.cookies.giver)).toEqual([closed('unavailable', s.row)]);

      await include(s);
      expect(await mine(s.cookies.giver)).toEqual([available(s.row, FIELDS)]);
      expect(await reservationRows(ctx)).toEqual([s.row]);
    });

    it('F6 T061 US4.5, AC-7, FR-042: желание в двух открытых вишлистах — L-8 одного → available, второго → unavailable; закрытый вишлист с ним не в счёт', async () => {
      const s = await setup();
      const owned = { family: s.family, profileId: s.owner.profileId };
      const other = await createWishlist(ctx, owned);
      const closedList = await createWishlist(ctx, owned);
      await include(s, other.id);
      await include(s, closedList.id);
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: other.id,
        profileId: s.giver.profileId,
      });

      await exclude(s);
      expect(await mine(s.cookies.giver)).toEqual([available(s.row, FIELDS)]);

      await exclude(s, other.id);
      expect(await mine(s.cookies.giver)).toEqual([closed('unavailable', s.row)]);
    });

    it('F6 T061 US4.6, US4.7, AC-8, FR-043, N-SEC-06, SC-008: L-13 и правка → прежнее название, unavailable, новых данных нет; W-5 → deleted; у второго получателя занято, после отмены — свободно', async () => {
      const s = await setup();
      const wasted = await addListedWish(ctx, s, { ...FIELDS, title: 'Плед' });
      expectNoContent(await reserve(ctx, wasted.id, { cookie: s.cookies.giver }));

      await unshare(s);
      await edit(s, EDITED);

      const response = await getMyReservations(ctx, { cookie: s.cookies.giver });
      const items = pageOf(response).reservations;
      expect(items).toHaveLength(2);
      expect(items.find(({ id }) => id === s.row.id)).toEqual(closed('unavailable', s.row));
      for (const value of [...Object.values(EDITED), FIELDS.price, FIELDS.url, FIELDS.store]) {
        expect(response.body.includes(value), value).toBe(false);
      }
      expect(
        (await reservationsFor(ctx, s.list.id, s.cookies.second)).map(({ state }) => state),
      ).toEqual(['taken', 'taken']);

      // Отмена после потери доступа освобождает желание (✅ Q-104).
      expectNoContent(await cancelReservation(ctx, s.row.id, { cookie: s.cookies.giver }));
      expect(await reservationsFor(ctx, s.list.id, s.cookies.second)).toEqual([
        { wishId: wasted.id, state: 'taken', gifted: false },
      ]);

      await byOwner(s, 'DELETE', `/api/wishes/${wasted.id}`, 204);
      expect(await mine(s.cookies.giver)).toMatchObject([{ status: 'deleted', title: 'Плед' }]);
    });

    it('F6 T061 FR-042, FR-044: доступ возвращён через L-12 после правки → available, changed: true', async () => {
      const s = await setup();
      await unshare(s);
      await edit(s, EDITED);
      expect(await mine(s.cookies.giver)).toEqual([closed('unavailable', s.row)]);

      await byOwner(s, 'POST', `/api/wishlists/${s.list.id}/shares`, 204, {
        profileIds: [s.giver.profileId],
      });

      expect(await mine(s.cookies.giver)).toEqual([available(s.row, EDITED, true)]);
    });

    it('F6 T061 FR-042, FR-043, SC-008: L-5 удаляет вишлист → unavailable, бронь прежняя', async () => {
      const s = await setup();

      await byOwner(s, 'DELETE', `/api/wishlists/${s.list.id}`, 204);

      expect(await mine(s.cookies.giver)).toEqual([closed('unavailable', s.row)]);
      expect(await reservationRows(ctx)).toEqual([s.row]);
    });

    it('F6 T061 R-7, Edge Cases, FR-042: активная ссылка вишлиста доступа участнику не даёт → unavailable', async () => {
      const s = await setup();
      await createShareLink(ctx, { family: s.family, wishlistId: s.list.id });
      expect(await mine(s.cookies.giver)).toEqual([available(s.row, FIELDS)]);

      await unshare(s);

      expect(await mine(s.cookies.giver)).toEqual([closed('unavailable', s.row)]);
    });
  });

  describe('управляющий (US4.9, FR-039, ✅ Q-68)', () => {
    async function withChild() {
      const s = await setup();
      const child = await createChildProfile(ctx, s.family, s.giver, 'Маша');
      const list = await createWishlist(ctx, { family: s.family, profileId: child.profileId });
      const wish = await addListedWish(ctx, { family: s.family, list }, { title: 'Кубики' });
      expectNoContent(await reserve(ctx, wish.id, { cookie: s.cookies.giver }));

      return { ...s, child, childList: list, childWish: wish };
    }

    it('F6 T061 FR-042, Edge Cases: желание ребёнка в его вишлисте без открытия → available с именем ребёнка; исключено из всех вишлистов → unavailable, хотя есть в пуле ребёнка', async () => {
      const s = await withChild();
      const item = async () =>
        (await mine(s.cookies.giver)).find(({ title }) => title === 'Кубики');
      expect(await item()).toMatchObject({
        status: 'available',
        changed: false,
        ownerDisplayName: 'Маша',
      });

      const response = await ctx.app.inject({
        method: 'DELETE',
        url: `/api/wishlists/${s.childList.id}/wishes/${s.childWish.id}`,
        headers: {
          cookie: s.cookies.giver,
          origin: ctx.config.appUrl,
          [SELECTED_PROFILE_HEADER]: s.child.profileId,
        },
      });
      expect(response.statusCode, response.body).toBe(204);

      expect(await item()).toMatchObject({ status: 'unavailable', ownerDisplayName: 'Маша' });
    });

    it('F6 T061 US4.9, FR-039, ✅ Q-68: X-Profile-Id ребёнка, свой, чужой и не UUID — ответ побайтно тот же, что без заголовка', async () => {
      const s = await withChild();
      const plain = await getMyReservations(ctx, { cookie: s.cookies.giver });
      expect(pageOf(plain).reservations).toHaveLength(2);

      for (const profileId of [
        s.child.profileId,
        s.giver.profileId,
        s.second.profileId,
        'not-a-uuid',
      ]) {
        const response = await getMyReservations(ctx, { cookie: s.cookies.giver, profileId });
        expect(response.statusCode, profileId).toBe(200);
        expect(response.body, profileId).toBe(plain.body);
      }
    });
  });

  describe('только свои брони (FR-039, FR-049, D-01)', () => {
    it('F6 T061 US2.7, AC-18, FR-039, FR-049, D-01, N-SEC-02: брони другого участника, гостевые и другой семьи отсутствуют — у каждого только свои, у admin тоже', async () => {
      const s = await setup();
      const link = await createShareLink(ctx, { family: s.family, wishlistId: s.list.id });
      const bySecond = await createReservation(ctx, {
        wish: await addListedWish(ctx, s),
        reserver: s.second,
      });
      await createGuestReservation(ctx, {
        wish: await addListedWish(ctx, s),
        link,
        // Имя гостя совпадает с именем участника.
        guestName: 'Борис',
      });
      const foreign = await createFamily(ctx);
      const foreignMember = await addMember(ctx, foreign.family);
      const foreignWish = await createWish(ctx, {
        family: foreign.family,
        profileId: foreign.admin.profileId,
      });
      const foreignRow = await createReservation(ctx, {
        wish: foreignWish,
        reserver: foreignMember,
      });
      const ids = async (cookie: string) => (await mine(cookie)).map(({ id }) => id);

      expect(await reservationRows(ctx)).toHaveLength(4);
      expect(await ids(s.cookies.giver)).toEqual([s.row.id]);
      expect(await ids(s.cookies.second)).toEqual([bySecond.id]);
      expect(await ids(s.cookies.admin)).toEqual([]);
      expect(await ids(s.cookies.owner)).toEqual([]);
      expect(await ids(await sessionCookie(ctx, foreignMember))).toEqual([foreignRow.id]);
    });

    it('F6 T061 FR-050: без сессии → 401; с сессией → 200', async () => {
      const s = await setup();

      expectRefusal(await getMyReservations(ctx), 401, 'UNAUTHENTICATED');
      expect(await mine(s.cookies.giver)).toHaveLength(1);
    });
  });

  describe('страницы (FR-039, N-PERF-04)', () => {
    // `count` броней `user`: время растёт с номером, кроме `sameTime` — у них оно одно.
    async function reserveMany(
      s: Setup,
      user: TestUser,
      count: number,
      sameTime: (index: number) => boolean = () => false,
    ) {
      const rows: TestReservation[] = [];
      for (let index = 0; index < count; index += 1) {
        const wish: TestWish = await createWish(ctx, {
          family: s.family,
          profileId: s.owner.profileId,
          title: `Желание ${index}`,
        });
        await addToWishlist(ctx, {
          wishlistId: s.list.id,
          wishId: wish.id,
          familyId: s.family.id,
        });
        // Бронь 2001 года: срока у брони нет (FR-011).
        const createdAt = new Date(Date.UTC(2001, 0, 1, 0, 0, sameTime(index) ? 30 : index));
        rows.push(await createReservation(ctx, { wish, reserver: user, createdAt }));
      }

      return rows;
    }

    // `reservedAt` по убыванию, при равенстве — `id` по убыванию; порядок uuid в Postgres побайтовый.
    const expectedOrder = (rows: TestReservation[]) =>
      [...rows]
        .sort(
          (a, b) =>
            b.createdAt.getTime() - a.createdAt.getTime() ||
            (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
        )
        .map(({ id }) => id);

    const idsOf = (page: MyReservationsResponse) => page.reservations.map(({ id }) => id);

    it.each([
      ['разное время', () => false],
      // Граница страниц проходит внутри группы с одним временем.
      ['одно время у броней на границе страниц', (index: number) => index < 12],
      ['одно время у всех', () => true],
    ] as const)(
      'F6 T061 FR-039, FR-011, N-PERF-04, R-11: 51 бронь, %s → страницы 50 и 1, новые первыми, при равенстве — id по убыванию; без повторов и пропусков',
      async (_title, sameTime) => {
        const s = await setup();
        const rows = await reserveMany(s, s.second, MY_RESERVATIONS_PAGE_SIZE + 1, sameTime);
        const cookie = s.cookies.second;

        const first = pageOf(await getMyReservations(ctx, { cookie }));
        expect(first.reservations).toHaveLength(MY_RESERVATIONS_PAGE_SIZE);
        expect(first.nextCursor).not.toBeNull();
        const next = pageOf(await getMyReservations(ctx, { cookie, cursor: first.nextCursor! }));

        expect(next.nextCursor).toBeNull();
        expect([...idsOf(first), ...idsOf(next)]).toEqual(expectedOrder(rows));
      },
    );

    it('F6 T061 FR-039: ровно 50 броней → одна страница, nextCursor null', async () => {
      const s = await setup();
      const rows = await reserveMany(s, s.second, MY_RESERVATIONS_PAGE_SIZE);

      expect((await mine(s.cookies.second)).map(({ id }) => id)).toEqual(expectedOrder(rows));
    });

    it('F6 T061 FR-039: между страницами отменена последняя бронь первой и создана новая → вторая страница без повторов и пропусков', async () => {
      const s = await setup();
      const rows = await reserveMany(s, s.second, MY_RESERVATIONS_PAGE_SIZE + 2);
      const cookie = s.cookies.second;
      const order = expectedOrder(rows);
      const first = pageOf(await getMyReservations(ctx, { cookie }));

      expectNoContent(await cancelReservation(ctx, idsOf(first).at(-1)!, { cookie }));
      const fresh = await addListedWish(ctx, s);
      expectNoContent(await reserve(ctx, fresh.id, { cookie }));

      const next = pageOf(await getMyReservations(ctx, { cookie, cursor: first.nextCursor! }));
      expect(idsOf(next)).toEqual(order.slice(MY_RESERVATIONS_PAGE_SIZE));
    });

    it('F6 T061 FR-039, N-SEC-02: курсор другого участника открывает только свои брони', async () => {
      const s = await setup();
      await reserveMany(s, s.second, MY_RESERVATIONS_PAGE_SIZE + 1);
      const { nextCursor } = pageOf(await getMyReservations(ctx, { cookie: s.cookies.second }));
      expect(nextCursor).not.toBeNull();
      const [old] = await reserveMany(s, s.giver, 1);

      const page = pageOf(
        await getMyReservations(ctx, { cookie: s.cookies.giver, cursor: nextCursor! }),
      );

      // Позиция курсора — 2001-01-01T00:00:01Z: старше неё у дарящего одна бронь.
      expect(idsOf(page)).toEqual([old!.id]);
    });

    it.each([
      ['пустой', ''],
      ['символы вне base64url', '%%%'],
      ['не разбирается', 'abc'],
      ['не UUID', b64('2026-01-01T00:00:00.000Z|x')],
      ['не дата', b64(`вчера|${VALID_ID}`)],
      ['дата вне календаря', b64(`2026-13-45T00:00:00.000Z|${VALID_ID}`)],
      ['год вне Postgres', b64(`+275760-09-13T00:00:00.000Z|${VALID_ID}`)],
      ['длиннее 128 символов', 'a'.repeat(129)],
    ])(
      'F6 T061 «Уточнения», «Порядок отказов»: курсор %s → 400 с полем cursor, не 500; без сессии — тот же ответ; без курсора → 200',
      async (_title, cursor) => {
        const s = await setup();

        const response = await getMyReservations(ctx, { cookie: s.cookies.giver, cursor });

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(response.json<ErrorEnvelope>().error.fields?.map(({ path }) => path)).toEqual([
          'cursor',
        ]);
        expect((await getMyReservations(ctx, { cursor })).body).toBe(response.body);
        expect(await mine(s.cookies.giver)).toHaveLength(1);
      },
    );
  });

  // F9 T040. Источник: specs/011-gift-history/tasks.md T040; spec.md US5.1, US5.4, FR-036, FR-037,
  // FR-044; contracts/api.md RS-2, RS-4, `ReservationView`; research.md R-9, R-11; D-09, D-41; AC-6.
  describe('F9 T040: RS-2 — активные, RS-4 — подаренные (FR-036, FR-037)', () => {
    const GIFTED_AT = new Date('2026-02-01T10:00:00.000Z');

    // К `setup` — архивный вишлист Анны: Борис подарил `gift`, Вера — `another`, один дарящий удалён.
    async function setupGifts() {
      const s = await setup();
      const by = { family: s.family, profileId: s.owner.profileId };
      const gift = await createWish(ctx, { ...by, ...FIELDS, title: 'Плед' });
      const another = await createWish(ctx, by);
      const nameless = await createWish(ctx, by);
      const { list: archive } = await createArchivedList(ctx, {
        ...by,
        wishes: [gift, another, nameless],
        recipients: [s.giver, s.second],
      });
      const status = 'gifted' as const;
      const row = await createReservation(ctx, {
        wish: gift,
        reserver: s.giver,
        createdAt: GIFTED_AT,
        status,
      });
      const bySecond = await createReservation(ctx, { wish: another, reserver: s.second, status });
      const anonymous = await createReservation(ctx, { wish: nameless, reserver: null, status });

      return { ...s, archive, gift, active: s.row, row, bySecond, anonymous };
    }

    async function gifted(cookie: string): Promise<MyReservation[]> {
      const page = pageOf(await getGiftedReservations(ctx, { cookie }));
      expect(page.nextCursor).toBeNull();

      return page.reservations;
    }

    const shown = (row: TestReservation, fields: Partial<Fields> = {}) => ({
      ...available(row, { ...FIELDS, title: 'Плед', ...fields }),
      gifted: true,
    });
    const hidden = (status: 'unavailable' | 'deleted', row: TestReservation) => ({
      ...closed(status, row),
      title: 'Плед',
      gifted: true,
    });

    it('F9 T040 US5.4, AC-6, FR-036, FR-037: RS-2 — только активная, RS-4 — только подаренная: ровно поля контракта, gifted true, changed false; no-store; wishId нет; БД прежняя', async () => {
      const s = await setupGifts();
      const before = await dbSnapshot(ctx.db);

      expect(await mine(s.cookies.giver)).toEqual([available(s.active, FIELDS)]);
      const response = await getGiftedReservations(ctx, { cookie: s.cookies.giver });
      expect(pageOf(response)).toEqual({ reservations: [shown(s.row)], nextCursor: null });
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body).not.toContain(s.gift.id);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F9 T040 FR-036: подаренных нет → пустой список; только подаренные → пустой RS-2', async () => {
      const s = await setupGifts();

      expect(await gifted(s.cookies.admin)).toEqual([]);
      expect(await mine(s.cookies.second)).toEqual([]);
      expect((await gifted(s.cookies.second)).map(({ id }) => id)).toEqual([s.bySecond.id]);
    });

    it('F9 T040 FR-036, FR-044, D-01, N-SEC-02: у каждого — только свои; обезличенной, гостевой и другой семьи нет ни у кого, у владельца и admin пусто', async () => {
      const s = await setupGifts();
      const link = await createShareLink(ctx, { family: s.family, wishlistId: s.list.id });
      await createGuestReservation(ctx, {
        wish: await addListedWish(ctx, s),
        link,
        guestName: 'Борис',
        status: 'gifted',
      });
      const foreign = await createFamily(ctx);
      const foreignMember = await addMember(ctx, foreign.family);
      const foreignRow = await createReservation(ctx, {
        wish: await createWish(ctx, {
          family: foreign.family,
          profileId: foreign.admin.profileId,
        }),
        reserver: foreignMember,
        status: 'gifted',
      });
      const ids = async (cookie: string) => (await gifted(cookie)).map(({ id }) => id);

      expect(await ids(s.cookies.giver)).toEqual([s.row.id]);
      expect(await ids(s.cookies.second)).toEqual([s.bySecond.id]);
      expect(await ids(s.cookies.owner)).toEqual([]);
      expect(await ids(s.cookies.admin)).toEqual([]);
      expect(await ids(await sessionCookie(ctx, foreignMember))).toEqual([foreignRow.id]);
    });

    it('F9 T040 FR-037, R-11: W-4 после перехода → текущие данные, changed: false', async () => {
      const s = await setupGifts();

      await byOwner(s, 'PUT', `/api/wishes/${s.gift.id}`, 200, { ...FIELDS, ...EDITED });

      expect(await gifted(s.cookies.giver)).toEqual([shown(s.row, EDITED)]);
    });

    it('F9 T040 FR-037, D-09, N-SEC-06: L-13 архивного и правка → unavailable с названием на момент брони, новых данных нет; W-5 → deleted', async () => {
      const s = await setupGifts();
      await byOwner(s, 'DELETE', `/api/wishlists/${s.archive.id}/shares/${s.giver.profileId}`, 204);
      await byOwner(s, 'PUT', `/api/wishes/${s.gift.id}`, 200, { ...FIELDS, ...EDITED });

      const response = await getGiftedReservations(ctx, { cookie: s.cookies.giver });
      expect(pageOf(response).reservations).toEqual([hidden('unavailable', s.row)]);
      for (const value of [...Object.values(EDITED), FIELDS.price, FIELDS.url, FIELDS.store]) {
        expect(response.body.includes(value), value).toBe(false);
      }

      await byOwner(s, 'DELETE', `/api/wishes/${s.gift.id}`, 204);
      expect(await gifted(s.cookies.giver)).toEqual([hidden('deleted', s.row)]);
    });

    it('F9 T040 FR-037, D-41: L-5 архивного вишлиста → unavailable, отметка остаётся', async () => {
      const s = await setupGifts();

      await byOwner(s, 'DELETE', `/api/wishlists/${s.archive.id}`, 204);

      expect(await gifted(s.cookies.giver)).toEqual([hidden('unavailable', s.row)]);
    });

    it('F9 T040 Edge Cases, FR-037, R-RES-11: после архива CH-4 сменил управляющего → у прежнего подаренная бронь unavailable с названием на момент брони, у нового её нет', async () => {
      const s = await setup();
      const child = await createChildProfile(ctx, s.family, s.giver, 'Маша');
      const by = { family: s.family, profileId: child.profileId };
      const wish = await createWish(ctx, { ...by, ...FIELDS, title: 'Плед' });
      await createArchivedList(ctx, { ...by, wishes: [wish] });
      const row = await createReservation(ctx, {
        wish,
        reserver: s.giver,
        createdAt: GIFTED_AT,
        status: 'gifted',
      });
      expect(await gifted(s.cookies.giver)).toEqual([{ ...shown(row), ownerDisplayName: 'Маша' }]);

      const changed = await send(
        ctx,
        'PUT',
        `/api/family/children/${child.profileId}/manager`,
        { managerProfileId: s.second.profileId },
        { cookie: s.cookies.admin },
      );
      expect(changed.statusCode, changed.body).toBe(200);
      const edited = await send(
        ctx,
        'PUT',
        `/api/wishes/${wish.id}`,
        { ...FIELDS, ...EDITED },
        { cookie: s.cookies.second, profileId: child.profileId },
      );
      expect(edited.statusCode, edited.body).toBe(200);

      expect(await gifted(s.cookies.giver)).toEqual([
        { ...hidden('unavailable', row), ownerDisplayName: 'Маша' },
      ]);
      expect(await gifted(s.cookies.second)).toEqual([]);
    });

    it('F9 T040 US5.1, FR-032, FR-036: «Не подарил(а)» → брони нет ни в RS-4, ни в RS-2', async () => {
      const s = await setupGifts();

      expectNoContent(await cancelReservation(ctx, s.row.id, { cookie: s.cookies.giver }));

      expect(await gifted(s.cookies.giver)).toEqual([]);
      expect((await mine(s.cookies.giver)).map(({ id }) => id)).toEqual([s.active.id]);
    });

    it('F9 T040 ✅ Q-68: X-Profile-Id ребёнка, чужой и не UUID — ответ RS-4 тот же, что без заголовка', async () => {
      const s = await setupGifts();
      const child = await createChildProfile(ctx, s.family, s.giver);
      const plain = await getGiftedReservations(ctx, { cookie: s.cookies.giver });
      expect(pageOf(plain).reservations).toHaveLength(1);

      for (const profileId of [child.profileId, s.second.profileId, 'not-a-uuid']) {
        const response = await getGiftedReservations(ctx, { cookie: s.cookies.giver, profileId });
        expect([response.statusCode, response.body], profileId).toEqual([200, plain.body]);
      }
    });

    it('F9 T040 FR-044, «Порядок отказов»: без сессии → 401; неверный курсор → 400 с полем cursor, без сессии — тот же ответ; с сессией → 200', async () => {
      const s = await setupGifts();

      expectRefusal(await getGiftedReservations(ctx), 401, 'UNAUTHENTICATED');
      for (const cursor of [
        '',
        '%%%',
        'abc',
        b64('2026-01-01T00:00:00.000Z|x'),
        b64(`вчера|${VALID_ID}`),
        b64(`+275760-09-13T00:00:00.000Z|${VALID_ID}`),
        'a'.repeat(129),
      ]) {
        const response = await getGiftedReservations(ctx, { cookie: s.cookies.giver, cursor });
        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(response.json<ErrorEnvelope>().error.fields?.map(({ path }) => path)).toEqual([
          'cursor',
        ]);
        expect((await getGiftedReservations(ctx, { cursor })).body).toBe(response.body);
      }
      expect(await gifted(s.cookies.giver)).toHaveLength(1);
    });

    // `count` подаренных Верой: время растёт с номером или одно у всех; между ними — активные.
    async function giveMany(s: Setup, count: number, sameTime: boolean) {
      const by = { family: s.family, profileId: s.owner.profileId };
      const rows: TestReservation[] = [];
      for (let index = 0; index < count; index += 1) {
        const createdAt = new Date(Date.UTC(2001, 0, 1, 0, 0, sameTime ? 30 : index));
        rows.push(
          await createReservation(ctx, {
            wish: await createWish(ctx, by),
            reserver: s.second,
            createdAt,
            status: 'gifted',
          }),
        );
      }
      await createReservation(ctx, {
        wish: await createWish(ctx, by),
        reserver: s.second,
        createdAt: new Date(Date.UTC(2001, 0, 1, 0, 0, 30)),
      });

      return rows
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1))
        .map(({ id }) => id);
    }

    const idsOf = (page: MyReservationsResponse) => page.reservations.map(({ id }) => id);

    it.each([
      ['разное время', false],
      ['одно время у всех', true],
    ] as const)(
      'F9 T040 FR-036, N-PERF-04: 51 подаренная, %s → страницы 50 и 1, reservedAt и id по убыванию; активной среди них нет; курсор другого участника открывает только свои',
      async (_title, sameTime) => {
        const s = await setup();
        const order = await giveMany(s, MY_RESERVATIONS_PAGE_SIZE + 1, sameTime);
        const cookie = s.cookies.second;

        const first = pageOf(await getGiftedReservations(ctx, { cookie }));
        expect(first.reservations).toHaveLength(MY_RESERVATIONS_PAGE_SIZE);
        const cursor = first.nextCursor!;
        const next = pageOf(await getGiftedReservations(ctx, { cookie, cursor }));
        expect(next.nextCursor).toBeNull();
        expect([...idsOf(first), ...idsOf(next)]).toEqual(order);

        const foreign = await getGiftedReservations(ctx, { cookie: s.cookies.giver, cursor });
        expect(pageOf(foreign)).toEqual({ reservations: [], nextCursor: null });
      },
    );

    it('F9 T040 FR-036: ровно 50 подаренных → одна страница, nextCursor null', async () => {
      const s = await setup();
      const order = await giveMany(s, MY_RESERVATIONS_PAGE_SIZE, false);

      expect((await gifted(s.cookies.second)).map(({ id }) => id)).toEqual(order);
    });
  });
});
