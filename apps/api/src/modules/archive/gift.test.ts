import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { profile, shareLink, wishlistItem, wishlistShare } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  ARCHIVE_DAY,
  createDatedList,
  DAY_BEFORE,
  dayEnd,
  dayStart,
  EVENT_DAY,
  giftState,
  LONG_AGO,
  reservationOf,
  setDay,
  statusOf,
  visit,
  wishIdsOf,
} from '../../test/archive.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  createGuestReservation,
  createReservation,
  createShareLink,
  createWish,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
  type TestWish,
} from '../../test/factories.js';
import { send } from '../../test/family-requests.js';
import {
  addWishes,
  closeTo,
  deleteWish,
  deleteWishlist,
  excludeWish,
  openTo,
} from '../../test/feed-requests.js';
import { guestReserve } from '../../test/guest-reservation-requests.js';
import type { TestResponse } from '../../test/http.js';
import { expectNoContent, reserve } from '../../test/reservation-requests.js';

// F9 T018, перевод броней в «подарено» — таблица условий R-7. Источник: specs/011-gift-history/
// tasks.md T018; spec.md US2.1…US2.5, US2.9, US2.10, Edge Cases, FR-012…FR-015; AC-1, AC-4; D-45,
// ✅ Q-114; research.md R-7, S-7. День архива «Дня рождения» — 2027-03-22: срок FR-015 — 15 марта.

const LAST_DAY = EVENT_DAY; // за 7 дней до архива
const LATE_DAY = '2027-03-16'; // за 6 дней
const NEW_YEAR = '2027-04-10';
const NEW_YEAR_ARCHIVE = '2027-04-17';

const TERMS = [
  ['за 7 дней', LAST_DAY, 'gifted'],
  ['за 6 дней', LATE_DAY, 'active'],
] as const;

