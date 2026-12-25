import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  ARCHIVE_DAY,
  createDatedList,
  dayEnd,
  dayStart,
  DAY_BEFORE,
  giftState,
  linksOf,
  LONG_AGO,
  setDay,
  setTime,
  statusOf,
  visit,
} from '../../test/archive.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  createGuestReservation,
  createReservation,
  createShareLink,
  createWish,
  createWishlist,
  addToWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestUser,
} from '../../test/factories.js';
import {
  getReservedWishes,
  guestReserve,
  guestSend,
  newReservationToken,
  reservedWishIds,
  stableResponse,
} from '../../test/guest-reservation-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { expectNoContent, expectRefusal, reserve } from '../../test/reservation-requests.js';

// F9 T022, бронирование подаренного и желаний архива. Источник: specs/011-gift-history/tasks.md T022;
// spec.md FR-010, FR-018, FR-019, FR-030, US2.6, US4.2, US4.3, US4.6; contracts/api.md, RS-1, G-1…G-3;
// research.md R-3, R-13, S-4; data-model.md I-2, I-4; AC-5, AC-8; D-46; SC-004.

describe('F9 T022: бронирование после архива', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Владелец — ребёнок под управлением `manager`; вишлист открыт всем взрослым.
  async function people() {
    setDay(LONG_AGO);
    const { family, admin } = await createFamily(ctx);
    const manager = await addMember(ctx, family, { displayName: 'Мария' });
    const giver = await addMember(ctx, family, { displayName: 'Борис' });
    const other = await addMember(ctx, family, { displayName: 'Вера' });
    const child = await createChildProfile(ctx, family, manager, 'Маша');
    const by = { family, profileId: child.profileId };

    return { family, admin, manager, giver, other, by, recipients: [admin, giver, other] };
  }

  async function reserveAs(user: TestUser, wishId: string): Promise<TestResponse> {
    return reserve(ctx, wishId, { cookie: await sessionCookie(ctx, user) });
  }

  describe('подаренное желание в активном вишлисте (FR-019, D-46)', () => {
    async function giftedSetup(giverKind: 'member' | 'guest') {
      const p = await people();
      const wish = await createWish(ctx, { ...p.by, title: 'Наушники' });
      const { list, link } = await createDatedList(ctx, {
        ...p.by,
        eventDate: null,
        wishes: [wish],
        recipients: p.recipients,
        link: true,
      });
      const guest =
        giverKind === 'guest'
          ? await createGuestReservation(ctx, {
              wish,
              link: link!,
              guestName: 'Тётя Оля',
              status: 'gifted',
            })
          : null;
      if (guest === null) {
        await createReservation(ctx, { wish, reserver: p.giver, status: 'gifted' });
      }

      return { ...p, wish, list, link: link!, guest };
    }

    function expectTaken(response: TestResponse) {
      // Точное тело: имени, даты и слова «подарено» нет.
      expectRefusal(response, 409, 'WISH_ALREADY_RESERVED');
    }

    it.each(['member', 'guest'] as const)(
      'F9 T022 US2.6, FR-019, AC-5: дарящий — %s; RS-1 дарящего, другого получателя, admin и управляющего → 409 WISH_ALREADY_RESERVED без имени; БД без изменений',
      async (kind) => {
        const s = await giftedSetup(kind);
        const users = [s.giver, s.other, s.admin];
        const cookies = await Promise.all(users.map((user) => sessionCookie(ctx, user)));
        const manager = await sessionCookie(ctx, s.manager);
        const before = await dbSnapshot(ctx.db);

        for (const cookie of cookies) expectTaken(await reserve(ctx, s.wish.id, { cookie }));
        expectTaken(await reserve(ctx, s.wish.id, { cookie: manager }));

        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    it('F9 T022 US2.6, FR-019, D-46: G-3 подаренного — с новым токеном, с прежним токеном своей подаренной брони → 409 без имени; БД без изменений', async () => {
      const s = await giftedSetup('guest');
      const before = await dbSnapshot(ctx.db);

      for (const reservationToken of [newReservationToken(), s.guest!.token]) {
        const response = await guestReserve(
          ctx,
          { wishId: s.wish.id, guestName: 'Тётя Оля', reservationToken },
          { token: s.link.token },
        );
        expectTaken(response);
      }

      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it.each(['member', 'guest'] as const)(
      'F9 T022 US4.6, FR-018: дарящий — %s; G-2 — подаренное среди занятых, тело такое же, как у занятого',
      async (kind) => {
        const s = await giftedSetup(kind);

        const gifted = await getReservedWishes(ctx, { token: s.link.token });
        expect(reservedWishIds(gifted)).toEqual([s.wish.id]);
        await ctx.db.$client.query(`UPDATE reservation SET status = 'active'`);
        const taken = await getReservedWishes(ctx, { token: s.link.token });

        expect(stableResponse(gifted)).toEqual(stableResponse(taken));
      },
    );
  });

  describe('желание архивного вишлиста (FR-030, SC-004)', () => {
    async function archivedSetup() {
      const p = await people();
      const wish = await createWish(ctx, p.by);
      const dated = await createDatedList(ctx, {
        ...p.by,
        wishes: [wish],
        recipients: p.recipients,
        link: true,
      });

      return { ...p, wish, list: dated.list, link: dated.link! };
    }

    it('F9 T022 US4.2, FR-030, SC-004: последняя миллисекунда накануне — RS-1 → 204; первый запрос дня архива — RS-1 → 404 каждому, брони нет', async () => {
      const s = await archivedSetup();
      const second = await createWish(ctx, s.by);
      await addToWishlist(ctx, {
        wishlistId: s.list.id,
        wishId: second.id,
        familyId: s.family.id,
      });
      setTime(dayEnd(DAY_BEFORE));
      expectNoContent(await reserveAs(s.giver, s.wish.id));

      setTime(dayStart(ARCHIVE_DAY));
      for (const user of [s.other, s.giver, s.admin, s.manager]) {
        expectRefusal(await reserveAs(user, second.id), 404, 'NOT_FOUND');
      }

      expect(await statusOf(ctx, s.list.id)).toBe('archived');
      expect(await giftState(ctx, second.id)).toBe('none');
    });

    it('F9 T022 US4.2, FR-030, AC-8: свободное желание архива видно через второй активный вишлист — получателю второго 204, получателю только архива 404', async () => {
      const s = await archivedSetup();
      const active = await createWishlist(ctx, { ...s.by });
      await addToWishlist(ctx, {
        wishlistId: active.id,
        wishId: s.wish.id,
        familyId: s.family.id,
      });
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: active.id,
        profileId: s.giver.profileId,
      });
      const link = await createShareLink(ctx, { family: s.family, wishlistId: active.id });
      setDay(ARCHIVE_DAY);
      await visit(ctx, s.admin);

      expectRefusal(await reserveAs(s.other, s.wish.id), 404, 'NOT_FOUND');
      // Ссылка архивного вишлиста второй вишлист не открывает.
      const old = await guestReserve(ctx, { wishId: s.wish.id }, { token: s.link.token });
      expectRefusal(old, 404, 'NOT_FOUND');
      expect(await giftState(ctx, s.wish.id)).toBe('none');
      expectNoContent(await reserveAs(s.giver, s.wish.id));

      const guestWish = await createWish(ctx, s.by);
      await addToWishlist(ctx, {
        wishlistId: active.id,
        wishId: guestWish.id,
        familyId: s.family.id,
      });
      const byGuest = await guestReserve(ctx, { wishId: guestWish.id }, { token: link.token });
      expect(byGuest.statusCode, byGuest.body).toBeLessThan(300);
      expect(await giftState(ctx, guestWish.id)).toBe('active');
    });

    it('F9 T022 FR-030, S-4: активный вишлист отвязан от события — RS-1 проходит и после прежнего дня архива', async () => {
      const s = await archivedSetup();
      await ctx.db.$client.query('UPDATE wishlist SET event_id = NULL, archive_on = $1', [
        ARCHIVE_DAY,
      ]);
      setDay('2027-06-01');

      expectNoContent(await reserveAs(s.giver, s.wish.id));
    });

    const GUEST: readonly (readonly [
      string,
      (token: string, wishId: string) => Promise<TestResponse>,
    ])[] = [
      ['G-1', (token) => guestSend(ctx, 'GET', '/api/public/wishlist', { token })],
      ['G-2', (token) => getReservedWishes(ctx, { token })],
      ['G-3', (token, wishId) => guestReserve(ctx, { wishId }, { token })],
    ];

    it.each(GUEST)(
      'F9 T022 US4.3, FR-010, AC-8: %s — первый запрос семьи в день архива → ответ отозванной ссылки; накануне ссылка действует',
      async (_route, run) => {
        const s = await archivedSetup();
        const revoked = await createDatedList(ctx, { ...s.by, eventDate: null, link: true });
        await ctx.db.$client.query(
          `UPDATE share_link SET revoked_at = created_at WHERE wishlist_id = $1`,
          [revoked.list.id],
        );
        setTime(dayEnd(DAY_BEFORE));
        const control = await guestSend(ctx, 'GET', '/api/public/wishlist', {
          token: s.link.token,
        });
        expect(control.statusCode).toBe(200);
        // День архива уже рассчитан, перехода ещё не было.
        expect(await statusOf(ctx, s.list.id)).toBe('active');

        setTime(dayStart(ARCHIVE_DAY));
        const response = await run(s.link.token, s.wish.id);

        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(stableResponse(response)).toEqual(
          stableResponse(await run(revoked.link!.token, s.wish.id)),
        );
        expect(await statusOf(ctx, s.list.id)).toBe('archived');
        expect((await linksOf(ctx, s.list.id))[0]?.revokedAt).not.toBeNull();
        expect(await giftState(ctx, s.wish.id)).toBe('none');
      },
    );

    it.each(GUEST)(
      'F9 T022 S-4, I-4, FR-010: %s — у архивного вишлиста ссылка не отозвана в БД → тот же ответ; строка ссылки не изменена, брони нет',
      async (_route, run) => {
        const s = await people();
        const wish = await createWish(ctx, s.by);
        const list = await createWishlist(ctx, {
          ...s.by,
          archived: { eventTitle: 'Именины', eventDate: '2026-03-15' },
        });
        await addToWishlist(ctx, {
          wishlistId: list.id,
          wishId: wish.id,
          familyId: s.family.id,
        });
        const link = await createShareLink(ctx, { family: s.family, wishlistId: list.id });
        const unknown = await run(newReservationToken(), wish.id);
        const before = await dbSnapshot(ctx.db);

        const response = await run(link.token, wish.id);

        expectEnvelope(response, 404, 'NOT_FOUND');
        expect(stableResponse(response)).toEqual(stableResponse(unknown));
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expect((await linksOf(ctx, list.id))[0]?.revokedAt).toBeNull();
      },
    );
  });
});
