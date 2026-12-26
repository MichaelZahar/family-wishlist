import type { RateLimitOptions } from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest, FastifyServerOptions } from 'fastify';
import type * as FastifyModule from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  createGuestReservation,
  createReservation,
  createShareLink,
  resetDb,
  type TestShareLink,
} from '../../test/factories.js';
import {
  addListedWish,
  createGuestFixture,
  expectGuestHeaders,
  expectRateLimited,
  getGuestReservation,
  getReservedWishes,
  type GuestFixture,
  type GuestRequestOptions,
  guestReserve,
  guestSend,
  newReservationToken,
  postGuestReservation,
  revokeLink,
} from '../../test/guest-reservation-requests.js';
import type { TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import {
  expectNoContent,
  expectRefusal,
  reservationRows,
} from '../../test/reservation-requests.js';

// F6 T046, лимиты G-3: 10 в час на пару «ссылка + IP» и общий 60 в минуту на IP. Источник:
// specs/010-reservations/tasks.md T046; spec.md US3 (сценарий 6), FR-027, SC-006, AC-10; N-SEC-07;
// contracts/api.md, «Порядок отказов», «Уточнения»; research.md R-9, S-7. Роута нет — `404` вместо
// `204` и `429`. Счётчики живут в экземпляре приложения: у каждого теста — своё приложение.

// Опции каждого вызова `app.createRateLimit(options)`: хранилище этого ограничителя ни в ответе, ни в
// `config` роута не видно (R-9, S-7).
const created = vi.hoisted(() => ({ options: [] as unknown[] }));

vi.mock('fastify', async (importOriginal) => {
  const actual = await importOriginal<typeof FastifyModule>();
  const create = (options?: FastifyServerOptions) => {
    const app = actual.fastify(options);
    const decorate = app.decorate.bind(app) as (name: string, value: unknown) => FastifyInstance;
    app.decorate = ((name: string, value: unknown) => {
      if (name !== 'createRateLimit') return decorate(name, value);
      const original = value as (options?: unknown) => unknown;
      return decorate(name, function (this: unknown, limit?: unknown) {
        created.options.push(limit);
        return original.call(this, limit);
      });
    }) as typeof app.decorate;
    return app;
  };
  const wrapped = Object.assign(create, actual.fastify);

  return { ...actual, default: wrapped, fastify: wrapped };
});

const HOUR_LIMIT = 10;
const MINUTE_LIMIT = 60;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const STORE_SIZE = 100_000;
const G1_URL = '/api/public/wishlist';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const IP = '203.0.113.190';
const OTHER_IP = '203.0.113.191';
// Окно часа: `Retry-After` больше минуты отличает лимит 10 в час от общего.
const HOUR_WINDOW = { min: 61, max: 3600 };

describe('F6 T046 G-3: лимит 10 в час на ссылку и IP (FR-027, R-9)', { timeout: 30_000 }, () => {
  let ctx: TestApp;

  beforeEach(async () => {
    created.options.length = 0;
    ctx = await createTestApp();
    await resetDb(ctx.db);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Вишлист: `wishes` свободны, `taken` занято участником.
  async function setup(wishCount = 1) {
    const f = await createGuestFixture(ctx, wishCount);
    const taken = await addListedWish(ctx, f);
    await createReservation(ctx, { wish: taken, reserver: f.recipient });

    return { ...f, taken };
  }

  // `count` запросов G-3 несуществующего желания: каждый — `404` и в счёте лимита.
  async function spend(link: Pick<TestShareLink, 'token'>, ip: string, count = HOUR_LIMIT) {
    for (let attempt = 1; attempt <= count; attempt += 1) {
      const response = await guestReserve(ctx, { wishId: UNKNOWN_ID }, { token: link.token, ip });
      expect(response.statusCode, `запрос № ${attempt}`).toBe(404);
    }
  }

  function book(
    f: GuestFixture,
    link: Pick<TestShareLink, 'token'>,
    ip: string,
    wishId = f.wishes[0]!.id,
  ) {
    return guestReserve(ctx, { wishId }, { token: link.token, ip });
  }

  it('F6 T046 US3.6, AC-10, FR-027, SC-006, N-SEC-07: 10 броней с одной ссылки и IP → 204; 11-я → 429 с Retry-After часа, строки нет; x-ratelimit-* — общего лимита 60', async () => {
    const s = await setup(HOUR_LIMIT + 1);

    for (const [index, wish] of s.wishes.slice(0, HOUR_LIMIT).entries()) {
      const response = await book(s, s.link, IP, wish.id);
      expectNoContent(response);
      expect(response.headers['x-ratelimit-limit']).toBe(String(MINUTE_LIMIT));
      expect(response.headers['x-ratelimit-remaining']).toBe(String(MINUTE_LIMIT - index - 1));
      expect(response.headers).not.toHaveProperty('retry-after');
    }
    const before = await dbSnapshot(ctx.db);

    const response = await book(s, s.link, IP, s.wishes[HOUR_LIMIT]!.id);

    expectRateLimited(response, HOUR_WINDOW);
    expectGuestHeaders(response);
    expect(response.headers['x-ratelimit-limit']).toBe(String(MINUTE_LIMIT));
    expect(response.headers['x-ratelimit-remaining']).toBe(String(MINUTE_LIMIT - HOUR_LIMIT - 1));
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  });

  describe('что идёт в счёт (R-9, «Уточнения»)', () => {
    type Attempt = {
      status: number;
      run: (s: Awaited<ReturnType<typeof setup>>, token: string) => Promise<TestResponse>;
    };
    const COUNTED: Record<string, Attempt> = {
      'повтор своей брони': {
        status: 204,
        run: (s, reservationToken) =>
          guestReserve(
            ctx,
            { wishId: s.wishes[0]!.id, reservationToken },
            { token: s.link.token, ip: IP },
          ),
      },
      'не найдено': { status: 404, run: (s) => book(s, s.link, IP, UNKNOWN_ID) },
      занято: { status: 409, run: (s) => book(s, s.link, IP, s.taken.id) },
    };

    it.each(Object.entries(COUNTED))(
      'F6 T046 FR-027, R-9: %s — 10 ответов, 11-й запрос → 429: отказ не зависит от занятости желания; брони нет',
      async (_title, { status, run }) => {
        const s = await setup(2);
        const token = newReservationToken();

        for (let attempt = 1; attempt <= HOUR_LIMIT; attempt += 1) {
          expect((await run(s, token)).statusCode, `запрос № ${attempt}`).toBe(status);
        }
        const rows = await reservationRows(ctx);

        for (const wishId of [s.wishes[1]!.id, s.taken.id, UNKNOWN_ID]) {
          expectRateLimited(await book(s, s.link, IP, wishId), HOUR_WINDOW);
        }
        expect(await reservationRows(ctx)).toEqual(rows);
      },
    );

    it('F6 T046 FR-027, R-9: 204, 404 и 409 — один счётчик', async () => {
      const s = await setup(2);
      const token = newReservationToken();
      const kinds = Object.values(COUNTED);

      for (let attempt = 0; attempt < HOUR_LIMIT; attempt += 1) {
        const { status, run } = kinds[attempt % kinds.length]!;
        expect((await run(s, token)).statusCode, `запрос № ${attempt + 1}`).toBe(status);
      }

      expectRateLimited(await book(s, s.link, IP, s.wishes[1]!.id), HOUR_WINDOW);
    });

    it.each<[string, number, (s: GuestFixture) => Promise<TestResponse>]>([
      [
        '400 — ошибка валидации',
        400,
        (s) =>
          postGuestReservation(
            ctx,
            { wishId: s.wishes[0]!.id, guestName: '', reservationToken: newReservationToken() },
            { token: s.link.token, ip: IP },
          ),
      ],
      ['404 — недействительная ссылка', 404, (s) => book(s, { token: newReservationToken() }, IP)],
      [
        '403 — чужой Origin',
        403,
        (s) =>
          guestReserve(
            ctx,
            { wishId: s.wishes[0]!.id },
            { token: s.link.token, ip: IP, origin: 'https://evil.example.com' },
          ),
      ],
    ])(
      'F6 T046 R-9, «Уточнения»: %s — не в счёт: после 12 таких ответов 10 запросов проходят, 11-й → 429',
      async (_title, status, run) => {
        const s = await setup();

        for (let attempt = 1; attempt <= HOUR_LIMIT + 2; attempt += 1) {
          expect((await run(s)).statusCode, `запрос № ${attempt}`).toBe(status);
        }
        await spend(s.link, IP, HOUR_LIMIT - 1);
        expectNoContent(await book(s, s.link, IP));

        expectRateLimited(await book(s, s.link, IP), HOUR_WINDOW);
      },
    );

    it('F6 T046 FR-027: G-1, G-2, G-4 счётчик 10 в час не расходуют', async () => {
      const s = await setup();
      const guest = await createGuestReservation(ctx, {
        wish: await addListedWish(ctx, s),
        link: s.link,
        guestName: 'Тётя Зоя',
      });

      for (let attempt = 0; attempt < HOUR_LIMIT; attempt += 1) {
        for (const response of [
          await guestSend(ctx, 'GET', G1_URL, { token: s.link.token, ip: IP }),
          await getReservedWishes(ctx, { token: s.link.token, ip: IP }),
          await getGuestReservation(ctx, { token: guest.token, ip: IP }),
        ]) {
          expect(response.statusCode).toBe(200);
        }
      }

      expectNoContent(await book(s, s.link, IP));
    });
  });

  describe('ключ — ссылка и IP (R-9, S-7)', () => {
    it('F6 T046 FR-027, S-7: две ссылки с одного IP считаются отдельно', async () => {
      const s = await setup();
      const other = await setup();

      await spend(s.link, IP);
      expectRateLimited(await book(s, s.link, IP), HOUR_WINDOW);

      await spend(other.link, IP, HOUR_LIMIT - 1);
      expectNoContent(await book(other, other.link, IP));
      expectRateLimited(await book(other, other.link, IP), HOUR_WINDOW);
    });

    it('F6 T046 FR-027, S-7: два IP с одной ссылкой считаются отдельно', async () => {
      const s = await setup();

      await spend(s.link, IP);
      expectRateLimited(await book(s, s.link, IP), HOUR_WINDOW);

      await spend(s.link, OTHER_IP, HOUR_LIMIT - 1);
      expectNoContent(await book(s, s.link, OTHER_IP));
      expectRateLimited(await book(s, s.link, OTHER_IP), HOUR_WINDOW);
    });

    it('F6 T046 R-9: новая ссылка того же вишлиста — свой счётчик', async () => {
      const s = await setup();
      await spend(s.link, IP);
      expectRateLimited(await book(s, s.link, IP), HOUR_WINDOW);
      await revokeLink(ctx, s.link);
      const next = await createShareLink(ctx, { family: s.family, wishlistId: s.list.id });

      expectNoContent(await book(s, next, IP));
    });

    it('F6 T046 R-9, R-7: адрес нормализован — IPv6 одной сети /64 и IPv4 в форме ::ffff: делят счётчик; другая сеть — свой', async () => {
      const s = await setup();

      await spend(s.link, '2001:db8:0:1::1', 5);
      await spend(s.link, '2001:db8:0:1::2', 5);
      expectRateLimited(await book(s, s.link, '2001:db8:0:1::3'), HOUR_WINDOW);
      expect((await book(s, s.link, '2001:db8:0:2::1', UNKNOWN_ID)).statusCode).toBe(404);

      await spend(s.link, OTHER_IP, 5);
      await spend(s.link, `::ffff:${OTHER_IP}`, 5);
      expectRateLimited(await book(s, s.link, OTHER_IP), HOUR_WINDOW);
    });

    it('F6 T046 S-7, R-9: ограничитель один на приложение — 10 за час, хранилище 100 000; запросы новых не создают; запрос без установленной ссылки — исключение, а не ключ по IP', async () => {
      const s = await setup();
      // Кроме G-3, ограничители в обработчике создаёт вход: 30 и 100 в час (F1, FR-039).
      const all = () => created.options as RateLimitOptions[];
      const ours = () => all().filter(({ max }) => max === HOUR_LIMIT);
      const total = all().length;
      expect(ours()).toHaveLength(1);

      await spend(s.link, IP, 3);

      expect(all()).toHaveLength(total);
      expect(ours()).toHaveLength(1);
      const [limit] = ours();
      expect(limit).toMatchObject({ max: HOUR_LIMIT, cache: STORE_SIZE });
      const request = { clientIp: IP, ip: IP, headers: {} } as unknown as FastifyRequest;
      expect(limit?.keyGenerator).toBeTypeOf('function');
      await expect((async () => limit!.keyGenerator!(request))()).rejects.toThrow();
    });
  });

  it('F6 T046 FR-027, SC-006: окно — час: через 59 минут 429, через 61 минуту 204', async () => {
    const s = await setup();
    const start = Date.now();
    vi.useFakeTimers({ toFake: ['Date'], now: start });
    await spend(s.link, IP);

    vi.setSystemTime(start + 59 * MINUTE_MS);
    expectRateLimited(await book(s, s.link, IP), { min: 1, max: 60 });
    expect(await reservationRows(ctx)).toHaveLength(1);

    vi.setSystemTime(start + HOUR_MS + MINUTE_MS);
    expectNoContent(await book(s, s.link, IP));
  });

  it('F6 T046 FR-027, N-SEC-07, R-13 F5: 60 запросов G-1…G-4 вперемешку проходят; 61-й к каждому роуту → 429 с Retry-After минуты, брони нет; другой IP → 204', async () => {
    const s = await setup(2);
    const guest = await createGuestReservation(ctx, {
      wish: s.wishes[1]!,
      link: s.link,
      guestName: 'Тётя Зоя',
    });
    const at = (token: string): GuestRequestOptions => ({ token, ip: IP });
    const reads = [
      () => guestSend(ctx, 'GET', G1_URL, at(s.link.token)),
      () => getReservedWishes(ctx, at(s.link.token)),
      () => getGuestReservation(ctx, at(guest.token)),
    ];
    // G-3 — 10 из 60: лимит в час не превышен. Недействительные токены — в том же счёте.
    for (let round = 0; round < HOUR_LIMIT; round += 1) {
      for (const read of reads) expect((await read()).statusCode).toBe(200);
      expectRefusal(await book(s, s.link, IP, s.taken.id), 409, 'WISH_ALREADY_RESERVED');
      expectRefusal(await getReservedWishes(ctx, at(newReservationToken())), 404, 'NOT_FOUND');
      expectRefusal(await getGuestReservation(ctx, at(newReservationToken())), 404, 'NOT_FOUND');
    }
    const rows = await reservationRows(ctx);

    for (const read of [...reads, () => book(s, s.link, IP)]) {
      const response = await read();
      expectRateLimited(response);
      expectGuestHeaders(response);
      expect(response.headers['x-ratelimit-limit']).toBe(String(MINUTE_LIMIT));
    }
    expect(await reservationRows(ctx)).toEqual(rows);
    expectNoContent(await book(s, s.link, OTHER_IP));
  });
});
