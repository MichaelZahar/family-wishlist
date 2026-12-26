import { createHash } from 'node:crypto';

import { errorEnvelopeSchema, type ErrorEnvelope } from '@family-wishlist/shared';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

import type { Actor } from '../authz/policy.js';
import { registerErrorHandling } from './errors.js';
import {
  createSignInLimiter,
  limitByIp,
  limitByIpAndEmail,
  limitByUser,
  registerRateLimit,
} from './rate-limit.js';

// Источник: research.md R-7; contracts/api.md, «Общие правила»; FR-019, FR-020, N-SEC-07.
// S-14, S-15 — находки финального ревью безопасности (T080).

const IP_A = '203.0.113.10';
const IP_B = '203.0.113.20';
const USER_A = '00000000-0000-4000-8000-0000000000a1';
const USER_B = '00000000-0000-4000-8000-0000000000b1';

const apps: FastifyInstance[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

async function buildTestApp(options: FastifyServerOptions = {}) {
  const app = Fastify(options);
  apps.push(app);
  registerErrorHandling(app);
  await registerRateLimit(app);
  return app;
}

function actorWith(userId: string): Actor {
  return {
    userId,
    profileId: '00000000-0000-4000-8000-000000000002',
    familyId: '00000000-0000-4000-8000-000000000003',
    role: 'admin',
  };
}

// Заменяет хук защищённых роутов: актор берётся из тестового заголовка.
function withTestActor(app: FastifyInstance) {
  if (!app.hasRequestDecorator('actor')) app.decorateRequest('actor', null);
  app.addHook('onRequest', (request, _reply, done) => {
    const userId = request.headers['x-test-user'];
    (request as unknown as { actor: Actor | null }).actor =
      typeof userId === 'string' ? actorWith(userId) : null;
    done();
  });
}

function expectRateLimited(response: {
  statusCode: number;
  headers: Record<string, unknown>;
  json: <T>() => T;
}) {
  const body = response.json<ErrorEnvelope>();
  const retryAfter = Number(response.headers['retry-after']);

  expect(response.statusCode).toBe(429);
  expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
  expect(body.error.code).toBe('RATE_LIMITED');
  expect(Object.keys(body)).toEqual(['error']);
  expect(response.headers['retry-after']).toBeDefined();
  expect(Number.isInteger(retryAfter)).toBe(true);
  expect(retryAfter).toBeGreaterThan(0);
  expect(retryAfter).toBeLessThanOrEqual(60);
}

describe('T018 FR-020 limitByIp', () => {
  it('T018 FR-020 запрос сверх лимита → 429 RATE_LIMITED в конверте с Retry-After', async () => {
    const app = await buildTestApp();
    let handled = 0;
    app.post('/api/limited', { config: { rateLimit: limitByIp(3, '1 minute') } }, () => {
      handled += 1;
      return { ok: true };
    });

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const allowed = await app.inject({
        method: 'POST',
        url: '/api/limited',
        remoteAddress: IP_A,
      });
      expect(allowed.statusCode).toBe(200);
    }
    const blocked = await app.inject({ method: 'POST', url: '/api/limited', remoteAddress: IP_A });

    expectRateLimited(blocked);
    expect(handled).toBe(3);
  });

  it('T018 FR-020 другой адрес не блокируется', async () => {
    const app = await buildTestApp();
    app.post('/api/limited', { config: { rateLimit: limitByIp(1, '1 minute') } }, () => ({
      ok: true,
    }));

    await app.inject({ method: 'POST', url: '/api/limited', remoteAddress: IP_A });
    const blocked = await app.inject({ method: 'POST', url: '/api/limited', remoteAddress: IP_A });
    const other = await app.inject({ method: 'POST', url: '/api/limited', remoteAddress: IP_B });

    expect(blocked.statusCode).toBe(429);
    expect(other.statusCode).toBe(200);
  });

  it('T018 R-7 счётчики разных роутов независимы', async () => {
    const app = await buildTestApp();
    app.post('/api/accept', { config: { rateLimit: limitByIp(1, '1 minute') } }, () => ({
      ok: true,
    }));
    app.post('/api/lookup', { config: { rateLimit: limitByIp(1, '1 minute') } }, () => ({
      ok: true,
    }));

    await app.inject({ method: 'POST', url: '/api/accept', remoteAddress: IP_A });
    const acceptBlocked = await app.inject({
      method: 'POST',
      url: '/api/accept',
      remoteAddress: IP_A,
    });
    const lookup = await app.inject({ method: 'POST', url: '/api/lookup', remoteAddress: IP_A });

    expect(acceptBlocked.statusCode).toBe(429);
    expect(lookup.statusCode).toBe(200);
  });

  it('T018 R-7 global: false — роут без config.rateLimit не ограничен', async () => {
    const app = await buildTestApp();
    app.post('/api/limited', { config: { rateLimit: limitByIp(1, '1 minute') } }, () => ({
      ok: true,
    }));
    app.post('/api/free', () => ({ ok: true }));

    await app.inject({ method: 'POST', url: '/api/limited', remoteAddress: IP_A });
    await app.inject({ method: 'POST', url: '/api/limited', remoteAddress: IP_A });

    for (let attempt = 1; attempt <= 20; attempt += 1) {
      const response = await app.inject({ method: 'POST', url: '/api/free', remoteAddress: IP_A });
      expect(response.statusCode).toBe(200);
    }
  });
});

