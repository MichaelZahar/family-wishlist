import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createReservation,
  createTwoFamilies,
  createWish,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { expectIsolated, dbSnapshot } from '../../test/isolation.js';
import {
  byWishId,
  createOpenedWish,
  expectNoContent,
  reservationRows,
  reservationsOf,
  sharedReservationsUrl,
  GIFTED_RESERVATIONS_URL,
} from '../../test/reservation-requests.js';
import { SHARED_ARCHIVE_URL } from '../../test/archive.js';

// F6 T038, две семьи с бронями. Источник: specs/010-reservations/tasks.md T038; spec.md US2
// (сценарий 7), FR-010, FR-049, AC-18; D-01, N-SEC-02, C5; contracts/api.md, «Изоляция».
// Роуты поздних историй: G-2, G-3 — T044, T045; RS-2 — T061; L-16 — T068; G-5 — T075.
// Реализация уже есть: падение подтверждает временная поломка продукта, T040.

const ROLES = ['member', 'admin'] as const;
type Role = (typeof ROLES)[number];

describe('F6 T038: брони другой семьи', () => {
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

  // Вишлист `owner` открыт member и admin семьи; в нём брони обоих и свободное желание.
  async function fill({
    family,
    admin,
    member,
  }: {
    family: TestFamily;
    admin: TestUser;
    member: TestUser;
  }) {
    const owner = await addMember(ctx, family);
    const { list, wish: byMember } = await createOpenedWish(ctx, {
      family,
      profileId: owner.profileId,
      recipients: [member, admin],
    });
    const add = async () => {
      const wish = await createWish(ctx, { family, profileId: owner.profileId });
      await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
      return wish;
    };
    const byAdmin = await add();
    const vacant = await add();

    return {
      list,
      vacant,
      taken: { member: byMember, admin: byAdmin },
      rows: {
        member: await createReservation(ctx, { wish: byMember, reserver: member }),
        admin: await createReservation(ctx, { wish: byAdmin, reserver: admin }),
      },
    };
  }

  async function setup(role: Role) {
    const { a, b } = await createTwoFamilies(ctx);
    const own = await fill(a);
    const foreign = await fill(b);
    const cookie = await sessionCookie(ctx, a[role]);

    return {
      own,
      foreign,
      // Запрос актора семьи А к ресурсу семьи Б.
      isolated: (request: InjectOptions) =>
        expectIsolated({ app: ctx.app, db: ctx.db, actorCookie: cookie, request }),
      // Тот же запрос того же актора к ресурсу своей семьи.
      inject: (request: InjectOptions) =>
        ctx.app.inject({ ...request, headers: { ...request.headers, cookie } }),
    };
  }

  const origin = () => ({ origin: ctx.config.appUrl });

  it.each(ROLES)(
    'F6 T038 US2.7, FR-049, AC-18, D-01, N-SEC-02: SH-3, %s семьи А — вишлист семьи Б → 404, БД прежняя; свой открытый вишлист → 200, желаний семьи Б нет',
    async (role) => {
      const s = await setup(role);
      const request = (wishlistId: string): InjectOptions => ({
        method: 'GET',
        url: sharedReservationsUrl(wishlistId),
      });

      await s.isolated(request(s.foreign.list.id));

      const seen = reservationsOf(await s.inject(request(s.own.list.id)));
      expect(seen.map(({ wishId }) => ({ wishId }))).toEqual(
        byWishId([{ wishId: s.own.taken.member.id }, { wishId: s.own.taken.admin.id }]),
      );
    },
  );

  it.each(ROLES)(
    'F6 T038 US2.7, FR-010, FR-049, AC-18, D-01, N-SEC-02: RS-1, %s семьи А — свободное и занятое желание семьи Б → одинаковый 404, БД прежняя; свободное желание своей семьи → 204',
    async (role) => {
      const s = await setup(role);
      const request = (wishId: string): InjectOptions => ({
        method: 'POST',
        url: '/api/reservations',
        headers: origin(),
        payload: { wishId },
      });

      for (const wish of [s.foreign.vacant, s.foreign.taken.member, s.foreign.taken.admin]) {
        await s.isolated(request(wish.id));
      }

      expectNoContent(await s.inject(request(s.own.vacant.id)));
      expect(await reservationRows(ctx)).toHaveLength(5);
    },
  );

  it.each(ROLES)(
    'F6 T038 US2.7, FR-049, AC-18, D-01, N-SEC-02: RS-3, %s семьи А — брони семьи Б → 404, БД прежняя; своя бронь → 204, брони семьи Б остаются',
    async (role) => {
      const s = await setup(role);
      const request = (reservationId: string): InjectOptions => ({
        method: 'DELETE',
        url: `/api/reservations/${reservationId}`,
        headers: origin(),
      });

      for (const row of Object.values(s.foreign.rows)) await s.isolated(request(row.id));

      expectNoContent(await s.inject(request(s.own.rows[role].id)));
      const left = await reservationRows(ctx);
      expect(left).toHaveLength(3);
      expect(left).toEqual(expect.arrayContaining(Object.values(s.foreign.rows)));
    },
  );

  // F9 T024. Источник: specs/011-gift-history/tasks.md T024; spec.md FR-044, US3.6; AC-13, N-SEC-02.
  it.each(ROLES)(
    'F9 T024 US3.6, FR-044, AC-13, N-SEC-02: %s семьи А — подаренная бронь и архивный вишлист семьи Б: RS-3, RS-1, SH-3 → 404, БД прежняя; своя подаренная бронь → 204, семья Б не изменена',
    async (role) => {
      const s = await setup(role);
      await ctx.db.$client.query(`UPDATE reservation SET status = 'gifted'`);
      await ctx.db.$client.query(
        `UPDATE wishlist SET status = 'archived', archive_on = '2026-03-22',
                archived_event_title = 'Именины', archived_event_date = '2026-03-15'`,
      );

      for (const row of Object.values(s.foreign.rows)) {
        await s.isolated({
          method: 'DELETE',
          url: `/api/reservations/${row.id}`,
          headers: origin(),
        });
        await s.isolated({
          method: 'POST',
          url: '/api/reservations',
          headers: origin(),
          payload: { wishId: row.wishId },
        });
      }
      await s.isolated({ method: 'GET', url: sharedReservationsUrl(s.foreign.list.id) });

      expectNoContent(
        await s.inject({
          method: 'DELETE',
          url: `/api/reservations/${s.own.rows[role].id}`,
          headers: origin(),
        }),
      );
      const left = await reservationRows(ctx);
      expect(left).toHaveLength(3);
      expect(left).toEqual(
        expect.arrayContaining(
          Object.values(s.foreign.rows).map((row) => ({ ...row, status: 'gifted' })),
        ),
      );
    },
  );

  // F9 T041. Источник: specs/011-gift-history/tasks.md T041; contracts/api.md, «Изоляция»; FR-044.
  it.each(ROLES)(
    'F9 T041 FR-044, AC-13, D-01, N-SEC-02: %s семьи А — SH-4 и RS-4 без данных семьи Б, RS-4 с курсором на её бронь — тоже; свои архивный вишлист и подаренная бронь — в ответе; БД прежняя',
    async (role) => {
      const s = await setup(role);
      await ctx.db.$client.query(`UPDATE reservation SET status = 'gifted'`);
      await ctx.db.$client.query(
        `UPDATE wishlist SET status = 'archived', archive_on = '2026-03-22',
                archived_event_title = 'Именины', archived_event_date = '2026-03-15'`,
      );
      const before = await dbSnapshot(ctx.db);
      const read = async (url: string, cursor?: string) => {
        const query = cursor === undefined ? {} : { query: { cursor } };
        const response = await s.inject({ method: 'GET', url, ...query });
        expect(response.statusCode, response.body).toBe(200);
        return response;
      };
      const foreign = [
        s.foreign.list.id,
        ...Object.values(s.foreign.rows).flatMap(({ id, wishId }) => [id, wishId]),
      ];
      // Позиция сразу перед строками семьи Б: день архива или время брони и наибольший id.
      const last = 'ffffffff-ffff-4fff-bfff-ffffffffffff';
      const encode = (key: string) => Buffer.from(`${key}|${last}`).toString('base64url');

      const lists = await read(SHARED_ARCHIVE_URL);
      expect(lists.json<{ wishlists: { id: string }[] }>().wishlists.map(({ id }) => id)).toEqual([
        s.own.list.id,
      ]);
      const gifted = await read(GIFTED_RESERVATIONS_URL);
      expect(
        gifted.json<{ reservations: { id: string }[] }>().reservations.map(({ id }) => id),
      ).toEqual([s.own.rows[role].id]);
      const bodies = [
        lists,
        gifted,
        await read(
          GIFTED_RESERVATIONS_URL,
          encode(new Date(s.foreign.rows[role].createdAt.getTime() + 1).toISOString()),
        ),
      ].map(({ body }) => body);
      for (const [index, body] of bodies.entries()) {
        for (const id of foreign) expect(body.includes(id), `ответ ${index}`).toBe(false);
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    },
  );
});
