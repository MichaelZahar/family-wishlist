import { eventSchema, type Event } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createEvent,
  createFamily,
  createTwoFamilies,
  resetDb,
  sessionCookie,
  type TestFamily,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import {
  CHILD_ISOLATION_ACTORS,
  createChildIsolationFixture,
  expectChildIsolated,
  expectSiblingIsolated,
  injectAsManager,
} from '../../test/child-isolation.js';
import { expectIsolated } from '../../test/isolation.js';

// F4 T060, EV-3. Источник: specs/003-wishlists/tasks.md T060; spec.md US5, FR-028, FR-040…FR-042;
// contracts/api.md EV-3, «Изоляция»; research.md R-1, R-2, R-22; ✅ Q-41; N-SEC-02.

const EVENT_KEYS = Object.keys(eventSchema.shape).sort();
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

type Owner = { family: TestFamily; profileId: string };

describe('F4 T060 EV-3 GET /api/events/:eventId', () => {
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

  function getEvent(eventId: string, cookie?: string) {
    return ctx.app.inject({
      method: 'GET',
      url: `/api/events/${eventId}`,
      headers: cookie ? { cookie } : {},
    });
  }

  async function actor(): Promise<{ owner: Owner; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return {
      owner: { family, profileId: admin.profileId },
      cookie: await sessionCookie(ctx, admin),
    };
  }

  function expectEvent(response: TestResponse): Event {
    expect(response.statusCode).toBe(200);
    const body = response.json<Event>();

    expect(Object.keys(body).sort()).toEqual(EVENT_KEYS);
    expect(eventSchema.safeParse(body).success).toBe(true);

    return body;
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  it('F4 T060 FR-028: своё событие → 200 Event со значениями из БД; Cache-Control: no-store', async () => {
    const { owner, cookie } = await actor();
    const created = await createEvent(ctx, {
      ...owner,
      type: 'custom',
      title: 'Выпускной',
      date: '2030-06-25',
      yearly: false,
      createdAt: new Date('2026-05-01T10:20:30.456Z'),
    });

    const response = await getEvent(created.id, cookie);

    expect(expectEvent(response)).toEqual({
      id: created.id,
      type: 'custom',
      title: 'Выпускной',
      date: '2030-06-25',
      yearly: false,
      createdAt: '2026-05-01T10:20:30.456Z',
    });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  describe('изоляция (FR-040, FR-041, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T060 FR-040, ✅ Q-41: %s открывает событие %s своей семьи → 404; владелец → 200',
      async (actorRole, ownerRole) => {
        const { family, admin } = await createFamily(ctx);
        const member = await addMember(ctx, family);
        const users = { admin, member };
        const created = await createEvent(ctx, {
          family,
          profileId: users[ownerRole].profileId,
          title: 'Секретное событие',
        });

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[actorRole]),
          request: { method: 'GET', url: `/api/events/${created.id}` },
        });

        expect(response.body).not.toContain('Секретное событие');
        expectEvent(await getEvent(created.id, await sessionCookie(ctx, users[ownerRole])));
      },
    );

    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T060 FR-041, N-SEC-02: %s семьи А открывает событие %s семьи Б → 404; владелец → 200',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const created = await createEvent(ctx, {
          family: b.family,
          profileId: b[ownerRole].profileId,
          title: 'Секретное событие',
        });

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: { method: 'GET', url: `/api/events/${created.id}` },
        });

        expect(response.body).not.toContain('Секретное событие');
        expectEvent(await getEvent(created.id, await sessionCookie(ctx, b[ownerRole])));
      },
    );
  });

  describe('единый 404 и порядок отказов (FR-042, R-2, C19)', () => {
    it.each([
      ['несуществующий UUID', UNKNOWN_ID],
      ['не в формате UUID', 'not-a-uuid'],
    ])(
      'F4 T060 FR-042: eventId — %s → 404 NOT_FOUND; своё событие → 200',
      async (_title, rawId) => {
        const { owner, cookie } = await actor();
        const created = await createEvent(ctx, owner);

        expectNotFound(await getEvent(rawId, cookie));
        expectEvent(await getEvent(created.id, cookie));
      },
    );

    it('F4 T060 FR-042: ответы на несуществующий и не-UUID eventId равны', async () => {
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, owner);

      const first = await getEvent(UNKNOWN_ID, cookie);
      const second = await getEvent('not-a-uuid', cookie);

      expectNotFound(first);
      expect(second.body).toBe(first.body);
      // Контроль: роут есть — своё событие открывается.
      expectEvent(await getEvent(created.id, cookie));
    });

    it('F4 T060 R-2: без сессии → 401 UNAUTHENTICATED; владелец → 200', async () => {
      const { owner, cookie } = await actor();
      const created = await createEvent(ctx, owner);

      expectEnvelope(await getEvent(created.id), 401, 'UNAUTHENTICATED');
      expectEnvelope(await getEvent('not-a-uuid'), 401, 'UNAUTHENTICATED');
      expectEvent(await getEvent(created.id, cookie));
    });
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «События», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 EV-3 GET /api/events/:eventId: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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
    'F8 T036 AC-7, FR-032, permissions.md «События» «%s» ❌: EV-3, событие ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 200',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await createEvent(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        title: `Событие Р`,
      });
      const request = { method: 'GET' as const, url: `/api/events/${data.id}` };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(200);
    },
  );

  it('F8 T036 S-2, FR-033: EV-3, управляющий Р и Р2 — событие Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 200', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await createEvent(ctx, {
      family: fixture.family,
      profileId: fixture.sibling.profileId,
      title: `Событие Р2`,
    });
    const request = { method: 'GET' as const, url: `/api/events/${data.id}` };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(200);
  });
});
