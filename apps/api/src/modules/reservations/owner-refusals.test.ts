import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { reservation } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createFamily,
  createGuestReservation,
  createReservation,
  createShareLink,
  createWish,
  resetDb,
  sessionCookie,
  shareWishlist,
} from '../../test/factories.js';
import type { TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import {
  comparable,
  reservationBytes,
  type Reserver,
  RESERVERS,
  withQueries,
} from '../../test/owner-privacy.js';
import {
  cancelReservation,
  createOpenedWish,
  expectNoContent,
  expectRefusal,
  getSharedReservations,
  reservationsFor,
  reserve,
} from '../../test/reservation-requests.js';

// F6 T035, отказы владельцу. Источник: specs/010-reservations/tasks.md T035; spec.md US2 (сценарии
// 2, 4), FR-013, AC-5, AC-11; D-05; research.md R-10 (своё желание — 404 до чтения `reservation`,
// ответ и число запросов одинаковы); contracts/api.md, «Уточнения». Реализация уже есть: падение
// подтверждает временная поломка продукта, T040.

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

const CASES = (['member', 'admin'] as const).flatMap((role) =>
  RESERVERS.map(([by, reserver]) => [role, by, reserver] as const),
);

describe('F6 T035: отказы владельцу не зависят от брони', () => {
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

  // Вишлист владельца с двумя одинаковыми желаниями открыт дарящему и второму admin. `reserve` —
  // бронь первого желания.
  async function setup(role: 'member' | 'admin') {
    const { family, admin } = await createFamily(ctx, { admin: { displayName: 'Галина' } });
    const owner = await addMember(ctx, family, { displayName: 'Анна', role });
    const giver = await addMember(ctx, family, { displayName: 'Борис' });
    const { list, wish: taken } = await createOpenedWish(ctx, {
      family,
      profileId: owner.profileId,
      recipients: [giver, admin],
      title: 'Наушники',
    });
    const vacant = await createWish(ctx, {
      family,
      profileId: owner.profileId,
      title: 'Наушники',
    });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: vacant.id, familyId: family.id });
    const link = await createShareLink(ctx, { family, wishlistId: list.id });

    return {
      family,
      owner,
      list,
      taken,
      vacant,
      cookies: {
        owner: await sessionCookie(ctx, owner),
        giver: await sessionCookie(ctx, giver),
      },
      reserveTaken: async (reserver: Reserver): Promise<string> =>
        reserver === 'member'
          ? (await createReservation(ctx, { wish: taken, reserver: giver })).id
          : (await createGuestReservation(ctx, { wish: taken, link, guestName: 'Тётя Зоя' }))
              .reservation.id,
    };
  }

  // Отказ 404, ответ для сравнения и тексты запросов к БД.
  async function refusal(run: () => Promise<TestResponse>) {
    const { result, queries } = await withQueries(run);
    expectRefusal(result, 404, 'NOT_FOUND');
    expect(queries.length).toBeGreaterThan(0);

    return { response: comparable(result, {}), queries };
  }

  it.each(CASES)(
    'F6 T035 US2.2, FR-013, D-05, AC-5, R-10: владелец-%s, бронировал %s — RS-1 занятого и свободного желания: одинаковые код, тело, заголовки и запросы к БД, reservation не читается, БД прежняя',
    async (role, _by, reserver) => {
      const s = await setup(role);
      const attempt = (wishId: string) =>
        refusal(() => reserve(ctx, wishId, { cookie: s.cookies.owner }));
      const before = await attempt(s.taken.id);
      await s.reserveTaken(reserver);
      const snapshot = await dbSnapshot(ctx.db);

      const taken = await attempt(s.taken.id);
      const vacant = await attempt(s.vacant.id);

      expect(taken).toEqual(vacant);
      expect(taken).toEqual(before);
      expect(taken.queries.filter((text) => text.includes('"reservation"'))).toEqual([]);
      expect(await dbSnapshot(ctx.db)).toEqual(snapshot);

      // Контроль: у дарящего свободное желание бронируется тем же запросом.
      expectNoContent(await reserve(ctx, s.vacant.id, { cookie: s.cookies.giver }));
    },
  );

  it.each(CASES)(
    'F6 T035 US2.2, FR-013, FR-036, AC-11, R-10: владелец-%s, бронировал %s — RS-3 существующей брони своего желания и несуществующей: одинаковые код, тело, заголовки и запросы к БД; бронь прежняя',
    async (role, _by, reserver) => {
      const s = await setup(role);
      const reservationId = await s.reserveTaken(reserver);
      const bytes = await reservationBytes(ctx);
      const snapshot = await dbSnapshot(ctx.db);
      const attempt = (id: string) =>
        refusal(() => cancelReservation(ctx, id, { cookie: s.cookies.owner }));

      const taken = await attempt(reservationId);
      const vacant = await attempt(UNKNOWN_ID);

      expect(taken).toEqual(vacant);
      expect(await reservationBytes(ctx)).toEqual(bytes);
      expect(await dbSnapshot(ctx.db)).toEqual(snapshot);

      // Контроль: участник свою бронь отменяет тем же запросом.
      if (reserver === 'member') {
        expectNoContent(await cancelReservation(ctx, reservationId, { cookie: s.cookies.giver }));
      }
    },
  );

  // F9 T024. Источник: specs/011-gift-history/tasks.md T024; spec.md FR-025, US3.5; FR-013 F6; AC-8.
  describe('F9 T024: свободно, занято, подарено, подарено без дарящего (FR-025)', () => {
    // Состояния первого желания; ответ владельцу на все четыре — один.
    const STATES = ['free', 'active', 'gifted', 'anonymous'] as const;

    it.each(CASES)(
      'F9 T024 US3.5, FR-025, AC-8: владелец-%s, дарил %s — RS-1 и RS-3 своего желания одинаковы при четырёх состояниях: код, тело, заголовки, запросы к БД; отметка цела',
      async (role, _by, reserver) => {
        const s = await setup(role);
        let reservationId = UNKNOWN_ID;
        const attempts = async () => ({
          reserve: await refusal(() => reserve(ctx, s.taken.id, { cookie: s.cookies.owner })),
          cancel: await refusal(() =>
            cancelReservation(ctx, reservationId, { cookie: s.cookies.owner }),
          ),
        });
        const seen: Record<string, Awaited<ReturnType<typeof attempts>>> = {};

        for (const state of STATES) {
          if (state === 'active') reservationId = await s.reserveTaken(reserver);
          if (state === 'gifted') {
            await ctx.db.$client.query(`UPDATE reservation SET status = 'gifted'`);
          }
          if (state === 'anonymous') {
            await ctx.db.delete(reservation);
            reservationId = (
              await createReservation(ctx, { wish: s.taken, reserver: null, status: 'gifted' })
            ).id;
          }
          const bytes = await reservationBytes(ctx);
          expect(bytes).toHaveLength(state === 'free' ? 0 : 1);
          const snapshot = await dbSnapshot(ctx.db);

          seen[state] = await attempts();

          expect(await reservationBytes(ctx)).toEqual(bytes);
          expect(await dbSnapshot(ctx.db)).toEqual(snapshot);
        }

        for (const state of STATES) expect(seen[state], state).toEqual(seen.free);
        expect(seen.free!.reserve.queries.filter((text) => text.includes('"reservation"'))).toEqual(
          [],
        );
      },
    );
  });

  it.each(CASES)(
    'F6 T035 US2.4, FR-012, FR-013, AC-4, AC-5: владелец-%s, бронировал %s — SH-3 своего вишлиста: 404 с бронью и без, одинаковые тело, заголовки и запросы к БД',
    async (role, _by, reserver) => {
      const s = await setup(role);
      const attempt = () =>
        refusal(() => getSharedReservations(ctx, s.list.id, { cookie: s.cookies.owner }));

      const before = await attempt();
      await s.reserveTaken(reserver);
      const after = await attempt();

      expect(after).toEqual(before);
      // Контроль: получателю тот же запрос отдаёт занятое желание.
      const seen = await reservationsFor(ctx, s.list.id, s.cookies.giver);
      expect(seen.map(({ wishId }) => wishId)).toEqual([s.taken.id]);
    },
  );

  it.each(CASES)(
    'F6 T035 FR-012, C13, S-6: владелец-%s, бронировал %s — SH-3 своего вишлиста, открытого самому владельцу в обход L-12: 404 с бронью и без, одинаковые тело, заголовки и запросы к БД',
    async (role, _by, reserver) => {
      const s = await setup(role);
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.list.id,
        profileId: s.owner.profileId,
      });
      const attempt = () =>
        refusal(() => getSharedReservations(ctx, s.list.id, { cookie: s.cookies.owner }));

      const before = await attempt();
      await s.reserveTaken(reserver);

      expect(await attempt()).toEqual(before);
      // Контроль: получателю тот же запрос отдаёт занятое желание.
      expect(await reservationsFor(ctx, s.list.id, s.cookies.giver)).toHaveLength(1);
    },
  );
});
