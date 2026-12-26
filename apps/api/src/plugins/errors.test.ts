import {
  ERROR_CODES,
  errorEnvelopeSchema,
  type ErrorCode,
  type ErrorEnvelope,
} from '@family-wishlist/shared';
import Fastify from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { AppError, buildLoggerOptions, ERROR_STATUS, registerErrorHandling } from './errors.js';

// Источник: specs/001-auth-family/contracts/api.md, «Общие правила» и «Коды ошибок»; N-PRV-03, FR-032;
// research.md R-16.

// Таблица «Коды ошибок» контракта.
const CONTRACT_STATUS: [ErrorCode, number][] = [
  ['VALIDATION_ERROR', 400],
  ['UNAUTHENTICATED', 401],
  ['INVALID_EMAIL_OR_PASSWORD', 401],
  ['FORBIDDEN', 403],
  ['ORIGIN_NOT_ALLOWED', 403],
  ['NOT_FOUND', 404],
  ['EMAIL_TAKEN', 409],
  ['ALREADY_IN_FAMILY', 409],
  ['INVITATION_NOT_ACTIVE', 409],
  ['INVITATION_INVALID', 410],
  ['INVALID_TOKEN', 400],
  ['RATE_LIMITED', 429],
  ['INTERNAL_ERROR', 500],
  // F4: specs/003-wishlists/contracts/api.md, «Общие правила»; research.md, R-3.
  ['WISHLIST_LIMIT_REACHED', 409],
  ['EVENT_LIMIT_REACHED', 409],
  // F7: specs/005-admin-panel/contracts/api.md, «Коды ошибок»; research.md, R-5.
  ['LAST_ADMIN', 409],
  // F8: specs/007-child-profiles/contracts/api.md, «Коды ошибок»; research.md, R-4.
  ['CHILD_PROFILE_LIMIT_REACHED', 409],
  ['MANAGES_CHILD_PROFILE', 409],
  // F6 T004: specs/010-reservations/contracts/api.md, «Общие правила»; research.md, R-8; FR-004.
  ['WISH_ALREADY_RESERVED', 409],
  // F9 T004: specs/011-gift-history/contracts/api.md, «Общие правила»; FR-020, FR-028.
  ['WISHLIST_ARCHIVED', 409],
  ['WISH_GIFTED', 409],
  // F10: specs/012-emails/contracts/api.md.
  ['EMAIL_UNAVAILABLE', 503],
  // F12: specs/015-multiple-families/contracts/api.md.
  ['FAMILY_LIMIT_REACHED', 409],
  ['MEMBER_IN_OTHER_FAMILY', 409],
  ['GIFT_NOTE_LIMIT_REACHED', 409],
];

// Значения только для тестов (C14).
const FAKE_COOKIE = 'fw-test-cookie-value-9f3a';
const FAKE_AUTHORIZATION = 'fw-test-bearer-value-71bc';
const FAKE_SET_COOKIE = 'fw-test-set-cookie-value-5d20';
const FAKE_PASSWORD = 'fw-test-password-value-c4e8';
const LEAK_MARKER = 'fw-internal-leak-marker-42';

const apps: { close: () => Promise<unknown> }[] = [];

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function buildTestApp() {
  const app = Fastify().withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandling(app);
  apps.push(app);
  return app;
}

describe('T016 AppError и ERROR_STATUS', () => {
  it('T016 таблица ERROR_STATUS покрывает все коды контракта', () => {
    expect(CONTRACT_STATUS.map(([code]) => code).sort()).toEqual([...ERROR_CODES].sort());
    expect(Object.keys(ERROR_STATUS).sort()).toEqual([...ERROR_CODES].sort());
  });

  it.each(CONTRACT_STATUS)('T016 «Коды ошибок»: %s → HTTP %i', (code, status) => {
    expect(ERROR_STATUS[code]).toBe(status);

    const error = new AppError(code);

    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe(code);
    expect(error.statusCode).toBe(status);
  });

  it.each(CONTRACT_STATUS)('T016 R-16 AppError(%s) без сообщения: message — код ошибки', (code) => {
    expect(new AppError(code).message).toBe(code);
  });

  it('T016 AppError сохраняет переданное сообщение', () => {
    const error = new AppError('NOT_FOUND', 'приглашение не найдено');

    expect(error.message).toBe('приглашение не найдено');
  });
});

