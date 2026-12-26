import type { ErrorEnvelope } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { event as eventTable, wishlistItem, wishlistShare } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  ARCHIVE_DAY,
  createDatedList,
  DAY_BEFORE,
  giftState,
  linksOf,
  listRow,
  LONG_AGO,
  reservationOf,
  setDay,
  statusOf,
  visitWith,
  wishIdsOf,
} from '../../test/archive.js';
import {
  addMember,
  createChildProfile,
  createEvent,
  createFamily,
  createGuestReservation,
  createReservation,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
} from '../../test/factories.js';
import { removeMember, send } from '../../test/family-requests.js';
import {
  addWishes,
  closeTo,
  deleteWish,
  deleteWishlist,
  excludeWish,
  openTo,
} from '../../test/feed-requests.js';
import { cancelGuestReservation, guestReserve } from '../../test/guest-reservation-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { createRace } from '../../test/race.js';
import { cancelReservation, reserve } from '../../test/reservation-requests.js';

// F9 T023, гонки перехода с изменениями и бронями. Источник: specs/011-gift-history/tasks.md T023;
// spec.md FR-004, FR-005, SC-004; research.md R-4, R-5 («Гонка с переходом», «Взаимных блокировок
// нет»), R-6 (S-2). Два процесса — два приложения с разными пулами: операция идёт в первом, переход —
// во втором, чтобы общий `Promise` семьи (R-3) их не упорядочил. `Date` у процессов общий. Данные
// вымышленные (C14).

