import {
  wishlistSchema,
  wishlistsResponseSchema,
  type WishlistsResponse,
} from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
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
  injectAsManager,
  withSelectedProfile,
  type ChildIsolationFixture,
} from '../../test/child-isolation.js';
import { expectIsolated } from '../../test/isolation.js';

// F4 T023, L-1. Источник: specs/003-wishlists/tasks.md T023; spec.md US1, FR-002, FR-003, FR-007;
// contracts/api.md L-1, `WishlistsResponse` (✅ Q-38); research.md R-1, R-4; data-model.md I-2.

const WISHLIST_KEYS = Object.keys(wishlistSchema.shape).sort();

describe('F4 T023 L-1 GET /api/wishlists', () => {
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

  function getList(cookie?: string) {
    return ctx.app.inject({
      method: 'GET',
      url: '/api/wishlists',
      headers: cookie ? { cookie } : {},
    });
  }

  async function actor(): Promise<{ family: TestFamily; admin: TestUser; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return { family, admin, cookie: await sessionCookie(ctx, admin) };
  }

  function expectList(response: TestResponse): WishlistsResponse {
    expect(response.statusCode).toBe(200);
    const body = response.json<WishlistsResponse>();

    expect(Object.keys(body)).toEqual(['wishlists']);
    expect(wishlistsResponseSchema.safeParse(body).success).toBe(true);
    for (const item of body.wishlists) {
      expect(Object.keys(item).sort()).toEqual(WISHLIST_KEYS);
    }

    return body;
  }

  it('F4 T023 FR-007: пустой список → 200 { wishlists: [] }', async () => {
    const { cookie } = await actor();

    expect(expectList(await getList(cookie))).toEqual({ wishlists: [] });
  });

  it('F4 T023 FR-002, ✅ Q-38: новые первыми — createdAt по убыванию', async () => {
    const { family, admin, cookie } = await actor();
    const owner = { family, profileId: admin.profileId };
    const oldest = await createWishlist(ctx, {
      ...owner,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const newest = await createWishlist(ctx, {
      ...owner,
      createdAt: new Date('2026-03-01T00:00:00.000Z'),
    });
    const middle = await createWishlist(ctx, {
      ...owner,
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
    });

    const body = expectList(await getList(cookie));

    expect(body.wishlists.map((item) => item.id)).toEqual([newest.id, middle.id, oldest.id]);
  });

  it('F4 T023 ✅ Q-38, R-4: при равном createdAt — по id убыванию', async () => {
    const { family, admin, cookie } = await actor();
    const createdAt = new Date('2026-06-01T12:00:00.123Z');
    const created = await Promise.all(
      [1, 2, 3, 4].map(() =>
        createWishlist(ctx, { family, profileId: admin.profileId, createdAt }),
      ),
    );
    const expected = created.map((item) => item.id).sort((x, y) => (x < y ? 1 : x > y ? -1 : 0));

    expect(expectList(await getList(cookie)).wishlists.map((item) => item.id)).toEqual(expected);
  });

  it('F4 T023 FR-003: элемент — id, title, event: null, createdAt из БД', async () => {
    const { family, admin, cookie } = await actor();
    const created = await createWishlist(ctx, {
      family,
      profileId: admin.profileId,
      title: 'На Новый год',
      createdAt: new Date('2026-05-01T10:20:30.456Z'),
    });

    expect(expectList(await getList(cookie)).wishlists).toEqual([
      {
        id: created.id,
        title: 'На Новый год',
        event: null,
        createdAt: '2026-05-01T10:20:30.456Z',
        // F5 T015, R-10: без доступов и ссылок вишлист не открыт.
        isOpen: false,
        // F9 T008, FR-006, FR-009: без события дня архива нет, вишлист активен.
        archivesOn: null,
        archive: null,
      },
    ]);
  });

  it('F4 T023 I-2, R-1: в списке только вишлисты актора — не другого участника семьи и не другой семьи', async () => {
    const { a, b } = await createTwoFamilies(ctx);
    const own = await createWishlist(ctx, { family: a.family, profileId: a.member.profileId });
    await createWishlist(ctx, { family: a.family, profileId: a.admin.profileId });
    await createWishlist(ctx, { family: b.family, profileId: b.member.profileId });

    const body = expectList(await getList(await sessionCookie(ctx, a.member)));

    expect(body.wishlists.map((item) => item.id)).toEqual([own.id]);
  });

  it('F4 T023 R-2: без сессии → 401 UNAUTHENTICATED; с сессией → 200', async () => {
    const { family, admin, cookie } = await actor();
    const created = await createWishlist(ctx, { family, profileId: admin.profileId });

    const response = await getList();

    expectEnvelope(response, 401, 'UNAUTHENTICATED');
    expect(response.body).not.toContain(created.title);
    expectList(await getList(cookie));
  });

  it('F4 T023 «Общие правила» F1: ответ 200 с Cache-Control: no-store', async () => {
    const { cookie } = await actor();

    const response = await getList(cookie);

    expectList(response);
    expect(response.headers['cache-control']).toBe('no-store');
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Вишлисты», столбцы «Член семьи»,
// «admin», «Управляющий». Список взрослого без управления не содержит данных ребёнка; с заголовком
// ребёнка — `404`. Список управляющего с заголовком Р — без данных Р2 (S-2).
describe('F8 T036 L-1 GET /api/wishlists: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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

  const request = { method: 'GET' as const, url: '/api/wishlists' };

  function idsOf(response: TestResponse): string[] {
    expect(response.statusCode).toBe(200);

    return response.json<{ wishlists: { id: string }[] }>().wishlists.map(({ id }) => id);
  }

  async function setup(): Promise<{
    fixture: ChildIsolationFixture;
    childId: string;
    siblingId: string;
  }> {
    const fixture = await createChildIsolationFixture(ctx);
    const child = await createWishlist(ctx, {
      family: fixture.family,
      profileId: fixture.child.profileId,
      title: 'Данные Р',
    });
    const sibling = await createWishlist(ctx, {
      family: fixture.family,
      profileId: fixture.sibling.profileId,
      title: 'Данные Р2',
    });

    return { fixture, childId: child.id, siblingId: sibling.id };
  }

  it.each(CHILD_ISOLATION_ACTORS)(
    'F8 T036 AC-7, FR-032, permissions.md «Вишлисты» «%s» ❌: L-1 без заголовка — вишлисты детских профилей не видны; с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка — вишлисты ребёнка',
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

  it('F8 T036 S-2, FR-033: L-1, управляющий Р и Р2 — с заголовком Р вишлисты Р2 не видны; с заголовком Р2 — только вишлисты Р2', async () => {
    const { fixture, childId, siblingId } = await setup();

    expect(idsOf(await injectAsManager(ctx.app, fixture, request))).toEqual([childId]);
    expect(
      idsOf(await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)),
    ).toEqual([siblingId]);
  });
});
