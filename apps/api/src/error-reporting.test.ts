import type { ErrorCode } from '@family-wishlist/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppError } from './plugins/errors.js';
import { limitByIp } from './plugins/rate-limit.js';
import { createTestApp, type TestApp } from './test/app.js';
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
