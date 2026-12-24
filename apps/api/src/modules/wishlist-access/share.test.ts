import { SHARE_PROFILES_MAX, type ErrorEnvelope } from '@family-wishlist/shared';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { member, wishlistShare } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createTwoFamilies,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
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
import { expectIsolated } from '../../test/isolation.js';

// F5 T018, L-12. Источник: specs/006-wishlist-access/tasks.md T018; spec.md US1 (сценарии 1, 8,
// 9), US2 (сценарии 3, 4, 7, 8), FR-001, FR-003…FR-005, FR-037…FR-039, FR-041, ✅ Q-12, ✅ Q-57;
// contracts/api.md L-12, «Уточнения», «Примеры ошибок валидации», «Изоляция»; research.md R-3,
// R-8 (S-9: участник — строка `member`); data-model.md I-1, I-6; D-01, D-07; AC-1, AC-9;
// N-SEC-02, N-SEC-13. `assertCan` настоящий; отказ `assertCan` — `forbidden.test.ts`.

const FOREIGN_ORIGIN = 'https://evil.example.com';
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

type SendOptions = { cookie?: string; origin?: string | null };

type Setup = {
  family: TestFamily;
  admin: TestUser;
  owner: TestUser;
  recipient: TestUser;
  outsider: TestUser;
  wishlistId: string;
  ownerCookie: string;
};

