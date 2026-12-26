import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  createGuestReservation,
  createReservation,
  createShareLink,
  createTwoFamilies,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
  type TestWish,
  type TestWishlist,
  createWish,
} from '../../test/factories.js';
import { send } from '../../test/family-requests.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';
import {
  cancelReservation,
  createOpenedWish,
  expectNoContent,
  expectRefusal,
  reservationRows,
  reservationsFor,
  reserve,
} from '../../test/reservation-requests.js';
import { createArchivedList } from '../../test/archive.js';
import { expectEnvelope } from '../../test/http.js';

// F6 T024, RS-3 `DELETE /api/reservations/:reservationId`, своя бронь. Источник:
// specs/010-reservations/tasks.md T024; spec.md US1 (сценарий 3), Edge Cases, FR-007, FR-008, FR-036,
// FR-043, FR-050, SC-007; contracts/api.md RS-3, «Порядок отказов», «Уточнения», «Изоляция»;
// research.md R-4, R-7, R-10; D-41; docs/permissions.md, «Видеть и отменить свою бронь», «Отменить
// чужую…»; N-SEC-01, N-SEC-02, N-SEC-13. Отмена гостевой брони admin и управляющим — T074.
// Роута нет — ответ тоже 404: рядом с каждым отказом — 204 дарящему.

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const FOREIGN_ORIGIN = 'https://evil.example.com';

type Who = 'admin' | 'owner' | 'giver' | 'second' | 'outsider';
type Setup = {
  family: TestFamily;
  users: Record<Who, TestUser>;
  cookies: Record<Who, string>;
  // Вишлист `owner`, открыт `giver`, `second` и `admin`; `outsider` доступа не имеет.
  list: TestWishlist;
  wish: TestWish;
};

