import {
  wishlistSchema,
  type ErrorEnvelope,
  type Wishlist,
  type WishlistsResponse,
} from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wishlist } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createTwoFamilies,
  createWishlist,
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
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';
import { MIXED_TITLE, MIXED_TITLE_CLEAN, ONLY_INVISIBLE, ZWSP } from '../../test/invisible.js';

// F4 T053, L-4 без события. Источник: specs/003-wishlists/tasks.md T053; spec.md US4 (сценарии 1, 4),
// FR-005, FR-022, FR-023, FR-040…FR-042, FR-045; contracts/api.md L-4, «Общие правила»,
// «Уточнения» («L-4: полная замена … createdAt и место в списке не меняются»), «Изоляция»;
// research.md R-1, R-2, R-16; data-model.md I-7; AC-5, AC-13, AC-14, AC-15; SC-003, SC-004;
// N-SEC-02. Событие в L-4 — T061.

const FOREIGN_ORIGIN = 'https://evil.example.com';
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const WISHLIST_KEYS = Object.keys(wishlistSchema.shape).sort();

type Owner = { family: TestFamily; profileId: string };
type SendOptions = { cookie?: string; origin?: string | null };

describe('F4 T053 L-4 PUT /api/wishlists/:wishlistId без события', () => {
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

  function putWishlist(wishlistId: string, payload: unknown, options: SendOptions = {}) {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method: 'PUT',
      url: `/api/wishlists/${wishlistId}`,
      headers,
      payload: payload as object,
    });
  }

  async function actor(): Promise<{ owner: Owner; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return {
      owner: { family, profileId: admin.profileId },
      cookie: await sessionCookie(ctx, admin),
    };
  }

  async function row(wishlistId: string) {
    const [found] = await ctx.db.select().from(wishlist).where(eq(wishlist.id, wishlistId));

    return found;
  }

  function expectUpdated(response: TestResponse): Wishlist {
    expect(response.statusCode).toBe(200);
    const body = response.json<Wishlist>();

    // Ключи ровно как в `wishlistSchema`: familyId, ownerProfileId, брони — нет (C13, R-17).
    expect(Object.keys(body).sort()).toEqual(WISHLIST_KEYS);
    expect(wishlistSchema.safeParse(body).success).toBe(true);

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

  describe('изменение названия (AC-5, FR-022, FR-023)', () => {
    it('F4 T053 AC-5, FR-022: { title } → 200 Wishlist с новым названием; строка изменена; Cache-Control: no-store', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, {
        ...owner,
        title: 'Старое название',
        createdAt: new Date('2026-05-01T10:20:30.456Z'),
      });

      const response = await putWishlist(list.id, { title: 'Новое название' }, { cookie });

      expect(expectUpdated(response)).toEqual({
        id: list.id,
        title: 'Новое название',
        event: null,
        createdAt: '2026-05-01T10:20:30.456Z',
        // F5 T015, R-10: без доступов и ссылок вишлист не открыт.
        isOpen: false,
        // F9 T008, FR-006, FR-009: без события дня архива нет, вишлист активен.
        archivesOn: null,
        archive: null,
      });
      expect(response.headers['cache-control']).toBe('no-store');
      expect((await row(list.id))?.title).toBe('Новое название');
    });

    it('F4 T053 FR-005: название обрезается по краям', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);

      const body = expectUpdated(
        await putWishlist(list.id, { title: '  Новый год  ' }, { cookie }),
      );

      expect(body.title).toBe('Новый год');
      expect((await row(list.id))?.title).toBe('Новый год');
    });

    it('F4 T053 FR-023, I-7: createdAt в БД прежний; место в L-1 прежнее', async () => {
      const { owner, cookie } = await actor();
      const oldest = await createWishlist(ctx, {
        ...owner,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      });
      const middle = await createWishlist(ctx, {
        ...owner,
        createdAt: new Date('2026-02-01T00:00:00.000Z'),
      });
      const newest = await createWishlist(ctx, {
        ...owner,
        createdAt: new Date('2026-03-01T00:00:00.000Z'),
      });
      const before = await row(middle.id);

      expectUpdated(await putWishlist(middle.id, { title: 'Изменён последним' }, { cookie }));

      expect((await row(middle.id))?.createdAt).toEqual(before?.createdAt);
      const listed = await ctx.app.inject({
        method: 'GET',
        url: '/api/wishlists',
        headers: { cookie },
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json<WishlistsResponse>().wishlists.map((item) => item.id)).toEqual([
        newest.id,
        middle.id,
        oldest.id,
      ]);
    });

    it('F4 T053 «Общие правила», I-1: familyId, ownerProfileId, createdAt другой семьи в теле игнорируются', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const owner = { family: a.family, profileId: a.member.profileId };
      const list = await createWishlist(ctx, owner);
      const before = await row(list.id);

      expectUpdated(
        await putWishlist(
          list.id,
          {
            title: 'Чужие поля',
            familyId: b.family.id,
            ownerProfileId: b.admin.profileId,
            profileId: b.admin.profileId,
            createdAt: '2020-01-01T00:00:00.000Z',
          },
          { cookie: await sessionCookie(ctx, a.member) },
        ),
      );

      expect(await row(list.id)).toEqual({ ...before, title: 'Чужие поля' });
    });
  });

  describe('ошибки валидации (AC-15, FR-005, SC-004)', () => {
    it.each([
      ['название из пробелов', { title: '   ' }, [{ path: 'title', code: 'too_small' }]],
      ['название из 201 символа', { title: 'a'.repeat(201) }, [{ path: 'title', code: 'too_big' }]],
      ['U+0000 в названии', { title: 'A\u0000' }, [{ path: 'title', code: 'invalid_format' }]],
      ['без названия', {}, [{ path: 'title', code: 'invalid_type' }]],
    ])(
      'F4 T053 AC-15: %s → 400 VALIDATION_ERROR с fields контракта; строка не изменилась',
      async (_title, payload, fields) => {
        const { owner, cookie } = await actor();
        const list = await createWishlist(ctx, owner);
        const before = await dbSnapshot(ctx.db);

        expectFields(await putWishlist(list.id, payload, { cookie }), fields);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    it('F4 T053 FR-005: название из 200 символов → 200', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);

      const body = expectUpdated(
        await putWishlist(list.id, { title: 'a'.repeat(200) }, { cookie }),
      );

      expect(body.title).toBe('a'.repeat(200));
    });
  });

  describe('изоляция (FR-040, FR-041, AC-13, AC-14, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T053 AC-13, FR-040: %s меняет вишлист %s своей семьи → 404, БД без изменений; владелец → 200',
      async (actorRole, ownerRole) => {
        const { family, admin } = await createFamily(ctx);
        const member = await addMember(ctx, family);
        const users = { admin, member };
        const list = await createWishlist(ctx, {
          family,
          profileId: users[ownerRole].profileId,
          title: 'Секретный вишлист',
        });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[actorRole]),
          request: {
            method: 'PUT',
            url: `/api/wishlists/${list.id}`,
            headers: { origin: ctx.config.appUrl },
            payload: { title: 'Подмена' },
          },
        });

        expect((await row(list.id))?.title).toBe('Секретный вишлист');
        const own = expectUpdated(
          await putWishlist(
            list.id,
            { title: 'Владелец' },
            { cookie: await sessionCookie(ctx, users[ownerRole]) },
          ),
        );
        expect(own.title).toBe('Владелец');
      },
    );

    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
    ] as const)(
      'F4 T053 AC-14, FR-041, N-SEC-02: %s семьи А меняет вишлист %s семьи Б → 404, БД без изменений; владелец → 200',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const list = await createWishlist(ctx, {
          family: b.family,
          profileId: b[ownerRole].profileId,
          title: 'Секретный вишлист',
        });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: {
            method: 'PUT',
            url: `/api/wishlists/${list.id}`,
            headers: { origin: ctx.config.appUrl },
            payload: { title: 'Подмена' },
          },
        });

        expect((await row(list.id))?.title).toBe('Секретный вишлист');
        expectUpdated(
          await putWishlist(
            list.id,
            { title: 'Владелец' },
            { cookie: await sessionCookie(ctx, b[ownerRole]) },
          ),
        );
      },
    );
  });

  describe('единый 404 и порядок отказов (FR-042, FR-045, R-2, C19)', () => {
    it.each([
      ['несуществующий UUID', UNKNOWN_ID],
      ['не в формате UUID', 'not-a-uuid'],
    ])(
      'F4 T053 FR-042: wishlistId — %s → 404 NOT_FOUND, БД без изменений; свой вишлист → 200',
      async (_title, rawId) => {
        const { owner, cookie } = await actor();
        const list = await createWishlist(ctx, owner);
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await putWishlist(rawId, { title: 'Новое' }, { cookie }));
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expectUpdated(await putWishlist(list.id, { title: 'Новое' }, { cookie }));
      },
    );

    it('F4 T053 FR-042: ответы на несуществующий и не-UUID вишлист равны', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);

      const first = await putWishlist(UNKNOWN_ID, { title: 'Новое' }, { cookie });
      const second = await putWishlist('not-a-uuid', { title: 'Новое' }, { cookie });

      expectNotFound(first);
      expect(second.body).toBe(first.body);
      // Контроль: роут есть — свой вишлист меняется.
      expectUpdated(await putWishlist(list.id, { title: 'Новое' }, { cookie }));
    });

    it('F4 T053 R-2: валидное тело без сессии → 401 UNAUTHENTICATED, строка не изменилась; с сессией → 200', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(await putWishlist(list.id, { title: 'Новое' }), 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectUpdated(await putWishlist(list.id, { title: 'Новое' }, { cookie }));
    });

    it('F4 T053 R-2: невалидное тело без сессии → 400 VALIDATION_ERROR, не 401; строка не изменилась', async () => {
      const { owner } = await actor();
      const list = await createWishlist(ctx, owner);
      const before = await dbSnapshot(ctx.db);

      expectFields(await putWishlist(list.id, { title: '   ' }), [
        { path: 'title', code: 'too_small' },
      ]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ])(
      'F4 T053 FR-045, R-16: %s → 403 ORIGIN_NOT_ALLOWED, строка не изменилась; с Origin приложения → 200',
      async (_title, origin) => {
        const { owner, cookie } = await actor();
        const list = await createWishlist(ctx, owner);
        const before = await dbSnapshot(ctx.db);

        expectEnvelope(
          await putWishlist(list.id, { title: 'Origin' }, { cookie, origin }),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
        expect(await dbSnapshot(ctx.db)).toEqual(before);

        // Контроль: отказ дан проверкой Origin, а не отсутствием роута.
        expectUpdated(await putWishlist(list.id, { title: 'Origin' }, { cookie }));
      },
    );
  });

  // F5 T059. Источник: specs/006-wishlist-access/tasks.md T059; spec.md US6 (сценарии 3, 5),
  // FR-043…FR-045, AC-18; contracts/api.md, «Невидимые символы» (`title` вишлиста, `title` события
  // в `newEvent`); research.md R-16.
  describe('F5 T059: невидимые символы в названии вишлиста и newEvent (FR-043…FR-045, AC-18)', () => {
    it('F5 T059 AC-18, US6 сценарий 3, FR-043: L-4 с названием "А U+202E Б U+200B В" → "АБВ"; в БД так же', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, { ...owner, title: 'Старое название' });

      const body = expectUpdated(await putWishlist(list.id, { title: MIXED_TITLE }, { cookie }));

      expect(body.title).toBe(MIXED_TITLE_CLEAN);
      expect((await row(list.id))?.title).toBe(MIXED_TITLE_CLEAN);
    });

    it.each(ONLY_INVISIBLE)(
      'F5 T059 FR-045: L-4 с названием — %s → 400 [{ title, too_small }]; БД без изменений',
      async (_title, title) => {
        const { owner, cookie } = await actor();
        const list = await createWishlist(ctx, owner);
        const before = await dbSnapshot(ctx.db);

        expectFields(await putWishlist(list.id, { title }, { cookie }), [
          { path: 'title', code: 'too_small' },
        ]);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );

    it('F5 T059 AC-18, US6 сценарий 3: L-4 с newEvent.title "А U+202E Б U+200B В" → событие "АБВ"', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, owner);

      const body = expectUpdated(
        await putWishlist(
          list.id,
          {
            title: `Праздник${ZWSP}`,
            newEvent: { type: 'birthday', title: MIXED_TITLE, date: '1990-06-15', yearly: true },
          },
          { cookie },
        ),
      );

      expect(body.title).toBe('Праздник');
      expect(body.event?.title).toBe(MIXED_TITLE_CLEAN);
    });

    it.each(ONLY_INVISIBLE)(
      'F5 T059 FR-045: L-4 с newEvent.title — %s → 400 [{ newEvent.title, too_small }]; БД без изменений',
      async (_title, title) => {
        const { owner, cookie } = await actor();
        const list = await createWishlist(ctx, owner);
        const before = await dbSnapshot(ctx.db);

        expectFields(
          await putWishlist(
            list.id,
            {
              title: 'Праздник',
              newEvent: { type: 'birthday', title, date: '1990-06-15', yearly: true },
            },
            { cookie },
          ),
          [{ path: 'newEvent.title', code: 'too_small' }],
        );
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Вишлисты», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 L-4 PUT /api/wishlists/:wishlistId: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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
    'F8 T036 AC-7, FR-032, permissions.md «Вишлисты» «%s» ❌: L-4, вишлист ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 200',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await createWishlist(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        title: `Вишлист Р`,
      });
      const request = {
        method: 'PUT' as const,
        url: `/api/wishlists/${data.id}`,
        headers: { origin: ctx.config.appUrl },
        payload: { title: 'Изменено' },
      };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(200);
    },
  );

  it('F8 T036 S-2, FR-033: L-4, управляющий Р и Р2 — вишлист Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 200', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await createWishlist(ctx, {
      family: fixture.family,
      profileId: fixture.sibling.profileId,
      title: `Вишлист Р2`,
    });
    const request = {
      method: 'PUT' as const,
      url: `/api/wishlists/${data.id}`,
      headers: { origin: ctx.config.appUrl },
      payload: { title: 'Изменено' },
    };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(200);
  });
});
