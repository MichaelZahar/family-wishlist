import { randomUUID } from 'node:crypto';

import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import { eq, inArray } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { organization, profile } from '../db/schema/index.js';
import { AppError } from '../plugins/errors.js';
import { createTestContext, resetDb, type TestContext } from './factories.js';
import type * as Helper from './selected-profile.js';
import {
  createProfileIsolationFixture,
  expectProfileIsolated,
  PROFILE_SCOPED_ROUTES,
  trackHandledRoutes,
  type ProfileIsolationFixture,
} from './selected-profile.js';

// F8 T011. Источник: specs/007-child-profiles/tasks.md T011; research.md, R-12, S-2, S-3;
// contracts/api.md, «Изоляция»; spec.md FR-033, AC-16. Помощник проверяется на роутах-образцах
// с путями записей `PROFILE_SCOPED_ROUTES`: настоящие роуты переводятся на выбранный профиль
// в T016–T019. Образец верного роута — область из заголовка по правилу R-2.

type Mode =
  // Верно: нет заголовка или свой profileId — управляющий; Р или Р2 — их область; иначе 404.
  | 'correct'
  // Заголовок игнорируется: всегда пул управляющего (роут без перевода на выбранный профиль).
  | 'ignoresHeader'
  // S-2: область — «любой ребёнок управляющего», ресурс Р2 доступен с заголовком Р.
  | 'anyManagedChild'
  // Любой UUID в заголовке принимается как область без проверки управления.
  | 'anyUuid'
  // Отказ верный, но БД изменена до отказа.
  | 'mutates'
  // `404` с данными сверх конверта.
  | 'chatty'
  // S-2: идентификатор в теле не сверяется с областью.
  | 'ignoresBodyIds';

type SampleState = {
  mode: Mode;
  fixture: ProfileIsolationFixture;
  // Владелец ресурса по идентификатору: желания и события образца.
  owners: Map<string, string>;
};

function header(request: { headers: Record<string, unknown> }): unknown {
  return request.headers[SELECTED_PROFILE_HEADER];
}

function scopeOf(state: SampleState, value: unknown): string[] {
  const { fixture, mode } = state;
  const managed = [fixture.child.profileId, fixture.sibling.profileId];

  if (mode === 'ignoresHeader') return [fixture.manager.profileId];
  if (value === undefined || value === fixture.manager.profileId) {
    return [fixture.manager.profileId];
  }
  if (typeof value === 'string' && managed.includes(value)) {
    return mode === 'anyManagedChild' ? managed : [value];
  }
  if (mode === 'anyUuid' && typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value)) {
    return [fixture.child.profileId];
  }

  throw new AppError('NOT_FOUND');
}

// Приложение-образец: роуты с путями из перечня, область — из заголовка по `state.mode`.
function sampleApp(
  state: () => SampleState,
  ctx: TestContext,
  track: typeof trackHandledRoutes = trackHandledRoutes,
): FastifyInstance {
  const app = Fastify();

  track(app);

  async function resolve(request: { headers: Record<string, unknown> }): Promise<string[]> {
    const current = state();

    try {
      return scopeOf(current, header(request));
    } catch (error) {
      if (current.mode === 'mutates') {
        await ctx.db
          .update(organization)
          .set({ name: 'Изменено при отказе' })
          .where(eq(organization.id, current.fixture.family.id));
      }
      if (current.mode === 'chatty') {
        throw Object.assign(new Error('chatty'), { chatty: String(header(request)) });
      }
      throw error;
    }
  }

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof Error && 'chatty' in error) {
      return reply.code(404).send({
        error: { code: 'NOT_FOUND', message: `нет профиля ${String(error.chatty)}` },
      });
    }
    if (error instanceof AppError) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } });
    }
    return reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: 'INTERNAL_ERROR' } });
  });

  function byId(param: string) {
    return async (request: { headers: Record<string, unknown>; params: unknown }) => {
      const scope = await resolve(request);
      const id = (request.params as Record<string, string>)[param] ?? '';
      const owner = state().owners.get(id);

      if (owner === undefined || !scope.includes(owner)) throw new AppError('NOT_FOUND');
      return { id };
    };
  }

  app.get('/api/wishes', async (request) => ({ scope: await resolve(request) }));
  app.post('/api/wishes', async (request) => ({ scope: await resolve(request) }));
  app.get('/api/wishes/:wishId', byId('wishId'));
  app.put('/api/wishes/:wishId', byId('wishId'));
  app.delete('/api/wishes/:wishId', byId('wishId'));
  app.get('/api/events/:eventId', byId('eventId'));
  // L-2: `eventId` тела ДОЛЖЕН принадлежать области.
  app.post('/api/wishlists', async (request) => {
    const scope = await resolve(request);
    const { eventId } = request.body as { eventId: string };
    const current = state();

    if (current.mode !== 'ignoresBodyIds') {
      const owner = current.owners.get(eventId);
      if (owner === undefined || !scope.includes(owner)) throw new AppError('NOT_FOUND');
    }
    return { eventId };
  });

  return app;
}

