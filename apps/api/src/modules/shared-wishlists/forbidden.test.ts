import type { InjectOptions } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import { AppError } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createTwoFamilies,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
} from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { SHARED_ARCHIVE_URL } from '../../test/archive.js';

// F5 T024, C19, R-22 (SH-1, SH-2). Источник: specs/006-wishlist-access/tasks.md T024;
// contracts/api.md, «Общие правила» («403 FORBIDDEN — отказ assertCan … проверяется тестом с
// подменой assertCan (C19)»), «Роуты» (столбец `assertCan`: `wishlist.view`); research.md R-2, R-3,
// R-22. Мок действует на файл целиком: тест изоляции SH-2 (`get.test.ts`) идёт с настоящим
// `assertCan`. Отказ ДОЛЖЕН наступать до проверки формата `wishlistId` и поиска.

vi.mock('../../authz/policy.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Policy>()),
  assertCan: vi.fn(),
}));

const actual = await vi.importActual<typeof Policy>('../../authz/policy.js');
const assertCan = vi.mocked(policy.assertCan);

const FORBIDDEN_BODY = { error: { code: 'FORBIDDEN', message: 'FORBIDDEN' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

function denyAll(): void {
  assertCan.mockImplementation(() => {
    throw new AppError('FORBIDDEN');
  });
}

type Fixture = Awaited<ReturnType<typeof setupFixture>>;

// Актор — member семьи А, получатель вишлиста `shared` (владелец — admin А). Свой вишлист актора,
// неоткрытый вишлист семьи и вишлист другой семьи — для перебора параметра пути.
async function setupFixture(ctx: TestApp) {
  const { a, b } = await createTwoFamilies(ctx);
  const other = await addMember(ctx, a.family);
  const shared = await createWishlist(ctx, {
    family: a.family,
    profileId: a.admin.profileId,
    title: 'Открытый актору',
  });
  const own = await createWishlist(ctx, {
    family: a.family,
    profileId: a.member.profileId,
    title: 'Свой вишлист',
  });
  const sameFamily = await createWishlist(ctx, {
    family: a.family,
    profileId: a.admin.profileId,
    title: 'Неоткрытый вишлист семьи',
  });
  const otherFamily = await createWishlist(ctx, {
    family: b.family,
    profileId: b.admin.profileId,
    title: 'Вишлист другой семьи',
  });
  const wish = await createWish(ctx, {
    family: a.family,
    profileId: a.admin.profileId,
    title: 'Желание открытого вишлиста',
  });
  await addToWishlist(ctx, { wishlistId: shared.id, wishId: wish.id, familyId: a.family.id });
  await shareWishlist(ctx, {
    family: a.family,
    wishlistId: shared.id,
    profileId: a.member.profileId,
  });
  await shareWishlist(ctx, { family: a.family, wishlistId: own.id, profileId: other.profileId });
  await shareWishlist(ctx, {
    family: b.family,
    wishlistId: otherFamily.id,
    profileId: b.member.profileId,
  });

  return {
    shared,
    own,
    sameFamily,
    otherFamily,
    wish,
    cookie: await sessionCookie(ctx, a.member),
  };
}

const TARGETS = [
  ['вишлист, открытый актору', 'shared'],
  ['свой вишлист', 'own'],
  ['неоткрытый вишлист семьи', 'sameFamily'],
  ['вишлист другой семьи', 'otherFamily'],
  ['несуществующий UUID', UNKNOWN_ID],
  ['wishlistId не в формате UUID', 'not-a-uuid'],
] as const;

function targetId(fixture: Fixture, key: string): string {
  return key === 'shared' || key === 'own' || key === 'sameFamily' || key === 'otherFamily'
    ? fixture[key].id
    : key;
}

describe('F5 T024 C19, R-22: SH-1, SH-2 — отказ assertCan → 403 FORBIDDEN до формата и поиска', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    assertCan.mockImplementation(actual.assertCan);
  });

  afterEach(() => {
    assertCan.mockReset();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function send(options: InjectOptions, cookie: string) {
    return ctx.app.inject({ ...options, headers: { ...options.headers, cookie } });
  }

  async function expectForbidden(fixture: Fixture, options: InjectOptions) {
    const before = await dbSnapshot(ctx.db);
    denyAll();

    const response = await send(options, fixture.cookie);

    expectEnvelope(response, 403, 'FORBIDDEN');
    expect(response.json<unknown>()).toEqual(FORBIDDEN_BODY);
    for (const list of [fixture.shared, fixture.own, fixture.sameFamily, fixture.otherFamily]) {
      expect(response.body).not.toContain(list.title);
      expect(response.body).not.toContain(list.id);
    }
    expect(response.body).not.toContain(fixture.wish.title);
    expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'wishlist.view');
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  }

  describe('SH-1 GET /api/shared-wishlists', () => {
    it('F5 T024 контроль: с настоящим assertCan → 200; проверено действие wishlist.view', async () => {
      const fixture = await setupFixture(ctx);

      const response = await send({ method: 'GET', url: '/api/shared-wishlists' }, fixture.cookie);

      expect(response.statusCode).toBe(200);
      expect(assertCan).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'member' }),
        'wishlist.view',
      );
    });

    it('F5 T024 C19: assertCan отказывает → 403 FORBIDDEN, данных нет, БД без изменений', async () => {
      const fixture = await setupFixture(ctx);

      await expectForbidden(fixture, { method: 'GET', url: '/api/shared-wishlists' });
    });
  });

  describe('SH-2 GET /api/shared-wishlists/:wishlistId', () => {
    it('F5 T024 контроль: с настоящим assertCan открытый вишлист → 200; проверено действие wishlist.view', async () => {
      const fixture = await setupFixture(ctx);

      const response = await send(
        { method: 'GET', url: `/api/shared-wishlists/${fixture.shared.id}` },
        fixture.cookie,
      );

      expect(response.statusCode).toBe(200);
      expect(assertCan).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'member' }),
        'wishlist.view',
      );
    });

    it.each(TARGETS)(
      'F5 T024 C19, R-3: assertCan отказывает, %s → 403 FORBIDDEN, данных нет, БД без изменений',
      async (_title, key) => {
        const fixture = await setupFixture(ctx);

        await expectForbidden(fixture, {
          method: 'GET',
          url: `/api/shared-wishlists/${targetId(fixture, key)}`,
        });
      },
    );
  });

  // F9 T041. Источник: specs/011-gift-history/tasks.md T041; contracts/api.md SH-4, «Порядок отказов».
  describe('SH-4 GET /api/shared-wishlists/archive', () => {
    async function setupArchive() {
      const fixture = await setupFixture(ctx);
      await ctx.db.$client.query(
        `UPDATE wishlist SET status = 'archived', archive_on = '2026-03-22',
                archived_event_title = 'Именины', archived_event_date = '2026-03-15'`,
      );

      return fixture;
    }

    it('F9 T041 FR-044 контроль: с настоящим assertCan → 200, открытый актору архивный вишлист; действие wishlist.view', async () => {
      const fixture = await setupArchive();

      const response = await send({ method: 'GET', url: SHARED_ARCHIVE_URL }, fixture.cookie);

      expect(response.statusCode, response.body).toBe(200);
      expect(response.body).toContain(fixture.shared.id);
      expect(assertCan).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'member' }),
        'wishlist.view',
      );
    });

    it('F9 T041 C19, FR-044: assertCan отказывает → 403 FORBIDDEN, данных нет, БД без изменений; испорченный курсор → 400 до assertCan', async () => {
      const fixture = await setupArchive();
      denyAll();
      const url = `${SHARED_ARCHIVE_URL}?cursor=%25`;
      const invalid = await send({ method: 'GET', url }, fixture.cookie);
      expectEnvelope(invalid, 400, 'VALIDATION_ERROR');
      expect(assertCan).not.toHaveBeenCalled();

      await expectForbidden(fixture, { method: 'GET', url: SHARED_ARCHIVE_URL });
    });
  });
});