describe('F5 T018 L-12 POST /api/wishlists/:wishlistId/shares', () => {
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

  function postShares(wishlistId: string, payload: unknown, options: SendOptions = {}) {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method: 'POST',
      url: `/api/wishlists/${wishlistId}/shares`,
      headers,
      payload: payload as object,
    });
  }

  // Владелец — member; в семье ещё admin, member-получатель (без доступа до теста) и member без доступа.
  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const recipient = await addMember(ctx, family);
    const outsider = await addMember(ctx, family);
    const list = await createWishlist(ctx, { family, profileId: owner.profileId });

    return {
      family,
      admin,
      owner,
      recipient,
      outsider,
      wishlistId: list.id,
      ownerCookie: await sessionCookie(ctx, owner),
    };
  }

  async function shares(wishlistId?: string) {
    const query = ctx.db
      .select({
        wishlistId: wishlistShare.wishlistId,
        profileId: wishlistShare.recipientProfileId,
        familyId: wishlistShare.familyId,
        createdAt: wishlistShare.createdAt,
      })
      .from(wishlistShare);

    return (wishlistId ? query.where(eq(wishlistShare.wishlistId, wishlistId)) : query).orderBy(
      asc(wishlistShare.recipientProfileId),
    );
  }

  async function recipientIds(wishlistId: string): Promise<string[]> {
    return (await shares(wishlistId)).map((row) => row.profileId).sort();
  }

  function expectNoContent(response: TestResponse): void {
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  function expectFields(response: TestResponse, fields: { path: string; code: string }[]) {
    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(response.json<ErrorEnvelope>().error.fields).toEqual(fields);
  }

  describe('открытие (AC-1, FR-001, FR-003)', () => {
    it('F5 T018 AC-1, FR-001, I-1: один профиль → 204; строка wishlist_share с family_id вишлиста; Cache-Control: no-store', async () => {
      const { family, recipient, wishlistId, ownerCookie } = await setup();

      const response = await postShares(
        wishlistId,
        { profileIds: [recipient.profileId] },
        { cookie: ownerCookie },
      );

      expectNoContent(response);
      expect(response.headers['cache-control']).toBe('no-store');
      const rows = await shares();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        wishlistId,
        profileId: recipient.profileId,
        familyId: family.id,
      });
    });

    it('F5 T018 FR-001: несколько профилей одним запросом → 204; доступ у каждого', async () => {
      const { admin, recipient, outsider, wishlistId, ownerCookie } = await setup();

      expectNoContent(
        await postShares(
          wishlistId,
          { profileIds: [recipient.profileId, outsider.profileId, admin.profileId] },
          { cookie: ownerCookie },
        ),
      );

      expect(await recipientIds(wishlistId)).toEqual(
        [recipient.profileId, outsider.profileId, admin.profileId].sort(),
      );
    });

    it('F5 T018 contracts/api.md «Типы»: повтор profileId в теле — одна строка', async () => {
      const { recipient, wishlistId, ownerCookie } = await setup();

      expectNoContent(
        await postShares(
          wishlistId,
          { profileIds: [recipient.profileId, recipient.profileId] },
          { cookie: ownerCookie },
        ),
      );

      expect(await recipientIds(wishlistId)).toEqual([recipient.profileId]);
    });

    it('F5 T018 FR-004, I-6, US1 сценарий 8: повторный L-12 тому же профилю → 204; одна строка, created_at не изменился', async () => {
      const { family, recipient, outsider, wishlistId, ownerCookie } = await setup();
      const openedAt = new Date('2026-11-01T10:00:00.000Z');
      await shareWishlist(ctx, {
        family,
        wishlistId,
        profileId: recipient.profileId,
        createdAt: openedAt,
      });

      expectNoContent(
        await postShares(
          wishlistId,
          { profileIds: [recipient.profileId, outsider.profileId] },
          { cookie: ownerCookie },
        ),
      );

      const rows = await shares(wishlistId);
      expect(rows.map((row) => row.profileId).sort()).toEqual(
        [recipient.profileId, outsider.profileId].sort(),
      );
      expect(rows.find((row) => row.profileId === recipient.profileId)?.createdAt).toEqual(
        openedAt,
      );
    });

    it('F5 T018 contracts/api.md «Общие правила»: familyId, ownerProfileId, wishlistId, createdAt в теле игнорируются', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const list = await createWishlist(ctx, { family: a.family, profileId: a.admin.profileId });
      const otherList = await createWishlist(ctx, {
        family: a.family,
        profileId: a.member.profileId,
      });

      expectNoContent(
        await postShares(
          list.id,
          {
            profileIds: [a.member.profileId],
            familyId: b.family.id,
            ownerProfileId: a.member.profileId,
            wishlistId: otherList.id,
            createdAt: '2000-01-01T00:00:00.000Z',
          },
          { cookie: await sessionCookie(ctx, a.admin) },
        ),
      );

      const rows = await shares();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        wishlistId: list.id,
        profileId: a.member.profileId,
        familyId: a.family.id,
      });
      expect(rows[0]?.createdAt.getUTCFullYear()).not.toBe(2000);
    });

    it('F5 T018 ✅ Q-12: получатель-admin принимается → 204', async () => {
      const { admin, wishlistId, ownerCookie } = await setup();

      expectNoContent(
        await postShares(wishlistId, { profileIds: [admin.profileId] }, { cookie: ownerCookie }),
      );

      expect(await recipientIds(wishlistId)).toEqual([admin.profileId]);
    });

    it('F5 T018 FR-003, ✅ Q-57, US1 сценарий 9: участник, вступивший после L-12, доступа не получает', async () => {
      const { family, recipient, wishlistId, ownerCookie } = await setup();

      expectNoContent(
        await postShares(
          wishlistId,
          { profileIds: [recipient.profileId] },
          { cookie: ownerCookie },
        ),
      );
      const newcomer = await addMember(ctx, family);

      expect(await recipientIds(wishlistId)).toEqual([recipient.profileId]);
      expect(
        await ctx.db
          .select()
          .from(wishlistShare)
          .where(eq(wishlistShare.recipientProfileId, newcomer.profileId)),
      ).toEqual([]);
    });
  });

  describe('недопустимый получатель (AC-9, FR-005, D-07, R-8)', () => {
    it.each(['владелец', 'профиль другой семьи', 'несуществующий UUID'] as const)(
      'F5 T018 AC-9, FR-005: получатель — %s → 404, доступ не создан; допустимый → 204',
      async (kind) => {
        const { a, b } = await createTwoFamilies(ctx);
        const owner = a.member;
        const list = await createWishlist(ctx, { family: a.family, profileId: owner.profileId });
        const cookie = await sessionCookie(ctx, owner);
        const invalid =
          kind === 'владелец'
            ? owner.profileId
            : kind === 'профиль другой семьи'
              ? b.member.profileId
              : UNKNOWN_ID;

        expectNotFound(await postShares(list.id, { profileIds: [invalid] }, { cookie }));
        expect(await shares()).toEqual([]);

        expectNoContent(await postShares(list.id, { profileIds: [a.admin.profileId] }, { cookie }));
        expect(await recipientIds(list.id)).toEqual([a.admin.profileId]);
      },
    );

    it('F5 T018 S-9, R-8: профиль с user_id без строки member в семье → 404, доступ не создан; допустимый → 204', async () => {
      const { family, recipient, outsider, wishlistId, ownerCookie } = await setup();
      // Участие удалено мимо профиля (путь Better Auth без хуков профиля): профиль остался.
      await ctx.db
        .delete(member)
        .where(and(eq(member.userId, outsider.userId), eq(member.organizationId, family.id)));

      expectNotFound(
        await postShares(wishlistId, { profileIds: [outsider.profileId] }, { cookie: ownerCookie }),
      );
      expect(await shares()).toEqual([]);

      expectNoContent(
        await postShares(
          wishlistId,
          { profileIds: [recipient.profileId] },
          { cookie: ownerCookie },
        ),
      );
    });

    it('F5 T018 AC-9, R-8: пакет «допустимый + недопустимый» → 404, ни одна строка не создана', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const list = await createWishlist(ctx, { family: a.family, profileId: a.admin.profileId });
      const cookie = await sessionCookie(ctx, a.admin);

      for (const invalid of [a.admin.profileId, b.member.profileId, UNKNOWN_ID]) {
        expectNotFound(
          await postShares(list.id, { profileIds: [a.member.profileId, invalid] }, { cookie }),
        );
        expect(await shares()).toEqual([]);
      }

      expectNoContent(await postShares(list.id, { profileIds: [a.member.profileId] }, { cookie }));
    });

    it('F5 T018 AC-16, N-SEC-02: профиль другой семьи в profileIds → 404, данных другой семьи нет', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const list = await createWishlist(ctx, { family: a.family, profileId: a.admin.profileId });
      const cookie = await sessionCookie(ctx, a.admin);

      const response = await postShares(list.id, { profileIds: [b.admin.profileId] }, { cookie });

      expectNotFound(response);
      expect(response.body).not.toContain(b.admin.displayName);
      expect(await shares()).toEqual([]);
      expectNoContent(await postShares(list.id, { profileIds: [a.member.profileId] }, { cookie }));
    });
  });

  describe('валидация тела (contracts/api.md, «Примеры ошибок валидации»)', () => {
    it.each([
      ['пустой массив', { profileIds: [] }, [{ path: 'profileIds', code: 'too_small' }]],
      [
        'не UUID',
        { profileIds: ['not-a-uuid'] },
        [{ path: 'profileIds.0', code: 'invalid_format' }],
      ],
      [
        `${SHARE_PROFILES_MAX + 1} элемент`,
        {
          profileIds: Array.from(
            { length: SHARE_PROFILES_MAX + 1 },
            (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
          ),
        },
        [{ path: 'profileIds', code: 'too_big' }],
      ],
    ] as const)(
      'F5 T018 contracts/api.md: %s → 400 VALIDATION_ERROR с fields, строк нет; валидное тело → 204',
      async (_title, payload, fields) => {
        const { recipient, wishlistId, ownerCookie } = await setup();

        expectFields(await postShares(wishlistId, payload, { cookie: ownerCookie }), [...fields]);
        expect(await shares()).toEqual([]);

        expectNoContent(
          await postShares(
            wishlistId,
            { profileIds: [recipient.profileId] },
            { cookie: ownerCookie },
          ),
        );
      },
    );

    it('F5 T018 R-3: невалидное тело без сессии → 400, а не 401; без сессии с валидным телом → 401', async () => {
      const { recipient, wishlistId, ownerCookie } = await setup();

      expectFields(await postShares(wishlistId, { profileIds: [] }), [
        { path: 'profileIds', code: 'too_small' },
      ]);
      expectEnvelope(
        await postShares(wishlistId, { profileIds: [recipient.profileId] }),
        401,
        'UNAUTHENTICATED',
      );
      expect(await shares()).toEqual([]);

      expectNoContent(
        await postShares(
          wishlistId,
          { profileIds: [recipient.profileId] },
          { cookie: ownerCookie },
        ),
      );
    });

    it.each([
      ['не в формате UUID', 'not-a-uuid'],
      ['несуществующий UUID', UNKNOWN_ID],
    ])('F5 T018 C19, R-3: wishlistId %s без сессии → 401, а не 404', async (_title, rawId) => {
      const { recipient, wishlistId, ownerCookie } = await setup();

      expectEnvelope(
        await postShares(rawId, { profileIds: [recipient.profileId] }),
        401,
        'UNAUTHENTICATED',
      );
      expectNoContent(
        await postShares(
          wishlistId,
          { profileIds: [recipient.profileId] },
          { cookie: ownerCookie },
        ),
      );
    });
  });

  describe('проверка Origin (FR-041, N-SEC-13)', () => {
    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ] as const)(
      'F5 T018 FR-041: %s → 403 ORIGIN_NOT_ALLOWED, строк нет; с Origin приложения → 204',
      async (_title, origin) => {
        const { recipient, wishlistId, ownerCookie } = await setup();
        const payload = { profileIds: [recipient.profileId] };

        expectEnvelope(
          await postShares(wishlistId, payload, { cookie: ownerCookie, origin }),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
        expect(await shares()).toEqual([]);

        expectNoContent(await postShares(wishlistId, payload, { cookie: ownerCookie }));
      },
    );
  });

  describe('только владелец: получатель, член семьи без доступа, admin — 404 (AC-8, FR-014, US2 сценарии 3, 8)', () => {
    it.each(['recipient', 'outsider', 'admin'] as const)(
      'F5 T018 AC-8, FR-014, ✅ Q-40, N-SEC-02: %s открывает вишлист владельца → 404, БД без изменений; владелец → 204',
      async (who) => {
        const users = await setup();
        await shareWishlist(ctx, {
          family: users.family,
          wishlistId: users.wishlistId,
          profileId: users.recipient.profileId,
        });
        // Цель — профиль без доступа, кроме самого актора.
        const target = who === 'outsider' ? users.admin : users.outsider;

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[who]),
          request: {
            method: 'POST',
            url: `/api/wishlists/${users.wishlistId}/shares`,
            headers: { origin: ctx.config.appUrl },
            payload: { profileIds: [target.profileId] },
          },
        });

        // Тот же запрос под владельцем проходит: 404 выше — из-за области, а не отсутствия роута.
        expectNoContent(
          await postShares(
            users.wishlistId,
            { profileIds: [target.profileId] },
            { cookie: users.ownerCookie },
          ),
        );
      },
    );
  });

  describe('изоляция семей (AC-16, US2 сценарий 7, N-SEC-02)', () => {
    it.each([
      ['member', 'admin'],
      ['admin', 'member'],
      ['member', 'member'],
      ['admin', 'admin'],
    ] as const)(
      'F5 T018 AC-16, N-SEC-02: %s семьи А открывает себе вишлист %s семьи Б → 404, БД без изменений; владелец → 204',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const owner = b[ownerRole];
        const candidate = ownerRole === 'admin' ? b.member : b.admin;
        const list = await createWishlist(ctx, { family: b.family, profileId: owner.profileId });

        for (const profileId of [a[actorRole].profileId, candidate.profileId]) {
          await expectIsolated({
            app: ctx.app,
            db: ctx.db,
            actorCookie: await sessionCookie(ctx, a[actorRole]),
            request: {
              method: 'POST',
              url: `/api/wishlists/${list.id}/shares`,
              headers: { origin: ctx.config.appUrl },
              payload: { profileIds: [profileId] },
            },
          });
        }

        expectNoContent(
          await postShares(
            list.id,
            { profileIds: [candidate.profileId] },
            { cookie: await sessionCookie(ctx, owner) },
          ),
        );
      },
    );
  });

  describe('единый 404 (FR-038, FR-039)', () => {
    it.each([
      ['несуществующий UUID', UNKNOWN_ID],
      ['не в формате UUID', 'not-a-uuid'],
      ['UUID с лишним символом', `${UNKNOWN_ID}0`],
    ])(
      'F5 T018 FR-038, FR-039: wishlistId — %s → 404 NOT_FOUND, строк нет; свой вишлист → 204',
      async (_title, rawId) => {
        const { recipient, wishlistId, ownerCookie } = await setup();
        const payload = { profileIds: [recipient.profileId] };

        expectNotFound(await postShares(rawId, payload, { cookie: ownerCookie }));
        expect(await shares()).toEqual([]);

        expectNoContent(await postShares(wishlistId, payload, { cookie: ownerCookie }));
      },
    );

    it('F5 T018 FR-038: тела ответов на несуществующий и не-UUID вишлист равны; свой вишлист → 204', async () => {
      const { recipient, wishlistId, ownerCookie } = await setup();
      const payload = { profileIds: [recipient.profileId] };

      const responses = [
        await postShares(UNKNOWN_ID, payload, { cookie: ownerCookie }),
        await postShares('not-a-uuid', payload, { cookie: ownerCookie }),
      ];

      for (const response of responses) expectNotFound(response);
      expect(new Set(responses.map((response) => response.body)).size).toBe(1);

      // Контроль: роут есть — свой вишлист открывается.
      expectNoContent(await postShares(wishlistId, payload, { cookie: ownerCookie }));
    });
  });

  describe('одновременные запросы (R-8)', () => {
    it('F5 T018 R-8, D-22: L-12 и L-5 одного вишлиста одновременно — 204 или 404, не 500; доступов удалённого вишлиста нет', async () => {
      const { family, owner, recipient, ownerCookie } = await setup();

      for (let round = 0; round < 5; round += 1) {
        const list = await createWishlist(ctx, { family, profileId: owner.profileId });

        const [shared, deleted] = await Promise.all([
          postShares(list.id, { profileIds: [recipient.profileId] }, { cookie: ownerCookie }),
          ctx.app.inject({
            method: 'DELETE',
            url: `/api/wishlists/${list.id}`,
            headers: { cookie: ownerCookie, origin: ctx.config.appUrl },
          }),
        ]);

        expect([204, 404]).toContain(shared.statusCode);
        expect(deleted.statusCode).toBe(204);
        expect(await shares(list.id)).toEqual([]);
      }

      // Контроль: роут есть — открытие существующего вишлиста проходит.
      const list = await createWishlist(ctx, { family, profileId: owner.profileId });
      expectNoContent(
        await postShares(list.id, { profileIds: [recipient.profileId] }, { cookie: ownerCookie }),
      );
    });
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Доступ к вишлисту», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 L-12 POST /api/wishlists/:wishlistId/shares: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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
    'F8 T036 AC-7, FR-032, permissions.md «Доступ к вишлисту» «%s» ❌: L-12, вишлист ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 204',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await createWishlist(ctx, {
        family: fixture.family,
        profileId: fixture.child.profileId,
        title: `Вишлист Р`,
      });
      const request = {
        method: 'POST' as const,
        url: `/api/wishlists/${data.id}/shares`,
        headers: { origin: ctx.config.appUrl },
        payload: { profileIds: [fixture.recipient.profileId] },
      };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(204);
    },
  );

  it('F8 T036 S-2, FR-033: L-12, управляющий Р и Р2 — вишлист Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 204', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await createWishlist(ctx, {
      family: fixture.family,
      profileId: fixture.sibling.profileId,
      title: `Вишлист Р2`,
    });
    const request = {
      method: 'POST' as const,
      url: `/api/wishlists/${data.id}/shares`,
      headers: { origin: ctx.config.appUrl },
      payload: { profileIds: [fixture.recipient.profileId] },
    };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(204);
  });
});
