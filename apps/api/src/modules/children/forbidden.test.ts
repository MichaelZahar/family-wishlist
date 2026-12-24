import { CHILD_PROFILES_MAX } from '@family-wishlist/shared';
import type { InjectOptions } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as Policy from '../../authz/policy.js';
import * as policy from '../../authz/policy.js';
import { AppError } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  resetDb,
  sessionCookie,
} from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import type * as LockLimits from '../family/lock-limits.js';
import * as lockLimits from '../family/lock-limits.js';

// F8 T022, T051, T059 · C19 для CH-1…CH-5. Источник: specs/007-child-profiles/contracts/api.md, «Общие правила»
// («Действие проверяет `assertCan` до проверки формата параметра пути, до чтения заголовка
// `X-Profile-Id` и до поиска»), «Роуты» (столбец `assertCan`), «Порядок отказов»; research.md R-4;
// FR-003. CH-1 разрешён обеим ролям: отказ `assertCan` получить можно только подменой. CH-2 — отказ
// до блокировки семьи, поиска управляющего и счёта лимита: ответ одинаков для допустимого,
// недопустимого управляющего и при 20 детских профилях. CH-4 (T051) — отказ до проверки формата
// `:profileId`, блокировки семьи и поиска детского профиля и управляющего: ответ одинаков для своего,
// чужого и не-UUID `:profileId`. CH-3, CH-5 (T059) — отказ до проверки формата `:profileId` и поиска
// детского профиля, у CH-5 — и до блокировки семьи; ответ одинаков для своего, чужого и не-UUID
// `:profileId`. Мок действует на файл целиком.
// Данные вымышленные (C14).

vi.mock('../../authz/policy.js', async (importOriginal) => ({
  ...(await importOriginal<typeof Policy>()),
  assertCan: vi.fn(),
}));

// Шпион поверх настоящей `lockFamily` F7 (R-6): по нему видно, что отказ наступил до блокировки семьи.
vi.mock('../family/lock-limits.js', async (importOriginal) => {
  const original = await importOriginal<typeof LockLimits>();

  return { ...original, lockFamily: vi.fn(original.lockFamily) };
});

const actual = await vi.importActual<typeof Policy>('../../authz/policy.js');
const assertCan = vi.mocked(policy.assertCan);
const lockFamily = vi.mocked(lockLimits.lockFamily);

