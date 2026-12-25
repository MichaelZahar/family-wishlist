import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { FastifyServerOptions } from 'fastify';
import type * as FastifyModule from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createTestApp, type TestApp } from '../test/app.js';
import { listRoutes, routeKey, type ListedRoute } from '../test/routes.js';
import { PROFILE_SCOPED_ROUTES } from '../test/selected-profile.js';

// F8 T011. Источник: specs/007-child-profiles/tasks.md T011; research.md, R-12, S-3;
// contracts/api.md, «Выбранный профиль», «Изоляция»; spec.md FR-033, AC-16. Заголовок
// `X-Profile-Id` не виден `route-coverage.test.ts`: роут под `/api/wishes`, `/api/wishlists`,
// `/api/events` без записи в `PROFILE_SCOPED_ROUTES` молча игнорировал бы выбранный профиль.
// Вызов `expectProfileIsolated` в файле записи здесь не ищется текстом (S-3): его сверяет
// `assertProfileIsolationCoverage` в `afterAll` самого файла записи.

const SRC_DIR = join(import.meta.dirname, '..');
const SCOPED_PREFIXES = ['/api/wishes', '/api/wishlists', '/api/events'];
// W-6 F3 — вне выбранного профиля: счётчик лимита на пользователя (FR-017).
const EXEMPT = new Set(['POST /api/wishes/parse']);

// Как в `route-coverage.test.ts`: каждый экземпляр Fastify записывает свои роуты.
vi.mock('fastify', async (importOriginal) => {
  const actual = await importOriginal<typeof FastifyModule>();
  const { recordRoutes } = await import('../test/routes.js');
  const create = (options?: FastifyServerOptions) => recordRoutes(actual.fastify(options));
  const wrapped = Object.assign(create, actual.fastify);

  return { ...actual, default: wrapped, fastify: wrapped };
});

function underScopedPrefix(url: string): boolean {
  return SCOPED_PREFIXES.some((prefix) => url === prefix || url.startsWith(`${prefix}/`));
}

// Роуты выбранного профиля приложения: под префиксами, кроме исключений; `HEAD` при `GET` того
// же пути покрывается записью `GET`.
function profileScopedRoutes(routes: ListedRoute[]): string[] {
  const registered = new Set(routes.map(routeKey));

  return routes
    .filter(({ url }) => underScopedPrefix(url))
    .filter(({ method, url }) => !(method === 'HEAD' && registered.has(`GET ${url}`)))
    .map(routeKey)
    .filter((key) => !EXEMPT.has(key))
    .sort();
}

describe('F8 T011 R-12: покрытие роутов выбранного профиля (PROFILE_SCOPED_ROUTES)', () => {
  let ctx: TestApp;
  let routes: ListedRoute[];

  beforeAll(async () => {
    ctx = await createTestApp();
    routes = await listRoutes(ctx.app);
  });

  afterAll(async () => {
    await ctx.close();
  });

  const listed = PROFILE_SCOPED_ROUTES.map(({ route }) => route as string);

  it('T011 R-12: перечень — 26 роутов W-1…W-5, L-1…L-16, EV-1…EV-5 без повторов', () => {
    expect(listed).toHaveLength(26);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it('T011 R-12, FR-033: каждый роут приложения под /api/wishes, /api/wishlists, /api/events, кроме POST /api/wishes/parse, — в перечне', () => {
    const scoped = profileScopedRoutes(routes);

    expect(scoped.length).toBeGreaterThan(0);
    expect(
      scoped.filter((key) => !listed.includes(key)),
      'роут выбранного профиля без записи: добавь запись в test/selected-profile.ts и вызов expectProfileIsolated',
    ).toEqual([]);
  });

  it('T011 R-12: каждая запись перечня — зарегистрированный роут приложения', () => {
    const registered = new Set(routes.map(routeKey));

    for (const route of listed) {
      expect(registered.has(route), `запись без роута: ${route}`).toBe(true);
    }
  });

  it('T011 R-12: POST /api/wishes/parse (W-6) зарегистрирован и в перечень не входит (FR-017)', () => {
    expect(routes.map(routeKey)).toContain('POST /api/wishes/parse');
    expect(listed).not.toContain('POST /api/wishes/parse');
  });

  it('T011 R-12: файл записи существует', () => {
    for (const { route, test } of PROFILE_SCOPED_ROUTES) {
      expect(existsSync(join(SRC_DIR, test)), `${route}: нет файла ${test}`).toBe(true);
    }
  });

  // Образец: без него проверка «роут под префиксом без записи» ни разу не упала бы.
  describe('образец: новый роут под префиксом без записи находится', () => {
    const sample: ListedRoute[] = [
      { method: 'GET', url: '/api/wishes' },
      { method: 'HEAD', url: '/api/wishes' },
      { method: 'POST', url: '/api/wishes/parse' },
      { method: 'GET', url: '/api/wishlists/:wishlistId/export' },
      { method: 'HEAD', url: '/api/events/:eventId/ics' },
      { method: 'GET', url: '/api/shared-wishlists' },
      { method: 'GET', url: '/api/wishesx' },
      { method: 'GET', url: '/api/events' },
    ];

    it('T011: под префиксами — все, кроме W-6 и HEAD при GET; /api/shared-wishlists и /api/wishesx — вне', () => {
      expect(profileScopedRoutes(sample)).toEqual([
        'GET /api/events',
        'GET /api/wishes',
        'GET /api/wishlists/:wishlistId/export',
        'HEAD /api/events/:eventId/ics',
      ]);
    });
  });
});
