import type { ErrorEnvelope } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { LOCK_STATEMENT_TIMEOUT, LOCK_TIMEOUT } from '../../db/lock-limits.js';
import { wish as wishTable, wishlistItem } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createGuestReservation,
  createReservation,
  createShareLink,
  createTestContext,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestContext,
  type TestWish,
} from '../../test/factories.js';
import { nextIp, removeMember, send } from '../../test/family-requests.js';
import {
  addListedWish,
  badAuthorizations,
  createGuestFixture,
  expectGuestHeaders,
  getReservedWishes,
  type GuestFixture,
  guestReserve,
  LINK_CHANGES,
  newReservationToken,
  postGuestReservation,
  reservedWishIds,
  revokeLink,
  sha256Hex,
  stableResponse,
} from '../../test/guest-reservation-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { ALL_INVISIBLE, ONLY_INVISIBLE, RLO, ZWSP } from '../../test/invisible.js';
import { dbSnapshot } from '../../test/isolation.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import {
  expectNoContent,
  expectRefusal,
  reservationRows,
  reservationsFor,
  reserve,
} from '../../test/reservation-requests.js';
import { sessionSettings, withSettingsProbe } from '../../test/settings-probe.js';
import { pauseTransaction, type TxGate, waitForLockWaitOrSettle } from '../../test/tx-gate.js';
import { wishFingerprint } from '../reservations/fingerprint.js';

// F6 T045, G-3 `POST /api/public/reservations`. Источник: specs/010-reservations/tasks.md T045;
// spec.md US3 (сценарии 3, 5, 7–9), Edge Cases, FR-003, FR-004, FR-010, FR-014, FR-022, FR-026,
// FR-028, FR-030, FR-049, SC-002, AC-10, AC-18; contracts/api.md G-3, «Порядок отказов»,
// «Уточнения», «Ошибки валидации»; research.md R-2, R-3, R-4, S-4, S-6; data-model.md I-1…I-4; D-04,
// D-08, D-40; РК-1. Роута нет — ответ тоже 404: рядом с каждым отказом — 204 тому, у кого право есть.

const RESERVATION_INSERT = /^insert into "reservation"/i;
const RESERVATION_READ = /^select\b.*\bfrom "reservation"/is;
const KEY_SHARE = /\bfor key share\b/i;
const LOCK_NOT_AVAILABLE = '55P03';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const FOREIGN_ORIGIN = 'https://evil.example.com';
const GUEST_NAME = 'Тётя Зоя';
const TEST_TIMEOUT = 15_000;