describe('F6 T024 RS-3: отмена своей брони', () => {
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
    const second = await addMember(ctx, family, { displayName: 'Вера' });
    const outsider = await addMember(ctx, family, { displayName: 'Денис' });
    const cookies = {
      admin: await sessionCookie(ctx, admin),
      owner: await sessionCookie(ctx, owner),
      giver: await sessionCookie(ctx, giver),
      second: await sessionCookie(ctx, second),
      outsider: await sessionCookie(ctx, outsider),
    };
    const { list, wish } = await createOpenedWish(ctx, {
      family,
      profileId: owner.profileId,
      recipients: [giver, second, admin],
    });

    return { family, users: { admin, owner, giver, second, outsider }, cookies, list, wish };
  }

  describe('успех (US1.3, FR-007, FR-008, SC-007)', () => {
    it('F6 T024 US1.3, FR-008, SC-007: дарящий → 204 без тела, строки нет, чужая бронь прежняя; у обоих свободно; второй бронирует → 204', async () => {
      const s = await setup();
      const other = await createOpenedWish(ctx, {
        family: s.family,
        profileId: s.users.owner.profileId,
        recipients: [s.users.second],
      });
      const kept = await createReservation(ctx, { wish: other.wish, reserver: s.users.second });
      const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });
      expect(await reservationsFor(ctx, s.list.id, s.cookies.second)).toHaveLength(1);

      const response = await cancelReservation(ctx, row.id, { cookie: s.cookies.giver });

      expectNoContent(response);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(await reservationRows(ctx)).toEqual([kept]);
      for (const who of ['giver', 'second'] as const) {
        expect(await reservationsFor(ctx, s.list.id, s.cookies[who])).toEqual([]);
      }
      expectNoContent(await reserve(ctx, s.wish.id, { cookie: s.cookies.second }));
      expect(await reservationsFor(ctx, s.list.id, s.cookies.giver)).toEqual([
        { wishId: s.wish.id, state: 'taken', gifted: false },
      ]);
    });

    it('F6 T024 FR-007, ✅ Q-12: admin отменяет свою бронь → 204', async () => {
      const s = await setup();
      const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.admin });

      expectNoContent(await cancelReservation(ctx, row.id, { cookie: s.cookies.admin }));
      expect(await reservationRows(ctx)).toEqual([]);
    });

    it.each(['без X-Profile-Id', 'с X-Profile-Id ребёнка', 'с X-Profile-Id не UUID'])(
      'F6 T024 FR-007, ✅ Q-68: управляющий отменяет свою бронь желания ребёнка %s → 204',
      async (title) => {
        const s = await setup();
        const child = await createChildProfile(ctx, s.family, s.users.giver);
        const { wish } = await createOpenedWish(ctx, {
          family: s.family,
          profileId: child.profileId,
          recipients: [],
        });
        const row = await createReservation(ctx, { wish, reserver: s.users.giver });
        const header =
          title === 'без X-Profile-Id'
            ? {}
            : { profileId: title.endsWith('ребёнка') ? child.profileId : 'not-a-uuid' };

        expectNoContent(
          await cancelReservation(ctx, row.id, { cookie: s.cookies.giver, ...header }),
        );
        expect(await reservationRows(ctx)).toEqual([]);
      },
    );
  });

  describe('желание больше не видно дарящему (FR-043, D-41)', () => {
    it.each([
      [
        'доступ отозван (L-13)',
        (s: Setup) => `/api/wishlists/${s.list.id}/shares/${s.users.giver.profileId}`,
      ],
      ['желание исключено (L-8)', (s: Setup) => `/api/wishlists/${s.list.id}/wishes/${s.wish.id}`],
      ['желание удалено (W-5)', (s: Setup) => `/api/wishes/${s.wish.id}`],
      ['вишлист удалён (L-5)', (s: Setup) => `/api/wishlists/${s.list.id}`],
    ] as const)(
      'F6 T024 FR-043, D-41, permissions.md «после потери доступа»: %s → отмена 204, строки нет; снова забронировать нельзя — 404',
      async (_title, urlOf) => {
        const s = await setup();
        const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });
        const change = await send(ctx, 'DELETE', urlOf(s), undefined, {
          cookie: s.cookies.owner,
        });
        expect(change.statusCode, change.body).toBe(204);
        expect(await reservationRows(ctx)).toEqual([row]);

        expectNoContent(await cancelReservation(ctx, row.id, { cookie: s.cookies.giver }));

        expect(await reservationRows(ctx)).toEqual([]);
        expectRefusal(await reserve(ctx, s.wish.id, { cookie: s.cookies.giver }), 404, 'NOT_FOUND');
      },
    );
  });

  describe('отказы: одинаковый 404 (FR-036, R-10)', () => {
    it('F6 T024 Edge Cases, «Уточнения»: первая отмена → 204, повторная → 404', async () => {
      const s = await setup();
      const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });
      const cancel = () => cancelReservation(ctx, row.id, { cookie: s.cookies.giver });

      expectNoContent(await cancel());
      expectRefusal(await cancel(), 404, 'NOT_FOUND');
    });

    it.each(['second', 'admin', 'owner', 'outsider'] as const)(
      'F6 T024 FR-036, permissions.md «Отменить чужую бронь участника»: %s → 404, бронь прежняя; дарящий → 204',
      async (who) => {
        const s = await setup();
        const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: s.cookies[who],
          request: {
            method: 'DELETE',
            url: `/api/reservations/${row.id}`,
            headers: { origin: ctx.config.appUrl },
          },
        });
        expectNoContent(await cancelReservation(ctx, row.id, { cookie: s.cookies.giver }));
      },
    );

    it('F6 T024 FR-036, R-RES-09: управляющий отменяет чужую бронь участника на желание ребёнка → 404; дарящий → 204', async () => {
      const s = await setup();
      const child = await createChildProfile(ctx, s.family, s.users.outsider);
      const { wish } = await createOpenedWish(ctx, {
        family: s.family,
        profileId: child.profileId,
        recipients: [s.users.giver],
      });
      const row = await createReservation(ctx, { wish, reserver: s.users.giver });

      for (const header of [{}, { profileId: child.profileId }]) {
        expectRefusal(
          await cancelReservation(ctx, row.id, { cookie: s.cookies.outsider, ...header }),
          404,
          'NOT_FOUND',
        );
      }
      expect(await reservationRows(ctx)).toEqual([row]);
      expectNoContent(await cancelReservation(ctx, row.id, { cookie: s.cookies.giver }));
    });

    it('F6 T024 FR-036, permissions.md «Отменить чужую гостевую бронь»: получатель без роли admin, владелец и member без доступа → 404, бронь гостя прежняя', async () => {
      const s = await setup();
      const link = await createShareLink(ctx, { family: s.family, wishlistId: s.list.id });
      const { reservation: row } = await createGuestReservation(ctx, {
        wish: s.wish,
        link,
        guestName: 'Тётя Зоя',
      });

      for (const who of ['giver', 'owner', 'outsider'] as const) {
        expectRefusal(
          await cancelReservation(ctx, row.id, { cookie: s.cookies[who] }),
          404,
          'NOT_FOUND',
        );
      }
      expect(await reservationRows(ctx)).toEqual([row]);

      // Контроль: своя бронь того же получателя отменяется.
      const own = await createOpenedWish(ctx, {
        family: s.family,
        profileId: s.users.owner.profileId,
        recipients: [s.users.giver],
      });
      const mine = await createReservation(ctx, { wish: own.wish, reserver: s.users.giver });
      expectNoContent(await cancelReservation(ctx, mine.id, { cookie: s.cookies.giver }));
    });

    it('F6 T024 «Порядок отказов»: несуществующий и неверный :reservationId → 404 с одинаковым телом, БД без изменений; своя бронь → 204', async () => {
      const s = await setup();
      const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });
      const before = await dbSnapshot(ctx.db);

      for (const id of [
        UNKNOWN_ID,
        // Идентификатор желания — не брони.
        s.wish.id,
        'not-a-uuid',
        `${UNKNOWN_ID}0`,
        encodeURIComponent("' OR 1=1 --"),
        'a'.repeat(100),
      ]) {
        expectRefusal(
          await cancelReservation(ctx, id, { cookie: s.cookies.giver }),
          404,
          'NOT_FOUND',
        );
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectNoContent(await cancelReservation(ctx, row.id, { cookie: s.cookies.giver }));
    });

    it.each(['member', 'admin'] as const)(
      'F6 T024 N-SEC-02, FR-049: %s семьи А отменяет бронь семьи Б → 404, БД без изменений; дарящий семьи Б → 204',
      async (role) => {
        const { a, b } = await createTwoFamilies(ctx);
        const { wish } = await createOpenedWish(ctx, {
          family: b.family,
          profileId: b.admin.profileId,
          recipients: [b.member],
        });
        const row = await createReservation(ctx, { wish, reserver: b.member });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[role]),
          request: {
            method: 'DELETE',
            url: `/api/reservations/${row.id}`,
            headers: { origin: ctx.config.appUrl },
          },
        });
        expectNoContent(
          await cancelReservation(ctx, row.id, { cookie: await sessionCookie(ctx, b.member) }),
        );
      },
    );
  });

  describe('Origin и сессия (FR-050, N-SEC-13)', () => {
    it.each([
      ['чужой Origin', { origin: FOREIGN_ORIGIN }, 403, 'ORIGIN_NOT_ALLOWED'],
      ['нет Origin', { origin: null }, 403, 'ORIGIN_NOT_ALLOWED'],
      ['нет сессии', { cookie: '' }, 401, 'UNAUTHENTICATED'],
    ] as const)(
      'F6 T024 FR-050, N-SEC-01, N-SEC-13: %s → отказ раньше формата :reservationId, бронь прежняя; дарящий → 204',
      async (_title, overrides, status, code) => {
        const s = await setup();
        const row = await createReservation(ctx, { wish: s.wish, reserver: s.users.giver });

        for (const id of [row.id, 'not-a-uuid']) {
          expectRefusal(
            await cancelReservation(ctx, id, { cookie: s.cookies.giver, ...overrides }),
            status,
            code,
          );
        }
        expect(await reservationRows(ctx)).toEqual([row]);
        expectNoContent(await cancelReservation(ctx, row.id, { cookie: s.cookies.giver }));
      },
    );
  });

  // F9 T040. Источник: specs/011-gift-history/tasks.md T040; spec.md US5.1, US5.5, US4.2, FR-031,
  // FR-032, FR-034, FR-035; contracts/api.md RS-3; docs/permissions.md, «Снять „Подарено“»; AC-6, D-43,
  // D-47, SC-006.
  describe('F9 T040: «Не подарил(а)» и отмена в архиве (FR-031, FR-032, FR-034)', () => {
    // Архивный вишлист `owner`, открыт `giver`, `second` и `admin`; первое желание подарил `giver`,
    // второе он забронировал. `coAdmin` — без доступа.
    async function setupArchive() {
      const s = await setup();
      const by = { family: s.family, profileId: s.users.owner.profileId };
      const [gift, booked] = [await createWish(ctx, by), await createWish(ctx, by)];
      const { list: archive } = await createArchivedList(ctx, {
        ...by,
        wishes: [gift, booked],
        recipients: [s.users.giver, s.users.second, s.users.admin],
      });
      const coAdmin = await addMember(ctx, s.family, { role: 'admin' });

      return {
        ...s,
        archive,
        gift,
        coAdminCookie: await sessionCookie(ctx, coAdmin),
        gifted: await createReservation(ctx, {
          wish: gift,
          reserver: s.users.giver,
          status: 'gifted',
        }),
        active: await createReservation(ctx, { wish: booked, reserver: s.users.giver }),
      };
    }

    type ArchiveSetup = Awaited<ReturnType<typeof setupArchive>>;

    const giftedForOwner = async (s: Setup, wishId: string) => {
      const response = await send(ctx, 'GET', `/api/wishes/${wishId}`, undefined, {
        cookie: s.cookies.owner,
      });
      expect(response.statusCode, response.body).toBe(200);
      return response.json<{ gifted: boolean }>().gifted;
    };

    it('F9 T040 US5.1, AC-6, FR-032, FR-034, FR-035, D-43, SC-006: дарящий → 204, строки нет, повтор → 404; у владельца отметки нет; L-7 и RS-1 другого получателя проходят', async () => {
      const s = await setupArchive();
      const include = () =>
        send(
          ctx,
          'POST',
          `/api/wishlists/${s.list.id}/wishes`,
          { wishIds: [s.gift.id] },
          { cookie: s.cookies.owner },
        );
      expect(await giftedForOwner(s, s.gift.id)).toBe(true);
      expectEnvelope(await include(), 409, 'WISH_GIFTED');

      expectNoContent(await cancelReservation(ctx, s.gifted.id, { cookie: s.cookies.giver }));
      expectRefusal(
        await cancelReservation(ctx, s.gifted.id, { cookie: s.cookies.giver }),
        404,
        'NOT_FOUND',
      );

      expect(await reservationRows(ctx)).toEqual([s.active]);
      expect(await giftedForOwner(s, s.gift.id)).toBe(false);
      expect((await include()).statusCode).toBe(204);
      expectNoContent(await reserve(ctx, s.gift.id, { cookie: s.cookies.second }));
    });

    it('F9 T040 US4.2, FR-031: активная бронь в архиве — дарящий отменяет, 204; подаренная прежняя', async () => {
      const s = await setupArchive();

      expectNoContent(await cancelReservation(ctx, s.active.id, { cookie: s.cookies.giver }));

      expect(await reservationRows(ctx)).toEqual([s.gifted]);
    });

    it.each([
      [
        'доступ отозван (L-13)',
        (s: ArchiveSetup) => `/api/wishlists/${s.archive.id}/shares/${s.users.giver.profileId}`,
      ],
      ['вишлист удалён (L-5)', (s: ArchiveSetup) => `/api/wishlists/${s.archive.id}`],
      ['желание удалено (W-5)', (s: ArchiveSetup) => `/api/wishes/${s.gift.id}`],
    ] as const)(
      'F9 T040 FR-032, D-41: %s → дарящий снимает «подарено», 204, строки нет',
      async (_title, urlOf) => {
        const s = await setupArchive();
        const change = await send(ctx, 'DELETE', urlOf(s), undefined, { cookie: s.cookies.owner });
        expect(change.statusCode, change.body).toBe(204);

        expectNoContent(await cancelReservation(ctx, s.gifted.id, { cookie: s.cookies.giver }));
        expect(await reservationRows(ctx)).toEqual([s.active]);
      },
    );

    it('F9 T040 US5.5, FR-034, FR-035, D-47, матрица «Снять „Подарено“»: подаренную участником — admin с доступом и без, другой получатель, владелец, член семьи, другая семья → 404, как у несуществующей, БД прежняя; дарящий → 204', async () => {
      const s = await setupArchive();
      const foreign = await sessionCookie(ctx, (await createFamily(ctx)).admin);
      const before = await dbSnapshot(ctx.db);
      const unknown = await cancelReservation(ctx, UNKNOWN_ID, { cookie: s.cookies.second });

      for (const [who, cookie] of [
        ['admin с доступом', s.cookies.admin],
        ['admin без доступа', s.coAdminCookie],
        ['другой получатель', s.cookies.second],
        ['владелец', s.cookies.owner],
        ['член семьи без доступа', s.cookies.outsider],
        ['admin другой семьи', foreign],
      ] as const) {
        const response = await cancelReservation(ctx, s.gifted.id, { cookie });
        expect([response.statusCode, response.body], who).toEqual([404, unknown.body]);
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectNoContent(await cancelReservation(ctx, s.gifted.id, { cookie: s.cookies.giver }));
    });

    it('F9 T040 US5.5, FR-034, D-47: управляющий — подаренное участником желание ребёнка → 404 с профилем ребёнка и без; дарящий → 204', async () => {
      const s = await setup();
      const child = await createChildProfile(ctx, s.family, s.users.outsider);
      const wish = await createWish(ctx, { family: s.family, profileId: child.profileId });
      await createArchivedList(ctx, {
        family: s.family,
        profileId: child.profileId,
        wishes: [wish],
        recipients: [s.users.giver],
      });
      const row = await createReservation(ctx, {
        wish,
        reserver: s.users.giver,
        status: 'gifted',
      });

      for (const header of [{}, { profileId: child.profileId }]) {
        expectRefusal(
          await cancelReservation(ctx, row.id, { cookie: s.cookies.outsider, ...header }),
          404,
          'NOT_FOUND',
        );
      }
      expect(await reservationRows(ctx)).toEqual([row]);
      expectNoContent(await cancelReservation(ctx, row.id, { cookie: s.cookies.giver }));
    });
  });
});
