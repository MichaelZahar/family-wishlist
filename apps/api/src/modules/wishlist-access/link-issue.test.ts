import { shareLinkCreatedSchema, type WishlistsResponse } from '@family-wishlist/shared';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { FastifyServerOptions } from 'fastify';
import type * as FastifyModule from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { shareLink } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createShareLink,
  createTwoFamilies,
  createWishlist,
  invitationTokenHash,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import {
  CHILD_ISOLATION_ACTORS,
  createChildIsolationFixture,
  expectChildIsolated,
  expectSiblingIsolated,
  injectAsManager,
} from '../../test/child-isolation.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';
import { listRoutes, routeKey } from '../../test/routes.js';
import { pauseTransaction, type TxGate } from '../../test/tx-gate.js';

// F5 T037, L-14 POST /api/wishlists/:wishlistId/link. Источник: specs/006-wishlist-access/tasks.md
// T037; spec.md US3 (сценарии 1, 2), US2 (сценарии 3, 7, 8), Edge Cases («Одновременные выпуски»),
// FR-016, FR-017, FR-019, FR-020, FR-037…FR-039, FR-041; contracts/api.md L-14, «Уточнения»,
// «Гостевой просмотр», «Изоляция»; research.md R-3, R-4, R-9, R-13 (S-8, N-1, N-2), S-2;
// data-model.md I-3, I-4; D-21; docs/nfr.md, раздел 2; N-SEC-02, N-SEC-13. `assertCan` настоящий;
// отказ `assertCan` — `forbidden.test.ts`. Проверка D-21 через G-1 падает до T048.
// Токены — случайные значения API и фабрик, не настоящие (C14).

// Запись роутов для проверки конфигурации лимита (N-1): фабрика `fastify` подменяется так же, как
// в `modules/route-coverage.test.ts`; остальное поведение — настоящее.
vi.mock('fastify', async (importOriginal) => {
  const actual = await importOriginal<typeof FastifyModule>();
  const { recordRoutes } = await import('../../test/routes.js');
  const create = (options?: FastifyServerOptions) => recordRoutes(actual.fastify(options));
  const wrapped = Object.assign(create, actual.fastify);

  return { ...actual, default: wrapped, fastify: wrapped };
});

const FOREIGN_ORIGIN = 'https://evil.example.com';
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const GUEST_URL = '/api/public/wishlist';
const LINK_ROUTE = 'POST /api/wishlists/:wishlistId/link';
const LIMIT = 30;
const IP = '203.0.113.140';
// Размер хранилища счётчиков, как `SIGN_IN_STORE_SIZE` F1 (R-13, N-1).
const STORE_SIZE_MIN = 100_000;

type SendOptions = { cookie?: string; origin?: string | null; ip?: string; payload?: unknown };

type Setup = {
  family: TestFamily;
  admin: TestUser;
  owner: TestUser;
  recipient: TestUser;
  outsider: TestUser;
  wishlistId: string;
  ownerCookie: string;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sendLink(ctx: TestApp, wishlistId: string, options: SendOptions = {}) {
  const headers: Record<string, string> = {};
  const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

  if (origin !== null) headers.origin = origin;
  if (options.cookie) headers.cookie = options.cookie;

  return ctx.app.inject({
    method: 'POST',
    url: `/api/wishlists/${wishlistId}/link`,
    headers,
    remoteAddress: options.ip ?? IP,
    ...(options.payload === undefined ? {} : { payload: options.payload as object }),
  });
}

// Токен из `url` ответа: `${APP_URL}/s#<43 символа base64url>` (R-4).
function tokenOf(ctx: TestApp, response: TestResponse): string {
  const { url } = response.json<{ url: string }>();
  const match = new RegExp(`^${escapeRegExp(ctx.config.appUrl)}/s#([A-Za-z0-9_-]{43})$`).exec(url);

  expect(match, 'url ответа L-14 — APP_URL/s#<43 символа base64url>').not.toBeNull();
  return match?.[1] ?? '';
}

function guestView(ctx: TestApp, token: string) {
  return ctx.app.inject({
    method: 'GET',
    url: GUEST_URL,
    headers: { authorization: `Bearer ${token}` },
    remoteAddress: IP,
  });
}

async function linkRows(ctx: TestApp, wishlistId: string) {
  return ctx.db
    .select()
    .from(shareLink)
    .where(eq(shareLink.wishlistId, wishlistId))
    .orderBy(asc(shareLink.createdAt), asc(shareLink.id));
}

async function activeRows(ctx: TestApp, wishlistId: string) {
  return ctx.db
    .select()
    .from(shareLink)
    .where(and(eq(shareLink.wishlistId, wishlistId), isNull(shareLink.revokedAt)));
}

// Владелец — member; в семье ещё admin, получатель вишлиста и member без доступа.
async function setup(ctx: TestApp): Promise<Setup> {
  const { family, admin } = await createFamily(ctx);
  const owner = await addMember(ctx, family);
  const recipient = await addMember(ctx, family);
  const outsider = await addMember(ctx, family);
  const list = await createWishlist(ctx, { family, profileId: owner.profileId });
  await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });

  return {
    family,
    admin,
    owner,
    recipient,
    outsider,
    wishlistId: list.id,
    ownerCookie: await sessionCookie(ctx, owner),
  };
}

