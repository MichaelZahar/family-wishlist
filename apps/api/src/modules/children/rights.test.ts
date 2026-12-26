import {
  childProfileSchema,
  childProfilesResponseSchema,
  eventsResponseSchema,
  SELECTED_PROFILE_HEADER,
  wishlistSchema,
  wishlistsResponseSchema,
  wishlistWishesResponseSchema,
  wishPoolResponseSchema,
  wishSchema,
} from '@family-wishlist/shared';
import type { InjectOptions } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  createChildIsolationFixture,
  injectAsManager,
  withSelectedProfile,
} from '../../test/child-isolation.js';
import {
  addToWishlist,
  createEvent,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
} from '../../test/factories.js';
import { nextIp, send } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';
import {
  createProfileIsolationFixture,
  PROFILE_SCOPED_ROUTES,
  type ProfileIsolationFixture,
} from '../../test/selected-profile.js';

// F8 T037. Источник: specs/007-child-profiles/tasks.md T037; research.md, R-12, R-13, «Ревью
// безопасности плана» S-4; contracts/api.md, «Общие правила», «Выбранный профиль», «Права»,
// «Уточнения», «Изоляция»; spec.md US3 сценарии 2, 3, 5…7, FR-007, FR-033, FR-035, FR-037; бриф
// AC-14, AC-16, AC-19; docs/permissions.md, «Семья», «Пул желаний», «Вишлисты», «События», «Доступ
// к вишлисту». Данные вымышленные (C14).

const CHILDREN_URL = '/api/family/children';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const EVENT_INPUT = { type: 'birthday', title: 'Событие', date: '2099-06-15', yearly: true };
const RESERVATION_KEY = /reserv|book|claim|бронь|занят/i;

// Запрос с заголовком профиля и cookie; `origin` — у всех запросов: GET его не проверяет.
function withActor(
  ctx: TestApp,
  request: InjectOptions,
  cookie: string,
  profileId?: string,
): InjectOptions {
  const options: InjectOptions = {
    ...request,
    headers: { ...request.headers, cookie, origin: ctx.config.appUrl },
  };

  return profileId === undefined ? options : withSelectedProfile(options, profileId);
}

// Ключи ответа ровно как в схеме контракта, на всех уровнях вложенности (FR-035, AC-19).
function expectExactKeys(value: unknown, schema: z.ZodType, path = '$'): void {
  if (schema instanceof z.ZodNullable) {
    if (value !== null) expectExactKeys(value, schema.unwrap() as z.ZodType, path);
    return;
  }

  if (schema instanceof z.ZodArray) {
    expect(Array.isArray(value), `${path}: массив`).toBe(true);
    for (const [index, item] of (value as unknown[]).entries()) {
      expectExactKeys(item, schema.element as z.ZodType, `${path}[${index}]`);
    }
    return;
  }

  if (schema instanceof z.ZodObject) {
    const shape = schema.shape as Record<string, z.ZodType>;
    const record = value as Record<string, unknown>;

    expect(Object.keys(record).sort(), `${path}: ключи`).toEqual(Object.keys(shape).sort());
    for (const [key, child] of Object.entries(shape)) {
      expectExactKeys(record[key], child, `${path}.${key}`);
    }
  }
}

function allKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(allKeys);
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, item]) => [key, ...allKeys(item)]);
  }
  return [];
}

function expectContractBody(response: TestResponse, status: number, schema: z.ZodType): void {
  expect(response.statusCode).toBe(status);

  const body = response.json<unknown>();

  expect(schema.safeParse(body).success).toBe(true);
  expectExactKeys(body, schema);
  expect(allKeys(body).filter((key) => RESERVATION_KEY.test(key))).toEqual([]);
}