describe('F6 T045 G-3: бронь гостя', () => {
  let ctx: TestApp;
  // Второй пул: изменения, пока транзакция приложения остановлена.
  let side: TestContext;
  let gate: TxGate | undefined;

  beforeAll(async () => {
    ctx = await createTestApp();
    side = createTestContext();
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
    await side.close();
    await ctx.close();
  });

  async function setup() {
    const f = await createGuestFixture(ctx, 2);
    const [wish, second] = f.wishes;
    if (!wish || !second) throw new Error('желания не созданы');

    return { ...f, wish, second };
  }

  function guestRow(
    f: GuestFixture,
    wish: TestWish,
    { guestName, token }: { guestName: string; token: string },
  ) {
    return {
      id: expect.any(String) as string,
      familyId: f.family.id,
      wishId: wish.id,
      reserverProfileId: null,
      guestName,
      guestTokenHash: sha256Hex(token),
      shareLinkId: f.link.id,
      wishTitle: wish.title,
      wishFingerprint: wishFingerprint(wish),
      createdAt: expect.any(Date) as Date,
      status: 'active',
    };
  }

  async function expectPaused(current: TxGate, pending: Promise<TestResponse>): Promise<void> {
    const reached = await Promise.race([
      current.paused.then(() => 'paused' as const),
      pending.then((response) => response.statusCode),
    ]);
    expect(reached, 'транзакция не дошла до точки паузы').toBe('paused');
  }

  describe('успех (FR-022, D-04, D-08)', () => {
    it('F6 T045 US3.3, AC-10, FR-022, D-04, D-08, R-3: 204 без тела; токена нет в ответе; в БД — одна строка: SHA-256 токена, имя, share_link_id, название и отпечаток, профиля нет; самого токена в БД нет; G-2 и SH-3 — занято', async () => {
      const s = await setup();
      const token = newReservationToken();

      const response = await guestReserve(
        ctx,
        { wishId: s.wish.id, guestName: GUEST_NAME, reservationToken: token },
        { token: s.link.token },
      );

      expectNoContent(response);
      expectGuestHeaders(response);
      expect(JSON.stringify(response.headers).includes(token), 'токен в заголовках').toBe(false);
      expect(await reservationRows(ctx)).toEqual([
        guestRow(s, s.wish, { guestName: GUEST_NAME, token }),
      ]);
      const stored = JSON.stringify(await dbSnapshot(ctx.db));
      expect(stored.includes(token), 'токен брони в БД').toBe(false);
      expect(stored.includes(s.link.token), 'токен ссылки в БД').toBe(false);
      expect(reservedWishIds(await getReservedWishes(ctx, { token: s.link.token }))).toEqual([
        s.wish.id,
      ]);
      expect(await reservationsFor(ctx, s.list.id, await sessionCookie(ctx, s.recipient))).toEqual([
        { wishId: s.wish.id, state: 'taken', gifted: false },
      ]);
    });

    it('F6 T045 FR-022: желание ребёнка в вишлисте по ссылке → 204', async () => {
      const s = await setup();
      const child = await createChildProfile(ctx, s.family, s.owner, 'Маша');
      const list = await createWishlist(ctx, { family: s.family, profileId: child.profileId });
      const wish = await addListedWish(ctx, { family: s.family, list });
      const link = await createShareLink(ctx, { family: s.family, wishlistId: list.id });

      expectNoContent(await guestReserve(ctx, { wishId: wish.id }, { token: link.token }));
      expect(await reservationRows(ctx)).toMatchObject([{ wishId: wish.id, shareLinkId: link.id }]);
    });

    it.each([
      [
        'символы FR-043 F5 и пробелы по краям',
        ` ${RLO}Тё${ZWSP}тя Зоя ${ALL_INVISIBLE} `,
        GUEST_NAME,
      ],
      ['50 символов после очистки', ` ${'я'.repeat(25)}${ZWSP}${'я'.repeat(25)} `, 'я'.repeat(50)],
      ['1 символ', 'Я', 'Я'],
    ])(
      'F6 T045 US3.8, FR-022: имя — %s → 204, в БД очищенное',
      async (_title, guestName, stored) => {
        const s = await setup();

        expectNoContent(
          await guestReserve(ctx, { wishId: s.wish.id, guestName }, { token: s.link.token }),
        );
        expect((await reservationRows(ctx)).map((row) => row.guestName)).toEqual([stored]);
      },
    );

    it('F6 T045 FR-022, Edge Cases: два гостя с одинаковым именем бронируют разные желания — две независимые строки', async () => {
      const s = await setup();
      const tokens = [newReservationToken(), newReservationToken()] as const;

      for (const [index, wish] of [s.wish, s.second].entries()) {
        expectNoContent(
          await guestReserve(
            ctx,
            { wishId: wish.id, guestName: GUEST_NAME, reservationToken: tokens[index]! },
            { token: s.link.token },
          ),
        );
      }

      const rows = await reservationRows(ctx);
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          guestRow(s, s.wish, { guestName: GUEST_NAME, token: tokens[0] }),
          guestRow(s, s.second, { guestName: GUEST_NAME, token: tokens[1] }),
        ]),
      );
    });
  });

  describe('повтор и занятое желание (FR-004, FR-030, R-3)', () => {
    it('F6 T045 FR-030, R-3, Edge Cases: повтор с тем же токеном → 204, строка, имя и время прежние; другое имя их не меняет', async () => {
      const s = await setup();
      const reservationToken = newReservationToken();
      const book = (guestName: string) =>
        guestReserve(ctx, { wishId: s.wish.id, guestName, reservationToken }, s.link);
      expectNoContent(await book(GUEST_NAME));
      const before = await reservationRows(ctx);
      expect(before).toHaveLength(1);

      for (const name of [GUEST_NAME, 'Дядя Фёдор']) {
        expectNoContent(await book(name));
        expect(await reservationRows(ctx)).toEqual(before);
      }
    });

    it('F6 T045 «Уточнения», R-3: повтор с тем же токеном по новой ссылке того же вишлиста → 204, строка прежняя', async () => {
      const s = await setup();
      const reservationToken = newReservationToken();
      expectNoContent(await guestReserve(ctx, { wishId: s.wish.id, reservationToken }, s.link));
      const before = await reservationRows(ctx);
      await revokeLink(ctx, s.link);
      const next = await createShareLink(ctx, { family: s.family, wishlistId: s.list.id });

      expectNoContent(await guestReserve(ctx, { wishId: s.wish.id, reservationToken }, next));

      expect(await reservationRows(ctx)).toEqual(before);
    });

    it.each(['гость', 'участник'] as const)(
      'F6 T045 US3.7, FR-004, FR-019: желание занял %s, токен другой → 409 WISH_ALREADY_RESERVED без имени и времени; строка прежняя; свободное желание → 204',
      async (who) => {
        const s = await setup();
        if (who === 'гость') {
          await createGuestReservation(ctx, { wish: s.wish, link: s.link, guestName: GUEST_NAME });
        } else {
          await createReservation(ctx, { wish: s.wish, reserver: s.recipient });
        }
        const before = await dbSnapshot(ctx.db);

        const response = await guestReserve(ctx, { wishId: s.wish.id }, s.link);

        // Точное тело: имени, времени и способа брони нет.
        expectRefusal(response, 409, 'WISH_ALREADY_RESERVED');
        expectGuestHeaders(response);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expectNoContent(await guestReserve(ctx, { wishId: s.second.id }, s.link));
      },
    );

    it('F6 T045 R-3, D-08: тот же токен для другого желания → 409, второе желание свободно; с новым токеном → 204', async () => {
      const s = await setup();
      const reservationToken = newReservationToken();
      expectNoContent(await guestReserve(ctx, { wishId: s.wish.id, reservationToken }, s.link));
      const before = await reservationRows(ctx);

      expectRefusal(
        await guestReserve(ctx, { wishId: s.second.id, reservationToken }, s.link),
        409,
        'WISH_ALREADY_RESERVED',
      );
      expect(await reservationRows(ctx)).toEqual(before);
      expectNoContent(await guestReserve(ctx, { wishId: s.second.id }, s.link));
    });
  });

  describe('желание не видно по ссылке (FR-010, FR-026, FR-049, D-40)', () => {
    it('F6 T045 US3.5, AC-10, AC-18, FR-010, FR-026, FR-049, S-13 F5: вне вишлиста, в другом вишлисте, удалённое, исключённое, другой семьи, чужое в составе, несуществующее — свободное и занятое → побайтно одинаковый 404, БД прежняя; желание вишлиста → 204', async () => {
      const s = await setup();
      const foreign = await createGuestFixture(ctx, 2);
      const owner = { family: s.family, profileId: s.owner.profileId };
      const otherList = await createWishlist(ctx, owner);
      const third = await addMember(ctx, s.family);
      const targets: Record<string, TestWish[]> = {
        'вне вишлиста': [await createWish(ctx, owner), await createWish(ctx, owner)],
        'в другом вишлисте': [
          await addListedWish(ctx, { family: s.family, list: otherList }),
          await addListedWish(ctx, { family: s.family, list: otherList }),
        ],
        удалённое: [await addListedWish(ctx, s), await addListedWish(ctx, s)],
        исключённое: [await addListedWish(ctx, s), await addListedWish(ctx, s)],
        'другой семьи': foreign.wishes,
        // Состав — только желания владельца вишлиста той же семьи: строки вставлены в обход L-7.
        'другой семьи в составе': [
          await createWish(ctx, { family: foreign.family, profileId: foreign.owner.profileId }),
          await createWish(ctx, { family: foreign.family, profileId: foreign.owner.profileId }),
        ],
        'другого владельца в составе': [
          await createWish(ctx, { family: s.family, profileId: third.profileId }),
          await createWish(ctx, { family: s.family, profileId: third.profileId }),
        ],
      };
      for (const { id } of targets['удалённое']!) {
        await ctx.db.update(wishTable).set({ deletedAt: new Date() }).where(eq(wishTable.id, id));
      }
      for (const { id } of targets['исключённое']!) {
        await ctx.db.delete(wishlistItem).where(eq(wishlistItem.wishId, id));
      }
      for (const { id } of [
        ...targets['другой семьи в составе']!,
        ...targets['другого владельца в составе']!,
      ]) {
        await addToWishlist(ctx, { wishlistId: s.list.id, wishId: id, familyId: s.family.id });
      }
      for (const [, reserved] of Object.values(targets)) {
        const reserver = reserved!.familyId === s.family.id ? s.recipient : foreign.recipient;
        await createReservation(ctx, { wish: reserved!, reserver });
      }
      const before = await dbSnapshot(ctx.db);

      const reference = await guestReserve(ctx, { wishId: UNKNOWN_ID }, s.link);
      expectRefusal(reference, 404, 'NOT_FOUND');
      expectGuestHeaders(reference);
      for (const [title, wishes] of Object.entries(targets)) {
        for (const [index, wish] of wishes.entries()) {
          const response = await guestReserve(ctx, { wishId: wish.id }, s.link);
          expect(
            stableResponse(response),
            `${title}, ${index === 0 ? 'свободно' : 'занято'}`,
          ).toEqual(stableResponse(reference));
        }
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);

      expectNoContent(await guestReserve(ctx, { wishId: s.wish.id }, s.link));
      // Желание другой семьи бронируется по её ссылке.
      expectNoContent(await guestReserve(ctx, { wishId: foreign.wishes[0]!.id }, foreign.link));
    });
  });

  describe('вход прав не меняет (US3.9, FR-028)', () => {
    it('F6 T045 US3.9, FR-028: вошедший получатель — бронь гостевая: профиля в строке нет, SH-3 показывает ему taken, не mine', async () => {
      const s = await setup();
      const cookie = await sessionCookie(ctx, s.recipient);
      const token = newReservationToken();

      expectNoContent(
        await guestReserve(
          ctx,
          { wishId: s.wish.id, guestName: GUEST_NAME, reservationToken: token },
          { token: s.link.token, cookie, profileId: s.recipient.profileId },
        ),
      );

      expect(await reservationRows(ctx)).toEqual([
        guestRow(s, s.wish, { guestName: GUEST_NAME, token }),
      ]);
      expect(await reservationsFor(ctx, s.list.id, cookie)).toEqual([
        { wishId: s.wish.id, state: 'taken', gifted: false },
      ]);
    });

    it('F6 T045 FR-028, FR-026: желание другого вишлиста, открытого вошедшему, по ссылке → 404; через RS-1 той же cookie → 204; без токена ссылки → 404', async () => {
      const s = await setup();
      const cookie = await sessionCookie(ctx, s.recipient);
      const list = await createWishlist(ctx, {
        family: s.family,
        profileId: s.owner.profileId,
      });
      const wish = await addListedWish(ctx, { family: s.family, list });
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: list.id,
        profileId: s.recipient.profileId,
      });

      expectRefusal(
        await guestReserve(ctx, { wishId: wish.id }, { token: s.link.token, cookie }),
        404,
        'NOT_FOUND',
      );
      expectRefusal(await guestReserve(ctx, { wishId: s.wish.id }, { cookie }), 404, 'NOT_FOUND');
      expect(await reservationRows(ctx)).toEqual([]);

      expectNoContent(await reserve(ctx, wish.id, { cookie }));
      expectNoContent(
        await guestReserve(ctx, { wishId: s.wish.id }, { token: s.link.token, cookie }),
      );
    });

    it('F6 T045 РК-1, FR-028: вошедший владелец по своей ссылке — та же гостевая бронь, что без входа', async () => {
      const s = await setup();
      const cookie = await sessionCookie(ctx, s.owner);

      const signedIn = await guestReserve(
        ctx,
        { wishId: s.wish.id },
        { token: s.link.token, cookie },
      );
      const anonymous = await guestReserve(ctx, { wishId: s.second.id }, s.link);

      expectNoContent(signedIn);
      expect(stableResponse(signedIn)).toEqual(stableResponse(anonymous));
      expect((await reservationRows(ctx)).map((row) => row.reserverProfileId)).toEqual([
        null,
        null,
      ]);
    });
  });

  describe('валидация (US3.8, «Ошибки валидации»)', () => {
    type Field = { path: string; code: string };
    const valid = { guestName: GUEST_NAME, reservationToken: 'A'.repeat(43) };
    const NAME = (code: string): Field[] => [{ path: 'guestName', code }];
    const TOKEN: Field[] = [{ path: 'reservationToken', code: 'invalid_format' }];

    const INVALID: readonly (readonly [string, Record<string, unknown>, Field[]])[] = [
      ['имя пустое', { guestName: '' }, NAME('too_small')],
      ['имя из пробелов', { guestName: '   ' }, NAME('too_small')],
      ...ONLY_INVISIBLE.map(
        ([title, guestName]) => [`имя: ${title}`, { guestName }, NAME('too_small')] as const,
      ),
      ['имя из 51 символа', { guestName: 'я'.repeat(51) }, NAME('too_big')],
      ['управляющий символ в имени', { guestName: 'Зо\u0007я' }, NAME('invalid_format')],
      ['перевод строки в имени', { guestName: 'Зо\nя' }, NAME('invalid_format')],
      ['токен из 42 символов', { reservationToken: 'A'.repeat(42) }, TOKEN],
      ['токен из 44 символов', { reservationToken: 'A'.repeat(44) }, TOKEN],
      ['токен с символом =', { reservationToken: `${'A'.repeat(42)}=` }, TOKEN],
      ['токен с символом +', { reservationToken: `${'A'.repeat(42)}+` }, TOKEN],
      ['wishId не UUID', { wishId: 'x' }, [{ path: 'wishId', code: 'invalid_format' }]],
    ];

    it.each(INVALID)(
      'F6 T045 US3.8, FR-022: %s → 400 с путём и кодом поля; присланных значений в ответе нет; брони нет; исправленное тело → 204',
      async (_title, change, fields) => {
        const s = await setup();
        const body = { wishId: s.wish.id, ...valid };

        const response = await postGuestReservation(ctx, { ...body, ...change }, s.link);

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(response.json<ErrorEnvelope>()).toEqual({
          error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR', fields },
        });
        expectGuestHeaders(response);
        expect(await reservationRows(ctx)).toEqual([]);
        expectNoContent(await postGuestReservation(ctx, body, s.link));
      },
    );

    it.each(['wishId', 'guestName', 'reservationToken'] as const)(
      'F6 T045 FR-022: нет поля %s → 400 с этим полем; брони нет; полное тело → 204',
      async (field) => {
        const s = await setup();
        const body: Record<string, string> = { wishId: s.wish.id, ...valid };
        const partial = Object.fromEntries(Object.entries(body).filter(([key]) => key !== field));

        const response = await postGuestReservation(ctx, partial, s.link);

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
        expect(response.json<ErrorEnvelope>().error.fields?.map(({ path }) => path)).toEqual([
          field,
        ]);
        expect(await reservationRows(ctx)).toEqual([]);
        expectNoContent(await postGuestReservation(ctx, body, s.link));
      },
    );
  });

  describe('порядок отказов (FR-050, N-SEC-13)', () => {
    it.each([
      ['чужой', FOREIGN_ORIGIN],
      ['отсутствует', null],
    ])(
      'F6 T045 FR-050, N-SEC-13: Origin %s → 403 ORIGIN_NOT_ALLOWED раньше тела и токена, брони нет; свой Origin → 204',
      async (_title, origin) => {
        const s = await setup();
        const options = { token: s.link.token, origin };

        for (const response of [
          await guestReserve(ctx, { wishId: s.wish.id }, options),
          await postGuestReservation(ctx, {}, options),
          await guestReserve(ctx, { wishId: s.wish.id }, { origin }),
        ]) {
          expectRefusal(response, 403, 'ORIGIN_NOT_ALLOWED');
        }
        expect(await reservationRows(ctx)).toEqual([]);
        expectNoContent(await guestReserve(ctx, { wishId: s.wish.id }, s.link));
      },
    );

    it('F6 T045 «Порядок отказов»: неверное тело без токена ссылки → 400, не 404', async () => {
      const s = await setup();

      expectEnvelope(await postGuestReservation(ctx, {}), 400, 'VALIDATION_ERROR');
      expectRefusal(await guestReserve(ctx, { wishId: s.wish.id }), 404, 'NOT_FOUND');
      expectNoContent(await guestReserve(ctx, { wishId: s.wish.id }, s.link));
    });

    it('F6 T045 FR-034 F5, ADR-009: нет заголовка, неверный формат, неизвестный, отозванный токен и токен брони → побайтно одинаковый 404 для свободного и занятого, брони нет; действующий → 204', async () => {
      const s = await setup();
      const guest = await createGuestReservation(ctx, {
        wish: s.second,
        link: s.link,
        guestName: GUEST_NAME,
      });
      const revoked = await createGuestFixture(ctx, 1);
      await revokeLink(ctx, revoked.link);
      const before = await dbSnapshot(ctx.db);
      const reference = await guestReserve(ctx, { wishId: s.wish.id });
      expectRefusal(reference, 404, 'NOT_FOUND');

      for (const [title, authorization, wishId] of [
        ...[s.wish.id, s.second.id].flatMap((id) =>
          badAuthorizations(s.link.token).map(([name, value]) => [name, value, id] as const),
        ),
        ['отозванный', `Bearer ${revoked.link.token}`, revoked.wishes[0]!.id],
        ['токен брони', `Bearer ${guest.token}`, s.wish.id],
      ] as const) {
        const response = await guestReserve(ctx, { wishId }, { authorization });
        expect(stableResponse(response), title).toEqual(stableResponse(reference));
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);

      expectNoContent(await guestReserve(ctx, { wishId: s.wish.id }, s.link));
    });
  });

  describe('одна бронь на желание (FR-003, D-03, SC-002)', () => {
    it(
      'F6 T045 SC-002, FR-003, AC-2, D-03: одновременные брони 6 гостей и 4 участников, три желания — у каждого ровно одна 204, остальные 409; строка одна — победителя',
      async () => {
        const s = await setup();
        const members = [];
        for (let index = 0; index < 4; index += 1) {
          const user = await addMember(ctx, s.family);
          await shareWishlist(ctx, {
            family: s.family,
            wishlistId: s.list.id,
            profileId: user.profileId,
          });
          members.push({ profileId: user.profileId, cookie: await sessionCookie(ctx, user) });
        }

        for (const wish of [s.wish, s.second, await addListedWish(ctx, s)]) {
          const guests = Array.from({ length: 6 }, newReservationToken);
          const attempts = [
            ...guests.map((token) => ({
              winner: { reserverProfileId: null, guestTokenHash: sha256Hex(token) },
              run: () => guestReserve(ctx, { wishId: wish.id, reservationToken: token }, s.link),
            })),
            ...members.map(({ profileId, cookie }) => ({
              winner: { reserverProfileId: profileId, guestTokenHash: null },
              run: () => reserve(ctx, wish.id, { cookie }),
            })),
          ];

          const responses = await Promise.all(attempts.map(({ run }) => run()));

          const winners = attempts.filter((_item, index) => responses[index]?.statusCode === 204);
          expect(winners).toHaveLength(1);
          for (const response of responses.filter(({ statusCode }) => statusCode !== 204)) {
            expectRefusal(response, 409, 'WISH_ALREADY_RESERVED');
          }
          const rows = (await reservationRows(ctx)).filter((row) => row.wishId === wish.id);
          expect(rows).toHaveLength(1);
          expect(rows[0]).toMatchObject(winners[0]!.winner);
        }
      },
      TEST_TIMEOUT,
    );

    type Second = (
      s: Awaited<ReturnType<typeof setup>>,
      token: string,
    ) => Promise<TestResponse> | TestResponse;
    const SECONDS: readonly (readonly [string, 204 | 409, Second])[] = [
      [
        'повтор того же гостя',
        204,
        (s, reservationToken) =>
          guestReserve(ctx, { wishId: s.wish.id, reservationToken, guestName: 'Иное' }, s.link),
      ],
      ['другой гость', 409, (s) => guestReserve(ctx, { wishId: s.wish.id }, s.link)],
      [
        'тот же токен, другое желание',
        409,
        (s, reservationToken) =>
          guestReserve(ctx, { wishId: s.second.id, reservationToken }, s.link),
      ],
      [
        'участник',
        409,
        async (s) => {
          const cookie = await sessionCookie(side, s.recipient);
          return reserve(ctx, s.wish.id, { cookie });
        },
      ],
    ];

    it.each(SECONDS)(
      'F6 T045 FR-003, FR-030, R-3, R-4: первая бронь гостя перед COMMIT, %s ждёт её; после COMMIT → %i, не 500; строка одна, первой брони',
      async (_title, status, second) => {
        const s = await setup();
        const token = newReservationToken();
        gate = pauseTransaction(ctx.db, { at: 'commit', match: RESERVATION_INSERT });

        const first = guestReserve(
          ctx,
          { wishId: s.wish.id, guestName: GUEST_NAME, reservationToken: token },
          s.link,
        );
        let next: Promise<TestResponse> | undefined;
        try {
          await expectPaused(gate, first);

          next = Promise.resolve(second(s, token));
          await waitUntilBlockedBy(ctx, await gate.client);
          gate.release();

          expectNoContent(await first);
          if (status === 204) expectNoContent(await next);
          else expectRefusal(await next, 409, 'WISH_ALREADY_RESERVED');
          expect(await reservationRows(ctx)).toEqual([
            guestRow(s, s.wish, { guestName: GUEST_NAME, token }),
          ]);
        } finally {
          gate.release();
          await Promise.allSettled([first, next]);
        }
      },
      TEST_TIMEOUT,
    );

    it(
      'F6 T045 R-4 (шаг 5): бронь исчезла между вставкой и чтением → 409 без цикла, строки нет; повтор → 204',
      async () => {
        const s = await setup();
        await createReservation(ctx, { wish: s.wish, reserver: s.recipient });
        gate = pauseTransaction(ctx.db, { at: 'first-query', match: RESERVATION_READ });

        const booking = guestReserve(ctx, { wishId: s.wish.id }, s.link);
        try {
          await expectPaused(gate, booking);
          await side.db.$client.query('DELETE FROM reservation');
          gate.release();

          expectRefusal(await booking, 409, 'WISH_ALREADY_RESERVED');
          expect(await reservationRows(ctx)).toEqual([]);
          expectNoContent(await guestReserve(ctx, { wishId: s.wish.id }, s.link));
        } finally {
          gate.release();
          await Promise.allSettled([booking]);
        }
      },
      TEST_TIMEOUT,
    );
  });

  describe('изменение между resolveGuest и блокировкой (S-6, R-4, I-1, I-4)', () => {
    const CHANGES = [
      ...LINK_CHANGES,
      [
        'желание исключено',
        async (other: TestContext, s: GuestFixture) => {
          await other.db.delete(wishlistItem).where(eq(wishlistItem.wishlistId, s.list.id));
        },
      ],
      [
        'желание удалено',
        async (other: TestContext, s: GuestFixture) => {
          await other.db
            .update(wishTable)
            .set({ deletedAt: new Date() })
            .where(eq(wishTable.ownerProfileId, s.owner.profileId));
        },
      ],
    ] as const;

    // Бронь остановлена перед `SELECT … FOR KEY SHARE`; `change` зафиксирован до продолжения.
    async function bookAcross(s: GuestFixture, wish: TestWish, change: () => Promise<unknown>) {
      const current = pauseTransaction(ctx.db, { at: 'first-query', match: KEY_SHARE });
      gate = current;
      const booking = guestReserve(ctx, { wishId: wish.id }, s.link);
      try {
        await expectPaused(current, booking);
        await change();
        current.release();

        return await booking;
      } finally {
        current.restore();
        await Promise.allSettled([booking]);
      }
    }

    it.each(CHANGES)(
      'F6 T045 S-6, R-4: %s после resolveGuest → 404, строки брони нет; та же пауза без изменения → 204',
      async (_title, change) => {
        const s = await setup();

        expectNoContent(await bookAcross(s, s.second, () => Promise.resolve()));
        const rows = await reservationRows(ctx);
        expect(rows).toHaveLength(1);

        const response = await bookAcross(s, s.wish, () => change(side, s));
        expectRefusal(response, 404, 'NOT_FOUND');
        expectGuestHeaders(response);
        expect(await reservationRows(ctx)).toEqual(rows);
      },
      TEST_TIMEOUT,
    );
  });

  describe('удаление владельца желания (Edge Cases, D-42, РК-12)', () => {
    async function deletionSetup(name: 'E-12' | 'CH-5') {
      const f = await createGuestFixture(ctx, 0);
      const cookie = await sessionCookie(ctx, f.admin);
      const ownerId =
        name === 'CH-5'
          ? (await createChildProfile(ctx, f.family, f.recipient)).profileId
          : f.owner.profileId;
      const list = await createWishlist(ctx, { family: f.family, profileId: ownerId });
      const wish = await addListedWish(ctx, { family: f.family, list });
      const link = await createShareLink(ctx, { family: f.family, wishlistId: list.id });

      return {
        book: () => guestReserve(ctx, { wishId: wish.id }, link),
        remove: () =>
          name === 'CH-5'
            ? send(ctx, 'DELETE', `/api/family/children/${ownerId}`, undefined, { cookie })
            : removeMember(ctx, ownerId, { cookie }),
      };
    }

    it.each(['E-12', 'CH-5'] as const)(
      'F6 T101 Edge Cases, R-4, D-42: %s владельца ждёт незавершённую бронь гостя; обе — 204, строк 0',
      async (name) => {
        const s = await deletionSetup(name);
        gate = pauseTransaction(ctx.db, { at: 'commit', match: RESERVATION_INSERT });

        const booking = s.book();
        let deletion: Promise<TestResponse> | undefined;
        try {
          await expectPaused(gate, booking);
          deletion = s.remove();
          await waitUntilBlockedBy(ctx, await gate.client);
          gate.release();

          expectNoContent(await booking);
          const deleted = await deletion;
          expect(deleted.statusCode, deleted.body).toBe(204);
          expect(await reservationRows(ctx)).toEqual([]);
        } finally {
          gate.release();
          await Promise.allSettled([booking, deletion]);
        }
      },
      TEST_TIMEOUT,
    );

    it.each([
      ['E-12', /^delete from "user"/i],
      ['CH-5', /^delete from "profile"/i],
    ] as const)(
      'F6 T101 Edge Cases, R-4: %s владельца не завершено → бронь гостя ждёт, затем 404, не 500; строк нет',
      async (name, match) => {
        const s = await deletionSetup(name);
        gate = pauseTransaction(ctx.db, { at: 'commit', match });

        const deletion = s.remove();
        let booking: Promise<TestResponse> | undefined;
        try {
          await expectPaused(gate, deletion);
          booking = s.book();
          await waitUntilBlockedBy(ctx, await gate.client);
          gate.release();

          const deleted = await deletion;
          expect(deleted.statusCode, deleted.body).toBe(204);
          expectRefusal(await booking, 404, 'NOT_FOUND');
          expect(await reservationRows(ctx)).toEqual([]);
        } finally {
          gate.release();
          await Promise.allSettled([deletion, booking]);
        }
      },
      TEST_TIMEOUT,
    );
  });

  describe('владелец не ждёт бронь гостя (FR-014, R-4)', () => {
    type Setup = Awaited<ReturnType<typeof setup>>;
    const ACTIONS: readonly {
      name: string;
      status: number;
      method: 'POST' | 'PUT' | 'DELETE';
      url: (s: Setup) => string;
      payload?: object;
    }[] = [
      {
        name: 'W-4',
        status: 200,
        method: 'PUT',
        url: (s) => `/api/wishes/${s.wish.id}`,
        payload: { title: 'Другое название' },
      },
      { name: 'W-5', status: 204, method: 'DELETE', url: (s) => `/api/wishes/${s.wish.id}` },
      { name: 'L-5', status: 204, method: 'DELETE', url: (s) => `/api/wishlists/${s.list.id}` },
      {
        name: 'L-8',
        status: 204,
        method: 'DELETE',
        url: (s) => `/api/wishlists/${s.list.id}/wishes/${s.wish.id}`,
      },
      { name: 'L-14', status: 201, method: 'POST', url: (s) => `/api/wishlists/${s.list.id}/link` },
      {
        name: 'L-15',
        status: 204,
        method: 'DELETE',
        url: (s) => `/api/wishlists/${s.list.id}/link`,
      },
    ];

    it.each(ACTIONS)(
      'F6 T045 FR-014, R-4, D-41: бронь гостя перед COMMIT → $name не ждёт: $status; бронь — 204, строка остаётся',
      async ({ status, method, url, payload }) => {
        const s = await setup();
        const cookie = await sessionCookie(ctx, s.owner);
        gate = pauseTransaction(ctx.db, { at: 'commit', match: RESERVATION_INSERT });

        const booking = guestReserve(ctx, { wishId: s.wish.id }, s.link);
        let action: Promise<TestResponse> | undefined;
        try {
          await expectPaused(gate, booking);

          action = send(ctx, method, url(s), payload, { cookie });
          expect(await waitForLockWaitOrSettle(ctx.db, action)).toBe('settled');
          const response = await action;
          expect(response.statusCode, response.body).toBe(status);
          gate.release();

          expectNoContent(await booking);
          expect(await reservationRows(ctx)).toMatchObject([
            { wishId: s.wish.id, wishTitle: s.wish.title, shareLinkId: s.link.id },
          ]);
        } finally {
          gate.release();
          await Promise.allSettled([booking, action]);
        }
      },
      TEST_TIMEOUT,
    );

    it(
      'F6 T045 R-4, S-6: до вставки заблокировано только желание — FOR KEY SHARE; профиль владельца, вишлист, его состав и ссылка свободны',
      async () => {
        const s = await setup();
        const holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
        await holder.connect();
        // `null` — блокировка взята, иначе код ошибки Postgres. Имена — литералы теста.
        const tryLock = async (table: string, column: string, id: string, strength: string) => {
          await holder.query('BEGIN');
          try {
            const { rowCount } = await holder.query(
              `SELECT 1 FROM ${table} WHERE ${column} = $1 FOR ${strength} NOWAIT`,
              [id],
            );
            return (rowCount ?? 0) > 0 ? null : 'нет строк';
          } catch (error) {
            return (error as { code?: string }).code;
          } finally {
            await holder.query('ROLLBACK');
          }
        };
        gate = pauseTransaction(ctx.db, { at: 'first-query', match: RESERVATION_INSERT });

        const booking = guestReserve(ctx, { wishId: s.wish.id }, s.link);
        try {
          await expectPaused(gate, booking);

          expect({
            wish: await tryLock('wish', 'id', s.wish.id, 'UPDATE'),
            wishNoKey: await tryLock('wish', 'id', s.wish.id, 'NO KEY UPDATE'),
            owner: await tryLock('profile', 'id', s.owner.profileId, 'UPDATE'),
            wishlist: await tryLock('wishlist', 'id', s.list.id, 'UPDATE'),
            item: await tryLock('wishlist_item', 'wishlist_id', s.list.id, 'UPDATE'),
            link: await tryLock('share_link', 'id', s.link.id, 'UPDATE'),
          }).toEqual({
            wish: LOCK_NOT_AVAILABLE,
            wishNoKey: null,
            owner: null,
            wishlist: null,
            item: null,
            link: null,
          });
          gate.release();
          expectNoContent(await booking);
        } finally {
          gate.release();
          await Promise.allSettled([booking]);
          await holder.end();
        }
      },
      TEST_TIMEOUT,
    );

    it('F6 T045 R-4, P-23: при вставке действует lock_timeout, statement_timeout снят; после запроса настройки соединения прежние', async () => {
      const s = await setup();
      const initial = await sessionSettings(ctx.db);

      const { result, settings } = await withSettingsProbe(ctx.db, 'reservation', 'INSERT', () =>
        guestReserve(ctx, { wishId: s.wish.id }, { token: s.link.token, ip: nextIp() }),
      );

      expectNoContent(result);
      expect(settings).toEqual([
        { statementTimeout: initial.statementTimeout, lockTimeout: LOCK_TIMEOUT },
      ]);
      expect(LOCK_STATEMENT_TIMEOUT).not.toBe(initial.statementTimeout);
      expect(await sessionSettings(ctx.db)).toEqual(initial);
    });
  });
});
