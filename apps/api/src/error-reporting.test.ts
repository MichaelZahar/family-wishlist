import { inspect } from 'node:util';

import type { ErrorCode } from '@family-wishlist/shared';
import * as Sentry from '@sentry/node';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildSentryOptions } from './observability/sentry-options.js';
import { AppError } from './plugins/errors.js';
import { limitByIp } from './plugins/rate-limit.js';
import { createTestApp, type TestApp } from './test/app.js';
import { createReservation, resetDb } from './test/factories.js';
import {
  addListedWish,
  createGuestFixture,
  cancelGuestReservation,
  getGuestReservation,
  getReservedWishes,
  guestReserve,
  newReservationToken,
  postGuestReservation,
  sha256Hex,
  withoutTable,
} from './test/guest-reservation-requests.js';
import { expectEnvelope } from './test/http.js';

// D5 (фаза 3, деплой; N-OBS-02): в Sentry уходят только ошибки с ответом 5xx `INTERNAL_ERROR`.
// Отправка — зависимость `buildApp` (`AppDeps.reportError`), без глобального состояния.

const FOREIGN_ORIGIN = 'https://evil.example.com';
const IP = '203.0.113.50';

type Report = ReturnType<typeof vi.fn<(error: unknown) => void>>;

describe('D5 reportError: отправка ошибок API', () => {
  let ctx: TestApp;
  let reportError: Report;
  let boom: Error;

  beforeEach(async () => {
    reportError = vi.fn<(error: unknown) => void>();
    boom = new Error('test-only failure without user data');
    ctx = await createTestApp({}, { reportError });

    ctx.app.get('/api/test/boom', () => {
      throw boom;
    });
    ctx.app.get<{ Querystring: { code: ErrorCode } }>('/api/test/app-error', (request) => {
      throw new AppError(request.query.code);
    });
    ctx.app.get('/api/test/limited', { config: { rateLimit: limitByIp(1, '1 minute') } }, () => ({
      ok: true,
    }));
  });

  afterEach(async () => {
    await ctx.close();
  });

  function get(url: string, headers: Record<string, string> = {}) {
    return ctx.app.inject({ method: 'GET', url, headers, remoteAddress: IP });
  }

  // Контроль: после проверки 4xx ошибка 500 отправляется ровно один раз.
  async function expectReportedOnceAfter500() {
    expectEnvelope(await get('/api/test/boom'), 500, 'INTERNAL_ERROR');
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0]?.[0]).toBe(boom);
  }

  it('D5: необработанная ошибка → 500 INTERNAL_ERROR, reportError вызван ровно один раз с исходной ошибкой', async () => {
    const response = await get('/api/test/boom');

    expectEnvelope(response, 500, 'INTERNAL_ERROR');
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError.mock.calls[0]?.[0]).toBe(boom);
  });

  it('D5: две ошибки 500 → два вызова', async () => {
    await get('/api/test/boom');
    await get('/api/test/boom');

    expect(reportError).toHaveBeenCalledTimes(2);
  });

  it('D5: AppError INTERNAL_ERROR → 500, reportError вызван один раз', async () => {
    const response = await get('/api/test/app-error?code=INTERNAL_ERROR');

    expectEnvelope(response, 500, 'INTERNAL_ERROR');
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['VALIDATION_ERROR', 400],
    ['INVALID_TOKEN', 400],
    ['UNAUTHENTICATED', 401],
    ['INVALID_EMAIL_OR_PASSWORD', 401],
    ['FORBIDDEN', 403],
    ['ORIGIN_NOT_ALLOWED', 403],
    ['NOT_FOUND', 404],
    ['EMAIL_TAKEN', 409],
    ['ALREADY_IN_FAMILY', 409],
    ['INVITATION_NOT_ACTIVE', 409],
    ['INVITATION_INVALID', 410],
    ['RATE_LIMITED', 429],
  ] as const)('D5: AppError %s (%i) не отправляется', async (code, status) => {
    expectEnvelope(await get(`/api/test/app-error?code=${code}`), status, code);
    expect(reportError).not.toHaveBeenCalled();

    await expectReportedOnceAfter500();
  });

  it('D5: 400 битый JSON не отправляется', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/register',
      headers: { origin: ctx.config.appUrl, 'content-type': 'application/json' },
      remoteAddress: IP,
      payload: '{"email":',
    });

    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(reportError).not.toHaveBeenCalled();
    await expectReportedOnceAfter500();
  });

  it('D5: 400 валидация схемы не отправляется', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/register',
      headers: { origin: ctx.config.appUrl },
      remoteAddress: IP,
      payload: {},
    });

    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(reportError).not.toHaveBeenCalled();
    await expectReportedOnceAfter500();
  });

  it('D5: 400 ошибка маршрутизатора не отправляется', async () => {
    const response = await ctx.app.inject({
      method: 'DELETE',
      url: `/api/invitations/${'a'.repeat(300)}`,
      headers: { origin: ctx.config.appUrl },
    });

    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(reportError).not.toHaveBeenCalled();
    await expectReportedOnceAfter500();
  });

  it('D5: 401 без сессии не отправляется', async () => {
    expectEnvelope(await get('/api/me'), 401, 'UNAUTHENTICATED');
    expect(reportError).not.toHaveBeenCalled();
    await expectReportedOnceAfter500();
  });

  it('D5: 403 чужой Origin не отправляется', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/invitations',
      headers: { origin: FOREIGN_ORIGIN },
      remoteAddress: IP,
    });

    expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
    expect(reportError).not.toHaveBeenCalled();
    await expectReportedOnceAfter500();
  });

  it('D5: 404 неизвестный роут не отправляется', async () => {
    expectEnvelope(await get('/api/unknown'), 404, 'NOT_FOUND');
    expect(reportError).not.toHaveBeenCalled();
    await expectReportedOnceAfter500();
  });

  it('D5: 429 лимит не отправляется', async () => {
    expect((await get('/api/test/limited')).statusCode).toBe(200);
    expectEnvelope(await get('/api/test/limited'), 429, 'RATE_LIMITED');
    expect(reportError).not.toHaveBeenCalled();
    await expectReportedOnceAfter500();
  });
});

