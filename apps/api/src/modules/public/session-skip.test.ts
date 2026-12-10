import { eq } from 'drizzle-orm';
import type { FastifyServerOptions, InjectOptions } from 'fastify';
import type * as FastifyModule from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { session } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  createFamily,
  createShareLink,
  createWishlist,
  resetDb,
  sessionCookie,
} from '../../test/factories.js';
import { setCookies } from '../../test/http.js';
import { listRoutes, routeKey, type ListedRoute } from '../../test/routes.js';

// F5 T041, R-5, R-13 (S-13). Источник: specs/006-wishlist-access/tasks.md T041; spec.md FR-025,
// FR-029; contracts/api.md, «Общие правила» (G-1 — без сессии), «Гостевой просмотр»;
// research.md R-5, R-13, S-13; ADR-005 («не читает cookie сессии»). Каждый роут `/api/public/*`
// из перечня `listRoutes` — с `config.session === 'skip'` и общим обработчиком лимита G-1:
// один счётчик на все гостевые роуты; новый роут F6 попадает в проверку без правки теста.

// Запись роутов: фабрика `fastify` подменяется, как в `modules/route-coverage.test.ts`.
vi.mock('fastify', async (importOriginal) => {
  const actual = await importOriginal<typeof FastifyModule>();
  const { recordRoutes } = await import('../../test/routes.js');
  const create = (options?: FastifyServerOptions) => recordRoutes(actual.fastify(options));
  const wrapped = Object.assign(create, actual.fastify);

  return { ...actual, default: wrapped, fastify: wrapped };
});

const PUBLIC_PREFIX = '/api/public/';
const GUEST_ROUTE = 'GET /api/public/wishlist';
const GUEST_URL = '/api/public/wishlist';
const LIMIT = 60;
const IP = '203.0.113.170';
const DAY_MS = 86_400_000;

function isPublic({ url }: ListedRoute): boolean {
  return url.startsWith(PUBLIC_PREFIX);
}

function handlersOf(route: ListedRoute): unknown[] {
  const { preHandler } = route;
  if (preHandler === undefined) return [];
  return Array.isArray(preHandler) ? preHandler : [preHandler];
}

// Путь с подставленными параметрами: значение параметра для проверки лимита не важно.
function concreteUrl(url: string): string {
  return url.replace(/:[A-Za-z0-9_]+(\([^)]*\))?/g, '00000000-0000-4000-8000-000000000000');
}

describe('F5 T041 /api/public/*: session skip и общий обработчик лимита (R-5, R-13, S-13)', () => {
  let ctx: TestApp;
  let routes: ListedRoute[];

  beforeAll(async () => {
    ctx = await createTestApp();
    routes = await listRoutes(ctx.app);
  });

  afterAll(async () => {
    await ctx.close();
  });

  function publicRoutes(): ListedRoute[] {
    return routes.filter(isPublic);
  }

  it('F5 T041: перечень содержит G-1 GET /api/public/wishlist; HEAD у G-1 нет (R-13)', () => {
    const keys = publicRoutes().map(routeKey);

    expect(keys).toContain(GUEST_ROUTE);
    expect(keys).not.toContain('HEAD /api/public/wishlist');
  });

  it('F5 T041 R-5, FR-025: каждый роут /api/public/* — config.session === "skip"', () => {
    const listed = publicRoutes();
    expect(listed.length).toBeGreaterThan(0);

    for (const route of listed) {
      expect(
        (route.config as { session?: unknown } | undefined)?.session,
        `${routeKey(route)}: config.session`,
      ).toBe('skip');
    }
  });

  it('F5 T041 R-13, S-13: каждый роут /api/public/* — общий обработчик лимита в preHandler, без своего config.rateLimit', () => {
    const listed = publicRoutes();
    expect(listed.length).toBeGreaterThan(0);

    // Свой `config.rateLimit` создаёт роуту отдельное хранилище счётчиков (R-13).
    for (const route of listed) {
      expect(
        (route.config as { rateLimit?: unknown } | undefined)?.rateLimit,
        `${routeKey(route)}: свой config.rateLimit`,
      ).toBeUndefined();
    }

    const [first, ...rest] = listed.map(handlersOf);
    const shared = (first ?? []).filter((handler) =>
      rest.every((handlers) => handlers.includes(handler)),
    );
    expect(
      shared.length,
      'общий обработчик в preHandler всех роутов /api/public/*',
    ).toBeGreaterThan(0);
    for (const handler of shared) expect(typeof handler).toBe('function');
  });

  describe('один счётчик на все /api/public/* (R-13)', () => {
    let limited: TestApp;

    beforeEach(async () => {
      limited = await createTestApp();
      await resetDb(limited.db);
    });

    afterEach(async () => {
      await resetDb(limited.db);
      await limited.close();
    });

    it(
      'F5 T041 R-13, S-13: после 60 запросов G-1 с адреса каждый роут /api/public/* с того же адреса → 429',
      { timeout: 30_000 },
      async () => {
        const listed = (await listRoutes(limited.app)).filter(isPublic);
        expect(listed.map(routeKey)).toContain(GUEST_ROUTE);

        for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
          const response = await limited.app.inject({
            method: 'GET',
            url: GUEST_URL,
            remoteAddress: IP,
          });
          expect(response.statusCode, `запрос № ${attempt}`).not.toBe(429);
        }

        for (const route of listed) {
          const request: InjectOptions = {
            method: route.method,
            url: concreteUrl(route.url),
            headers: { origin: limited.config.appUrl },
            remoteAddress: IP,
          };
          expect((await limited.app.inject(request)).statusCode, routeKey(route)).toBe(429);
        }
      },
    );
  });

  describe('G-1 с cookie сессии (FR-025, R-5)', () => {
    beforeEach(async () => {
      await resetDb(ctx.db);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('F5 T041 FR-025: G-1 с действующей cookie, сессия к продлению — 200, Set-Cookie нет, срок сессии в БД не изменился; E-2 с той же cookie продлевает (контроль)', async () => {
      const { family, admin } = await createFamily(ctx);
      const list = await createWishlist(ctx, { family, profileId: admin.profileId });
      const link = await createShareLink(ctx, { family, wishlistId: list.id });
      const cookie = await sessionCookie(ctx, admin);
      const [initial] = await ctx.db.select().from(session).where(eq(session.userId, admin.userId));
      expect(initial).toBeDefined();

      // Через 2 дня сессия подлежит продлению при обращении (F1 R-8).
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * DAY_MS });

      const response = await ctx.app.inject({
        method: 'GET',
        url: GUEST_URL,
        headers: { authorization: `Bearer ${link.token}`, cookie },
        remoteAddress: IP,
      });
      const [after] = await ctx.db.select().from(session).where(eq(session.userId, admin.userId));

      expect(response.statusCode).toBe(200);
      expect(setCookies(response)).toEqual([]);
      expect(after?.expiresAt.getTime()).toBe(initial?.expiresAt.getTime());

      // Контроль: та же cookie на сессионном роуте продлевает сессию.
      const me = await ctx.app.inject({ method: 'GET', url: '/api/me', headers: { cookie } });
      const [renewed] = await ctx.db.select().from(session).where(eq(session.userId, admin.userId));
      expect(me.statusCode).toBe(200);
      expect(setCookies(me).some((line) => line.includes('session_token='))).toBe(true);
      expect(renewed?.expiresAt.getTime()).toBeGreaterThan(initial?.expiresAt.getTime() ?? 0);
    });
  });
});
