import type { FastifyServerOptions } from 'fastify';
import type * as FastifyModule from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createFamily,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import {
  addWishes,
  closeTo,
  deleteWish,
  deleteWishlist,
  excludeWish,
  expectStatus,
  type FeedRequestOptions,
  feedRows,
  longAgo,
  markViewed,
  openTo,
  requestFeed,
  updateWish,
} from '../../test/feed-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { listRoutes, routeKey } from '../../test/routes.js';

// F14 T048, T103-7, T103-14 · лимит 60 запросов в минуту на пользователя у W-4, W-5, L-7, L-8, FD-1 (T048) и
// L-12, L-13, FD-3, L-5 (T103-7, T103-14: решения пользователя 2026-12-25, RK-5, RK-7, QR-1). Источник:
// specs/009-updates-feed/tasks.md T048, T103-7, T103-14; spec.md US2 (сценарий 14), FR-044; contracts/api.md, «Общие
// правила», «Порядок отказов»; research.md R-13; docs/nfr.md, N-SEC-07. Минута — часы процесса
// (`vi`), без ожидания. `401` → `403 FORBIDDEN` → `404` проверяют `forbidden.test.ts` роутов.
// Данные вымышленные (C14).

// Запись роутов для проверки конфигурации лимита — как в `reminders/hide-limit.test.ts`.
vi.mock('fastify', async (importOriginal) => {
  const actual = await importOriginal<typeof FastifyModule>();
  const { recordRoutes } = await import('../../test/routes.js');
  const create = (options?: FastifyServerOptions) => recordRoutes(actual.fastify(options));
  const wrapped = Object.assign(create, actual.fastify);

  return { ...actual, default: wrapped, fastify: wrapped };
});

const LIMIT = 60;
const MINUTE_MS = 60_000;
// Хранилище счётчиков, как у RM-2 F15 (R-13).
const STORE_SIZE_MIN = 100_000;
const IP = '203.0.113.160';
const OTHER_IP = '203.0.113.161';
const FOREIGN_ORIGIN = 'https://evil.example.com';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
// Отметка раньше любой другой: повтор FD-3 её не меняет.
const OLD_AS_OF = '2026-01-01T00:00:00.000Z';

// Профиль с вишлистом, открытым получателю, и желаниями: у каждого изменения — своё.
type Pool = {
  cookie: string;
  list: TestWishlist;
  toUpdate: TestWish;
  toDelete: TestWish;
  toExclude: TestWish;
  toAdd: TestWish;
  // Вишлист без желаний: L-12 и L-13 не меняют получателей записей о желаниях.
  accessList: TestWishlist;
  // Вишлист без желаний, который удаляет L-5.
  dropList: TestWishlist;
  // Доступ к `accessList` есть у `keptId` и `toCloseId`, у `toOpenId` — нет.
  keptId: string;
  toCloseId: string;
  toOpenId: string;
};

type Limited = {
  key: string;
  // Запрос, который меняет данные (FD-1 — читает), и статус его успеха.
  change: (pool: Pool, options?: FeedRequestOptions) => Promise<TestResponse>;
  status: number;
  // Запрос, который расходует лимит и ничего не меняет, и его статус.
  spend: (pool: Pool, options?: FeedRequestOptions) => Promise<TestResponse>;
  spendStatus: number;
  // Новых строк `feed_entry` после `change`.
  rows: number;
  // Запрос с `400` по телу или query; у W-5, L-5, L-8 и L-13 их нет.
  invalid?: (pool: Pool, options?: FeedRequestOptions) => Promise<TestResponse>;
  // Запрос с неверным параметром пути; у FD-1 и FD-3 параметров нет.
  badPath?: (pool: Pool, options?: FeedRequestOptions) => Promise<TestResponse>;
};