describe('T018 FR-020 limitByUser', () => {
  async function buildUserApp() {
    const app = await buildTestApp();
    withTestActor(app);
    app.post('/api/invitations', { config: { rateLimit: limitByUser(2, '1 minute') } }, () => ({
      ok: true,
    }));
    return app;
  }

  function post(app: FastifyInstance, userId: string | null, remoteAddress: string) {
    return app.inject({
      method: 'POST',
      url: '/api/invitations',
      remoteAddress,
      headers: userId === null ? {} : { 'x-test-user': userId },
    });
  }

  it('T018 FR-020 запрос пользователя сверх лимита → 429 RATE_LIMITED с Retry-After', async () => {
    const app = await buildUserApp();

    expect((await post(app, USER_A, IP_A)).statusCode).toBe(200);
    expect((await post(app, USER_A, IP_A)).statusCode).toBe(200);

    expectRateLimited(await post(app, USER_A, IP_A));
  });

  it('T018 FR-020 другой пользователь с того же адреса не блокируется', async () => {
    const app = await buildUserApp();

    await post(app, USER_A, IP_A);
    await post(app, USER_A, IP_A);
    const blocked = await post(app, USER_A, IP_A);
    const other = await post(app, USER_B, IP_A);

    expect(blocked.statusCode).toBe(429);
    expect(other.statusCode).toBe(200);
  });

  it('T018 FR-020 ключ — пользователь, не адрес: смена адреса не сбрасывает счётчик', async () => {
    const app = await buildUserApp();

    await post(app, USER_A, IP_A);
    await post(app, USER_A, IP_B);
    const blocked = await post(app, USER_A, '203.0.113.30');

    expect(blocked.statusCode).toBe(429);
  });

  it('T018 FR-020 без актора ключ — адрес клиента', async () => {
    const app = await buildUserApp();

    await post(app, null, IP_A);
    await post(app, null, IP_A);
    const blocked = await post(app, null, IP_A);
    const otherIp = await post(app, null, IP_B);

    expect(blocked.statusCode).toBe(429);
    expect(otherIp.statusCode).toBe(200);
  });
});