describe('T016 обработчик ошибок: AppError → конверт контракта', () => {
  it.each(CONTRACT_STATUS)(
    'T016 AppError(%s) из обработчика роута → %i и конверт { error: { code, message } }',
    async (code, status) => {
      const app = buildTestApp();
      app.get('/api/boom', () => {
        throw new AppError(code);
      });

      const response = await app.inject({ method: 'GET', url: '/api/boom' });
      const body = response.json<ErrorEnvelope>();

      expect(response.statusCode).toBe(status);
      expect(response.headers['content-type']).toContain('application/json');
      expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
      expect(body.error.code).toBe(code);
      expect(Object.keys(body)).toEqual(['error']);
    },
  );

  it('T016 сообщение AppError попадает в error.message', async () => {
    const app = buildTestApp();
    app.get('/api/boom', () => {
      throw new AppError('INVITATION_NOT_ACTIVE', 'приглашение уже использовано');
    });

    const response = await app.inject({ method: 'GET', url: '/api/boom' });

    expect(response.statusCode).toBe(409);
    expect(response.json<ErrorEnvelope>()).toEqual({
      error: { code: 'INVITATION_NOT_ACTIVE', message: 'приглашение уже использовано' },
    });
  });

  it('T016 R-16 AppError без сообщения → error.message равен коду', async () => {
    const app = buildTestApp();
    app.get('/api/boom', () => {
      throw new AppError('FORBIDDEN');
    });

    const response = await app.inject({ method: 'GET', url: '/api/boom' });

    expect(response.statusCode).toBe(403);
    expect(response.json<ErrorEnvelope>()).toEqual({
      error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
    });
  });

  it('T016 AppError из асинхронного обработчика → конверт', async () => {
    const app = buildTestApp();
    app.get('/api/boom', async () => {
      await Promise.resolve();
      throw new AppError('UNAUTHENTICATED');
    });

    const response = await app.inject({ method: 'GET', url: '/api/boom' });

    expect(response.statusCode).toBe(401);
    expect(response.json<ErrorEnvelope>().error.code).toBe('UNAUTHENTICATED');
  });

  it('T016 AppError из хука и из роута вложенного плагина → конверт', async () => {
    const app = buildTestApp();
    app.register((child, _opts, done) => {
      child.addHook('onRequest', async (request) => {
        await Promise.resolve();
        if (request.url === '/api/child/hook') throw new AppError('FORBIDDEN');
      });
      child.get('/api/child/hook', () => ({ ok: true }));
      child.get('/api/child/route', () => {
        throw new AppError('EMAIL_TAKEN');
      });
      done();
    });

    const fromHook = await app.inject({ method: 'GET', url: '/api/child/hook' });
    const fromRoute = await app.inject({ method: 'GET', url: '/api/child/route' });

    expect(fromHook.statusCode).toBe(403);
    expect(fromHook.json<ErrorEnvelope>().error.code).toBe('FORBIDDEN');
    expect(fromRoute.statusCode).toBe(409);
    expect(fromRoute.json<ErrorEnvelope>().error.code).toBe('EMAIL_TAKEN');
  });
});

// F4 T014: specs/003-wishlists/research.md, R-3. Проверке даты события и привязки нужны часы и БД,
// поэтому обработчик бросает 400 VALIDATION_ERROR с fields, как ошибка схемы.
const LIMIT_CODES = ['WISHLIST_LIMIT_REACHED', 'EVENT_LIMIT_REACHED'] as const;

