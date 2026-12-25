import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { LOCK_STATEMENT_TIMEOUT, LOCK_TIMEOUT } from '../../db/lock-limits.js';
import { wish as wishTable } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createFamily,
  createReservation,
  createShareLink,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestReservation,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import { removeMember, send } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import {
  cancelReservation,
  createOpenedWish,
  expectNoContent,
  expectRefusal,
  reservationRows,
  reservationsFor,
  reserve,
} from '../../test/reservation-requests.js';
import { sessionSettings, withSettingsProbe } from '../../test/settings-probe.js';
import { pauseTransaction, type TxGate, waitForLockWaitOrSettle } from '../../test/tx-gate.js';

// F6 T025, гонки RS-1 и RS-3. Источник: specs/010-reservations/tasks.md T025; research.md R-4
// (таблица гонок), S-6; spec.md US1.2, Edge Cases, FR-003, FR-009, FR-014, SC-002, AC-2; D-03, D-41,
// D-42; plan.md, РК-12; contracts/api.md, «Уточнения» («Блокировка не получена за 5 с — 500»).
// RS-1: пределы → один SELECT … FOR KEY SHARE OF wish, profile → снятие statement_timeout →
// INSERT … ON CONFLICT DO NOTHING → чтение существующей брони. RS-3 — один DELETE с теми же
// пределами. Транзакцию продукта останавливает `pauseTransaction`; `holder` — отдельный клиент `pg`.

const RESERVATION_INSERT = /^insert into "reservation"/i;
const RESERVATION_DELETE = /^delete from "reservation"/i;
const RESERVATION_READ = /^select\b.*\bfrom "reservation"/is;
const KEY_SHARE = /\bfor key share\b/i;
const LOCK_NOT_AVAILABLE = '55P03';
const LIMIT_MS = Number.parseInt(LOCK_TIMEOUT, 10) * 1000;
const LOCK_SLACK_MS = 2000;
const TEST_TIMEOUT = 15_000;
const RESERVERS = 10;

type Who = 'admin' | 'owner' | 'giver' | 'second';
type Setup = {
  family: TestFamily;
  users: Record<Who, TestUser>;
  cookies: Record<Who, string>;
  // Владелец желания: `owner` или детский профиль под его управлением.
  wishOwnerId: string;
  // Открыт `giver` и `second`; есть активная ссылка.
  list: TestWishlist;
  wish: TestWish;
};