describe('T018 FR-019 limitByIpAndEmail', () => {
  async function buildSignInApp() {
    const app = await buildTestApp();
    app.post('/api/sign-in', { config: { rateLimit: limitByIpAndEmail(5, '1 minute') } }, () => ({
      ok: true,
    }));
    return app;
  }

  function signIn(app: FastifyInstance, email: string | null, remoteAddress: string) {
    return app.inject({
      method: 'POST',
      url: '/api/sign-in',
      remoteAddress,
      ...(email === null ? {} : { payload: { email, password: 'fw-test-password-value' } }),
    });
  }

  it('T018 FR-019 AC-7 шестая попытка за минуту для пары «адрес + email» → 429 RATE_LIMITED с Retry-After', async () => {
    const app = await buildSignInApp();

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect((await signIn(app, 'anna@example.test', IP_A)).statusCode).toBe(200);
    }

    expectRateLimited(await signIn(app, 'anna@example.test', IP_A));
  });

  it('T018 FR-019 тот же email в другом регистре и с пробелами — тот же счётчик', async () => {
    const app = await buildSignInApp();

    await signIn(app, 'anna@example.test', IP_A);
    await signIn(app, 'ANNA@EXAMPLE.TEST', IP_A);
    await signIn(app, 'Anna@Example.Test', IP_A);
    await signIn(app, '  anna@example.test  ', IP_A);
    await signIn(app, ' ANNA@example.test', IP_A);
    const blocked = await signIn(app, 'aNNa@example.test ', IP_A);

    expect(blocked.statusCode).toBe(429);
  });

  it('T018 FR-019 другой email с того же адреса — отдельный счётчик', async () => {
    const app = await buildSignInApp();

    for (let attempt = 1; attempt <= 6; attempt += 1) {
      await signIn(app, 'anna@example.test', IP_A);
    }
    const other = await signIn(app, 'boris@example.test', IP_A);

    expect(other.statusCode).toBe(200);
  });

  it('T018 FR-019 тот же email с другого адреса — отдельный счётчик', async () => {
    const app = await buildSignInApp();

    for (let attempt = 1; attempt <= 6; attempt += 1) {
      await signIn(app, 'anna@example.test', IP_A);
    }
    const otherIp = await signIn(app, 'anna@example.test', IP_B);

    expect(otherIp.statusCode).toBe(200);
  });

  it('T018 FR-019 тело без email → ключ по адресу клиента', async () => {
    const app = await buildSignInApp();

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect((await signIn(app, null, IP_A)).statusCode).toBe(200);
    }
    const blocked = await signIn(app, null, IP_A);
    const otherIp = await signIn(app, null, IP_B);

    expect(blocked.statusCode).toBe(429);
    expect(otherIp.statusCode).toBe(200);
  });

  it('T018 FR-019 email не строка → ключ по адресу клиента, без 500', async () => {
    const app = await buildSignInApp();
    const send = () =>
      app.inject({
        method: 'POST',
        url: '/api/sign-in',
        remoteAddress: IP_A,
        payload: { email: { nested: true } },
      });

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect((await send()).statusCode).toBe(200);
    }

    expect((await send()).statusCode).toBe(429);
  });

  it('T018 N-SEC-07 ответ 429 не содержит email из запроса', async () => {
    const app = await buildSignInApp();

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await signIn(app, 'anna@example.test', IP_A);
    }
    const blocked = await signIn(app, 'anna@example.test', IP_A);

    expect(blocked.statusCode).toBe(429);
    expect(blocked.body.toLowerCase()).not.toContain('anna@example.test');
  });
});

