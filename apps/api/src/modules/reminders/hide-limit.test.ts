import type { FastifyServerOptions } from 'fastify';
import type * as FastifyModule from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createWishlist,
  resetDb,
  sessionCookie,
} from '../../test/factories.js';
import { get, send } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { createOpenedEvent, hiddenKeys, hide, shown } from '../../test/reminder-requests.js';
import { listRoutes, routeKey } from '../../test/routes.js';

// F15 T044, лимит RM-2 — 60 в минуту на пользователя. Источник: specs/008-event-reminders/tasks.md
// T044; spec.md FR-027, FR-033, FR-036; contracts/api.md, «Порядок отказов», «Уточнения»; research.md R-8;
// находка S-1; docs/nfr.md, раздел 2, N-SEC-07. Порядок отказов проверяется по соседним парам;
// `401` → `403 FORBIDDEN` → `404` — `forbidden.test.ts` (там `assertCan` подменён).

// Запись роутов для проверки конфигурации лимита — как в `wishlist-access/link-issue.test.ts`.
vi.mock('fastify', async (importOriginal) => {
  const actual = await importOriginal<typeof FastifyModule>();
  const { recordRoutes } = await import('../../test/routes.js');
  const create = (options?: FastifyServerOptions) => recordRoutes(actual.fastify(options));
  const wrapped = Object.assign(create, actual.fastify);

  return { ...actual, default: wrapped, fastify: wrapped };
});

const HIDE_ROUTE = 'POST /api/reminders/:eventId/hide';
const LIMIT = 60;
// Хранилище счётчиков, как у L-14 (R-8).
const STORE_SIZE_MIN = 100_000;
const IP = '203.0.113.150';
const OTHER_IP = '203.0.113.151';
const FOREIGN_ORIGIN = 'https://evil.example.com';

const EVENT_DATE = '2027-02-28';
const BODY_14 = shown('2027-02-14', EVENT_DATE);
// Срок 3 дня: его скрытие создало бы новую строку.
const BODY_3 = shown('2027-02-25', EVENT_DATE);
const INVALID_BODY = { today: 'x' };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

function expectRateLimited(response: TestResponse): void {
  expectEnvelope(response, 429, 'RATE_LIMITED');
  const retryAfter = Number(response.headers['retry-after']);
  expect(Number.isInteger(retryAfter)).toBe(true);
  expect(retryAfter).toBeGreaterThan(0);
  expect(retryAfter).toBeLessThanOrEqual(60);
}

