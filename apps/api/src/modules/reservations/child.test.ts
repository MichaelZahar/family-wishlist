import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  CHILD_ISOLATION_ACTORS,
  type ChildIsolationFixture,
  createChildIsolationFixture,
  expectChildIsolated,
  expectSiblingIsolated,
  injectAsManager,
} from '../../test/child-isolation.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createFamily,
  createGuestReservation,
  createReservation,
  createShareLink,
  createTwoFamilies,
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
import type { TestResponse } from '../../test/http.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';
import {
  byWishId,
  cancelReservation,
  createOpenedWish,
  expectNoContent,
  expectRefusal,
  getMyReservations,
  getSharedReservations,
  getWishlistReservations,
  reservationRows,
  reservationsFor,
  reservationsOf,
  reserve,
  wishlistReservationsOf,
  wishlistReservationsUrl,
} from '../../test/reservation-requests.js';
import {
  assertProfileIsolationCoverage,
  createProfileIsolationFixture,
  expectProfileIsolated,
  trackHandledRoutes,
} from '../../test/selected-profile.js';
import { createArchivedList } from '../../test/archive.js';

// F6 T068, L-16 `GET /api/wishlists/:wishlistId/reservations` — брони вишлиста ребёнка. Источник:
// specs/010-reservations/tasks.md T068; spec.md US5 (сценарии 4–7), Edge Cases, FR-002, FR-005, FR-006,
// FR-012, FR-018, FR-020, FR-021, FR-042, FR-048, AC-12, AC-15, AC-18; contracts/api.md L-16, «Порядок
// отказов», «Уточнения», «Изоляция»; research.md R-6, R-7, R-8; F8 S-6; D-25, D-41; N-SEC-02;
// docs/permissions.md, «Брони», столбец «Управляющий». Роута нет — ответ тоже 404: рядом с каждым
// отказом — 200 управляющему с заголовком ребёнка.

const FILE = 'modules/reservations/child.test.ts';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const RESERVED_AT = new Date('2026-03-04T05:06:07.089Z');
const GUEST_NAME = 'Тётя Зоя';