function expectCreated(ctx: TestApp, response: TestResponse): string {
  expect(response.statusCode).toBe(201);
  expect(Object.keys(response.json<object>())).toEqual(['url']);
  expect(shareLinkCreatedSchema.safeParse(response.json<unknown>()).success).toBe(true);
  return tokenOf(ctx, response);
}

function expectNotFound(response: TestResponse): void {
  expectEnvelope(response, 404, 'NOT_FOUND');
  expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
}

function expectRateLimited(response: TestResponse): void {
  expectEnvelope(response, 429, 'RATE_LIMITED');
  const retryAfter = Number(response.headers['retry-after']);
  expect(Number.isInteger(retryAfter)).toBe(true);
  // Окно — час: значение больше минуты и не больше часа.
  expect(retryAfter).toBeGreaterThan(60);
  expect(retryAfter).toBeLessThanOrEqual(3600);
}

describe('F5 T037 L-14 POST /api/wishlists/:wishlistId/link', () => {
  let ctx: TestApp;
  let gate: TxGate | undefined;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    gate?.restore();
    gate = undefined;
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  describe('выпуск (FR-016, FR-017, R-4)', () => {
    it('F5 T037 FR-016, R-4, I-4: 201 ShareLinkCreated — ключи ровно url, APP_URL/s#<43 символа base64url>; строка share_link с token_hash = SHA-256 hex токена; токена в БД нет; Cache-Control: no-store', async () => {
      const { family, wishlistId, ownerCookie } = await setup(ctx);

      const response = await sendLink(ctx, wishlistId, { cookie: ownerCookie });
      const token = expectCreated(ctx, response);

      expect(response.headers['cache-control']).toBe('no-store');
      const rows = await linkRows(ctx, wishlistId);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        wishlistId,
        familyId: family.id,
        tokenHash: invitationTokenHash(token),
        revokedAt: null,
      });
      expect(rows[0]?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(await dbSnapshot(ctx.db)).includes(token), 'токен в БД').toBe(false);
    });

    it('F5 T037 FR-017, FR-019, D-21, I-3: второй L-14 — прежняя ссылка отозвана (revoked_at ≥ created_at), новая активна, активная одна; токены разные', async () => {
      const { wishlistId, ownerCookie } = await setup(ctx);

      const first = expectCreated(ctx, await sendLink(ctx, wishlistId, { cookie: ownerCookie }));
      const second = expectCreated(ctx, await sendLink(ctx, wishlistId, { cookie: ownerCookie }));

      expect(second).not.toBe(first);
      const rows = await linkRows(ctx, wishlistId);
      expect(rows).toHaveLength(2);
      const byHash = new Map(rows.map((row) => [row.tokenHash, row]));
      const old = byHash.get(invitationTokenHash(first));
      const fresh = byHash.get(invitationTokenHash(second));

      expect(old?.revokedAt).toBeInstanceOf(Date);
      expect(old?.revokedAt?.getTime()).toBeGreaterThanOrEqual(old?.createdAt.getTime() ?? 0);
      expect(fresh?.revokedAt).toBeNull();
      expect(await activeRows(ctx, wishlistId)).toHaveLength(1);
    });

    it('F5 T037 R-4: прежняя ссылка, созданная фабрикой, отзывается выпуском новой', async () => {
      const { family, wishlistId, ownerCookie } = await setup(ctx);
      const previous = await createShareLink(ctx, { family, wishlistId });

      expectCreated(ctx, await sendLink(ctx, wishlistId, { cookie: ownerCookie }));

      const [old] = await ctx.db.select().from(shareLink).where(eq(shareLink.id, previous.id));
      expect(old?.revokedAt).toBeInstanceOf(Date);
      expect(await activeRows(ctx, wishlistId)).toHaveLength(1);
    });

    it('F5 T037 FR-007, R-10: isOpen в L-1 — false до выпуска, true после', async () => {
      const { family, owner, ownerCookie } = await setup(ctx);
      const closed = await createWishlist(ctx, { family, profileId: owner.profileId });
      const isOpen = async () => {
        const response = await ctx.app.inject({
          method: 'GET',
          url: '/api/wishlists',
          headers: { cookie: ownerCookie },
        });
        expect(response.statusCode).toBe(200);
        return response.json<WishlistsResponse>().wishlists.find((item) => item.id === closed.id)
          ?.isOpen;
      };

      expect(await isOpen()).toBe(false);
      expectCreated(ctx, await sendLink(ctx, closed.id, { cookie: ownerCookie }));
      expect(await isOpen()).toBe(true);
    });

    it('F5 T037 contracts «Общие правила»: тело запроса игнорируется — wishlistId, familyId, token, url из тела не меняют выпуск', async () => {
      const { wishlistId, ownerCookie } = await setup(ctx);
      const { a, b } = await createTwoFamilies(ctx);
      const foreign = await createWishlist(ctx, { family: b.family, profileId: b.admin.profileId });
      const forged = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';

      const response = await sendLink(ctx, wishlistId, {
        cookie: ownerCookie,
        payload: {
          wishlistId: foreign.id,
          familyId: b.family.id,
          ownerProfileId: a.admin.profileId,
          token: forged,
          url: 'https://evil.example.com/s#x',
        },
      });
      const token = expectCreated(ctx, response);

      expect(token).not.toBe(forged);
      expect(await activeRows(ctx, wishlistId)).toHaveLength(1);
      expect(await linkRows(ctx, foreign.id)).toEqual([]);
    });
  });

  describe('одновременные выпуски (D-21, I-3, S-2)', () => {
    it(
      'F5 T037 D-21, Edge Cases: 10 одновременных L-14 — каждый 201, активная строка одна, G-1 даёт 200 ровно для токена одного ответа, остальные девять → 404',
      { timeout: 30_000 },
      async () => {
        const { wishlistId, ownerCookie } = await setup(ctx);

        const responses = await Promise.all(
          Array.from({ length: 10 }, () => sendLink(ctx, wishlistId, { cookie: ownerCookie })),
        );
        const tokens = responses.map((response) => expectCreated(ctx, response));

        expect(new Set(tokens).size).toBe(10);
        const rows = await linkRows(ctx, wishlistId);
        expect(rows).toHaveLength(10);
        const active = await activeRows(ctx, wishlistId);
        expect(active).toHaveLength(1);
        for (const row of rows) {
          if (row.revokedAt) {
            expect(row.revokedAt.getTime()).toBeGreaterThanOrEqual(row.createdAt.getTime());
          }
        }

        const statuses = [];
        for (const token of tokens) statuses.push((await guestView(ctx, token)).statusCode);
        expect(statuses.filter((status) => status === 200)).toHaveLength(1);
        expect(statuses.filter((status) => status === 404)).toHaveLength(9);
        const working = tokens[statuses.indexOf(200)] ?? '';
        expect(active[0]?.tokenHash).toBe(invitationTokenHash(working));
      },
    );

    it(
      'F5 T037 S-2, R-9: транзакция A начата, L-14 B выпускает ссылку и фиксируется, затем A выполняет шаги L-14 → 201 (не 500 по share_link_revoked_check); revoked_at ссылки B ≥ её created_at; активна ссылка A',
      { timeout: 20_000 },
      async () => {
        const { wishlistId, ownerCookie } = await setup(ctx);
        gate = pauseTransaction(ctx.db, { at: 'first-query', match: /wishlist|share_link/i });

        const pendingA = sendLink(ctx, wishlistId, { cookie: ownerCookie });
        const first = await Promise.race([
          gate.paused.then(() => 'paused' as const),
          pendingA.then(() => 'finished' as const),
        ]);
        expect(first, 'L-14 A не открыл транзакцию BEGIN до запроса к wishlist/share_link').toBe(
          'paused',
        );

        // Время между BEGIN транзакции A и выпуском B: now() A заметно раньше created_at B.
        await new Promise((resolve) => setTimeout(resolve, 50));
        const tokenB = expectCreated(ctx, await sendLink(ctx, wishlistId, { cookie: ownerCookie }));

        gate.release();
        const responseA = await pendingA;
        const tokenA = expectCreated(ctx, responseA);

        const rows = await linkRows(ctx, wishlistId);
        const byHash = new Map(rows.map((row) => [row.tokenHash, row]));
        const linkB = byHash.get(invitationTokenHash(tokenB));
        const linkA = byHash.get(invitationTokenHash(tokenA));

        expect(linkB?.revokedAt).toBeInstanceOf(Date);
        expect(linkB?.revokedAt?.getTime()).toBeGreaterThanOrEqual(linkB?.createdAt.getTime() ?? 0);
        expect(linkA?.revokedAt).toBeNull();
        expect(await activeRows(ctx, wishlistId)).toHaveLength(1);
      },
    );
  });

  describe('только владелец: получатель, член семьи без доступа, admin — 404 (AC-8, FR-014, US2 сценарии 3, 8)', () => {
    it.each(['recipient', 'outsider', 'admin'] as const)(
      'F5 T037 AC-8, FR-014, ✅ Q-64, N-SEC-02: %s выпускает ссылку вишлиста владельца → 404, БД без изменений; владелец → 201',
      async (who) => {
        const users = await setup(ctx);
        const existing = await createShareLink(ctx, {
          family: users.family,
          wishlistId: users.wishlistId,
        });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[who]),
          request: {
            method: 'POST',
            url: `/api/wishlists/${users.wishlistId}/link`,
            headers: { origin: ctx.config.appUrl },
            remoteAddress: IP,
          },
        });

        const [still] = await ctx.db.select().from(shareLink).where(eq(shareLink.id, existing.id));
        expect(still?.revokedAt).toBeNull();
        // Тот же запрос под владельцем проходит: 404 выше — из-за области, а не отсутствия роута.
        expectCreated(ctx, await sendLink(ctx, users.wishlistId, { cookie: users.ownerCookie }));
      },
    );
  });

  describe('изоляция семей (AC-16, US2 сценарий 7, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
      ['member', 'member'],
      ['admin', 'admin'],
    ] as const)(
      'F5 T037 AC-16, N-SEC-02: %s семьи А выпускает ссылку вишлиста %s семьи Б → 404, БД без изменений; владелец → 201',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const owner = b[ownerRole];
        const list = await createWishlist(ctx, { family: b.family, profileId: owner.profileId });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: {
            method: 'POST',
            url: `/api/wishlists/${list.id}/link`,
            headers: { origin: ctx.config.appUrl },
            remoteAddress: IP,
          },
        });

        expect(await linkRows(ctx, list.id)).toEqual([]);
        expectCreated(
          ctx,
          await sendLink(ctx, list.id, { cookie: await sessionCookie(ctx, owner) }),
        );
      },
    );
  });

  describe('единый 404 (FR-038, FR-039, C19)', () => {
    it('F5 T037 FR-038, FR-039: несуществующий UUID и не-UUID → тот же 404, строк нет; свой вишлист → 201', async () => {
      const { wishlistId, ownerCookie } = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const responses = [
        await sendLink(ctx, UNKNOWN_ID, { cookie: ownerCookie }),
        await sendLink(ctx, 'not-a-uuid', { cookie: ownerCookie }),
        await sendLink(ctx, `${UNKNOWN_ID}0`, { cookie: ownerCookie }),
        await sendLink(ctx, encodeURIComponent("' OR 1=1 --"), { cookie: ownerCookie }),
      ];

      for (const response of responses) expectNotFound(response);
      expect(new Set(responses.map((response) => response.body)).size).toBe(1);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectCreated(ctx, await sendLink(ctx, wishlistId, { cookie: ownerCookie }));
    });
  });

  describe('порядок отказов (R-3, C19, FR-041)', () => {
    it.each([
      ['свой вишлист', 'own'],
      ['не в формате UUID', 'not-a-uuid'],
      ['несуществующий UUID', UNKNOWN_ID],
    ])(
      'F5 T037 R-3, C19: без сессии, wishlistId — %s → 401, строк нет; владелец → 201',
      async (_title, key) => {
        const { wishlistId, ownerCookie } = await setup(ctx);

        expectEnvelope(
          await sendLink(ctx, key === 'own' ? wishlistId : key),
          401,
          'UNAUTHENTICATED',
        );
        expect(await linkRows(ctx, wishlistId)).toEqual([]);

        expectCreated(ctx, await sendLink(ctx, wishlistId, { cookie: ownerCookie }));
      },
    );

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ] as const)(
      'F5 T037 FR-041, N-SEC-13: %s → 403 ORIGIN_NOT_ALLOWED, строк нет, активная ссылка не отозвана; с Origin приложения → 201',
      async (_title, origin) => {
        const { family, wishlistId, ownerCookie } = await setup(ctx);
        const existing = await createShareLink(ctx, { family, wishlistId });
        const before = await dbSnapshot(ctx.db);

        expectEnvelope(
          await sendLink(ctx, wishlistId, { cookie: ownerCookie, origin }),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        const [still] = await ctx.db.select().from(shareLink).where(eq(shareLink.id, existing.id));
        expect(still?.revokedAt).toBeNull();

        expectCreated(ctx, await sendLink(ctx, wishlistId, { cookie: ownerCookie }));
      },
    );
  });

  describe('хранилище счётчиков лимита (N-1, R-13)', () => {
    it('F5 T037 N-1, R-13, S-8: config.rateLimit роута L-14 — 30 запросов, cache ≥ 100 000', async () => {
      const routes = await listRoutes(ctx.app);
      const route = routes.find((item) => routeKey(item) === LINK_ROUTE);

      expect(route, `роут ${LINK_ROUTE} зарегистрирован`).toBeDefined();
      const rateLimit = (route?.config as { rateLimit?: { max?: unknown; cache?: unknown } })
        ?.rateLimit;
      expect(rateLimit?.max).toBe(LIMIT);
      expect(typeof rateLimit?.cache).toBe('number');
      expect(rateLimit?.cache as number).toBeGreaterThanOrEqual(STORE_SIZE_MIN);
    });

    it('F5 T037 N-1: проверка конфигурации видит лимиты F1 — у входа хранилище 100 000 (контроль помощника)', async () => {
      // Без контроля пустая запись `config` сделала бы проверку выше бессмысленной.
      const signIn = (await listRoutes(ctx.app)).find(
        (item) => routeKey(item) === 'POST /api/auth/sign-in/email',
      );
      expect(
        (signIn?.config as { rateLimit?: { cache?: unknown } } | undefined)?.rateLimit?.cache,
      ).toBe(STORE_SIZE_MIN);
    });
  });
});

