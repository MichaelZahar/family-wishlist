import {
  errorEnvelopeSchema,
  wishPoolResponseSchema,
  wishSchema,
  type ErrorEnvelope,
  type Wish,
  type WishPoolResponse,
} from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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
  type TestWish,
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
import {
  BOM,
  DESCRIPTION_WITH_INVISIBLE,
  KEPT_TITLE,
  MIXED_TITLE,
  MIXED_TITLE_CLEAN,
  ONLY_INVISIBLE,
  ZWSP,
} from '../../test/invisible.js';

// F2 T036. Источник: specs/002-wish-pool/tasks.md T036; spec.md US3 (сценарии 1–3), Edge Cases
// («две вкладки», «цена без валюты»), FR-006…FR-012, FR-020, FR-021, FR-024, FR-027…FR-030,
// FR-033, SC-003, SC-004, SC-005; contracts/api.md W-4, «Общие правила», «Уточнения», «Примеры
// ошибок валидации»; research.md R-1 («Член семьи» ❌, «admin» ❌ — здесь, через
// `expectIsolated`), R-2, R-10, R-12, R-13, R-18, R-20 (S-1); data-model.md I-4; AC-4, AC-6…AC-8.
// `assertCan` настоящий: проверка 403 FORBIDDEN — `forbidden.test.ts`.
// F3 T012. Источник: specs/004-link-parsing/tasks.md T012; spec.md FR-011…FR-015;
// contracts/api.md W-4, «Уточнения»; research.md R-17, R-18; data-model.md I-5, I-6, I-8.

const FOREIGN_ORIGIN = 'https://evil.example.com';
const WISH_KEYS = Object.keys(wishSchema.shape).sort();
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const LONG_ID = 'a'.repeat(101);
const OLD_IMAGE_URL = 'https://img.example.test/old.png';
const NEW_VALUES = {
  title: 'Новое название',
  description: 'Новое описание',
  url: 'https://Example.test/New%20path/?q=2#y',
  price: '2500.5',
  currency: 'USD',
};

type SendOptions = {
  cookie?: string;
  // `undefined` — Origin приложения, `null` — без заголовка.
  origin?: string | null;
};

type Family = { family: TestFamily; admin: TestUser; member: TestUser };

