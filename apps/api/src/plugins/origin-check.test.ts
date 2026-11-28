import { errorEnvelopeSchema, type ErrorEnvelope } from '@family-wishlist/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { registerErrorHandling } from './errors.js';
import { registerOriginCheck } from './origin-check.js';

// Источник: research.md R-9; contracts/api.md, «Общие правила»; FR-033, N-SEC-13.

const APP_URL = 'http://localhost:5173';
const MUTATING = ['POST', 'PATCH', 'PUT', 'DELETE'] as const;

let app: FastifyInstance;
let handled: number;

beforeEach(() => {
  handled = 0;
  app = Fastify();
  registerErrorHandling(app);
  registerOriginCheck(app, { appUrl: APP_URL });
  app.route({
    method: ['GET', ...MUTATING],
    url: '/api/thing',
    handler: () => {
      handled += 1;
      return { ok: true };
    },
  });
});

afterEach(async () => {
  await app.close();
});

function expectOriginNotAllowed(response: { statusCode: number; json: <T>() => T }) {
  const body = response.json<ErrorEnvelope>();

  expect(response.statusCode).toBe(403);
  expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
  expect(body.error.code).toBe('ORIGIN_NOT_ALLOWED');
  expect(handled).toBe(0);
}

describe('T017 FR-033 N-SEC-13 проверка Origin на изменяющих запросах', () => {
  it.each(MUTATING)('T017 FR-033 %s с Origin = APP_URL → проходит', async (method) => {
    const response = await app.inject({
      method,
      url: '/api/thing',
      headers: { origin: APP_URL },
    });

    expect(response.statusCode).toBe(200);
    expect(handled).toBe(1);
  });

  it.each(MUTATING)('T017 FR-033 %s с чужим Origin → 403 ORIGIN_NOT_ALLOWED', async (method) => {
    const response = await app.inject({
      method,
      url: '/api/thing',
      headers: { origin: 'https://evil.example' },
    });

    expectOriginNotAllowed(response);
  });

  it.each(MUTATING)('T017 FR-033 %s без Origin → 403 ORIGIN_NOT_ALLOWED', async (method) => {
    const response = await app.inject({ method, url: '/api/thing' });

    expectOriginNotAllowed(response);
  });

  it.each([
    ['другой порт', 'http://localhost:5174'],
    ['другая схема', 'https://localhost:5173'],
    ['APP_URL как префикс хоста', 'http://localhost:5173.evil.example'],
    ['APP_URL с путём', 'http://localhost:5173/evil'],
    ['значение null', 'null'],
    ['пустая строка', ''],
  ])('T017 FR-033 POST, Origin — %s → 403 ORIGIN_NOT_ALLOWED', async (_name, origin) => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/thing',
      headers: { origin },
    });

    expectOriginNotAllowed(response);
  });

  it('T017 FR-033 Referer с APP_URL не заменяет отсутствующий Origin → 403', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/thing',
      headers: { referer: `${APP_URL}/invitations` },
    });

    expectOriginNotAllowed(response);
  });
});

describe('T017 R-9 GET не проверяется', () => {
  it('T017 GET без Origin → проходит', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/thing' });

    expect(response.statusCode).toBe(200);
    expect(handled).toBe(1);
  });

  it('T017 GET с чужим Origin → проходит', async () => {
    const response = await app.inject({
      method: 'GET',
      url: '/api/thing',
      headers: { origin: 'https://evil.example' },
    });

    expect(response.statusCode).toBe(200);
    expect(handled).toBe(1);
  });
});

describe('T017 FR-033 хук действует на роуты вложенных плагинов', () => {
  it('T017 FR-033 POST во вложенном плагине с чужим Origin → 403 ORIGIN_NOT_ALLOWED', async () => {
    app.register((child, _opts, done) => {
      child.post('/api/child', () => {
        handled += 1;
        return { ok: true };
      });
      done();
    });

    const foreign = await app.inject({
      method: 'POST',
      url: '/api/child',
      headers: { origin: 'https://evil.example' },
    });
    expectOriginNotAllowed(foreign);

    const own = await app.inject({
      method: 'POST',
      url: '/api/child',
      headers: { origin: APP_URL },
    });
    expect(own.statusCode).toBe(200);
    expect(handled).toBe(1);
  });
});
