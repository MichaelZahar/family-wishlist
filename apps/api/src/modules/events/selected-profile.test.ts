import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import { asc, eq } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { event } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { createEvent, resetDb, type TestEvent } from '../../test/factories.js';
import { expectEnvelope } from '../../test/http.js';
import {
  assertProfileIsolationCoverage,
  createProfileIsolationFixture,
  expectProfileIsolated,
  trackHandledRoutes,
  type ProfileIsolationFixture,
  type ProfileScopedRoute,
} from '../../test/selected-profile.js';

// F8 T014. Источник: specs/007-child-profiles/tasks.md T014; research.md, R-2, R-3, R-12 (S-2,
// S-3); contracts/api.md, «Выбранный профиль», «Изоляция», «Порядок отказов» (EV-); spec.md
// FR-012, FR-013, FR-033; docs/permissions.md, «События», столбец «Управляющий».
// Управляющий с `X-Profile-Id` ребёнка работает с событиями ребёнка: `event.profile_id` созданного
// события — ребёнок, события управляющего не меняются.

const FILE = 'modules/events/selected-profile.test.ts';
const INPUT = {
  type: 'birthday',
  title: 'Событие управляющего для Р',
  date: '2099-06-15',
  yearly: true,
};

type Fixture = ProfileIsolationFixture & {
  childEvent: TestEvent;
  siblingEvent: TestEvent;
  managerEvent: TestEvent;
};