// S-14 (ревью T080): email из тела попадал в ключ лимита целиком — тело до 1 МБ на запрос
// оставалось в памяти хранилища. Требование: длина ключа не зависит от длины email; в ключе —
// SHA-256 (hex) от нормализованного email; email длиннее 254 символов в ключ не входит.
describe('S-14 FR-019 limitByIpAndEmail: ключ ограниченной длины', () => {
  const KEY_LENGTH_MAX = 200;
  const EMAIL_LENGTH_MAX = 254;
  const DOMAIN = '@example.test';

  function emailOfLength(length: number, fill = 'a'): string {
    return `${fill.repeat(length - DOMAIN.length)}${DOMAIN}`;
  }

  function sha256Hex(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  // Интерфейс: `limitByIpAndEmail(max, window)` возвращает опции с `keyGenerator(request)`.
  // Ключ считается на настоящем запросе Fastify: роут возвращает результат генератора.
  async function buildKeyApp() {
    const app = await buildTestApp();
    const { keyGenerator } = limitByIpAndEmail(5, '1 minute');

    if (keyGenerator === undefined) throw new Error('limitByIpAndEmail: нет keyGenerator');

    app.post('/api/key', async (request) => ({ key: String(await keyGenerator(request)) }));

    return app;
  }

  async function keyOf(app: FastifyInstance, body: object | null, remoteAddress = IP_A) {
    const response = await app.inject({
      method: 'POST',
      url: '/api/key',
      remoteAddress,
      ...(body === null ? {} : { payload: body }),
    });

    expect(response.statusCode).toBe(200);

    return response.json<{ key: string }>().key;
  }

  it('S-14 C14: исходного email в ключе нет', async () => {
    const app = await buildKeyApp();

    const key = await keyOf(app, { email: 'anna@example.test' });

    expect(key.toLowerCase()).not.toContain('anna@example.test');
    expect(key.toLowerCase()).not.toContain('anna');
    expect(key.toLowerCase()).not.toContain('example.test');
  });

  it('S-14: в ключе — SHA-256 (hex) от нормализованного email', async () => {
    const app = await buildKeyApp();

    const key = await keyOf(app, { email: 'anna@example.test' });

    expect(key).toContain(sha256Hex('anna@example.test'));
    expect(key.length).toBeLessThanOrEqual(KEY_LENGTH_MAX);
  });

  it('S-14 FR-019: нормализация сохраняется — регистр и пробелы дают тот же ключ, другой email и другой адрес — другой', async () => {
    const app = await buildKeyApp();

    const key = await keyOf(app, { email: 'anna@example.test' });

    expect(await keyOf(app, { email: '  ANNA@Example.Test ' })).toBe(key);
    expect(key).toContain(sha256Hex('anna@example.test'));
    expect(await keyOf(app, { email: 'boris@example.test' })).not.toBe(key);
    expect(await keyOf(app, { email: 'anna@example.test' }, IP_B)).not.toBe(key);
  });

  it.each([255, 300, 10_000, 500_000])(
    'S-14: email длиной %i символов в ключ не входит — ключ по адресу клиента, длина ограничена',
    async (length) => {
      const app = await buildKeyApp();
      const email = emailOfLength(length);

      const key = await keyOf(app, { email });

      expect(email).toHaveLength(length);
      expect(key.length).toBeLessThanOrEqual(KEY_LENGTH_MAX);
      expect(key).toBe(await keyOf(app, null));
      expect(key).not.toContain(sha256Hex(email));
    },
  );

  it('S-14: граница — email ровно 254 символа входит в ключ хешем, длина ключа ограничена', async () => {
    const app = await buildKeyApp();
    const email = emailOfLength(EMAIL_LENGTH_MAX);

    const key = await keyOf(app, { email });

    expect(key).not.toBe(await keyOf(app, null));
    expect(key).toContain(sha256Hex(email));
    expect(key).not.toContain(email);
    expect(key.length).toBeLessThanOrEqual(KEY_LENGTH_MAX);
  });

  it('S-14: длина ключа одинакова для email в 20 и в 254 символа', async () => {
    const app = await buildKeyApp();

    const short = await keyOf(app, { email: emailOfLength(20) });
    const long = await keyOf(app, { email: emailOfLength(EMAIL_LENGTH_MAX) });

    expect(long).toHaveLength(short.length);
    expect(long).not.toBe(short);
  });

  it('S-14 FR-019: запросы с разными email длиннее 254 символов делят счётчик адреса — шестой → 429', async () => {
    const app = await buildTestApp();
    app.post('/api/sign-in', { config: { rateLimit: limitByIpAndEmail(5, '1 minute') } }, () => ({
      ok: true,
    }));
    const send = (fill: string, remoteAddress: string) =>
      app.inject({
        method: 'POST',
        url: '/api/sign-in',
        remoteAddress,
        payload: { email: emailOfLength(300, fill) },
      });

    for (const fill of ['a', 'b', 'c', 'd', 'e']) {
      expect((await send(fill, IP_A)).statusCode).toBe(200);
    }

    expectRateLimited(await send('f', IP_A));
    expect((await send('f', IP_B)).statusCode).toBe(200);
  });
});

// S-15 (ревью T080): хранилище счётчиков — LRU на 5000 записей; 5000 запросов с уникальными email
// с того же адреса вытесняли счётчик жертвы и сбрасывали её лимит. Роут-заглушка: без БД
// и хеширования паролей.
describe('S-15 FR-019 limitByIpAndEmail: счётчик не вытесняется чужими ключами', () => {
  const FLOOD_REQUESTS = 6000;

  it('S-15 FR-019, N-SEC-07: 5 попыток для email → 6000 запросов с того же адреса с уникальными email → следующая попытка для того же email → 429', async () => {
    const app = await buildTestApp();
    app.post('/api/sign-in', { config: { rateLimit: limitByIpAndEmail(5, '1 minute') } }, () => ({
      ok: true,
    }));
    const signIn = (email: string) =>
      app.inject({ method: 'POST', url: '/api/sign-in', remoteAddress: IP_A, payload: { email } });

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect((await signIn('victim@example.test')).statusCode).toBe(200);
    }
    expect((await signIn('victim@example.test')).statusCode).toBe(429);

    for (let index = 0; index < FLOOD_REQUESTS; index += 1) {
      await signIn(`flood-${index}@example.test`);
    }

    expectRateLimited(await signIn('victim@example.test'));
  }, 60_000);
});

