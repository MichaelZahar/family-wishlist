import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import Fastify, { type FastifyServerOptions } from 'fastify';
import type * as FastifyModule from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createTestApp, type TestApp } from '../test/app.js';
import { ISOLATION_COVERED_ROUTES } from '../test/isolation.js';
import {
  hasPathParam,
  isIsolationExempt,
  listRoutes,
  routeKey,
  uncoveredParamRoutes,
  type ListedRoute,
} from '../test/routes.js';

// T046. Источник: specs/001-auth-family/tasks.md T046; docs/nfr.md N-SEC-02 («каждый эндпоинт
// ДОЛЖЕН иметь тест „данные другой семьи недоступны“»); spec.md US6, FR-031.
// Роут с параметром пути принимает идентификатор ресурса — у него ДОЛЖЕН быть вызов
// `expectIsolated`. Список покрытых роутов — `ISOLATION_COVERED_ROUTES` в `test/isolation.ts`.

const SRC_DIR = join(import.meta.dirname, '..');

// `buildApp` создаёт экземпляр Fastify сам и хук `onRoute` снаружи не принимает. Фабрика
// подменяется только в этом файле: каждый созданный экземпляр записывает свои роуты.
// Продуктовый код не меняется; остальное поведение `fastify` — настоящее.
vi.mock('fastify', async (importOriginal) => {
  const actual = await importOriginal<typeof FastifyModule>();
  const { recordRoutes } = await import('../test/routes.js');
  const create = (options?: FastifyServerOptions) => recordRoutes(actual.fastify(options));
  const wrapped = Object.assign(create, actual.fastify);

  return { ...actual, default: wrapped, fastify: wrapped };
});

