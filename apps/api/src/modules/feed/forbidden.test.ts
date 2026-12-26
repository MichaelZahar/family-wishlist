import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import { AppError } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { isArchiveCheck } from '../../test/archive.js';
import {
  addMember,
  addToWishlist,
  createFamily,
  createFeedEntry,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
} from '../../test/factories.js';
import {
  longAgo,
  markOf,
  markViewed,
  requestCount,
  requestFeed,
} from '../../test/feed-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';

// F14 T023, T059, C19 (FD-1…FD-3). Источник: specs/009-updates-feed/tasks.md T023, T059; contracts/api.md, «Роуты»
// (`assertCan` — `feed.view`), «Порядок отказов»; research.md R-13. Мок действует на файл целиком.
// Отказ ДОЛЖЕН наступать до обращения к репозиторию, в том числе до запроса `asOf` (R-5):
// проверяется по тексту SQL, который ушёл в Postgres.

vi.mock('../../authz/policy.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Policy>()),
  assertCan: vi.fn(),
}));

const actual = await vi.importActual<typeof Policy>('../../authz/policy.js');
const assertCan = vi.mocked(policy.assertCan);

const FORBIDDEN_BODY = { error: { code: 'FORBIDDEN', message: 'FORBIDDEN' } };
// Таблицы FD-1 (R-8) и запрос `asOf`; чтение сессии их не касается.
const FEED_QUERIES = /"(?:feed_entry|feed_mark|wishlist_share|wishlist|wish)"|\bpg_locks\b/;

// То же для запроса, написанного без кавычек.
const FEED_TABLES = /\b(?:feed_entry|feed_mark|wishlist_share)\b/;
const AS_OF = '2027-02-14T09:30:00.120Z';

// Проверка перехода F9 идёт в хуке сессии, до обработчика, и к ленте не относится (F9 R-3).
function isFeedQuery(text: string): boolean {
  return FEED_QUERIES.test(text) && !isArchiveCheck(text);
}

describe('F14 T023, T059 C19, R-13: FD-1…FD-3 — отказ assertCan → 403 FORBIDDEN без обращения к репозиторию', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    assertCan.mockImplementation(actual.assertCan);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    assertCan.mockReset();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Актор — получатель вишлиста admin с одной записью в ленте.
  async function setup() {
    const { family, admin } = await createFamily(ctx);
    const recipient = await addMember(ctx, family);
    const list = await createWishlist(ctx, {
      family,
      profileId: admin.profileId,
      title: 'Вишлист ленты',
    });
    const wish = await createWish(ctx, {
      family,
      profileId: admin.profileId,
      title: 'Желание ленты',
    });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    const { profileId } = recipient;
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId, createdAt: longAgo() });
    const entry = await createFeedEntry(ctx, {
      family,
      wishlistId: list.id,
      wishId: wish.id,
      profileId,
    });

    return { entry, list, wish, profileId, cookie: await sessionCookie(ctx, recipient) };
  }

  // Ответ и тексты SQL, отправленные за время запроса; без `cookie` — без сессии, без `run` — FD-1.
  async function capture(
    cookie = '',
    run: (cookie: string) => Promise<TestResponse> = (value) => requestFeed(ctx, value),
  ) {
    const query = vi.spyOn(pg.Client.prototype, 'query');
    const response = await run(cookie);
    const statements = (query.mock.calls as unknown[][]).map(([config]) =>
      typeof config === 'string' ? config : ((config as { text?: string }).text ?? ''),
    );
    query.mockRestore();

    return { response, statements };
  }

  it('F14 T023 контроль: с настоящим assertCan → 200 с записью; проверено действие feed.view; выборка и запрос asOf видны в перехвате SQL', async () => {
    const { entry, cookie } = await setup();

    const { response, statements } = await capture(cookie);

    expect(response.statusCode).toBe(200);
    expect(response.json<unknown>()).toMatchObject({ entries: [{ id: entry.entryId }] });
    expect(assertCan).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'member' }),
      'feed.view',
    );
    expect(statements.some((text) => text.includes('"feed_entry"'))).toBe(true);
    expect(statements.some((text) => text.includes('pg_locks'))).toBe(true);
  });

  it('F14 T023 C19: assertCan отказывает → 403 FORBIDDEN, запросов к таблицам ленты нет, данных нет, БД без изменений', async () => {
    const { entry, list, wish, cookie } = await setup();
    const before = await dbSnapshot(ctx.db);
    assertCan.mockImplementation(() => {
      throw new AppError('FORBIDDEN');
    });

    const { response, statements } = await capture(cookie);

    expect(response.statusCode).toBe(403);
    expect(response.json<unknown>()).toEqual(FORBIDDEN_BODY);
    for (const value of [entry.entryId, list.id, list.title, wish.id, wish.title]) {
      expect(response.body).not.toContain(value);
    }
    expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'feed.view');
    // Сессия прочитана — перехват SQL работает.
    expect(statements.length).toBeGreaterThan(0);
    expect(statements.filter(isFeedQuery)).toEqual([]);
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  });

  it('F14 T023 FR-015, R-13 (401 раньше 403): без сессии, assertCan отказывал бы → 401 UNAUTHENTICATED, assertCan не вызван', async () => {
    assertCan.mockImplementation(() => {
      throw new AppError('FORBIDDEN');
    });

    const { response } = await capture();

    expectEnvelope(response, 401, 'UNAUTHENTICATED');
    expect(assertCan).not.toHaveBeenCalled();
  });

  // FD-2 и FD-3: запрос, статус успеха и таблица, к которой роут обращается.
  const US3: [string, (cookie: string) => Promise<TestResponse>, number, RegExp][] = [
    ['FD-2', (cookie) => requestCount(ctx, cookie), 200, /\bfeed_entry\b/],
    ['FD-3', (cookie) => markViewed(ctx, cookie, { asOf: AS_OF }), 204, /\bfeed_mark\b/],
  ];

  it.each(US3)(
    'F14 T059 контроль: %s с настоящим assertCan → успех; проверено действие feed.view; обращение к таблице видно в перехвате SQL',
    async (_route, run, status, table) => {
      const { cookie } = await setup();

      const { response, statements } = await capture(cookie, run);

      expect(response.statusCode).toBe(status);
      expect(assertCan).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'member' }),
        'feed.view',
      );
      expect(statements.some((text) => table.test(text))).toBe(true);
    },
  );

  it.each(US3)(
    'F14 T059 C19: %s, assertCan отказывает → 403 FORBIDDEN, запросов к таблицам ленты нет, отметки нет, БД без изменений',
    async (_route, run) => {
      const { profileId, cookie } = await setup();
      const before = await dbSnapshot(ctx.db);
      assertCan.mockImplementation(() => {
        throw new AppError('FORBIDDEN');
      });

      const { response, statements } = await capture(cookie, run);

      expect(response.statusCode).toBe(403);
      expect(response.json<unknown>()).toEqual(FORBIDDEN_BODY);
      expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'feed.view');
      expect(statements.length).toBeGreaterThan(0);
      expect(statements.filter((text) => isFeedQuery(text) || FEED_TABLES.test(text))).toEqual([]);
      expect(await markOf(ctx, profileId)).toBeNull();
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    },
  );

  it.each(US3)(
    'F14 T059 FR-015, R-13 (401 раньше 403): %s без сессии, assertCan отказывал бы → 401 UNAUTHENTICATED, assertCan не вызван',
    async (_route, run) => {
      assertCan.mockImplementation(() => {
        throw new AppError('FORBIDDEN');
      });

      const { response } = await capture('', run);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(assertCan).not.toHaveBeenCalled();
    },
  );
});
