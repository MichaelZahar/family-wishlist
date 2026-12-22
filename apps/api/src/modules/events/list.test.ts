import { eventSchema, eventsResponseSchema, type EventsResponse } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  createEvent,
  createFamily,
  createTwoFamilies,
  resetDb,
  sessionCookie,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import {
  CHILD_ISOLATION_ACTORS,
  createChildIsolationFixture,
  injectAsManager,
  withSelectedProfile,
  type ChildIsolationFixture,
} from '../../test/child-isolation.js';
import { expectIsolated } from '../../test/isolation.js';

// F4 T059, EV-1. Источник: specs/003-wishlists/tasks.md T059; spec.md US2 (сценарий 6), US5,
// FR-028, FR-039; contracts/api.md EV-1, `EventsResponse`; research.md R-1, R-4; ✅ Q-40, ✅ Q-43;
// C13.

const EVENT_KEYS = Object.keys(eventSchema.shape).sort();

describe('F4 T059 EV-1 GET /api/events', () => {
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

  function getEvents(cookie?: string) {
    return ctx.app.inject({ method: 'GET', url: '/api/events', headers: cookie ? { cookie } : {} });
  }

  function expectList(response: TestResponse): EventsResponse {
    expect(response.statusCode).toBe(200);
    const body = response.json<EventsResponse>();

    expect(Object.keys(body)).toEqual(['events']);
    expect(eventsResponseSchema.safeParse(body).success).toBe(true);
    for (const item of body.events) {
      // Ключи ровно как в `eventSchema`: familyId, profileId — нет (C13).
      expect(Object.keys(item).sort()).toEqual(EVENT_KEYS);
    }

    return body;
  }

  it('F4 T059 FR-028: событий нет → 200 { events: [] }; Cache-Control: no-store', async () => {
    const { admin } = await createFamily(ctx);

    const response = await getEvents(await sessionCookie(ctx, admin));

    expect(expectList(response)).toEqual({ events: [] });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('F4 T059 ✅ Q-43: новые первыми — createdAt убывает, при равенстве id убывает', async () => {
    const { family, admin } = await createFamily(ctx);
    const owner = { family, profileId: admin.profileId };
    const oldest = await createEvent(ctx, {
      ...owner,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const sameTime = new Date('2026-03-01T00:00:00.000Z');
    const tied = await Promise.all(
      [1, 2].map(() => createEvent(ctx, { ...owner, createdAt: sameTime })),
    );
    const tiedIds = tied.map((item) => item.id).sort((x, y) => (x < y ? 1 : x > y ? -1 : 0));

    const body = expectList(await getEvents(await sessionCookie(ctx, admin)));

    expect(body.events.map((item) => item.id)).toEqual([...tiedIds, oldest.id]);
  });

  it('F4 T059 FR-028: элемент — значения события из БД', async () => {
    const { family, admin } = await createFamily(ctx);
    const created = await createEvent(ctx, {
      family,
      profileId: admin.profileId,
      type: 'anniversary',
      title: 'Годовщина свадьбы',
      date: '2015-08-20',
      yearly: false,
      createdAt: new Date('2026-05-01T10:20:30.456Z'),
    });

    expect(expectList(await getEvents(await sessionCookie(ctx, admin))).events).toEqual([
      {
        id: created.id,
        type: 'anniversary',
        title: 'Годовщина свадьбы',
        date: '2015-08-20',
        yearly: false,
        createdAt: '2026-05-01T10:20:30.456Z',
      },
    ]);
  });

  it('F4 T059 ✅ Q-40, US2-6, FR-039: member и admin одной семьи видят только свои события; событий другой семьи нет', async () => {
    const { a, b } = await createTwoFamilies(ctx);
    const memberEvent = await createEvent(ctx, { family: a.family, profileId: a.member.profileId });
    const adminEvent = await createEvent(ctx, { family: a.family, profileId: a.admin.profileId });
    const foreignAdmin = await createEvent(ctx, { family: b.family, profileId: b.admin.profileId });
    const foreignMember = await createEvent(ctx, {
      family: b.family,
      profileId: b.member.profileId,
    });

    const ids = async (user: typeof a.admin) =>
      expectList(await getEvents(await sessionCookie(ctx, user))).events.map((item) => item.id);

    expect(await ids(a.member)).toEqual([memberEvent.id]);
    expect(await ids(a.admin)).toEqual([adminEvent.id]);
    expect(await ids(b.admin)).toEqual([foreignAdmin.id]);
    expect(await ids(b.member)).toEqual([foreignMember.id]);
  });

  it('F4 T059 R-2: без сессии → 401 UNAUTHENTICATED', async () => {
    const { family, admin } = await createFamily(ctx);
    await createEvent(ctx, { family, profileId: admin.profileId });

    expectEnvelope(await getEvents(), 401, 'UNAUTHENTICATED');
    // Контроль: роут есть — с сессией 200.
    expect(expectList(await getEvents(await sessionCookie(ctx, admin))).events).toHaveLength(1);
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «События», столбцы «Член семьи»,
// «admin», «Управляющий». Список взрослого без управления не содержит данных ребёнка; с заголовком
// ребёнка — `404`. Список управляющего с заголовком Р — без данных Р2 (S-2).
describe('F8 T036 EV-1 GET /api/events: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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

  const request = { method: 'GET' as const, url: '/api/events' };

  function idsOf(response: TestResponse): string[] {
    expect(response.statusCode).toBe(200);

    return response.json<{ events: { id: string }[] }>().events.map(({ id }) => id);
  }

  async function setup(): Promise<{
    fixture: ChildIsolationFixture;
    childId: string;
    siblingId: string;
  }> {
    const fixture = await createChildIsolationFixture(ctx);
    const child = await createEvent(ctx, {
      family: fixture.family,
      profileId: fixture.child.profileId,
      title: 'Данные Р',
    });
    const sibling = await createEvent(ctx, {
      family: fixture.family,
      profileId: fixture.sibling.profileId,
      title: 'Данные Р2',
    });

    return { fixture, childId: child.id, siblingId: sibling.id };
  }

  it.each(CHILD_ISOLATION_ACTORS)(
    'F8 T036 AC-7, FR-032, permissions.md «События» «%s» ❌: EV-1 без заголовка — события детских профилей не видны; с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка — события ребёнка',
    async (_cell, actor) => {
      const { fixture, childId, siblingId } = await setup();

      const own = await ctx.app.inject({ ...request, headers: { cookie: fixture.cookies[actor] } });
      const ids = idsOf(own);

      expect(ids).not.toContain(childId);
      expect(ids).not.toContain(siblingId);
      expect(own.body).not.toContain('Данные Р');

      // Без заголовка список — свой (выше); с заголовком ребёнка без управления — 404.
      await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: fixture.cookies[actor],
        request: withSelectedProfile(request, fixture.child.profileId),
      });

      expect(idsOf(await injectAsManager(ctx.app, fixture, request))).toEqual([childId]);
    },
  );

  it('F8 T036 S-2, FR-033: EV-1, управляющий Р и Р2 — с заголовком Р события Р2 не видны; с заголовком Р2 — только события Р2', async () => {
    const { fixture, childId, siblingId } = await setup();

    expect(idsOf(await injectAsManager(ctx.app, fixture, request))).toEqual([childId]);
    expect(
      idsOf(await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)),
    ).toEqual([siblingId]);
  });
});
