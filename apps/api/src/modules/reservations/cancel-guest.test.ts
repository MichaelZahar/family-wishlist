import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { LOCK_STATEMENT_TIMEOUT, LOCK_TIMEOUT } from '../../db/lock-limits.js';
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
  type TestWish,
  type TestUser,
} from '../../test/factories.js';
import { changeRole, send } from '../../test/family-requests.js';
import {
  getGuestReservation,
  getReservedWishes,
  reservedWishIds,
  revokeLink,
  stableResponse,
} from '../../test/guest-reservation-requests.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';
import { comparable, reservationBytes, withQueries } from '../../test/owner-privacy.js';
import {
  cancelReservation,
  createOpenedWish,
  expectNoContent,
  expectRefusal,
  reservationRows,
  reservationsFor,
  type ReservationRequestOptions,
  reserve,
} from '../../test/reservation-requests.js';
import { withSettingsProbe } from '../../test/settings-probe.js';
import { pauseTransaction, type TxGate, waitForLockWaitOrSettle } from '../../test/tx-gate.js';
import { createArchivedList } from '../../test/archive.js';
import { reservation } from '../../db/schema/index.js';

// F6 T074, RS-3 `DELETE /api/reservations/:reservationId`, чужая бронь. Источник:
// specs/010-reservations/tasks.md T074; spec.md US6 (сценарии 4–8), FR-012, FR-013, FR-014,
// FR-035…FR-037, AC-11, AC-21; contracts/api.md RS-3, «Уточнения»; research.md R-4, R-7, S-6; D-05, D-43;
// docs/permissions.md, «Отменить чужую гостевую бронь», «Отменить чужую бронь участника»; N-SEC-02.
// Отказ — тот же 404, что у несуществующей брони: рядом с каждым — 204 субъекту с правом.

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const GUEST_NAME = 'Тётя Зоя';
const RESERVATION_DELETE = /^delete from "reservation"/i;

type Who = 'admin' | 'coAdmin' | 'owner' | 'recipient' | 'outsider';

