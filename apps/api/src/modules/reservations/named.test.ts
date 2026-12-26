import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createFamily,
  createGuestReservation,
  createReservation,
  createShareLink,
  createWish,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestShareLink,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import { changeRole, send } from '../../test/family-requests.js';
import { getReservedWishes, reservedWishIds } from '../../test/guest-reservation-requests.js';
import { expectIsolated } from '../../test/isolation.js';
import {
  byWishId,
  createOpenedWish,
  getMyReservations,
  getSharedReservations,
  reservationRows,
  reservationsFor,
  reservationsOf,
  sharedReservationsUrl,
} from '../../test/reservation-requests.js';
import { createArchivedList } from '../../test/archive.js';

// F6 T067, SH-3 для admin — имена дарящих. Источник: specs/010-reservations/tasks.md T067; spec.md US5
// (сценарии 1–3, 8), FR-012, FR-017, FR-019…FR-021, SC-004, AC-3, AC-4; contracts/api.md SH-3, «Типы»,
// «Уточнения»; research.md R-6, R-7, S-6, S-9 (РК-13); docs/permissions.md, «Видеть „занято“», «Видеть,
// кто забронировал»; N-SEC-06. Наборы ключей точные: лишний ключ — падение. Роута с именами нет —
// admin получает `taken`; рядом с каждым 404 — 200 тем же запросом.

const RESERVED_AT = new Date('2026-03-04T05:06:07.089Z');
const GUEST_NAME = 'Тётя Зоя';

type Who = 'admin' | 'coAdmin' | 'owner' | 'giver' | 'recipient';
type Setup = {
  family: TestFamily;
  users: Record<Who, TestUser>;
  cookies: Record<Who, string>;
  // Вишлист `owner`, открыт `admin`, `giver`, `recipient` и по ссылке; `coAdmin` доступа не имеет.
  list: TestWishlist;
  wish: TestWish;
  link: TestShareLink;
};

