import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { LOCK_STATEMENT_TIMEOUT, LOCK_TIMEOUT } from '../../db/lock-limits.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  createGuestReservation,
  createReservation,
  createTwoFamilies,
  resetDb,
  sessionCookie,
  createWish,
} from '../../test/factories.js';
import { nextIp, removeMember, send } from '../../test/family-requests.js';
import {
  addListedWish,
  badAuthorizations,
  cancelGuestReservation,
  createGuestFixture,
  expectGuestHeaders,
  getGuestReservation,
  getReservedWishes,
  GUEST_RESERVATION_URL,
  guestReserve,
  guestSend,
  LINK_CHANGES,
  newReservationToken,
  reservedWishIds,
  sha256Hex,
  stableResponse,
} from '../../test/guest-reservation-requests.js';
import type { TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import {
  cancelReservation,
  expectNoContent,
  expectRefusal,
  reservationRows,
  reservationsFor,
} from '../../test/reservation-requests.js';
import { withSettingsProbe } from '../../test/settings-probe.js';
import { pauseTransaction, type TxGate } from '../../test/tx-gate.js';
import { createArchivedList } from '../../test/archive.js';
import { reservation } from '../../db/schema/index.js';

// F6 T075, G-5 `DELETE /api/public/reservation`. Источник: specs/010-reservations/tasks.md T075; spec.md
// US2.7, US3.10, US6 (сценарии 1–3), Edge Cases, FR-008, FR-028, FR-031, FR-032, FR-034, FR-037, FR-050,
// SC-007, AC-11, AC-18, AC-19; contracts/api.md G-5, «Порядок отказов», «Уточнения»; research.md R-3,
// R-4, R-7, R-8; D-01, D-41, D-43; N-SEC-02, N-SEC-13; docs/permissions.md, «Брони», столбец «Гость».
// Роута нет — ответ тоже 404: рядом с каждым отказом — 204 действующему токену.

const GUEST_NAME = 'Тётя Зоя';
const RESERVATION_DELETE = /^delete from "reservation"/i;

describe('F6 T075 G-5: гость отменяет бронь по её токену', () => {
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

  // Вишлист с двумя желаниями; первое забронировал гость.
  async function setup() {
    const f = await createGuestFixture(ctx, 2);
    const [wish, vacant] = [f.wishes[0]!, f.wishes[1]!];

    return {
      ...f,
      wish,
      vacant,
      guest: await createGuestReservation(ctx, { wish, link: f.link, guestName: GUEST_NAME }),
      ownerCookie: await sessionCookie(ctx, f.owner),
      recipientCookie: await sessionCookie(ctx, f.recipient),
    };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  const cancel = (token: string) => cancelGuestReservation(ctx, { token });

  async function expectErased(token: string): Promise<void> {
    const stored = JSON.stringify(await dbSnapshot(ctx.db));
    expect(stored.includes(GUEST_NAME), 'имя гостя в БД').toBe(false);
    expect(stored.includes(sha256Hex(token)), 'хеш токена в БД').toBe(false);
  }

  describe('успех (US6.1, US6.2, FR-008, FR-032, FR-037, D-43, SC-007)', () => {
    it('F6 T075 US6.1, US6.2, AC-11, FR-008, FR-032, FR-037, D-43, SC-007: 204 без тела, noindex, no-store; строки, имени и хеша в БД нет, брони других прежние; G-4 — 404; у получателя и гостя свободно; желание бронируется снова', async () => {
      const s = await setup();
      const byMember = await createReservation(ctx, {
        wish: s.vacant,
        reserver: s.recipient,
      });
      const other = await createGuestReservation(ctx, {
        wish: await addListedWish(ctx, s),
        link: s.link,
        guestName: 'Дядя Лёша',
      });

      const response = await cancel(s.guest.token);

      expectNoContent(response);
      expectGuestHeaders(response);
      const left = await reservationRows(ctx);
      expect(left).toHaveLength(2);
      expect(left).toEqual(expect.arrayContaining([byMember, other.reservation]));
      await expectErased(s.guest.token);

      expectRefusal(await getGuestReservation(ctx, { token: s.guest.token }), 404, 'NOT_FOUND');
      expect((await getGuestReservation(ctx, { token: other.token })).statusCode).toBe(200);
      const seen = await reservationsFor(ctx, s.list.id, s.recipientCookie);
      expect(seen.map(({ wishId }) => wishId)).not.toContain(s.wish.id);
      const reserved = reservedWishIds(await getReservedWishes(ctx, { token: s.link.token }));
      expect(reserved).toHaveLength(2);
      expect(reserved).not.toContain(s.wish.id);
      expectNoContent(await guestReserve(ctx, { wishId: s.wish.id }, { token: s.link.token }));
    });

    it('F6 T075 US6.1, FR-032, R-3: бронь, созданная через G-3, отменяется своим токеном → 204', async () => {
      const s = await setup();
      const token = newReservationToken();
      expectNoContent(
        await guestReserve(
          ctx,
          { wishId: s.vacant.id, reservationToken: token },
          { token: s.link.token },
        ),
      );

      expectNoContent(await cancel(token));
      expect(await reservationRows(ctx)).toEqual([s.guest.reservation]);
    });

    const byOwner = async (s: Setup, url: string) => {
      const response = await send(ctx, 'DELETE', url, undefined, { cookie: s.ownerCookie });
      expect(response.statusCode, response.body).toBe(204);
    };
    const LOSSES: readonly (readonly [string, (s: Setup) => Promise<void>])[] = [
      ...LINK_CHANGES.map(([title, change]) => [title, (s: Setup) => change(ctx, s)] as const),
      [
        'желание исключено, L-8',
        (s) => byOwner(s, `/api/wishlists/${s.list.id}/wishes/${s.wish.id}`),
      ],
      ['желание удалено, W-5', (s) => byOwner(s, `/api/wishes/${s.wish.id}`)],
    ];

    it.each(LOSSES)(
      'F6 T075 US6.3, AC-11, FR-032, FR-037, D-41, D-43: %s → G-5 204, строки, имени и хеша нет; G-4 — 404',
      async (_title, lose) => {
        const s = await setup();
        await lose(s);
        const shown = await getGuestReservation(ctx, { token: s.guest.token });
        expect(shown.json<{ status: string }>().status).toMatch(/^(unavailable|deleted)$/);

        expectNoContent(await cancel(s.guest.token));

        expect(await reservationRows(ctx)).toEqual([]);
        await expectErased(s.guest.token);
        expectRefusal(await getGuestReservation(ctx, { token: s.guest.token }), 404, 'NOT_FOUND');
      },
    );

    it('F6 T075 FR-028, ADR-005: вход прав не меняет — с токеном и cookie владельца, получателя, admin → 204; X-Profile-Id не читается', async () => {
      for (const who of ['owner', 'recipient', 'admin'] as const) {
        await resetDb(ctx.db);
        const s = await setup();

        expectNoContent(
          await cancelGuestReservation(ctx, {
            token: s.guest.token,
            cookie: await sessionCookie(ctx, s[who]),
            profileId: 'not-a-uuid',
          }),
        );
        expect(await reservationRows(ctx)).toEqual([]);
      }
    });
  });

  describe('брони нет: тот же 404, что у G-4 (FR-034, FR-037, D-43)', () => {
    it('F6 T075 FR-034, AC-21: нет заголовка, неверный формат, неизвестный токен, токен ссылки, отменённая бронь → побайтно ответ G-4 без заголовка, БД прежняя; действующий → 204', async () => {
      const s = await setup();
      const cancelled = await createGuestReservation(ctx, {
        wish: s.vacant,
        link: s.link,
        guestName: GUEST_NAME,
      });
      expectNoContent(await cancel(cancelled.token));
      const reference = await getGuestReservation(ctx);
      expectRefusal(reference, 404, 'NOT_FOUND');
      const before = await dbSnapshot(ctx.db);

      for (const [title, authorization] of [
        ...badAuthorizations(s.guest.token),
        ['токен ссылки', `Bearer ${s.link.token}`],
        ['отменённая бронь', `Bearer ${cancelled.token}`],
      ] as const) {
        const response = await cancelGuestReservation(ctx, { authorization });
        expectGuestHeaders(response);
        expect(stableResponse(response), title).toEqual(stableResponse(reference));
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);

      expectNoContent(await cancel(s.guest.token));
    });

    it('F6 T075 FR-012, FR-036, C13: cookie владельца, получателя и admin без токена и с токеном ссылки → тот же 404 с бронью и без, бронь прежняя; токен брони → 204', async () => {
      const s = await setup();
      const attempts = async () => {
        const seen = [];
        for (const user of [s.owner, s.recipient, s.admin]) {
          const cookie = await sessionCookie(ctx, user);
          for (const options of [{}, { token: s.link.token }]) {
            const response = await cancelGuestReservation(ctx, { cookie, ...options });
            expectRefusal(response, 404, 'NOT_FOUND');
            seen.push(stableResponse(response));
          }
        }
        return seen;
      };

      const reserved = await attempts();
      expect(await reservationRows(ctx)).toEqual([s.guest.reservation]);
      expectNoContent(await cancel(s.guest.token));
      expect(await attempts()).toEqual(reserved);
    });

    it('F6 T075 FR-037, D-43, R-3: новая бронь того же желания прежний токен не оживляет: G-4 и G-5 с ним → 404, новая бронь прежняя; её токен → 204', async () => {
      const s = await setup();
      expectNoContent(await cancel(s.guest.token));
      const token = newReservationToken();
      expectNoContent(
        await guestReserve(
          ctx,
          { wishId: s.wish.id, guestName: GUEST_NAME, reservationToken: token },
          { token: s.link.token },
        ),
      );
      const rows = await reservationRows(ctx);

      expectRefusal(await getGuestReservation(ctx, { token: s.guest.token }), 404, 'NOT_FOUND');
      expectRefusal(await cancel(s.guest.token), 404, 'NOT_FOUND');

      expect(await reservationRows(ctx)).toEqual(rows);
      expectNoContent(await cancel(token));
      expect(await reservationRows(ctx)).toEqual([]);
    });

    it('F6 T075 FR-034, FR-046, D-42: владелец удалён E-12 → 404; до удаления токен второй брони → 204', async () => {
      const s = await setup();
      const second = await createGuestReservation(ctx, {
        wish: s.vacant,
        link: s.link,
        guestName: GUEST_NAME,
      });
      expectNoContent(await cancel(second.token));
      const removed = await removeMember(ctx, s.owner.profileId, {
        cookie: await sessionCookie(ctx, s.admin),
      });
      expect(removed.statusCode, removed.body).toBe(204);

      expectRefusal(await cancel(s.guest.token), 404, 'NOT_FOUND');
    });

    it('F6 T075 FR-031, N-SEC-05: токен в query и в теле не принимается → 404, бронь прежняя; в заголовке → 204', async () => {
      const s = await setup();
      const { token } = s.guest;

      expectRefusal(
        await guestSend(ctx, 'DELETE', `${GUEST_RESERVATION_URL}?token=${token}`),
        404,
        'NOT_FOUND',
      );
      expectRefusal(
        await guestSend(ctx, 'DELETE', GUEST_RESERVATION_URL, {}, { reservationToken: token }),
        404,
        'NOT_FOUND',
      );
      expect(await reservationRows(ctx)).toEqual([s.guest.reservation]);
      expectNoContent(await cancel(token));
    });
  });

  describe('изоляция (US2.7, AC-18, FR-036, D-01, N-SEC-02)', () => {
    it('F6 T075 US2.7, AC-18, D-01, permissions.md «Гость»: токен отменяет только свою бронь — брони гостя с тем же именем и гостя другой семьи прежние; их токены → 204', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const book = async (existing: typeof a) => {
        const f = await createGuestFixture(ctx, 2, existing);
        return Promise.all(
          f.wishes.map((wish) =>
            createGuestReservation(ctx, { wish, link: f.link, guestName: GUEST_NAME }),
          ),
        );
      };
      const [first, second] = await book(a);
      const [foreign] = await book(b);
      const others = (await reservationRows(ctx)).filter(({ id }) => id !== first!.reservation.id);
      expect(others).toHaveLength(3);

      expectNoContent(
        await cancelGuestReservation(ctx, {
          token: first!.token,
          // Вход пользователя другой семьи ничего не меняет (FR-028).
          cookie: await sessionCookie(ctx, b.admin),
        }),
      );

      expect(await reservationRows(ctx)).toEqual(others);
      expectNoContent(await cancel(second!.token));
      expectNoContent(await cancel(foreign!.token));
      expect(await reservationRows(ctx)).toHaveLength(1);
    });
  });

  describe('Origin и лимит (FR-050, N-SEC-13, R-9)', () => {
    it.each([
      ['чужой', 'https://evil.example.com'],
      ['нет', null],
    ])(
      'F6 T075 FR-050, N-SEC-13, «Порядок отказов»: Origin — %s → 403 ORIGIN_NOT_ALLOWED с действующим и неизвестным токеном, бронь прежняя; свой Origin → 204',
      async (_title, origin) => {
        const s = await setup();

        for (const token of [s.guest.token, newReservationToken()]) {
          expectRefusal(
            await cancelGuestReservation(ctx, { token, origin }),
            403,
            'ORIGIN_NOT_ALLOWED',
          );
        }
        expect(await reservationRows(ctx)).toEqual([s.guest.reservation]);
        expectNoContent(await cancel(s.guest.token));
      },
    );

    it('F6 T075 N-SEC-07, «Порядок отказов»: лимит адреса исчерпан → 429 с действующим токеном, бронь прежняя; с другого адреса → 204', async () => {
      const s = await setup();
      const ip = nextIp();
      for (let attempt = 1; attempt <= 60; attempt += 1) {
        expect((await cancelGuestReservation(ctx, { ip })).statusCode).toBe(404);
      }

      const limited = await cancelGuestReservation(ctx, { ip, token: s.guest.token });

      expect(limited.statusCode, limited.body).toBe(429);
      expect(await reservationRows(ctx)).toEqual([s.guest.reservation]);
      expectNoContent(await cancel(s.guest.token));
    });
  });

  describe('одновременные отмены (R-4, Edge Cases)', () => {
    it.each([
      ['G-5 того же токена', (s: Setup) => Promise.resolve(() => cancel(s.guest.token))],
      [
        'RS-3 admin-получателя',
        async (s: Setup) => {
          const cookie = await sessionCookie(ctx, s.admin);
          return () => cancelReservation(ctx, s.guest.reservation.id, { cookie });
        },
      ],
    ] as const)(
      'F6 T075 FR-034, FR-037, R-4: G-5 перед COMMIT, одновременно %s — ждёт и получает 404, первая — 204; ошибки 500 нет, строки нет',
      async (title, prepare) => {
        const s = await setup();
        if (title.startsWith('RS-3')) {
          const shared = await send(
            ctx,
            'POST',
            `/api/wishlists/${s.list.id}/shares`,
            { profileIds: [s.admin.profileId] },
            { cookie: s.ownerCookie },
          );
          expect(shared.statusCode, shared.body).toBe(204);
        }
        const run = await prepare(s);
        gate = pauseTransaction(ctx.db, { at: 'commit', match: RESERVATION_DELETE });

        const first = cancel(s.guest.token);
        let next: Promise<TestResponse> | undefined;
        try {
          const reached = await Promise.race([
            gate.paused.then(() => 'paused' as const),
            first.then(({ statusCode }) => statusCode),
          ]);
          expect(reached, 'транзакция не дошла до точки паузы').toBe('paused');

          next = run();
          await waitUntilBlockedBy(ctx, await gate.client);
          gate.release();

          expectNoContent(await first);
          expectRefusal(await next, 404, 'NOT_FOUND');
          expect(await reservationRows(ctx)).toEqual([]);
        } finally {
          gate.release();
          await Promise.allSettled([first, next]);
        }
      },
    );

    it('F6 T075 R-4, P-23: на DELETE lock_timeout 5 с и statement_timeout 5,5 с', async () => {
      const s = await setup();

      const { result, settings } = await withSettingsProbe(ctx.db, 'reservation', 'DELETE', () =>
        cancel(s.guest.token),
      );

      expectNoContent(result);
      expect(settings).toEqual([
        { statementTimeout: LOCK_STATEMENT_TIMEOUT, lockTimeout: LOCK_TIMEOUT },
      ]);
    });
  });

  // F9 T040. Источник: specs/011-gift-history/tasks.md T040; spec.md US5.2, FR-031, FR-033, FR-035;
  // contracts/api.md G-5; AC-6, D-43, SC-006. Ссылка вишлиста отозвана архивом (I-4).
  it.each(['gifted', 'active'] as const)(
    'F9 T040 US5.2, AC-6, FR-031, FR-033, FR-035, D-43, SC-006: бронь %s в архиве → G-5 204, строки, имени и хеша нет; G-4 и повтор → 404; у владельца отметки нет; бронь другого гостя прежняя',
    async (status) => {
      const s = await setup();
      const by = { family: s.family, profileId: s.owner.profileId };
      const [wish, other] = [await createWish(ctx, by), await createWish(ctx, by)];
      const { link } = await createArchivedList(ctx, { ...by, wishes: [wish, other] });
      await ctx.db.delete(reservation);
      const guest = await createGuestReservation(ctx, {
        wish,
        link,
        guestName: GUEST_NAME,
        status,
      });
      const kept = await createGuestReservation(ctx, {
        wish: other,
        link,
        guestName: 'Дядя Лёша',
        status,
      });
      const gifted = async () => {
        const response = await send(ctx, 'GET', `/api/wishes/${wish.id}`, undefined, {
          cookie: s.ownerCookie,
        });
        return response.json<{ gifted: boolean }>().gifted;
      };
      expect(await gifted()).toBe(status === 'gifted');

      expectNoContent(await cancel(guest.token));

      expect(await reservationRows(ctx)).toEqual([kept.reservation]);
      await expectErased(guest.token);
      expectRefusal(await getGuestReservation(ctx, { token: guest.token }), 404, 'NOT_FOUND');
      expectRefusal(await cancel(guest.token), 404, 'NOT_FOUND');
      expect(await gifted()).toBe(false);
      expect((await getGuestReservation(ctx, { token: kept.token })).statusCode).toBe(200);
    },
  );
});
