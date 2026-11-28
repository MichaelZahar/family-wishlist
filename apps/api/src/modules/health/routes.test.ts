import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../app.js';
import { createAuth } from '../../auth/auth.js';
import { createDb } from '../../db/client.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { createFamily, resetDb, sessionCookie } from '../../test/factories.js';

// Порт 1 закрыт: подключение отклоняется сразу.
const BROKEN_DATABASE_URL = 'postgres://wishlist:wishlist@127.0.0.1:1/wishlist_test';

describe('GET /api/health', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('отвечает 200, когда БД доступна', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('отвечает 503, когда БД недоступна', async () => {
    const broken = createDb(BROKEN_DATABASE_URL);
    const brokenApp = await buildApp({ db: broken.db, auth: ctx.auth, config: ctx.config });

    const response = await brokenApp.inject({ method: 'GET', url: '/api/health' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ status: 'unavailable' });

    await brokenApp.close();
    await broken.pool.end();
  });

  // F-07 (ревью US1): хук сессии обращается к БД раньше обработчика; его сбой не должен
  // превращать проверку состояния в 500 (contracts/api.md, E-0: 503 при недоступной БД).
  describe('F-07: запрос с действующим cookie при недоступной БД', () => {
    let cookie: string;

    beforeAll(async () => {
      await resetDb(ctx.db);
      const { admin } = await createFamily(ctx);
      cookie = await sessionCookie(ctx, admin);
    });

    afterAll(async () => {
      await resetDb(ctx.db);
    });

    it('F-07: БД приложения недоступна, Better Auth работает → 503 unavailable, не 500', async () => {
      const broken = createDb(BROKEN_DATABASE_URL);
      const brokenApp = await buildApp({ db: broken.db, auth: ctx.auth, config: ctx.config });

      try {
        const response = await brokenApp.inject({
          method: 'GET',
          url: '/api/health',
          headers: { cookie },
        });

        expect(response.statusCode).toBe(503);
        expect(response.json()).toEqual({ status: 'unavailable' });
      } finally {
        await brokenApp.close();
        await broken.pool.end();
      }
    });

    it('F-07: БД недоступна и для Better Auth (getSession бросает) → 503 unavailable, не 500', async () => {
      // Ошибку Better Auth пишет в console; вывод теста ею не засоряется.
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const broken = createDb(BROKEN_DATABASE_URL);
      const brokenAuth = createAuth({ db: broken.db, config: ctx.config });
      const brokenApp = await buildApp({ db: broken.db, auth: brokenAuth, config: ctx.config });

      try {
        const response = await brokenApp.inject({
          method: 'GET',
          url: '/api/health',
          headers: { cookie },
        });

        expect(response.statusCode).toBe(503);
        expect(response.json()).toEqual({ status: 'unavailable' });
      } finally {
        consoleError.mockRestore();
        await brokenApp.close();
        await broken.pool.end();
      }
    });

    it('F-07: тот же cookie при доступной БД → 200 ok', async () => {
      const response = await ctx.app.inject({
        method: 'GET',
        url: '/api/health',
        headers: { cookie },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ status: 'ok' });
    });
  });
});
