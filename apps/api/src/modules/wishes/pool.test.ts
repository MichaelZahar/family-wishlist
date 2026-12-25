import { wishPoolResponseSchema, wishSchema, type WishPoolResponse } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wish } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createTwoFamilies,
  createWish,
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

// F2 T017. Источник: specs/002-wish-pool/tasks.md T017; spec.md US1 (сценарии 7, 8), Edge Cases
// («одинаковое время создания», «без цены и валюты»), FR-013, FR-014, FR-019, FR-030, FR-031;
// contracts/api.md W-1, `WishPoolResponse`; research.md R-3, R-13; data-model.md I-3.

const WISH_KEYS = Object.keys(wishSchema.shape).sort();

describe('F2 T017 W-1 GET /api/wishes, первая страница', () => {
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

  function getPool(cookie?: string) {
    return ctx.app.inject({
      method: 'GET',
      url: '/api/wishes',
      headers: cookie ? { cookie } : {},
    });
  }

  async function actor(): Promise<{ family: TestFamily; admin: TestUser; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return { family, admin, cookie: await sessionCookie(ctx, admin) };
  }

  function expectPool(response: TestResponse): WishPoolResponse {
    expect(response.statusCode).toBe(200);
    const body = response.json<WishPoolResponse>();

    expect(Object.keys(body).sort()).toEqual(['nextCursor', 'wishes']);
    expect(wishPoolResponseSchema.safeParse(body).success).toBe(true);

    return body;
  }

  it('F2 T017 FR-019, US1 сценарий 7: пустой пул → 200 { wishes: [], nextCursor: null }', async () => {
    const { cookie } = await actor();

    const body = expectPool(await getPool(cookie));

    expect(body).toEqual({ wishes: [], nextCursor: null });
  });

  it('F2 T017 FR-013, ✅ Q-29: желания по createdAt убыванию', async () => {
    const { family, admin, cookie } = await actor();
    const owner = { family, profileId: admin.profileId };
    const oldest = await createWish(ctx, {
      ...owner,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const newest = await createWish(ctx, {
      ...owner,
      createdAt: new Date('2026-03-01T00:00:00.000Z'),
    });
    const middle = await createWish(ctx, {
      ...owner,
      createdAt: new Date('2026-02-01T00:00:00.000Z'),
    });

    const body = expectPool(await getPool(cookie));

    expect(body.wishes.map((item) => item.id)).toEqual([newest.id, middle.id, oldest.id]);
    expect(body.nextCursor).toBeNull();
  });

  it('F2 T017 US1 сценарий 8, ✅ Q-29: созданное через W-2 желание — первое в пуле', async () => {
    const { family, admin, cookie } = await actor();
    const owner = { family, profileId: admin.profileId };
    const older = await createWish(ctx, { ...owner, createdAt: new Date(Date.now() - 60_000) });
    const old = await createWish(ctx, { ...owner, createdAt: new Date(Date.now() - 30_000) });

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/wishes',
      headers: { cookie, origin: ctx.config.appUrl },
      payload: { title: 'Новое желание' },
    });
    expect(created.statusCode).toBe(201);
    const createdId = created.json<{ id: string }>().id;

    const body = expectPool(await getPool(cookie));

    expect(body.wishes.map((item) => item.id)).toEqual([createdId, old.id, older.id]);
  });

  it('F2 T017 Edge Cases, R-3: при равном createdAt — по id убыванию; порядок одинаков в двух запросах', async () => {
    const { family, admin, cookie } = await actor();
    const createdAt = new Date('2026-06-01T12:00:00.123Z');
    const wishes = await Promise.all(
      [1, 2, 3, 4].map(() => createWish(ctx, { family, profileId: admin.profileId, createdAt })),
    );
    // Порядок uuid в Postgres — побайтовый, совпадает со сравнением строк в нижнем регистре.
    const expected = wishes.map((item) => item.id).sort((x, y) => (x < y ? 1 : x > y ? -1 : 0));

    const first = expectPool(await getPool(cookie));
    const second = expectPool(await getPool(cookie));

    expect(first.wishes.map((item) => item.id)).toEqual(expected);
    expect(second.wishes.map((item) => item.id)).toEqual(expected);
  });

  it('F2 T017 FR-014, C13, R-13: у каждого желания ключи ровно как в wishSchema; значения из БД', async () => {
    const { family, admin, cookie } = await actor();
    const full = await createWish(ctx, {
      family,
      profileId: admin.profileId,
      title: 'Наушники',
      description: 'Беспроводные',
      url: 'https://Example.test/A%20b/?q=1#x',
      price: '1500.5',
      currency: 'EUR',
      createdAt: new Date('2026-05-01T10:20:30.456Z'),
    });
    await createWish(ctx, {
      family,
      profileId: admin.profileId,
      createdAt: new Date('2026-04-01T00:00:00.000Z'),
    });

    const body = expectPool(await getPool(cookie));

    expect(body.wishes).toHaveLength(2);
    for (const item of body.wishes) {
      expect(Object.keys(item).sort()).toEqual(WISH_KEYS);
    }
    expect(body.wishes[0]).toEqual({
      id: full.id,
      title: 'Наушники',
      description: 'Беспроводные',
      url: 'https://Example.test/A%20b/?q=1#x',
      price: '1500.50',
      currency: 'EUR',
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
      createdAt: '2026-05-01T10:20:30.456Z',
      gifted: false,
    });
  });

  it('F2 T017 Edge Cases «без цены и валюты»: price: null, currency: null', async () => {
    const { family, admin, cookie } = await actor();
    const plain = await createWish(ctx, {
      family,
      profileId: admin.profileId,
      title: 'Абстрактное',
    });

    const body = expectPool(await getPool(cookie));

    expect(body.wishes).toEqual([
      {
        id: plain.id,
        title: 'Абстрактное',
        description: null,
        url: null,
        price: null,
        currency: null,
        imageUrl: null,
        store: null,
        parseStatus: 'not_parsed',
        createdAt: plain.createdAt.toISOString(),
        gifted: false,
      },
    ]);
  });

  it('F2 T017 I-3: удалённое желание (deletedAt) не показывается', async () => {
    const { family, admin, cookie } = await actor();
    const owner = { family, profileId: admin.profileId };
    const alive = await createWish(ctx, owner);
    await createWish(ctx, { ...owner, deletedAt: new Date() });

    const body = expectPool(await getPool(cookie));

    expect(body.wishes.map((item) => item.id)).toEqual([alive.id]);
  });

  it('F2 T017 FR-030: без сессии → 401 UNAUTHENTICATED; с сессией тот же запрос → 200', async () => {
    const { family, admin, cookie } = await actor();
    await createWish(ctx, { family, profileId: admin.profileId });

    expectEnvelope(await getPool(), 401, 'UNAUTHENTICATED');
    // Контроль: отказ дан проверкой сессии, а не отсутствием роута.
    expectPool(await getPool(cookie));
  });

  // F3 T012: specs/004-link-parsing/tasks.md T012; spec.md FR-011, FR-012, FR-020;
  // contracts/api.md W-1; research.md R-17, R-18; data-model.md I-8.
  it('F3 T012 FR-020: желание фабрики без полей F3 → imageUrl: null, store: null, parseStatus: "not_parsed"', async () => {
    const { family, admin, cookie } = await actor();
    const plain = await createWish(ctx, { family, profileId: admin.profileId });

    const body = expectPool(await getPool(cookie));

    expect(body.wishes).toHaveLength(1);
    expect(body.wishes[0]).toMatchObject({
      id: plain.id,
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
    });
  });

  it('F3 T012 FR-011, FR-012, R-17, C13, I-8: желание с полями F3 → значения из БД как сохранены; ключи ровно как в wishSchema', async () => {
    const { family, admin, cookie } = await actor();
    const parsed = await createWish(ctx, {
      family,
      profileId: admin.profileId,
      title: 'Лампа',
      url: 'https://shop.test/lamp',
      imageUrl: 'HTTPS://Img.test/A.png',
      store: 'Shop',
      parseStatus: 'success',
      createdAt: new Date('2026-05-02T00:00:00.000Z'),
    });

    const body = expectPool(await getPool(cookie));

    expect(body.wishes).toEqual([
      {
        id: parsed.id,
        title: 'Лампа',
        description: null,
        url: 'https://shop.test/lamp',
        price: null,
        currency: null,
        imageUrl: 'HTTPS://Img.test/A.png',
        store: 'Shop',
        parseStatus: 'success',
        createdAt: '2026-05-02T00:00:00.000Z',
        gifted: false,
      },
    ]);
    expect(Object.keys(body.wishes[0] ?? {}).sort()).toEqual(WISH_KEYS);
  });
});