// Транзакция перехода узнаётся по исключающей метке броней (R-4, шаг 2).
const TRANSITION = /\bpg_advisory_xact_lock\(/;
const ANY_QUERY = /./;
const LATER = '2027-06-10';
const LATER_ARCHIVE = '2027-06-17';
const TIMEOUT = 25_000;

describe('F9 T023: гонки с переходом в архив (R-5, R-6)', () => {
  // `ctx` выполняет операцию, `other` — переход.
  let ctx: TestApp;
  let other: TestApp;
  const race = createRace(() => ctx);
  const transition = createRace(() => other);

  beforeAll(async () => {
    ctx = await createTestApp(race.appOptions);
    other = await createTestApp(transition.appOptions);
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(async () => {
    race.resume();
    transition.resume();
    await race.cleanup();
    await transition.cleanup();
    vi.useRealTimers();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await other.close();
    await ctx.close();
  });

  // Накануне архива. Владелец вишлиста — ребёнок; `held` забронировал получатель, `managed` —
  // управляющий, `byGuest` — гость; `free` свободно, `loose` вне вишлиста.
  async function setup() {
    setDay(LONG_AGO);
    const { family, admin } = await createFamily(ctx);
    const manager = await addMember(ctx, family, { displayName: 'Мария' });
    const giver = await addMember(ctx, family, { displayName: 'Борис' });
    const extra = await addMember(ctx, family, { displayName: 'Вера' });
    const child = await createChildProfile(ctx, family, manager, 'Маша');
    const by = { family, profileId: child.profileId };
    const wish = () => createWish(ctx, by);
    const wishes = {
      held: await wish(),
      managed: await wish(),
      byGuest: await wish(),
      free: await wish(),
      loose: await wish(),
    };
    const { held, managed, byGuest, free } = wishes;
    const dated = await createDatedList(ctx, {
      ...by,
      title: 'Прежнее',
      wishes: [held, managed, byGuest, free],
      recipients: [giver],
      link: true,
      archiveOn: ARCHIVE_DAY,
    });
    const link = dated.link!;
    const later = await createEvent(ctx, { ...by, date: LATER, yearly: false });
    const own = await createReservation(ctx, { wish: held, reserver: giver });
    await createReservation(ctx, { wish: managed, reserver: manager });
    const guest = await createGuestReservation(ctx, { wish: byGuest, link, guestName: 'Зоя' });
    setDay(DAY_BEFORE);
    const cookies = {
      admin: await sessionCookie(ctx, admin),
      manager: await sessionCookie(ctx, manager),
      giver: await sessionCookie(ctx, giver),
    };

    return {
      family,
      manager,
      giver,
      extra,
      child,
      by,
      wishes,
      list: dated.list,
      event: dated.event!,
      later,
      link,
      own,
      guest,
      cookies,
      as: { profileId: child.profileId },
    };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  function byManager(s: Setup, method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) {
    return send(ctx, method, url, payload, { cookie: s.cookies.manager, ...s.as });
  }

  // Операции — в первом приложении.
  const RUN = {
    'L-4 — название': (s) =>
      byManager(s, 'PUT', `/api/wishlists/${s.list.id}`, { title: 'Новое', eventId: s.event.id }),
    'L-4 — событие позже': (s) =>
      byManager(s, 'PUT', `/api/wishlists/${s.list.id}`, {
        title: 'Прежнее',
        eventId: s.later.id,
      }),
    'L-7': (s) => addWishes(ctx, s.cookies.manager, s.list.id, [s.wishes.loose.id], s.as),
    'L-8': (s) => excludeWish(ctx, s.cookies.manager, s.list.id, s.wishes.held.id, s.as),
    'L-12': (s) => openTo(ctx, s.cookies.manager, s.list.id, [s.extra.profileId], s.as),
    'L-14': (s) => byManager(s, 'POST', `/api/wishlists/${s.list.id}/link`),
    'EV-4 — дата позже': (s) =>
      byManager(s, 'PUT', `/api/events/${s.event.id}`, {
        type: 'custom',
        title: 'Перенесён',
        date: LATER,
        yearly: false,
      }),
    'EV-5': (s) => byManager(s, 'DELETE', `/api/events/${s.event.id}`),
    'RS-1': (s) => reserve(ctx, s.wishes.free.id, { cookie: s.cookies.giver }),
    'G-3': (s) => guestReserve(ctx, { wishId: s.wishes.free.id }, { token: s.link.token }),
    'RS-3': (s) => cancelReservation(ctx, s.own.id, { cookie: s.cookies.giver }),
    'G-5': (s) => cancelGuestReservation(ctx, { token: s.guest.token }),
    'L-5': (s) => deleteWishlist(ctx, s.cookies.manager, s.list.id, s.as),
    'L-13': (s) => closeTo(ctx, s.cookies.manager, s.list.id, s.giver.profileId, s.as),
    'L-15': (s) => byManager(s, 'DELETE', `/api/wishlists/${s.list.id}/link`),
    'W-5': (s) => deleteWish(ctx, s.cookies.manager, s.wishes.held.id, s.as),
    'E-12': (s) => removeMember(ctx, s.extra.profileId, { cookie: s.cookies.admin }),
    'CH-4': (s) =>
      send(
        ctx,
        'PUT',
        `/api/family/children/${s.child.profileId}/manager`,
        { managerProfileId: s.extra.profileId },
        { cookie: s.cookies.admin },
      ),
    'CH-5': (s) =>
      send(ctx, 'DELETE', `/api/family/children/${s.child.profileId}`, undefined, {
        cookie: s.cookies.admin,
      }),
  } satisfies Record<string, (s: Setup) => Promise<TestResponse>>;

  type Name = keyof typeof RUN;

  const states = async ({ wishes }: Setup) => ({
    held: await giftState(ctx, wishes.held.id),
    managed: await giftState(ctx, wishes.managed.id),
    byGuest: await giftState(ctx, wishes.byGuest.id),
    free: await giftState(ctx, wishes.free.id),
  });
  // Все три брони видимы дарящим со сроком: без вмешательства переводятся все.
  const GIFTED = { held: 'gifted', managed: 'gifted', byGuest: 'gifted', free: 'none' };
  const ACTIVE = { held: 'active', managed: 'active', byGuest: 'active', free: 'none' };

  function startVisit(s: Setup): Promise<TestResponse> {
    return transition.start(visitWith(other, s.cookies.giver));
  }

  // Операция прочитала сессию накануне и открыла транзакцию; первый запрос в ней ещё не выполнен.
  async function pausedAtStart(s: Setup, name: Name): Promise<Promise<TestResponse>[]> {
    const gate = race.pause('first-query', ANY_QUERY);
    const pending = race.start(RUN[name](s));
    const first = await Promise.race([
      gate.paused.then(() => 'paused'),
      pending.then(({ statusCode }) => `завершилась: ${statusCode}`),
    ]);
    expect(first, `${name}: операция открыла транзакцию`).toBe('paused');
    // В массиве: `await` не должен дождаться самого запроса.
    return [pending];
  }

  type After = (s: Setup) => Promise<void>;
  // Последнее — ждёт ли второй запрос первого; по умолчанию ждёт.
  type Wait = 'waiting' | 'settled';
  type Case = [Name, number, After, Wait?];
  const withWait = (cases: Case[]) =>
    cases.map(([name, status, after, wait = 'waiting']) => [name, status, after, wait] as const);

  const isArchived: After = async (s) => {
    expect(await listRow(ctx, s.list.id)).toMatchObject({
      status: 'archived',
      title: 'Прежнее',
      eventId: null,
      archiveOn: ARCHIVE_DAY,
    });
    expect((await linksOf(ctx, s.list.id)).every(({ revokedAt }) => revokedAt !== null)).toBe(true);
  };
  // Архив остался, каким его оставил переход: ни состава, ни доступов, ни ссылок операция не добавила.
  const untouched: After = async (s) => {
    await isArchived(s);
    const { held, managed, byGuest, free } = s.wishes;
    expect(await wishIdsOf(ctx, s.list.id)).toEqual([held.id, managed.id, byGuest.id, free.id]);
    const shares = await ctx.db
      .select()
      .from(wishlistShare)
      .where(eq(wishlistShare.wishlistId, s.list.id));
    expect(shares.map(({ recipientProfileId }) => recipientProfileId)).toEqual([s.giver.profileId]);
    expect(await linksOf(ctx, s.list.id)).toHaveLength(1);
    expect(await states(s)).toEqual(GIFTED);
  };
  const deletedList: After = async (s) => {
    expect(await statusOf(ctx, s.list.id)).toBeUndefined();
  };

  describe('переход раньше: операция ждёт его COMMIT', () => {
    const CASES: Case[] = [
      ['L-4 — название', 409, untouched],
      ['L-4 — событие позже', 409, untouched],
      ['L-7', 409, untouched],
      ['L-8', 409, untouched],
      ['L-12', 409, untouched],
      ['L-14', 409, untouched],
      ['EV-4 — дата позже', 200, untouched],
      ['EV-5', 204, untouched],
      ['RS-1', 404, untouched],
      ['G-3', 404, untouched],
      [
        'RS-3',
        204,
        async (s) => {
          await isArchived(s);
          expect(await states(s)).toEqual({ ...GIFTED, held: 'none' });
        },
      ],
      [
        'G-5',
        204,
        async (s) => {
          await isArchived(s);
          expect(await states(s)).toEqual({ ...GIFTED, byGuest: 'none' });
        },
      ],
      [
        'L-5',
        204,
        async (s) => {
          await deletedList(s);
          expect(await states(s)).toEqual(GIFTED);
        },
      ],
      // L-13 берёт профиль владельца FOR KEY SHARE и перехода не ждёт (R-5).
      [
        'L-13',
        204,
        async (s) => {
          await isArchived(s);
          expect(await states(s)).toEqual(GIFTED);
        },
        'settled',
      ],
      ['L-15', 204, untouched],
      [
        'W-5',
        204,
        async (s) => {
          await isArchived(s);
          expect(await states(s)).toEqual(GIFTED);
        },
      ],
      ['E-12', 204, untouched],
      ['CH-4', 200, untouched],
      ['CH-5', 204, deletedList],
    ];

    it.each(withWait(CASES))(
      'F9 T023 R-5, FR-004: %s после перехода → %i, взаимной блокировки нет',
      async (name, status, after, expected) => {
        const s = await setup();
        const [pending] = await pausedAtStart(s, name);

        setDay(ARCHIVE_DAY);
        const { pending: visiting } = await transition.pausedAtCommit(TRANSITION, () =>
          visitWith(other, s.cookies.giver),
        );
        race.resume();
        expect(await race.waitersOrSettled(1, pending!)).toBe(expected);
        transition.resume();

        const [response, visited] = await Promise.all([pending!, visiting]);
        transition.expectStatuses([visited], [200]);
        race.expectStatuses([response], [status]);
        if (status === 409) expectEnvelope(response, 409, 'WISHLIST_ARCHIVED');
        if (status === 404) expectEnvelope(response, 404, 'NOT_FOUND');
        await after(s);
      },
      TIMEOUT,
    );
  });

  describe('операция раньше: переход ждёт её COMMIT и видит новое состояние', () => {
    const postponed =
      (countFrom: string): After =>
      async (s) => {
        expect(await listRow(ctx, s.list.id)).toMatchObject({
          status: 'active',
          countFrom,
          archiveOn: LATER_ARCHIVE,
        });
        expect(await states(s)).toEqual(ACTIVE);
        expect((await linksOf(ctx, s.list.id))[0]?.revokedAt).toBeNull();
      };
    const gifts =
      (changes: Partial<typeof GIFTED>): After =>
      async (s) => {
        await isArchived(s);
        expect(await states(s)).toEqual({ ...GIFTED, ...changes });
      };

    const CASES: Case[] = [
      [
        'L-4 — название',
        200,
        async (s) => {
          expect(await listRow(ctx, s.list.id)).toMatchObject({
            status: 'archived',
            title: 'Новое',
          });
          expect(await states(s)).toEqual(GIFTED);
        },
      ],
      ['L-4 — событие позже', 200, postponed(DAY_BEFORE)],
      [
        'L-7',
        204,
        async (s) => {
          await isArchived(s);
          expect(await wishIdsOf(ctx, s.list.id)).toContain(s.wishes.loose.id);
          expect(await states(s)).toEqual(GIFTED);
        },
      ],
      // Желание исключено до архива: дарящему его вишлист больше не показывает (FR-012).
      ['L-8', 204, gifts({ held: 'active' })],
      ['L-12', 204, gifts({})],
      [
        'L-14',
        201,
        async (s) => {
          await isArchived(s);
          expect(await linksOf(ctx, s.list.id)).toHaveLength(2);
          expect(await states(s)).toEqual(GIFTED);
        },
      ],
      ['EV-4 — дата позже', 200, postponed(DAY_BEFORE)],
      [
        'EV-5',
        204,
        async (s) => {
          expect(await listRow(ctx, s.list.id)).toMatchObject({ status: 'active', eventId: null });
          expect(await states(s)).toEqual(ACTIVE);
        },
      ],
      ['RS-1', 204, gifts({ free: 'gifted' })],
      ['G-3', 204, gifts({ free: 'gifted' })],
      ['RS-3', 204, gifts({ held: 'none' })],
      ['G-5', 204, gifts({ byGuest: 'none' })],
      [
        'L-5',
        204,
        async (s) => {
          await deletedList(s);
          expect(await states(s)).toEqual(ACTIVE);
        },
      ],
      // Отзыв ещё не зафиксирован, переход его не ждёт: доступ на день архива был.
      ['L-13', 204, gifts({}), 'settled'],
      ['L-15', 204, gifts({})],
      ['W-5', 204, gifts({ held: 'active' })],
      ['E-12', 204, gifts({})],
      // Управляющий сменился до архива: прежнему вишлист ребёнка не виден.
      ['CH-4', 200, gifts({ managed: 'active' })],
      ['CH-5', 204, deletedList],
    ];

    it.each(withWait(CASES))(
      'F9 T023 R-5, FR-004, SC-004: %s до перехода → %i, взаимной блокировки нет',
      async (name, status, after, expected) => {
        const s = await setup();
        const { pending } = await race.pausedAtCommit(ANY_QUERY, () => RUN[name](s));

        setDay(ARCHIVE_DAY);
        const visiting = startVisit(s);
        expect(await transition.waitersOrSettled(1, visiting)).toBe(expected);
        race.resume();

        const [response, visited] = await Promise.all([pending, visiting]);
        transition.expectStatuses([visited], [200]);
        race.expectStatuses([response], [status]);
        await after(s);
      },
      TIMEOUT,
    );
  });

  describe('полночь UTC−12 между хуком и блокировкой (S-2, R-6)', () => {
    const REFUSED = [
      ['L-4 — название', 409, 'WISHLIST_ARCHIVED'],
      ['L-4 — событие позже', 409, 'WISHLIST_ARCHIVED'],
      ['L-7', 409, 'WISHLIST_ARCHIVED'],
      ['L-8', 409, 'WISHLIST_ARCHIVED'],
      ['L-12', 409, 'WISHLIST_ARCHIVED'],
      ['L-14', 409, 'WISHLIST_ARCHIVED'],
      ['EV-4 — дата позже', 409, 'WISHLIST_ARCHIVED'],
      ['RS-1', 404, 'NOT_FOUND'],
      ['G-3', 404, 'NOT_FOUND'],
    ] as const satisfies readonly (readonly [Name, number, string])[];

    it.each(REFUSED)(
      'F9 T023 S-2, FR-004, SC-004: %s — перехода ещё не было, день архива наступил → %i %s, БД без изменений',
      async (name, status, code) => {
        const s = await setup();
        const before = await dbSnapshot(ctx.db);
        const [pending] = await pausedAtStart(s, name);

        setDay(ARCHIVE_DAY);
        race.resume();

        expectEnvelope(await pending!, status, code);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect(await statusOf(ctx, s.list.id)).toBe('active');
      },
      TIMEOUT,
    );

    it.each(['L-5', 'L-13', 'L-15', 'W-5', 'EV-5'] as const)(
      'F9 T023 R-6: %s «сегодня» не проверяет → 204',
      async (name) => {
        const s = await setup();
        const [pending] = await pausedAtStart(s, name);

        setDay(ARCHIVE_DAY);
        race.resume();

        race.expectStatuses([await pending!], [204]);
      },
      TIMEOUT,
    );

    // Запрос к вишлисту и событию, которые в архив не уходят; «сегодня» — после блокировки.
    async function afterMidnight(
      s: Setup,
      run: () => Promise<TestResponse>,
    ): Promise<TestResponse> {
      setDay(DAY_BEFORE);
      const gate = race.pause('first-query', ANY_QUERY);
      const pending = race.start(run());
      await Promise.race([
        gate.paused,
        pending.then(({ body }) => Promise.reject(new Error(`Транзакции не было: ${body}`))),
      ]);
      setDay(ARCHIVE_DAY);
      gate.release();
      const response = await pending;
      gate.restore();
      return response;
    }

    it(
      'F9 T023 R-6, FR-003: L-2, L-4, EV-4 — count_from, L-7 — added_on: дата после блокировки, а не прихода запроса',
      async () => {
        const s = await setup();
        const dateless = await createWishlist(ctx, { ...s.by, countFrom: LONG_AGO });
        const second = await createWishlist(ctx, {
          ...s.by,
          eventId: s.later.id,
          countFrom: LONG_AGO,
        });
        const title = 'Новый';

        const created = await afterMidnight(s, () =>
          byManager(s, 'POST', '/api/wishlists', { title, eventId: s.later.id }),
        );
        expect(created.statusCode, created.body).toBe(201);
        const bound = await afterMidnight(s, () =>
          byManager(s, 'PUT', `/api/wishlists/${dateless.id}`, { title, eventId: s.later.id }),
        );
        expect(bound.statusCode, bound.body).toBe(200);
        const added = await afterMidnight(s, () =>
          addWishes(ctx, s.cookies.manager, dateless.id, [s.wishes.loose.id], s.as),
        );
        expect(added.statusCode, added.body).toBe(204);
        for (const id of [created.json<{ id: string }>().id, dateless.id]) {
          expect(await listRow(ctx, id)).toMatchObject({ countFrom: ARCHIVE_DAY });
        }
        const [item] = await ctx.db
          .select()
          .from(wishlistItem)
          .where(eq(wishlistItem.wishlistId, dateless.id));
        expect(item).toMatchObject({ addedOn: ARCHIVE_DAY });

        const moved = await afterMidnight(s, () =>
          byManager(s, 'PUT', `/api/events/${s.later.id}`, {
            type: 'custom',
            title,
            date: '2027-07-01',
            yearly: false,
          }),
        );
        expect(moved.statusCode, moved.body).toBe(200);
        expect(await listRow(ctx, second.id)).toMatchObject({
          countFrom: ARCHIVE_DAY,
          archiveOn: '2027-07-08',
        });
      },
      TIMEOUT,
    );

    it(
      'F9 T023 R-6, «Порядок отказов»: EV-4 — вишлист события просрочен и дата недопустима → 400 с полем date раньше 409; БД без изменений',
      async () => {
        const s = await setup();
        const before = await dbSnapshot(ctx.db);

        const response = await afterMidnight(s, () =>
          byManager(s, 'PUT', `/api/events/${s.event.id}`, {
            type: 'custom',
            title: 'Перенесён',
            date: LONG_AGO,
            yearly: false,
          }),
        );

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(response.json<ErrorEnvelope>().error.fields?.map(({ path }) => path)).toEqual([
          'date',
        ]);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect(await statusOf(ctx, s.list.id)).toBe('active');
      },
      TIMEOUT,
    );

    it(
      'F9 T023 R-6, D-16: разовая дата «сегодня» прихода запроса после полуночи уже прошла — EV-2, EV-4, L-2 и L-4 с newEvent → 400, событий не прибавилось',
      async () => {
        const s = await setup();
        const event = { type: 'custom', title: 'Сегодня', date: DAY_BEFORE, yearly: false };
        const plain = await createWishlist(ctx, s.by);
        const count = async () => (await ctx.db.select().from(eventTable)).length;
        const before = await count();

        for (const run of [
          () => byManager(s, 'POST', '/api/events', event),
          () => byManager(s, 'PUT', `/api/events/${s.later.id}`, event),
          () => byManager(s, 'POST', '/api/wishlists', { title: 'Новый', newEvent: event }),
          () =>
            byManager(s, 'PUT', `/api/wishlists/${plain.id}`, { title: 'Новый', newEvent: event }),
        ]) {
          expectEnvelope(await afterMidnight(s, run), 400, 'VALIDATION_ERROR');
        }
        expect(await count()).toBe(before);
      },
      TIMEOUT,
    );
  });

  describe('два изменения и два перехода', () => {
    const DATE = '2027-07-01';
    const DAY = '2027-07-08';

    async function rebind() {
      const s = await setup();
      const plain = await createWishlist(ctx, { ...s.by, countFrom: LONG_AGO });
      const bind = (app: TestApp) =>
        send(
          app,
          'PUT',
          `/api/wishlists/${plain.id}`,
          { title: 'Привязан', eventId: s.later.id },
          { cookie: s.cookies.manager, ...s.as },
        );
      const move = (app: TestApp) =>
        send(
          app,
          'PUT',
          `/api/events/${s.later.id}`,
          { type: 'custom', title: 'Перенесён', date: DATE, yearly: false },
          { cookie: s.cookies.manager, ...s.as },
        );

      return { plain, bind, move };
    }

    it.each([
      ['L-4 раньше EV-4', true],
      ['EV-4 раньше L-4', false],
    ] as const)(
      'F9 T023 R-5: %s — archive_on привязанного вишлиста посчитан по новой дате события',
      async (_order, bindFirst) => {
        const { plain, bind, move } = await rebind();
        const [first, second] = bindFirst ? [bind, move] : [move, bind];

        const { pending } = await race.pausedAtCommit(ANY_QUERY, () => first(ctx));
        const next = transition.start(second(other));
        expect(await transition.waitersOrSettled(1, next)).toBe('waiting');
        race.resume();

        const responses = await Promise.all([pending, next]);
        transition.expectStatuses([], []);
        race.expectStatuses(responses, [200, 200]);
        expect(await listRow(ctx, plain.id)).toMatchObject({
          countFrom: DAY_BEFORE,
          archiveOn: DAY,
          status: 'active',
        });
      },
      TIMEOUT,
    );

    it(
      'F9 T023 R-5, FR-004: два процесса, один переход — второй ждёт строку семьи, просроченных не находит; итог один',
      async () => {
        const s = await setup();
        setDay(ARCHIVE_DAY);

        const { pending } = await race.pausedAtCommit(TRANSITION, () =>
          visitWith(ctx, s.cookies.giver),
        );
        const second = startVisit(s);
        expect(await transition.waitersOrSettled(1, second)).toBe('waiting');
        race.resume();

        const responses = await Promise.all([pending, second]);
        transition.expectStatuses([], []);
        race.expectStatuses(responses, [200, 200]);
        await untouched(s);
      },
      TIMEOUT,
    );

    it(
      'F9 T023 R-5, FR-020: L-7 при незавершённой «Не подарил(а)» — 409 без ожидания; после неё — 204',
      async () => {
        const s = await setup();
        const { loose } = s.wishes;
        const gift = await createReservation(ctx, {
          wish: loose,
          reserver: s.giver,
          status: 'gifted',
        });
        const list = await createWishlist(ctx, s.by);
        const add = () => addWishes(other, s.cookies.manager, list.id, [loose.id], s.as);

        const { pending } = await race.pausedAtCommit(ANY_QUERY, () =>
          cancelReservation(ctx, gift.id, { cookie: s.cookies.giver }),
        );
        const early = transition.start(add());
        // Ожидание брони выдало бы владельцу чужое действие (N-PRV-02).
        expect(await transition.waitersOrSettled(1, early)).toBe('settled');
        expectEnvelope(await early, 409, 'WISH_GIFTED');
        race.resume();
        race.expectStatuses([await pending], [204]);

        expect((await add()).statusCode).toBe(204);
        expect(await reservationOf(ctx, loose.id)).toBeUndefined();
        expect(await wishIdsOf(ctx, list.id)).toEqual([loose.id]);
      },
      TIMEOUT,
    );
  });

  it(
    'F9 T023 S-2, FR-015: created_at ссылки L-14 — время после ожидания владельца, а не начала транзакции',
    async () => {
      const s = await setup();
      vi.useRealTimers();
      const cookie = await sessionCookie(ctx, s.manager);
      const list = await createWishlist(ctx, s.by);
      await race.hold('SELECT id FROM profile WHERE id = $1 FOR UPDATE', [s.child.profileId]);

      const pending = race.start(
        send(ctx, 'POST', `/api/wishlists/${list.id}/link`, undefined, { cookie, ...s.as }),
      );
      expect(await race.waitersOrSettled(1, pending)).toBe('waiting');
      const { rows } = await ctx.db.$client.query<{ now: Date }>('SELECT clock_timestamp() AS now');
      await race.releaseHolder();

      race.expectStatuses([await pending], [201]);
      const [link] = await linksOf(ctx, list.id);
      expect(link!.createdAt.getTime()).toBeGreaterThanOrEqual(rows[0]!.now.getTime());
    },
    TIMEOUT,
  );

  it(
    'F9 T023 R-5, SC-004: первые запросы дня архива — все операции сразу в двух процессах — без взаимных блокировок и ошибок; вишлист в архиве или удалён',
    async () => {
      for (let round = 0; round < 3; round += 1) {
        await resetDb(ctx.db);
        const s = await setup();
        setDay(ARCHIVE_DAY);
        const names = (Object.keys(RUN) as Name[]).filter(
          // CH-5 удаляет владельца, L-5 — вишлист: в последнем круге.
          (name) => round === 2 || (name !== 'CH-5' && name !== 'L-5'),
        );

        const responses = await Promise.all(
          names.flatMap((name) => [race.start(RUN[name](s)), startVisit(s)]),
        );

        // Итоги зависят от порядка; допустимы успех и отказ по состоянию.
        const allowed = new Set([200, 201, 204, 404, 409]);
        expect(
          responses.map(({ statusCode }) => statusCode).filter((c) => !allowed.has(c)),
        ).toEqual([]);
        race.expectStatuses([], []);
        transition.expectStatuses([], []);
        const status = await statusOf(ctx, s.list.id);
        expect(round === 2 ? ['archived', undefined] : ['archived']).toContain(status);
      }
    },
    TIMEOUT * 2,
  );
});
