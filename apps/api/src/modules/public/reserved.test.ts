import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import { wish as wishTable, wishlistItem } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createFamily,
  createGuestReservation,
  createReservation,
  createShareLink,
  createTestContext,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  type TestContext,
} from '../../test/factories.js';
import {
  addListedWish,
  badAuthorizations,
  createGuestFixture,
  expectGuestHeaders,
  getReservedWishes,
  guestSend,
  LINK_CHANGES,
  RESERVED_URL,
  reservedWishIds,
  revokeLink,
  stableResponse,
} from '../../test/guest-reservation-requests.js';
import { dbSnapshot } from '../../test/isolation.js';
import { expectRefusal } from '../../test/reservation-requests.js';
import { delayQueriesUntil } from '../../test/tx-gate.js';

// F6 T044, G-2 `GET /api/public/wishlist/reserved`. Источник: specs/010-reservations/tasks.md T044;
// spec.md US3 (сценарии 1, 2), FR-005, FR-010, FR-019, FR-023, FR-024, FR-028, FR-049, SC-004, SC-005,
// AC-9, AC-18; contracts/api.md G-2, «Порядок отказов», «Уточнения»; research.md R-4, R-5, R-6, S-6;
// ADR-009; РК-1. Роута нет — ответ тоже 404: рядом с каждым отказом — 200 с занятым желанием.

// `assertCan` — настоящий; тест гонки S-6 добавляет к одному вызову отзыв ссылки.
vi.mock('../../authz/policy.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Policy>();
  return { ...actual, assertCan: vi.fn(actual.assertCan) };
});

const actual = await vi.importActual<typeof Policy>('../../authz/policy.js');
const assertCan = vi.mocked(policy.assertCan);

const G1_URL = '/api/public/wishlist';
const GUEST_NAME = 'Тётя Зоя';

const sorted = (wishes: readonly { id: string }[]) => wishes.map(({ id }) => id).sort();