// F7 T011: specs/005-admin-panel/research.md, R-5 — D-19 «последний admin» (FR-006, FR-007).
describe('F7 T011 R-5 код LAST_ADMIN', () => {
  it('F7 T011 R-5: ERROR_STATUS.LAST_ADMIN — 409', () => {
    expect(ERROR_STATUS.LAST_ADMIN).toBe(409);
    expect(new AppError('LAST_ADMIN').statusCode).toBe(409);
  });

  it('F7 T011 R-5 FR-006: AppError(LAST_ADMIN) из обработчика → 409, конверт { error: { code, message } } без fields', async () => {
    const app = buildTestApp();
    app.delete('/api/boom', () => {
      throw new AppError('LAST_ADMIN');
    });

    const response = await app.inject({ method: 'DELETE', url: '/api/boom' });
    const body = response.json<ErrorEnvelope>();

    expect(response.statusCode).toBe(409);
    expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
    expect(body).toEqual({ error: { code: 'LAST_ADMIN', message: 'LAST_ADMIN' } });
    expect(body.error).not.toHaveProperty('fields');
  });
});

// F8: specs/007-child-profiles/contracts/api.md, «Коды ошибок»; research.md, R-4.
const F8_CODES = ['CHILD_PROFILE_LIMIT_REACHED', 'MANAGES_CHILD_PROFILE'] as const;

describe('F8 R-4 коды CHILD_PROFILE_LIMIT_REACHED, MANAGES_CHILD_PROFILE', () => {
  it.each(F8_CODES)('F8 R-4: ERROR_STATUS.%s — 409', (code) => {
    expect(ERROR_STATUS[code]).toBe(409);
    expect(new AppError(code).statusCode).toBe(409);
  });

  it.each(F8_CODES)(
    'F8 R-4: AppError(%s) из обработчика → 409, конверт { error: { code, message } } без fields',
    async (code) => {
      const app = buildTestApp();
      app.post('/api/boom', () => {
        throw new AppError(code);
      });

      const response = await app.inject({ method: 'POST', url: '/api/boom' });
      const body = response.json<ErrorEnvelope>();

      expect(response.statusCode).toBe(409);
      expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
      expect(body).toEqual({ error: { code, message: code } });
      expect(body.error).not.toHaveProperty('fields');
    },
  );
});

