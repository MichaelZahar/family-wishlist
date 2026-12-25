import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { reservation } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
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
  type TestFamily,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';
import {
  byWishId,
  createOpenedWish,
  expectRefusal,
  getSharedReservations,
  reservationsFor,
  reservationsOf,
  sharedReservationsUrl,
} from '../../test/reservation-requests.js';
import { createArchivedList } from '../../test/archive.js';

// F6 T022, SH-3 `GET /api/shared-wishlists/:wishlistId/reservations`. Источник:
// specs/010-reservations/tasks.md T022; spec.md US1 (сценарии 1–3, 6), FR-005, FR-006, FR-008,
// FR-010, FR-019, FR-020, SC-007, AC-1, AC-2; contracts/api.md SH-3, «Типы», «Порядок отказов»,
// «Уточнения», «Изоляция»; research.md R-5, R-6; docs/permissions.md, «Видеть „занято“», «Видеть,
// кто забронировал»; N-SEC-01, N-SEC-02. Чужую бронь в ответе admin (`takenByMember`,
// `takenByGuest`) проверяет T067. Роута нет — ответ тоже 404: рядом с каждым отказом — 200
// получателю тем же запросом.

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const RESERVED_AT = new Date('2026-03-04T05:06:07.089Z');

type Who = 'admin' | 'owner' | 'giver' | 'recipient' | 'outsider';
type Setup = {
  family: TestFamily;
  users: Record<Who, TestUser>;
  cookies: Record<Who, string>;
  // Вишлист `owner`, открыт `giver` и `recipient`.
  list: TestWishlist;
  wish: TestWish;
};