describe('F6 T067 SH-3: admin видит имя дарящего', () => {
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

  async function setup(ownerRole: 'member' | 'admin' = 'member'): Promise<Setup> {
    const { family, admin } = await createFamily(ctx, { admin: { displayName: 'Галина' } });
    const coAdmin = await addMember(ctx, family, { displayName: 'Елена', role: 'admin' });
    const owner = await addMember(ctx, family, { displayName: 'Анна', role: ownerRole });
    const giver = await addMember(ctx, family, { displayName: 'Борис' });
    const recipient = await addMember(ctx, family, { displayName: 'Вера' });
    const { list, wish } = await createOpenedWish(ctx, {
      family,
      profileId: owner.profileId,
      recipients: [admin, giver, recipient],
    });

    return {
      family,
      users: { admin, coAdmin, owner, giver, recipient },
      cookies: {
        admin: await sessionCookie(ctx, admin),
        coAdmin: await sessionCookie(ctx, coAdmin),
        owner: await sessionCookie(ctx, owner),
        giver: await sessionCookie(ctx, giver),
        recipient: await sessionCookie(ctx, recipient),
      },
      list,
      wish,
      link: await createShareLink(ctx, { family, wishlistId: list.id }),
    };
  }

  // Ещё одно желание владельца в вишлисте `list`.
  async function addWish(s: Setup, fields: { deletedAt?: Date } = {}): Promise<TestWish> {
    const wish = await createWish(ctx, {
      family: s.family,
      profileId: s.users.owner.profileId,
      ...fields,
    });
    await addToWishlist(ctx, { wishlistId: s.list.id, wishId: wish.id, familyId: s.family.id });

    return wish;
  }

  const byGiver = (s: Setup, wish = s.wish) =>
    createReservation(ctx, { wish, reserver: s.users.giver, createdAt: RESERVED_AT });

  const byGuest = (s: Setup, wish = s.wish, guestName = GUEST_NAME) =>
    createGuestReservation(ctx, { wish, link: s.link, guestName });

  const named = (wish: TestWish, reserverName = 'Борис') => ({
    wishId: wish.id,
    state: 'takenByMember',
    reserverName,
    gifted: false,
  });

  describe('кто видит имя (US5.1–US5.3, SC-004, AC-3, AC-4)', () => {
    it('F6 T067 US5.1, AC-3, SC-004, FR-017, FR-019, FR-020: бронь участника — admin видит takenByMember с именем без reservationId и времени; member — taken, гость — только wishId', async () => {
      const s = await setup();
      await addWish(s);
      const row = await byGiver(s);

      const admin = await getSharedReservations(ctx, s.list.id, { cookie: s.cookies.admin });
      expect(reservationsOf(admin)).toEqual([named(s.wish)]);
      for (const hidden of [row.id, s.users.giver.profileId, '2026-03-04']) {
        expect(admin.body).not.toContain(hidden);
      }

      const member = await getSharedReservations(ctx, s.list.id, { cookie: s.cookies.recipient });
      expect(reservationsOf(member)).toEqual([
        { wishId: s.wish.id, state: 'taken', gifted: false },
      ]);
      const guest = await getReservedWishes(ctx, { token: s.link.token });
      expect(reservedWishIds(guest)).toEqual([s.wish.id]);
      for (const response of [member, guest]) {
        for (const hidden of ['Борис', row.id, s.users.giver.profileId, '2026-03-04']) {
          expect(response.body).not.toContain(hidden);
        }
      }
    });

    it('F6 T067 US5.3, FR-017, FR-019, FR-020: бронь гостя — admin видит takenByGuest с именем и reservationId, без времени, токена и ссылки; member — taken, гость — только wishId', async () => {
      const s = await setup();
      const { reservation: row } = await byGuest(s);

      const admin = await getSharedReservations(ctx, s.list.id, { cookie: s.cookies.admin });
      expect(reservationsOf(admin)).toEqual([
        {
          wishId: s.wish.id,
          state: 'takenByGuest',
          reserverName: GUEST_NAME,
          reservationId: row.id,
          gifted: false,
        },
      ]);
      for (const hidden of [
        s.link.id,
        row.guestTokenHash!,
        row.createdAt.toISOString().slice(0, 10),
      ]) {
        expect(admin.body.includes(hidden)).toBe(false);
      }

      const member = await getSharedReservations(ctx, s.list.id, { cookie: s.cookies.recipient });
      expect(reservationsOf(member)).toEqual([
        { wishId: s.wish.id, state: 'taken', gifted: false },
      ]);
      const guest = await getReservedWishes(ctx, { token: s.link.token });
      expect(reservedWishIds(guest)).toEqual([s.wish.id]);
      for (const { body } of [member, guest]) {
        expect(body).not.toContain(GUEST_NAME);
        expect(body).not.toContain(row.id);
      }
    });

    it('F6 T067 FR-006, FR-020, Edge Cases: своя бронь admin — mine без имени; участник и два гостя с одним именем различаются только состоянием и id; свободного желания нет', async () => {
      const s = await setup();
      const [byMember, first, second] = [await addWish(s), await addWish(s), await addWish(s)];
      await addWish(s);
      const own = await createReservation(ctx, { wish: s.wish, reserver: s.users.admin });
      await byGiver(s, byMember);
      const guests = [await byGuest(s, first, 'Борис'), await byGuest(s, second, 'Борис')];

      expect(await reservationsFor(ctx, s.list.id, s.cookies.admin)).toEqual(
        byWishId([
          { wishId: s.wish.id, state: 'mine', reservationId: own.id, gifted: false },
          named(byMember),
          ...[first, second].map((wish, index) => ({
            wishId: wish.id,
            state: 'takenByGuest',
            reserverName: 'Борис',
            reservationId: guests[index]!.reservation.id,
            gifted: false,
          })),
        ]),
      );
      // Та же строка у дарящего и другого member: имени admin нет.
      const member = await getSharedReservations(ctx, s.list.id, { cookie: s.cookies.giver });
      expect(member.body).not.toContain('Галина');
      expect(new Set(reservationsOf(member).map(({ state }) => state))).toEqual(
        new Set(['mine', 'taken']),
      );
    });

    it('F6 T067 US5.2, AC-4, FR-012, FR-017: желание admin — второй admin видит имя; владелец-admin → 404 с бронью и без, также при доступе к своему вишлисту в обход L-12', async () => {
      const s = await setup('admin');
      const refused = () =>
        expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: s.cookies.owner,
          request: { method: 'GET', url: sharedReservationsUrl(s.list.id) },
        });

      const free = await refused();
      await byGiver(s);
      expect((await refused()).body).toBe(free.body);

      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.list.id,
        profileId: s.users.owner.profileId,
      });
      expect((await refused()).body).toBe(free.body);
      expect(await reservationsFor(ctx, s.list.id, s.cookies.admin)).toEqual([named(s.wish)]);
    });

    it('F6 T067 FR-012, C13, S-6: своё желание admin, попавшее в чужой открытый ему вишлист в обход L-7, в ответе отсутствует; желания владельца — с именем', async () => {
      const s = await setup();
      const own = await createWish(ctx, {
        family: s.family,
        profileId: s.users.admin.profileId,
      });
      await addToWishlist(ctx, { wishlistId: s.list.id, wishId: own.id, familyId: s.family.id });
      await byGiver(s);
      await byGuest(s, own);

      const response = await getSharedReservations(ctx, s.list.id, { cookie: s.cookies.admin });

      expect(reservationsOf(response)).toEqual([named(s.wish)]);
      expect(response.body).not.toContain(own.id);
    });
  });

  describe('состав и имя (FR-020, «Уточнения»)', () => {
    it('F6 T067 FR-020, Edge Cases: дарящий изменил имя через E-3 → admin видит новое, прежнего нет; имя гостя прежнее', async () => {
      const s = await setup();
      const other = await addWish(s);
      await byGiver(s);
      const { reservation: guest } = await byGuest(s, other, 'Борис');
      expect(await reservationsFor(ctx, s.list.id, s.cookies.admin)).toContainEqual(named(s.wish));

      const renamed = await send(
        ctx,
        'PATCH',
        '/api/me',
        { displayName: 'Борис Новый' },
        { cookie: s.cookies.giver },
      );
      expect(renamed.statusCode, renamed.body).toBe(200);

      expect(await reservationsFor(ctx, s.list.id, s.cookies.admin)).toEqual(
        byWishId([
          named(s.wish, 'Борис Новый'),
          {
            wishId: other.id,
            state: 'takenByGuest',
            reserverName: 'Борис',
            reservationId: guest.id,
            gifted: false,
          },
        ]),
      );
    });

    it('F6 T067 «Уточнения», R-5: удалённого, исключённого желания и желания другого вишлиста нет; имён их дарящих нет; броней нет — пустой массив', async () => {
      const s = await setup();
      expect(await reservationsFor(ctx, s.list.id, s.cookies.admin)).toEqual([]);

      const deleted = await addWish(s, { deletedAt: new Date() });
      const excluded = await createWish(ctx, {
        family: s.family,
        profileId: s.users.owner.profileId,
      });
      const elsewhere = await createOpenedWish(ctx, {
        family: s.family,
        profileId: s.users.owner.profileId,
        recipients: [s.users.admin],
      });
      await byGiver(s);
      for (const wish of [deleted, excluded, elsewhere.wish]) await byGuest(s, wish);

      const response = await getSharedReservations(ctx, s.list.id, { cookie: s.cookies.admin });
      expect(reservationsOf(response)).toEqual([named(s.wish)]);
      expect(response.body).not.toContain(GUEST_NAME);
      // Контроль: бронь соседнего вишлиста видна в нём самом.
      expect(await reservationsFor(ctx, elsewhere.list.id, s.cookies.admin)).toMatchObject([
        { wishId: elsewhere.wish.id, state: 'takenByGuest', reserverName: GUEST_NAME },
      ]);
    });

    it('F6 T067 ✅ Q-68: X-Profile-Id ребёнка admin и не UUID — ответ тот же, что без заголовка; mine — взрослого', async () => {
      const s = await setup();
      const child = await createChildProfile(ctx, s.family, s.users.admin);
      const other = await addWish(s);
      const own = await createReservation(ctx, { wish: s.wish, reserver: s.users.admin });
      await byGiver(s, other);
      const expected = byWishId([
        { wishId: s.wish.id, state: 'mine', reservationId: own.id, gifted: false },
        named(other),
      ]);

      for (const header of [{}, { profileId: child.profileId }, { profileId: 'not-a-uuid' }]) {
        const response = await getSharedReservations(ctx, s.list.id, {
          cookie: s.cookies.admin,
          ...header,
        });
        expect(reservationsOf(response)).toEqual(expected);
      }
    });
  });

  describe('доступ и роль (US5.8, FR-017, FR-021, N-SEC-06)', () => {
    it('F6 T067 FR-010, FR-017, ✅ Q-12, permissions.md: admin без доступа → 404 с бронью и без; после открытия вишлиста → 200 с именем', async () => {
      const s = await setup();
      const refused = () =>
        expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: s.cookies.coAdmin,
          request: { method: 'GET', url: sharedReservationsUrl(s.list.id) },
        });

      const free = await refused();
      await byGiver(s);
      expect((await refused()).body).toBe(free.body);

      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.list.id,
        profileId: s.users.coAdmin.profileId,
      });
      expect(await reservationsFor(ctx, s.list.id, s.cookies.coAdmin)).toEqual([named(s.wish)]);
    });

    it('F6 T067 US5.8, FR-021, N-SEC-06: роль admin снята E-11 → следующий запрос той же сессии — taken без имён, его брони прежние; роль возвращена → имена снова', async () => {
      const s = await setup();
      const [mine, guests] = [await addWish(s), await addWish(s)];
      const own = await createReservation(ctx, { wish: mine, reserver: s.users.admin });
      await byGiver(s);
      const { reservation: guest } = await byGuest(s, guests);
      const rows = await reservationRows(ctx);
      const read = () => getSharedReservations(ctx, s.list.id, { cookie: s.cookies.admin });
      const setRole = async (role: 'admin' | 'member') => {
        const response = await changeRole(
          ctx,
          s.users.admin.profileId,
          { role },
          { cookie: s.cookies.coAdmin },
        );
        expect(response.statusCode, response.body).toBe(200);
      };
      const asAdmin = byWishId([
        { wishId: mine.id, state: 'mine', reservationId: own.id, gifted: false },
        named(s.wish),
        {
          wishId: guests.id,
          state: 'takenByGuest',
          reserverName: GUEST_NAME,
          reservationId: guest.id,
          gifted: false,
        },
      ]);
      expect(reservationsOf(await read())).toEqual(asAdmin);

      await setRole('member');

      const demoted = await read();
      expect(reservationsOf(demoted)).toEqual(
        byWishId([
          { wishId: mine.id, state: 'mine', reservationId: own.id, gifted: false },
          { wishId: s.wish.id, state: 'taken', gifted: false },
          { wishId: guests.id, state: 'taken', gifted: false },
        ]),
      );
      for (const hidden of ['Борис', GUEST_NAME, guest.id]) {
        expect(demoted.body).not.toContain(hidden);
      }
      expect(await reservationRows(ctx)).toEqual(rows);
      const list = await getMyReservations(ctx, { cookie: s.cookies.admin });
      expect(list.json<unknown>()).toMatchObject({
        reservations: [{ id: own.id, status: 'available' }],
      });

      await setRole('admin');
      expect(reservationsOf(await read())).toEqual(asAdmin);
    });
  });

  // F9 T039. Источник: specs/011-gift-history/tasks.md T039; spec.md US4.4, FR-017, FR-031, FR-041,
  // SC-005; contracts/api.md SH-3, «Типы»; AC-8, D-47.
  describe('F9 T039: имена в архиве (FR-017, SC-005)', () => {
    it('F9 T039 US4.4, FR-017, FR-031, FR-041, SC-005, AC-8: admin с доступом — имя участника без id, имя гостя с id, обезличенная taken без id, своя mine — подаренная и активная с gifted: false, активная участника с gifted: false; получателю имён нет; admin без доступа → 404', async () => {
      const s = await setup();
      const by = { family: s.family, profileId: s.users.owner.profileId };
      const wish = () => createWish(ctx, by);
      const wishes = [
        await wish(),
        await wish(),
        await wish(),
        await wish(),
        await wish(),
        await wish(),
      ] as const;
      const [byMember, guests, nameless, mine, active, mineActive] = wishes;
      const { list, link } = await createArchivedList(ctx, {
        ...by,
        wishes,
        recipients: [s.users.admin, s.users.giver, s.users.recipient],
      });
      const status = 'gifted' as const;
      const { giver, admin } = s.users;
      const member = await createReservation(ctx, {
        wish: byMember,
        reserver: giver,
        createdAt: RESERVED_AT,
        status,
      });
      const { reservation: guest } = await createGuestReservation(ctx, {
        wish: guests,
        link,
        guestName: GUEST_NAME,
        status,
      });
      const anonymous = await createReservation(ctx, { wish: nameless, reserver: null, status });
      const own = await createReservation(ctx, { wish: mine, reserver: admin, status });
      await createReservation(ctx, { wish: active, reserver: giver });
      const ownActive = await createReservation(ctx, { wish: mineActive, reserver: admin });

      const response = await getSharedReservations(ctx, list.id, { cookie: s.cookies.admin });
      expect(reservationsOf(response)).toEqual(
        byWishId([
          { ...named(byMember), gifted: true },
          {
            wishId: guests.id,
            state: 'takenByGuest',
            reserverName: GUEST_NAME,
            reservationId: guest.id,
            gifted: true,
          },
          { wishId: nameless.id, state: 'taken', gifted: true },
          { wishId: mine.id, state: 'mine', reservationId: own.id, gifted: true },
          named(active),
          {
            wishId: mineActive.id,
            state: 'mine',
            reservationId: ownActive.id,
            gifted: false,
          },
        ]),
      );
      for (const hidden of [member.id, anonymous.id, giver.profileId, '2026-03-04']) {
        expect(response.body).not.toContain(hidden);
      }

      const plain = await getSharedReservations(ctx, list.id, { cookie: s.cookies.recipient });
      expect(reservationsOf(plain)).toHaveLength(6);
      for (const name of ['Борис', GUEST_NAME, 'Галина']) expect(plain.body).not.toContain(name);
      const refused = await getSharedReservations(ctx, list.id, { cookie: s.cookies.coAdmin });
      expect(refused.statusCode).toBe(404);
    });
  });
});