describe('F8 T011 expectProfileIsolated (R-12, S-2, S-3)', () => {
  let ctx: TestContext;
  let app: FastifyInstance;
  let state: SampleState;
  // Ресурсы образца: желание Р, Р2, управляющего; событие Р2 и управляющего.
  let ids: {
    child: string;
    sibling: string;
    manager: string;
    siblingEvent: string;
    managerEvent: string;
  };

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);

    const fixture = await createProfileIsolationFixture(ctx);
    ids = {
      child: randomUUID(),
      sibling: randomUUID(),
      manager: randomUUID(),
      siblingEvent: randomUUID(),
      managerEvent: randomUUID(),
    };
    state = {
      mode: 'correct',
      fixture,
      owners: new Map([
        [ids.child, fixture.child.profileId],
        [ids.sibling, fixture.sibling.profileId],
        [ids.manager, fixture.manager.profileId],
        [ids.siblingEvent, fixture.sibling.profileId],
        [ids.managerEvent, fixture.manager.profileId],
      ]),
    };
    app = sampleApp(() => state, ctx);
  });

  afterEach(async () => {
    await app.close();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function wishGet(options: Partial<Helper.ExpectProfileIsolatedOptions> = {}) {
    return expectProfileIsolated({
      route: 'GET /api/wishes/:wishId',
      app,
      db: ctx.db,
      actorCookie: state.fixture.managerCookie,
      profiles: state.fixture.profiles,
      request: { method: 'GET', url: `/api/wishes/${ids.child}` },
      otherProfileRequests: [
        { method: 'GET', url: `/api/wishes/${ids.sibling}` },
        { method: 'GET', url: `/api/wishes/${ids.manager}` },
      ],
      ...options,
    });
  }

  function wishlistCreate() {
    return expectProfileIsolated({
      route: 'POST /api/wishlists',
      app,
      db: ctx.db,
      actorCookie: state.fixture.managerCookie,
      profiles: state.fixture.profiles,
      request: { method: 'POST', url: '/api/wishlists', payload: { eventId: ids.child } },
      bodyIds: {
        ids: [ids.siblingEvent, ids.managerEvent],
        payload: (eventId) => ({ eventId }),
      },
    });
  }

  it('T011: фикстура — Р и Р2 под управлением member А, ребёнок admin А, ребёнок семьи Б', async () => {
    const { fixture } = state;
    const rows = await ctx.db
      .select({
        id: profile.id,
        familyId: profile.familyId,
        userId: profile.userId,
        managedBy: profile.managedByProfileId,
      })
      .from(profile)
      .where(
        inArray(profile.id, [
          fixture.child.profileId,
          fixture.sibling.profileId,
          fixture.unmanagedChild.profileId,
          fixture.otherFamilyChild.profileId,
        ]),
      );
    const byId = new Map(rows.map((row) => [row.id, row]));

    expect(fixture.manager.role).toBe('member');
    expect(byId.get(fixture.child.profileId)).toMatchObject({
      familyId: fixture.family.id,
      userId: null,
      managedBy: fixture.manager.profileId,
    });
    expect(byId.get(fixture.sibling.profileId)).toMatchObject({
      familyId: fixture.family.id,
      managedBy: fixture.manager.profileId,
    });
    expect(byId.get(fixture.unmanagedChild.profileId)).toMatchObject({
      familyId: fixture.family.id,
      managedBy: fixture.adult.profileId,
    });
    expect(byId.get(fixture.otherFamilyChild.profileId)).toMatchObject({
      familyId: fixture.otherFamily.id,
    });
    expect(fixture.profiles).toEqual({
      child: fixture.child.profileId,
      adult: fixture.adult.profileId,
      unmanagedChild: fixture.unmanagedChild.profileId,
      otherFamilyChild: fixture.otherFamilyChild.profileId,
      otherFamilyAdult: fixture.otherFamilyAdult.profileId,
    });
  });

  it('T011 FR-033: верный роут — проверка проходит, возвращает ответ контроля с заголовком Р', async () => {
    const control = await wishGet();

    expect(control.statusCode).toBe(200);
    expect(control.json()).toEqual({ id: ids.child });
  });

  it('T011 FR-033: роут игнорирует заголовок — ресурс управляющего с заголовком Р даёт 200 → падение', async () => {
    state.mode = 'ignoresHeader';

    await expect(wishGet()).rejects.toThrow('S-2');
  });

  it('T011 FR-033: роут игнорирует заголовок — контроль с заголовком Р даёт 404 → падение', async () => {
    state.mode = 'ignoresHeader';

    // Без запросов S-2 (их проверка выше) остаётся контроль: ресурс Р вне пула управляющего.
    await expect(
      wishGet({
        route: 'GET /api/events/:eventId',
        request: { method: 'GET', url: `/api/events/${ids.child}` },
        otherProfileRequests: [
          { method: 'GET', url: `/api/events/${ids.sibling}` },
          { method: 'GET', url: `/api/events/${ids.sibling}` },
        ],
      }),
    ).rejects.toThrow('контроль');
  });

  it('T011 FR-033: список игнорирует заголовок — чужой заголовок даёт 200 → падение', async () => {
    state.mode = 'ignoresHeader';

    await expect(
      expectProfileIsolated({
        route: 'GET /api/wishes',
        app,
        db: ctx.db,
        actorCookie: state.fixture.managerCookie,
        profiles: state.fixture.profiles,
        request: { method: 'GET', url: '/api/wishes' },
      }),
    ).rejects.toThrow('X-Profile-Id: взрослый участник семьи');
  });

  it('T011 FR-033: любой UUID принят как область → падение на взрослом участнике', async () => {
    state.mode = 'anyUuid';

    await expect(wishGet()).rejects.toThrow('X-Profile-Id: взрослый участник семьи');
  });

  it('T011 S-2: область «любой ребёнок управляющего» — ресурс Р2 с заголовком Р даёт 200 → падение', async () => {
    state.mode = 'anyManagedChild';

    await expect(wishGet()).rejects.toThrow('S-2');
  });

  it('T011 S-2: bodyIds — идентификатор Р2 или управляющего в теле не сверяется → падение', async () => {
    await expect(wishlistCreate()).resolves.toBeDefined();

    state.mode = 'ignoresBodyIds';

    await expect(wishlistCreate()).rejects.toThrow('S-2: идентификатор');
  });

  it('T011: отказ верный, но БД изменена → падение', async () => {
    state.mode = 'mutates';

    await expect(wishGet()).rejects.toThrow('БД без изменений');
  });

  it('T011: 404 с данными сверх конверта → падение', async () => {
    state.mode = 'chatty';

    await expect(wishGet()).rejects.toThrow();
  });

  it('T011 S-3: запрос обработан другим роутом, чем ключ, → падение', async () => {
    await expect(
      wishGet({
        request: { method: 'GET', url: `/api/events/${ids.child}` },
        otherProfileRequests: [
          { method: 'GET', url: `/api/events/${ids.sibling}` },
          { method: 'GET', url: `/api/events/${ids.manager}` },
        ],
      }),
    ).rejects.toThrow('обработан роутом ключа GET /api/wishes/:wishId');
  });

  it('T011 S-3: роута нет (404 маршрутизатора) → падение, а не «изоляция пройдена»', async () => {
    await expect(
      wishGet({
        route: 'GET /api/wishlists/:wishlistId',
        request: { method: 'GET', url: `/api/wishlists/${ids.child}` },
        otherProfileRequests: [
          { method: 'GET', url: `/api/wishlists/${ids.sibling}` },
          { method: 'GET', url: `/api/wishlists/${ids.manager}` },
        ],
      }),
    ).rejects.toThrow('обработан роутом ключа');
  });

  it('T011 S-3: другой метод того же пути → падение', async () => {
    await expect(
      wishGet({
        route: 'PUT /api/wishes/:wishId',
        request: { method: 'GET', url: `/api/wishes/${ids.child}` },
      }),
    ).rejects.toThrow('обработан роутом ключа PUT /api/wishes/:wishId');
  });

  it('T011 S-2: роут с параметром пути без запросов к ресурсам Р2 и управляющего → ошибка', async () => {
    await expect(wishGet({ otherProfileRequests: [] })).rejects.toThrow('otherProfileRequests');
  });

  it('T011 S-3: приложение без trackHandledRoutes → ошибка, а не пропуск проверки', async () => {
    const untracked = Fastify();

    try {
      await expect(wishGet({ app: untracked })).rejects.toThrow('trackHandledRoutes');
    } finally {
      await untracked.close();
    }
  });
});

