import { sql } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { user } from '../db/schema/index.js';
import { createTestContext, resetDb, type TestContext } from '../test/factories.js';
import { buildLoggerOptions, registerErrorHandling } from './errors.js';

// C14, N-PRV-03: текст ошибки БД содержит SQL и параметры запроса (в том числе email).
// В лог ошибки 500 идут только тип, SQLSTATE и имена объектов схемы.

// Фиктивные значения только для тестов (C14).
const LEAK_EMAIL = 'leak-marker@example.test';
const LEAK_NAME = 'leak-marker-display-name';
const LEAK_LITERAL = 'leak-marker-not-a-uuid';

describe('обработчик ошибок: ошибка БД в логе (C14)', () => {
  let ctx: TestContext;
  const apps: FastifyInstance[] = [];

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function buildTestApp() {
    const chunks: string[] = [];
    const stream = {
      write(chunk: string) {
        chunks.push(chunk);
      },
    };
    const app = Fastify({ logger: { ...buildLoggerOptions(), level: 'info', stream } });
    apps.push(app);
    registerErrorHandling(app);

    return { app, logs: () => chunks.join('') };
  }

  function insertUser() {
    return ctx.db.insert(user).values({ name: LEAK_NAME, email: LEAK_EMAIL });
  }

  it('C14: нарушение уникальности email → 500; в логе тип, код 23505 и имя ограничения, без email и SQL', async () => {
    const { app, logs } = buildTestApp();
    app.post('/api/boom', async () => {
      await insertUser();
      await insertUser();
      return { ok: true };
    });

    const response = await app.inject({ method: 'POST', url: '/api/boom' });
    const output = logs();

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'INTERNAL_ERROR' },
    });
    expect(response.body).not.toContain(LEAK_EMAIL);
    expect(output).toContain('необработанная ошибка');
    expect(output).toContain('DrizzleQueryError');
    expect(output).toContain('"code":"23505"');
    expect(output).toMatch(/"constraint":"[a-z_]*email[a-z_]*"/);
    expect(output).not.toContain(LEAK_EMAIL);
    expect(output).not.toContain(LEAK_NAME);
    expect(output).not.toContain('Failed query');
    expect(output).not.toMatch(/insert into/i);
  });

  it('C14: значение из текста ошибки Postgres (неверный литерал) в лог не попадает', async () => {
    const { app, logs } = buildTestApp();
    app.get('/api/boom', async () => {
      await ctx.db.execute(sql`select ${LEAK_LITERAL}::uuid`);
      return { ok: true };
    });

    const response = await app.inject({ method: 'GET', url: '/api/boom' });
    const output = logs();

    expect(response.statusCode).toBe(500);
    expect(output).toContain('"code":"22P02"');
    expect(output).not.toContain(LEAK_LITERAL);
  });

  it('C14: ошибка БД, обёрнутая в другую ошибку через cause, тоже логируется без текста', async () => {
    const { app, logs } = buildTestApp();
    app.post('/api/boom', async () => {
      await insertUser();
      try {
        await insertUser();
      } catch (cause) {
        throw new Error(`обёртка: ${(cause as Error).message}`, { cause });
      }
      return { ok: true };
    });

    const response = await app.inject({ method: 'POST', url: '/api/boom' });
    const output = logs();

    expect(response.statusCode).toBe(500);
    expect(output).toContain('"code":"23505"');
    expect(output).not.toContain(LEAK_EMAIL);
    expect(output).not.toContain(LEAK_NAME);
  });

  it('C14: ошибка не из БД логируется с сообщением, как раньше', async () => {
    const { app, logs } = buildTestApp();
    app.get('/api/boom', () => {
      throw new Error('сбой обработчика');
    });

    const response = await app.inject({ method: 'GET', url: '/api/boom' });

    expect(response.statusCode).toBe(500);
    expect(logs()).toContain('сбой обработчика');
  });
});