describe(
  'F14 T048, T103-7, T103-14: 60 запросов в минуту на пользователя (US2.14, FR-044, N-SEC-07)',
  { timeout: 30_000 },
  () => {
    let ctx: TestApp;

    // Счётчики лимита живут в экземпляре приложения: у каждого теста — своё приложение.
    beforeEach(async () => {
      ctx = await createTestApp();
      await resetDb(ctx.db);
    });

    afterEach(async () => {
      vi.useRealTimers();
      await resetDb(ctx.db);
      await ctx.close();
    });

    const LIMITED: Record<string, Limited> = {
      'W-4': {
        key: 'PUT /api/wishes/:wishId',
        change: (p, o) => updateWish(ctx, p.cookie, p.toUpdate, { price: '20' }, o),
        status: 200,
        rows: 1,
        spend: (p, o) => updateWish(ctx, p.cookie, p.toUpdate, {}, o),
        spendStatus: 200,
        invalid: (p, o) => updateWish(ctx, p.cookie, p.toUpdate, { title: '' }, o),
        badPath: (p, o) => updateWish(ctx, p.cookie, { ...p.toUpdate, id: 'not-a-uuid' }, {}, o),
      },
      'W-5': {
        key: 'DELETE /api/wishes/:wishId',
        change: (p, o) => deleteWish(ctx, p.cookie, p.toDelete.id, o),
        status: 204,
        rows: 1,
        spend: (p, o) => deleteWish(ctx, p.cookie, UNKNOWN_ID, o),
        spendStatus: 404,
        badPath: (p, o) => deleteWish(ctx, p.cookie, 'not-a-uuid', o),
      },
      'L-7': {
        key: 'POST /api/wishlists/:wishlistId/wishes',
        change: (p, o) => addWishes(ctx, p.cookie, p.list.id, [p.toAdd.id], o),
        status: 204,
        rows: 1,
        // Желание уже в вишлисте.
        spend: (p, o) => addWishes(ctx, p.cookie, p.list.id, [p.toUpdate.id], o),
        spendStatus: 204,
        invalid: (p, o) => addWishes(ctx, p.cookie, p.list.id, [], o),
        badPath: (p, o) => addWishes(ctx, p.cookie, 'not-a-uuid', [p.toAdd.id], o),
      },
      'L-8': {
        key: 'DELETE /api/wishlists/:wishlistId/wishes/:wishId',
        change: (p, o) => excludeWish(ctx, p.cookie, p.list.id, p.toExclude.id, o),
        status: 204,
        rows: 1,
        spend: (p, o) => excludeWish(ctx, p.cookie, p.list.id, UNKNOWN_ID, o),
        spendStatus: 404,
        badPath: (p, o) => excludeWish(ctx, p.cookie, p.list.id, 'not-a-uuid', o),
      },
      'FD-1': {
        key: 'GET /api/feed',
        change: (p, o) => requestFeed(ctx, p.cookie, undefined, o),
        status: 200,
        rows: 0,
        spend: (p, o) => requestFeed(ctx, p.cookie, undefined, o),
        spendStatus: 200,
        invalid: (p, o) => requestFeed(ctx, p.cookie, 'x', o),
      },
      'L-5': {
        key: 'DELETE /api/wishlists/:wishlistId',
        change: (p, o) => deleteWishlist(ctx, p.cookie, p.dropList.id, o),
        status: 204,
        rows: 0,
        spend: (p, o) => deleteWishlist(ctx, p.cookie, UNKNOWN_ID, o),
        spendStatus: 404,
        badPath: (p, o) => deleteWishlist(ctx, p.cookie, 'not-a-uuid', o),
      },
      'L-12': {
        key: 'POST /api/wishlists/:wishlistId/shares',
        change: (p, o) => openTo(ctx, p.cookie, p.accessList.id, [p.toOpenId], o),
        status: 204,
        rows: 0,
        // Доступ уже открыт.
        spend: (p, o) => openTo(ctx, p.cookie, p.accessList.id, [p.keptId], o),
        spendStatus: 204,
        invalid: (p, o) => openTo(ctx, p.cookie, p.accessList.id, [], o),
        badPath: (p, o) => openTo(ctx, p.cookie, 'not-a-uuid', [p.toOpenId], o),
      },
      'L-13': {
        key: 'DELETE /api/wishlists/:wishlistId/shares/:profileId',
        change: (p, o) => closeTo(ctx, p.cookie, p.accessList.id, p.toCloseId, o),
        status: 204,
        rows: 0,
        spend: (p, o) => closeTo(ctx, p.cookie, p.accessList.id, UNKNOWN_ID, o),
        spendStatus: 404,
        badPath: (p, o) => closeTo(ctx, p.cookie, p.accessList.id, 'not-a-uuid', o),
      },
      'FD-3': {
        key: 'PUT /api/feed/viewed',
        change: (p, o) => markViewed(ctx, p.cookie, { asOf: new Date().toISOString() }, o),
        status: 204,
        rows: 0,
        spend: (p, o) => markViewed(ctx, p.cookie, { asOf: OLD_AS_OF }, o),
        spendStatus: 204,
        invalid: (p, o) => markViewed(ctx, p.cookie, { asOf: 'x' }, o),
      },
    };
    const NAMES = Object.keys(LIMITED);
    const WRITES = NAMES.filter((name) => name !== 'FD-1');
    // FD-3, как и FD-1, `X-Profile-Id` не читает (FR-016).
    const AS_CHILD = WRITES.filter((name) => name !== 'FD-3');
    const WITH_INPUT = NAMES.filter((name) => LIMITED[name]!.invalid);
    const WITH_PATH = NAMES.filter((name) => LIMITED[name]!.badPath);

    async function pool(
      family: TestFamily,
      profileId: string,
      recipients: Pick<Pool, 'keptId' | 'toCloseId' | 'toOpenId'>,
      cookie: string,
    ): Promise<Pool> {
      const list = await createWishlist(ctx, { family, profileId });
      const accessList = await createWishlist(ctx, { family, profileId });
      const dropList = await createWishlist(ctx, { family, profileId });
      const open = (wishlistId: string, recipientId: string) =>
        shareWishlist(ctx, {
          family,
          wishlistId,
          profileId: recipientId,
          createdAt: longAgo(),
        });
      await open(list.id, recipients.keptId);
      await open(accessList.id, recipients.keptId);
      await open(accessList.id, recipients.toCloseId);
      const wish = () => createWish(ctx, { family, profileId, price: '10.00', currency: 'RUB' });
      const wishes = {
        toUpdate: await wish(),
        toDelete: await wish(),
        toExclude: await wish(),
        toAdd: await wish(),
      };
      for (const { id } of [wishes.toUpdate, wishes.toDelete, wishes.toExclude]) {
        await addToWishlist(ctx, { wishlistId: list.id, wishId: id, familyId: family.id });
      }

      return { cookie, list, accessList, dropList, ...recipients, ...wishes };
    }

    // А — управляющий ребёнка, Б — второй участник; вишлисты всех троих открыты получателям.
    async function setup() {
      const { family, admin: recipient } = await createFamily(ctx);
      const owner = await addMember(ctx, family);
      const other = await addMember(ctx, family);
      const child = await createChildProfile(ctx, family, owner);
      const cookie = await sessionCookie(ctx, owner);
      const to = {
        keptId: recipient.profileId,
        toCloseId: (await addMember(ctx, family)).profileId,
        toOpenId: (await addMember(ctx, family)).profileId,
      };

      return {
        own: await pool(family, owner.profileId, to, cookie),
        child: await pool(family, child.profileId, to, cookie),
        childId: child.profileId,
        other: await pool(family, other.profileId, to, await sessionCookie(ctx, other)),
      };
    }

    async function spendTimes(
      count: number,
      { spend, spendStatus }: Limited,
      from: Pool,
      options: FeedRequestOptions = {},
    ): Promise<void> {
      for (let attempt = 1; attempt <= count; attempt += 1) {
        const response = await spend(from, options);
        expect(response.statusCode, `запрос № ${String(attempt)}`).toBe(spendStatus);
      }
    }

    // Сначала статус: при успехе без тела падение показывает его, а не ошибку разбора JSON.
    function expectRateLimited(response: TestResponse): void {
      expect(response.statusCode).toBe(429);
      expectEnvelope(response, 429, 'RATE_LIMITED');
      const retryAfter = Number(response.headers['retry-after']);
      expect(Number.isInteger(retryAfter)).toBe(true);
      expect(retryAfter).toBeGreaterThan(0);
      expect(retryAfter).toBeLessThanOrEqual(60);
    }

    it.each(NAMES)(
      'F14 T048, T103-7, T103-14 US2.14, FR-044, N-SEC-07: %s — 60 запросов не 429; 61-й → 429 с Retry-After, в том числе с другого адреса, данные, доступы, лента и отметка прежние; у другого пользователя успех; через минуту успех',
      async (name) => {
        const s = await setup();
        const route = LIMITED[name]!;
        await spendTimes(LIMIT, route, s.own, { ip: IP });
        const before = await dbSnapshot(ctx.db);

        expectRateLimited(await route.change(s.own, { ip: IP }));
        expectRateLimited(await route.change(s.own, { ip: OTHER_IP }));

        expect(await dbSnapshot(ctx.db)).toEqual(before);
        await expectStatus(route.change(s.other, { ip: IP }), route.status);

        vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + MINUTE_MS });
        const rows = (await feedRows(ctx)).length;
        await expectStatus(route.change(s.own, { ip: IP }), route.status);
        expect((await feedRows(ctx)).length - rows, 'новых строк ленты').toBe(route.rows);
      },
    );

    it.each(NAMES)(
      'F14 T048, T103-7, T103-14 R-13, FR-044: счётчики роутов раздельны — лимит %s исчерпан, остальные роуты проходят',
      async (name) => {
        const { own } = await setup();
        await spendTimes(LIMIT, LIMITED[name]!, own);
        expectRateLimited(await LIMITED[name]!.change(own));

        for (const other of NAMES.filter((item) => item !== name)) {
          const { change, status } = LIMITED[other]!;
          expect((await change(own)).statusCode, other).toBe(status);
        }
      },
    );

    it.each(AS_CHILD)(
      'F14 T048, T103-7, T103-14 FR-044, R-13: %s — действия от имени ребёнка входят в счёт управляющего: 30 своих и 30 от имени ребёнка, 61-й → 429 в обоих профилях',
      async (name) => {
        const s = await setup();
        const route = LIMITED[name]!;
        const asChild = { profileId: s.childId };
        await spendTimes(LIMIT / 2, route, s.own);
        await spendTimes(LIMIT / 2, route, s.child, asChild);
        const before = await dbSnapshot(ctx.db);

        expectRateLimited(await route.change(s.child, asChild));
        expectRateLimited(await route.change(s.own));

        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    it.each(WRITES)(
      'F14 T048, T103-7, T103-14 contracts «Порядок отказов»: %s — чужой Origin и без Origin → 403 ORIGIN_NOT_ALLOWED: лимит не расходует, при исчерпанном лимите — раньше 400 и 429',
      async (name) => {
        const { own } = await setup();
        const route = LIMITED[name]!;
        for (const origin of [FOREIGN_ORIGIN, null]) {
          expectEnvelope(await route.change(own, { origin }), 403, 'ORIGIN_NOT_ALLOWED');
        }
        await spendTimes(LIMIT, route, own);
        expectRateLimited(await route.change(own));

        for (const origin of [FOREIGN_ORIGIN, null]) {
          expectEnvelope(
            await (route.invalid ?? route.change)(own, { origin }),
            403,
            'ORIGIN_NOT_ALLOWED',
          );
        }
      },
    );

    it.each(WITH_PATH)(
      'F14 T048, T103-7, T103-14 contracts «Порядок отказов»: %s — до лимита неверный путь → 404; при исчерпанном лимите → 429, как и чужой X-Profile-Id',
      async (name) => {
        const { own } = await setup();
        const route = LIMITED[name]!;
        expectEnvelope(await route.badPath!(own), 404, 'NOT_FOUND');
        // Ответ `404` лимит расходует: остаётся 59.
        await spendTimes(LIMIT - 1, route, own);

        expectRateLimited(await route.badPath!(own));
        expectRateLimited(await route.change(own, { profileId: UNKNOWN_ID }));
      },
    );

    it.each(WITH_INPUT)(
      'F14 T048, T103-7, T103-14 R-13, contracts «Порядок отказов»: %s — 400 лимит не расходует: после пяти 400 проходят 60 запросов, 61-й → 429; неверный ввод и тогда → 400',
      async (name) => {
        const { own } = await setup();
        const route = LIMITED[name]!;
        for (let attempt = 0; attempt < 5; attempt += 1) {
          expectEnvelope(await route.invalid!(own), 400, 'VALIDATION_ERROR');
        }
        await spendTimes(LIMIT, route, own);

        expectRateLimited(await route.change(own));
        expectEnvelope(await route.invalid!(own), 400, 'VALIDATION_ERROR');
      },
    );

    it.each(NAMES)(
      'F14 T048, T103-7, T103-14 contracts «Порядок отказов»: %s без сессии — 60 запросов с одного адреса → 401, 61-й → 429, раньше 401; с другого адреса → 401',
      async (name) => {
        const { own } = await setup();
        const route = LIMITED[name]!;
        const nobody = { ...own, cookie: '' };
        for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
          const response = await route.change(nobody, { ip: IP });
          expect(response.statusCode, `запрос № ${String(attempt)}`).toBe(401);
        }

        expectRateLimited(await route.change(nobody, { ip: IP }));
        expectEnvelope(await route.change(nobody, { ip: OTHER_IP }), 401, 'UNAUTHENTICATED');
        // Счётчик адреса пользователя с сессией не задевает.
        await expectStatus(route.change(own, { ip: IP }), route.status);
      },
    );

    // Fastify создаёт `HEAD` к каждому `GET` отдельным роутом: у него был бы свой счётчик лимита.
    it.each([
      ['T055-3', '/api/feed'],
      ['T059', '/api/feed/count'],
    ])(
      'F14 %s SR-4, R-13, FR-044: HEAD %s с сессией → 404, роут не зарегистрирован; счётчик FD-1 не расходуется',
      async (_task, url) => {
        const { own } = await setup();
        const headers = { cookie: own.cookie };

        const response = await ctx.app.inject({ method: 'HEAD', url, headers });

        expect(response.statusCode).toBe(404);
        const keys = (await listRoutes(ctx.app)).map(routeKey);
        expect(keys).toContain(`GET ${url}`);
        expect(keys).not.toContain(`HEAD ${url}`);
        const first = await expectStatus(requestFeed(ctx, own.cookie), 200);
        expect(first.headers['x-ratelimit-remaining']).toBe(String(LIMIT - 1));
      },
    );

    it('F14 T048, T103-7, T103-14 R-13, N-SEC-07: у девяти роутов — max 60 и хранилище ≥ 100 000; у FD-2 и новых роутов ленты лимита нет', async () => {
      const routes = (await listRoutes(ctx.app)).filter(({ method }) => method !== 'HEAD');
      const limitOf = (config: unknown) =>
        (config as { rateLimit?: { max?: unknown; cache?: unknown } } | undefined)?.rateLimit;
      const find = (key: string) => {
        const route = routes.find((item) => routeKey(item) === key);
        expect(route, `роут ${key} зарегистрирован`).toBeDefined();
        return route!;
      };

      const limited = new Set(Object.values(LIMITED).map(({ key }) => key));
      const free = routes.filter(
        (route) => route.url.startsWith('/api/feed/') && !limited.has(routeKey(route)),
      );
      expect(free.map(routeKey)).toContain('GET /api/feed/count');
      for (const route of free) {
        expect(limitOf(route.config), routeKey(route)).toBeUndefined();
        expect(route.preHandler, routeKey(route)).toBeUndefined();
      }
      for (const { key } of Object.values(LIMITED)) {
        const limit = limitOf(find(key).config);
        expect(limit?.max, key).toBe(LIMIT);
        expect(Number(limit?.cache), key).toBeGreaterThanOrEqual(STORE_SIZE_MIN);
      }
    });
  },
);