describe('F2 T036 W-4 PUT /api/wishes/:wishId', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function putWish(wishId: string, payload: unknown, options: SendOptions = {}) {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method: 'PUT',
      url: `/api/wishes/${wishId}`,
      headers,
      payload: payload as object,
    });
  }

  function putRequest(wishId: string, payload: unknown) {
    return {
      method: 'PUT' as const,
      url: `/api/wishes/${wishId}`,
      headers: { origin: ctx.config.appUrl },
      payload: payload as object,
    };
  }

  async function row(id: string) {
    const [found] = await ctx.db.select().from(wish).where(eq(wish.id, id));

    return found;
  }

  async function poolIds(cookie: string): Promise<string[]> {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/wishes',
      headers: { cookie },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<WishPoolResponse>();
    expect(wishPoolResponseSchema.safeParse(body).success).toBe(true);

    return body.wishes.map((item) => item.id);
  }

  async function familyWithMember(): Promise<Family> {
    const { family, admin } = await createFamily(ctx);
    const member = await addMember(ctx, family);

    return { family, admin, member };
  }

  // Желание admin со всеми полями: полная замена (R-10) видна на каждом необязательном поле.
  async function ownFullWish(): Promise<{
    family: TestFamily;
    admin: TestUser;
    target: TestWish;
    cookie: string;
  }> {
    const { family, admin } = await createFamily(ctx);
    const target = await createWish(ctx, {
      family,
      profileId: admin.profileId,
      title: 'Старое название',
      description: 'Старое описание',
      url: 'https://example.test/old',
      price: '100',
      currency: 'EUR',
      imageUrl: OLD_IMAGE_URL,
      store: 'Old Shop',
      parseStatus: 'success',
      createdAt: new Date('2026-03-01T08:00:00.123Z'),
    });

    return { family, admin, target, cookie: await sessionCookie(ctx, admin) };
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

  function expectFields(response: TestResponse, fields: { path: string; code: string }[]) {
    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(response.json<ErrorEnvelope>().error.fields).toEqual(fields);
  }

  describe('изменение (AC-4, FR-020, FR-021)', () => {
    it('F2 T036 AC-4, US3 сценарий 1, FR-020: владелец меняет все поля → 200 Wish с новыми значениями; строка в БД изменена', async () => {
      const { family, admin, target, cookie } = await ownFullWish();

      const body = expectWish(await putWish(target.id, NEW_VALUES, { cookie }));

      expect(body).toEqual({
        id: target.id,
        title: 'Новое название',
        description: 'Новое описание',
        url: 'https://Example.test/New%20path/?q=2#y',
        price: '2500.50',
        currency: 'USD',
        imageUrl: null,
        store: null,
        parseStatus: 'not_parsed',
        createdAt: target.createdAt.toISOString(),
        gifted: false,
      });
      expect(await row(target.id)).toMatchObject({
        familyId: family.id,
        ownerProfileId: admin.profileId,
        title: 'Новое название',
        description: 'Новое описание',
        url: 'https://Example.test/New%20path/?q=2#y',
        price: '2500.50',
        currency: 'USD',
        deletedAt: null,
      });
    });

    it('F2 T036 R-10: полная замена — отсутствующие необязательные поля очищаются → null', async () => {
      const { target, cookie } = await ownFullWish();

      const body = expectWish(await putWish(target.id, { title: 'Только название' }, { cookie }));

      expect(body).toMatchObject({
        title: 'Только название',
        description: null,
        url: null,
        price: null,
        currency: null,
      });
      expect(await row(target.id)).toMatchObject({
        title: 'Только название',
        description: null,
        url: null,
        price: null,
        currency: null,
      });
    });

    it('F2 T036 ✅ Q-23, US3 сценарий 3: убрать ссылку (url: "") → url: null; прочие поля прежние', async () => {
      const { target, cookie } = await ownFullWish();

      const body = expectWish(
        await putWish(
          target.id,
          {
            title: target.title,
            description: target.description,
            url: '',
            price: '100',
            currency: 'EUR',
          },
          { cookie },
        ),
      );

      expect(body).toMatchObject({
        title: 'Старое название',
        description: 'Старое описание',
        url: null,
        price: '100.00',
        currency: 'EUR',
      });
      expect((await row(target.id))?.url).toBeNull();
    });

    it('F2 T036 FR-003, SC-004: добавить ссылку — globalThis.fetch вызван 0 раз; ссылка сохранена посимвольно', async () => {
      const { family, admin } = await createFamily(ctx);
      const target = await createWish(ctx, {
        family,
        profileId: admin.profileId,
        title: 'Без ссылки',
      });
      const cookie = await sessionCookie(ctx, admin);
      const fetchStub = vi.fn(() => Promise.reject(new Error('исходящий запрос запрещён')));
      vi.stubGlobal('fetch', fetchStub);
      const url = 'https://shop.example.test/Item/42?x=%20';

      const body = expectWish(await putWish(target.id, { title: 'Со ссылкой', url }, { cookie }));

      expect(body.url).toBe(url);
      expect(fetchStub).not.toHaveBeenCalled();
    });

    it('F2 T036 FR-021, I-4: createdAt не изменился; место в W-1 среди трёх желаний прежнее', async () => {
      const { family, admin } = await createFamily(ctx);
      const owner = { family, profileId: admin.profileId };
      const oldest = await createWish(ctx, {
        ...owner,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      const middle = await createWish(ctx, {
        ...owner,
        createdAt: new Date('2026-02-01T00:00:00.000Z'),
      });
      const newest = await createWish(ctx, {
        ...owner,
        createdAt: new Date('2026-03-01T00:00:00.000Z'),
      });
      const cookie = await sessionCookie(ctx, admin);
      const order = [newest.id, middle.id, oldest.id];
      expect(await poolIds(cookie)).toEqual(order);

      const body = expectWish(
        await putWish(middle.id, { title: 'Изменённое среднее' }, { cookie }),
      );

      expect(body.createdAt).toBe('2026-02-01T00:00:00.000Z');
      expect((await row(middle.id))?.createdAt.toISOString()).toBe('2026-02-01T00:00:00.000Z');
      expect(await poolIds(cookie)).toEqual(order);
    });

    it('F2 T036 контракт «Общие правила», I-1: familyId и ownerProfileId в теле игнорируются — владелец и семья прежние', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const target = await createWish(ctx, { family: a.family, profileId: a.member.profileId });
      const cookie = await sessionCookie(ctx, a.member);

      expectWish(
        await putWish(
          target.id,
          { title: 'Чужие поля', familyId: b.family.id, ownerProfileId: b.admin.profileId },
          { cookie },
        ),
      );

      expect(await row(target.id)).toMatchObject({
        familyId: a.family.id,
        ownerProfileId: a.member.profileId,
        title: 'Чужие поля',
      });
    });

    it('F2 T036 «Общие правила» F1: ответ 200 с Cache-Control: no-store', async () => {
      const { target, cookie } = await ownFullWish();

      const response = await putWish(target.id, { title: 'Кэш' }, { cookie });

      expectWish(response);
      expect(response.headers['cache-control']).toBe('no-store');
    });
  });

  describe('AC-6, FR-012, SC-005: ошибки валидации — строка не изменилась', () => {
    it.each([
      [{ title: '   ' }, [{ path: 'title', code: 'too_small' }]],
      [{ title: 'A', url: 'ftp://example.test' }, [{ path: 'url', code: 'invalid_format' }]],
      [{ title: 'A\u0000' }, [{ path: 'title', code: 'invalid_format' }]],
      [{ title: 'A', price: '10' }, [{ path: 'currency', code: 'custom' }]],
      [{ title: 'A', price: '10', currency: 'usd' }, [{ path: 'currency', code: 'invalid_value' }]],
      [
        { title: 'A', price: '1.005', currency: 'USD' },
        [{ path: 'price', code: 'invalid_format' }],
      ],
      [{ title: 'A', price: '1000000000', currency: 'USD' }, [{ path: 'price', code: 'too_big' }]],
      // Edge Cases: валюта без цены (FR-010).
      [{ title: 'A', currency: 'USD' }, [{ path: 'price', code: 'custom' }]],
      [{ title: 'a'.repeat(201) }, [{ path: 'title', code: 'too_big' }]],
      [{ title: 'A', description: 'd'.repeat(2001) }, [{ path: 'description', code: 'too_big' }]],
    ])(
      'F2 T036 AC-6, US3 сценарий 2: тело %j → 400 VALIDATION_ERROR, fields %j; БД без изменений',
      async (payload, fields) => {
        const { target, cookie } = await ownFullWish();
        const before = await dbSnapshot(ctx.db);

        const response = await putWish(target.id, payload, { cookie });

        expectFields(response, fields);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  });

  // Находка ревью безопасности S-1 (research.md R-20): Postgres отклоняет U+0000 в `text`
  // (22021); без проверки схемы W-4 отвечал бы 500.
  describe('S-1, R-20: U+0000 в текстовых полях', () => {
    it.each([
      ['title', { title: 'A\u0000' }],
      ['description', { title: 'A', description: 'B\u0000' }],
    ])(
      'F2 T036 S-1, R-20, FR-012: U+0000 в %s → 400 invalid_format с ошибкой поля; строка не изменилась',
      async (path, payload) => {
        const { target, cookie } = await ownFullWish();
        const before = await row(target.id);

        const response = await putWish(target.id, payload, { cookie });

        expectFields(response, [{ path, code: 'invalid_format' }]);
        expect(await row(target.id)).toEqual(before);
      },
    );
  });

  describe('чужое желание в семье: столбцы «Член семьи» ❌, «admin» ❌ (AC-7, FR-027, R-1)', () => {
    it('F2 T036 AC-7, SC-003, permissions.md «Член семьи» ❌: member меняет желание admin своей семьи → 404, БД без изменений; admin → 200', async () => {
      const { family, admin, member } = await familyWithMember();
      const target = await createWish(ctx, { family, profileId: admin.profileId });

      const response = await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: await sessionCookie(ctx, member),
        request: putRequest(target.id, NEW_VALUES),
      });

      expect(response.body).not.toContain(target.title);
      // Тот же запрос под владельцем проходит: 404 выше вызван чужим пулом, а не отсутствием роута.
      const own = expectWish(
        await putWish(target.id, NEW_VALUES, { cookie: await sessionCookie(ctx, admin) }),
      );
      expect(own.title).toBe(NEW_VALUES.title);
    });

    it('F2 T036 AC-7, SC-003, permissions.md «admin» ❌: admin меняет желание member своей семьи → 404, БД без изменений; member → 200', async () => {
      const { family, admin, member } = await familyWithMember();
      const target = await createWish(ctx, { family, profileId: member.profileId });

      const response = await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: await sessionCookie(ctx, admin),
        request: putRequest(target.id, NEW_VALUES),
      });

      expect(response.body).not.toContain(target.title);
      const own = expectWish(
        await putWish(target.id, NEW_VALUES, { cookie: await sessionCookie(ctx, member) }),
      );
      expect(own.title).toBe(NEW_VALUES.title);
    });
  });

  describe('изоляция семей (AC-8, FR-028, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
      ['admin', 'admin'],
      ['member', 'member'],
    ] as const)(
      'F2 T036 AC-8, SC-003, N-SEC-02: %s семьи А меняет желание %s семьи Б → 404, БД без изменений; владелец → 200',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const owner = b[ownerRole];
        const target = await createWish(ctx, { family: b.family, profileId: owner.profileId });

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: putRequest(target.id, NEW_VALUES),
        });

        expect(response.body).not.toContain(target.title);
        const own = expectWish(
          await putWish(target.id, NEW_VALUES, { cookie: await sessionCookie(ctx, owner) }),
        );
        expect(own.title).toBe(NEW_VALUES.title);
      },
    );
  });

  describe('единый 404 (FR-024, FR-029, R-2)', () => {
    it.each([
      ['несуществующий UUID', UNKNOWN_ID],
      ['wishId не в формате UUID', 'not-a-uuid'],
      ['кавычка и SQL', encodeURIComponent("' OR 1=1 --")],
      ['100 символов', 'a'.repeat(100)],
    ])(
      'F2 T036 FR-029: %s → 404 NOT_FOUND, БД без изменений; своё желание → 200',
      async (_title, rawId) => {
        const { target, cookie } = await ownFullWish();
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await putWish(rawId, NEW_VALUES, { cookie }));
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expectWish(await putWish(target.id, NEW_VALUES, { cookie }));
      },
    );

    it('F2 T036 FR-024, Edge Cases «две вкладки»: удалённое желание → 404 NOT_FOUND, строка не изменилась', async () => {
      const { family, admin } = await createFamily(ctx);
      const deleted = await createWish(ctx, {
        family,
        profileId: admin.profileId,
        title: 'Удалённое',
        deletedAt: new Date('2026-04-01T00:00:00.000Z'),
      });
      const alive = await createWish(ctx, { family, profileId: admin.profileId });
      const cookie = await sessionCookie(ctx, admin);
      const before = await dbSnapshot(ctx.db);

      expectNotFound(await putWish(deleted.id, NEW_VALUES, { cookie }));
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await row(deleted.id)).toEqual(deleted);
      expectWish(await putWish(alive.id, NEW_VALUES, { cookie }));
    });

    it('F2 T036 FR-029: тела ответов на чужое в семье, чужой семьи, несуществующее, удалённое и не-UUID желание равны', async () => {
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
      const own = await createWish(ctx, { family: a.family, profileId: a.member.profileId });
      const cookie = await sessionCookie(ctx, a.member);

      const responses = [
        await putWish(ownerInFamily.id, NEW_VALUES, { cookie }),
        await putWish(otherFamily.id, NEW_VALUES, { cookie }),
        await putWish(UNKNOWN_ID, NEW_VALUES, { cookie }),
        await putWish(deleted.id, NEW_VALUES, { cookie }),
        await putWish('not-a-uuid', NEW_VALUES, { cookie }),
      ];

      for (const response of responses) {
        expectNotFound(response);
      }
      expect(new Set(responses.map((response) => response.body)).size).toBe(1);
      // Контроль: роут W-4 существует.
      expectWish(await putWish(own.id, NEW_VALUES, { cookie }));
    });
  });

  describe('порядок отказов (R-2, R-12, C19)', () => {
    it('F2 T036 FR-030: валидное тело без сессии → 401 UNAUTHENTICATED, БД без изменений; с сессией → 200', async () => {
      const { target, cookie } = await ownFullWish();
      const before = await dbSnapshot(ctx.db);

      const response = await putWish(target.id, NEW_VALUES);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(response.body).not.toContain(target.title);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectWish(await putWish(target.id, NEW_VALUES, { cookie }));
    });

    it.each([
      ['не в формате UUID', 'not-a-uuid'],
      ['несуществующий UUID', UNKNOWN_ID],
    ])('F2 T036 C19, R-2: wishId %s без сессии → 401, а не 404', async (_title, rawId) => {
      expectEnvelope(await putWish(rawId, NEW_VALUES), 401, 'UNAUTHENTICATED');
    });

    it('F2 T036 R-2: невалидное тело без сессии → 400 VALIDATION_ERROR, не 401; БД без изменений', async () => {
      const { target } = await ownFullWish();
      const before = await dbSnapshot(ctx.db);

      const response = await putWish(target.id, { title: '   ' });

      expectFields(response, [{ path: 'title', code: 'too_small' }]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F2 T036 R-2: ответ 400 на невалидное тело не зависит от wishId — своё, чужое, несуществующее и не-UUID дают одно тело', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const own = await createWish(ctx, { family: a.family, profileId: a.admin.profileId });
      const foreign = await createWish(ctx, { family: b.family, profileId: b.admin.profileId });
      const cookie = await sessionCookie(ctx, a.admin);

      const responses = [
        await putWish(own.id, { title: '   ' }, { cookie }),
        await putWish(foreign.id, { title: '   ' }, { cookie }),
        await putWish(UNKNOWN_ID, { title: '   ' }, { cookie }),
        await putWish('not-a-uuid', { title: '   ' }, { cookie }),
      ];

      for (const response of responses) {
        expectFields(response, [{ path: 'title', code: 'too_small' }]);
      }
      expect(new Set(responses.map((response) => response.body)).size).toBe(1);
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'F2 T036 FR-033, N-SEC-13, R-12: %s → 403 ORIGIN_NOT_ALLOWED, строка не изменилась; тот же запрос с Origin приложения → 200',
      async (_title, origin) => {
        const { target, cookie } = await ownFullWish();
        const before = await dbSnapshot(ctx.db);

        const response = await putWish(target.id, NEW_VALUES, { cookie, origin });

        expectEnvelope(response, 403, 'ORIGIN_NOT_ALLOWED');
        expect(await dbSnapshot(ctx.db)).toEqual(before);

        // Контроль: отказ дан проверкой Origin, а не отсутствием роута.
        expect(expectWish(await putWish(target.id, NEW_VALUES, { cookie })).title).toBe(
          NEW_VALUES.title,
        );
      },
    );

    // contracts/api.md, «Уточнения» W-3…W-5: параметр длиннее `maxParamLength` (100) отклоняет
    // маршрутизатор до обработчика — `400 VALIDATION_ERROR`, `fields: []`.
    it('F2 T036 contracts/api.md W-4: wishId 101 символ → 400 VALIDATION_ERROR с fields: [], без эха параметра; БД без изменений', async () => {
      const { target, cookie } = await ownFullWish();
      const before = await dbSnapshot(ctx.db);

      const response = await putWish(LONG_ID, NEW_VALUES, { cookie });
      const body = response.json<Record<string, unknown>>();

      expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
      expect(response.statusCode).toBe(400);
      expect(body).toEqual({
        error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR', fields: [] },
      });
      expect(response.body).not.toContain(LONG_ID);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      // Контроль: роут W-4 существует.
      expectWish(await putWish(target.id, NEW_VALUES, { cookie }));
    });
  });
  describe('F3 T012: imageUrl, store, parseStatus (R-17, R-18, FR-011…FR-015)', () => {
    it('F3 T012 FR-011, FR-012, R-17: W-4 с imageUrl, store, parseStatus "partial" → 200; значения сохранены и возвращены как пришли', async () => {
      const { target, cookie } = await ownFullWish();
      const imageUrl = 'HTTPS://Img.test/A.png';

      const body = expectWish(
        await putWish(
          target.id,
          {
            title: 'С картинкой',
            url: 'https://shop.test/new',
            imageUrl,
            store: 'New Shop',
            parseStatus: 'partial',
          },
          { cookie },
        ),
      );

      expect(body).toMatchObject({ imageUrl, store: 'New Shop', parseStatus: 'partial' });
      expect(await row(target.id)).toMatchObject({
        imageUrl,
        store: 'New Shop',
        parseStatus: 'partial',
      });
    });

    it('F3 T012 R-18, F2 R-10: полная замена — отсутствующие imageUrl, store очищаются, parseStatus → "not_parsed"', async () => {
      const { target, cookie } = await ownFullWish();
      expect(target).toMatchObject({
        imageUrl: OLD_IMAGE_URL,
        store: 'Old Shop',
        parseStatus: 'success',
      });

      const body = expectWish(
        await putWish(target.id, { title: 'Та же ссылка', url: target.url }, { cookie }),
      );

      expect(body).toMatchObject({
        url: target.url,
        imageUrl: null,
        store: null,
        parseStatus: 'not_parsed',
      });
      expect(await row(target.id)).toMatchObject({
        url: target.url,
        imageUrl: null,
        store: null,
        parseStatus: 'not_parsed',
      });
    });

    it('F3 T012 FR-020: желание фабрики без полей F3 → W-4 возвращает imageUrl: null, store: null, parseStatus: "not_parsed"', async () => {
      const { family, admin } = await createFamily(ctx);
      const target = await createWish(ctx, { family, profileId: admin.profileId });
      const cookie = await sessionCookie(ctx, admin);

      const body = expectWish(await putWish(target.id, { title: 'Изменено' }, { cookie }));

      expect(body).toMatchObject({ imageUrl: null, store: null, parseStatus: 'not_parsed' });
    });

    it.each([
      [
        'I-5, FR-015: без url с imageUrl',
        { title: 'A', imageUrl: 'https://img.test/a.png', parseStatus: 'success' },
        [
          { path: 'imageUrl', code: 'custom' },
          { path: 'parseStatus', code: 'custom' },
        ],
      ],
      [
        'I-5, FR-015: без url со store',
        { title: 'A', store: 'Shop' },
        [{ path: 'store', code: 'custom' }],
      ],
      [
        'I-6: imageUrl с parseStatus "failed"',
        {
          title: 'A',
          url: 'https://shop.test/1',
          imageUrl: 'https://img.test/a.png',
          parseStatus: 'failed',
        },
        [{ path: 'parseStatus', code: 'custom' }],
      ],
      [
        'M-3: imageUrl с адресом IP',
        {
          title: 'A',
          url: 'https://shop.test/1',
          imageUrl: 'https://10.0.0.1/a.png',
          parseStatus: 'success',
        },
        [{ path: 'imageUrl', code: 'invalid_format' }],
      ],
    ])(
      'F3 T012 %s → 400 VALIDATION_ERROR; строка не изменилась',
      async (_title, payload, fields) => {
        const { target, cookie } = await ownFullWish();
        const before = await row(target.id);

        const response = await putWish(target.id, payload, { cookie });

        expectFields(response, fields);
        expect(await row(target.id)).toEqual(before);
        expect(before).toMatchObject({ imageUrl: OLD_IMAGE_URL, store: 'Old Shop' });
      },
    );
  });

  // F5 T059. Источник: specs/006-wishlist-access/tasks.md T059; spec.md US6 (сценарии 1, 2, 5, 6),
  // FR-043…FR-045, AC-18, ✅ Q-63; contracts/api.md, «Невидимые символы»; research.md R-16.
  describe('F5 T059: невидимые символы в названии и магазине (FR-043…FR-045, AC-18)', () => {
    it('F5 T059 AC-18, US6 сценарий 1, FR-043: W-4 с названием "А U+202E Б U+200B В" → "АБВ", магазин без U+FEFF; в БД так же', async () => {
      const { target, cookie } = await ownFullWish();

      const body = expectWish(
        await putWish(
          target.id,
          { title: MIXED_TITLE, url: 'https://shop.test/1', store: `Sh${BOM}op${BOM}` },
          { cookie },
        ),
      );

      expect(body.title).toBe(MIXED_TITLE_CLEAN);
      expect(body.store).toBe('Shop');
      expect(await row(target.id)).toMatchObject({ title: MIXED_TITLE_CLEAN, store: 'Shop' });
    });

    it('F5 T059 AC-18, US6 сценарий 2, FR-044: W-4 — эмодзи «семья» (U+200D внутри), U+200C, U+00AD в названии сохраняются без изменений', async () => {
      const { target, cookie } = await ownFullWish();

      const body = expectWish(await putWish(target.id, { title: KEPT_TITLE }, { cookie }));

      expect(body.title).toBe(KEPT_TITLE);
      expect((await row(target.id))?.title).toBe(KEPT_TITLE);
    });

    it.each(ONLY_INVISIBLE)(
      'F5 T059 US6 сценарий 5, FR-045: W-4 с названием — %s → 400 [{ title, too_small }]; строка не изменилась',
      async (_title, title) => {
        const { target, cookie } = await ownFullWish();
        const before = await row(target.id);

        const response = await putWish(target.id, { title }, { cookie });

        expectFields(response, [{ path: 'title', code: 'too_small' }]);
        expect(await row(target.id)).toEqual(before);
      },
    );

    it('F5 T059 US6 сценарий 6, ✅ Q-63: W-4 — описание с символами FR-043 сохранено без изменений', async () => {
      const { target, cookie } = await ownFullWish();

      const body = expectWish(
        await putWish(
          target.id,
          { title: `${ZWSP}A`, description: DESCRIPTION_WITH_INVISIBLE },
          { cookie },
        ),
      );

      expect(body).toMatchObject({ title: 'A', description: DESCRIPTION_WITH_INVISIBLE });
      expect(await row(target.id)).toMatchObject({
        title: 'A',
        description: DESCRIPTION_WITH_INVISIBLE,
      });
    });

    it('F5 T059 Edge Cases, F2 R-20: W-4 — U+0000 в названии с символами FR-043 по-прежнему invalid_format; строка не изменилась', async () => {
      const { target, cookie } = await ownFullWish();
      const before = await row(target.id);

      const response = await putWish(target.id, { title: `${ZWSP}A\u0000` }, { cookie });

      expectFields(response, [{ path: 'title', code: 'invalid_format' }]);
      expect(await row(target.id)).toEqual(before);
    });
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Пул желаний», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 W-4 PUT /api/wishes/:wishId: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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
    'F8 T036 AC-7, FR-032, permissions.md «Пул желаний» «%s» ❌: W-4, желание ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 200',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await createWish(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        title: `Желание Р`,
      });
      const request = {
        method: 'PUT' as const,
        url: `/api/wishes/${data.id}`,
        headers: { origin: ctx.config.appUrl },
        payload: { title: 'Изменено' },
      };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(200);
    },
  );

  it('F8 T036 S-2, FR-033: W-4, управляющий Р и Р2 — желание Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 200', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await createWish(ctx, {
      family: fixture.family,
      profileId: fixture.sibling.profileId,
      title: `Желание Р2`,
    });
    const request = {
      method: 'PUT' as const,
      url: `/api/wishes/${data.id}`,
      headers: { origin: ctx.config.appUrl },
      payload: { title: 'Изменено' },
    };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(200);
  });
});
