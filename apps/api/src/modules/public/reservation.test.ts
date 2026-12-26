import type { ReservationView } from '@family-wishlist/shared';
import { reservationViewSchema } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import { reservation } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addToWishlist,
  createChildProfile,
  createGuestReservation,
  createReservation,
  createShareLink,
  createTestContext,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestContext,
  type TestReservation,
  type TestWish,
  createWish,
} from '../../test/factories.js';
import { removeMember, send } from '../../test/family-requests.js';
import {
  addListedWish,
  badAuthorizations,
  createGuestFixture,
  expectGuestHeaders,
  getGuestReservation,
  GUEST_RESERVATION_URL,
  guestReserve,
  guestSend,
  newReservationToken,
  stableResponse,
} from '../../test/guest-reservation-requests.js';
import type { TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import {
  expectNoContent,
  expectRefusal,
  reservationRows,
} from '../../test/reservation-requests.js';
import { delayQueriesUntil } from '../../test/tx-gate.js';
import {
  ARCHIVE_DAY,
  createDatedList,
  DAY_BEFORE,
  dayStart,
  giftState,
  LONG_AGO,
  setDay,
  statusOf,
} from '../../test/archive.js';

// F6 T047, G-4 `GET /api/public/reservation`. Источник: specs/010-reservations/tasks.md T047; spec.md
// FR-029, FR-033, FR-034, FR-040…FR-044, SC-008, SC-010, Edge Cases, AC-11, AC-17; contracts/api.md
// G-4, `ReservationView`, «Уточнения»; research.md R-2, R-7, R-11; РК-9; D-09, D-41, D-43, I-5;
// N-PRV-05, N-SEC-06. Роута нет — ответ тоже 404: рядом с каждым отказом — 200 действующего токена.

// `assertCan` — настоящий; тест гонки добавляет к одному вызову удаление брони.
vi.mock('../../authz/policy.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Policy>();
  return { ...actual, assertCan: vi.fn(actual.assertCan) };
});

const actual = await vi.importActual<typeof Policy>('../../authz/policy.js');
const assertCan = vi.mocked(policy.assertCan);

const GUEST_NAME = 'Тётя Зоя';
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
// Новые значения владельца: дарящий без доступа не видит ни одного (N-SEC-06).
const EDITED = {
  title: 'Новое название',
  description: 'Новое описание',
  url: 'https://shop.example.test/new',
  price: '2490.00',
  currency: 'EUR',
  imageUrl: 'https://images.example.test/new.png',
  store: 'Новый магазин',
  parseStatus: 'success',
} as const;