describe('F4 T014 R-3 AppError с fields и коды лимитов', () => {
  it.each(LIMIT_CODES)('F4 T014 R-3 FR-004 FR-029 %s → ERROR_STATUS 409', (code) => {
    expect(ERROR_STATUS[code]).toBe(409);
    expect(new AppError(code).statusCode).toBe(409);
  });

  it.each(LIMIT_CODES)(
    'F4 T014 R-3 FR-004 FR-029 AppError(%s) из обработчика → 409 и конверт без fields',
    async (code) => {
      const app = buildTestApp();
      app.post('/api/boom', () => {
        throw new AppError(code);
      });

      const response = await app.inject({ method: 'POST', url: '/api/boom' });

      expect(response.statusCode).toBe(409);
      expect(response.json<ErrorEnvelope>()).toEqual({ error: { code, message: code } });
    },
  );

  it('F4 T014 R-3 FR-033: AppError VALIDATION_ERROR с fields из обработчика → 400, конверт с fields', async () => {
    const app = buildTestApp();
    app.post('/api/boom', () => {
      throw new AppError('VALIDATION_ERROR', 'VALIDATION_ERROR', [
        { path: 'date', code: 'custom' },
      ]);
    });

    const response = await app.inject({ method: 'POST', url: '/api/boom' });
    const body = response.json<ErrorEnvelope>();

    expect(response.statusCode).toBe(400);
    expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
    expect(body).toEqual({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'VALIDATION_ERROR',
        fields: [{ path: 'date', code: 'custom' }],
      },
    });
  });

  it('F4 T014 R-3 FR-047: fields из нескольких элементов передаются в конверт в том же порядке', async () => {
    const fields = [
      { path: 'newEvent.date', code: 'custom' },
      { path: 'eventId', code: 'custom' },
    ];
    const app = buildTestApp();
    app.post('/api/boom', () => {
      throw new AppError('VALIDATION_ERROR', 'VALIDATION_ERROR', fields);
    });

    const response = await app.inject({ method: 'POST', url: '/api/boom' });

    expect(response.statusCode).toBe(400);
    expect(response.json<ErrorEnvelope>().error.fields).toEqual(fields);
  });

  it('F4 T014 R-3: AppError VALIDATION_ERROR без fields → конверт без ключа fields, как раньше', async () => {
    const app = buildTestApp();
    app.post('/api/boom', () => {
      throw new AppError('VALIDATION_ERROR');
    });

    const response = await app.inject({ method: 'POST', url: '/api/boom' });
    const body = response.json<ErrorEnvelope>();

    expect(response.statusCode).toBe(400);
    expect(body).toEqual({ error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR' } });
    expect(Object.keys(body.error)).not.toContain('fields');
  });
});

describe('T016 обработчик ошибок: валидация zod → 400 VALIDATION_ERROR', () => {
  function buildValidatedApp() {
    const app = buildTestApp();
    let handled = 0;
    app.post(
      '/api/things',
      {
        schema: {
          body: z.object({
            email: z.email(),
            password: z.string().min(10),
            profile: z.object({ displayName: z.string().min(1) }),
          }),
        },
      },
      () => {
        handled += 1;
        return { ok: true };
      },
    );
    return { app, handledCount: () => handled };
  }

  it('T016 корректное тело проходит валидацию', async () => {
    const { app, handledCount } = buildValidatedApp();

    const response = await app.inject({
      method: 'POST',
      url: '/api/things',
      payload: {
        email: 'anna@example.test',
        password: FAKE_PASSWORD,
        profile: { displayName: 'Анна' },
      },
    });

    expect(response.statusCode).toBe(200);
    expect(handledCount()).toBe(1);
  });

  it('T016 неверные поля → 400 VALIDATION_ERROR с fields[{ path, code }]; вложенный путь — через точку', async () => {
    const { app, handledCount } = buildValidatedApp();

    const response = await app.inject({
      method: 'POST',
      url: '/api/things',
      payload: { email: 'anna@example.test', password: 'short', profile: { displayName: '' } },
    });
    const body = response.json<ErrorEnvelope>();

    expect(response.statusCode).toBe(400);
    expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.fields).toHaveLength(2);
    expect(body.error.fields).toEqual(
      expect.arrayContaining([
        { path: 'password', code: 'too_small' },
        { path: 'profile.displayName', code: 'too_small' },
      ]),
    );
    expect(handledCount()).toBe(0);
  });

  it('T016 отсутствующее поле и неверный формат → коды zod-проверок invalid_type и invalid_format', async () => {
    const { app } = buildValidatedApp();

    const response = await app.inject({
      method: 'POST',
      url: '/api/things',
      payload: { email: 'not-an-email', profile: { displayName: 'Анна' } },
    });
    const body = response.json<ErrorEnvelope>();

    expect(response.statusCode).toBe(400);
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.fields).toHaveLength(2);
    expect(body.error.fields).toEqual(
      expect.arrayContaining([
        { path: 'email', code: 'invalid_format' },
        { path: 'password', code: 'invalid_type' },
      ]),
    );
  });

  it('T016 FR-032 ответ на ошибку валидации не повторяет присланные значения', async () => {
    const { app } = buildValidatedApp();

    const response = await app.inject({
      method: 'POST',
      url: '/api/things',
      payload: { email: LEAK_MARKER, password: 'short', profile: { displayName: 'Анна' } },
    });

    expect(response.statusCode).toBe(400);
    expect(response.body).not.toContain(LEAK_MARKER);
  });
});