describe('F6 T044 G-2: занятые желания вишлиста ссылки', () => {
  let ctx: TestApp;
  // Второй пул: изменения во время остановленного запроса приложения.
  let side: TestContext;
  let undelay: (() => void) | undefined;

  beforeAll(async () => {
    ctx = await createTestApp();
    side = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    undelay?.();
    undelay = undefined;
    assertCan.mockReset();
    assertCan.mockImplementation(actual.assertCan);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await side.close();
    await ctx.close();
  });

  // Первое желание занял участник, второе — гость, третье свободно.
  async function setup() {
    const f = await createGuestFixture(ctx, 3);
    const [byMember, byGuest, vacant] = f.wishes;
    if (!byMember || !byGuest || !vacant) throw new Error('желания не созданы');
    const memberRow = await createReservation(ctx, { wish: byMember, reserver: f.recipient });
    const guest = await createGuestReservation(ctx, {
      wish: byGuest,
      link: f.link,
      guestName: GUEST_NAME,
    });

    return { ...f, byMember, byGuest, vacant, memberRow, guest };
  }

  describe('ответ (FR-005, FR-019, FR-023)', () => {
    it('F6 T044 US3.2, AC-9, FR-005, FR-019, SC-004: 200 — ровно { wishIds } с занятыми участником и гостем; имён, id брони, свободного желания нет; noindex, no-store, без Set-Cookie; БД прежняя', async () => {
      const s = await setup();
      const before = await dbSnapshot(ctx.db);

      const response = await getReservedWishes(ctx, { token: s.link.token });

      expect(reservedWishIds(response)).toEqual(sorted([s.byMember, s.byGuest]));
      expectGuestHeaders(response);
      for (const secret of [GUEST_NAME, s.recipient.displayName, s.memberRow.id, s.vacant.id]) {
        expect(response.body).not.toContain(secret);
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F6 T044 US3.2, FR-023: занятых нет → { wishIds: [] }, и у вишлиста без желаний; после брони → её желание', async () => {
      const { family, admin } = await createFamily(ctx);
      const vacant = await createGuestFixture(ctx, 2, { family, admin });
      const empty = await createGuestFixture(ctx, 0, { family, admin });

      for (const { link } of [vacant, empty]) {
        const response = await getReservedWishes(ctx, { token: link.token });
        expect(response.statusCode).toBe(200);
        expect(response.body).toBe('{"wishIds":[]}');
      }

      await createReservation(ctx, { wish: vacant.wishes[0]!, reserver: admin });
      expect(reservedWishIds(await getReservedWishes(ctx, { token: vacant.link.token }))).toEqual([
        vacant.wishes[0]!.id,
      ]);
    });

    it('F6 T044 FR-005, «Уточнения»: занятых больше страницы G-1 — все в одном ответе, без повторов', async () => {
      const s = await setup();
      const taken = [s.byMember, s.byGuest];
      for (let index = 0; index < 50; index += 1) {
        const wish = await addListedWish(ctx, s);
        await createReservation(ctx, { wish, reserver: s.recipient });
        taken.push(wish);
      }

      const response = await getReservedWishes(ctx, { token: s.link.token });

      expect(taken).toHaveLength(52);
      expect(reservedWishIds(response)).toEqual(sorted(taken));
    });
  });

  describe('только вишлист ссылки (FR-005, FR-010, FR-049, D-01)', () => {
    it('F6 T044 FR-005, FR-010, C5: занятые желания вне вишлиста, другого вишлиста, удалённое, исключённое — не названы; по ссылке другого вишлиста названо его желание', async () => {
      const s = await setup();
      const owner = { family: s.family, profileId: s.owner.profileId };
      const poolOnly = await createWish(ctx, owner);
      const otherList = await createWishlist(ctx, owner);
      const elsewhere = await addListedWish(ctx, { family: s.family, list: otherList });
      const deleted = await addListedWish(ctx, s);
      const excluded = await addListedWish(ctx, s);
      for (const wish of [poolOnly, elsewhere, deleted, excluded]) {
        await createReservation(ctx, { wish, reserver: s.recipient });
      }
      await ctx.db
        .update(wishTable)
        .set({ deletedAt: new Date() })
        .where(eq(wishTable.id, deleted.id));
      await ctx.db.delete(wishlistItem).where(eq(wishlistItem.wishId, excluded.id));
      const otherLink = await createShareLink(ctx, { family: s.family, wishlistId: otherList.id });

      expect(reservedWishIds(await getReservedWishes(ctx, { token: s.link.token }))).toEqual(
        sorted([s.byMember, s.byGuest]),
      );
      expect(reservedWishIds(await getReservedWishes(ctx, { token: otherLink.token }))).toEqual([
        elsewhere.id,
      ]);
    });

    it('F6 T044 US2.7, AC-18, FR-049, D-01, N-SEC-02: две семьи — каждая ссылка называет занятые желания своего вишлиста', async () => {
      const a = await setup();
      const b = await setup();

      expect(reservedWishIds(await getReservedWishes(ctx, { token: a.link.token }))).toEqual(
        sorted([a.byMember, a.byGuest]),
      );
      expect(reservedWishIds(await getReservedWishes(ctx, { token: b.link.token }))).toEqual(
        sorted([b.byMember, b.byGuest]),
      );
    });

    it('F6 T044 C5, D-01: чужое желание в составе вишлиста — другой семьи или другого владельца, строка в обход L-7 — не названо, как в G-1', async () => {
      const s = await setup();
      const foreign = await setup();
      const third = await addMember(ctx, s.family);
      const alien = await createWish(ctx, { family: s.family, profileId: third.profileId });
      await createReservation(ctx, { wish: alien, reserver: s.recipient });
      for (const wishId of [foreign.byMember.id, alien.id]) {
        await addToWishlist(ctx, { wishlistId: s.list.id, wishId, familyId: s.family.id });
      }

      const response = await getReservedWishes(ctx, { token: s.link.token });

      expect(reservedWishIds(response)).toEqual(sorted([s.byMember, s.byGuest]));
    });
  });

  describe('до действия (FR-024, SC-005)', () => {
    it('F6 T044 US3.1, AC-9, FR-024, SC-005, R-5: G-1 до и после броней побайтно одинаков, ключи прежние, wishIds нет; G-2 тех же броней не пуст', async () => {
      const f = await createGuestFixture(ctx, 2);
      const [first, second] = f.wishes;
      const page = () => guestSend(ctx, 'GET', G1_URL, { token: f.link.token });
      const before = await page();

      await createReservation(ctx, { wish: first!, reserver: f.recipient });
      await createGuestReservation(ctx, { wish: second!, link: f.link, guestName: GUEST_NAME });
      const after = await page();

      expect(before.statusCode).toBe(200);
      expect(stableResponse(after)).toEqual(stableResponse(before));
      expect(Object.keys(after.json<object>()).sort()).toEqual([
        'nextCursor',
        'wishes',
        'wishlist',
      ]);
      // Контроль: брони есть и видны после действия.
      expect(reservedWishIds(await getReservedWishes(ctx, { token: f.link.token }))).toEqual(
        sorted(f.wishes),
      );
    });
  });

  describe('вход прав не меняет (FR-028)', () => {
    it('F6 T044 FR-028, FR-019, РК-1: cookie владельца, получателя, admin и X-Profile-Id — ответ побайтно как без входа', async () => {
      const s = await setup();
      const anonymous = await getReservedWishes(ctx, { token: s.link.token });
      expect(reservedWishIds(anonymous)).toHaveLength(2);

      for (const user of [s.owner, s.recipient, s.admin]) {
        const cookie = await sessionCookie(ctx, user);
        const response = await getReservedWishes(ctx, {
          token: s.link.token,
          cookie,
          profileId: user.profileId,
        });
        expect(stableResponse(response)).toEqual(stableResponse(anonymous));
        // Без токена ссылки сессия гостевых данных не открывает.
        expectRefusal(await getReservedWishes(ctx, { cookie }), 404, 'NOT_FOUND');
      }
    });
  });

  describe('отказы (FR-024 F5, S-6)', () => {
    it('F6 T044 S-6, ADR-009: нет заголовка, неверный формат, неизвестный, отозванный токен и токен брони → побайтно одинаковый 404 с noindex; действующий → 200', async () => {
      const s = await setup();
      const revoked = await createGuestFixture(ctx, 1);
      await createReservation(ctx, { wish: revoked.wishes[0]!, reserver: revoked.recipient });
      expect(
        reservedWishIds(await getReservedWishes(ctx, { token: revoked.link.token })),
      ).toHaveLength(1);
      await revokeLink(ctx, revoked.link);

      const cases = [
        ...badAuthorizations(s.link.token),
        ['отозванный', `Bearer ${revoked.link.token}`],
        ['токен брони', `Bearer ${s.guest.token}`],
      ] as const;
      const reference = await getReservedWishes(ctx);
      expectRefusal(reference, 404, 'NOT_FOUND');
      expectGuestHeaders(reference);
      for (const [title, authorization] of cases) {
        const response = await getReservedWishes(ctx, { authorization });
        expect(stableResponse(response), title).toEqual(stableResponse(reference));
      }

      expect(reservedWishIds(await getReservedWishes(ctx, { token: s.link.token }))).toHaveLength(
        2,
      );
    });

    it('F6 T044 FR-031, N-SEC-05: токен ссылки в query не принимается → 404; в заголовке → 200', async () => {
      const s = await setup();

      expectRefusal(
        await guestSend(ctx, 'GET', `${RESERVED_URL}?token=${s.link.token}`),
        404,
        'NOT_FOUND',
      );
      expect((await getReservedWishes(ctx, { token: s.link.token })).statusCode).toBe(200);
    });

    it('F6 T044 ADR-009, R-8: HEAD → 404; GET → 200', async () => {
      const s = await setup();

      expect((await guestSend(ctx, 'HEAD', RESERVED_URL, { token: s.link.token })).statusCode).toBe(
        404,
      );
      expect((await getReservedWishes(ctx, { token: s.link.token })).statusCode).toBe(200);
    });

    it.each(LINK_CHANGES)(
      'F6 T044 S-6, R-4, I-1: %s после resolveGuest, до запроса занятых → 404, как недействительная; тот же запрос без изменения → 200',
      async (_title, change) => {
        const s = await setup();
        const run = async (between: () => Promise<unknown>) => {
          let changed = false;
          assertCan.mockImplementationOnce((subject, action) => {
            actual.assertCan(subject, action);
            // Субъект установлен: следующий запрос приложения идёт после изменения.
            undelay = delayQueriesUntil(ctx.db, async () => {
              await between();
              changed = true;
            });
          });
          try {
            const response = await getReservedWishes(ctx, { token: s.link.token });
            expect(changed, 'изменение выполнено между субъектом и запросом').toBe(true);
            return response;
          } finally {
            undelay?.();
          }
        };

        expect(reservedWishIds(await run(() => Promise.resolve()))).toHaveLength(2);

        const response = await run(() => change(side, s));
        expectRefusal(response, 404, 'NOT_FOUND');
        expectGuestHeaders(response);
      },
    );
  });

  // F9 T039. Источник: specs/011-gift-history/tasks.md T039; spec.md US4.6, FR-018; contracts/api.md G-2;
  // R-RES-14. Архивный вишлист ссылки — `modules/archive/reserve.test.ts` (T022).
  it('F9 T039 US4.6, FR-018, R-RES-14: подаренные участником, гостем и обезличенная — в wishIds; ответ побайтно тот же, что у занятых', async () => {
    const s = await setup();
    const nameless = await addListedWish(ctx, s);
    const reserver = s.recipient;
    const row = await createReservation(ctx, { wish: nameless, reserver });
    const taken = await getReservedWishes(ctx, { token: s.link.token });
    expect(reservedWishIds(taken)).toEqual(sorted([s.byMember, s.byGuest, nameless]));

    await ctx.db.$client.query(`UPDATE reservation SET status = 'gifted'`);
    await ctx.db.$client.query('UPDATE reservation SET reserver_profile_id = NULL WHERE id = $1', [
      row.id,
    ]);
    const gifted = await getReservedWishes(ctx, { token: s.link.token });

    // Порядок контрактом не определён: тело сравнивается как состав.
    expect(reservedWishIds(gifted)).toEqual(reservedWishIds(taken));
    const shape = (response: typeof taken) => ({
      ...stableResponse(response),
      body: response.body.length,
    });
    expect(shape(gifted)).toEqual(shape(taken));
  });
});
