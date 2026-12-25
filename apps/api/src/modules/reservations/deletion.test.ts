import type { MyReservationsResponse } from '@family-wishlist/shared';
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
} from '../../test/factories.js';
import { removeMember, send } from '../../test/family-requests.js';
import { getGuestReservation } from '../../test/guest-reservation-requests.js';
import type { TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import {
  comparable,
  type ComparableResponse,
  reservationBytes,
  withQueries,
} from '../../test/owner-privacy.js';
import {
  createOpenedWish,
  expectNoContent,
  expectRefusal,
  getMyReservations,
  reservationRows,
  reservationsFor,
  reserve,
} from '../../test/reservation-requests.js';

// F6 T083, брони при удалении участника (E-12) и детского профиля (CH-5). Источник:
// specs/010-reservations/tasks.md T083; spec.md US7 (сценарии 1–4), FR-045…FR-047, SC-007, SC-011, AC-13,
// AC-14; F7 FR-037; F9 T049 (specs/011-gift-history/tasks.md; FR-041, FR-042; R-9); data-model.md, I-1; D-20, D-24, D-42; N-PRV-02, N-PRV-06. Реализация уже есть —
// каскад составных FK `reservation`: падение подтверждает временная поломка, T085. Гонки — `race.test.ts`.

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const TARGET_GUEST = 'Тётя Зоя';
const CHILD_GUEST = 'Дядя Лёша';
const OTHER_GUEST = 'Сосед Миша';

describe('F6 T083: брони при удалении профилей, E-12 и CH-5', () => {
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

  // Б и В — дарящие и владельцы; «Маша» под управлением В. Каждый вишлист с двумя желаниями открыт
  // остальным взрослым и по ссылке.
  async function createWorld() {
    await resetDb(ctx.db);
    const { family, admin } = await createFamily(ctx, {
      familyName: 'Семья',
      admin: { displayName: 'Галина' },
    });
    const target = await addMember(ctx, family, { displayName: 'Борис' });
    const other = await addMember(ctx, family, { displayName: 'Вера' });
    const child = await createChildProfile(ctx, family, other, 'Маша');

    const fill = async (profileId: string, recipients: (typeof admin)[]) => {
      const { list, wish } = await createOpenedWish(ctx, { family, profileId, recipients });
      const second = await createWish(ctx, { family, profileId });
      await addToWishlist(ctx, { wishlistId: list.id, wishId: second.id, familyId: family.id });
      const link = await createShareLink(ctx, { family, wishlistId: list.id });

      return { list, wishes: [wish, second] as const, link };
    };

    return {
      family,
      admin,
      target,
      other,
      child,
      lists: {
        admin: await fill(admin.profileId, [target, other]),
        target: await fill(target.profileId, [admin, other]),
        other: await fill(other.profileId, [admin, target]),
        child: await fill(child.profileId, [admin, target]),
      },
      cookies: {
        admin: await sessionCookie(ctx, admin),
        target: await sessionCookie(ctx, target),
        other: await sessionCookie(ctx, other),
      },
    };
  }

  type World = Awaited<ReturnType<typeof createWorld>>;

  // Брони Б, брони на желания Б и «Маши» и посторонние: каждая пара «дарящий — владелец».
  async function reserveAll(w: World) {
    const { admin, target, other, child } = w.lists;

    return {
      targetOnAdmin: await createReservation(ctx, {
        wish: admin.wishes[0],
        reserver: w.target,
      }),
      targetOnOther: await createReservation(ctx, {
        wish: other.wishes[0],
        reserver: w.target,
      }),
      targetOnChild: await createReservation(ctx, {
        wish: child.wishes[0],
        reserver: w.target,
      }),
      otherOnTarget: await createReservation(ctx, {
        wish: target.wishes[0],
        reserver: w.other,
      }),
      otherOnAdmin: await createReservation(ctx, {
        wish: admin.wishes[1],
        reserver: w.other,
      }),
      guestOnTarget: await createGuestReservation(ctx, {
        wish: target.wishes[1],
        link: target.link,
        guestName: TARGET_GUEST,
      }),
      guestOnChild: await createGuestReservation(ctx, {
        wish: child.wishes[1],
        link: child.link,
        guestName: CHILD_GUEST,
      }),
      guestOnOther: await createGuestReservation(ctx, {
        wish: other.wishes[1],
        link: other.link,
        guestName: OTHER_GUEST,
      }),
    };
  }

  const removeTarget = (w: World, profileId = w.target.profileId, cookie = w.cookies.admin) =>
    removeMember(ctx, profileId, { cookie });
  const removeChild = (w: World, profileId = w.child.profileId, cookie = w.cookies.admin) =>
    send(ctx, 'DELETE', `/api/family/children/${profileId}`, undefined, { cookie });

  const idsOf = (rows: readonly { id: string }[]) => rows.map(({ id }) => id).sort();

  async function myIds(cookie: string): Promise<string[]> {
    const response = await getMyReservations(ctx, { cookie });
    expect(response.statusCode, response.body).toBe(200);
    return idsOf(response.json<MyReservationsResponse>().reservations);
  }

  // Ни одно значение не осталось ни в одной таблице.
  async function expectErased(values: Record<string, string>): Promise<void> {
    const stored = JSON.stringify(await dbSnapshot(ctx.db));
    for (const [name, value] of Object.entries(values)) {
      expect(stored.includes(value), `${name} в БД`).toBe(false);
    }
  }

  describe('данные стёрты (FR-045, FR-046, D-20, D-24, D-42, N-PRV-06, SC-011)', () => {
    it('F6 T083 US7.1, US7.3, US7.4, AC-13, AC-14, FR-045, FR-046, D-20, D-42, N-PRV-06, SC-007, SC-011: E-12 → 204; строк с идентификаторами участника 0, прочие брони побайтно прежние; его брони сняты — желания свободны в SH-3; брони на его желания исчезли из RS-2, G-4 гостя — 404', async () => {
      const w = await createWorld();
      const r = await reserveAll(w);
      const taken = async (list: World['lists']['admin'], cookie: string) =>
        (await reservationsFor(ctx, list.list.id, cookie)).map(({ wishId }) => wishId);
      expect(await taken(w.lists.other, w.cookies.admin)).toHaveLength(2);
      expect(await taken(w.lists.child, w.cookies.admin)).toHaveLength(2);
      expect(await myIds(w.cookies.other)).toEqual(idsOf([r.otherOnTarget, r.otherOnAdmin]));
      expect((await getGuestReservation(ctx, { token: r.guestOnTarget.token })).statusCode).toBe(
        200,
      );
      const kept = [r.otherOnAdmin, r.guestOnChild.reservation, r.guestOnOther.reservation];
      const bytes = (await reservationBytes(ctx)).filter((row) =>
        kept.some(({ id }) => row.includes(id)),
      );

      expectNoContent(await removeTarget(w));

      expect(idsOf(await reservationRows(ctx))).toEqual(idsOf(kept));
      expect(await reservationBytes(ctx)).toEqual(bytes);
      await expectErased({
        'id профиля': w.target.profileId,
        'желание 1': w.lists.target.wishes[0].id,
        'желание 2': w.lists.target.wishes[1].id,
        'имя гостя': TARGET_GUEST,
        'хеш токена гостя': r.guestOnTarget.reservation.guestTokenHash!,
      });

      // Свободны желания, которые бронировал Б: у владельцев admin, В и «Маши».
      expect(await taken(w.lists.admin, w.cookies.other)).toEqual([w.lists.admin.wishes[1].id]);
      expect(await taken(w.lists.other, w.cookies.admin)).toEqual([w.lists.other.wishes[1].id]);
      expect(await taken(w.lists.child, w.cookies.admin)).toEqual([w.lists.child.wishes[1].id]);
      expectNoContent(await reserve(ctx, w.lists.other.wishes[0].id, { cookie: w.cookies.admin }));

      // Брони на желания Б исчезли без сообщения.
      expect(await myIds(w.cookies.other)).toEqual([r.otherOnAdmin.id]);
      expectRefusal(
        await getGuestReservation(ctx, { token: r.guestOnTarget.token }),
        404,
        'NOT_FOUND',
      );
      expect((await getGuestReservation(ctx, { token: r.guestOnOther.token })).statusCode).toBe(
        200,
      );
    });

    it('F6 T083 US7.3, US7.4, AC-14, FR-046, D-24, D-42, N-PRV-06, SC-011: CH-5 → 204; брони участника и гостя на желания ребёнка стёрты, прочие побайтно прежние; в RS-2 дарящего их нет, G-4 гостя — 404', async () => {
      const w = await createWorld();
      const r = await reserveAll(w);
      // Управляющий тоже дарящий ребёнка: место занимает третье желание.
      const third = await createWish(ctx, { family: w.family, profileId: w.child.profileId });
      const byManager = await createReservation(ctx, { wish: third, reserver: w.other });
      const erased = [r.targetOnChild, r.guestOnChild.reservation, byManager];
      const kept = (await reservationRows(ctx)).filter(
        (row) => !erased.some(({ id }) => id === row.id),
      );
      expect(kept).toHaveLength(6);
      const bytes = (await reservationBytes(ctx)).filter((row) =>
        kept.some(({ id }) => row.includes(id)),
      );
      expect(await myIds(w.cookies.target)).toEqual(
        idsOf([r.targetOnAdmin, r.targetOnOther, r.targetOnChild]),
      );
      expect((await getGuestReservation(ctx, { token: r.guestOnChild.token })).statusCode).toBe(
        200,
      );

      expectNoContent(await removeChild(w));

      expect(await reservationRows(ctx)).toEqual(kept);
      expect(await reservationBytes(ctx)).toEqual(bytes);
      await expectErased({
        'id профиля': w.child.profileId,
        'желание 1': w.lists.child.wishes[0].id,
        'желание 2': w.lists.child.wishes[1].id,
        'желание 3': third.id,
        'имя гостя': CHILD_GUEST,
        'хеш токена гостя': r.guestOnChild.reservation.guestTokenHash!,
      });
      expect(await myIds(w.cookies.target)).toEqual(idsOf([r.targetOnAdmin, r.targetOnOther]));
      expect(await myIds(w.cookies.other)).toEqual(idsOf([r.otherOnTarget, r.otherOnAdmin]));
      expectRefusal(
        await getGuestReservation(ctx, { token: r.guestOnChild.token }),
        404,
        'NOT_FOUND',
      );
      expect((await getGuestReservation(ctx, { token: r.guestOnTarget.token })).statusCode).toBe(
        200,
      );
    });
  });

  describe('ответы не зависят от броней (US7.2, FR-047, F7 FR-037, N-PRV-02, AC-13)', () => {
    type Case = {
      name: string;
      status: number;
      code?: string;
      // Запросы к `reservation`. F9 R-9: успешный E-12 обезличивает подаренные — при любых бронях.
      reservationWrites?: RegExp[];
      run: (w: World) => Promise<TestResponse>;
    };

    const CASES: readonly Case[] = [
      {
        name: 'E-12 участника',
        status: 204,
        reservationWrites: [/^update "reservation" set "reserver_profile_id" = .*"family_id"/i],
        run: (w) => removeTarget(w),
      },
      { name: 'CH-5 ребёнка', status: 204, run: (w) => removeChild(w) },
      {
        name: 'E-12 последнего admin',
        status: 409,
        code: 'LAST_ADMIN',
        run: (w) => removeTarget(w, w.admin.profileId),
      },
      {
        name: 'E-12 управляющего',
        status: 409,
        code: 'MANAGES_CHILD_PROFILE',
        run: (w) => removeTarget(w, w.other.profileId),
      },
      {
        name: 'E-12 детского профиля',
        status: 404,
        code: 'NOT_FOUND',
        run: (w) => removeTarget(w, w.child.profileId),
      },
      {
        name: 'CH-5 взрослого',
        status: 404,
        code: 'NOT_FOUND',
        run: (w) => removeChild(w, w.target.profileId),
      },
      {
        name: 'E-12 несуществующего',
        status: 404,
        code: 'NOT_FOUND',
        run: (w) => removeTarget(w, UNKNOWN_ID),
      },
      {
        name: 'CH-5 несуществующего',
        status: 404,
        code: 'NOT_FOUND',
        run: (w) => removeChild(w, UNKNOWN_ID),
      },
      {
        name: 'E-12 от member',
        status: 403,
        code: 'FORBIDDEN',
        run: (w) => removeTarget(w, w.target.profileId, w.cookies.other),
      },
      {
        name: 'CH-5 от управляющего-member',
        status: 403,
        code: 'FORBIDDEN',
        run: (w) => removeChild(w, w.child.profileId, w.cookies.other),
      },
    ];

    it.each(CASES)(
      'F6 T083 US7.2, AC-13, FR-047, F7 FR-037, N-PRV-02; F9 T049 US7.2, FR-042, AC-11: $name → $status — код, тело, заголовки и запросы к БД те же без броней, с активными и с подаренными; reservation не читается, успешный E-12 меняет её одним запросом до удаления; отказ брони не меняет',
      async ({ status, code, run, reservationWrites = [] }) => {
        const attempt = async (
          w: World,
        ): Promise<{ response: ComparableResponse; queries: string[] }> => {
          const { result, queries } = await withQueries(() => run(w));
          expect(result.statusCode, result.body).toBe(status);
          expect(result.body).toBe(
            code === undefined ? '' : JSON.stringify({ error: { code, message: code } }),
          );
          return { response: comparable(result, {}), queries };
        };

        const free = await attempt(await createWorld());
        for (const state of ['active', 'gifted'] as const) {
          const world = await createWorld();
          await reserveAll(world);
          await ctx.db.$client.query('UPDATE reservation SET status = $1', [state]);
          const before = await reservationBytes(ctx);
          expect(before).toHaveLength(8);
          const reserved = await attempt(world);

          expect(reserved, state).toEqual(free);
          const after = await reservationBytes(ctx);
          if (code === undefined) expect(after.length, state).toBeLessThan(before.length);
          else expect(after, state).toEqual(before);
        }

        const touching = free.queries.filter((text) => /\breservation\b/.test(text));
        expect(touching).toEqual(
          reservationWrites.map((match) => expect.stringMatching(match) as string),
        );
        if (touching.length > 0) {
          const removal = free.queries.findIndex((text) => /^delete from "user"/i.test(text));
          expect(free.queries.indexOf(touching[0]!)).toBeLessThan(removal);
        }
      },
    );
  });
});