describe('F6 T074 RS-3: отмена чужой брони', () => {
  let ctx: TestApp;
  let gate: TxGate | undefined;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    gate?.restore();
    gate = undefined;
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Вишлист `owner` открыт `admin` и `recipient` и по ссылке; `coAdmin` и `outsider` доступа не имеют.
  async function setup(ownerRole: 'member' | 'admin' = 'member') {
    const { family, admin } = await createFamily(ctx, { admin: { displayName: 'Галина' } });
    const coAdmin = await addMember(ctx, family, { displayName: 'Елена', role: 'admin' });
    const owner = await addMember(ctx, family, { displayName: 'Анна', role: ownerRole });
    const recipient = await addMember(ctx, family, { displayName: 'Вера' });
    const outsider = await addMember(ctx, family, { displayName: 'Денис' });
    const { list, wish } = await createOpenedWish(ctx, {
      family,
      profileId: owner.profileId,
      recipients: [admin, recipient],
    });
    const link = await createShareLink(ctx, { family, wishlistId: list.id });

    return {
      family,
      users: { admin, coAdmin, owner, recipient, outsider },
      cookies: {
        admin: await sessionCookie(ctx, admin),
        coAdmin: await sessionCookie(ctx, coAdmin),
        owner: await sessionCookie(ctx, owner),
        recipient: await sessionCookie(ctx, recipient),
        outsider: await sessionCookie(ctx, outsider),
      } satisfies Record<Who, string>,
      list,
      wish,
      link,
    };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  // «Маша» под управлением `outsider`: её вишлист открыт `recipient` и по ссылке.
  async function setupChild(s: Setup) {
    const child = await createChildProfile(ctx, s.family, s.users.outsider, 'Маша');
    const { list, wish } = await createOpenedWish(ctx, {
      family: s.family,
      profileId: child.profileId,
      recipients: [s.users.recipient],
    });

    return {
      child,
      list,
      wish,
      link: await createShareLink(ctx, { family: s.family, wishlistId: list.id }),
    };
  }

  const book = (s: Pick<Setup, 'link'>, wish: TestWish) =>
    createGuestReservation(ctx, { wish, link: s.link, guestName: GUEST_NAME });

  // Отказ: тот же ответ и те же запросы к БД, что у несуществующей брони; строки брони побайтно
  // прежние, БД не изменилась.
  async function expectSameRefusal(
    reservationId: string,
    options: ReservationRequestOptions,
  ): Promise<void> {
    const bytes = await reservationBytes(ctx);
    const before = await dbSnapshot(ctx.db);
    const attempt = async (id: string) => {
      const { result, queries } = await withQueries(() => cancelReservation(ctx, id, options));
      expect(result.statusCode, result.body).toBe(404);
      expectRefusal(result, 404, 'NOT_FOUND');
      return { response: comparable(result, {}), queries };
    };

    const existing = await attempt(reservationId);

    expect(existing).toEqual(await attempt(UNKNOWN_ID));
    expect(await reservationBytes(ctx)).toEqual(bytes);
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  }

  describe('admin-получатель отменяет гостевую бронь (US6.5, FR-035, AC-21)', () => {
    it('F6 T074 US6.5, FR-035, FR-037, D-43, AC-21: admin → 204 без тела, строки нет, другие брони прежние; имени и хеша в БД нет; G-4 гостя → 404 без имени отменившего, как у неизвестного токена; желание свободно и бронируется', async () => {
      const s = await setup();
      const other = await createOpenedWish(ctx, {
        family: s.family,
        profileId: s.users.owner.profileId,
        recipients: [s.users.recipient],
      });
      const kept = await createReservation(ctx, {
        wish: other.wish,
        reserver: s.users.recipient,
      });
      const guest = await book(s, s.wish);
      expect((await getGuestReservation(ctx, { token: guest.token })).statusCode).toBe(200);

      const response = await cancelReservation(ctx, guest.reservation.id, {
        cookie: s.cookies.admin,
      });

      expectNoContent(response);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(await reservationRows(ctx)).toEqual([kept]);
      const stored = JSON.stringify(await dbSnapshot(ctx.db));
      expect(stored.includes(GUEST_NAME), 'имя гостя в БД').toBe(false);
      expect(stored.includes(guest.reservation.guestTokenHash!), 'хеш токена в БД').toBe(false);

      const gone = await getGuestReservation(ctx, { token: guest.token });
      expectRefusal(gone, 404, 'NOT_FOUND');
      expect(stableResponse(gone)).toEqual(stableResponse(await getGuestReservation(ctx)));
      expect(await reservationsFor(ctx, s.list.id, s.cookies.recipient)).toEqual([]);
      expect(reservedWishIds(await getReservedWishes(ctx, { token: s.link.token }))).toEqual([]);
      expectNoContent(await reserve(ctx, s.wish.id, { cookie: s.cookies.recipient }));
    });

    it.each([
      ['ссылка гостя отозвана', (s: Setup) => revokeLink(ctx, s.link)],
      [
        'желание исключено из вишлиста ссылки, но входит в другой, открытый admin',
        async (s: Setup) => {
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
            profileId: s.users.admin.profileId,
          });
          const removed = await send(
            ctx,
            'DELETE',
            `/api/wishlists/${s.list.id}/wishes/${s.wish.id}`,
            undefined,
            { cookie: s.cookies.owner },
          );
          expect(removed.statusCode, removed.body).toBe(204);
        },
      ],
    ] as const)(
      'F6 T074 FR-035, R-7: %s — право admin от ссылки не зависит → 204, строки нет',
      async (_title, change) => {
        const s = await setup();
        const guest = await book(s, s.wish);
        await change(s);

        expectNoContent(
          await cancelReservation(ctx, guest.reservation.id, { cookie: s.cookies.admin }),
        );
        expect(await reservationRows(ctx)).toEqual([]);
      },
    );
  });

  describe('управляющий отменяет гостевую бронь желания ребёнка (US6.7, FR-035)', () => {
    it.each([
      ['member без X-Profile-Id', 'member', false],
      ['member с X-Profile-Id ребёнка', 'member', true],
      ['admin без доступа к вишлисту', 'admin', false],
    ] as const)(
      'F6 T074 US6.7, FR-035, ✅ Q-68, ✅ Q-101: управляющий-%s → 204, строки нет; G-4 гостя → 404',
      async (_title, role, withHeader) => {
        const s = await setup();
        if (role === 'admin') {
          const changed = await changeRole(
            ctx,
            s.users.outsider.profileId,
            { role },
            { cookie: s.cookies.admin },
          );
          expect(changed.statusCode).toBe(200);
        }
        const c = await setupChild(s);
        const guest = await book(c, c.wish);

        expectNoContent(
          await cancelReservation(ctx, guest.reservation.id, {
            cookie: s.cookies.outsider,
            ...(withHeader ? { profileId: c.child.profileId } : {}),
          }),
        );
        expect(await reservationRows(ctx)).toEqual([]);
        expectRefusal(await getGuestReservation(ctx, { token: guest.token }), 404, 'NOT_FOUND');
      },
    );

    it('F6 T074 FR-021, FR-035, FR-036, N-SEC-06: после CH-4 прежний управляющий → 404, бронь прежняя; новый → 204', async () => {
      const s = await setup();
      const c = await setupChild(s);
      const guest = await book(c, c.wish);
      const changed = await send(
        ctx,
        'PUT',
        `/api/family/children/${c.child.profileId}/manager`,
        { managerProfileId: s.users.recipient.profileId },
        { cookie: s.cookies.admin },
      );
      expect(changed.statusCode, changed.body).toBe(200);

      for (const header of [{}, { profileId: c.child.profileId }]) {
        await expectSameRefusal(guest.reservation.id, { cookie: s.cookies.outsider, ...header });
      }
      expectNoContent(
        await cancelReservation(ctx, guest.reservation.id, { cookie: s.cookies.recipient }),
      );
    });
  });

  describe('владелец: ответ с бронью и без одинаков (US6.4, US6.6, FR-012, FR-013, D-05, S-6)', () => {
    it.each([
      ['member', false],
      ['member', true],
      ['admin', false],
      ['admin', true],
    ] as const)(
      'F6 T074 US6.4, US6.6, AC-11, AC-21, FR-013, D-05, S-6: владелец-%s, доступ к своему вишлисту в обход L-12 — %s: гостевая бронь своего желания → 404, как у несуществующей; admin-получатель → 204',
      async (role, selfShared) => {
        const s = await setup(role);
        if (selfShared) {
          await shareWishlist(ctx, {
            family: s.family,
            wishlistId: s.list.id,
            profileId: s.users.owner.profileId,
          });
        }
        const guest = await book(s, s.wish);

        await expectSameRefusal(guest.reservation.id, { cookie: s.cookies.owner });

        expectNoContent(
          await cancelReservation(ctx, guest.reservation.id, { cookie: s.cookies.admin }),
        );
      },
    );

    it('F6 T074 US6.6, D-05, S-6: желание admin попало в обход L-7 в чужой открытый ему вишлист и в вишлист его ребёнка → 404, как у несуществующей; гостевая бронь желания владельца того же вишлиста → 204', async () => {
      const s = await setup();
      const child = await createChildProfile(ctx, s.family, s.users.admin);
      const childList = await createWishlist(ctx, {
        family: s.family,
        profileId: child.profileId,
      });
      const own = await createWish(ctx, {
        family: s.family,
        profileId: s.users.admin.profileId,
      });
      for (const list of [s.list, childList]) {
        await addToWishlist(ctx, { wishlistId: list.id, wishId: own.id, familyId: s.family.id });
      }
      const mine = await book(s, own);
      const foreign = await book(s, s.wish);

      for (const header of [{}, { profileId: child.profileId }]) {
        await expectSameRefusal(mine.reservation.id, { cookie: s.cookies.admin, ...header });
      }
      expectNoContent(
        await cancelReservation(ctx, foreign.reservation.id, { cookie: s.cookies.admin }),
      );
      expect(await reservationRows(ctx)).toEqual([mine.reservation]);
    });
  });

  describe('нет права на гостевую бронь (US6.4, FR-036, permissions.md)', () => {
    it.each([
      ['Получатель', 'recipient'],
      ['Член семьи', 'outsider'],
      ['admin без доступа', 'coAdmin'],
    ] as const)(
      'F6 T074 US6.4, FR-036, AC-11, permissions.md «%s» → 404, как у несуществующей, бронь прежняя; admin-получатель → 204',
      async (_title, who) => {
        const s = await setup();
        const guest = await book(s, s.wish);

        await expectSameRefusal(guest.reservation.id, { cookie: s.cookies[who] });

        expectNoContent(
          await cancelReservation(ctx, guest.reservation.id, { cookie: s.cookies.admin }),
        );
      },
    );

    it('F6 T074 FR-036, permissions.md «Отменить чужую гостевую бронь»: желание ребёнка — получатель и admin без доступа → 404; вишлист открыт admin → 204', async () => {
      const s = await setup();
      const c = await setupChild(s);
      const guest = await book(c, c.wish);

      for (const who of ['recipient', 'admin'] as const) {
        for (const header of [{}, { profileId: c.child.profileId }]) {
          await expectSameRefusal(guest.reservation.id, { cookie: s.cookies[who], ...header });
        }
      }
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: c.list.id,
        profileId: s.users.admin.profileId,
      });
      expectNoContent(
        await cancelReservation(ctx, guest.reservation.id, { cookie: s.cookies.admin }),
      );
    });

    it('F6 T074 FR-036, R-7: управляющий-member, которому открыт чужой вишлист, → 404 на гостевую бронь в нём; на бронь желания ребёнка → 204', async () => {
      const s = await setup();
      const c = await setupChild(s);
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.list.id,
        profileId: s.users.outsider.profileId,
      });
      const foreign = await book(s, s.wish);
      const own = await book(c, c.wish);

      for (const header of [{}, { profileId: c.child.profileId }]) {
        await expectSameRefusal(foreign.reservation.id, {
          cookie: s.cookies.outsider,
          ...header,
        });
      }
      expectNoContent(
        await cancelReservation(ctx, own.reservation.id, { cookie: s.cookies.outsider }),
      );
    });

    it('F6 T074 FR-035, N-SEC-06: роль admin снята E-11 → 404, бронь прежняя; роль возвращена → 204', async () => {
      const s = await setup();
      const guest = await book(s, s.wish);
      const setRole = async (role: 'admin' | 'member') => {
        const response = await changeRole(
          ctx,
          s.users.admin.profileId,
          { role },
          { cookie: s.cookies.coAdmin },
        );
        expect(response.statusCode, response.body).toBe(200);
      };

      await setRole('member');
      await expectSameRefusal(guest.reservation.id, { cookie: s.cookies.admin });
      await setRole('admin');
      expectNoContent(
        await cancelReservation(ctx, guest.reservation.id, { cookie: s.cookies.admin }),
      );
    });

    it.each([
      ['желание удалено, W-5', (_listId: string, wishId: string) => `/api/wishes/${wishId}`],
      [
        'желание исключено, L-8',
        (listId: string, wishId: string) => `/api/wishlists/${listId}/wishes/${wishId}`,
      ],
      ['вишлист удалён, L-5', (listId: string) => `/api/wishlists/${listId}`],
    ] as const)(
      'F6 T074 R-7, «Уточнения» RS-3: %s — желание не видно: admin и управляющий → 404, брони прежние; до этого тот же запрос на соседнюю бронь → 204',
      async (_title, urlOf) => {
        const s = await setup();
        const c = await setupChild(s);
        const cases = [
          {
            list: s.list,
            link: s.link,
            wish: s.wish,
            ownerId: s.users.owner.profileId,
            actor: s.cookies.admin,
            owner: { cookie: s.cookies.owner },
          },
          {
            list: c.list,
            link: c.link,
            wish: c.wish,
            ownerId: c.child.profileId,
            actor: s.cookies.outsider,
            owner: { cookie: s.cookies.outsider, profileId: c.child.profileId },
          },
        ];

        for (const { list, link, wish, ownerId, actor, owner } of cases) {
          const guest = await book({ link }, wish);
          const twin = await createWish(ctx, { family: s.family, profileId: ownerId });
          await addToWishlist(ctx, {
            wishlistId: list.id,
            wishId: twin.id,
            familyId: s.family.id,
          });
          const visible = await book({ link }, twin);
          expectNoContent(await cancelReservation(ctx, visible.reservation.id, { cookie: actor }));

          const changed = await ctx.app.inject({
            method: 'DELETE',
            url: urlOf(list.id, wish.id),
            headers: {
              origin: ctx.config.appUrl,
              cookie: owner.cookie,
              ...(owner.profileId === undefined ? {} : { 'x-profile-id': owner.profileId }),
            },
          });
          expect(changed.statusCode, changed.body).toBe(204);

          await expectSameRefusal(guest.reservation.id, { cookie: actor });
        }
        expect(await reservationRows(ctx)).toHaveLength(2);
      },
    );

    it.each(['member', 'admin'] as const)(
      'F6 T074 AC-18, FR-049, D-01, N-SEC-02: %s семьи А, управляющий своим ребёнком, — гостевая бронь семьи Б → 404, БД прежняя; admin-получатель семьи Б → 204',
      async (role) => {
        const { a, b } = await createTwoFamilies(ctx);
        await createChildProfile(ctx, a.family, a[role]);
        const { list, wish } = await createOpenedWish(ctx, {
          family: b.family,
          profileId: b.member.profileId,
          recipients: [b.admin],
        });
        const link = await createShareLink(ctx, { family: b.family, wishlistId: list.id });
        const guest = await book({ link }, wish);

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[role]),
          request: {
            method: 'DELETE',
            url: `/api/reservations/${guest.reservation.id}`,
            headers: { origin: ctx.config.appUrl },
          },
        });
        expectNoContent(
          await cancelReservation(ctx, guest.reservation.id, {
            cookie: await sessionCookie(ctx, b.admin),
          }),
        );
      },
    );
  });

  describe('чужая бронь участника не отменяется никем (US6.8, FR-036, AC-21)', () => {
    it.each(['admin', 'coAdmin', 'owner', 'recipient', 'outsider'] as const)(
      'F6 T074 US6.8, FR-036, AC-21, permissions.md «Отменить чужую бронь участника»: %s → 404, как у несуществующей, бронь прежняя; дарящий → 204',
      async (who) => {
        const s = await setup();
        const giver = await addMember(ctx, s.family, { displayName: 'Борис' });
        const row = await createReservation(ctx, { wish: s.wish, reserver: giver });

        await expectSameRefusal(row.id, { cookie: s.cookies[who] });

        expectNoContent(
          await cancelReservation(ctx, row.id, { cookie: await sessionCookie(ctx, giver) }),
        );
      },
    );

    it.each(['member', 'admin'] as const)(
      'F6 T074 US6.8, FR-036, AC-21: управляющий-%s, вишлист ребёнка открыт и ему в обход L-12, — бронь участника на желание ребёнка с заголовком и без → 404; гостевая бронь в том же вишлисте → 204',
      async (role) => {
        const s = await setup();
        const manager = role === 'admin' ? s.users.coAdmin : s.users.outsider;
        const cookie = role === 'admin' ? s.cookies.coAdmin : s.cookies.outsider;
        const child = await createChildProfile(ctx, s.family, manager);
        const { list, wish } = await createOpenedWish(ctx, {
          family: s.family,
          profileId: child.profileId,
          recipients: [s.users.recipient, manager],
        });
        const link = await createShareLink(ctx, { family: s.family, wishlistId: list.id });
        const other = await createWish(ctx, { family: s.family, profileId: child.profileId });
        await addToWishlist(ctx, {
          wishlistId: list.id,
          wishId: other.id,
          familyId: s.family.id,
        });
        const row = await createReservation(ctx, { wish, reserver: s.users.recipient });
        const guest = await book({ link }, other);

        for (const header of [{}, { profileId: child.profileId }]) {
          await expectSameRefusal(row.id, { cookie, ...header });
        }
        expectNoContent(await cancelReservation(ctx, guest.reservation.id, { cookie }));
        expect(await reservationRows(ctx)).toEqual([row]);
      },
    );
  });

  describe('блокировки (R-4, FR-014)', () => {
    it('F6 T074 FR-014, R-4: отмена admin перед COMMIT → W-5 владельца не ждёт: 204; отмена — 204', async () => {
      const s = await setup();
      const guest = await book(s, s.wish);
      gate = pauseTransaction(ctx.db, { at: 'commit', match: RESERVATION_DELETE });

      const cancelling = cancelReservation(ctx, guest.reservation.id, {
        cookie: s.cookies.admin,
      });
      try {
        const reached = await Promise.race([
          gate.paused.then(() => 'paused' as const),
          cancelling.then(({ statusCode }) => statusCode),
        ]);
        expect(reached, 'транзакция не дошла до точки паузы').toBe('paused');
        // Строка удалена внутри остановленной транзакции, а не отказ с пустым DELETE.
        const inside = await (await gate.client).query('SELECT id FROM reservation');
        expect(inside.rows).toEqual([]);

        const removing = send(ctx, 'DELETE', `/api/wishes/${s.wish.id}`, undefined, {
          cookie: s.cookies.owner,
        });
        expect(await waitForLockWaitOrSettle(ctx.db, removing)).toBe('settled');
        expect((await removing).statusCode).toBe(204);
        gate.release();

        expectNoContent(await cancelling);
        expect(await reservationRows(ctx)).toEqual([]);
      } finally {
        gate.release();
        await Promise.allSettled([cancelling]);
      }
    });

    it('F6 T074 R-4, P-23: на DELETE чужой гостевой брони lock_timeout 5 с и statement_timeout 5,5 с', async () => {
      const s = await setup();
      const guest = await book(s, s.wish);

      const { result, settings } = await withSettingsProbe(ctx.db, 'reservation', 'DELETE', () =>
        cancelReservation(ctx, guest.reservation.id, { cookie: s.cookies.admin }),
      );

      expectNoContent(result);
      expect(settings).toEqual([
        { statementTimeout: LOCK_STATEMENT_TIMEOUT, lockTimeout: LOCK_TIMEOUT },
      ]);
    });
  });

  // F9 T040. Источник: specs/011-gift-history/tasks.md T040; spec.md US5.3, US5.5, FR-031, FR-034,
  // FR-035, FR-041; contracts/api.md RS-3; research.md R-9; docs/permissions.md, «Снять „Подарено“»;
  // AC-6, D-43, D-47, SC-006.
  describe('F9 T040: «Подарено» гостя и обезличенная в архиве (FR-034, D-47)', () => {
    // Архивные вишлисты `owner` (открыт `admin` и `recipient`) и ребёнка под управлением `outsider`
    // (открыт `recipient`); в каждом — одно желание.
    async function setupArchive() {
      const s = await setup();
      const child = await createChildProfile(ctx, s.family, s.users.outsider, 'Маша');
      const make = async (profileId: string, recipients: TestUser[]) => {
        const wish = await createWish(ctx, { family: s.family, profileId });
        const { link } = await createArchivedList(ctx, {
          family: s.family,
          profileId,
          wishes: [wish],
          recipients,
        });
        return { wish, link };
      };

      return {
        ...s,
        child,
        own: await make(s.users.owner.profileId, [s.users.admin, s.users.recipient]),
        childs: await make(child.profileId, [s.users.recipient]),
      };
    }

    const bookIn = (
      { wish, link }: { wish: TestWish; link: Setup['link'] },
      status: 'active' | 'gifted',
    ) => createGuestReservation(ctx, { wish, link, guestName: GUEST_NAME, status });

    it.each(['gifted', 'active'] as const)(
      'F9 T040 US5.3, FR-031, FR-034, D-43, SC-006: гостевая %s в архиве — admin с доступом → 204, имени и хеша в БД нет, G-4 → 404, повтор → 404',
      async (status) => {
        const s = await setupArchive();
        const guest = await bookIn(s.own, status);
        const cancel = () =>
          cancelReservation(ctx, guest.reservation.id, { cookie: s.cookies.admin });

        expectNoContent(await cancel());

        expect(await reservationRows(ctx)).toEqual([]);
        const stored = JSON.stringify(await dbSnapshot(ctx.db));
        expect(stored.includes(GUEST_NAME), 'имя гостя в БД').toBe(false);
        expect(stored.includes(guest.reservation.guestTokenHash!), 'хеш токена в БД').toBe(false);
        expectRefusal(await getGuestReservation(ctx, { token: guest.token }), 404, 'NOT_FOUND');
        expectRefusal(await cancel(), 404, 'NOT_FOUND');
      },
    );

    it.each([
      ['gifted', false],
      ['gifted', true],
      ['active', false],
    ] as const)(
      'F9 T040 US5.3, FR-034: гостевая %s желания ребёнка в архиве — управляющий, X-Profile-Id — %s → 204, строки нет',
      async (status, withHeader) => {
        const s = await setupArchive();
        const guest = await bookIn(s.childs, status);

        expectNoContent(
          await cancelReservation(ctx, guest.reservation.id, {
            cookie: s.cookies.outsider,
            ...(withHeader ? { profileId: s.child.profileId } : {}),
          }),
        );
        expect(await reservationRows(ctx)).toEqual([]);
      },
    );

    it('F9 T040 US5.5, FR-034, FR-035, D-47, матрица «Снять „Подарено“»: гостевую подаренную — получатель, владелец, член семьи, admin без доступа → 404, как у несуществующей; admin с доступом → 204', async () => {
      const s = await setupArchive();
      const guest = await bookIn(s.own, 'gifted');

      for (const who of ['recipient', 'owner', 'outsider', 'coAdmin'] as const) {
        await expectSameRefusal(guest.reservation.id, { cookie: s.cookies[who] });
      }
      expectNoContent(
        await cancelReservation(ctx, guest.reservation.id, { cookie: s.cookies.admin }),
      );
    });

    it('F9 T040 US5.5, FR-034, FR-041, D-47: обезличенную не снимает никто — admin с доступом, управляющий с профилем ребёнка и без, получатель, владелец → 404, как у несуществующей; гостевую рядом admin и управляющий снимают', async () => {
      const s = await setupArchive();
      const nameless = (wish: TestWish) =>
        createReservation(ctx, { wish, reserver: null, status: 'gifted' });
      const own = await nameless(s.own.wish);
      const childs = await nameless(s.childs.wish);

      for (const { id } of [own, childs]) {
        for (const options of [
          { cookie: s.cookies.admin },
          { cookie: s.cookies.outsider },
          { cookie: s.cookies.outsider, profileId: s.child.profileId },
          { cookie: s.cookies.recipient },
          { cookie: s.cookies.owner },
        ]) {
          await expectSameRefusal(id, options);
        }
      }

      // Контроль: те же субъекты, гостевая бронь в тех же вишлистах.
      await ctx.db.delete(reservation);
      const guests = [await bookIn(s.own, 'gifted'), await bookIn(s.childs, 'gifted')] as const;
      expectNoContent(
        await cancelReservation(ctx, guests[0].reservation.id, { cookie: s.cookies.admin }),
      );
      expectNoContent(
        await cancelReservation(ctx, guests[1].reservation.id, { cookie: s.cookies.outsider }),
      );
    });
  });
});
