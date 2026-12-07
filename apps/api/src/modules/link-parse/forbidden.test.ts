import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import type { ResolveHost } from '../../outbound/safe-fetch.js';
import { AppError } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { addMember, createFamily, resetDb, sessionCookie } from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { type LinkPages, startLinkPages } from '../../test/link-pages.js';

// F3 T035, C19: отказ `assertCan` на W-6 (specs/004-link-parsing/contracts/api.md, W-6
// «Уточнения»: «ответ FORBIDDEN проверяется тестом с подменой assertCan»; research.md R-2;
// F2 R-18). В F3 обе роли имеют `wishPool.edit`: отказ получить можно только подменой. Мок
// действует на файл целиком, поэтому тест лежит отдельно. Отказ `assertCan` ДОЛЖЕН наступать до
// DNS-запроса и запроса к странице.
//
// Сети нет: страницы — `link-pages` на 127.0.0.1, DNS — подменённый `resolveHost`.
// Данные вымышленные (C14).

vi.mock('../../authz/policy.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Policy>()),
  assertCan: vi.fn(),
}));

const actual = await vi.importActual<typeof Policy>('../../authz/policy.js');
const assertCan = vi.mocked(policy.assertCan);

const HOST = 'www.shop.test';
const resolveHost = vi.fn<ResolveHost>(() => Promise.resolve(['127.0.0.1']));

function denyAll(): void {
  assertCan.mockImplementation(() => {
    throw new AppError('FORBIDDEN');
  });
}

describe('F3 T035 C19 W-6: отказ assertCan → 403 FORBIDDEN до разбора', () => {
  let ctx: TestApp;
  let pages: LinkPages;

  beforeAll(async () => {
    pages = await startLinkPages();
    ctx = await createTestApp({}, { config: { linkParseAllowLoopback: true }, resolveHost });
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    pages.reset();
    resolveHost.mockClear();
    // По умолчанию — настоящая проверка прав; отказ включает тест.
    assertCan.mockImplementation(actual.assertCan);
  });

  afterEach(() => {
    assertCan.mockReset();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
    await pages.close();
  });

  function parse(cookie: string) {
    return ctx.app.inject({
      method: 'POST',
      url: '/api/wishes/parse',
      headers: { cookie, origin: ctx.config.appUrl },
      payload: { url: pages.url('/full', HOST) },
    });
  }

  async function setup() {
    const { family, admin } = await createFamily(ctx);
    const member = await addMember(ctx, family);
    return { admin, member };
  }

  it('F3 T035 контроль: с настоящим assertCan → 200 success, assertCan вызван с wishPool.edit', async () => {
    const { member } = await setup();

    const response = await parse(await sessionCookie(ctx, member));

    expect(response.statusCode).toBe(200);
    expect(response.json<{ status: string }>().status).toBe('success');
    expect(assertCan).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'member' }),
      'wishPool.edit',
    );
    expect(pages.count('/full')).toBe(1);
  });

  it.each(['admin', 'member'] as const)(
    'F3 T035 C19, R-2: assertCan отказывает (%s) → 403 FORBIDDEN, DNS и запроса к странице нет, БД без изменений',
    async (role) => {
      const users = await setup();
      const cookie = await sessionCookie(ctx, users[role]);
      const before = await dbSnapshot(ctx.db);
      denyAll();

      const response = await parse(cookie);

      expectEnvelope(response, 403, 'FORBIDDEN');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
      });
      expect(assertCan).toHaveBeenCalledWith(expect.objectContaining({ role }), 'wishPool.edit');
      expect(resolveHost).not.toHaveBeenCalled();
      expect(pages.requests).toHaveLength(0);
      expect(pages.connections).toBe(0);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    },
  );
});

describe('F3 T053 R53-5, R-3: ответы 403 FORBIDDEN увеличивают счётчик лимита W-6', () => {
  const LIMIT = 30;
  let ctx: TestApp;
  let pages: LinkPages;

  // Счётчики лимита живут в экземпляре приложения: у теста — своё приложение.
  beforeAll(async () => {
    pages = await startLinkPages();
    ctx = await createTestApp({}, { config: { linkParseAllowLoopback: true }, resolveHost });
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    pages.reset();
    resolveHost.mockClear();
  });

  afterEach(() => {
    assertCan.mockReset();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
    await pages.close();
  });

  function parse(cookie: string) {
    return ctx.app.inject({
      method: 'POST',
      url: '/api/wishes/parse',
      headers: { cookie, origin: ctx.config.appUrl },
      payload: { url: pages.url('/full', HOST) },
    });
  }

  it('R-3: 30 ответов 403 FORBIDDEN → 31-й запрос 429 RATE_LIMITED; разборов нет', async () => {
    const { admin } = await createFamily(ctx);
    const cookie = await sessionCookie(ctx, admin);
    denyAll();

    for (let attempt = 1; attempt <= LIMIT; attempt += 1) {
      const response = await parse(cookie);
      expect(response.statusCode, `запрос № ${attempt}`).toBe(403);
      expectEnvelope(response, 403, 'FORBIDDEN');
    }

    expectEnvelope(await parse(cookie), 429, 'RATE_LIMITED');
    expect(assertCan).toHaveBeenCalledTimes(LIMIT);
    expect(resolveHost).not.toHaveBeenCalled();
    expect(pages.requests).toHaveLength(0);
  });
});