describe('F6 T025 RS-1, RS-3: гонки и пределы ожидания (R-4)', () => {
  let ctx: TestApp;
  let gate: TxGate | undefined;
  let holder: pg.Client;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await holder.connect();
  });

  afterEach(async () => {
    gate?.restore();
    gate = undefined;
    // Незавершённая транзакция держателя откатывается вместе с соединением.
    await holder.end();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function setup(wishOwner: 'adult' | 'child' = 'adult'): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const giver = await addMember(ctx, family);
    const second = await addMember(ctx, family);
    const { profileId: wishOwnerId } =
      wishOwner === 'child' ? await createChildProfile(ctx, family, owner) : owner;
    const { list, wish } = await createOpenedWish(ctx, {
      family,
      profileId: wishOwnerId,
      recipients: [giver, second],
    });
    await createShareLink(ctx, { family, wishlistId: list.id });

    return {
      family,
      users: { admin, owner, giver, second },
      cookies: {
        admin: await sessionCookie(ctx, admin),
        owner: await sessionCookie(ctx, owner),
        giver: await sessionCookie(ctx, giver),
        second: await sessionCookie(ctx, second),
      },
      wishOwnerId,
      list,
      wish,
    };
  }

  function book(s: Setup, who: Who = 'giver'): Promise<TestResponse> {
    return reserve(ctx, s.wish.id, { cookie: s.cookies[who] });
  }

  function cancel(s: Setup, row: TestReservation, who: Who = 'giver'): Promise<TestResponse> {
    return cancelReservation(ctx, row.id, { cookie: s.cookies[who] });
  }

  // Запрос останавливается в точке `gate` раньше ответа.
  async function expectPaused(current: TxGate, pending: Promise<TestResponse>): Promise<void> {
    const reached = await Promise.race([
      current.paused.then(() => 'paused' as const),
      pending.then((response) => response.statusCode),
    ]);
    expect(reached, 'транзакция не дошла до точки паузы').toBe('paused');
  }

  async function wishDeletedAt(s: Setup): Promise<Date | null | undefined> {
    const [row] = await ctx.db
      .select({ deletedAt: wishTable.deletedAt })
      .from(wishTable)
      .where(eq(wishTable.id, s.wish.id));

    return row?.deletedAt;
  }

  describe('одна бронь на желание (FR-003, FR-009, D-03, SC-002)', () => {
    it(
      `F6 T025 US1.2, AC-2, SC-002, D-03: ${RESERVERS} одновременных броней разных дарящих через два вишлиста, три желания — у каждого ровно одна 204, остальные 409 без имени; строка одна; занято в обоих вишлистах`,
      async () => {
        const { family, admin } = await createFamily(ctx);
        const lists = [
          await createWishlist(ctx, { family, profileId: admin.profileId }),
          await createWishlist(ctx, { family, profileId: admin.profileId }),
        ] as const;
        const givers: { user: TestUser; cookie: string; list: TestWishlist }[] = [];
        for (let index = 0; index < RESERVERS; index += 1) {
          const user = await addMember(ctx, family);
          const list = lists[index % 2 === 0 ? 0 : 1];
          await shareWishlist(ctx, { family, wishlistId: list.id, profileId: user.profileId });
          givers.push({ user, cookie: await sessionCookie(ctx, user), list });
        }

        for (let round = 1; round <= 3; round += 1) {
          const { wish } = await createOpenedWish(ctx, {
            family,
            profileId: admin.profileId,
            recipients: [],
          });
          for (const list of lists) {
            await addToWishlist(ctx, {
              wishlistId: list.id,
              wishId: wish.id,
              familyId: family.id,
            });
          }

          const responses = await Promise.all(
            givers.map(({ cookie }) => reserve(ctx, wish.id, { cookie })),
          );

          const winners = givers.filter((_giver, index) => responses[index]?.statusCode === 204);
          expect(winners).toHaveLength(1);
          for (const response of responses.filter(({ statusCode }) => statusCode !== 204)) {
            expectRefusal(response, 409, 'WISH_ALREADY_RESERVED');
          }
          const rows = (await reservationRows(ctx)).filter((row) => row.wishId === wish.id);
          expect(rows.map((row) => row.reserverProfileId)).toEqual([winners[0]?.user.profileId]);
          for (const giver of givers) {
            const state = (await reservationsFor(ctx, giver.list.id, giver.cookie)).find(
              (item) => item.wishId === wish.id,
            )?.state;
            expect(state).toBe(giver === winners[0] ? 'mine' : 'taken');
          }
        }
      },
      TEST_TIMEOUT,
    );

    it.each([
      ['того же дарящего', 'giver', 204],
      ['другого дарящего', 'second', 409],
    ] as const)(
      'F6 T025 FR-003, FR-009, D-03: первая бронь перед COMMIT, вторая %s ждёт уникальный индекс; после COMMIT — %s: %i, строка одна',
      async (_title, who, status) => {
        const s = await setup();
        gate = pauseTransaction(ctx.db, { at: 'commit', match: RESERVATION_INSERT });

        const first = book(s);
        let next: Promise<TestResponse> | undefined;
        try {
          await expectPaused(gate, first);

          next = book(s, who);
          await waitUntilBlockedBy(ctx, await gate.client);
          gate.release();

          expectNoContent(await first);
          const response = await next;
          if (status === 204) expectNoContent(response);
          else expectRefusal(response, 409, 'WISH_ALREADY_RESERVED');
          expect(await reservationRows(ctx)).toMatchObject([
            { wishId: s.wish.id, reserverProfileId: s.users.giver.profileId },
          ]);
        } finally {
          gate.release();
          await Promise.allSettled([first, next]);
        }
      },
      TEST_TIMEOUT,
    );

    it(
      'F6 T025 FR-008, SC-007, R-4: отмена перед COMMIT → бронь другого ждёт; после COMMIT — 204 и 204, строка — его',
      async () => {
        const s = await setup();
        const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });
        gate = pauseTransaction(ctx.db, { at: 'commit', match: RESERVATION_DELETE });

        const cancelling = cancel(s, row);
        let booking: Promise<TestResponse> | undefined;
        try {
          await expectPaused(gate, cancelling);

          booking = book(s, 'second');
          await waitUntilBlockedBy(ctx, await gate.client);
          gate.release();

          expectNoContent(await cancelling);
          expectNoContent(await booking);
          expect(await reservationRows(ctx)).toMatchObject([
            { wishId: s.wish.id, reserverProfileId: s.users.second.profileId },
          ]);
        } finally {
          gate.release();
          await Promise.allSettled([cancelling, booking]);
        }
      },
      TEST_TIMEOUT,
    );

    it(
      'F6 T025 R-4 (шаг 5): бронь исчезла между вставкой и чтением → 409 без цикла, строки нет; повтор → 204',
      async () => {
        const s = await setup();
        const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });
        gate = pauseTransaction(ctx.db, { at: 'first-query', match: RESERVATION_READ });

        const booking = book(s, 'second');
        try {
          await expectPaused(gate, booking);
          expectNoContent(await cancel(s, row));
          gate.release();

          expectRefusal(await booking, 409, 'WISH_ALREADY_RESERVED');
          expect(await reservationRows(ctx)).toEqual([]);
          expectNoContent(await book(s, 'second'));
        } finally {
          gate.release();
          await Promise.allSettled([booking]);
        }
      },
      TEST_TIMEOUT,
    );

    it(
      'F6 T025 FR-036, R-4: две одновременные отмены одной брони — 204 и 404, ошибки 500 нет',
      async () => {
        const s = await setup();
        const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });
        gate = pauseTransaction(ctx.db, { at: 'commit', match: RESERVATION_DELETE });

        const first = cancel(s, row);
        let next: Promise<TestResponse> | undefined;
        try {
          await expectPaused(gate, first);

          next = cancel(s, row);
          await waitUntilBlockedBy(ctx, await gate.client);
          gate.release();

          expectNoContent(await first);
          expectRefusal(await next, 404, 'NOT_FOUND');
          expect(await reservationRows(ctx)).toEqual([]);
        } finally {
          gate.release();
          await Promise.allSettled([first, next]);
        }
      },
      TEST_TIMEOUT,
    );
  });

  describe('владелец не ждёт бронь и отмену (FR-014, РК-12)', () => {
    type OwnerAction = {
      name: string;
      wishOwner: 'adult' | 'child';
      status: number;
      run: (s: Setup) => Promise<TestResponse>;
    };

    const byOwner = (
      s: Setup,
      method: 'POST' | 'PUT' | 'DELETE',
      url: string,
      payload?: unknown,
    ): Promise<TestResponse> => send(ctx, method, url, payload, { cookie: s.cookies.owner });

    const ACTIONS: readonly OwnerAction[] = [
      {
        name: 'W-4',
        wishOwner: 'adult',
        status: 200,
        run: (s) =>
          byOwner(s, 'PUT', `/api/wishes/${s.wish.id}`, {
            title: 'Другое название',
            price: '10',
            currency: 'RUB',
          }),
      },
      {
        name: 'W-5',
        wishOwner: 'adult',
        status: 204,
        run: (s) => byOwner(s, 'DELETE', `/api/wishes/${s.wish.id}`),
      },
      {
        name: 'L-4',
        wishOwner: 'adult',
        status: 200,
        run: (s) =>
          byOwner(s, 'PUT', `/api/wishlists/${s.list.id}`, {
            title: 'Другой вишлист',
            eventId: null,
          }),
      },
      {
        name: 'L-5',
        wishOwner: 'adult',
        status: 204,
        run: (s) => byOwner(s, 'DELETE', `/api/wishlists/${s.list.id}`),
      },
      {
        name: 'L-8',
        wishOwner: 'adult',
        status: 204,
        run: (s) => byOwner(s, 'DELETE', `/api/wishlists/${s.list.id}/wishes/${s.wish.id}`),
      },
      {
        name: 'L-13',
        wishOwner: 'adult',
        status: 204,
        run: (s) =>
          byOwner(s, 'DELETE', `/api/wishlists/${s.list.id}/shares/${s.users.giver.profileId}`),
      },
      {
        name: 'L-14',
        wishOwner: 'adult',
        status: 201,
        run: (s) => byOwner(s, 'POST', `/api/wishlists/${s.list.id}/link`),
      },
      {
        name: 'L-15',
        wishOwner: 'adult',
        status: 204,
        run: (s) => byOwner(s, 'DELETE', `/api/wishlists/${s.list.id}/link`),
      },
      {
        // Новый управляющий — дарящий: его профиль заблокирован бронью, а доступ удаляет CH-4 (D-25).
        name: 'CH-4',
        wishOwner: 'child',
        status: 200,
        run: (s) =>
          send(
            ctx,
            'PUT',
            `/api/family/children/${s.wishOwnerId}/manager`,
            { managerProfileId: s.users.giver.profileId },
            { cookie: s.cookies.admin },
          ),
      },
    ];

    // `action` завершается, пока транзакция `pending` остановлена перед COMMIT.
    async function expectNotDelayed(
      s: Setup,
      pending: Promise<TestResponse>,
      { run, status }: OwnerAction,
    ): Promise<void> {
      if (!gate) throw new Error('нет паузы');
      let action: Promise<TestResponse> | undefined;
      try {
        await expectPaused(gate, pending);

        action = run(s);
        expect(await waitForLockWaitOrSettle(ctx.db, action)).toBe('settled');
        const response = await action;
        expect(response.statusCode, response.body).toBe(status);
        gate.release();

        expectNoContent(await pending);
      } finally {
        gate.release();
        await Promise.allSettled([pending, action]);
      }
    }

    it.each(ACTIONS)(
      'F6 T025 FR-014, R-4, D-41: бронь перед COMMIT → $name не ждёт: $status; бронь — 204, строка остаётся',
      async (action) => {
        const s = await setup(action.wishOwner);
        gate = pauseTransaction(ctx.db, { at: 'commit', match: RESERVATION_INSERT });

        await expectNotDelayed(s, book(s), action);

        expect(await reservationRows(ctx)).toMatchObject([
          {
            wishId: s.wish.id,
            reserverProfileId: s.users.giver.profileId,
            wishTitle: s.wish.title,
          },
        ]);
      },
      TEST_TIMEOUT,
    );

    it.each(ACTIONS)(
      'F6 T025 FR-014, R-4: отмена перед COMMIT → $name не ждёт: $status; отмена — 204, строки нет',
      async (action) => {
        const s = await setup(action.wishOwner);
        const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });
        gate = pauseTransaction(ctx.db, { at: 'commit', match: RESERVATION_DELETE });

        await expectNotDelayed(s, cancel(s, row), action);

        expect(await reservationRows(ctx)).toEqual([]);
      },
      TEST_TIMEOUT,
    );

    it.each([
      [
        'мягкое удаление желания',
        'UPDATE wish SET deleted_at = now() WHERE id = $1',
        (s: Setup) => s.wish.id,
      ],
      [
        'отзыв доступа',
        'DELETE FROM wishlist_share WHERE recipient_profile_id = $1',
        (s: Setup) => s.users.giver.profileId,
      ],
    ] as const)(
      'F6 T025 R-4, Edge Cases: %s не зафиксировано → бронь не ждёт: 204; после COMMIT строка остаётся',
      async (title, statement, idOf) => {
        const s = await setup();
        await holder.query('BEGIN');
        const changed = await holder.query(statement, [idOf(s)]);
        expect(changed.rowCount).toBe(1);

        const booking = book(s);
        try {
          expect(await waitForLockWaitOrSettle(ctx.db, booking)).toBe('settled');
          expectNoContent(await booking);
          await holder.query('COMMIT');

          expect(await reservationRows(ctx)).toMatchObject([
            { wishId: s.wish.id, reserverProfileId: s.users.giver.profileId },
          ]);
          if (title === 'мягкое удаление желания') {
            expect(await wishDeletedAt(s)).toBeInstanceOf(Date);
          }
        } finally {
          await holder.query('ROLLBACK');
          await Promise.allSettled([booking]);
        }
      },
      TEST_TIMEOUT,
    );

    it(
      'F6 T025 R-4, S-6, FR-014: до вставки заблокированы только желание и профиль дарящего — FOR KEY SHARE; профиль владельца, вишлист, его состав, доступ и ссылка свободны',
      async () => {
        const s = await setup();
        gate = pauseTransaction(ctx.db, { at: 'first-query', match: RESERVATION_INSERT });
        // `null` — блокировка взята, иначе код ошибки Postgres. Имена — литералы теста.
        const tryLock = async (table: string, column: string, id: string, strength: string) => {
          await holder.query('BEGIN');
          try {
            const { rowCount } = await holder.query(
              `SELECT 1 FROM ${table} WHERE ${column} = $1 FOR ${strength} NOWAIT`,
              [id],
            );
            return (rowCount ?? 0) > 0 ? null : 'нет строк';
          } catch (error) {
            return (error as { code?: string }).code;
          } finally {
            await holder.query('ROLLBACK');
          }
        };

        const booking = book(s);
        try {
          await expectPaused(gate, booking);

          const listId = s.list.id;
          expect({
            wish: await tryLock('wish', 'id', s.wish.id, 'UPDATE'),
            giver: await tryLock('profile', 'id', s.users.giver.profileId, 'UPDATE'),
            wishNoKey: await tryLock('wish', 'id', s.wish.id, 'NO KEY UPDATE'),
            giverNoKey: await tryLock('profile', 'id', s.users.giver.profileId, 'NO KEY UPDATE'),
            owner: await tryLock('profile', 'id', s.users.owner.profileId, 'UPDATE'),
            wishlist: await tryLock('wishlist', 'id', listId, 'UPDATE'),
            item: await tryLock('wishlist_item', 'wishlist_id', listId, 'UPDATE'),
            share: await tryLock('wishlist_share', 'wishlist_id', listId, 'UPDATE'),
            link: await tryLock('share_link', 'wishlist_id', listId, 'UPDATE'),
          }).toEqual({
            wish: LOCK_NOT_AVAILABLE,
            giver: LOCK_NOT_AVAILABLE,
            wishNoKey: null,
            giverNoKey: null,
            owner: null,
            wishlist: null,
            item: null,
            share: null,
            link: null,
          });
          gate.release();

          expectNoContent(await booking);
        } finally {
          gate.release();
          await Promise.allSettled([booking]);
        }
      },
      TEST_TIMEOUT,
    );
  });

  describe('удаление профиля (D-42, РК-12)', () => {
    const DELETIONS = {
      'E-12 дарящего': (s: Setup) =>
        removeMember(ctx, s.users.giver.profileId, { cookie: s.cookies.admin }),
      'E-12 владельца': (s: Setup) =>
        removeMember(ctx, s.users.owner.profileId, { cookie: s.cookies.admin }),
      'CH-5 детского профиля — владельца': (s: Setup) =>
        send(ctx, 'DELETE', `/api/family/children/${s.wishOwnerId}`, undefined, {
          cookie: s.cookies.admin,
        }),
    };

    // Обе точки: до вставки строки удаление держит `FOR KEY SHARE`, после неё — ещё и внешний ключ.
    it.each([
      ['E-12 дарящего', 'adult', 'first-query'],
      ['E-12 владельца', 'adult', 'first-query'],
      ['CH-5 детского профиля — владельца', 'child', 'first-query'],
      ['E-12 дарящего', 'adult', 'commit'],
      ['E-12 владельца', 'adult', 'commit'],
      ['CH-5 детского профиля — владельца', 'child', 'commit'],
    ] as const)(
      'F6 T025 R-4, D-42, РК-12: %s (%s) ждёт бронь, остановленную в точке %s; после COMMIT — 204 и 204, оставшихся строк 0',
      async (name, wishOwner, at) => {
        const s = await setup(wishOwner);
        gate = pauseTransaction(ctx.db, { at, match: RESERVATION_INSERT });

        const booking = book(s);
        let deletion: Promise<TestResponse> | undefined;
        try {
          await expectPaused(gate, booking);

          deletion = DELETIONS[name](s);
          await waitUntilBlockedBy(ctx, await gate.client);
          gate.release();

          expectNoContent(await booking);
          const deleted = await deletion;
          expect(deleted.statusCode, deleted.body).toBe(204);
          expect(await reservationRows(ctx)).toEqual([]);
        } finally {
          gate.release();
          await Promise.allSettled([booking, deletion]);
        }
      },
      TEST_TIMEOUT,
    );

    it.each([
      ['E-12 дарящего', 'adult', /^delete from "user"/i],
      ['E-12 владельца', 'adult', /^delete from "user"/i],
      ['CH-5 детского профиля — владельца', 'child', /^delete from "profile"/i],
    ] as const)(
      'F6 T025 R-4, Edge Cases: %s держит блокировки до COMMIT → бронь ждёт; после COMMIT — 404 NOT_FOUND, не ошибка внешнего ключа; строк нет',
      async (name, wishOwner, match) => {
        const s = await setup(wishOwner);
        gate = pauseTransaction(ctx.db, { at: 'commit', match });

        const deletion = DELETIONS[name](s);
        let booking: Promise<TestResponse> | undefined;
        try {
          await expectPaused(gate, deletion);

          booking = book(s);
          await waitUntilBlockedBy(ctx, await gate.client);
          gate.release();

          const deleted = await deletion;
          expect(deleted.statusCode, deleted.body).toBe(204);
          expectRefusal(await booking, 404, 'NOT_FOUND');
          expect(await reservationRows(ctx)).toEqual([]);
        } finally {
          gate.release();
          await Promise.allSettled([deletion, booking]);
        }
      },
      TEST_TIMEOUT,
    );
  });

  describe('предел ожидания 5 с (R-4, «Уточнения», P-23)', () => {
    // 500 через 5…7 с, видимые данные прежние.
    async function expectLockLimit(run: () => Promise<TestResponse>): Promise<void> {
      const before = await dbSnapshot(ctx.db);
      const started = performance.now();
      const response = await run();
      const elapsed = performance.now() - started;

      expectEnvelope(response, 500, 'INTERNAL_ERROR');
      expect(elapsed).toBeGreaterThanOrEqual(LIMIT_MS - 100);
      expect(elapsed).toBeLessThanOrEqual(LIMIT_MS + LOCK_SLACK_MS);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    }

    it(
      'F6 T025 R-4, РК-12: первая бронь не завершается дольше 5 с → вторая 500 INTERNAL_ERROR, данные прежние; после COMMIT первой — 204, повтор второй — 409',
      async () => {
        const s = await setup();
        gate = pauseTransaction(ctx.db, { at: 'commit', match: RESERVATION_INSERT });

        const first = book(s);
        try {
          await expectPaused(gate, first);
          await expectLockLimit(() => book(s, 'second'));
          gate.release();

          expectNoContent(await first);
          expectRefusal(await book(s, 'second'), 409, 'WISH_ALREADY_RESERVED');
        } finally {
          gate.release();
          await Promise.allSettled([first]);
        }
      },
      TEST_TIMEOUT,
    );

    it(
      'F6 T025 R-4: удаление строки желания удерживается дольше 5 с → RS-1 500 INTERNAL_ERROR, брони нет; после ROLLBACK → 204',
      async () => {
        const s = await setup();
        await holder.query('BEGIN');
        await holder.query('DELETE FROM wish WHERE id = $1', [s.wish.id]);

        await expectLockLimit(() => book(s));

        await holder.query('ROLLBACK');
        expectNoContent(await book(s));
      },
      TEST_TIMEOUT,
    );

    it(
      'F6 T025 R-4: строка брони заблокирована дольше 5 с → RS-3 500 INTERNAL_ERROR, бронь прежняя; после ROLLBACK → 204',
      async () => {
        const s = await setup();
        const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });
        await holder.query('BEGIN');
        await holder.query('SELECT 1 FROM reservation WHERE id = $1 FOR UPDATE', [row.id]);

        await expectLockLimit(() => cancel(s, row));

        await holder.query('ROLLBACK');
        expectNoContent(await cancel(s, row));
      },
      TEST_TIMEOUT,
    );

    it(
      'F6 T025 R-4, P-23: на запросе FOR KEY SHARE lock_timeout 5 с и statement_timeout 5,5 с',
      async () => {
        const s = await setup();
        gate = pauseTransaction(ctx.db, { at: 'first-query', match: KEY_SHARE });

        const booking = book(s);
        try {
          await expectPaused(gate, booking);

          const { rows } = await (
            await gate.client
          ).query(
            `SELECT current_setting('lock_timeout') AS lock_timeout,
                    current_setting('statement_timeout') AS statement_timeout`,
          );
          expect(rows).toEqual([
            { lock_timeout: LOCK_TIMEOUT, statement_timeout: LOCK_STATEMENT_TIMEOUT },
          ]);
          gate.release();

          expectNoContent(await booking);
        } finally {
          gate.release();
          await Promise.allSettled([booking]);
        }
      },
      TEST_TIMEOUT,
    );

    it('F6 T025 R-4, P-23: при вставке брони lock_timeout 5 с, statement_timeout восстановлен', async () => {
      const s = await setup();
      const outside = await sessionSettings(ctx.db);
      expect(outside.statementTimeout).not.toBe(LOCK_STATEMENT_TIMEOUT);

      const { result, settings } = await withSettingsProbe(ctx.db, 'reservation', 'INSERT', () =>
        book(s),
      );

      expectNoContent(result);
      expect(settings).toEqual([
        { statementTimeout: outside.statementTimeout, lockTimeout: LOCK_TIMEOUT },
      ]);
    });

    it('F6 T025 R-4, P-23: на DELETE отмены lock_timeout 5 с и statement_timeout 5,5 с', async () => {
      const s = await setup();
      const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });

      const { result, settings } = await withSettingsProbe(ctx.db, 'reservation', 'DELETE', () =>
        cancel(s, row),
      );

      expectNoContent(result);
      expect(settings).toEqual([
        { statementTimeout: LOCK_STATEMENT_TIMEOUT, lockTimeout: LOCK_TIMEOUT },
      ]);
    });
  });
});
