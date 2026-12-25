import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { createFamily, createGuestReservation, resetDb } from '../../test/factories.js';
import {
  createGuestFixture,
  getGuestReservation,
  getReservedWishes,
  type GuestFixture,
  guestReserve,
  reservedWishIds,
} from '../../test/guest-reservation-requests.js';
import type { TestResponse } from '../../test/http.js';
import {
  expectNoContent,
  expectRefusal,
  reservationRows,
} from '../../test/reservation-requests.js';

// F6 T044, T045, T047: `family_id` субъекта — в самом запросе данных G-2…G-4 (C5, D-01, ADR-004,
// S-6). Составные FK не дают создать ссылку, вишлист и бронь разных семей, поэтому на обычных данных
// условие не видно. Здесь субъекту после `assertCan` подставлена чужая семья: запрос с условием
// строк не находит — 404, запрос только по id ссылки или брони отдаёт данные.

vi.mock('../../authz/policy.js', async (importOriginal) => {
  const actual = await importOriginal<typeof Policy>();
  return { ...actual, assertCan: vi.fn(actual.assertCan) };
});

const actual = await vi.importActual<typeof Policy>('../../authz/policy.js');
const assertCan = vi.mocked(policy.assertCan);

type Setup = GuestFixture & { reservationToken: string };

describe('F6 T044, T045, T047 C5, D-01, S-6: семья субъекта в запросе данных', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    assertCan.mockReset();
    assertCan.mockImplementation(actual.assertCan);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Второе желание занято гостем, первое свободно.
  async function setup(): Promise<Setup> {
    const f = await createGuestFixture(ctx, 2);
    const guest = await createGuestReservation(ctx, {
      wish: f.wishes[1]!,
      link: f.link,
      guestName: 'Тётя Зоя',
    });

    return { ...f, reservationToken: guest.token };
  }

  const ROUTES: readonly [
    string,
    (s: Setup) => Promise<TestResponse>,
    (response: TestResponse, s: Setup) => void,
  ][] = [
    [
      'T044 G-2',
      (s) => getReservedWishes(ctx, { token: s.link.token }),
      (response, s) => {
        expect(reservedWishIds(response)).toEqual([s.wishes[1]!.id]);
      },
    ],
    [
      'T045 G-3',
      (s) => guestReserve(ctx, { wishId: s.wishes[0]!.id }, { token: s.link.token }),
      expectNoContent,
    ],
    [
      'T047 G-4',
      (s) => getGuestReservation(ctx, { token: s.reservationToken }),
      (response) => {
        expect(response.statusCode, response.body).toBe(200);
      },
    ],
  ];

  it.each(ROUTES)(
    'F6 %s: у субъекта чужая семья → 404, брони прежние; субъект без изменений → успех',
    async (_title, request, expectSuccess) => {
      const s = await setup();
      const foreign = await createFamily(ctx);
      const before = await reservationRows(ctx);

      assertCan.mockImplementationOnce((subject, action) => {
        actual.assertCan(subject, action);
        (subject as { familyId: string }).familyId = foreign.family.id;
      });
      const response = await request(s);

      expectRefusal(response, 404, 'NOT_FOUND');
      expect(await reservationRows(ctx)).toEqual(before);
      expectSuccess(await request(s), s);
    },
  );
});