describe(
  'F15 T044 RM-2: лимит 60 / мин на пользователя (S-1, R-8, FR-036)',
  { timeout: 30_000 },
  () => {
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

    async function setup() {
      const { family, admin: owner } = await createFamily(ctx);
      const recipient = await addMember(ctx, family);
      const second = await addMember(ctx, family);
      const { event } = await createOpenedEvent(ctx, {
        family,
        ownerProfileId: owner.profileId,
        recipients: [recipient, second],
        date: EVENT_DATE,
      });

      return {
        family,
        owner,
        recipient,
        eventId: event.id,
        cookie: await sessionCookie(ctx, recipient),
        secondCookie: await sessionCookie(ctx, second),
      };
    }

    async function exhaust(eventId: string, cookie: string): Promise<void> {
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        const response = await hide(ctx, eventId, BODY_14, { cookie, ip: IP });
        expect(response.statusCode, `запрос № ${attempt}`).toBe(204);
      }
    }

    it('F15 T044 S-1, FR-036, N-SEC-07: 60 запросов → 204; 61-й — 429 RATE_LIMITED с Retry-After, строка не создана; тот же пользователь с другого адреса — 429; другой пользователь с того же адреса — 204', async () => {
      const { eventId, cookie, secondCookie } = await setup();
      await exhaust(eventId, cookie);
      const before = await dbSnapshot(ctx.db);

      expectRateLimited(await hide(ctx, eventId, BODY_3, { cookie, ip: IP }));
      expectRateLimited(await hide(ctx, eventId, BODY_3, { cookie, ip: OTHER_IP }));

      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await hiddenKeys(ctx)).toHaveLength(1);
      expect((await hide(ctx, eventId, BODY_3, { cookie: secondCookie, ip: IP })).statusCode).toBe(
        204,
      );
    });

    it('F15 T044 FR-033, R-8 (порядок): при исчерпанном лимите чужой Origin с неверным телом → 403 ORIGIN_NOT_ALLOWED; неверное тело → 400; неверный :eventId → 429, не 404', async () => {
      const { eventId, cookie } = await setup();
      await exhaust(eventId, cookie);
      const before = await dbSnapshot(ctx.db);

      for (const origin of [FOREIGN_ORIGIN, null]) {
        expectEnvelope(
          await hide(ctx, eventId, INVALID_BODY, { cookie, ip: IP, origin }),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
      }
      expectEnvelope(
        await hide(ctx, eventId, INVALID_BODY, { cookie, ip: IP }),
        400,
        'VALIDATION_ERROR',
      );
      expectRateLimited(await hide(ctx, 'not-a-uuid', BODY_14, { cookie, ip: IP }));
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F15 T044 R-8, FR-032 (порядок): без сессии неверное тело → 400; 60 запросов с одного адреса → 401, в том числе с неверным :eventId; 61-й → 429; другой адрес → 401', async () => {
      const { eventId } = await setup();
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(await hide(ctx, eventId, INVALID_BODY, { ip: IP }), 400, 'VALIDATION_ERROR');
      for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
        const target = attempt === 1 ? 'not-a-uuid' : eventId;
        expectEnvelope(await hide(ctx, target, BODY_14, { ip: IP }), 401, 'UNAUTHENTICATED');
      }

      expectRateLimited(await hide(ctx, eventId, BODY_14, { ip: IP }));
      expectEnvelope(await hide(ctx, eventId, BODY_14, { ip: OTHER_IP }), 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F15 T044 R-8: запросы с 400 лимит не расходуют — после пяти 400 проходят 60 запросов, 61-й → 429', async () => {
      const { eventId, cookie } = await setup();

      for (let attempt = 0; attempt < 5; attempt += 1) {
        expectEnvelope(
          await hide(ctx, eventId, INVALID_BODY, { cookie, ip: IP }),
          400,
          'VALIDATION_ERROR',
        );
      }
      await exhaust(eventId, cookie);

      expectRateLimited(await hide(ctx, eventId, BODY_14, { cookie, ip: IP }));
    });

    it('F15 T044 FR-027, FR-036, R-8: ответы 404 расходуют лимит — 60 запросов к событию другой семьи, без основания, несуществующему и с не-UUID → 404; 61-й к доступному событию → 429, строки нет', async () => {
      const { family, owner, eventId, cookie } = await setup();
      const other = await setup();
      const { event: closed } = await createOpenedEvent(ctx, {
        family,
        ownerProfileId: owner.profileId,
        recipients: [],
        date: EVENT_DATE,
      });
      const targets = [other.eventId, closed.id, UNKNOWN_ID, 'not-a-uuid'];
      const before = await dbSnapshot(ctx.db);

      for (let attempt = 0; attempt < LIMIT; attempt += 1) {
        const target = targets[attempt % targets.length] ?? UNKNOWN_ID;
        expectEnvelope(await hide(ctx, target, BODY_14, { cookie, ip: IP }), 404, 'NOT_FOUND');
      }

      expectRateLimited(await hide(ctx, eventId, BODY_14, { cookie, ip: IP }));
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F15 T044 R-8, FR-036: хранилища раздельные — при исчерпанном лимите RM-2 выпуск ссылки L-14 тем же пользователем с того же адреса → 201', async () => {
      const { family, recipient, eventId, cookie } = await setup();
      const list = await createWishlist(ctx, { family, profileId: recipient.profileId });
      await exhaust(eventId, cookie);
      expectRateLimited(await hide(ctx, eventId, BODY_14, { cookie, ip: IP }));

      const link = await send(ctx, 'POST', `/api/wishlists/${list.id}/link`, undefined, {
        cookie,
        ip: IP,
      });

      // Тело ответа содержит токен: в сообщение проверки не выводится (C14).
      expect(link.statusCode).toBe(201);
    });

    it('F15 T044 R-8, RK-4: RM-1 не ограничен — при исчерпанном лимите RM-2 61 запрос RM-1 → 200', async () => {
      const { eventId, cookie } = await setup();
      await exhaust(eventId, cookie);
      expectRateLimited(await hide(ctx, eventId, BODY_14, { cookie, ip: IP }));

      for (let attempt = 1; attempt <= LIMIT + 1; attempt += 1) {
        const response = await get(ctx, '/api/reminders?today=2027-02-14', cookie);
        expect(response.statusCode, `запрос № ${attempt}`).toBe(200);
      }
    });

    it('F15 T044 R-8, S-1: config.rateLimit роута RM-2 — 60 запросов, cache ≥ 100 000; контроль: перехват видит лимит L-14', async () => {
      const routes = await listRoutes(ctx.app);
      const limitOf = (key: string) => {
        const route = routes.find((item) => routeKey(item) === key);
        expect(route, `роут ${key} зарегистрирован`).toBeDefined();
        return (route?.config as { rateLimit?: { max?: unknown; cache?: unknown } } | undefined)
          ?.rateLimit;
      };

      expect(limitOf('POST /api/wishlists/:wishlistId/link')?.cache).toBe(STORE_SIZE_MIN);
      const limit = limitOf(HIDE_ROUTE);
      expect(limit?.max).toBe(LIMIT);
      expect(Number(limit?.cache)).toBeGreaterThanOrEqual(STORE_SIZE_MIN);
    });
  },
);
