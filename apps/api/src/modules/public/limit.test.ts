import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addToWishlist,
  createFamily,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';

// F5 T040, лимит G-1. Источник: specs/006-wishlist-access/tasks.md T040; spec.md US3 (сценарий 6),
// FR-029; AC-19; SC-005, SC-011; contracts/api.md, «Гостевой просмотр»; research.md R-13, R-22
// (S-7), A3; docs/nfr.md N-SEC-07. Лимит — 60 запросов в минуту на адрес клиента, до проверки
// токена (`preHandler`); `400` по query счётчик не увеличивает. Токены — значения фабрики (C14).

const GUEST_URL = '/api/public/wishlist';
const LIMIT = 60;
const IP = '203.0.113.160';
const OTHER_IP = '203.0.113.161';
// Токен верного формата, которого нет в БД (R-4).
const UNKNOWN_TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';
// Значение `retry-after` и эти заголовки зависят от времени, а не от токена (S-7): наличие
// `retry-after` проверяется отдельно.
const VOLATILE_HEADERS = ['date', 'x-ratelimit-reset', 'retry-after'];

function fingerprint(response: TestResponse) {
  const headers: Record<string, unknown> = { ...response.headers };
  for (const name of VOLATILE_HEADERS) delete headers[name];
  return { status: response.statusCode, headers, body: response.body };
}

function expectRateLimited(response: TestResponse): void {
  expectEnvelope(response, 429, 'RATE_LIMITED');
  const retryAfter = Number(response.headers['retry-after']);
  expect(Number.isInteger(retryAfter)).toBe(true);
  expect(retryAfter).toBeGreaterThan(0);
  expect(retryAfter).toBeLessThanOrEqual(60);
}

describe('F5 T040 G-1 лимит 60 / мин на адрес клиента (FR-029, R-13)', () => {
  let ctx: TestApp;

  // Счётчики лимита живут в экземпляре приложения: у каждого теста — своё приложение.
  beforeEach(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);
  });

  afterEach(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function guest(authorization: string | undefined, ip = IP, url = GUEST_URL) {
    const headers: Record<string, string> = {};
    if (authorization !== undefined) headers.authorization = authorization;

    return ctx.app.inject({ method: 'GET', url, headers, remoteAddress: ip });
  }

  async function links() {
    const { family, admin } = await createFamily(ctx);
    const list = await createWishlist(ctx, { family, profileId: admin.profileId });
    const wish = await createWish(ctx, { family, profileId: admin.profileId });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    const revoked = await createShareLink(ctx, {
      family,
      wishlistId: list.id,
      revokedAt: new Date(Date.now() - 60_000),
    });
    const active = await createShareLink(ctx, { family, wishlistId: list.id });

    return { active: active.token, revoked: revoked.token };
  }

  it(
    'F5 T040 FR-029, AC-19, SC-011: 60 запросов с действующим токеном → 200; 61-й → 429 RATE_LIMITED с Retry-After',
    { timeout: 30_000 },
    async () => {
      const { active } = await links();

      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        expect((await guest(`Bearer ${active}`)).statusCode, `запрос № ${attempt}`).toBe(200);
      }

      expectRateLimited(await guest(`Bearer ${active}`));
    },
  );

  it(
    'F5 T040 FR-029, SC-005, S-7: 61-й с действующим и с недействительным токеном — одинаковый 429 (статус, тело, заголовки без date, x-ratelimit-reset и значения retry-after)',
    { timeout: 30_000 },
    async () => {
      const { active } = await links();

      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await guest(`Bearer ${active}`);
      }
      const valid = await guest(`Bearer ${active}`);
      const invalid = await guest(`Bearer ${UNKNOWN_TOKEN}`);
      const missing = await guest(undefined);

      for (const response of [valid, invalid, missing]) expectRateLimited(response);
      expect(fingerprint(invalid)).toEqual(fingerprint(valid));
      expect(fingerprint(missing)).toEqual(fingerprint(valid));
    },
  );

  it(
    'F5 T040 R-13: действующий, отозванный, повреждённый токен и запрос без заголовка — один счётчик',
    { timeout: 30_000 },
    async () => {
      const { active, revoked } = await links();
      const headers = [
        `Bearer ${active}`,
        `Bearer ${revoked}`,
        `Bearer ${active.slice(0, 42)}`,
        undefined,
      ];

      for (let attempt = 0; attempt < LIMIT; attempt += 1) {
        const response = await guest(headers[attempt % headers.length]);
        expect(response.statusCode, `запрос № ${attempt + 1}`).not.toBe(429);
      }

      expectRateLimited(await guest(`Bearer ${active}`));
    },
  );

  it('F5 T040 R-13, A3: 400 по query счётчик не увеличивает', { timeout: 30_000 }, async () => {
    const { active } = await links();

    for (let attempt = 0; attempt < 5; attempt += 1) {
      expectEnvelope(
        await guest(`Bearer ${active}`, IP, `${GUEST_URL}?cursor=%25%25%25`),
        400,
        'VALIDATION_ERROR',
      );
    }
    for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
      expect((await guest(`Bearer ${active}`)).statusCode, `запрос № ${attempt}`).toBe(200);
    }

    expectRateLimited(await guest(`Bearer ${active}`));
  });

  it('F5 T040 R-13: другой адрес клиента — свой счётчик', { timeout: 30_000 }, async () => {
    const { active } = await links();

    for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
      await guest(`Bearer ${active}`);
    }
    expectRateLimited(await guest(`Bearer ${active}`));

    expect((await guest(`Bearer ${active}`, OTHER_IP)).statusCode).toBe(200);
  });

  it(
    'F5 T040 FR-028, R-14: ответ 429 несёт Referrer-Policy: no-referrer, Cache-Control: no-store, X-Robots-Tag: noindex',
    { timeout: 30_000 },
    async () => {
      const { active } = await links();

      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        await guest(`Bearer ${active}`);
      }
      const response = await guest(`Bearer ${active}`);

      expectRateLimited(response);
      expect(response.headers['referrer-policy']).toBe('no-referrer');
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.headers['x-robots-tag']).toBe('noindex');
    },
  );
});
