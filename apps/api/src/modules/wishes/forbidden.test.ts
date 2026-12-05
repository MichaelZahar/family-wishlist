import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import { AppError } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { createTwoFamilies, createWish, resetDb, sessionCookie } from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';

// F2 T030, C19. Источник: specs/002-wish-pool/tasks.md T030; contracts/api.md «Общие правила»
// («Порядок отказов», «403 FORBIDDEN — отказ assertCan … проверяется тестом с подменой
// assertCan»), W-3 «Уточнения»; research.md R-2, R-18.
// В F2 обе роли имеют оба действия: отказ `assertCan` получить можно только подменой. Мок действует
// на файл целиком, поэтому тесты изоляции (`get.test.ts`) лежат отдельно и идут с настоящим
// `assertCan`. Отказ `assertCan` ДОЛЖЕН наступать до проверки формата `wishId` и поиска:
// ответ одинаков для своего, чужого и невалидного идентификатора.

vi.mock('../../authz/policy.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Policy>()),
  assertCan: vi.fn(),
}));

const actual = await vi.importActual<typeof Policy>('../../authz/policy.js');
const assertCan = vi.mocked(policy.assertCan);

function denyAll(): void {
  assertCan.mockImplementation(() => {
    throw new AppError('FORBIDDEN');
  });
}

describe('F2 T030 C19 W-3: отказ assertCan → 403 FORBIDDEN до формата и поиска', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    // По умолчанию — настоящая проверка прав; отказ включает тест.
    assertCan.mockImplementation(actual.assertCan);
  });

  afterEach(() => {
    assertCan.mockReset();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function getWish(wishId: string, cookie: string) {
    return ctx.app.inject({ method: 'GET', url: `/api/wishes/${wishId}`, headers: { cookie } });
  }

  async function setup() {
    const { a, b } = await createTwoFamilies(ctx);
    const own = await createWish(ctx, { family: a.family, profileId: a.member.profileId });
    const sameFamily = await createWish(ctx, { family: a.family, profileId: a.admin.profileId });
    const otherFamily = await createWish(ctx, { family: b.family, profileId: b.admin.profileId });

    return { own, sameFamily, otherFamily, cookie: await sessionCookie(ctx, a.member) };
  }

  it('F2 T030 контроль: с настоящим assertCan своё желание → 200 — роут W-3 существует', async () => {
    const { own, cookie } = await setup();

    const response = await getWish(own.id, cookie);

    expect(response.statusCode).toBe(200);
    expect(assertCan).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'member' }),
      'wishPool.view',
    );
  });

  it.each([
    ['своё желание', 'own'],
    ['желание другого профиля семьи', 'sameFamily'],
    ['желание другой семьи', 'otherFamily'],
    ['несуществующий UUID', '00000000-0000-4000-8000-000000000000'],
    ['wishId не в формате UUID', 'not-a-uuid'],
  ] as const)(
    'F2 T030 C19, R-2: assertCan отказывает, %s → 403 FORBIDDEN, данных желания нет, БД без изменений',
    async (_title, key) => {
      const wishes = await setup();
      const wishId = key in wishes ? wishes[key as 'own' | 'sameFamily' | 'otherFamily'].id : key;
      const before = await dbSnapshot(ctx.db);
      denyAll();

      const response = await getWish(wishId, wishes.cookie);

      expectEnvelope(response, 403, 'FORBIDDEN');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
      });
      for (const item of [wishes.own, wishes.sameFamily, wishes.otherFamily]) {
        expect(response.body).not.toContain(item.title);
      }
      expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'wishPool.view');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    },
  );
});

// F2 T036, T041, C19. Источник: specs/002-wish-pool/tasks.md T036, T041; contracts/api.md
// «Общие правила» («Порядок отказов»), W-4, W-5 «Уточнения»; research.md R-2, R-18.
// Отказ `assertCan` для W-4 и W-5 — до формата `wishId` и условного UPDATE: ответ одинаков для
// своего, чужого и невалидного идентификатора, строка не изменилась (`deleted_at` остался NULL).
describe.each([
  ['T036', 'W-4', 'PUT', { title: 'Изменено при отказе' }],
  ['T041', 'W-5', 'DELETE', undefined],
] as const)(
  'F2 %s C19 %s: отказ assertCan → 403 FORBIDDEN до формата и поиска',
  (task, route, method, payload) => {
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

    function send(wishId: string, cookie: string) {
      return ctx.app.inject({
        method,
        url: `/api/wishes/${wishId}`,
        headers: { cookie, origin: ctx.config.appUrl },
        ...(payload === undefined ? {} : { payload }),
      });
    }

    async function setup() {
      const { a, b } = await createTwoFamilies(ctx);
      const own = await createWish(ctx, { family: a.family, profileId: a.member.profileId });
      const sameFamily = await createWish(ctx, { family: a.family, profileId: a.admin.profileId });
      const otherFamily = await createWish(ctx, { family: b.family, profileId: b.admin.profileId });

      return { own, sameFamily, otherFamily, cookie: await sessionCookie(ctx, a.member) };
    }

    it(`F2 ${task} контроль: с настоящим assertCan своё желание → 2xx — роут ${route} существует`, async () => {
      const { own, cookie } = await setup();

      const response = await send(own.id, cookie);

      expect(response.statusCode).toBe(method === 'PUT' ? 200 : 204);
      expect(assertCan).toHaveBeenCalledWith(
        expect.objectContaining({ role: 'member' }),
        'wishPool.edit',
      );
    });

    it.each([
      ['своё желание', 'own'],
      ['желание другого профиля семьи', 'sameFamily'],
      ['желание другой семьи', 'otherFamily'],
      ['несуществующий UUID', '00000000-0000-4000-8000-000000000000'],
      ['wishId не в формате UUID', 'not-a-uuid'],
    ] as const)(
      `F2 ${task} C19, R-2: assertCan отказывает, %s → 403 FORBIDDEN, данных желания нет, БД без изменений`,
      async (_title, key) => {
        const wishes = await setup();
        const wishId = key in wishes ? wishes[key as 'own' | 'sameFamily' | 'otherFamily'].id : key;
        const before = await dbSnapshot(ctx.db);
        denyAll();

        const response = await send(wishId, wishes.cookie);

        expectEnvelope(response, 403, 'FORBIDDEN');
        expect(response.json<unknown>()).toEqual({
          error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
        });
        for (const item of [wishes.own, wishes.sameFamily, wishes.otherFamily]) {
          expect(response.body).not.toContain(item.title);
        }
        expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'wishPool.edit');
        // Строки желаний не изменились, deleted_at остался NULL.
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  },
);
