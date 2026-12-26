import { errorEnvelopeSchema, wishlistSchema, type Wishlist } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createEvent,
  createFamily,
  createTwoFamilies,
  createWishlist,
  resetDb,
  sessionCookie,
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

// F4 T024, L-3. Источник: specs/003-wishlists/tasks.md T024; spec.md US1, US2, FR-003,
// FR-040…FR-042; contracts/api.md L-3, «Общие правила», «Уточнения», «Изоляция»; research.md
// R-1 (столбцы «Член семьи» ❌, «admin» ❌ — здесь, через `expectIsolated`), R-2; docs/nfr.md
// N-SEC-02; AC-13, AC-14; C19. `assertCan` настоящий.

const WISHLIST_KEYS = Object.keys(wishlistSchema.shape).sort();
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const NON_UUID_IDS = [
  ['слово', 'not-a-uuid'],
  ['число', '42'],
  ['UUID с лишним символом', `${UNKNOWN_ID}0`],
  ['кавычка и SQL', encodeURIComponent("' OR 1=1 --")],
  ['100 символов', 'a'.repeat(100)],
] as const;
const LONG_ID = 'a'.repeat(101);

type Family = { family: TestFamily; admin: TestUser; member: TestUser };

describe('F4 T024 L-3 GET /api/wishlists/:wishlistId', () => {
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

  function getWishlist(wishlistId: string, cookie?: string) {
    return ctx.app.inject({
      method: 'GET',
      url: `/api/wishlists/${wishlistId}`,
      headers: cookie ? { cookie } : {},
    });
  }

  async function familyWithMember(): Promise<Family> {
    const { family, admin } = await createFamily(ctx);
    const member = await addMember(ctx, family);

    return { family, admin, member };
  }

  function expectWishlist(response: TestResponse): Wishlist {
    expect(response.statusCode).toBe(200);
    const body = response.json<Wishlist>();

    expect(Object.keys(body).sort()).toEqual(WISHLIST_KEYS);
    expect(wishlistSchema.safeParse(body).success).toBe(true);

    return body;
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  describe('владелец', () => {
    it('F4 T024 FR-003: владелец → 200 Wishlist', async () => {
      const { family, member } = await familyWithMember();
      const own = await createWishlist(ctx, {
        family,
        profileId: member.profileId,
        title: 'На день рождения',
        createdAt: new Date('2026-05-01T10:20:30.456Z'),
      });

      const response = await getWishlist(own.id, await sessionCookie(ctx, member));

      expect(expectWishlist(response)).toEqual({
        id: own.id,
        title: 'На день рождения',
        event: null,
        createdAt: '2026-05-01T10:20:30.456Z',
        // F5 T015, R-10: без доступов и ссылок вишлист не открыт.
        isOpen: false,
        // F9 T008, FR-006, FR-009: без события дня архива нет, вишлист активен.
        archivesOn: null,
        archive: null,
      });
      expect(response.headers['cache-control']).toBe('no-store');
    });

    // F9 T008: specs/011-gift-history/contracts/api.md, «Типы»; FR-006, FR-009. День архива далёкий:
    // результат не зависит от даты прогона.
    it('F9 T008 FR-006: активный с событием — archivesOn, archive: null; без события day архива не действует', async () => {
      const { family, member } = await familyWithMember();
      const owner = { family, profileId: member.profileId };
      const event = await createEvent(ctx, { ...owner, date: '2090-06-15', yearly: false });
      const bound = await createWishlist(ctx, {
        ...owner,
        eventId: event.id,
        archiveOn: '2090-06-22',
      });
      const unbound = await createWishlist(ctx, { ...owner, archiveOn: '2090-06-22' });
      const cookie = await sessionCookie(ctx, member);

      expect(expectWishlist(await getWishlist(bound.id, cookie))).toMatchObject({
        event: { id: event.id },
        archivesOn: '2090-06-22',
        archive: null,
      });
      expect(expectWishlist(await getWishlist(unbound.id, cookie))).toMatchObject({
        event: null,
        archivesOn: null,
        archive: null,
      });
    });

    it('F9 T008 FR-009, FR-026: архивный — archive с названием события и датой наступления, event и archivesOn: null', async () => {
      const { family, member } = await familyWithMember();
      const archived = await createWishlist(ctx, {
        family,
        profileId: member.profileId,
        archived: { eventTitle: 'Юбилей', eventDate: '2026-03-15' },
      });

      expect(
        expectWishlist(await getWishlist(archived.id, await sessionCookie(ctx, member))),
      ).toMatchObject({
        id: archived.id,
        event: null,
        archivesOn: null,
        archive: { eventTitle: 'Юбилей', eventDate: '2026-03-15' },
      });
    });
  });

  describe('чужой вишлист в семье: столбцы «Член семьи» ❌, «admin» ❌ (AC-13, ✅ Q-41, R-1)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T024 AC-13, FR-040, ✅ Q-41: %s открывает вишлист %s своей семьи → 404, данных нет; владелец → 200',
      async (actorRole, ownerRole) => {
        const members = await familyWithMember();
        const owner = members[ownerRole];
        const target = await createWishlist(ctx, {
          family: members.family,
          profileId: owner.profileId,
        });

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, members[actorRole]),
          request: { method: 'GET', url: `/api/wishlists/${target.id}` },
        });

        expect(response.body).not.toContain(target.title);
        // Тот же запрос под владельцем проходит: 404 выше — из-за области, а не отсутствия роута.
        expect(
          expectWishlist(await getWishlist(target.id, await sessionCookie(ctx, owner))).id,
        ).toBe(target.id);
      },
    );
  });

  describe('изоляция семей (AC-14, FR-041, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
      ['admin', 'admin'],
      ['member', 'member'],
    ] as const)(
      'F4 T024 AC-14, N-SEC-02: %s семьи А открывает вишлист %s семьи Б → 404, данных нет; владелец → 200',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const owner = b[ownerRole];
        const target = await createWishlist(ctx, { family: b.family, profileId: owner.profileId });

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: { method: 'GET', url: `/api/wishlists/${target.id}` },
        });

        expect(response.body).not.toContain(target.title);
        expect(
          expectWishlist(await getWishlist(target.id, await sessionCookie(ctx, owner))).id,
        ).toBe(target.id);
      },
    );
  });

  describe('единый 404 (FR-042, R-2)', () => {
    it('F4 T024 FR-042: несуществующий UUID → 404 NOT_FOUND; свой вишлист → 200', async () => {
      const { family, admin } = await createFamily(ctx);
      const own = await createWishlist(ctx, { family, profileId: admin.profileId });
      const cookie = await sessionCookie(ctx, admin);

      expectNotFound(await getWishlist(UNKNOWN_ID, cookie));
      expectWishlist(await getWishlist(own.id, cookie));
    });

    it.each(NON_UUID_IDS)(
      'F4 T024 FR-042, R-2: wishlistId не в формате UUID (%s) → 404 NOT_FOUND; свой вишлист → 200',
      async (_title, rawId) => {
        const { family, admin } = await createFamily(ctx);
        const own = await createWishlist(ctx, { family, profileId: admin.profileId });
        const cookie = await sessionCookie(ctx, admin);
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await getWishlist(rawId, cookie));
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expectWishlist(await getWishlist(own.id, cookie));
      },
    );

    it('F4 T024 FR-042: тела ответов на чужой в семье, чужой семьи, несуществующий и не-UUID вишлист равны', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const inFamily = await createWishlist(ctx, {
        family: a.family,
        profileId: a.admin.profileId,
      });
      const otherFamily = await createWishlist(ctx, {
        family: b.family,
        profileId: b.admin.profileId,
      });
      const cookie = await sessionCookie(ctx, a.member);

      const responses = [
        await getWishlist(inFamily.id, cookie),
        await getWishlist(otherFamily.id, cookie),
        await getWishlist(UNKNOWN_ID, cookie),
        await getWishlist('not-a-uuid', cookie),
      ];

      for (const response of responses) expectNotFound(response);
      expect(new Set(responses.map((response) => response.body)).size).toBe(1);

      // Контроль: роут есть — свой вишлист открывается.
      const own = await createWishlist(ctx, { family: a.family, profileId: a.member.profileId });
      expectWishlist(await getWishlist(own.id, cookie));
    });
  });

  describe('порядок отказов (R-2, C19)', () => {
    it('F4 T024 R-2: без сессии → 401 UNAUTHENTICATED; владелец → 200', async () => {
      const { family, admin } = await createFamily(ctx);
      const own = await createWishlist(ctx, { family, profileId: admin.profileId });

      const response = await getWishlist(own.id);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(response.body).not.toContain(own.title);
      expectWishlist(await getWishlist(own.id, await sessionCookie(ctx, admin)));
    });

    it.each([
      ['не в формате UUID', 'not-a-uuid'],
      ['несуществующий UUID', UNKNOWN_ID],
    ])('F4 T024 C19, R-2: wishlistId %s без сессии → 401, а не 404', async (_title, rawId) => {
      expectEnvelope(await getWishlist(rawId), 401, 'UNAUTHENTICATED');
    });

    it.each([
      ['с сессией', true],
      ['без сессии', false],
    ])(
      'F4 T024 contracts/api.md «Уточнения»: wishlistId 101 символ %s → 400 VALIDATION_ERROR, fields: [], без эха',
      async (_title, withSession) => {
        const { admin } = await createFamily(ctx);
        const cookie = withSession ? await sessionCookie(ctx, admin) : undefined;

        const response = await getWishlist(LONG_ID, cookie);
        const body = response.json<Record<string, unknown>>();

        expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
        expect(response.statusCode).toBe(400);
        expect(body).toEqual({
          error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR', fields: [] },
        });
        expect(response.body).not.toContain(LONG_ID);
      },
    );
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Вишлисты», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 L-3 GET /api/wishlists/:wishlistId: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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
    'F8 T036 AC-7, FR-032, permissions.md «Вишлисты» «%s» ❌: L-3, вишлист ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 200',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await createWishlist(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        title: `Вишлист Р`,
      });
      const request = { method: 'GET' as const, url: `/api/wishlists/${data.id}` };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(200);
    },
  );

  it('F8 T036 S-2, FR-033: L-3, управляющий Р и Р2 — вишлист Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 200', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await createWishlist(ctx, {
      family: fixture.family,
      profileId: fixture.sibling.profileId,
      title: `Вишлист Р2`,
    });
    const request = { method: 'GET' as const, url: `/api/wishlists/${data.id}` };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(200);
  });
});
