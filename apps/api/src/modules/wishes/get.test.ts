import { errorEnvelopeSchema, wishSchema, type Wish } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
  expectChildIsolated,
  expectSiblingIsolated,
  injectAsManager,
} from '../../test/child-isolation.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';

// F2 T030. Источник: specs/002-wish-pool/tasks.md T030; spec.md US2, FR-015, FR-026…FR-030;
// contracts/api.md W-3, «Общие правила», «Уточнения»; research.md R-1 («Перенос столбцов
// матрицы»: «Член семьи» ❌, «admin» ❌ — здесь, через `expectIsolated`), R-2, R-13, R-18;
// docs/nfr.md N-SEC-02; AC-7, AC-8. `assertCan` настоящий: проверка 403 — `forbidden.test.ts`.

const WISH_KEYS = Object.keys(wishSchema.shape).sort();
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
// Значения `wishId` вне формата UUID, уже в виде сегмента URL.
const NON_UUID_IDS = [
  ['слово', 'not-a-uuid'],
  ['число', '42'],
  ['UUID с лишним символом', `${UNKNOWN_ID}0`],
  ['UUID без дефисов', UNKNOWN_ID.replaceAll('-', '')],
  ['кавычка и SQL', encodeURIComponent("' OR 1=1 --")],
  // Граница `maxParamLength` Fastify: 100 символов ещё доходят до обработчика.
  ['100 символов', 'a'.repeat(100)],
] as const;
const LONG_ID = 'a'.repeat(101);

type Family = { family: TestFamily; admin: TestUser; member: TestUser };