describe('F5 T037 L-14 лимит 30 / час на пользователя (✅ S-8, R-13, docs/nfr.md раздел 2)', () => {
  let ctx: TestApp;

  // Счётчики лимита живут в экземпляре приложения: у каждого теста — своё приложение.
  beforeEach(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);
  });

  afterEach(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  async function issueTimes(wishlistId: string, cookie: string, times: number) {
    const tokens: string[] = [];
    for (let attempt = 1; attempt <= times; attempt += 1) {
      const response = await sendLink(ctx, wishlistId, { cookie });
      expect(response.statusCode, `выпуск № ${attempt}`).toBe(201);
      tokens.push(tokenOf(ctx, response));
    }
    return tokens;
  }

  it(
    'F5 T037 S-8, R-13: 30 выпусков → 201; 31-й → 429 RATE_LIMITED с Retry-After; новых строк нет, активная ссылка не отозвана',
    { timeout: 30_000 },
    async () => {
      const { wishlistId, ownerCookie } = await setup(ctx);

      const tokens = await issueTimes(wishlistId, ownerCookie, LIMIT);
      const before = await dbSnapshot(ctx.db);

      expectRateLimited(await sendLink(ctx, wishlistId, { cookie: ownerCookie }));

      expect(await dbSnapshot(ctx.db)).toEqual(before);
      const active = await activeRows(ctx, wishlistId);
      expect(active).toHaveLength(1);
      expect(active[0]?.tokenHash).toBe(invitationTokenHash(tokens.at(-1) ?? ''));
    },
  );

  it(
    'F5 T037 R-13: ключ — пользователь: другой пользователь — свой счётчик; тот же пользователь с другого адреса — 429',
    { timeout: 30_000 },
    async () => {
      const { family, wishlistId, ownerCookie } = await setup(ctx);
      const other = await addMember(ctx, family);
      const otherList = await createWishlist(ctx, { family, profileId: other.profileId });

      await issueTimes(wishlistId, ownerCookie, LIMIT);
      expectRateLimited(await sendLink(ctx, wishlistId, { cookie: ownerCookie }));
      expectRateLimited(
        await sendLink(ctx, wishlistId, { cookie: ownerCookie, ip: '203.0.113.141' }),
      );

      expectCreated(
        ctx,
        await sendLink(ctx, otherList.id, { cookie: await sessionCookie(ctx, other) }),
      );
    },
  );

  it(
    'F5 T037 R-3, R-13 (порядок как у W-6 F3): при исчерпанном лимите без Origin и с чужим Origin → 403 ORIGIN_NOT_ALLOWED; неразборный JSON → 400 (N-2), не 429',
    { timeout: 30_000 },
    async () => {
      const { wishlistId, ownerCookie } = await setup(ctx);

      await issueTimes(wishlistId, ownerCookie, LIMIT);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(
        await sendLink(ctx, wishlistId, { cookie: ownerCookie, origin: null }),
        403,
        'ORIGIN_NOT_ALLOWED',
      );
      expectEnvelope(
        await sendLink(ctx, wishlistId, { cookie: ownerCookie, origin: FOREIGN_ORIGIN }),
        403,
        'ORIGIN_NOT_ALLOWED',
      );
      const malformed = await ctx.app.inject({
        method: 'POST',
        url: `/api/wishlists/${wishlistId}/link`,
        headers: {
          cookie: ownerCookie,
          origin: ctx.config.appUrl,
          'content-type': 'application/json',
        },
        remoteAddress: IP,
        payload: '{"title":',
      });
      expectEnvelope(malformed, 400, 'VALIDATION_ERROR');

      expectRateLimited(await sendLink(ctx, wishlistId, { cookie: ownerCookie }));
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    },
  );

  it('F5 T037 R-3, R-13: без сессии ключ — адрес клиента: 30 запросов → 401, 31-й с того же адреса → 429 (до 401); другой адрес → 401', async () => {
    const { wishlistId } = await setup(ctx);

    for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
      expectEnvelope(await sendLink(ctx, wishlistId, { ip: IP }), 401, 'UNAUTHENTICATED');
    }

    expectRateLimited(await sendLink(ctx, wishlistId, { ip: IP }));
    expectEnvelope(
      await sendLink(ctx, wishlistId, { ip: '203.0.113.142' }),
      401,
      'UNAUTHENTICATED',
    );
    expect(await linkRows(ctx, wishlistId)).toEqual([]);
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Доступ к вишлисту», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 L-14 POST /api/wishlists/:wishlistId/link: данные детского профиля (FR-032, SC-003, AC-7)', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it.each(CHILD_ISOLATION_ACTORS)(
    'F8 T036 AC-7, FR-032, permissions.md «Доступ к вишлисту» «%s» ❌: L-14, вишлист ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 201',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await createWishlist(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        title: `Вишлист Р`,
      });
      const request = {
        method: 'POST' as const,
        url: `/api/wishlists/${data.id}/link`,
        headers: { origin: ctx.config.appUrl },
      };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(201);
    },
  );

  it('F8 T036 S-2, FR-033: L-14, управляющий Р и Р2 — вишлист Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 201', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await createWishlist(ctx, {
      family: fixture.family,
      profileId: fixture.sibling.profileId,
      title: `Вишлист Р2`,
    });
    const request = {
      method: 'POST' as const,
      url: `/api/wishlists/${data.id}/link`,
      headers: { origin: ctx.config.appUrl },
    };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(201);
  });
});