describe('F6 T022 SH-3: занятые желания открытого вишлиста', () => {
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

  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx, { admin: { displayName: 'Галина' } });
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const giver = await addMember(ctx, family, { displayName: 'Борис' });
    const recipient = await addMember(ctx, family, { displayName: 'Вера' });
    const outsider = await addMember(ctx, family, { displayName: 'Денис' });
    const users = { admin, owner, giver, recipient, outsider };
    const cookies = {
      admin: await sessionCookie(ctx, admin),
      owner: await sessionCookie(ctx, owner),
      giver: await sessionCookie(ctx, giver),
      recipient: await sessionCookie(ctx, recipient),
      outsider: await sessionCookie(ctx, outsider),
    };
    const { list, wish } = await createOpenedWish(ctx, {
      family,
      profileId: owner.profileId,
      recipients: [giver, recipient],
    });

    return { family, users, cookies, list, wish };
  }

  // Ещё одно желание владельца в вишлисте `list`.
  async function addWish(
    { family, users, list }: Setup,
    fields: { deletedAt?: Date } = {},
  ): Promise<TestWish> {
    const wish = await createWish(ctx, { family, profileId: users.owner.profileId, ...fields });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });

    return wish;
  }

  describe('состояния (US1.1, FR-005, FR-006, FR-019, FR-020)', () => {
    it('F6 T022 US1.1, AC-1, FR-006, FR-019, FR-020: бронь участника — дарящему mine с reservationId, другому получателю taken; ключи точные, имени, времени и id чужой брони нет; свободного желания нет в ответе', async () => {
      const s = await setup();
      await addWish(s);
      const row = await createReservation(ctx, {
        wish: s.wish,
        reserver: s.users.giver,
        createdAt: RESERVED_AT,
      });

      expect(await reservationsFor(ctx, s.list.id, s.cookies.giver)).toEqual([
        { wishId: s.wish.id, state: 'mine', reservationId: row.id, gifted: false },
      ]);

      const other = await getSharedReservations(ctx, s.list.id, { cookie: s.cookies.recipient });
      expect(reservationsOf(other)).toEqual([{ wishId: s.wish.id, state: 'taken', gifted: false }]);
      for (const hidden of [
        s.users.giver.displayName,
        s.users.giver.profileId,
        row.id,
        '2026-03-04',
      ])
        expect(other.body).not.toContain(hidden);
    });

    it('F6 T022 FR-005, FR-019, R-RES-08: бронь гостя — обоим получателям taken; имени гостя, id брони и ссылки нет', async () => {
      const s = await setup();
      const link = await createShareLink(ctx, { family: s.family, wishlistId: s.list.id });
      const { reservation: row } = await createGuestReservation(ctx, {
        wish: s.wish,
        link,
        guestName: 'Тётя Зоя',
      });

      for (const who of ['giver', 'recipient'] as const) {
        const response = await getSharedReservations(ctx, s.list.id, { cookie: s.cookies[who] });

        expect(reservationsOf(response)).toEqual([
          { wishId: s.wish.id, state: 'taken', gifted: false },
        ]);
        for (const hidden of ['Тётя Зоя', row.id, link.id])
          expect(response.body).not.toContain(hidden);
      }
    });

    it('F6 T022 US1.5, FR-006, ✅ Q-12: admin-получатель видит свою бронь — mine с reservationId', async () => {
      const s = await setup();
      const { admin } = s.users;
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.list.id,
        profileId: admin.profileId,
      });
      const row = await createReservation(ctx, { wish: s.wish, reserver: admin });

      expect(await reservationsFor(ctx, s.list.id, s.cookies.admin)).toEqual([
        { wishId: s.wish.id, state: 'mine', reservationId: row.id, gifted: false },
      ]);
    });

    it('F6 T022 US1.3, FR-008, SC-007: строки брони нет — следующий ответ желания не содержит; Cache-Control: no-store', async () => {
      const s = await setup();
      const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });
      expect(await reservationsFor(ctx, s.list.id, s.cookies.recipient)).toHaveLength(1);

      await ctx.db.delete(reservation).where(eq(reservation.id, row.id));

      for (const who of ['giver', 'recipient'] as const) {
        const response = await getSharedReservations(ctx, s.list.id, { cookie: s.cookies[who] });
        expect(reservationsOf(response)).toEqual([]);
        expect(response.headers['cache-control']).toBe('no-store');
      }
    });
  });

  describe('состав ответа (R-5, «Уточнения»)', () => {
    it('F6 T022 US1.2, AC-2, FR-005: желание в двух вишлистах с разными получателями занято в обоих', async () => {
      const s = await setup();
      const second = await createWishlist(ctx, {
        family: s.family,
        profileId: s.users.owner.profileId,
      });
      await addToWishlist(ctx, {
        wishlistId: second.id,
        wishId: s.wish.id,
        familyId: s.family.id,
      });
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: second.id,
        profileId: s.users.outsider.profileId,
      });
      await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });

      const taken = [{ wishId: s.wish.id, state: 'taken', gifted: false }];
      expect(await reservationsFor(ctx, s.list.id, s.cookies.recipient)).toEqual(taken);
      expect(await reservationsFor(ctx, second.id, s.cookies.outsider)).toEqual(taken);
    });

    it('F6 T022 R-5: 51 занятое желание — один ответ без страниц: свои mine, чужие taken', async () => {
      const s = await setup();
      const wishes = [s.wish];
      while (wishes.length < 51) wishes.push(await addWish(s));
      const expected = [];
      for (const [index, wish] of wishes.entries()) {
        const mine = index % 2 === 0;
        const row = await createReservation(ctx, {
          wish,
          reserver: mine ? s.users.giver : s.users.recipient,
        });
        expected.push(
          mine
            ? { wishId: wish.id, state: 'mine', reservationId: row.id, gifted: false }
            : { wishId: wish.id, state: 'taken', gifted: false },
        );
      }

      expect(await reservationsFor(ctx, s.list.id, s.cookies.giver)).toEqual(byWishId(expected));
    });

    it('F6 T022 «Уточнения»: удалённого, исключённого желания и желания другого вишлиста в ответе нет, хотя брони есть', async () => {
      const s = await setup();
      const deleted = await addWish(s, { deletedAt: new Date() });
      const excluded = await createWish(ctx, {
        family: s.family,
        profileId: s.users.owner.profileId,
      });
      // Открыт тому же получателю: в ответе — только желания запрошенного вишлиста.
      const elsewhere = await createOpenedWish(ctx, {
        family: s.family,
        profileId: s.users.owner.profileId,
        recipients: [s.users.giver],
      });
      const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });
      for (const wish of [deleted, excluded, elsewhere.wish]) {
        await createReservation(ctx, { wish, reserver: s.users.giver });
      }

      expect(await reservationsFor(ctx, s.list.id, s.cookies.giver)).toEqual([
        { wishId: s.wish.id, state: 'mine', reservationId: row.id, gifted: false },
      ]);
    });

    it('F6 T022 «Уточнения»: броней нет — пустой массив; пустой вишлист — тоже', async () => {
      const s = await setup();
      const empty = await createWishlist(ctx, {
        family: s.family,
        profileId: s.users.owner.profileId,
      });
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: empty.id,
        profileId: s.users.giver.profileId,
      });

      expect(await reservationsFor(ctx, s.list.id, s.cookies.giver)).toEqual([]);
      expect(await reservationsFor(ctx, empty.id, s.cookies.giver)).toEqual([]);
    });
  });

  describe('X-Profile-Id игнорируется (✅ Q-68)', () => {
    it('F6 T022 ✅ Q-68: заголовок с детским профилем актора, чужим профилем и не UUID — ответ тот же, что без него', async () => {
      const s = await setup();
      const child = await createChildProfile(ctx, s.family, s.users.giver);
      const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });
      const mine = [{ wishId: s.wish.id, state: 'mine', reservationId: row.id, gifted: false }];

      for (const profileId of [child.profileId, s.users.recipient.profileId, 'not-a-uuid']) {
        const response = await getSharedReservations(ctx, s.list.id, {
          cookie: s.cookies.giver,
          profileId,
        });
        expect(reservationsOf(response), profileId).toEqual(mine);
      }
    });

    it('F6 T022 ✅ Q-68, R-6: вишлист своего детского профиля через SH-3 — 404 с заголовком и без; получателю — 200', async () => {
      const s = await setup();
      const child = await createChildProfile(ctx, s.family, s.users.giver);
      const { list, wish } = await createOpenedWish(ctx, {
        family: s.family,
        profileId: child.profileId,
        recipients: [s.users.recipient],
      });
      await createReservation(ctx, { wish, reserver: s.users.giver });

      for (const headers of [{}, { [SELECTED_PROFILE_HEADER]: child.profileId }]) {
        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: s.cookies.giver,
          request: { method: 'GET', url: sharedReservationsUrl(list.id), headers },
        });
      }
      expect(await reservationsFor(ctx, list.id, s.cookies.recipient)).toEqual([
        { wishId: wish.id, state: 'taken', gifted: false },
      ]);
    });
  });

  describe('отказы: одинаковый 404 (US1.6, FR-010, N-SEC-02)', () => {
    it.each(['owner', 'outsider', 'admin'] as const)(
      'F6 T022 US1.6, FR-010, permissions.md: %s без доступа → 404 с бронью и без неё; получатель → 200',
      async (who) => {
        const s = await setup();
        const read = () =>
          expectIsolated({
            app: ctx.app,
            db: ctx.db,
            actorCookie: s.cookies[who],
            request: { method: 'GET', url: sharedReservationsUrl(s.list.id) },
          });

        const free = await read();
        await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });
        const reserved = await read();

        expect(reserved.body).toBe(free.body);
        expect(await reservationsFor(ctx, s.list.id, s.cookies.recipient)).toHaveLength(1);
      },
    );

    it('F6 T022 FR-010: личный, несуществующий вишлист и неверный :wishlistId — 404 с одинаковым телом; личный после открытия → 200', async () => {
      const s = await setup();
      const personal = await createOpenedWish(ctx, {
        family: s.family,
        profileId: s.users.owner.profileId,
        recipients: [],
      });
      await createReservation(ctx, { wish: personal.wish, reserver: s.users.giver });
      const before = await dbSnapshot(ctx.db);

      for (const id of [
        personal.list.id,
        UNKNOWN_ID,
        'not-a-uuid',
        `${UNKNOWN_ID}0`,
        encodeURIComponent("' OR 1=1 --"),
        'a'.repeat(100),
      ]) {
        expectRefusal(
          await getSharedReservations(ctx, id, { cookie: s.cookies.recipient }),
          404,
          'NOT_FOUND',
        );
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);

      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: personal.list.id,
        profileId: s.users.recipient.profileId,
      });
      expect(await reservationsFor(ctx, personal.list.id, s.cookies.recipient)).toEqual([
        { wishId: personal.wish.id, state: 'taken', gifted: false },
      ]);
    });

    it.each(['member', 'admin'] as const)(
      'F6 T022 N-SEC-02, FR-010: %s семьи А читает брони вишлиста семьи Б → 404; получатель семьи Б → 200',
      async (role) => {
        const { a, b } = await createTwoFamilies(ctx);
        const { list, wish } = await createOpenedWish(ctx, {
          family: b.family,
          profileId: b.admin.profileId,
          recipients: [b.member],
        });
        const row = await createReservation(ctx, { wish, reserver: b.member });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[role]),
          request: { method: 'GET', url: sharedReservationsUrl(list.id) },
        });

        expect(await reservationsFor(ctx, list.id, await sessionCookie(ctx, b.member))).toEqual([
          { wishId: wish.id, state: 'mine', reservationId: row.id, gifted: false },
        ]);
      },
    );

    it('F6 T022 FR-050, «Порядок отказов»: без сессии → 401 до формата :wishlistId; с сессией получателя → 200', async () => {
      const s = await setup();

      for (const id of [s.list.id, 'not-a-uuid']) {
        expectRefusal(await getSharedReservations(ctx, id), 401, 'UNAUTHENTICATED');
      }
      expect(await reservationsFor(ctx, s.list.id, s.cookies.recipient)).toEqual([]);
    });
  });

  // F9 T039. Источник: specs/011-gift-history/tasks.md T039; spec.md US4.2, US4.4, FR-017, FR-031,
  // FR-041, FR-044, SC-005; contracts/api.md SH-3; AC-8, D-47. Имена admin — `named.test.ts`.
  describe('F9 T039: «подарено» и архив (FR-017, FR-031, SC-005)', () => {
    // Архивный вишлист `owner`, открыт `giver` и `recipient`: подарил `giver`, подарил гость,
    // дарящий удалён, активная бронь `giver`, свободное.
    async function setupArchive() {
      const s = await setup();
      const by = { family: s.family, profileId: s.users.owner.profileId };
      const wishes = {
        gifted: await createWish(ctx, by),
        byGuest: await createWish(ctx, by),
        nameless: await createWish(ctx, by),
        active: await createWish(ctx, by),
        free: await createWish(ctx, by),
      };
      const { list, link } = await createArchivedList(ctx, {
        ...by,
        wishes: Object.values(wishes),
        recipients: [s.users.giver, s.users.recipient],
      });
      const { giver } = s.users;
      const gifted = await createReservation(ctx, {
        wish: wishes.gifted,
        reserver: giver,
        status: 'gifted',
        createdAt: RESERVED_AT,
      });
      const guest = await createGuestReservation(ctx, {
        wish: wishes.byGuest,
        link,
        guestName: 'Тётя Зоя',
        status: 'gifted',
      });
      const nameless = await createReservation(ctx, {
        wish: wishes.nameless,
        reserver: null,
        status: 'gifted',
      });
      const active = await createReservation(ctx, { wish: wishes.active, reserver: giver });

      return { ...s, archive: list, wishes, rows: { gifted, guest, nameless, active } };
    }

    it('F9 T039 US4.4, FR-017, FR-031, FR-041, SC-005: дарящему — своя подаренная и своя активная mine с gifted, прочие taken; другому получателю — все taken; имён, id чужих броней и времени нет; свободного нет', async () => {
      const s = await setupArchive();
      const { gifted, byGuest, nameless, active } = s.wishes;
      const others = [byGuest, nameless].map(({ id }) => ({
        wishId: id,
        state: 'taken',
        gifted: true,
      }));

      expect(await reservationsFor(ctx, s.archive.id, s.cookies.giver)).toEqual(
        byWishId([
          { wishId: gifted.id, state: 'mine', reservationId: s.rows.gifted.id, gifted: true },
          { wishId: active.id, state: 'mine', reservationId: s.rows.active.id, gifted: false },
          ...others,
        ]),
      );
      const response = await getSharedReservations(ctx, s.archive.id, {
        cookie: s.cookies.recipient,
      });
      expect(reservationsOf(response)).toEqual(
        byWishId([
          { wishId: gifted.id, state: 'taken', gifted: true },
          { wishId: active.id, state: 'taken', gifted: false },
          ...others,
        ]),
      );
      for (const hidden of [
        s.users.giver.displayName,
        s.users.giver.profileId,
        'Тётя Зоя',
        ...Object.values(s.rows).map((row) => ('reservation' in row ? row.reservation.id : row.id)),
        '2026-03-04',
      ]) {
        expect(response.body).not.toContain(hidden);
      }
    });

    it('F9 T039 FR-017, SC-004: подаренное желание в активном вишлисте — те же состояния, что в архиве', async () => {
      const s = await setupArchive();
      for (const wish of [s.wishes.gifted, s.wishes.nameless]) {
        await addToWishlist(ctx, {
          wishlistId: s.list.id,
          wishId: wish.id,
          familyId: s.family.id,
        });
      }

      expect(await reservationsFor(ctx, s.list.id, s.cookies.recipient)).toEqual(
        byWishId([
          { wishId: s.wishes.gifted.id, state: 'taken', gifted: true },
          { wishId: s.wishes.nameless.id, state: 'taken', gifted: true },
        ]),
      );
      expect(await reservationsFor(ctx, s.list.id, s.cookies.giver)).toContainEqual({
        wishId: s.wishes.gifted.id,
        state: 'mine',
        reservationId: s.rows.gifted.id,
        gifted: true,
      });
    });

    it('F9 T039 FR-044, матрица прав «Видеть „Подарено“»: владелец, член семьи и admin без доступа → 404 на архив; получатель → 200; БД прежняя', async () => {
      const s = await setupArchive();
      const before = await dbSnapshot(ctx.db);

      for (const who of ['owner', 'outsider', 'admin'] as const) {
        expectRefusal(
          await getSharedReservations(ctx, s.archive.id, { cookie: s.cookies[who] }),
          404,
          'NOT_FOUND',
        );
      }
      expect(await reservationsFor(ctx, s.archive.id, s.cookies.recipient)).toHaveLength(4);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });
});