describe('F8 T037 права и изоляция детского профиля (US3; FR-007, FR-033, FR-035, FR-037)', () => {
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

  // Пул, вишлист с желанием и событием у ребёнка Р фикстуры выбранного профиля.
  async function profileFixture() {
    const fixture = await createProfileIsolationFixture(ctx);
    const { family } = fixture;
    const profileId = fixture.child.profileId;
    const childEvent = await createEvent(ctx, { family, profileId, title: 'Событие Р' });
    const childWish = await createWish(ctx, { family, profileId, title: 'Желание Р' });
    const childWishlist = await createWishlist(ctx, {
      family,
      profileId,
      title: 'Вишлист Р',
      eventId: childEvent.id,
    });

    await addToWishlist(ctx, {
      wishlistId: childWishlist.id,
      wishId: childWish.id,
      familyId: family.id,
    });

    return { fixture, childEvent, childWish, childWishlist };
  }

  // AC-16: роуты без параметра пути, данные которых — пул, вишлисты, события выбранного профиля.
  const AC16_REQUESTS: readonly (readonly [string, InjectOptions, number])[] = [
    ['W-1', { method: 'GET', url: '/api/wishes' }, 200],
    ['W-2', { method: 'POST', url: '/api/wishes', payload: { title: 'Чужое' } }, 201],
    ['L-1', { method: 'GET', url: '/api/wishlists' }, 200],
    ['L-2', { method: 'POST', url: '/api/wishlists', payload: { title: 'Чужой' } }, 201],
    // F9 T021, AC-13.
    ['L-17', { method: 'GET', url: '/api/wishlists/archive' }, 200],
    ['EV-1', { method: 'GET', url: '/api/events' }, 200],
    ['EV-2', { method: 'POST', url: '/api/events', payload: EVENT_INPUT }, 201],
  ];

  describe('AC-16: пользователь другой семьи (FR-032, FR-033; US3 сценарий 5)', () => {
    const actors = [
      ['admin', 'otherFamilyAdult'],
      ['Член семьи', 'otherFamilyMember'],
    ] as const satisfies readonly (readonly [string, keyof ProfileIsolationFixture])[];

    for (const [routeId, request, status] of AC16_REQUESTS) {
      it.each(actors)(
        `F8 T037 AC-16, permissions.md «%s» другой семьи: ${routeId} с X-Profile-Id ребёнка семьи А → 404, БД без изменений; управляющий с заголовком → ${status}`,
        async (_cell, key) => {
          const { fixture } = await profileFixture();
          const actorCookie = await sessionCookie(ctx, fixture[key]);

          await expectIsolated({
            app: ctx.app,
            db: ctx.db,
            actorCookie,
            request: withActor(ctx, request, actorCookie, fixture.child.profileId),
          });

          const control = await ctx.app.inject(
            withActor(ctx, request, fixture.managerCookie, fixture.child.profileId),
          );
          expect(control.statusCode).toBe(status);
        },
      );
    }

    it.each([
      ['admin семьи А', 'adult'],
      ['member семьи А (управляющий)', 'manager'],
    ] as const)(
      'F8 T037 AC-16, FR-004: CH-2 admin семьи Б с managerProfileId — %s → 404, детский профиль не создан; admin семьи А с тем же managerProfileId → 201',
      async (_title, key) => {
        const { fixture } = await profileFixture();
        const managerProfileId = fixture[key].profileId;
        const request: InjectOptions = {
          method: 'POST',
          url: CHILDREN_URL,
          headers: { origin: ctx.config.appUrl },
          payload: { displayName: 'Маша', managerProfileId },
        };

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, fixture.otherFamilyAdult),
          request,
        });

        const control = await ctx.app.inject({
          ...request,
          headers: { ...request.headers, cookie: await sessionCookie(ctx, fixture.adult) },
        });
        expect(control.statusCode).toBe(201);
      },
    );
  });

  describe('AC-14: детский профиль вне действий над участниками (FR-007; US3 сценарий 3)', () => {
    const MEMBER_ACTIONS = [
      ['E-5 сброс пароля', 'POST', (id: string) => `/api/family/members/${id}/password-reset`],
      ['E-11 смена роли', 'PUT', (id: string) => `/api/family/members/${id}/role`],
      ['E-12 удаление участника', 'DELETE', (id: string) => `/api/family/members/${id}`],
    ] as const;

    it.each(MEMBER_ACTIONS)(
      'F8 T037 AC-14, FR-007: %s с :profileId детского профиля, созданного CH-2 → 404, строки не изменены',
      async (_title, method, url) => {
        const { fixture } = await profileFixture();
        const adminCookie = await sessionCookie(ctx, fixture.adult);
        const created = await send(
          ctx,
          'POST',
          CHILDREN_URL,
          { displayName: 'Маша', managerProfileId: fixture.manager.profileId },
          { cookie: adminCookie },
        );

        expect(created.statusCode).toBe(201);
        const childId = created.json<{ id: string }>().id;

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: adminCookie,
          request: {
            method,
            url: url(childId),
            headers: { origin: ctx.config.appUrl },
            remoteAddress: nextIp(),
            ...(method === 'PUT' ? { payload: { role: 'admin' } } : {}),
          },
        });
      },
    );
  });

  describe('US3 сценарий 2: вишлист ребёнка открыт admin без управления (FR-032)', () => {
    it('F8 T037 US3 сценарий 2, permissions.md «admin» ❌: SH-1, SH-2 admin → 200 с вишлистом ребёнка; W-1 и L-3 с заголовком ребёнка → 404, БД без изменений; L-3 без заголовка → 404', async () => {
      const fixture = await createChildIsolationFixture(ctx);
      const { family } = fixture;
      const profileId = fixture.child.profileId;
      const list = await createWishlist(ctx, { family, profileId, title: 'Вишлист Р' });
      const item = await createWish(ctx, { family, profileId, title: 'Желание Р' });

      await addToWishlist(ctx, { wishlistId: list.id, wishId: item.id, familyId: family.id });
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId: fixture.admin.profileId });

      const adminCookie = fixture.cookies.admin;
      const shared = await ctx.app.inject({
        method: 'GET',
        url: '/api/shared-wishlists',
        headers: { cookie: adminCookie },
      });
      expect(shared.statusCode).toBe(200);
      expect(shared.json<{ wishlists: { id: string }[] }>().wishlists.map(({ id }) => id)).toEqual([
        list.id,
      ]);

      const one = await ctx.app.inject({
        method: 'GET',
        url: `/api/shared-wishlists/${list.id}`,
        headers: { cookie: adminCookie },
      });
      expect(one.statusCode).toBe(200);
      expect(one.body).toContain(item.title);

      for (const request of [
        withSelectedProfile({ method: 'GET', url: '/api/wishes' }, profileId),
        withSelectedProfile({ method: 'GET', url: `/api/wishlists/${list.id}` }, profileId),
        { method: 'GET' as const, url: `/api/wishlists/${list.id}` },
      ]) {
        await expectIsolated({ app: ctx.app, db: ctx.db, actorCookie: adminCookie, request });
      }

      // Тот же L-3 управляющего с заголовком ребёнка проходит.
      const control = await injectAsManager(ctx.app, fixture, {
        method: 'GET',
        url: `/api/wishlists/${list.id}`,
      });
      expect(control.statusCode).toBe(200);
    });
  });

  describe('US3 сценарий 6: управляющий с заголовком чужого профиля (FR-033)', () => {
    const targets = [
      ['взрослый участник семьи', 'adult'],
      ['детский профиль без управления', 'unmanagedChild'],
    ] as const;
    const requests: readonly (readonly [string, InjectOptions])[] = [
      ['W-1', { method: 'GET', url: '/api/wishes' }],
      ['W-2', { method: 'POST', url: '/api/wishes', payload: { title: 'Чужое' } }],
      ['L-1', { method: 'GET', url: '/api/wishlists' }],
      ['L-2', { method: 'POST', url: '/api/wishlists', payload: { title: 'Чужой' } }],
      ['L-17', { method: 'GET', url: '/api/wishlists/archive' }],
      ['EV-1', { method: 'GET', url: '/api/events' }],
      ['EV-2', { method: 'POST', url: '/api/events', payload: EVENT_INPUT }],
    ];

    for (const [routeId, request] of requests) {
      it.each(targets)(
        `F8 T037 US3 сценарий 6, FR-033: ${routeId} управляющего с X-Profile-Id — %s → 404, БД без изменений; с заголовком своего ребёнка → успех`,
        async (_title, key) => {
          const { fixture } = await profileFixture();

          // Данные целевого профиля есть: 404 не вызван пустотой.
          await createWish(ctx, { family: fixture.family, profileId: fixture.profiles[key] });

          await expectIsolated({
            app: ctx.app,
            db: ctx.db,
            actorCookie: fixture.managerCookie,
            request: withActor(ctx, request, fixture.managerCookie, fixture.profiles[key]),
          });

          const control = await ctx.app.inject(
            withActor(ctx, request, fixture.managerCookie, fixture.child.profileId),
          );
          expect(control.statusCode).toBeLessThan(300);
        },
      );
    }

    it.each(targets)(
      'F8 T037 US3 сценарий 6, FR-033: W-3 желания профиля «%s» с его X-Profile-Id → 404, тело без данных',
      async (_title, key) => {
        const { fixture } = await profileFixture();
        const target = await createWish(ctx, {
          family: fixture.family,
          profileId: fixture.profiles[key],
          title: 'Чужое желание',
        });

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: fixture.managerCookie,
          request: withSelectedProfile(
            { method: 'GET', url: `/api/wishes/${target.id}` },
            fixture.profiles[key],
          ),
        });
        expect(response.body).not.toContain('Чужое желание');
      },
    );
  });

  describe('AC-19: ответы о детском профиле — ровно ключи схем контракта, без брони (FR-035)', () => {
    it('F8 T037 AC-19, FR-035: CH-1 и CH-2 — ключи childProfilesResponseSchema и childProfileSchema', async () => {
      const { fixture } = await profileFixture();
      const adminCookie = await sessionCookie(ctx, fixture.adult);

      const created = await send(
        ctx,
        'POST',
        CHILDREN_URL,
        { displayName: 'Маша', managerProfileId: fixture.manager.profileId },
        { cookie: adminCookie },
      );
      expectContractBody(created, 201, childProfileSchema);

      for (const cookie of [adminCookie, fixture.managerCookie]) {
        const list = await ctx.app.inject({
          method: 'GET',
          url: CHILDREN_URL,
          headers: { cookie },
        });
        expectContractBody(list, 200, childProfilesResponseSchema);
        expect(list.json<{ children: unknown[] }>().children.length).toBeGreaterThan(0);
      }
    });

    it('F8 T037 AC-19, FR-035: W-1, W-3, L-1, L-3, L-6, EV-1 ребёнка с заголовком управляющего — ключи схем контракта', async () => {
      const { fixture, childWish, childWishlist } = await profileFixture();
      const cases: readonly (readonly [string, z.ZodType])[] = [
        ['/api/wishes', wishPoolResponseSchema],
        [`/api/wishes/${childWish.id}`, wishSchema],
        ['/api/wishlists', wishlistsResponseSchema],
        [`/api/wishlists/${childWishlist.id}`, wishlistSchema],
        [`/api/wishlists/${childWishlist.id}/wishes`, wishlistWishesResponseSchema],
        ['/api/events', eventsResponseSchema],
      ];

      for (const [url, schema] of cases) {
        const response = await injectAsManagerOf(fixture, { method: 'GET', url });

        expectContractBody(response, 200, schema);
        // Данные ребёнка в ответе есть: проверка ключей не прошла на пустом ответе.
        expect(response.body).toMatch(/Желание Р|Вишлист Р|Событие Р/);
      }
    });
  });

  function injectAsManagerOf(fixture: ProfileIsolationFixture, request: InjectOptions) {
    return ctx.app.inject(withActor(ctx, request, fixture.managerCookie, fixture.child.profileId));
  }

  describe('FR-037: без сессии с заголовком ребёнка → 401', () => {
    // Тела валидны: `400` по телу идёт раньше `401` (contracts/api.md, «Порядок отказов»).
    const PAYLOADS: Record<string, unknown> = {
      'POST /api/wishes': { title: 'Без сессии' },
      'PUT /api/wishes/:wishId': { title: 'Без сессии' },
      'POST /api/wishlists': { title: 'Без сессии' },
      'PUT /api/wishlists/:wishlistId': { title: 'Без сессии' },
      'POST /api/wishlists/:wishlistId/wishes': { wishIds: [UNKNOWN_ID] },
      'POST /api/events': EVENT_INPUT,
      'PUT /api/events/:eventId': EVENT_INPUT,
      'POST /api/wishlists/:wishlistId/shares': { profileIds: [UNKNOWN_ID] },
    };
    const ROUTES = [...PROFILE_SCOPED_ROUTES.map(({ route }) => route), `GET ${CHILDREN_URL}`];

    it('F8 T037 FR-037: перечень — 27 роутов выбранного профиля и CH-1', () => {
      expect(PROFILE_SCOPED_ROUTES).toHaveLength(27);
      expect(new Set(ROUTES).size).toBe(28);
    });

    it.each(ROUTES)(
      'F8 T037 FR-037, US3 сценарий 7: %s без сессии с X-Profile-Id ребёнка → 401 UNAUTHENTICATED, данных нет, БД без изменений',
      async (route) => {
        const { fixture, childWish, childWishlist, childEvent } = await profileFixture();
        const [method, path] = route.split(' ') as [NonNullable<InjectOptions['method']>, string];
        const ids: Record<string, string> = {
          wishId: childWish.id,
          wishlistId: childWishlist.id,
          eventId: childEvent.id,
          profileId: fixture.adult.profileId,
        };
        const url = path.replace(/:(\w+)/g, (_match, name: string) => ids[name] ?? UNKNOWN_ID);
        const payload = PAYLOADS[route];
        const before = await dbSnapshot(ctx.db);

        const response = await ctx.app.inject({
          method,
          url,
          headers: {
            origin: ctx.config.appUrl,
            [SELECTED_PROFILE_HEADER]: fixture.child.profileId,
          },
          ...(payload === undefined ? {} : { payload: payload as object }),
        });

        expectEnvelope(response, 401, 'UNAUTHENTICATED');
        expect(response.body).not.toMatch(/Желание Р|Вишлист Р|Событие Р|Ребёнок Р/);
        expect(await dbSnapshot(ctx.db)).toEqual(before);
      },
    );
  });

  describe('S-4: SH-1, SH-2, G-1 игнорируют X-Profile-Id (FR-010; contracts/api.md, «Выбранный профиль»)', () => {
    // Вишлист admin открыт управляющему Р и Р2 и имеет активную ссылку.
    async function sharedFixture() {
      const fixture = await createChildIsolationFixture(ctx);
      const { family } = fixture;
      const list = await createWishlist(ctx, {
        family,
        profileId: fixture.admin.profileId,
        title: 'Вишлист admin',
      });
      const item = await createWish(ctx, {
        family,
        profileId: fixture.admin.profileId,
        title: 'Желание admin',
      });

      await addToWishlist(ctx, { wishlistId: list.id, wishId: item.id, familyId: family.id });
      await shareWishlist(ctx, {
        family,
        wishlistId: list.id,
        profileId: fixture.manager.profileId,
      });
      const link = await createShareLink(ctx, { family, wishlistId: list.id });

      return { fixture, list, link };
    }

    function expectSameResponse(withHeader: TestResponse, without: TestResponse): void {
      expect(withHeader.statusCode).toBe(without.statusCode);
      expect(withHeader.body).toBe(without.body);
    }

    it.each([
      ['SH-1', false],
      ['SH-2', true],
    ] as const)(
      'F8 T037 S-4: %s получателя — управляющего Р — с X-Profile-Id Р → тот же статус 200 и то же тело, что без заголовка',
      async (_routeId, byId) => {
        const { fixture, list } = await sharedFixture();
        const request: InjectOptions = {
          method: 'GET',
          url: byId ? `/api/shared-wishlists/${list.id}` : '/api/shared-wishlists',
          headers: { cookie: fixture.cookies.manager },
        };

        const without = await ctx.app.inject(request);
        const withHeader = await ctx.app.inject(
          withSelectedProfile(request, fixture.child.profileId),
        );

        expect(without.statusCode).toBe(200);
        expect(without.body).toContain('Вишлист admin');
        expectSameResponse(withHeader, without);
      },
    );

    it('F8 T037 S-4: G-1 гостя с X-Profile-Id ребёнка → тот же статус 200 и то же тело, что без заголовка', async () => {
      const { fixture, link } = await sharedFixture();
      const request: InjectOptions = {
        method: 'GET',
        url: '/api/public/wishlist',
        headers: { authorization: `Bearer ${link.token}` },
        remoteAddress: '203.0.113.137',
      };

      const without = await ctx.app.inject(request);
      const withHeader = await ctx.app.inject(
        withSelectedProfile(request, fixture.child.profileId),
      );

      expect(without.statusCode).toBe(200);
      expect(without.body).toContain('Вишлист admin');
      expectSameResponse(withHeader, without);
    });
  });
});