describe('T046 N-SEC-02 покрытие роутов тестом изоляции', () => {
  let ctx: TestApp;
  let routes: ListedRoute[];

  beforeAll(async () => {
    ctx = await createTestApp();
    routes = await listRoutes(ctx.app);
  });

  afterAll(async () => {
    await ctx.close();
  });

  describe('перечень роутов приложения', () => {
    // Пустой или неполный перечень сделал бы проверку покрытия пустой.
    it.each([
      'GET /api/health',
      'POST /api/register',
      'GET /api/me',
      'GET /api/family/members',
      'POST /api/auth/sign-in/email',
      'POST /api/auth/sign-out',
      'GET /api/auth/get-session',
      'POST /api/auth/reset-password',
      'POST /api/auth/*',
    ])('T046: перечень содержит %s', (key) => {
      expect(routes.map(routeKey)).toContain(key);
    });

    it('T046: каждый роут перечня зарегистрирован в приложении (hasRoute)', () => {
      expect(routes.length).toBeGreaterThan(0);

      for (const { method, url } of routes) {
        expect(ctx.app.hasRoute({ method, url }), `${method} ${url}`).toBe(true);
      }
    });

    it('T046: все роуты приложения лежат под /api', () => {
      expect(routes.filter(({ url }) => !url.startsWith('/api/')).map(routeKey)).toEqual([]);
    });
  });

  describe('покрытие (N-SEC-02)', () => {
    it('T046 N-SEC-02: у каждого роута с параметром пути есть запись в ISOLATION_COVERED_ROUTES', () => {
      const covered = ISOLATION_COVERED_ROUTES.map(({ route }) => route);

      expect(
        uncoveredParamRoutes(routes, covered),
        'роуты с параметром пути без теста изоляции: добавь вызов expectIsolated и запись в test/isolation.ts',
      ).toEqual([]);
    });

    it('T046: каждая запись списка — зарегистрированный роут с параметром пути, без повторов', () => {
      const registered = new Set(routes.map(routeKey));
      const listed = ISOLATION_COVERED_ROUTES.map(({ route }) => route);

      expect(new Set(listed).size).toBe(listed.length);

      for (const route of listed) {
        expect(registered.has(route), `запись без роута: ${route}`).toBe(true);
        expect(hasPathParam(route), `запись без параметра пути: ${route}`).toBe(true);
      }
    });

    it('T046: файл теста из записи существует и вызывает expectIsolated', () => {
      for (const { route, test } of ISOLATION_COVERED_ROUTES) {
        const file = join(SRC_DIR, test);

        expect(existsSync(file), `${route}: нет файла ${test}`).toBe(true);
        expect(readFileSync(file, 'utf8'), `${route}: в ${test} нет expectIsolated`).toContain(
          'expectIsolated(',
        );
      }
    });
  });

  // Проверка на приложении-образце: в F1 до US3 роутов с параметром пути нет, и без образца
  // тест покрытия ни разу не упал бы.
  describe('образец: роут с параметром пути без записи находится', () => {
    async function sampleRoutes() {
      // Запись включена подменой фабрики выше — так же, как у `buildApp`.
      const app = Fastify();
      const handler = () => ({});

      app.get('/api/health', handler);
      app.get('/api/invitations', handler);
      app.post('/api/invitations', handler);
      app.delete('/api/invitations/:id', handler);
      app.post('/api/invitations/lookup', handler);
      app.post('/api/family/members/:profileId/password-reset', handler);
      app.get('/api/wishes/:wishId', handler);
      app.get('/api/files/*', handler);
      app.all('/api/auth/*', { exposeHeadRoute: false }, handler);
      app.register((plugin, _options, done) => {
        plugin.patch('/api/nested/:id', handler);
        done();
      });

      try {
        return await listRoutes(app);
      } finally {
        await app.close();
      }
    }

    it('T046: перечень образца — полные пути с методами, включая вложенный плагин', async () => {
      const keys = (await sampleRoutes()).map(routeKey);

      expect(keys).toEqual(
        expect.arrayContaining([
          'GET /api/health',
          'GET /api/invitations',
          'POST /api/invitations',
          'DELETE /api/invitations/:id',
          'POST /api/invitations/lookup',
          'POST /api/family/members/:profileId/password-reset',
          'GET /api/wishes/:wishId',
          'HEAD /api/wishes/:wishId',
          'GET /api/files/*',
          'PATCH /api/nested/:id',
          'POST /api/auth/*',
        ]),
      );
      expect(keys.every((key) => /^[A-Z]+ \/api\//.test(key))).toBe(true);
    });

    it('T046 N-SEC-02: без записей найдены все роуты с параметром; /api/auth/* и HEAD при GET — нет', async () => {
      expect(uncoveredParamRoutes(await sampleRoutes(), [])).toEqual([
        'DELETE /api/invitations/:id',
        'GET /api/files/*',
        'GET /api/wishes/:wishId',
        'PATCH /api/nested/:id',
        'POST /api/family/members/:profileId/password-reset',
      ]);
    });

    it('T046 N-SEC-02: запись снимает только свой роут — метод и путь сравниваются точно', async () => {
      const covered = [
        'DELETE /api/invitations/:id',
        'POST /api/family/members/:profileId/password-reset',
        'GET /api/files/*',
        'PATCH /api/nested/:id',
        // Другой метод и другое имя параметра роут не покрывают.
        'DELETE /api/wishes/:wishId',
        'GET /api/wishes/:id',
      ];

      expect(uncoveredParamRoutes(await sampleRoutes(), covered)).toEqual([
        'GET /api/wishes/:wishId',
      ]);
    });

    it('T046: HEAD без GET того же пути требует своей записи', () => {
      expect(uncoveredParamRoutes([{ method: 'HEAD', url: '/api/x/:id' }], [])).toEqual([
        'HEAD /api/x/:id',
      ]);
    });

    it('T046: исключения — только /api/health и /api/auth; похожие пути проверяются', () => {
      expect(isIsolationExempt('/api/health')).toBe(true);
      expect(isIsolationExempt('/api/auth')).toBe(true);
      expect(isIsolationExempt('/api/auth/*')).toBe(true);
      expect(isIsolationExempt('/api/authors/:id')).toBe(false);
      expect(isIsolationExempt('/api/health/:id')).toBe(false);
      expect(isIsolationExempt('/api/me')).toBe(false);
    });

    it('T046: экземпляр без записи роутов — ошибка, а не пустой перечень', async () => {
      const unrecorded = { ready: () => Promise.resolve(), addHook: () => undefined };

      await expect(listRoutes(unrecorded)).rejects.toThrow('recordRoutes');
    });
  });
});
