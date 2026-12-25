import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createEvent,
  createFamily,
  createGuestReservation,
  createReservation,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestChildProfile,
  type TestEvent,
  type TestFamily,
  type TestReservation,
  type TestShareLink,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import { send } from '../../test/family-requests.js';
import { cancelGuestReservation, guestReserve } from '../../test/guest-reservation-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { createRace } from '../../test/race.js';
import { cancelReservation, reserve } from '../../test/reservation-requests.js';

// F9 T009: блокировки, на которых стоит переход в архив (specs/011-gift-history/research.md, R-5,
// «Правила»; находка S-9; FR-004, FR-005). Самого перехода здесь нет: его место занимает отдельное
// соединение с теми же блокировками — строка профиля владельца FOR NO KEY UPDATE и метка броней
// семьи `pg_advisory_xact_lock(0xf09, hashtext(family_id))` (R-4, шаги 2 и 3). Гонки с переходом —
// `race.test.ts`. Данные вымышленные (C14).

const RESERVATION_MARK = 0xf09;
const HOLD_OWNER = 'SELECT id FROM profile WHERE id = $1 FOR NO KEY UPDATE';
const HOLD_MARK = 'SELECT pg_advisory_xact_lock($1::int, hashtext($2::text))';
const HOLD_MARK_SHARED = 'SELECT pg_advisory_xact_lock_shared($1::int, hashtext($2::text))';

// Предел ожидания — 5 с (R-5). Нижняя граница — чуть меньше: округление таймера.
const LIMIT_MIN_MS = 4_500;
const LIMIT_MAX_MS = 9_000;
const TEST_TIMEOUT = 25_000;

type Setup = {
  family: TestFamily;
  child: TestChildProfile;
  manager: TestUser;
  other: TestUser;
  list: TestWishlist;
  event: TestEvent;
  otherEvent: TestEvent;
  link: TestShareLink;
  // `free` — для RS-1, `guestFree` — для G-3.
  wishes: { free: TestWish; guestFree: TestWish };
  own: TestReservation;
  guest: { reservation: TestReservation; token: string };
  cookies: { manager: string; giver: string };
};

type Operation = { name: string; status: number; run: (s: Setup) => Promise<TestResponse> };