// F2 T031. Источник: specs/002-wish-pool/tasks.md T031; spec.md US2 (✅ Q-28, сценарий 5),
// FR-026, FR-028; contracts/api.md W-1, W-2, «Общие правила» (поля вне схемы игнорируются);
// research.md R-1, R-18 (W-1, W-2 без параметра пути); data-model.md I-1; docs/nfr.md N-SEC-02.
describe('F2 T031 приватность пула: W-1, W-2 (US2)', () => {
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

  async function poolIds(cookie: string): Promise<string[]> {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/wishes',
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<WishPoolResponse>();
    expect(wishPoolResponseSchema.safeParse(body).success).toBe(true);

    return body.wishes.map((item) => item.id).sort();
  }

  it('F2 T031 ✅ Q-28, US2 сценарий 5, FR-026: два взрослых одной семьи — каждый в W-1 видит только свои желания', async () => {
    const { family, admin } = await createFamily(ctx);
    const member = await addMember(ctx, family);
    const adminWishes = await Promise.all(
      [1, 2].map(() => createWish(ctx, { family, profileId: admin.profileId })),
    );
    const memberWishes = await Promise.all(
      [1, 2, 3].map(() => createWish(ctx, { family, profileId: member.profileId })),
    );

    expect(await poolIds(await sessionCookie(ctx, admin))).toEqual(
      adminWishes.map((item) => item.id).sort(),
    );
    expect(await poolIds(await sessionCookie(ctx, member))).toEqual(
      memberWishes.map((item) => item.id).sort(),
    );
  });

  it('F2 T031 N-SEC-02, FR-028: желания другой семьи в W-1 отсутствуют, в том числе с familyId семьи Б в query-строке', async () => {
    const { a, b } = await createTwoFamilies(ctx);
    const own = await createWish(ctx, { family: a.family, profileId: a.admin.profileId });
    const foreign = await Promise.all([
      createWish(ctx, { family: b.family, profileId: b.admin.profileId }),
      createWish(ctx, { family: b.family, profileId: b.member.profileId }),
    ]);
    const cookie = await sessionCookie(ctx, a.admin);

    expect(await poolIds(cookie)).toEqual([own.id]);

    const withQuery = await ctx.app.inject({
      method: 'GET',
      url: `/api/wishes?familyId=${b.family.id}&ownerProfileId=${b.admin.profileId}`,
      headers: { cookie },
    });
    expect(withQuery.statusCode).toBe(200);
    expect(withQuery.json<WishPoolResponse>().wishes.map((item) => item.id)).toEqual([own.id]);

    // Контроль: желания семьи Б существуют и видны их владельцам.
    expect(await poolIds(await sessionCookie(ctx, b.admin))).toEqual([foreign[0].id]);
    expect(await poolIds(await sessionCookie(ctx, b.member))).toEqual([foreign[1].id]);
  });

  it('F2 T031 I-1, контракт «Общие правила»: W-2 с familyId и ownerProfileId другого профиля семьи создаёт желание в пуле актора', async () => {
    const { family, admin } = await createFamily(ctx);
    const member = await addMember(ctx, family);
    const memberCookie = await sessionCookie(ctx, member);

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/wishes',
      headers: { cookie: memberCookie, origin: ctx.config.appUrl },
      payload: { title: 'Чужой владелец', familyId: family.id, ownerProfileId: admin.profileId },
    });

    expect(created.statusCode).toBe(201);
    const createdId = created.json<{ id: string }>().id;
    const [row] = await ctx.db.select().from(wish).where(eq(wish.id, createdId));
    expect(row).toMatchObject({ familyId: family.id, ownerProfileId: member.profileId });
    expect(await poolIds(memberCookie)).toEqual([createdId]);
    expect(await poolIds(await sessionCookie(ctx, admin))).toEqual([]);
  });

  it('F2 T031 I-1, N-SEC-02: W-2 с familyId и ownerProfileId профиля другой семьи создаёт желание в пуле актора; в пуле семьи Б его нет', async () => {
    const { a, b } = await createTwoFamilies(ctx);
    const cookie = await sessionCookie(ctx, a.member);

    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/wishes',
      headers: { cookie, origin: ctx.config.appUrl },
      payload: { title: 'Чужая семья', familyId: b.family.id, ownerProfileId: b.member.profileId },
    });

    expect(created.statusCode).toBe(201);
    const createdId = created.json<{ id: string }>().id;
    const [row] = await ctx.db.select().from(wish).where(eq(wish.id, createdId));
    expect(row).toMatchObject({ familyId: a.family.id, ownerProfileId: a.member.profileId });
    expect(await poolIds(cookie)).toEqual([createdId]);
    expect(await poolIds(await sessionCookie(ctx, b.member))).toEqual([]);
  });
});

