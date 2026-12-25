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
import { expectIsolated } from '../../test/isolation.js';
import {
  byWishId,
  createOpenedWish,
  expectNoContent,
  reservationRows,
  reservationsOf,
  sharedReservationsUrl,
} from '../../test/reservation-requests.js';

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
});