describe('F8 T014 EV-1…EV-5: события выбранного профиля (FR-012, FR-013, FR-033)', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
    trackHandledRoutes(ctx.app);
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    try {
      assertProfileIsolationCoverage(FILE);
    } finally {
      await resetDb(ctx.db);
      await ctx.close();
    }
  });

  async function setup(): Promise<Fixture> {
    const fixture = await createProfileIsolationFixture(ctx);
    const { family } = fixture;

    return {
      ...fixture,
      childEvent: await createEvent(ctx, {
        family,
        profileId: fixture.child.profileId,
        title: 'Событие Р',
      }),
      siblingEvent: await createEvent(ctx, {
        family,
        profileId: fixture.sibling.profileId,
        title: 'Событие Р2',
      }),
      managerEvent: await createEvent(ctx, {
        family,
        profileId: fixture.manager.profileId,
        title: 'Событие управляющего',
      }),
    };
  }

  function send(
    fixture: Fixture,
    options: InjectOptions,
    // `null` — запрос без `X-Profile-Id` (`undefined` подставил бы значение по умолчанию).
    profileId: string | null = fixture.child.profileId,
  ) {
    return ctx.app.inject({
      ...options,
      headers: {
        ...options.headers,
        cookie: fixture.managerCookie,
        origin: ctx.config.appUrl,
        ...(profileId === null ? {} : { [SELECTED_PROFILE_HEADER]: profileId }),
      },
    });
  }

  async function eventsOf(profileId: string) {
    return ctx.db.select().from(event).where(eq(event.profileId, profileId)).orderBy(asc(event.id));
  }

  describe('управляющий с заголовком ребёнка (permissions.md, «События», «Управляющий»)', () => {
    it('F8 T014 FR-013: EV-2 → 201, event.profile_id — ребёнок, family_id — семья ребёнка; события управляющего не изменились', async () => {
      const fixture = await setup();
      const before = await eventsOf(fixture.manager.profileId);

      const response = await send(fixture, { method: 'POST', url: '/api/events', payload: INPUT });

      expect(response.statusCode).toBe(201);
      const [row] = await ctx.db
        .select()
        .from(event)
        .where(eq(event.id, response.json<{ id: string }>().id));
      expect(row).toMatchObject({
        profileId: fixture.child.profileId,
        familyId: fixture.family.id,
        title: INPUT.title,
      });
      expect(await eventsOf(fixture.manager.profileId)).toEqual(before);
    });

    it('F8 T014 FR-012: EV-1 → только события ребёнка', async () => {
      const fixture = await setup();

      const response = await send(fixture, { method: 'GET', url: '/api/events' });

      expect(response.statusCode).toBe(200);
      expect(response.json<{ events: { id: string }[] }>().events.map(({ id }) => id)).toEqual([
        fixture.childEvent.id,
      ]);
    });

    it('F8 T014 FR-012: EV-3 события ребёнка → 200', async () => {
      const fixture = await setup();

      const response = await send(fixture, {
        method: 'GET',
        url: `/api/events/${fixture.childEvent.id}`,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ id: fixture.childEvent.id, title: 'Событие Р' });
    });

    it('F8 T014 FR-012: EV-4 события ребёнка → 200, строка изменена; события управляющего не изменились', async () => {
      const fixture = await setup();
      const before = await eventsOf(fixture.manager.profileId);

      const response = await send(fixture, {
        method: 'PUT',
        url: `/api/events/${fixture.childEvent.id}`,
        payload: { ...INPUT, title: 'Изменено управляющим' },
      });

      expect(response.statusCode).toBe(200);
      const [row] = await ctx.db.select().from(event).where(eq(event.id, fixture.childEvent.id));
      expect(row).toMatchObject({
        title: 'Изменено управляющим',
        profileId: fixture.child.profileId,
      });
      expect(await eventsOf(fixture.manager.profileId)).toEqual(before);
    });

    it('F8 T014 FR-012: EV-5 события ребёнка → 204, события нет; события управляющего не изменились', async () => {
      const fixture = await setup();
      const before = await eventsOf(fixture.manager.profileId);

      const response = await send(fixture, {
        method: 'DELETE',
        url: `/api/events/${fixture.childEvent.id}`,
      });

      expect(response.statusCode).toBe(204);
      expect(await ctx.db.select().from(event).where(eq(event.id, fixture.childEvent.id))).toEqual(
        [],
      );
      expect(await eventsOf(fixture.manager.profileId)).toEqual(before);
    });

    it('F8 T014 FR-011: без заголовка — как F4: EV-1 свои события, EV-3 события ребёнка → 404', async () => {
      const fixture = await setup();

      const list = await send(fixture, { method: 'GET', url: '/api/events' }, null);
      expect(list.json<{ events: { id: string }[] }>().events.map(({ id }) => id)).toEqual([
        fixture.managerEvent.id,
      ]);
      expectEnvelope(
        await send(fixture, { method: 'GET', url: `/api/events/${fixture.childEvent.id}` }, null),
        404,
        'NOT_FOUND',
      );
    });
  });

  describe('expectProfileIsolated (FR-033, AC-16; S-2, S-3)', () => {
    const CASES: readonly (readonly [ProfileScopedRoute, (target: TestEvent) => InjectOptions])[] =
      [
        ['GET /api/events', () => ({ method: 'GET', url: '/api/events' })],
        ['POST /api/events', () => ({ method: 'POST', url: '/api/events', payload: INPUT })],
        [
          'GET /api/events/:eventId',
          (target) => ({ method: 'GET', url: `/api/events/${target.id}` }),
        ],
        [
          'PUT /api/events/:eventId',
          (target) => ({ method: 'PUT', url: `/api/events/${target.id}`, payload: INPUT }),
        ],
        [
          'DELETE /api/events/:eventId',
          (target) => ({ method: 'DELETE', url: `/api/events/${target.id}` }),
        ],
      ];

    it.each(CASES)('F8 T014 FR-033, S-2: %s', async (route, request) => {
      const fixture = await setup();
      const withOrigin = (options: InjectOptions): InjectOptions => ({
        ...options,
        headers: { origin: ctx.config.appUrl },
      });

      await expectProfileIsolated({
        route,
        app: ctx.app,
        db: ctx.db,
        actorCookie: fixture.managerCookie,
        profiles: fixture.profiles,
        request: withOrigin(request(fixture.childEvent)),
        otherProfileRequests: route.includes(':')
          ? [fixture.siblingEvent, fixture.managerEvent].map((target) =>
              withOrigin(request(target)),
            )
          : [],
      });
    });
  });

  describe('порядок отказов (contracts/api.md, «Порядок отказов», EV-)', () => {
    const INVALID_HEADERS = [
      ['не UUID', () => 'not-a-uuid'],
      ['детский профиль другой семьи', (fixture: Fixture) => fixture.otherFamilyChild.profileId],
    ] as const;

    const ROUTES: readonly (readonly [string, boolean, (fixture: Fixture) => InjectOptions])[] = [
      ['EV-1', false, () => ({ method: 'GET', url: '/api/events' })],
      ['EV-2', true, () => ({ method: 'POST', url: '/api/events', payload: INPUT })],
      ['EV-3', false, (f) => ({ method: 'GET', url: `/api/events/${f.childEvent.id}` })],
      [
        'EV-4',
        true,
        (f) => ({ method: 'PUT', url: `/api/events/${f.childEvent.id}`, payload: INPUT }),
      ],
      ['EV-5', true, (f) => ({ method: 'DELETE', url: `/api/events/${f.childEvent.id}` })],
    ];

    describe.each(INVALID_HEADERS)('недопустимый заголовок: %s', (_title, headerOf) => {
      it.each(ROUTES)('F8 T014 R-4: %s без сессии → 401, не 404', async (_route, _m, request) => {
        const fixture = await setup();

        const response = await ctx.app.inject({
          ...request(fixture),
          headers: { origin: ctx.config.appUrl, [SELECTED_PROFILE_HEADER]: headerOf(fixture) },
        });

        expectEnvelope(response, 401, 'UNAUTHENTICATED');
      });

      it.each(ROUTES.filter(([, mutating]) => mutating))(
        'F8 T014 R-4: %s без Origin → 403 ORIGIN_NOT_ALLOWED, не 404',
        async (_route, _m, request) => {
          const fixture = await setup();

          const response = await ctx.app.inject({
            ...request(fixture),
            headers: {
              cookie: fixture.managerCookie,
              [SELECTED_PROFILE_HEADER]: headerOf(fixture),
            },
          });

          expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
        },
      );

      it('F8 T014 R-4: EV-2 с невалидным телом → 400 VALIDATION_ERROR, не 404', async () => {
        const fixture = await setup();

        const response = await send(
          fixture,
          { method: 'POST', url: '/api/events', payload: { ...INPUT, title: '' } },
          headerOf(fixture),
        );

        expectEnvelope(response, 400, 'VALIDATION_ERROR');
      });
    });

    it.each([
      ['EV-3', 'GET', undefined],
      ['EV-4', 'PUT', INPUT],
      ['EV-5', 'DELETE', undefined],
    ] as const)(
      'F8 T014 R-4: %s с заголовком ребёнка и не-UUID eventId → 404',
      async (_route, method, payload) => {
        const fixture = await setup();

        const response = await send(fixture, {
          method,
          url: '/api/events/not-a-uuid',
          ...(payload === undefined ? {} : { payload }),
        });

        expectEnvelope(response, 404, 'NOT_FOUND');
      },
    );
  });
});