// F2 ревью T058. Источник: contracts/api.md «Уточнения»: `HEAD /wishes` создаёт Fastify для `GET`;
// поведение — как у `GET` без тела.
describe('F2 W-1 HEAD /api/wishes', () => {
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

  it('F2 W-1, contracts/api.md «Уточнения»: HEAD со своей сессией → 200 как GET, тело пустое', async () => {
    const { family, admin } = await createFamily(ctx);
    const own = await createWish(ctx, { family, profileId: admin.profileId, title: 'Для HEAD' });
    const cookie = await sessionCookie(ctx, admin);

    const get = await ctx.app.inject({ method: 'GET', url: '/api/wishes', headers: { cookie } });
    const head = await ctx.app.inject({ method: 'HEAD', url: '/api/wishes', headers: { cookie } });

    expect(get.statusCode).toBe(200);
    expect(get.body).toContain(own.title);
    expect(head.statusCode).toBe(get.statusCode);
    expect(head.body).toBe('');
    expect(head.headers['content-type']).toBe(get.headers['content-type']);
  });

  it('F2 W-1, FR-030: HEAD без сессии → 401, как GET, тело пустое', async () => {
    const get = await ctx.app.inject({ method: 'GET', url: '/api/wishes' });
    const head = await ctx.app.inject({ method: 'HEAD', url: '/api/wishes' });

    expect(get.statusCode).toBe(401);
    expect(head.statusCode).toBe(401);
    expect(head.body).toBe('');
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Пул желаний», столбцы «Член семьи»,
// «admin», «Управляющий». Список взрослого без управления не содержит данных ребёнка; с заголовком
// ребёнка — `404`. Список управляющего с заголовком Р — без данных Р2 (S-2).
describe('F8 T036 W-1 GET /api/wishes: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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

  const request = { method: 'GET' as const, url: '/api/wishes' };

  function idsOf(response: TestResponse): string[] {
    expect(response.statusCode).toBe(200);

    return response.json<{ wishes: { id: string }[] }>().wishes.map(({ id }) => id);
  }

  async function setup(): Promise<{
    fixture: ChildIsolationFixture;
    childId: string;
    siblingId: string;
  }> {
    const fixture = await createChildIsolationFixture(ctx);
    const child = await createWish(ctx, {
      family: fixture.family,
      profileId: fixture.child.profileId,
      title: 'Данные Р',
    });
    const sibling = await createWish(ctx, {
      family: fixture.family,
      profileId: fixture.sibling.profileId,
      title: 'Данные Р2',
    });

    return { fixture, childId: child.id, siblingId: sibling.id };
  }

  it.each(CHILD_ISOLATION_ACTORS)(
    'F8 T036 AC-7, FR-032, permissions.md «Пул желаний» «%s» ❌: W-1 без заголовка — желания детских профилей не видны; с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка — желания ребёнка',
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

  it('F8 T036 S-2, FR-033: W-1, управляющий Р и Р2 — с заголовком Р желания Р2 не видны; с заголовком Р2 — только желания Р2', async () => {
    const { fixture, childId, siblingId } = await setup();

    expect(idsOf(await injectAsManager(ctx.app, fixture, request))).toEqual([childId]);
    expect(
      idsOf(await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)),
    ).toEqual([siblingId]);
  });
});