describe('T016 R-16 обработчик ошибок: ошибка клиента от Fastify → 400 VALIDATION_ERROR, fields: []', () => {
  const BODY_LIMIT = 64;

  function buildBodyApp() {
    const app = Fastify({ bodyLimit: BODY_LIMIT });
    registerErrorHandling(app);
    apps.push(app);
    let handled = 0;
    app.post('/api/things', () => {
      handled += 1;
      return { ok: true };
    });
    return { app, handledCount: () => handled };
  }

  function expectEmptyValidationError(response: { statusCode: number; json: <T>() => T }) {
    const body = response.json<ErrorEnvelope>();

    expect(response.statusCode).toBe(400);
    expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
    expect(body).toEqual({
      error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR', fields: [] },
    });
  }

  it('T016 R-16 битый JSON → 400 VALIDATION_ERROR, fields: []', async () => {
    const { app, handledCount } = buildBodyApp();

    const response = await app.inject({
      method: 'POST',
      url: '/api/things',
      headers: { 'content-type': 'application/json' },
      payload: `{"name": "${LEAK_MARKER}`,
    });

    expectEmptyValidationError(response);
    expect(response.body).not.toContain(LEAK_MARKER);
    expect(handledCount()).toBe(0);
  });

  it('T016 R-16 пустое тело с Content-Type: application/json → 400 VALIDATION_ERROR, fields: []', async () => {
    const { app, handledCount } = buildBodyApp();

    const response = await app.inject({
      method: 'POST',
      url: '/api/things',
      headers: { 'content-type': 'application/json' },
    });

    expectEmptyValidationError(response);
    expect(handledCount()).toBe(0);
  });

  it('T016 R-16 неподдерживаемый Content-Type → 400 VALIDATION_ERROR, fields: []', async () => {
    const { app, handledCount } = buildBodyApp();

    const response = await app.inject({
      method: 'POST',
      url: '/api/things',
      headers: { 'content-type': 'application/xml' },
      payload: '<thing/>',
    });

    expectEmptyValidationError(response);
    expect(handledCount()).toBe(0);
  });

  it('T016 R-16 тело больше bodyLimit → 400 VALIDATION_ERROR, fields: []', async () => {
    const { app, handledCount } = buildBodyApp();

    const response = await app.inject({
      method: 'POST',
      url: '/api/things',
      payload: { name: 'x'.repeat(BODY_LIMIT * 2) },
    });

    expectEmptyValidationError(response);
    expect(handledCount()).toBe(0);
  });

  it('T016 R-16 тело в пределах bodyLimit проходит', async () => {
    const { app, handledCount } = buildBodyApp();

    const response = await app.inject({
      method: 'POST',
      url: '/api/things',
      payload: { name: 'x' },
    });

    expect(response.statusCode).toBe(200);
    expect(handledCount()).toBe(1);
  });
});

describe('T016 обработчик ошибок: 404 и 500', () => {
  it('T016 неизвестный путь → 404 NOT_FOUND в конверте', async () => {
    const app = buildTestApp();

    const response = await app.inject({ method: 'GET', url: '/api/unknown' });
    const body = response.json<ErrorEnvelope>();

    expect(response.statusCode).toBe(404);
    expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
    expect(body.error.code).toBe('NOT_FOUND');
  });

  it('T016 неизвестный метод для существующего пути → 404 NOT_FOUND в конверте', async () => {
    const app = buildTestApp();
    app.get('/api/known', () => ({ ok: true }));

    const response = await app.inject({ method: 'DELETE', url: '/api/known' });

    expect(response.statusCode).toBe(404);
    expect(response.json<ErrorEnvelope>().error.code).toBe('NOT_FOUND');
  });

  it('T016 N-PRV-03 R-16 неизвестная ошибка → 500 INTERNAL_ERROR в конверте без текста ошибки и стека', async () => {
    const app = buildTestApp();
    app.get('/api/boom', () => {
      throw new Error(`соединение с БД разорвано: ${LEAK_MARKER}`);
    });

    const response = await app.inject({ method: 'GET', url: '/api/boom' });
    const body = response.json<ErrorEnvelope>();

    expect(response.statusCode).toBe(500);
    expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
    expect(body).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'INTERNAL_ERROR' } });
    expect(response.body).not.toContain(LEAK_MARKER);
    expect(response.body).not.toContain('соединение с БД');
    expect(response.body).not.toContain('errors.test');
    expect(response.body).not.toMatch(/\bat .+:\d+:\d+/);
  });

  it('T016 N-PRV-03 брошенное не-Error значение → 500 без утечки', async () => {
    const app = buildTestApp();
    app.get('/api/boom', () => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error -- проверяется именно не-Error
      throw { secret: LEAK_MARKER };
    });

    const response = await app.inject({ method: 'GET', url: '/api/boom' });
    const body = response.json<ErrorEnvelope>();

    expect(response.statusCode).toBe(500);
    expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(response.body).not.toContain(LEAK_MARKER);
  });
});