describe('F9 T009 блокировки изменений и броней (R-5)', () => {
  let ctx: TestApp;
  const race = createRace(() => ctx);
  const extra: pg.Client[] = [];

  beforeAll(async () => {
    ctx = await createTestApp(race.appOptions);
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(async () => {
    await race.cleanup();
    await Promise.all(extra.splice(0).map((client) => client.end()));
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Владелец — ребёнок: видна и сверка управляющего. Дарящий — получатель.
  async function setup(): Promise<Setup> {
    const { family } = await createFamily(ctx);
    const manager = await addMember(ctx, family);
    const other = await addMember(ctx, family);
    const giver = await addMember(ctx, family);
    const child = await createChildProfile(ctx, family, manager);
    const owner = { family, profileId: child.profileId };
    // Далёкая дата: в архив вишлист не уходит.
    const event = await createEvent(ctx, { ...owner, date: '2090-06-15', yearly: false });
    const otherEvent = await createEvent(ctx, { ...owner, date: '2090-07-15', yearly: false });
    const list = await createWishlist(ctx, { ...owner, eventId: event.id });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: giver.profileId });
    const link = await createShareLink(ctx, { family, wishlistId: list.id });
    const add = async () => {
      const wish = await createWish(ctx, owner);
      await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
      return wish;
    };

    return {
      family,
      child,
      manager,
      other,
      list,
      event,
      otherEvent,
      link,
      wishes: { free: await add(), guestFree: await add() },
      own: await createReservation(ctx, { wish: await add(), reserver: giver }),
      guest: await createGuestReservation(ctx, { wish: await add(), link, guestName: 'Зоя' }),
      cookies: {
        manager: await sessionCookie(ctx, manager),
        giver: await sessionCookie(ctx, giver),
      },
    };
  }

  const byManager = (s: Setup, method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) =>
    send(ctx, method, url, payload, { cookie: s.cookies.manager, profileId: s.child.profileId });
  const EVENT = { type: 'custom', title: 'Новоселье', date: '2091-01-01', yearly: false };

  const L2 = {
    name: 'L-2',
    status: 201,
    run: (s: Setup) =>
      byManager(s, 'POST', '/api/wishlists', { title: 'Новый', eventId: s.event.id }),
  };
  const L4 = {
    name: 'L-4',
    status: 200,
    run: (s: Setup) =>
      byManager(s, 'PUT', `/api/wishlists/${s.list.id}`, {
        title: 'Другое название',
        eventId: s.otherEvent.id,
      }),
  };
  const L14 = {
    name: 'L-14',
    status: 201,
    run: (s: Setup) => byManager(s, 'POST', `/api/wishlists/${s.list.id}/link`),
  };
  const L15 = {
    name: 'L-15',
    status: 204,
    run: (s: Setup) => byManager(s, 'DELETE', `/api/wishlists/${s.list.id}/link`),
  };
  const EV2 = {
    name: 'EV-2',
    status: 201,
    run: (s: Setup) => byManager(s, 'POST', '/api/events', EVENT),
  };
  const EV4 = {
    name: 'EV-4',
    status: 200,
    run: (s: Setup) => byManager(s, 'PUT', `/api/events/${s.event.id}`, EVENT),
  };
  const EV5 = {
    name: 'EV-5',
    status: 204,
    run: (s: Setup) => byManager(s, 'DELETE', `/api/events/${s.event.id}`),
  };

  // Сила блокировки строки владельца — таблица R-5.
  const OWNER_OPERATIONS: readonly (Operation & { shared: boolean })[] = [
    { ...L2, shared: false },
    { ...L4, shared: false },
    { ...EV2, shared: false },
    { ...EV4, shared: false },
    { ...EV5, shared: false },
    { ...L14, shared: true },
    { ...L15, shared: true },
  ];

  const RESERVATION_OPERATIONS: readonly Operation[] = [
    {
      name: 'RS-1',
      status: 204,
      run: (s) => reserve(ctx, s.wishes.free.id, { cookie: s.cookies.giver }),
    },
    {
      name: 'RS-3',
      status: 204,
      run: (s) => cancelReservation(ctx, s.own.id, { cookie: s.cookies.giver }),
    },
    {
      name: 'G-3',
      status: 204,
      run: (s) => guestReserve(ctx, { wishId: s.wishes.guestFree.id }, s.link),
    },
    {
      name: 'G-5',
      status: 204,
      run: (s) => cancelGuestReservation(ctx, { token: s.guest.token }),
    },
  ];

  /** Запрос отдельного соединения вне транзакций теста: `null` — выполнен, иначе код ошибки. */
  async function probe(query: string, values: unknown[]): Promise<string | null> {
    let client = extra[0];
    if (!client) {
      client = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
      await client.connect();
      extra.push(client);
    }
    try {
      await client.query(query, values);
      return null;
    } catch (error) {
      return (error as { code?: string }).code ?? 'без кода';
    }
  }

  // 55P03 — строку держит другая транзакция.
  const rowLock = (
    table: 'profile' | 'wishlist' | 'event' | 'wish',
    id: string,
    strength: string,
  ) => probe(`SELECT id FROM ${table} WHERE id = $1 FOR ${strength} NOWAIT`, [id]);

  async function changedTables(before: Awaited<ReturnType<typeof dbSnapshot>>): Promise<string[]> {
    const after = await dbSnapshot(ctx.db);
    return Object.keys(after).filter(
      (table) => JSON.stringify(after[table]) !== JSON.stringify(before[table]),
    );
  }

  // Ответы всех операций, запущенных разом, либо `undefined`, если они не уложились в предел.
  async function settleWithinLimit(
    pending: Promise<TestResponse>[],
  ): Promise<{ statuses: number[]; elapsedMs: number } | undefined> {
    const started = performance.now();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), LIMIT_MAX_MS);
    });
    const responses = await Promise.race([Promise.all(pending), timeout]);
    clearTimeout(timer);
    if (!responses) return undefined;

    return {
      statuses: responses.map(({ statusCode }) => statusCode),
      elapsedMs: performance.now() - started,
    };
  }

  describe('строка профиля владельца', () => {
    it.each(OWNER_OPERATIONS)(
      'F9 T009 R-5: $name первым ждёт строку владельца — вишлист и событие не заблокированы; отпущена — $status',
      async ({ run, status }) => {
        const s = await setup();
        await race.hold(HOLD_OWNER, [s.child.profileId]);

        const pending = race.start(run(s));

        expect(await race.waitersOrSettled(1, pending)).toBe('waiting');
        expect(await rowLock('wishlist', s.list.id, 'UPDATE')).toBeNull();
        expect(await rowLock('event', s.event.id, 'UPDATE')).toBeNull();
        expect(await rowLock('event', s.otherEvent.id, 'UPDATE')).toBeNull();
        await race.releaseHolder();
        race.expectStatuses([await pending], [status]);
      },
      TEST_TIMEOUT,
    );

    it.each(OWNER_OPERATIONS)(
      'F9 T009 R-5: $name держит строку владельца до COMMIT; разделяемо — $shared',
      async ({ run, status, shared }) => {
        const s = await setup();

        const { pending } = await race.pausedAtCommit(/"(wishlist|event|share_link)"/, () =>
          run(s),
        );

        // Переход берёт FOR NO KEY UPDATE: ждёт каждую из операций.
        expect(await rowLock('profile', s.child.profileId, 'NO KEY UPDATE')).toBe('55P03');
        expect(await rowLock('profile', s.child.profileId, 'SHARE')).toBe(shared ? null : '55P03');
        race.resume();
        race.expectStatuses([await pending], [status]);
      },
      TEST_TIMEOUT,
    );

    it.each(OWNER_OPERATIONS)(
      'F9 T009 R-5, S-9, P-24: управляющий сменился, пока $name ждал, — 404, данные прежние',
      async ({ run }) => {
        const s = await setup();
        const before = await dbSnapshot(ctx.db);
        const holder = await race.hold(HOLD_OWNER, [s.child.profileId]);

        const pending = race.start(run(s));
        expect(await race.waitersOrSettled(1, pending)).toBe('waiting');
        await holder.query('UPDATE profile SET managed_by_profile_id = $1 WHERE id = $2', [
          s.other.profileId,
          s.child.profileId,
        ]);
        await holder.query('COMMIT');

        expectEnvelope(await pending, 404, 'NOT_FOUND');
        // Меняет профиль только сам тест.
        expect(await changedTables(before)).toEqual(['profile']);
      },
      TEST_TIMEOUT,
    );

    // Все операции — разом на одной строке: предел у каждой свой, прогон — один раз 5 с.
    it(
      'F9 T009 R-5, S-9, P-23: L-2, L-4, L-14, L-15, EV-2, EV-4, EV-5 ждут владельца не дольше 5 с — 500, данные прежние',
      async () => {
        const s = await setup();
        const before = await dbSnapshot(ctx.db);
        await race.hold(HOLD_OWNER, [s.child.profileId]);

        const pending = OWNER_OPERATIONS.map(({ run }) => race.start(run(s)));
        const settled = await settleWithinLimit(pending);

        expect(settled?.statuses).toEqual(OWNER_OPERATIONS.map(() => 500));
        expect(settled?.elapsedMs).toBeGreaterThan(LIMIT_MIN_MS);
        await race.releaseHolder();
        expect(await changedTables(before)).toEqual([]);
      },
      TEST_TIMEOUT,
    );
  });

  describe('метка броней семьи', () => {
    it.each(RESERVATION_OPERATIONS)(
      'F9 T009 R-5: $name первым ждёт метку семьи — желание не заблокировано; отпущена — $status',
      async ({ run, status }) => {
        const s = await setup();
        await race.hold(HOLD_MARK, [RESERVATION_MARK, s.family.id]);

        const pending = race.start(run(s));

        expect(await race.waitersOrSettled(1, pending)).toBe('waiting');
        for (const wish of Object.values(s.wishes)) {
          expect(await rowLock('wish', wish.id, 'UPDATE')).toBeNull();
        }
        await race.releaseHolder();
        race.expectStatuses([await pending], [status]);
      },
      TEST_TIMEOUT,
    );

    it.each(RESERVATION_OPERATIONS)(
      'F9 T009 R-5: $name держит метку до COMMIT разделяемо — переход ждёт, другая бронь нет',
      async ({ run, status }) => {
        const s = await setup();

        const { pending } = await race.pausedAtCommit(/"reservation"/, () => run(s));

        // Отдельное соединение берёт метку без ожидания: true — свободна.
        const tryMark = async (shared: '' | '_shared') => {
          const { rows } = await ctx.db.$client.query<{ taken: boolean }>(
            `SELECT pg_try_advisory_xact_lock${shared}($1::int, hashtext($2::text)) AS taken`,
            [RESERVATION_MARK, s.family.id],
          );
          return rows[0]?.taken;
        };
        expect(await tryMark('')).toBe(false);
        expect(await tryMark('_shared')).toBe(true);
        race.resume();
        race.expectStatuses([await pending], [status]);
      },
      TEST_TIMEOUT,
    );

    it.each([
      ['чужая семья держит свою метку', HOLD_MARK, true],
      ['своя семья держит метку разделяемо', HOLD_MARK_SHARED, false],
    ])(
      'F9 T009 R-5: %s — RS-1, RS-3, G-3, G-5 не ждут',
      async (_label, query, foreign) => {
        const s = await setup();
        const familyId = foreign ? (await createFamily(ctx)).family.id : s.family.id;
        await race.hold(query, [RESERVATION_MARK, familyId]);

        for (const { name, run, status } of RESERVATION_OPERATIONS) {
          const pending = race.start(run(s));
          expect(await race.waitersOrSettled(1, pending), name).toBe('settled');
          race.expectStatuses([await pending], [status]);
        }
      },
      TEST_TIMEOUT,
    );

    it(
      'F9 T009 R-5, P-23: RS-1, RS-3, G-3, G-5 ждут метку не дольше 5 с — 500, брони прежние',
      async () => {
        const s = await setup();
        const before = await dbSnapshot(ctx.db);
        await race.hold(HOLD_MARK, [RESERVATION_MARK, s.family.id]);

        const pending = RESERVATION_OPERATIONS.map(({ run }) => race.start(run(s)));
        const settled = await settleWithinLimit(pending);

        expect(settled?.statuses).toEqual(RESERVATION_OPERATIONS.map(() => 500));
        expect(settled?.elapsedMs).toBeGreaterThan(LIMIT_MIN_MS);
        await race.releaseHolder();
        expect(await changedTables(before)).toEqual([]);
      },
      TEST_TIMEOUT,
    );
  });
});