describe('F2 T030 W-3 GET /api/wishes/:wishId', () => {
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

  function getWish(wishId: string, cookie?: string) {
    return ctx.app.inject({
      method: 'GET',
      url: `/api/wishes/${wishId}`,
      headers: cookie ? { cookie } : {},
    });
  }

  async function familyWithMember(): Promise<Family> {
    const { family, admin } = await createFamily(ctx);
    const member = await addMember(ctx, family);

    return { family, admin, member };
  }

  function expectWish(response: TestResponse): Wish {
    expect(response.statusCode).toBe(200);
    const body = response.json<Wish>();

    // Ключи ровно как в `wishSchema`: полей брони, familyId, ownerProfileId, deletedAt нет (C13, R-13).
    expect(Object.keys(body).sort()).toEqual(WISH_KEYS);
    expect(wishSchema.safeParse(body).success).toBe(true);

    return body;
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  describe('владелец (FR-015)', () => {
    it('F2 T030 FR-015, US2: владелец открывает своё желание → 200 Wish со всеми полями', async () => {
      const { family, member } = await familyWithMember();
      const full = await createWish(ctx, {
        family,
        profileId: member.profileId,
        title: 'Наушники',
        description: 'Беспроводные',
        url: 'https://Example.test/A%20b/?q=1#x',
        price: '1500.5',
        currency: 'EUR',
        createdAt: new Date('2026-05-01T10:20:30.456Z'),
      });

      const body = expectWish(await getWish(full.id, await sessionCookie(ctx, member)));

      expect(body).toEqual({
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

    it('F2 T030 FR-015, Edge Cases «без цены и валюты»: желание admin без необязательных полей → null', async () => {
      const { family, admin } = await createFamily(ctx);
      const plain = await createWish(ctx, {
        family,
        profileId: admin.profileId,
        title: 'Абстрактное',
      });

      const body = expectWish(await getWish(plain.id, await sessionCookie(ctx, admin)));

      expect(body).toEqual({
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
      });
    });

    it('F2 T030 «Общие правила» F1: ответ 200 с Cache-Control: no-store', async () => {
      const { family, admin } = await createFamily(ctx);
      const own = await createWish(ctx, { family, profileId: admin.profileId });

      const response = await getWish(own.id, await sessionCookie(ctx, admin));

      expectWish(response);
      expect(response.headers['cache-control']).toBe('no-store');
    });
  });

  // F3 T012: specs/004-link-parsing/tasks.md T012; spec.md FR-011, FR-012, FR-020;
  // contracts/api.md W-3; research.md R-17, R-18; data-model.md I-8.
  describe('F3 T012: imageUrl, store, parseStatus (FR-020, R-17, R-18)', () => {
    it('F3 T012 FR-020: желание фабрики без полей F3 → imageUrl: null, store: null, parseStatus: "not_parsed"', async () => {
      const { family, admin } = await createFamily(ctx);
      const plain = await createWish(ctx, {
        family,
        profileId: admin.profileId,
        url: 'https://shop.test/f2',
      });

      const body = expectWish(await getWish(plain.id, await sessionCookie(ctx, admin)));

      expect(body).toMatchObject({
        url: 'https://shop.test/f2',
        imageUrl: null,
        store: null,
        parseStatus: 'not_parsed',
      });
    });

    it('F3 T012 FR-011, FR-012, R-17, C13, I-8: желание с полями F3 → значения как сохранены, HTTPS://Img.test/A.png посимвольно', async () => {
      const { family, member } = await familyWithMember();
      const parsed = await createWish(ctx, {
        family,
        profileId: member.profileId,
        title: 'Лампа',
        url: 'https://shop.test/lamp',
        imageUrl: 'HTTPS://Img.test/A.png',
        store: 'Shop',
        parseStatus: 'partial',
        createdAt: new Date('2026-05-02T00:00:00.000Z'),
      });

      const body = expectWish(await getWish(parsed.id, await sessionCookie(ctx, member)));

      expect(body).toEqual({
        id: parsed.id,
        title: 'Лампа',
        description: null,
        url: 'https://shop.test/lamp',
        price: null,
        currency: null,
        imageUrl: 'HTTPS://Img.test/A.png',
        store: 'Shop',
        parseStatus: 'partial',
        createdAt: '2026-05-02T00:00:00.000Z',
        gifted: false,
      });
    });
  });

  describe('чужое желание в семье: столбцы «Член семьи» ❌, «admin» ❌ (AC-7, FR-027, R-1)', () => {
    it('F2 T030 AC-7, FR-027, permissions.md «Член семьи» ❌: member открывает желание admin своей семьи → 404, данных нет; admin → 200', async () => {
      const { family, admin, member } = await familyWithMember();
      const target = await createWish(ctx, { family, profileId: admin.profileId });

      const response = await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: await sessionCookie(ctx, member),
        request: { method: 'GET', url: `/api/wishes/${target.id}` },
      });

      expect(response.body).not.toContain(target.title);
      // Тот же запрос под владельцем проходит: 404 выше вызван чужим пулом, а не отсутствием роута.
      expect(expectWish(await getWish(target.id, await sessionCookie(ctx, admin))).id).toBe(
        target.id,
      );
    });

    it('F2 T030 AC-7, FR-027, permissions.md «admin» ❌: admin открывает желание member своей семьи → 404, данных нет; member → 200', async () => {
      const { family, admin, member } = await familyWithMember();
      const target = await createWish(ctx, { family, profileId: member.profileId });

      const response = await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: await sessionCookie(ctx, admin),
        request: { method: 'GET', url: `/api/wishes/${target.id}` },
      });

      expect(response.body).not.toContain(target.title);
      expect(expectWish(await getWish(target.id, await sessionCookie(ctx, member))).id).toBe(
        target.id,
      );
    });
  });

  describe('изоляция семей (AC-8, FR-028, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
      ['admin', 'admin'],
      ['member', 'member'],
    ] as const)(
      'F2 T030 AC-8, FR-028, N-SEC-02: %s семьи А открывает желание %s семьи Б → 404, данных нет; владелец → 200',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const owner = b[ownerRole];
        const target = await createWish(ctx, { family: b.family, profileId: owner.profileId });

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: { method: 'GET', url: `/api/wishes/${target.id}` },
        });

        expect(response.body).not.toContain(target.title);
        expect(expectWish(await getWish(target.id, await sessionCookie(ctx, owner))).id).toBe(
          target.id,
        );
      },
    );

    it('F2 T030 N-SEC-02: familyId и profileId семьи Б в query-строке не открывают её желание', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const target = await createWish(ctx, { family: b.family, profileId: b.admin.profileId });
      const url = `/api/wishes/${target.id}?familyId=${b.family.id}&ownerProfileId=${b.admin.profileId}`;

      await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: await sessionCookie(ctx, a.admin),
        request: { method: 'GET', url },
      });

      const owner = await ctx.app.inject({
        method: 'GET',
        url,
        headers: { cookie: await sessionCookie(ctx, b.admin) },
      });
      expect(expectWish(owner).id).toBe(target.id);
    });
  });

  describe('единый 404 (FR-029, R-2)', () => {
    it('F2 T030 FR-029: несуществующий UUID → 404 NOT_FOUND; своё желание → 200', async () => {
      const { family, admin } = await createFamily(ctx);
      const own = await createWish(ctx, { family, profileId: admin.profileId });
      const cookie = await sessionCookie(ctx, admin);
      const before = await dbSnapshot(ctx.db);

      expectNotFound(await getWish(UNKNOWN_ID, cookie));
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectWish(await getWish(own.id, cookie));
    });

    it.each(NON_UUID_IDS)(
      'F2 T030 FR-029, R-2: wishId не в формате UUID (%s) → 404 NOT_FOUND; своё желание → 200',
      async (_title, rawId) => {
        const { family, admin } = await createFamily(ctx);
        const own = await createWish(ctx, { family, profileId: admin.profileId });
        const cookie = await sessionCookie(ctx, admin);
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await getWish(rawId, cookie));
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expectWish(await getWish(own.id, cookie));
      },
    );

    it('F2 T030 FR-029, I-3: удалённое желание владельца → 404 NOT_FOUND', async () => {
      const { family, admin } = await createFamily(ctx);
      const deleted = await createWish(ctx, {
        family,
        profileId: admin.profileId,
        deletedAt: new Date(),
      });
      const alive = await createWish(ctx, { family, profileId: admin.profileId });
      const cookie = await sessionCookie(ctx, admin);

      expectNotFound(await getWish(deleted.id, cookie));
      expectWish(await getWish(alive.id, cookie));
    });

    it('F2 T030 FR-029, ✅ Q-27, ✅ Q-30: тела ответов на чужое в семье, чужой семьи, несуществующее, удалённое и не-UUID желание равны', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const ownerInFamily = await createWish(ctx, {
        family: a.family,
        profileId: a.admin.profileId,
      });
      const otherFamily = await createWish(ctx, { family: b.family, profileId: b.admin.profileId });
      const deleted = await createWish(ctx, {
        family: a.family,
        profileId: a.member.profileId,
        deletedAt: new Date(),
      });
      const cookie = await sessionCookie(ctx, a.member);

      const responses = [
        await getWish(ownerInFamily.id, cookie),
        await getWish(otherFamily.id, cookie),
        await getWish(UNKNOWN_ID, cookie),
        await getWish(deleted.id, cookie),
        await getWish('not-a-uuid', cookie),
      ];

      for (const response of responses) {
        expectNotFound(response);
      }
      expect(new Set(responses.map((response) => response.body)).size).toBe(1);
    });
  });

  describe('порядок отказов (R-2, C19)', () => {
    it('F2 T030 FR-030: без сессии → 401 UNAUTHENTICATED; владелец с сессией → 200', async () => {
      const { family, admin } = await createFamily(ctx);
      const own = await createWish(ctx, { family, profileId: admin.profileId });

      const response = await getWish(own.id);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(response.body).not.toContain(own.title);
      expectWish(await getWish(own.id, await sessionCookie(ctx, admin)));
    });

    it.each([
      ['не в формате UUID', 'not-a-uuid'],
      ['несуществующий UUID', UNKNOWN_ID],
    ])(
      'F2 T030 C19, R-2: wishId %s без сессии → 401, а не 404: сессия проверяется до формата и поиска',
      async (_title, rawId) => {
        expectEnvelope(await getWish(rawId), 401, 'UNAUTHENTICATED');
      },
    );

    // contracts/api.md W-3, «Уточнения»: параметр длиннее `maxParamLength` (100) отклоняет
    // маршрутизатор до обработчика — ошибка клиента F1 `400 VALIDATION_ERROR`, `fields: []`.
    it.each([
      ['с сессией', true],
      ['без сессии', false],
    ])(
      'F2 T030 contracts/api.md W-3: wishId 101 символ %s → 400 VALIDATION_ERROR с fields: [], без эха параметра',
      async (_title, withSession) => {
        const { admin } = await createFamily(ctx);
        const cookie = withSession ? await sessionCookie(ctx, admin) : undefined;
        const before = await dbSnapshot(ctx.db);

        const response = await getWish(LONG_ID, cookie);
        const body = response.json<Record<string, unknown>>();

        expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
        expect(response.statusCode).toBe(400);
        expect(body).toEqual({
          error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR', fields: [] },
        });
        expect(response.body).not.toContain(LONG_ID);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  });
});