describe('T016 N-PRV-03 FR-032 настройка логгера', () => {
  function captureStream() {
    const chunks: string[] = [];
    return {
      stream: {
        write(chunk: string) {
          chunks.push(chunk);
        },
      },
      output: () => chunks.join(''),
    };
  }

  function redactPaths(): string[] {
    const { redact } = buildLoggerOptions() as { redact?: string[] | { paths: string[] } };
    if (redact === undefined) return [];
    return Array.isArray(redact) ? redact : redact.paths;
  }

  it('T016 N-PRV-03 redact содержит cookie и authorization запроса и set-cookie ответа', () => {
    const paths = redactPaths();

    expect(paths).toContain('req.headers.cookie');
    expect(paths).toContain('req.headers.authorization');
    expect(
      paths.some((path) => path.startsWith('res.headers') && path.includes('set-cookie')),
    ).toBe(true);
  });

  it('T016 N-PRV-03 FR-032 cookie, authorization и тело запроса не попадают в логи', async () => {
    const { stream, output } = captureStream();
    const app = Fastify({ logger: { ...buildLoggerOptions(), level: 'info', stream } });
    apps.push(app);
    registerErrorHandling(app);
    app.post('/api/login', (request, reply) => {
      request.log.info('обработка запроса');
      return reply.header('set-cookie', `session=${FAKE_SET_COOKIE}; HttpOnly`).send({ ok: true });
    });

    const response = await app.inject({
      method: 'POST',
      url: '/api/login',
      headers: { cookie: `session=${FAKE_COOKIE}`, authorization: `Bearer ${FAKE_AUTHORIZATION}` },
      payload: { email: 'anna@example.test', password: FAKE_PASSWORD },
    });
    const logs = output();

    expect(response.statusCode).toBe(200);
    expect(logs).toContain('обработка запроса');
    expect(logs).not.toContain(FAKE_COOKIE);
    expect(logs).not.toContain(FAKE_AUTHORIZATION);
    expect(logs).not.toContain(FAKE_SET_COOKIE);
    expect(logs).not.toContain(FAKE_PASSWORD);
    expect(logs).not.toContain('anna@example.test');
  });

  it('T016 N-PRV-03 redact скрывает значения, даже если сериализаторы пишут заголовки', async () => {
    const { stream, output } = captureStream();
    const app = Fastify({
      logger: {
        ...buildLoggerOptions(),
        level: 'info',
        stream,
        serializers: {
          req: (request) => ({ method: request.method, headers: request.headers }),
          res: (reply) => ({ statusCode: reply.statusCode, headers: reply.getHeaders?.() }),
        },
      },
    });
    apps.push(app);
    app.get('/api/thing', (_request, reply) =>
      reply.header('set-cookie', `session=${FAKE_SET_COOKIE}; HttpOnly`).send({ ok: true }),
    );

    const response = await app.inject({
      method: 'GET',
      url: '/api/thing',
      headers: {
        cookie: `session=${FAKE_COOKIE}`,
        authorization: `Bearer ${FAKE_AUTHORIZATION}`,
        'x-test-marker': 'visible-header',
      },
    });
    const logs = output();

    expect(response.statusCode).toBe(200);
    // Заголовки действительно попали в лог — проверка не пустая.
    expect(logs).toContain('visible-header');
    expect(logs).not.toContain(FAKE_COOKIE);
    expect(logs).not.toContain(FAKE_AUTHORIZATION);
    expect(logs).not.toContain(FAKE_SET_COOKIE);
  });

  it('T016 N-PRV-03 FR-032 неизвестная ошибка логируется, тело запроса — нет', async () => {
    const { stream, output } = captureStream();
    const app = Fastify({ logger: { ...buildLoggerOptions(), level: 'info', stream } });
    apps.push(app);
    registerErrorHandling(app);
    app.post('/api/boom', () => {
      throw new Error('сбой обработчика');
    });

    const response = await app.inject({
      method: 'POST',
      url: '/api/boom',
      headers: { cookie: `session=${FAKE_COOKIE}` },
      payload: { password: FAKE_PASSWORD },
    });
    const logs = output();

    expect(response.statusCode).toBe(500);
    expect(logs).toContain('сбой обработчика');
    expect(logs).not.toContain(FAKE_PASSWORD);
    expect(logs).not.toContain(FAKE_COOKIE);
  });
});