describe('F6 T047 G-4: бронь по личной ссылке', () => {
  let ctx: TestApp;
  // Второй пул: изменения во время остановленного запроса приложения.
  let side: TestContext;
  let undelay: (() => void) | undefined;

  beforeAll(async () => {
    ctx = await createTestApp();
    side = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    undelay?.();
    undelay = undefined;
    assertCan.mockReset();
    assertCan.mockImplementation(actual.assertCan);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await side.close();
    await ctx.close();
  });

  async function setup() {
    const f = await createGuestFixture(ctx, 0);
    const wish = await addListedWish(ctx, f, FIELDS);
    const guest = await createGuestReservation(ctx, { wish, link: f.link, guestName: GUEST_NAME });

    return { ...f, wish, guest, ownerCookie: await sessionCookie(ctx, f.owner) };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  function viewOf(response: TestResponse): ReservationView {
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json<ReservationView>();
    expect(reservationViewSchema.safeParse(body).success).toBe(true);

    return body;
  }

  const read = async (token: string) => viewOf(await getGuestReservation(ctx, { token }));

  function available(
    row: TestReservation,
    fields: Pick<TestWish, 'title' | 'price' | 'currency' | 'store' | 'url'>,
    changed = false,
  ) {
    return {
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
    const response = await send(ctx, method, url, payload, { cookie: s.ownerCookie });
    expect(response.statusCode, `${method} ${url}: ${response.body}`).toBe(status);
  }

  const edit = (s: Setup, fields: object) =>
    byOwner(s, 'PUT', `/api/wishes/${s.wish.id}`, 200, { ...FIELDS, ...fields });

  describe('available (FR-033, FR-044)', () => {
    it('F6 T047 AC-11, AC-17, FR-033, FR-040, N-PRV-05: 200 — ровно поля контракта; id, wishId, имени гостя, описания и картинки нет; noindex, no-store; БД прежняя', async () => {
      const s = await setup();
      const before = await dbSnapshot(ctx.db);

      const response = await getGuestReservation(ctx, { token: s.guest.token });

      // Точное равенство: лишний ключ — падение.
      expect(viewOf(response)).toEqual(available(s.guest.reservation, FIELDS));
      expectGuestHeaders(response);
      for (const [name, value] of Object.entries({
        'id брони': s.guest.reservation.id,
        'id желания': s.wish.id,
        'имя гостя': GUEST_NAME,
        описание: FIELDS.description,
        картинка: FIELDS.imageUrl,
      })) {
        expect(response.body.includes(value), name).toBe(false);
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F6 T047 FR-033: необязательных полей у желания нет → null, ключи те же', async () => {
      const s = await setup();
      const wish = await addListedWish(ctx, s, { title: 'Книга' });
      const { reservation: row, token } = await createGuestReservation(ctx, {
        wish,
        link: s.link,
        guestName: GUEST_NAME,
      });

      expect(await read(token)).toEqual(
        available(row, { title: 'Книга', price: null, currency: null, store: null, url: null }),
      );
    });

    it('F6 T047 FR-029, FR-030, R-3: токен, с которым гость бронировал через G-3, открывает эту бронь', async () => {
      const s = await setup();
      const wish = await addListedWish(ctx, s, { title: 'Книга' });
      const token = newReservationToken();
      expectNoContent(
        await guestReserve(ctx, { wishId: wish.id, reservationToken: token }, s.link),
      );

      expect(await read(token)).toMatchObject({
        status: 'available',
        changed: false,
        title: 'Книга',
        ownerDisplayName: 'Анна',
      });
    });

    it('F6 T047 FR-044, R-2: владелец изменил желание через W-4 → текущие данные и changed: true; вернул прежние → changed: false', async () => {
      const s = await setup();

      await edit(s, EDITED);
      expect(await read(s.guest.token)).toEqual(available(s.guest.reservation, EDITED, true));

      await edit(s, FIELDS);
      expect(await read(s.guest.token)).toEqual(available(s.guest.reservation, FIELDS));
    });

    it('F6 T047 FR-044, ✅ Q-106: изменены только картинка и магазин → новый магазин, changed: false', async () => {
      const s = await setup();

      await edit(s, { imageUrl: EDITED.imageUrl, store: EDITED.store });

      expect(await read(s.guest.token)).toEqual(
        available(s.guest.reservation, { ...FIELDS, store: EDITED.store }),
      );
    });

    it('F6 T047 R-11: имя владельца — текущее; у желания ребёнка — имя ребёнка', async () => {
      const s = await setup();
      await byOwner(s, 'PATCH', '/api/me', 200, { displayName: 'Анна Новая' });
      expect((await read(s.guest.token)).ownerDisplayName).toBe('Анна Новая');

      const child = await createChildProfile(ctx, s.family, s.owner, 'Маша');
      const list = await createWishlist(ctx, { family: s.family, profileId: child.profileId });
      const wish = await addListedWish(ctx, { family: s.family, list });
      const link = await createShareLink(ctx, { family: s.family, wishlistId: list.id });
      const { token } = await createGuestReservation(ctx, { wish, link, guestName: GUEST_NAME });
      expect((await read(token)).ownerDisplayName).toBe('Маша');
    });
  });

  describe('unavailable и deleted (FR-041…FR-043, N-SEC-06, SC-008)', () => {
    const LOSSES: readonly (readonly [string, (s: Setup) => Promise<void>])[] = [
      [
        'ссылка отозвана, L-15',
        (s) => byOwner(s, 'DELETE', `/api/wishlists/${s.list.id}/link`, 204),
      ],
      ['ссылка заменена, L-14', (s) => byOwner(s, 'POST', `/api/wishlists/${s.list.id}/link`, 201)],
      [
        'желание исключено, L-8',
        (s) => byOwner(s, 'DELETE', `/api/wishlists/${s.list.id}/wishes/${s.wish.id}`, 204),
      ],
      ['вишлист удалён, L-5', (s) => byOwner(s, 'DELETE', `/api/wishlists/${s.list.id}`, 204)],
    ];

    it.each(LOSSES)(
      'F6 T047 FR-042, FR-043, AC-11, N-SEC-06, SC-008: %s, затем правка желания → unavailable: только название на момент брони, владелец и дата; бронь прежняя; желание удалено → deleted',
      async (_title, lose) => {
        const s = await setup();
        // Желание остаётся видимым другими путями: доступ гостя от них не зависит.
        const other = await createWishlist(ctx, {
          family: s.family,
          profileId: s.owner.profileId,
        });
        await addToWishlist(ctx, {
          wishlistId: other.id,
          wishId: s.wish.id,
          familyId: s.family.id,
        });
        await shareWishlist(ctx, {
          family: s.family,
          wishlistId: other.id,
          profileId: s.recipient.profileId,
        });
        await createShareLink(ctx, { family: s.family, wishlistId: other.id });
        expect(await read(s.guest.token)).toEqual(available(s.guest.reservation, FIELDS));

        await lose(s);
        await edit(s, EDITED);

        const response = await getGuestReservation(ctx, { token: s.guest.token });
        expect(viewOf(response)).toEqual(closed('unavailable', s.guest.reservation));
        for (const value of [...Object.values(EDITED), FIELDS.price, FIELDS.url]) {
          expect(response.body.includes(value), value).toBe(false);
        }
        expect(await reservationRows(ctx)).toEqual([s.guest.reservation]);

        await byOwner(s, 'DELETE', `/api/wishes/${s.wish.id}`, 204);
        expect(await read(s.guest.token)).toEqual(closed('deleted', s.guest.reservation));
      },
    );

    it('F6 T047 FR-042, ✅ Q-105: исключённое желание возвращено в вишлист → снова available', async () => {
      const s = await setup();
      const item = `/api/wishlists/${s.list.id}/wishes`;
      await byOwner(s, 'DELETE', `${item}/${s.wish.id}`, 204);
      expect((await read(s.guest.token)).status).toBe('unavailable');

      await byOwner(s, 'POST', item, 204, { wishIds: [s.wish.id] });

      expect(await read(s.guest.token)).toEqual(available(s.guest.reservation, FIELDS));
    });

    it('F6 T047 FR-041, D-09: владелец изменил и удалил желание → deleted с названием на момент брони', async () => {
      const s = await setup();
      await edit(s, EDITED);
      await byOwner(s, 'DELETE', `/api/wishes/${s.wish.id}`, 204);

      expect(await read(s.guest.token)).toEqual(closed('deleted', s.guest.reservation));
    });

    it('F6 T047 РК-9, R-11: после отзыва ссылки имя владельца — текущее', async () => {
      const s = await setup();
      await byOwner(s, 'DELETE', `/api/wishlists/${s.list.id}/link`, 204);
      await byOwner(s, 'PATCH', '/api/me', 200, { displayName: 'Анна Новая' });

      expect(await read(s.guest.token)).toEqual({
        ...closed('unavailable', s.guest.reservation),
        ownerDisplayName: 'Анна Новая',
      });
    });
  });

  describe('только своя бронь (FR-033, FR-034, D-01)', () => {
    it('F6 T047 FR-033, AC-18, D-01: токен открывает ровно свою бронь — рядом брони участников, другого гостя той же ссылки и другой семьи', async () => {
      const s = await setup();
      const foreign = await setup();
      await createReservation(ctx, {
        wish: await addListedWish(ctx, s, { title: 'Бронь участника' }),
        reserver: s.recipient,
      });
      const second = await createGuestReservation(ctx, {
        wish: await addListedWish(ctx, s, { title: 'Бронь второго гостя' }),
        link: s.link,
        guestName: GUEST_NAME,
      });
      await edit(foreign, { title: 'Желание другой семьи' });

      expect((await read(s.guest.token)).title).toBe(FIELDS.title);
      expect((await read(second.token)).title).toBe('Бронь второго гостя');
      expect((await read(foreign.guest.token)).title).toBe('Желание другой семьи');
    });

    it('F6 T047 FR-034: брони участников токеном не открываются — неизвестный токен, токен ссылки и cookie дарящего → 404; у гостя → 200', async () => {
      const f = await createGuestFixture(ctx, 2);
      await createReservation(ctx, { wish: f.wishes[0]!, reserver: f.recipient });
      const cookie = await sessionCookie(ctx, f.recipient);

      for (const options of [
        { token: newReservationToken() },
        { token: f.link.token, cookie },
        { cookie },
      ]) {
        expectRefusal(await getGuestReservation(ctx, options), 404, 'NOT_FOUND');
      }

      const guest = await createGuestReservation(ctx, {
        wish: f.wishes[1]!,
        link: f.link,
        guestName: GUEST_NAME,
      });
      expect((await read(guest.token)).title).toBe(f.wishes[1]!.title);
    });

    it('F6 T047 FR-028, РК-7: вход ответ не меняет — владелец, получатель, admin с токеном видят то же, что без входа', async () => {
      const s = await setup();
      const anonymous = await getGuestReservation(ctx, { token: s.guest.token });
      expect(anonymous.statusCode).toBe(200);

      for (const user of [s.owner, s.recipient, s.admin]) {
        const response = await getGuestReservation(ctx, {
          token: s.guest.token,
          cookie: await sessionCookie(ctx, user),
          profileId: user.profileId,
        });
        expect(stableResponse(response)).toEqual(stableResponse(anonymous));
      }
    });
  });

  describe('брони нет (FR-034, FR-037, D-43, I-5)', () => {
    it('F6 T047 FR-034, AC-21: нет заголовка, неверный формат, неизвестный токен, токен ссылки, стёртая бронь → побайтно одинаковый 404 с noindex; действующий → 200', async () => {
      const s = await setup();
      const erased = await createGuestReservation(ctx, {
        wish: await addListedWish(ctx, s),
        link: s.link,
        guestName: GUEST_NAME,
      });
      expect((await getGuestReservation(ctx, { token: erased.token })).statusCode).toBe(200);
      await ctx.db.delete(reservation).where(eq(reservation.id, erased.reservation.id));
      const reference = await getGuestReservation(ctx);
      expectRefusal(reference, 404, 'NOT_FOUND');
      expectGuestHeaders(reference);

      for (const [title, authorization] of [
        ...badAuthorizations(s.guest.token),
        ['токен ссылки', `Bearer ${s.link.token}`],
        ['стёртая бронь', `Bearer ${erased.token}`],
      ] as const) {
        const response = await getGuestReservation(ctx, { authorization });
        expect(stableResponse(response), title).toEqual(stableResponse(reference));
      }

      expect((await getGuestReservation(ctx, { token: s.guest.token })).statusCode).toBe(200);
    });

    it('F6 T047 FR-034, FR-046, D-42: admin удалил владельца, E-12 → тот же 404, данных гостя в БД нет', async () => {
      const s = await setup();
      expect((await getGuestReservation(ctx, { token: s.guest.token })).statusCode).toBe(200);

      const removed = await removeMember(ctx, s.owner.profileId, {
        cookie: await sessionCookie(ctx, s.admin),
      });
      expect(removed.statusCode, removed.body).toBe(204);

      expectRefusal(await getGuestReservation(ctx, { token: s.guest.token }), 404, 'NOT_FOUND');
      const stored = JSON.stringify(await dbSnapshot(ctx.db));
      expect(stored.includes(GUEST_NAME), 'имя гостя в БД').toBe(false);
      expect(stored.includes(s.guest.reservation.guestTokenHash!), 'хеш токена в БД').toBe(false);
    });

    it('F6 T047 FR-034, R-7: бронь стёрта после resolveReservationGuest, до чтения → 404, не 500; тот же запрос без удаления → 200', async () => {
      const s = await setup();
      const run = async (between: () => Promise<unknown>) => {
        assertCan.mockImplementationOnce((subject, action) => {
          actual.assertCan(subject, action);
          undelay = delayQueriesUntil(ctx.db, between);
        });
        try {
          return await getGuestReservation(ctx, { token: s.guest.token });
        } finally {
          undelay?.();
        }
      };

      expect((await run(() => Promise.resolve())).statusCode).toBe(200);
      const response = await run(() => side.db.$client.query('DELETE FROM reservation'));

      expectRefusal(response, 404, 'NOT_FOUND');
      expect(await reservationRows(ctx)).toEqual([]);
    });

    it('F6 T047 FR-031, N-SEC-05: токен брони в query не принимается → 404; в заголовке → 200', async () => {
      const s = await setup();

      expectRefusal(
        await guestSend(ctx, 'GET', `${GUEST_RESERVATION_URL}?token=${s.guest.token}`),
        404,
        'NOT_FOUND',
      );
      expect((await getGuestReservation(ctx, { token: s.guest.token })).statusCode).toBe(200);
    });

    it('F6 T047 ADR-009, R-8: HEAD → 404; GET → 200', async () => {
      const s = await setup();
      const head = await guestSend(ctx, 'HEAD', GUEST_RESERVATION_URL, { token: s.guest.token });

      expect(head.statusCode).toBe(404);
      expect((await getGuestReservation(ctx, { token: s.guest.token })).statusCode).toBe(200);
    });
  });

  // F9 T040. Источник: specs/011-gift-history/tasks.md T040; spec.md US5.2, US5.6, FR-037, Assumptions;
  // contracts/api.md G-4, «Уточнения»; research.md R-3, R-11, S-3.
  describe('F9 T040: после архива (FR-037, S-3)', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    // Вишлист с событием 2027-03-15 и ссылкой: гость подарит `gift`, а `late` добавлено поздно и в
    // архиве останется с активной бронью. Накануне архива переход не выполнен.
    async function setupDated() {
      const f = await createGuestFixture(ctx, 0);
      const by = { family: f.family, profileId: f.owner.profileId };
      const gift = await createWish(ctx, { ...by, ...FIELDS });
      const late = await createWish(ctx, { ...by, ...FIELDS });
      const { list, link } = await createDatedList(ctx, { ...by, wishes: [gift], link: true });
      await addToWishlist(ctx, {
        wishlistId: list.id,
        wishId: late.id,
        familyId: f.family.id,
        addedOn: DAY_BEFORE,
      });
      const createdAt = dayStart(LONG_AGO);
      const book = (wish: TestWish) =>
        createGuestReservation(ctx, { wish, link: link!, guestName: GUEST_NAME, createdAt });
      const guests = { gift: await book(gift), late: await book(late) };

      const change = async (method: 'PUT' | 'DELETE', wish: TestWish) => {
        const response = await send(
          ctx,
          method,
          `/api/wishes/${wish.id}`,
          method === 'PUT' ? EDITED : undefined,
          { cookie: await sessionCookie(ctx, f.owner) },
        );
        expect(response.statusCode, response.body).toBe(method === 'PUT' ? 200 : 204);
      };

      return { ...f, dated: list, gift, late, guests, change };
    }

    it('F9 T040 US5.6, FR-037, R-3: накануне — available, gifted false; первый запрос дня архива — сам G-4: переход выполнен, ответ — unavailable, gifted true, без текущих данных', async () => {
      const s = await setupDated();
      const { token, reservation: row } = s.guests.gift;
      setDay(DAY_BEFORE);
      expect(await read(token)).toEqual(available(row, FIELDS));

      setDay(ARCHIVE_DAY);
      const response = await getGuestReservation(ctx, { token });

      expect(viewOf(response)).toEqual({ ...closed('unavailable', row), gifted: true });
      expectGuestHeaders(response);
      expect(await statusOf(ctx, s.dated.id)).toBe('archived');
      expect(await giftState(ctx, s.gift.id)).toBe('gifted');
    });

    it('F9 T040 US5.6, FR-037, S-3: подаренная — ответ побайтно прежний после W-4 и после W-5: гость правок и удаления не узнаёт', async () => {
      const s = await setupDated();
      setDay(ARCHIVE_DAY);
      const { token } = s.guests.gift;
      const before = stableResponse(await getGuestReservation(ctx, { token }));
      expect(before.status).toBe(200);

      await s.change('PUT', s.gift);
      expect(stableResponse(await getGuestReservation(ctx, { token }))).toEqual(before);
      await s.change('DELETE', s.gift);
      expect(stableResponse(await getGuestReservation(ctx, { token }))).toEqual(before);
    });

    it('F9 T040 FR-037, Assumptions: активная после архива — unavailable с названием на момент брони и после W-4; W-5 → deleted; gifted false', async () => {
      const s = await setupDated();
      setDay(ARCHIVE_DAY);
      const { token, reservation: row } = s.guests.late;

      expect(await read(token)).toEqual(closed('unavailable', row));
      await s.change('PUT', s.late);
      expect(await read(token)).toEqual(closed('unavailable', row));
      await s.change('DELETE', s.late);
      expect(await read(token)).toEqual(closed('deleted', row));
    });
  });
});
