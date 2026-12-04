import { errorEnvelopeSchema } from '@family-wishlist/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

import * as errorsModule from './errors.js';
import { buildLoggerOptions, createFrameworkErrors, registerErrorHandling } from './errors.js';

// contracts/api.md, «Общие правила»: ошибка — только конверт контракта. Ошибки маршрутизатора
// Fastify формируются до хуков и `setErrorHandler`; в конверт их переводит `createFrameworkErrors()`.

const LONG_PARAM = 'a'.repeat(300);
const BAD_URL = '/api/%zz';

describe('ошибки маршрутизатора Fastify (createFrameworkErrors)', () => {
  const apps: FastifyInstance[] = [];

  afterEach(async () => {
    await Promise.all(apps.splice(0).map((app) => app.close()));
  });

  function buildTestApp() {
    const chunks: string[] = [];
    const stream = {
      write(chunk: string) {
        chunks.push(chunk);
      },
    };
    const app = Fastify({
      logger: { ...buildLoggerOptions(), level: 'info', stream },
      frameworkErrors: createFrameworkErrors(),
    });
    apps.push(app);
    registerErrorHandling(app);
    app.get('/api/items/:id', () => ({ ok: true }));

    return { app, logs: () => chunks.map((chunk) => JSON.parse(chunk) as Record<string, unknown>) };
  }

  it.each([
    ['FST_ERR_BAD_URL: некорректно закодированный URL', BAD_URL, '%zz'],
    [
      'FST_ERR_MAX_PARAM_LENGTH: параметр пути 300 символов',
      `/api/items/${LONG_PARAM}`,
      LONG_PARAM,
    ],
  ])('%s → 400 VALIDATION_ERROR, fields: [], без эха пути', async (_name, url, marker) => {
    const { app, logs } = buildTestApp();

    const response = await app.inject({ method: 'GET', url });
    const body = response.json<unknown>();

    expect(response.statusCode).toBe(400);
    expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
    expect(body).toEqual({
      error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR', fields: [] },
    });
    expect(response.body).not.toContain(marker);
    expect(response.body).not.toContain('FST_ERR');

    // Путь есть только в обычной записи запроса; записей уровня error нет.
    const withMarker = logs().filter((entry) => JSON.stringify(entry).includes(marker));
    expect(withMarker.every((entry) => entry.msg === 'incoming request')).toBe(true);
    expect(logs().some((entry) => Number(entry.level) >= 50)).toBe(false);
  });

  it('параметр пути 100 символов (граница maxParamLength) доходит до обработчика', async () => {
    const { app } = buildTestApp();

    const response = await app.inject({ method: 'GET', url: `/api/items/${'a'.repeat(100)}` });

    expect(response.statusCode).toBe(200);
  });
});

// R7 (ревью фазы 3, деплой): вариант без заголовков безопасности и без отправки ошибок
// не экспортируется — приложение и тесты собирают обработчик через `createFrameworkErrors()`.
describe('R7 экспорт модуля errors', () => {
  it('R7: константа frameworkErrors не экспортируется', () => {
    expect(errorsModule).not.toHaveProperty('frameworkErrors');
  });
});
