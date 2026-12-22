import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wishlistShare } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createShareLink,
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
  type ChildIsolationFixture,
} from '../../test/child-isolation.js';
import { dbSnapshot, expectIsolated } from '../../test/isolation.js';

// F5 T019, L-13. Источник: specs/006-wishlist-access/tasks.md T019; spec.md US2 (сценарии 3, 7, 8),
// FR-006, FR-014, FR-037…FR-039, FR-041; Clarifications (подтверждения нет); contracts/api.md L-13,
// «Уточнения», «Изоляция»; research.md R-3, R-8; N-SEC-02, N-SEC-13. `assertCan` настоящий; отказ
// `assertCan` — `forbidden.test.ts`.

const FOREIGN_ORIGIN = 'https://evil.example.com';
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const NON_UUID_IDS = [
  ['слово', 'not-a-uuid'],
  ['UUID с лишним символом', `${UNKNOWN_ID}0`],
  ['кавычка и SQL', encodeURIComponent("' OR 1=1 --")],
] as const;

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

describe('F5 T019 L-13 DELETE /api/wishlists/:wishlistId/shares/:profileId', () => {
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

  function deleteShare(wishlistId: string, profileId: string, options: SendOptions = {}) {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({
      method: 'DELETE',
      url: `/api/wishlists/${wishlistId}/shares/${profileId}`,
      headers,
    });
  }

  // Владелец — member; вишлист открыт получателю; член семьи без доступа и admin доступа не имеют.
  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const recipient = await addMember(ctx, family);
    const outsider = await addMember(ctx, family);
    const list = await createWishlist(ctx, { family, profileId: owner.profileId });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });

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

  async function recipientIds(wishlistId: string): Promise<string[]> {
    const rows = await ctx.db
      .select({ profileId: wishlistShare.recipientProfileId })
      .from(wishlistShare)
      .where(eq(wishlistShare.wishlistId, wishlistId))
      .orderBy(asc(wishlistShare.recipientProfileId));

    return rows.map((row) => row.profileId);
  }

  function expectNoContent(response: TestResponse): void {
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  describe('отзыв доступа (FR-006)', () => {
    it('F5 T019 FR-006: получатель → 204 без тела, строка удалена, другие доступы на месте; Cache-Control: no-store', async () => {
      const { family, recipient, outsider, wishlistId, ownerCookie } = await setup();
      await shareWishlist(ctx, { family, wishlistId, profileId: outsider.profileId });

      const response = await deleteShare(wishlistId, recipient.profileId, {
        cookie: ownerCookie,
      });

      expectNoContent(response);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(await recipientIds(wishlistId)).toEqual([outsider.profileId]);
    });

    it('F5 T019 FR-006: повторный отзыв того же профиля → 404', async () => {
      const { recipient, wishlistId, ownerCookie } = await setup();

      expectNoContent(await deleteShare(wishlistId, recipient.profileId, { cookie: ownerCookie }));
      expectNotFound(await deleteShare(wishlistId, recipient.profileId, { cookie: ownerCookie }));
    });
  });

  describe('профиль не получатель (contracts/api.md L-13, R-8)', () => {
    it.each([
      'член семьи без доступа',
      'получатель другого вишлиста владельца',
      'профиль другой семьи',
      'несуществующий UUID',
    ] as const)(
      'F5 T019 R-8: profileId — %s → 404, БД без изменений; получатель → 204',
      async (kind) => {
        const users = await setup();
        const { family, owner, recipient, outsider, wishlistId, ownerCookie } = users;
        let profileId: string;

        if (kind === 'член семьи без доступа') {
          profileId = outsider.profileId;
        } else if (kind === 'получатель другого вишлиста владельца') {
          const other = await createWishlist(ctx, { family, profileId: owner.profileId });
          await shareWishlist(ctx, { family, wishlistId: other.id, profileId: outsider.profileId });
          profileId = outsider.profileId;
        } else if (kind === 'профиль другой семьи') {
          profileId = (await createFamily(ctx)).admin.profileId;
        } else {
          profileId = UNKNOWN_ID;
        }
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await deleteShare(wishlistId, profileId, { cookie: ownerCookie }));
        expect(await dbSnapshot(ctx.db)).toEqual(before);

        expectNoContent(
          await deleteShare(wishlistId, recipient.profileId, { cookie: ownerCookie }),
        );
      },
    );
  });

  describe('единый 404 (FR-038, FR-039, C19)', () => {
    it.each(NON_UUID_IDS)(
      'F5 T019 FR-039: wishlistId не в формате UUID (%s) → 404, БД без изменений; свой вишлист → 204',
      async (_title, rawId) => {
        const { recipient, wishlistId, ownerCookie } = await setup();
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await deleteShare(rawId, recipient.profileId, { cookie: ownerCookie }));
        expect(await dbSnapshot(ctx.db)).toEqual(before);

        expectNoContent(
          await deleteShare(wishlistId, recipient.profileId, { cookie: ownerCookie }),
        );
      },
    );

    it.each(NON_UUID_IDS)(
      'F5 T019 FR-039: profileId не в формате UUID (%s) → 404, БД без изменений; получатель → 204',
      async (_title, rawId) => {
        const { recipient, wishlistId, ownerCookie } = await setup();
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await deleteShare(wishlistId, rawId, { cookie: ownerCookie }));
        expect(await dbSnapshot(ctx.db)).toEqual(before);

        expectNoContent(
          await deleteShare(wishlistId, recipient.profileId, { cookie: ownerCookie }),
        );
      },
    );

    it('F5 T019 FR-038: несуществующий wishlistId → 404; тела ответов на не-UUID и несуществующий равны', async () => {
      const { recipient, wishlistId, ownerCookie } = await setup();

      const responses = [
        await deleteShare(UNKNOWN_ID, recipient.profileId, { cookie: ownerCookie }),
        await deleteShare('not-a-uuid', recipient.profileId, { cookie: ownerCookie }),
        await deleteShare(wishlistId, 'not-a-uuid', { cookie: ownerCookie }),
        await deleteShare(wishlistId, UNKNOWN_ID, { cookie: ownerCookie }),
      ];

      for (const response of responses) expectNotFound(response);
      expect(new Set(responses.map((response) => response.body)).size).toBe(1);
      expectNoContent(await deleteShare(wishlistId, recipient.profileId, { cookie: ownerCookie }));
    });
  });

  describe('только владелец: получатель, член семьи без доступа, admin — 404 (AC-8, FR-014, US2 сценарии 3, 8)', () => {
    it.each(['recipient', 'outsider', 'admin'] as const)(
      'F5 T019 AC-8, FR-014, ✅ Q-40, N-SEC-02: %s отзывает доступ вишлиста владельца → 404, БД без изменений; владелец → 204',
      async (who) => {
        const users = await setup();

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[who]),
          request: {
            method: 'DELETE',
            url: `/api/wishlists/${users.wishlistId}/shares/${users.recipient.profileId}`,
            headers: { origin: ctx.config.appUrl },
          },
        });

        expect(await recipientIds(users.wishlistId)).toEqual([users.recipient.profileId]);
        // Тот же запрос под владельцем проходит: 404 выше — из-за области, а не отсутствия роута.
        expectNoContent(
          await deleteShare(users.wishlistId, users.recipient.profileId, {
            cookie: users.ownerCookie,
          }),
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
      'F5 T019 AC-16, N-SEC-02: %s семьи А отзывает доступ вишлиста %s семьи Б → 404, БД без изменений; владелец → 204',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const owner = b[ownerRole];
        const recipient = ownerRole === 'admin' ? b.member : b.admin;
        const list = await createWishlist(ctx, { family: b.family, profileId: owner.profileId });
        await shareWishlist(ctx, {
          family: b.family,
          wishlistId: list.id,
          profileId: recipient.profileId,
        });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: {
            method: 'DELETE',
            url: `/api/wishlists/${list.id}/shares/${recipient.profileId}`,
            headers: { origin: ctx.config.appUrl },
          },
        });

        expectNoContent(
          await deleteShare(list.id, recipient.profileId, {
            cookie: await sessionCookie(ctx, owner),
          }),
        );
      },
    );
  });

  describe('порядок отказов (R-3, C19)', () => {
    it.each([
      ['свой вишлист', 'own'],
      ['не в формате UUID', 'not-a-uuid'],
      ['несуществующий UUID', UNKNOWN_ID],
    ])(
      'F5 T019 R-3, C19: без сессии, wishlistId — %s → 401, строка на месте; владелец → 204',
      async (_title, key) => {
        const { recipient, wishlistId, ownerCookie } = await setup();

        expectEnvelope(
          await deleteShare(key === 'own' ? wishlistId : key, recipient.profileId),
          401,
          'UNAUTHENTICATED',
        );
        expect(await recipientIds(wishlistId)).toEqual([recipient.profileId]);

        expectNoContent(
          await deleteShare(wishlistId, recipient.profileId, { cookie: ownerCookie }),
        );
      },
    );

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ] as const)(
      'F5 T019 FR-041, N-SEC-13: %s → 403 ORIGIN_NOT_ALLOWED, строка на месте; с Origin приложения → 204',
      async (_title, origin) => {
        const { recipient, wishlistId, ownerCookie } = await setup();

        expectEnvelope(
          await deleteShare(wishlistId, recipient.profileId, { cookie: ownerCookie, origin }),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
        expect(await recipientIds(wishlistId)).toEqual([recipient.profileId]);

        expectNoContent(
          await deleteShare(wishlistId, recipient.profileId, { cookie: ownerCookie }),
        );
      },
    );
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Доступ к вишлисту», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 L-13 DELETE /api/wishlists/:wishlistId/shares/:profileId: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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

  // Вишлист профиля, открытый получателю, с активной ссылкой.
  async function sharedList(fixture: ChildIsolationFixture, profileId: string, name: string) {
    const { family } = fixture;
    const list = await createWishlist(ctx, { family, profileId, title: `Вишлист ${name}` });

    await shareWishlist(ctx, {
      family,
      wishlistId: list.id,
      profileId: fixture.recipient.profileId,
    });
    await createShareLink(ctx, { family, wishlistId: list.id });

    return list;
  }

  it.each(CHILD_ISOLATION_ACTORS)(
    'F8 T036 AC-7, FR-032, permissions.md «Доступ к вишлисту» «%s» ❌: L-13, доступ получателя ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 204',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await sharedList(fixture, fixture.child.profileId, 'Р');
      const request = {
        method: 'DELETE' as const,
        url: `/api/wishlists/${data.id}/shares/${fixture.recipient.profileId}`,
        headers: { origin: ctx.config.appUrl },
      };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(204);
    },
  );

  it('F8 T036 S-2, FR-033: L-13, управляющий Р и Р2 — доступ получателя Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 204', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await sharedList(fixture, fixture.sibling.profileId, 'Р2');
    const request = {
      method: 'DELETE' as const,
      url: `/api/wishlists/${data.id}/shares/${fixture.recipient.profileId}`,
      headers: { origin: ctx.config.appUrl },
    };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(204);
  });
});