describe('F9 T018: какие брони становятся «подарено» (R-7)', () => {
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
    setDay(LONG_AGO);
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const giver = await addMember(ctx, family, { displayName: 'Борис' });
    const other = await addMember(ctx, family, { displayName: 'Вера' });
    const by = { family, profileId: owner.profileId };
    const wish = await createWish(ctx, { ...by, title: 'Наушники' });

    return { family, admin, owner, giver, other, by, wish };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  // «День рождения»: вишлист с желанием, открытый дарящему.
  function birthday(
    { by, wish, giver }: Pick<Setup, 'by' | 'wish' | 'giver'>,
    overrides: Partial<Parameters<typeof createDatedList>[1]> = {},
  ) {
    return createDatedList(ctx, {
      ...by,
      title: 'День рождения',
      wishes: [wish],
      recipients: [giver],
      ...overrides,
    });
  }

  function reserveBy(wish: TestWish, reserver: TestUser) {
    return createReservation(ctx, { wish, reserver, createdAt: dayStart(LONG_AGO) });
  }

  // Состояние брони желания в «сегодня» = `day`.
  async function stateOn(day: string, { admin, wish }: Pick<Setup, 'admin' | 'wish'>) {
    setDay(day);
    await visit(ctx, admin);
    return giftState(ctx, wish.id);
  }

  async function ok(user: TestUser, run: (cookie: string) => Promise<TestResponse>) {
    const response = await run(await sessionCookie(ctx, user));
    expect(response.statusCode, response.body).toBeLessThan(300);
  }

  // Дни от «сегодня» часов БД в UTC−12: L-12 пишет время доступа ими, а не подменённым `Date`.
  async function databaseDays(): Promise<(days: number) => string> {
    const { rows } = await ctx.db.$client.query<{ now: Date }>('SELECT now() AS now');

    return (days) =>
      new Date(rows[0]!.now.getTime() - 12 * 3_600_000 + days * 86_400_000)
        .toISOString()
        .slice(0, 10);
  }

  describe('вишлист виден дарящему (FR-012, AC-1)', () => {
    it('F9 T018 US2.1, AC-1: получатель — накануне бронь активна, в день архива подарена; прочие поля брони прежние; желание без брони — без отметки', async () => {
      const s = await setup();
      const free = await createWish(ctx, s.by);
      const { list } = await birthday(s, { wishes: [s.wish, free] });
      const row = await reserveBy(s.wish, s.giver);

      expect(await stateOn(DAY_BEFORE, s)).toBe('active');
      expect(await stateOn(ARCHIVE_DAY, s)).toBe('gifted');

      expect(await statusOf(ctx, list.id)).toBe('archived');
      expect(await reservationOf(ctx, s.wish.id)).toEqual({ ...row, status: 'gifted' });
      expect(await giftState(ctx, free.id)).toBe('none');
    });

    it('F9 T018 FR-012: admin-получатель дарит чужое — подарена', async () => {
      const s = await setup();
      await birthday(s, { recipients: [s.admin] });
      await reserveBy(s.wish, s.admin);

      expect(await stateOn(ARCHIVE_DAY, s)).toBe('gifted');
    });

    it('F9 T018 US2.4, AC-4, D-45: вишлист открыт другому, а не дарящему — бронь активна', async () => {
      const s = await setup();
      const { list } = await birthday(s, { recipients: [s.other] });
      await reserveBy(s.wish, s.giver);

      expect(await stateOn(ARCHIVE_DAY, s)).toBe('active');
      expect(await statusOf(ctx, list.id)).toBe('archived');
    });

    it('F9 T018 FR-012: управляющий бронирует желание ребёнка — подарена; прежний управляющий — активна', async () => {
      const s = await setup();
      const childWish = async (manager: TestUser, reserver: TestUser) => {
        const child = await createChildProfile(ctx, s.family, manager);
        const owner = { family: s.family, profileId: child.profileId };
        const wish = await createWish(ctx, owner);
        await createDatedList(ctx, { ...owner, wishes: [wish] });
        await reserveBy(wish, reserver);
        return wish;
      };
      const current = await childWish(s.giver, s.giver);
      const former = await childWish(s.other, s.giver);

      setDay(ARCHIVE_DAY);
      await visit(ctx, s.admin);

      expect(await giftState(ctx, current.id)).toBe('gifted');
      expect(await giftState(ctx, former.id)).toBe('active');
    });

    it('F9 T018 Edge Cases: управляющий сменился до архива — бронь прежнего активна; после — остаётся подаренной', async () => {
      const s = await setup();
      const child = await createChildProfile(ctx, s.family, s.giver);
      const owner = { family: s.family, profileId: child.profileId };
      const wish = await createWish(ctx, owner);
      const later = await createWish(ctx, owner);
      await createDatedList(ctx, { ...owner, wishes: [wish] });
      await createDatedList(ctx, { ...owner, wishes: [later], eventDate: NEW_YEAR });
      await reserveBy(wish, s.giver);
      await reserveBy(later, s.giver);

      setDay(ARCHIVE_DAY);
      await visit(ctx, s.admin);
      expect(await giftState(ctx, wish.id)).toBe('gifted');
      await ctx.db
        .update(profile)
        .set({ managedByProfileId: s.other.profileId })
        .where(eq(profile.id, child.profileId));
      setDay(NEW_YEAR_ARCHIVE);
      await visit(ctx, s.admin);

      expect(await giftState(ctx, wish.id)).toBe('gifted');
      expect(await giftState(ctx, later.id)).toBe('active');
    });

    it.each(['действующая', 'заменена новой', 'отозвана'] as const)(
      'F9 T018 US2.5, R-HIS-03: гость бронировал по ссылке, ссылка %s — подарена',
      async (state) => {
        const s = await setup();
        const { list, link } = await birthday(s, { recipients: [], link: true });
        await createGuestReservation(ctx, { wish: s.wish, link: link!, guestName: 'Тётя Зоя' });
        if (state !== 'действующая') {
          await ctx.db
            .update(shareLink)
            .set({ revokedAt: dayStart('2027-02-01') })
            .where(eq(shareLink.id, link!.id));
        }
        if (state === 'заменена новой') {
          // Новая ссылка выпущена поздно: срок считается по ссылке гостя.
          await createShareLink(ctx, {
            family: s.family,
            wishlistId: list.id,
            createdAt: dayStart(DAY_BEFORE),
          });
        }

        expect(await stateOn(ARCHIVE_DAY, s)).toBe('gifted');
      },
    );

    it('F9 T018 FR-012: гость бронировал по ссылке другого вишлиста — «День рождения» ему не виден, бронь активна', async () => {
      const s = await setup();
      await birthday(s, { recipients: [], link: true });
      const { link } = await birthday(s, { recipients: [], link: true, eventDate: null });
      await createGuestReservation(ctx, { wish: s.wish, link: link!, guestName: 'Тётя Зоя' });

      expect(await stateOn(ARCHIVE_DAY, s)).toBe('active');
    });

    it('F9 T018 C5, D-01: строки другой семьи не меняются; своя бронь подарена', async () => {
      const s = await setup();
      const s2 = await setup();
      for (const world of [s, s2]) {
        await birthday(world);
        await reserveBy(world.wish, world.giver);
      }

      expect(await stateOn(ARCHIVE_DAY, s)).toBe('gifted');
      expect(await giftState(ctx, s2.wish.id)).toBe('active');
    });
  });

  describe('второй вишлист с тем же желанием (FR-012, FR-013, AC-4)', () => {
    it('F9 T018 US2.2, AC-4: Б видит оба, «Новый год» позже — в день «Дня рождения» активна, в день «Нового года» подарена', async () => {
      const s = await setup();
      await birthday(s);
      await birthday(s, { title: 'Новый год', eventDate: NEW_YEAR });
      await reserveBy(s.wish, s.giver);

      expect(await stateOn(ARCHIVE_DAY, s)).toBe('active');
      expect(await stateOn(NEW_YEAR_ARCHIVE, s)).toBe('gifted');
    });

    it('F9 T018 US2.2, AC-4: В видит только «Новый год» — в день «Дня рождения» активна, в день «Нового года» подарена', async () => {
      const s = await setup();
      await birthday(s);
      await birthday(s, { title: 'Новый год', eventDate: NEW_YEAR, recipients: [s.other] });
      await reserveBy(s.wish, s.other);

      expect(await stateOn(ARCHIVE_DAY, s)).toBe('active');
      expect(await stateOn(NEW_YEAR_ARCHIVE, s)).toBe('gifted');
    });

    it('F9 T018 US2.3, FR-013: оба вишлиста имеют один день архива — подарена в этот день', async () => {
      const s = await setup();
      await birthday(s);
      await birthday(s, { title: 'Годовщина' });
      await reserveBy(s.wish, s.giver);

      expect(await stateOn(DAY_BEFORE, s)).toBe('active');
      expect(await stateOn(ARCHIVE_DAY, s)).toBe('gifted');
    });

    it('F9 T018 FR-012: второй вишлист ушёл в архив раньше — его день не переводит, «День рождения» переводит', async () => {
      const s = await setup();
      const early = await birthday(s, { title: 'Раньше', eventDate: '2027-02-01' });
      await birthday(s);
      await reserveBy(s.wish, s.giver);

      expect(await stateOn('2027-02-08', s)).toBe('active');
      expect(await statusOf(ctx, early.list.id)).toBe('archived');
      expect(await stateOn(ARCHIVE_DAY, s)).toBe('gifted');
    });

    it('F9 T018 FR-013: второй вишлист без события переводу не мешает', async () => {
      const s = await setup();
      await birthday(s);
      await birthday(s, { title: 'Без события', eventDate: null });
      await reserveBy(s.wish, s.giver);

      expect(await stateOn(ARCHIVE_DAY, s)).toBe('gifted');
    });

    it('F9 T018 FR-012: второй вишлист с событием позже дарящему не виден — переводу не мешает', async () => {
      const s = await setup();
      await birthday(s);
      await birthday(s, { title: 'Новый год', eventDate: NEW_YEAR, recipients: [s.other] });
      await reserveBy(s.wish, s.giver);

      expect(await stateOn(ARCHIVE_DAY, s)).toBe('gifted');
    });

    it('F9 T018 R-7 п. 3, FR-015: второй вишлист удерживает бронь, даже если сам её не переведёт — доступ к нему открыт поздно', async () => {
      const s = await setup();
      await birthday(s);
      await birthday(s, {
        title: 'Новый год',
        eventDate: '2027-03-18',
        openedAt: dayStart('2027-03-20'),
      });
      await reserveBy(s.wish, s.giver);

      expect(await stateOn(ARCHIVE_DAY, s)).toBe('active');
      expect(await stateOn('2027-03-25', s)).toBe('active');
    });

    it('F9 T018 US2.4, AC-4: бронь только в вишлисте без события, «День рождения» не открыт — активна', async () => {
      const s = await setup();
      await birthday(s, { recipients: [s.other] });
      await birthday(s, { title: 'Без события', eventDate: null });
      await reserveBy(s.wish, s.giver);

      expect(await stateOn(ARCHIVE_DAY, s)).toBe('active');
    });

    type Second = Setup & Awaited<ReturnType<typeof birthday>>;
    const DROPS: readonly (readonly [string, (w: Second) => Promise<void>])[] = [
      [
        '«Новый год» удалён (L-5)',
        (w) => ok(w.owner, (cookie) => deleteWishlist(ctx, cookie, w.list.id)),
      ],
      [
        'событие «Нового года» удалено (EV-5)',
        (w) =>
          ok(w.owner, (cookie) =>
            send(ctx, 'DELETE', `/api/events/${w.event!.id}`, undefined, { cookie }),
          ),
      ],
      [
        'желание исключено из «Нового года» (L-8)',
        (w) => ok(w.owner, (cookie) => excludeWish(ctx, cookie, w.list.id, w.wish.id)),
      ],
    ];

    it.each(
      DROPS.flatMap(([title, drop]) => [
        [title, 'до', 'gifted', drop] as const,
        [title, 'после', 'active', drop] as const,
      ]),
    )(
      'F9 T018 US2.2, D-45, Edge Cases: %s %s архива «Дня рождения» — %s и в день архива «Нового года»',
      async (_title, when, expected, drop) => {
        const s = await setup();
        await birthday(s);
        const second = await birthday(s, { title: 'Новый год', eventDate: NEW_YEAR });
        await reserveBy(s.wish, s.giver);

        if (when === 'до') {
          setDay(DAY_BEFORE);
          await drop({ ...s, ...second });
          expect(await giftState(ctx, s.wish.id)).toBe('active');
          expect(await stateOn(ARCHIVE_DAY, s)).toBe(expected);
        } else {
          expect(await stateOn(ARCHIVE_DAY, s)).toBe('active');
          await drop({ ...s, ...second });
        }

        expect(await stateOn(NEW_YEAR_ARCHIVE, s)).toBe(expected);
      },
    );
  });

  describe('что бронь не переводит (FR-014, D-45)', () => {
    type World = Setup & Awaited<ReturnType<typeof birthday>>;
    const CHANGES: readonly (readonly [
      string,
      (w: World) => Promise<void>,
      (w: World) => Promise<void>,
    ])[] = [
      [
        'желание исключено из вишлиста',
        (w) => ok(w.owner, (cookie) => excludeWish(ctx, cookie, w.list.id, w.wish.id)),
        async (w) => expect(await wishIdsOf(ctx, w.list.id)).toEqual([]),
      ],
      [
        'желание удалено',
        (w) => ok(w.owner, (cookie) => deleteWish(ctx, cookie, w.wish.id)),
        async (w) => expect(await statusOf(ctx, w.list.id)).toBe('archived'),
      ],
      [
        'вишлист удалён',
        (w) => ok(w.owner, (cookie) => deleteWishlist(ctx, cookie, w.list.id)),
        async (w) => expect(await statusOf(ctx, w.list.id)).toBeUndefined(),
      ],
      [
        'событие удалено',
        (w) =>
          ok(w.owner, (cookie) =>
            send(ctx, 'DELETE', `/api/events/${w.event!.id}`, undefined, { cookie }),
          ),
        async (w) => expect(await statusOf(ctx, w.list.id)).toBe('active'),
      ],
      [
        'доступ дарящего отозван',
        (w) => ok(w.owner, (cookie) => closeTo(ctx, cookie, w.list.id, w.giver.profileId)),
        async (w) => expect(await statusOf(ctx, w.list.id)).toBe('archived'),
      ],
    ];

    it.each(CHANGES)(
      'F9 T018 FR-014, D-45: %s накануне архива — бронь активна и после дня архива',
      async (_title, change, check) => {
        const s = await setup();
        const w: World = { ...s, ...(await birthday(s)) };
        await reserveBy(s.wish, s.giver);
        setDay(DAY_BEFORE);
        await change(w);
        expect(await giftState(ctx, s.wish.id)).toBe('active');

        expect(await stateOn(ARCHIVE_DAY, s)).toBe('active');
        await check(w);
      },
    );

    it('F9 T018 US2.4, FR-032: не переведённую бронь дарящий отменяет сам', async () => {
      const s = await setup();
      await birthday(s, { recipients: [s.other] });
      const row = await reserveBy(s.wish, s.giver);
      expect(await stateOn(ARCHIVE_DAY, s)).toBe('active');

      await ok(s.giver, (cookie) =>
        send(ctx, 'DELETE', `/api/reservations/${row.id}`, undefined, { cookie }),
      );

      expect(await giftState(ctx, s.wish.id)).toBe('none');
    });
  });

  it('F9 T018 Edge Cases, FR-012, FR-015: «не переведённая» бронь — желание добавлено (L-7) в новый вишлист, он открыт дарящему (L-12) за 10 дней до архива: накануне активна, в день архива подарена', async () => {
    const s = await setup();
    const shift = await databaseDays();
    const long = { countFrom: shift(-60), addedOn: shift(-60), openedAt: dayStart(shift(-60)) };
    const old = await birthday(s, { ...long, eventDate: shift(-7), recipients: [s.other] });
    await reserveBy(s.wish, s.giver);
    expect(await stateOn(shift(0), s)).toBe('active');
    expect(await statusOf(ctx, old.list.id)).toBe('archived');

    const next = await birthday(s, {
      title: 'Новый год',
      eventDate: shift(3),
      countFrom: shift(0),
      wishes: [],
      recipients: [],
    });
    await ok(s.owner, (cookie) => addWishes(ctx, cookie, next.list.id, [s.wish.id]));
    await ok(s.owner, (cookie) => openTo(ctx, cookie, next.list.id, [s.giver.profileId]));

    expect(await stateOn(shift(9), s)).toBe('active');
    expect(await statusOf(ctx, next.list.id)).toBe('active');
    expect(await stateOn(shift(10), s)).toBe('gifted');
    expect(await statusOf(ctx, next.list.id)).toBe('archived');
  });

  describe('срок 7 дней (FR-015, ✅ Q-114)', () => {
    it.each(TERMS)(
      'F9 T018 US2.9: желание добавлено в вишлист через L-7 %s до дня архива → %s',
      async (_title, day, expected) => {
        const s = await setup();
        const { list } = await birthday(s, { wishes: [] });
        await birthday(s, { title: 'Без события', eventDate: null });
        await reserveBy(s.wish, s.giver);
        setDay(day);
        await ok(s.owner, (cookie) => addWishes(ctx, cookie, list.id, [s.wish.id]));

        expect(await stateOn(ARCHIVE_DAY, s)).toBe(expected);
      },
    );

    // Часы БД не сдвигаются: время доступа задаёт фабрика. Границы — края дня в UTC−12.
    it.each([
      ['последняя миллисекунда 15 марта', dayEnd(LAST_DAY), 'gifted'],
      ['первая миллисекунда 16 марта', dayStart(LATE_DAY), 'active'],
    ])('F9 T018 US2.10: вишлист открыт дарящему — %s → %s', async (_title, openedAt, expected) => {
      const s = await setup();
      await birthday(s, { openedAt });
      await birthday(s, { title: 'Без события', eventDate: null });
      await reserveBy(s.wish, s.giver);

      expect(await stateOn(ARCHIVE_DAY, s)).toBe(expected);
    });

    it.each([
      ['последняя миллисекунда 15 марта', dayEnd(LAST_DAY), 'gifted'],
      ['первая миллисекунда 16 марта', dayStart(LATE_DAY), 'active'],
    ])('F9 T018 FR-015: ссылка гостя выпущена — %s → %s', async (_title, openedAt, expected) => {
      const s = await setup();
      const { link } = await birthday(s, { recipients: [], link: true, openedAt });
      await createGuestReservation(ctx, { wish: s.wish, link: link!, guestName: 'Тётя Зоя' });

      expect(await stateOn(ARCHIVE_DAY, s)).toBe(expected);
    });

    it.each(TERMS)(
      'F9 T018 S-7, FR-015: управляющий дарит, желание ребёнка добавлено %s → %s: added_on проверяется',
      async (_title, addedOn, expected) => {
        const s = await setup();
        const child = await createChildProfile(ctx, s.family, s.giver);
        const owner = { family: s.family, profileId: child.profileId };
        const wish = await createWish(ctx, owner);
        await createDatedList(ctx, { ...owner, wishes: [wish], addedOn });
        await reserveBy(wish, s.giver);

        expect(await stateOn(ARCHIVE_DAY, { ...s, wish })).toBe(expected);
      },
    );

    it('F9 T018 FR-015, В-2: управляющему срок открытия не проверяется — управление получено накануне архива, подарена', async () => {
      const s = await setup();
      const child = await createChildProfile(ctx, s.family, s.other);
      const owner = { family: s.family, profileId: child.profileId };
      const wish = await createWish(ctx, owner);
      await createDatedList(ctx, { ...owner, wishes: [wish] });
      await reserveBy(wish, s.giver);
      setDay(DAY_BEFORE);
      await ctx.db
        .update(profile)
        .set({ managedByProfileId: s.giver.profileId })
        .where(eq(profile.id, child.profileId));

      expect(await stateOn(ARCHIVE_DAY, { ...s, wish })).toBe('gifted');
    });

    it('F9 T018 FR-015: повторный L-7 желания, которое уже в вишлисте, срок не начинает — подарена', async () => {
      const s = await setup();
      const { list } = await birthday(s);
      await reserveBy(s.wish, s.giver);
      setDay(DAY_BEFORE);
      await ok(s.owner, (cookie) => addWishes(ctx, cookie, list.id, [s.wish.id]));

      expect(await stateOn(ARCHIVE_DAY, s)).toBe('gifted');
    });

    it('F9 T018 FR-015: желание исключено и добавлено заново накануне — срок заново, бронь активна', async () => {
      const s = await setup();
      const { list } = await birthday(s);
      await reserveBy(s.wish, s.giver);
      setDay(DAY_BEFORE);
      await ok(s.owner, (cookie) => excludeWish(ctx, cookie, list.id, s.wish.id));
      await ok(s.owner, (cookie) => addWishes(ctx, cookie, list.id, [s.wish.id]));
      const [item] = await ctx.db
        .select()
        .from(wishlistItem)
        .where(eq(wishlistItem.wishlistId, list.id));
      expect(item?.addedOn).toBe(DAY_BEFORE);

      expect(await stateOn(ARCHIVE_DAY, s)).toBe('active');
    });

    // L-12 пишет время часами БД: дни считаются от настоящего «сегодня», архив — через 6 дней.
    it.each([
      ['отозван и открыт заново', true, 'active'],
      ['L-12 повторён по действующему доступу', false, 'gifted'],
    ])(
      'F9 T018 FR-015, F5 R-8: доступ %s за 6 дней до архива → %s',
      async (_t, revoke, expected) => {
        const shift = await databaseDays();
        const { family, admin } = await createFamily(ctx);
        const owner = await addMember(ctx, family);
        const giver = await addMember(ctx, family);
        const by = { family, profileId: owner.profileId };
        const wish = await createWish(ctx, by);
        const { list } = await createDatedList(ctx, {
          ...by,
          eventDate: shift(-1),
          countFrom: shift(-60),
          addedOn: shift(-60),
          openedAt: dayStart(shift(-60)),
          wishes: [wish],
          recipients: [giver],
        });
        await reserveBy(wish, giver);
        if (revoke) await ok(owner, (cookie) => closeTo(ctx, cookie, list.id, giver.profileId));
        await ok(owner, (cookie) => openTo(ctx, cookie, list.id, [giver.profileId]));
        const share = and(
          eq(wishlistShare.wishlistId, list.id),
          eq(wishlistShare.recipientProfileId, giver.profileId),
        );
        expect(await ctx.db.select().from(wishlistShare).where(share)).toHaveLength(1);

        expect(await stateOn(shift(6), { admin, wish })).toBe(expected);
        expect(await statusOf(ctx, list.id)).toBe('archived');
      },
    );
  });

  it('F9 T018 Edge Cases, FR-012: брони получателя и гостя сделаны после события, до дня архива — подарены', async () => {
    const s: Setup & { family: TestFamily } = await setup();
    const second = await createWish(ctx, s.by);
    const { link } = await birthday(s, { wishes: [s.wish, second], link: true });
    setDay(DAY_BEFORE);
    expectNoContent(await reserve(ctx, s.wish.id, { cookie: await sessionCookie(ctx, s.giver) }));
    expectNoContent(await guestReserve(ctx, { wishId: second.id }, { token: link!.token }));
    // Владелец заменил ссылку в последний день: бронь гостя остаётся при своей ссылке.
    await ctx.db
      .update(shareLink)
      .set({ revokedAt: dayEnd(DAY_BEFORE) })
      .where(eq(shareLink.id, link!.id));

    expect(await stateOn(ARCHIVE_DAY, s)).toBe('gifted');
    expect(await giftState(ctx, second.id)).toBe('gifted');
  });
});