describe('S-15 FR-039 createSignInLimiter: счётчики не вытесняются чужими ключами', () => {
  const FLOOD_REQUESTS = 6000;

  it('S-15 FR-039: 6000 попыток с разных адресов с уникальными email не сбрасывают счётчики адреса и email', async () => {
    const app = await buildTestApp();
    const limit = createSignInLimiter(app, { ipMax: 1, emailMax: 1, timeWindow: '1 minute' });
    app.post('/api/sign-in', async (request, reply) => {
      await limit(request, reply);
      return { ok: true };
    });
    const signIn = (remoteAddress: string, email: string) =>
      app.inject({ method: 'POST', url: '/api/sign-in', remoteAddress, payload: { email } });

    expect((await signIn(IP_A, 'victim@example.test')).statusCode).toBe(200);

    for (let index = 0; index < FLOOD_REQUESTS; index += 1) {
      const address = `10.1.${Math.floor(index / 250).toString()}.${(index % 250).toString()}`;
      const flood = await signIn(address, `flood-${index.toString()}@example.test`);
      expect(flood.statusCode).toBe(200);
    }

    expectRateLimited(await signIn(IP_A, 'other@example.test'));
    expectRateLimited(await signIn(IP_B, 'victim@example.test'));
  }, 60_000);
});

describe('T018 R-7 адрес клиента', () => {
  function post(app: FastifyInstance, forwardedFor: string) {
    return app.inject({
      method: 'POST',
      url: '/api/limited',
      remoteAddress: '10.0.0.1',
      headers: { 'x-forwarded-for': forwardedFor },
    });
  }

  it('T018 R-7 при trustProxy два разных X-Forwarded-For считаются раздельно', async () => {
    // `trustProxy: true`, а не число: Fastify 5.12 при числовом значении не доверяет
    // X-Forwarded-For вовсе (lib/request.js, getTrustProxyFn) — см. отчёт по T018.
    const app = await buildTestApp({ trustProxy: true });
    app.post('/api/limited', { config: { rateLimit: limitByIp(1, '1 minute') } }, () => ({
      ok: true,
    }));

    const firstA = await post(app, IP_A);
    const secondA = await post(app, IP_A);
    const firstB = await post(app, IP_B);

    expect(firstA.statusCode).toBe(200);
    expect(secondA.statusCode).toBe(429);
    expect(firstB.statusCode).toBe(200);
  });

  it('T018 R-7 без trustProxy заголовок X-Forwarded-For игнорируется', async () => {
    const app = await buildTestApp();
    app.post('/api/limited', { config: { rateLimit: limitByIp(1, '1 minute') } }, () => ({
      ok: true,
    }));

    const first = await post(app, IP_A);
    const second = await post(app, IP_B);

    expect(first.statusCode).toBe(200);
    expectRateLimited(second);
  });
});