describe('D5 reportError не задан', () => {
  it('D5: без reportError ошибка 500 отвечает конвертом как раньше', async () => {
    const ctx = await createTestApp();
    try {
      ctx.app.get('/api/test/boom', () => {
        throw new Error('test-only failure');
      });

      expectEnvelope(
        await ctx.app.inject({ method: 'GET', url: '/api/test/boom' }),
        500,
        'INTERNAL_ERROR',
      );
    } finally {
      await ctx.close();
    }
  });
});

// F6 T048 (specs/010-reservations/tasks.md; spec.md US3.10, FR-031, SC-009, AC-19; research.md R-14).
// Событие собирает настоящий `@sentry/node` с опциями рабочего кода; транспорт — без сети, DSN
// фиктивный. `Sentry.init` глобален для процесса, Vitest запускает файл в своём процессе.
describe('F6 T048 G-2, G-3, G-4: в событиях сбора ошибок нет имени гостя, названий, токенов и их хешей', () => {
  const GUEST_NAME = 'leak-f6-report-guest';
  const WISH_TITLE = 'leak-f6-report-wish';
  const sent: string[] = [];
  const reported: unknown[] = [];
  let ctx: TestApp;

  beforeAll(async () => {
    const options = buildSentryOptions({
      SENTRY_DSN: 'https://fakepublickey0000@o0.ingest.example.test/1',
      NODE_ENV: 'test',
    });
    if (options === undefined) throw new Error('buildSentryOptions вернул undefined');
    Sentry.init({
      ...options,
      transport: () => ({
        send: (envelope) => {
          sent.push(JSON.stringify(envelope));
          return Promise.resolve({});
        },
        flush: () => Promise.resolve(true),
      }),
    });
    ctx = await createTestApp(
      {},
      {
        // Как в `server.ts`.
        reportError: (error) => {
          reported.push(error);
          Sentry.captureException(error);
        },
      },
    );
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    sent.length = 0;
    reported.length = 0;
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
    await Sentry.close();
  });

  it('F6 T048 US3.10, FR-031, SC-009, AC-19, R-14, C14: 2xx и 4xx не отправляются; каждый 500 — одно событие без имени, названия, токенов ссылки и брони и их хешей', async () => {
    const f = await createGuestFixture(ctx, 0);
    const wish = await addListedWish(ctx, f, { title: WISH_TITLE });
    const taken = await addListedWish(ctx, f, { title: WISH_TITLE });
    const vacant = await addListedWish(ctx, f, { title: WISH_TITLE });
    await createReservation(ctx, { wish: taken, reserver: f.recipient });
    const link = { token: f.link.token };
    const token = newReservationToken();
    const lateToken = newReservationToken();
    const book = (wishId: string, reservationToken = token, options = link) =>
      guestReserve(ctx, { wishId, guestName: GUEST_NAME, reservationToken }, options);
    const events = async () => {
      await Sentry.flush();
      return sent.filter((envelope) => envelope.includes('"exception"'));
    };

    for (const [status, pending] of [
      [204, () => book(wish.id)],
      [409, () => book(taken.id)],
      [404, () => book(vacant.id, lateToken, { token: newReservationToken() })],
      [400, () => postGuestReservation(ctx, { guestName: GUEST_NAME }, link)],
      [200, () => getReservedWishes(ctx, link)],
      [404, () => getReservedWishes(ctx)],
      [200, () => getGuestReservation(ctx, { token })],
      [404, () => getGuestReservation(ctx, { token: lateToken })],
    ] as const) {
      expect((await pending()).statusCode).toBe(status);
    }
    expect(reported).toEqual([]);
    expect(await events()).toEqual([]);

    await withoutTable(ctx, 'reservation', async () => {
      for (const pending of [
        getReservedWishes(ctx, link),
        book(vacant.id, lateToken),
        getGuestReservation(ctx, { token }),
        cancelGuestReservation(ctx, { token }),
      ]) {
        expectEnvelope(await pending, 500, 'INTERNAL_ERROR');
      }
    });
    await withoutTable(ctx, 'share_link', async () => {
      expectEnvelope(await getReservedWishes(ctx, link), 500, 'INTERNAL_ERROR');
      expectEnvelope(await book(vacant.id, lateToken), 500, 'INTERNAL_ERROR');
    });

    expect(reported).toHaveLength(6);
    const captured = await events();
    expect(captured).toHaveLength(6);
    // Контроль: исходные ошибки содержат имя гостя и хеши — чистит их именно сбор событий.
    const raw = inspect(reported, { depth: 8, maxStringLength: null, maxArrayLength: null });
    for (const value of [GUEST_NAME, sha256Hex(token), sha256Hex(f.link.token)]) {
      expect(raw.includes(value)).toBe(true);
    }

    const secrets: Record<string, string> = {
      'имя гостя': GUEST_NAME,
      'название желания': WISH_TITLE,
      'токен брони': token,
      'хеш токена брони': sha256Hex(token),
      'токен новой брони': lateToken,
      'хеш токена новой брони': sha256Hex(lateToken),
      'токен ссылки': f.link.token,
      'хеш токена ссылки': sha256Hex(f.link.token),
    };
    for (const envelope of sent) {
      for (const [kind, value] of Object.entries(secrets)) {
        // Сообщение без значения: секрет в отчёт о падении не попадает.
        expect(envelope.includes(value), `в событии найдено: ${kind}`).toBe(false);
      }
    }
  });
});