// F2 ревью T058. Источник: contracts/api.md «Уточнения»: `HEAD /wishes/:wishId` создаёт Fastify
// для `GET`; поведение — как у `GET` без тела. Чужое желание — 404, как у GET (FR-029).
describe('F2 W-3 HEAD /api/wishes/:wishId', () => {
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

  function send(method: 'GET' | 'HEAD', wishId: string, cookie: string) {
    return ctx.app.inject({ method, url: `/api/wishes/${wishId}`, headers: { cookie } });
  }

  it('F2 W-3, FR-015: HEAD своего желания → 200 как GET, тело пустое', async () => {
    const { a } = await createTwoFamilies(ctx);
    const own = await createWish(ctx, { family: a.family, profileId: a.member.profileId });
    const cookie = await sessionCookie(ctx, a.member);

    const get = await send('GET', own.id, cookie);
    const head = await send('HEAD', own.id, cookie);

    expect(get.statusCode).toBe(200);
    expect(head.statusCode).toBe(200);
    expect(head.body).toBe('');
    expect(head.headers['content-type']).toBe(get.headers['content-type']);
  });

  it.each([
    ['желание другого профиля семьи', 'sameFamily'],
    ['желание другой семьи', 'otherFamily'],
  ] as const)(
    'F2 W-3, FR-029, N-SEC-02: HEAD, %s → 404 как GET, тело пустое, БД без изменений',
    async (_title, key) => {
      const { a, b } = await createTwoFamilies(ctx);
      const foreign = {
        sameFamily: await createWish(ctx, { family: a.family, profileId: a.admin.profileId }),
        otherFamily: await createWish(ctx, { family: b.family, profileId: b.admin.profileId }),
      }[key];
      const cookie = await sessionCookie(ctx, a.member);
      const before = await dbSnapshot(ctx.db);

      const get = await send('GET', foreign.id, cookie);
      const head = await send('HEAD', foreign.id, cookie);

      expect(get.statusCode).toBe(404);
      expect(head.statusCode).toBe(404);
      expect(head.body).toBe('');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    },
  );
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Пул желаний», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 W-3 GET /api/wishes/:wishId: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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
    'F8 T036 AC-7, FR-032, permissions.md «Пул желаний» «%s» ❌: W-3, желание ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 200',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await createWish(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        title: `Желание Р`,
      });
      const request = { method: 'GET' as const, url: `/api/wishes/${data.id}` };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(200);
    },
  );

  it('F8 T036 S-2, FR-033: W-3, управляющий Р и Р2 — желание Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 200', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await createWish(ctx, {
      family: fixture.family,
      profileId: fixture.sibling.profileId,
      title: `Желание Р2`,
    });
    const request = { method: 'GET' as const, url: `/api/wishes/${data.id}` };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(200);
  });
});