describe('F6 T068 L-16: брони вишлиста детского профиля', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
    trackHandledRoutes(ctx.app);
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    try {
      assertProfileIsolationCoverage(FILE);
    } finally {
      await resetDb(ctx.db);
      await ctx.close();
    }
  });

  // Б управляет «Машей». Вишлист «Маши» открыт В и по ссылке; свой вишлист Б открыт В.
  async function setup(role: 'member' | 'admin' = 'member') {
    const { family, admin } = await createFamily(ctx, { admin: { displayName: 'Галина' } });
    const manager = await addMember(ctx, family, { displayName: 'Борис', role });
    const recipient = await addMember(ctx, family, { displayName: 'Вера' });
    const child = await createChildProfile(ctx, family, manager, 'Маша');
    const { list, wish } = await createOpenedWish(ctx, {
      family,
      profileId: child.profileId,
      recipients: [recipient],
    });
    const own = await createOpenedWish(ctx, {
      family,
      profileId: manager.profileId,
      recipients: [recipient],
    });

    return {
      family,
      admin,
      manager,
      recipient,
      child,
      list,
      wish,
      own,
      link: await createShareLink(ctx, { family, wishlistId: list.id }),
      cookies: {
        admin: await sessionCookie(ctx, admin),
        manager: await sessionCookie(ctx, manager),
        recipient: await sessionCookie(ctx, recipient),
      },
    };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  // Ещё одно желание «Маши» в вишлисте `list`.
  async function addWish(s: Setup, fields: { deletedAt?: Date } = {}): Promise<TestWish> {
    const wish = await createWish(ctx, {
      family: s.family,
      profileId: s.child.profileId,
      ...fields,
    });
    await addToWishlist(ctx, { wishlistId: s.list.id, wishId: wish.id, familyId: s.family.id });

    return wish;
  }

  // L-16 управляющего с заголовком «Маши».
  const readChild = (s: Setup, wishlistId = s.list.id, cookie = s.cookies.manager) =>
    getWishlistReservations(ctx, wishlistId, { cookie, profileId: s.child.profileId });

  const mine = (wish: TestWish, row: Pick<TestReservation, 'id'>) => ({
    wishId: wish.id,
    state: 'mine',
    reservationId: row.id,
    gifted: false,
  });
  const byMember = (wish: TestWish, reserver: TestUser) => ({
    wishId: wish.id,
    state: 'takenByMember',
    reserverName: reserver.displayName,
    gifted: false,
  });

  describe('управляющий видит имена (US5.4, FR-005, FR-006, FR-018, FR-020, AC-12)', () => {
    it.each(['member', 'admin'] as const)(
      'F6 T068 US5.4, AC-12, FR-018, FR-020, R-6: управляющий-%s с X-Profile-Id ребёнка — mine, takenByMember без reservationId, takenByGuest с reservationId; ключи точные, времени нет; no-store, БД прежняя',
      async (role) => {
        const s = await setup(role);
        const [memberWish, guestWish] = [await addWish(s), await addWish(s)];
        await addWish(s);
        const own = await createReservation(ctx, { wish: s.wish, reserver: s.manager });
        const other = await createReservation(ctx, {
          wish: memberWish,
          reserver: s.recipient,
          createdAt: RESERVED_AT,
        });
        const { reservation: guest } = await createGuestReservation(ctx, {
          wish: guestWish,
          link: s.link,
          guestName: GUEST_NAME,
        });
        const before = await dbSnapshot(ctx.db);

        const response = await readChild(s);

        expect(wishlistReservationsOf(response)).toEqual(
          byWishId([
            mine(s.wish, own),
            byMember(memberWish, s.recipient),
            {
              wishId: guestWish.id,
              state: 'takenByGuest',
              reserverName: GUEST_NAME,
              reservationId: guest.id,
              gifted: false,
            },
          ]),
        );
        for (const hidden of [other.id, s.recipient.profileId, s.link.id, '2026-03-04']) {
          expect(response.body).not.toContain(hidden);
        }
        expect(response.headers['cache-control']).toBe('no-store');
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    it('F6 T068 FR-005, FR-019: вишлист ребёнка закрыт для всех — управляющий видит занятое; открыт admin — SH-3 с именем, member — taken', async () => {
      const s = await setup();
      const closed = await createWishlist(ctx, {
        family: s.family,
        profileId: s.child.profileId,
      });
      await addToWishlist(ctx, {
        wishlistId: closed.id,
        wishId: s.wish.id,
        familyId: s.family.id,
      });
      await createReservation(ctx, { wish: s.wish, reserver: s.manager });
      const [row] = await reservationRows(ctx);

      for (const list of [closed, s.list]) {
        expect(wishlistReservationsOf(await readChild(s, list.id))).toEqual([mine(s.wish, row!)]);
      }
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.list.id,
        profileId: s.admin.profileId,
      });
      expect(await reservationsFor(ctx, s.list.id, s.cookies.admin)).toEqual([
        byMember(s.wish, s.manager),
      ]);
      expect(await reservationsFor(ctx, s.list.id, s.cookies.recipient)).toEqual([
        { wishId: s.wish.id, state: 'taken', gifted: false },
      ]);
    });

    it('F6 T068 FR-020, Edge Cases: дарящий изменил имя через E-3 → управляющий видит новое', async () => {
      const s = await setup();
      await createReservation(ctx, { wish: s.wish, reserver: s.recipient });
      const renamed = await send(
        ctx,
        'PATCH',
        '/api/me',
        { displayName: 'Вера Новая' },
        { cookie: s.cookies.recipient },
      );
      expect(renamed.statusCode, renamed.body).toBe(200);

      expect(wishlistReservationsOf(await readChild(s))).toEqual([
        byMember(s.wish, { ...s.recipient, displayName: 'Вера Новая' }),
      ]);
    });

    it('F6 T068 «Уточнения», R-5, C13: броней нет — пустой массив; удалённого, исключённого, чужого вишлиста и желания самого управляющего, попавшего в состав в обход L-7, нет', async () => {
      const s = await setup();
      expect(wishlistReservationsOf(await readChild(s))).toEqual([]);

      const deleted = await addWish(s, { deletedAt: new Date() });
      const excluded = await createWish(ctx, {
        family: s.family,
        profileId: s.child.profileId,
      });
      const elsewhere = await createOpenedWish(ctx, {
        family: s.family,
        profileId: s.child.profileId,
        recipients: [],
      });
      await addToWishlist(ctx, {
        wishlistId: s.list.id,
        wishId: s.own.wish.id,
        familyId: s.family.id,
      });
      for (const wish of [s.wish, deleted, excluded, elsewhere.wish, s.own.wish]) {
        await createReservation(ctx, { wish, reserver: s.recipient });
      }

      const response = await readChild(s);
      expect(wishlistReservationsOf(response)).toEqual([byMember(s.wish, s.recipient)]);
      expect(response.body).not.toContain(s.own.wish.id);
      expect(wishlistReservationsOf(await readChild(s, elsewhere.list.id))).toEqual([
        byMember(elsewhere.wish, s.recipient),
      ]);
    });
  });

  describe('бронь управляющего (US5.6, FR-002, AC-12)', () => {
    it.each([
      ['с X-Profile-Id ребёнка', true],
      ['без заголовка', false],
    ])(
      'F6 T068 US5.6, FR-002, FR-006, ✅ Q-68: RS-1 и RS-3 %s → 204; бронь взрослого: mine в L-16, taken у получателя, в RS-2 управляющего; после отмены свободно',
      async (_title, withHeader) => {
        const s = await setup();
        const options = {
          cookie: s.cookies.manager,
          ...(withHeader ? { profileId: s.child.profileId } : {}),
        };

        expectNoContent(await reserve(ctx, s.wish.id, options));

        const [row] = await reservationRows(ctx);
        expect(row).toMatchObject({
          wishId: s.wish.id,
          reserverProfileId: s.manager.profileId,
        });
        expect(wishlistReservationsOf(await readChild(s))).toEqual([mine(s.wish, row!)]);
        expect(await reservationsFor(ctx, s.list.id, s.cookies.recipient)).toEqual([
          { wishId: s.wish.id, state: 'taken', gifted: false },
        ]);
        const list = await getMyReservations(ctx, options);
        expect(list.json<unknown>()).toMatchObject({
          reservations: [{ id: row!.id, status: 'available', ownerDisplayName: 'Маша' }],
        });

        expectNoContent(await cancelReservation(ctx, row!.id, options));
        expect(wishlistReservationsOf(await readChild(s))).toEqual([]);
        expect(await reservationsFor(ctx, s.list.id, s.cookies.recipient)).toEqual([]);
      },
    );
  });

  describe('владелец не видит ничего (US5.4, US5.5, FR-012, F8 S-6, AC-12)', () => {
    it.each(['member', 'admin'] as const)(
      'F6 T068 US5.5, AC-12, FR-012, F8 S-6: управляющий-%s — вишлист ребёнка без заголовка, свой без заголовка, со своим профилем и с заголовком ребёнка → одинаковый 404 с бронью и без, также при доступе к своему в обход L-12; с заголовком ребёнка → 200',
      async (role) => {
        const s = await setup(role);
        const attempts: readonly (readonly [string, string, string | undefined])[] = [
          ['ребёнка без заголовка', s.list.id, undefined],
          ['ребёнка со своим профилем', s.list.id, s.manager.profileId],
          ['свой без заголовка', s.own.list.id, undefined],
          ['свой со своим профилем', s.own.list.id, s.manager.profileId],
          ['свой с заголовком ребёнка', s.own.list.id, s.child.profileId],
        ];
        const bodies = async () => {
          const seen: string[] = [];
          for (const [title, wishlistId, profileId] of attempts) {
            const response = await getWishlistReservations(ctx, wishlistId, {
              cookie: s.cookies.manager,
              ...(profileId === undefined ? {} : { profileId }),
            });
            expect(response.statusCode, title).toBe(404);
            expectRefusal(response, 404, 'NOT_FOUND');
            seen.push(response.body);
          }
          return seen;
        };

        const free = await bodies();
        for (const wish of [s.wish, s.own.wish]) {
          await createReservation(ctx, { wish, reserver: s.recipient });
        }
        const before = await dbSnapshot(ctx.db);
        expect(await bodies()).toEqual(free);
        expect(await dbSnapshot(ctx.db)).toEqual(before);

        // Доступ владельца к своему вишлисту в обход L-12.
        await shareWishlist(ctx, {
          family: s.family,
          wishlistId: s.own.list.id,
          profileId: s.manager.profileId,
        });
        expect(await bodies()).toEqual(free);

        expect(wishlistReservationsOf(await readChild(s))).toEqual([byMember(s.wish, s.recipient)]);
      },
    );
  });

  describe('смена управляющего, CH-4 (US5.7, FR-021, FR-048, AC-15, D-25, D-41)', () => {
    it('F6 T068 US5.7, AC-15, FR-021, FR-042, FR-048, D-25: Б и В забронировали, CH-4 на В → брони прежние; В (была получателем) видит имена и свою бронь, SH-3 — 404; Б — 404 и unavailable, отмена — 204', async () => {
      const s = await setup();
      const other = await addWish(s);
      const byManager = await createReservation(ctx, { wish: s.wish, reserver: s.manager });
      const byRecipient = await createReservation(ctx, { wish: other, reserver: s.recipient });
      const rows = await reservationRows(ctx);
      const statuses = async (cookie: string) =>
        (await getMyReservations(ctx, { cookie }))
          .json<{ reservations: { id: string; status: string }[] }>()
          .reservations.map(({ id, status }) => ({ id, status }));
      expect(wishlistReservationsOf(await readChild(s))).toEqual(
        byWishId([mine(s.wish, byManager), byMember(other, s.recipient)]),
      );
      expectRefusal(await readChild(s, s.list.id, s.cookies.recipient), 404, 'NOT_FOUND');

      const changed = await send(
        ctx,
        'PUT',
        `/api/family/children/${s.child.profileId}/manager`,
        { managerProfileId: s.recipient.profileId },
        { cookie: s.cookies.admin },
      );
      expect(changed.statusCode, changed.body).toBe(200);

      expect(await reservationRows(ctx)).toEqual(rows);
      expect(wishlistReservationsOf(await readChild(s, s.list.id, s.cookies.recipient))).toEqual(
        byWishId([byMember(s.wish, s.manager), mine(other, byRecipient)]),
      );
      expect(await statuses(s.cookies.recipient)).toEqual([
        { id: byRecipient.id, status: 'available' },
      ]);
      expectRefusal(
        await getSharedReservations(ctx, s.list.id, { cookie: s.cookies.recipient }),
        404,
        'NOT_FOUND',
      );

      for (const header of [{}, { profileId: s.child.profileId }]) {
        expectRefusal(
          await getWishlistReservations(ctx, s.list.id, { cookie: s.cookies.manager, ...header }),
          404,
          'NOT_FOUND',
        );
      }
      expect(await statuses(s.cookies.manager)).toEqual([
        { id: byManager.id, status: 'unavailable' },
      ]);
      expectNoContent(await cancelReservation(ctx, byManager.id, { cookie: s.cookies.manager }));
      expect(wishlistReservationsOf(await readChild(s, s.list.id, s.cookies.recipient))).toEqual([
        mine(other, byRecipient),
      ]);
    });
  });

  describe('изоляция (AC-18, FR-010, N-SEC-02, F8 S-2)', () => {
    const request = (wishlistId: string): InjectOptions => ({
      method: 'GET',
      url: wishlistReservationsUrl(wishlistId),
    });

    // Вишлист профиля с желанием, которое забронировал `reserver`.
    async function reservedList(
      { family }: Pick<ChildIsolationFixture, 'family'>,
      profileId: string,
      reserver: TestUser,
    ) {
      const opened = await createOpenedWish(ctx, { family, profileId, recipients: [] });
      await createReservation(ctx, { wish: opened.wish, reserver });

      return opened;
    }

    function expectSeen(response: TestResponse, wish: TestWish): void {
      expect(wishlistReservationsOf(response).map(({ wishId }) => wishId)).toEqual([wish.id]);
    }

    it('F6 T068 F8 FR-033, S-2, «Порядок отказов»: X-Profile-Id вне области и вишлисты второго ребёнка и управляющего → 404, БД прежняя; с заголовком ребёнка → 200', async () => {
      const f = await createProfileIsolationFixture(ctx);
      const [child, sibling, own] = [
        await reservedList(f, f.child.profileId, f.adult),
        await reservedList(f, f.sibling.profileId, f.adult),
        await reservedList(f, f.manager.profileId, f.adult),
      ];

      const control = await expectProfileIsolated({
        route: 'GET /api/wishlists/:wishlistId/reservations',
        app: ctx.app,
        db: ctx.db,
        actorCookie: f.managerCookie,
        profiles: f.profiles,
        request: request(child.list.id),
        otherProfileRequests: [request(sibling.list.id), request(own.list.id)],
      });

      expectSeen(control, child.wish);
    });

    it.each(CHILD_ISOLATION_ACTORS)(
      'F6 T068 AC-18, permissions.md «%s»: взрослый без управления, в том числе получатель вишлиста ребёнка, — L-16 без заголовка и с заголовком ребёнка → 404, БД прежняя; управляющий → 200',
      async (_title, actor) => {
        const fixture = await createChildIsolationFixture(ctx);
        const { list, wish } = await reservedList(
          fixture,
          fixture.child.profileId,
          fixture.recipient,
        );
        const isolated = () =>
          expectChildIsolated({
            app: ctx.app,
            db: ctx.db,
            fixture,
            actor,
            request: request(list.id),
          });

        await isolated();
        await shareWishlist(ctx, {
          family: fixture.family,
          wishlistId: list.id,
          profileId: fixture[actor].profileId,
        });
        await isolated();

        expectSeen(await injectAsManager(ctx.app, fixture, request(list.id)), wish);
        // Контроль: доступ есть — SH-3 отвечает.
        const shared = await getSharedReservations(ctx, list.id, {
          cookie: fixture.cookies[actor],
        });
        expect(reservationsOf(shared)).toHaveLength(1);
      },
    );

    it('F6 T068 F8 S-2: вишлист второго ребёнка с заголовком первого → 404; со своим заголовком → 200', async () => {
      const fixture = await createChildIsolationFixture(ctx);
      const { list, wish } = await reservedList(
        fixture,
        fixture.sibling.profileId,
        fixture.recipient,
      );

      await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request: request(list.id) });

      expectSeen(
        await injectAsManager(ctx.app, fixture, request(list.id), fixture.sibling.profileId),
        wish,
      );
    });

    it.each(['member', 'admin'] as const)(
      'F6 T068 AC-18, FR-049, D-01, N-SEC-02: %s семьи А, управляющий своим ребёнком, — вишлист ребёнка семьи Б без заголовка, с заголовком своего и чужого ребёнка → 404, БД прежняя; управляющий семьи Б → 200',
      async (role) => {
        const { a, b } = await createTwoFamilies(ctx);
        const ownChild = await createChildProfile(ctx, a.family, a[role]);
        const child = await createChildProfile(ctx, b.family, b.member);
        const { list, wish } = await reservedList(b, child.profileId, b.admin);
        const actorCookie = await sessionCookie(ctx, a[role]);

        for (const headers of [
          {},
          { 'x-profile-id': ownChild.profileId },
          { 'x-profile-id': child.profileId },
        ]) {
          await expectIsolated({
            app: ctx.app,
            db: ctx.db,
            actorCookie,
            request: { ...request(list.id), headers },
          });
        }
        expectSeen(
          await getWishlistReservations(ctx, list.id, {
            cookie: await sessionCookie(ctx, b.member),
            profileId: child.profileId,
          }),
          wish,
        );
      },
    );

    it('F6 T068 FR-010, FR-050, «Порядок отказов»: несуществующий и неверный :wishlistId → 404 с одинаковым телом; без сессии → 401 до выбранного профиля и формата; управляющий → 200', async () => {
      const s = await setup();
      const before = await dbSnapshot(ctx.db);

      for (const id of [UNKNOWN_ID, s.wish.id, 'not-a-uuid', 'a'.repeat(100)]) {
        expectRefusal(await readChild(s, id), 404, 'NOT_FOUND');
      }
      for (const [id, profileId] of [
        [s.list.id, s.child.profileId],
        [s.list.id, 'not-a-uuid'],
        ['not-a-uuid', s.child.profileId],
      ] as const) {
        expectRefusal(
          await getWishlistReservations(ctx, id, { profileId }),
          401,
          'UNAUTHENTICATED',
        );
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(wishlistReservationsOf(await readChild(s))).toEqual([]);
    });
  });

  // F9 T039. Источник: specs/011-gift-history/tasks.md T039; spec.md US4.5, FR-017, FR-031, FR-041,
  // SC-005; contracts/api.md L-16, «Типы»; AC-8, R-RES-09.
  describe('F9 T039: архивный вишлист ребёнка (US4.5, FR-017)', () => {
    it('F9 T039 US4.5, AC-8, FR-017, FR-031, FR-041, SC-005: управляющий с профилем ребёнка — «подарено» с именами участника и гостя, обезличенная taken без id, своя mine — подаренная и активная с gifted: false, активная участника с gifted: false; без профиля и admin → 404', async () => {
      const s = await setup();
      const by = { family: s.family, profileId: s.child.profileId };
      const wish = () => createWish(ctx, by);
      const wishes = [
        await wish(),
        await wish(),
        await wish(),
        await wish(),
        await wish(),
        await wish(),
      ] as const;
      const [member, guests, nameless, own, active, ownActive] = wishes;
      const { list, link } = await createArchivedList(ctx, {
        ...by,
        wishes,
        recipients: [s.recipient],
      });
      const status = 'gifted' as const;
      await createReservation(ctx, { wish: member, reserver: s.recipient, status });
      const { reservation: guest } = await createGuestReservation(ctx, {
        wish: guests,
        link,
        guestName: GUEST_NAME,
        status,
      });
      const anonymous = await createReservation(ctx, { wish: nameless, reserver: null, status });
      const row = await createReservation(ctx, { wish: own, reserver: s.manager, status });
      await createReservation(ctx, { wish: active, reserver: s.recipient });
      const activeRow = await createReservation(ctx, { wish: ownActive, reserver: s.manager });

      const response = await readChild(s, list.id);

      expect(wishlistReservationsOf(response)).toEqual(
        byWishId([
          { ...byMember(member, s.recipient), gifted: true },
          {
            wishId: guests.id,
            state: 'takenByGuest',
            reserverName: GUEST_NAME,
            reservationId: guest.id,
            gifted: true,
          },
          { wishId: nameless.id, state: 'taken', gifted: true },
          { ...mine(own, row), gifted: true },
          byMember(active, s.recipient),
          mine(ownActive, activeRow),
        ]),
      );
      expect(response.body).not.toContain(anonymous.id);
      for (const options of [
        { cookie: s.cookies.manager },
        { cookie: s.cookies.admin, profileId: s.child.profileId },
        { cookie: s.cookies.recipient, profileId: s.child.profileId },
      ]) {
        expectRefusal(await getWishlistReservations(ctx, list.id, options), 404, 'NOT_FOUND');
      }
    });
  });
});