const FORBIDDEN_BODY = { error: { code: 'FORBIDDEN', message: 'FORBIDDEN' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const CHILDREN_URL = '/api/family/children';

function denyAll(): void {
  assertCan.mockImplementation(() => {
    throw new AppError('FORBIDDEN');
  });
}

type Fixture = Awaited<ReturnType<typeof setupFixture>>;

// Актор — admin семьи А; управляющий — member А; детский профиль А; взрослый другой семьи.
async function setupFixture(ctx: TestApp) {
  const { family, admin } = await createFamily(ctx);
  const manager = await addMember(ctx, family, { displayName: 'Борис' });
  const child = await createChildProfile(ctx, family, manager, 'Маша');
  const foreign = await createFamily(ctx);
  const foreignChild = await createChildProfile(ctx, foreign.family, foreign.admin, 'Чужой');

  return {
    family,
    admin,
    manager,
    child,
    foreignAdult: foreign.admin,
    foreignChild,
    cookie: await sessionCookie(ctx, admin),
  };
}

// Управляющий в теле CH-2: допустимый, детский профиль, взрослый другой семьи, несуществующий.
const MANAGER_TARGETS: [string, (f: Fixture) => string][] = [
  ['допустимый управляющий — member семьи', (f) => f.manager.profileId],
  ['детский профиль семьи', (f) => f.child.profileId],
  ['взрослый другой семьи', (f) => f.foreignAdult.profileId],
  ['несуществующий UUID', () => UNKNOWN_ID],
];

describe('F8 T022 C19, R-4: CH-1, CH-2 — отказ assertCan → 403 FORBIDDEN до поиска', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    // По умолчанию — настоящая проверка прав; отказ включает тест.
    assertCan.mockImplementation(actual.assertCan);
    lockFamily.mockClear();
  });

  afterEach(() => {
    assertCan.mockReset();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function send(options: InjectOptions, cookie: string) {
    return ctx.app.inject({
      ...options,
      headers: { ...options.headers, cookie, origin: ctx.config.appUrl },
    });
  }

  function createRequest(managerProfileId: string): InjectOptions {
    return {
      method: 'POST',
      url: CHILDREN_URL,
      payload: { displayName: 'Новый ребёнок', managerProfileId },
    };
  }

  async function expectForbidden(fixture: Fixture, options: InjectOptions, action: Policy.Action) {
    const before = await dbSnapshot(ctx.db);
    denyAll();

    const response = await send(options, fixture.cookie);

    expectEnvelope(response, 403, 'FORBIDDEN');
    expect(response.json<unknown>()).toEqual(FORBIDDEN_BODY);
    expect(response.body).not.toContain(fixture.child.profileId);
    expect(response.body).not.toContain('Маша');
    expect(response.body).not.toContain(fixture.manager.displayName);
    expect(assertCan).toHaveBeenCalledWith(expect.anything(), action);
    expect(lockFamily).not.toHaveBeenCalled();
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  }

  describe('CH-1 GET /api/family/children', () => {
    it('T022 контроль: с настоящим assertCan → 200 со списком; проверено действие childProfile.list', async () => {
      const fixture = await setupFixture(ctx);

      const response = await send({ method: 'GET', url: CHILDREN_URL }, fixture.cookie);

      expect(response.statusCode).toBe(200);
      expect(response.body).toContain(fixture.child.profileId);
      expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'childProfile.list');
    });

    it('T022 C19, FR-028: отказ assertCan → 403 FORBIDDEN, детских профилей в ответе нет', async () => {
      const fixture = await setupFixture(ctx);

      await expectForbidden(fixture, { method: 'GET', url: CHILDREN_URL }, 'childProfile.list');
    });
  });

  describe('CH-2 POST /api/family/children', () => {
    it('T022 контроль: с настоящим assertCan → 201; проверено действие childProfile.create', async () => {
      const fixture = await setupFixture(ctx);

      const response = await send(createRequest(fixture.manager.profileId), fixture.cookie);

      expect(response.statusCode).toBe(201);
      expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'childProfile.create');
    });

    it.each(MANAGER_TARGETS)(
      'T022 C19, FR-003, R-4: отказ assertCan, управляющий — %s → 403 FORBIDDEN до блокировки семьи и поиска управляющего, не 404; БД без изменений',
      async (_name, managerOf) => {
        const fixture = await setupFixture(ctx);

        await expectForbidden(fixture, createRequest(managerOf(fixture)), 'childProfile.create');
      },
    );

    it(`T022 C19, FR-005, R-4: отказ assertCan при ${String(CHILD_PROFILES_MAX)} детских профилях → 403 FORBIDDEN до счёта лимита, не 409; БД без изменений`, async () => {
      const fixture = await setupFixture(ctx);
      for (let index = 1; index < CHILD_PROFILES_MAX; index += 1) {
        await createChildProfile(ctx, fixture.family, fixture.manager);
      }

      await expectForbidden(
        fixture,
        createRequest(fixture.manager.profileId),
        'childProfile.create',
      );
    });
  });

  describe('CH-4 PUT /api/family/children/:profileId/manager', () => {
    function managerRequest(profileId: string, managerProfileId: string): InjectOptions {
      return {
        method: 'PUT',
        url: `/api/family/children/${profileId}/manager`,
        payload: { managerProfileId },
      };
    }

    it('T051 контроль: с настоящим assertCan → 200; проверено действие childProfile.changeManager', async () => {
      const fixture = await setupFixture(ctx);

      const response = await send(
        managerRequest(fixture.child.profileId, fixture.admin.profileId),
        fixture.cookie,
      );

      expect(response.statusCode).toBe(200);
      expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'childProfile.changeManager');
    });

    // `:profileId`: свой ребёнок, ребёнок другой семьи, несуществующий UUID, не-UUID.
    const PROFILE_TARGETS: [string, (f: Fixture) => string][] = [
      ['детский профиль своей семьи', (f) => f.child.profileId],
      ['детский профиль другой семьи', (f) => f.foreignChild.profileId],
      ['несуществующий UUID', () => UNKNOWN_ID],
      ['не UUID', () => 'not-a-uuid'],
    ];

    it.each(PROFILE_TARGETS)(
      'T051 C19, FR-003, R-4: отказ assertCan, :profileId — %s → 403 FORBIDDEN до проверки формата, блокировки семьи и поиска, не 404; БД без изменений',
      async (_name, profileOf) => {
        const fixture = await setupFixture(ctx);

        await expectForbidden(
          fixture,
          managerRequest(profileOf(fixture), fixture.admin.profileId),
          'childProfile.changeManager',
        );
      },
    );

    it.each(MANAGER_TARGETS)(
      'T051 C19, R-4: отказ assertCan, управляющий в теле — %s → 403 FORBIDDEN до поиска управляющего; БД без изменений',
      async (_name, managerOf) => {
        const fixture = await setupFixture(ctx);

        await expectForbidden(
          fixture,
          managerRequest(fixture.child.profileId, managerOf(fixture)),
          'childProfile.changeManager',
        );
      },
    );
  });

  // T059: CH-3, CH-5 — `:profileId` своего ребёнка, ребёнка другой семьи, несуществующий UUID, не-UUID.
  const CHILD_TARGETS: [string, (f: Fixture) => string][] = [
    ['детский профиль своей семьи', (f) => f.child.profileId],
    ['детский профиль другой семьи', (f) => f.foreignChild.profileId],
    ['несуществующий UUID', () => UNKNOWN_ID],
    ['не UUID', () => 'not-a-uuid'],
  ];

  describe('CH-3 PATCH /api/family/children/:profileId', () => {
    function renameRequest(profileId: string): InjectOptions {
      return {
        method: 'PATCH',
        url: `${CHILDREN_URL}/${profileId}`,
        payload: { displayName: 'Новое имя' },
      };
    }

    it('T059 контроль: с настоящим assertCan → 200; проверено действие childProfile.rename', async () => {
      const fixture = await setupFixture(ctx);

      const response = await send(renameRequest(fixture.child.profileId), fixture.cookie);

      expect(response.statusCode).toBe(200);
      expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'childProfile.rename');
    });

    it.each(CHILD_TARGETS)(
      'T059 C19, FR-034, R-4: отказ assertCan, :profileId — %s → 403 FORBIDDEN до проверки формата и поиска, не 404; имя не изменено, БД без изменений',
      async (_name, profileOf) => {
        const fixture = await setupFixture(ctx);

        await expectForbidden(fixture, renameRequest(profileOf(fixture)), 'childProfile.rename');
      },
    );
  });

  describe('CH-5 DELETE /api/family/children/:profileId', () => {
    function deleteRequest(profileId: string): InjectOptions {
      return { method: 'DELETE', url: `${CHILDREN_URL}/${profileId}` };
    }

    it('T059 контроль: с настоящим assertCan → 204; проверено действие childProfile.delete', async () => {
      const fixture = await setupFixture(ctx);

      const response = await send(deleteRequest(fixture.child.profileId), fixture.cookie);

      expect(response.statusCode).toBe(204);
      expect(assertCan).toHaveBeenCalledWith(expect.anything(), 'childProfile.delete');
    });

    it.each(CHILD_TARGETS)(
      'T059 C19, FR-003, R-4: отказ assertCan, :profileId — %s → 403 FORBIDDEN до проверки формата, блокировки семьи и поиска, не 404; ребёнок не удалён, БД без изменений',
      async (_name, profileOf) => {
        const fixture = await setupFixture(ctx);

        await expectForbidden(fixture, deleteRequest(profileOf(fixture)), 'childProfile.delete');
      },
    );
  });
});