describe('F8 T011 assertProfileIsolationCoverage (S-3)', () => {
  const WISHES_FILE = 'modules/wishes/selected-profile.test.ts';
  let ctx: TestContext;
  let fresh: typeof Helper;
  let app: FastifyInstance;
  let state: SampleState;
  let wishId: string;
  let siblingWish: string;
  let managerWish: string;

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    // Свой экземпляр модуля на тест: множество вызванных ключей начинается пустым.
    vi.resetModules();
    fresh = await import('./selected-profile.js');

    // Фикстура — из исходного модуля: свежий модуль фабрик не видит контекст профиля `ctx.auth`.
    const fixture = await createProfileIsolationFixture(ctx);
    wishId = randomUUID();
    siblingWish = randomUUID();
    managerWish = randomUUID();
    state = {
      mode: 'correct',
      fixture,
      owners: new Map([
        [wishId, fixture.child.profileId],
        [siblingWish, fixture.sibling.profileId],
        [managerWish, fixture.manager.profileId],
      ]),
    };
    app = sampleApp(() => state, ctx, fresh.trackHandledRoutes);
  });

  afterEach(async () => {
    await app.close();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function call(route: Helper.ProfileScopedRoute) {
    const byId = route.includes(':wishId');
    const method = route.split(' ')[0] as 'GET' | 'POST' | 'PUT' | 'DELETE';
    const url = (id: string) => (byId ? `/api/wishes/${id}` : '/api/wishes');

    return fresh.expectProfileIsolated({
      route,
      app,
      db: ctx.db,
      actorCookie: state.fixture.managerCookie,
      profiles: state.fixture.profiles,
      request: { method, url: url(wishId) },
      otherProfileRequests: byId
        ? [
            { method, url: url(siblingWish) },
            { method, url: url(managerWish) },
          ]
        : [],
    });
  }

  const WISH_ROUTES = PROFILE_SCOPED_ROUTES.filter(({ test }) => test === WISHES_FILE).map(
    ({ route }) => route,
  );

  it('T011 S-3: все ключи файла вызваны → сверка проходит', async () => {
    expect(WISH_ROUTES).toHaveLength(5);
    for (const route of WISH_ROUTES) await call(route);

    expect(() => fresh.assertProfileIsolationCoverage(WISHES_FILE)).not.toThrow();
  });

  it('T011 S-3: файл без вызова одного ключа → падение сверки', async () => {
    for (const route of WISH_ROUTES.filter((route) => route !== 'DELETE /api/wishes/:wishId')) {
      await call(route);
    }

    expect(() => fresh.assertProfileIsolationCoverage(WISHES_FILE)).toThrow(WISHES_FILE);
  });

  it('T011 S-3: неудачный вызов не регистрирует ключ', async () => {
    for (const route of WISH_ROUTES.filter((route) => route !== 'GET /api/wishes/:wishId')) {
      await call(route);
    }
    state.mode = 'ignoresHeader';
    await expect(call('GET /api/wishes/:wishId')).rejects.toThrow();

    expect(() => fresh.assertProfileIsolationCoverage(WISHES_FILE)).toThrow(WISHES_FILE);
  });

  it('T011 S-3: вызов с ключом записи другого файла → падение сверки (лишний ключ)', async () => {
    for (const route of WISH_ROUTES) await call(route);
    state.owners.set(wishId, state.fixture.child.profileId);
    // Ключ записи wishlists-файла на роуте-образце POST /api/wishlists.
    await fresh.expectProfileIsolated({
      route: 'POST /api/wishlists',
      app,
      db: ctx.db,
      actorCookie: state.fixture.managerCookie,
      profiles: state.fixture.profiles,
      request: { method: 'POST', url: '/api/wishlists', payload: { eventId: wishId } },
    });

    expect(() => fresh.assertProfileIsolationCoverage(WISHES_FILE)).toThrow(WISHES_FILE);
  });

  it('T011 S-3: файл без записей перечня → ошибка', () => {
    expect(() => fresh.assertProfileIsolationCoverage('modules/unknown.test.ts')).toThrow(
      'нет записей',
    );
  });
});
