import {
  errorEnvelopeSchema,
  wishlistAccessSchema,
  wishlistRecipientSchema,
  type WishlistAccess,
} from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createShareLink,
  createTwoFamilies,
  createWishlist,
  invitationTokenHash,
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

// F5 T017, L-11. Источник: specs/006-wishlist-access/tasks.md T017; spec.md US1 (сценарий 1),
// US2 (сценарии 5, 7, 9), FR-002, FR-037…FR-040, ✅ Q-64; contracts/api.md L-11, «Общие правила»,
// «Уточнения», «Изоляция»; research.md R-2, R-3, R-10, R-22; docs/nfr.md N-SEC-02; C19.
// `assertCan` настоящий; отказ `assertCan` — `forbidden.test.ts`.

const ACCESS_KEYS = Object.keys(wishlistAccessSchema.shape).sort();
const RECIPIENT_KEYS = Object.keys(wishlistRecipientSchema.shape).sort();
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const NON_UUID_IDS = [
  ['слово', 'not-a-uuid'],
  ['UUID с лишним символом', `${UNKNOWN_ID}0`],
  ['кавычка и SQL', encodeURIComponent("' OR 1=1 --")],
  ['100 символов', 'a'.repeat(100)],
] as const;
const LONG_ID = 'a'.repeat(101);

// Семья: владелец вишлиста — member, получатель — второй member, член семьи без доступа — третий
// member, admin — без владения и без доступа.
type Setup = {
  family: TestFamily;
  admin: TestUser;
  owner: TestUser;
  recipient: TestUser;
  outsider: TestUser;
  wishlistId: string;
};

describe('F5 T017 L-11 GET /api/wishlists/:wishlistId/access', () => {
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

  function getAccess(wishlistId: string, cookie?: string) {
    return ctx.app.inject({
      method: 'GET',
      url: `/api/wishlists/${wishlistId}/access`,
      headers: cookie ? { cookie } : {},
    });
  }

  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Владелец' });
    const recipient = await addMember(ctx, family, { displayName: 'Борис' });
    const outsider = await addMember(ctx, family, { displayName: 'Вера' });
    const list = await createWishlist(ctx, { family, profileId: owner.profileId });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });

    return { family, admin, owner, recipient, outsider, wishlistId: list.id };
  }

  function expectAccess(response: TestResponse): WishlistAccess {
    expect(response.statusCode).toBe(200);
    const body = response.json<WishlistAccess>();

    // Строгие ключи: полей брони, токена, хеша и id ссылки нет (FR-040, FR-017).
    expect(Object.keys(body).sort()).toEqual(ACCESS_KEYS);
    expect(Object.keys(body.link)).toEqual(['active']);
    for (const recipient of body.recipients) {
      expect(Object.keys(recipient).sort()).toEqual(RECIPIENT_KEYS);
    }
    expect(wishlistAccessSchema.safeParse(body).success).toBe(true);

    return body;
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  describe('владелец (FR-002)', () => {
    it('F5 T017 FR-002: вишлист без доступов и ссылок → 200 { recipients: [], link: { active: false } }, Cache-Control: no-store', async () => {
      const { family, admin } = await createFamily(ctx);
      const list = await createWishlist(ctx, { family, profileId: admin.profileId });

      const response = await getAccess(list.id, await sessionCookie(ctx, admin));

      expect(expectAccess(response)).toEqual({ recipients: [], link: { active: false } });
      expect(response.headers['cache-control']).toBe('no-store');
    });

    it('F5 T017 FR-002, AC-1: получатели — profileId и displayName в порядке created_at, при равенстве profileId', async () => {
      const { family, admin } = await createFamily(ctx);
      const members = [
        await addMember(ctx, family, { displayName: 'Первый' }),
        await addMember(ctx, family, { displayName: 'Второй' }),
        await addMember(ctx, family, { displayName: 'Третий' }),
      ];
      const list = await createWishlist(ctx, { family, profileId: admin.profileId });
      const early = new Date('2026-12-01T10:00:00.000Z');
      const late = new Date('2026-12-02T10:00:00.000Z');
      const [lateMember, ...earlyMembers] = members as [TestUser, TestUser, TestUser];

      await shareWishlist(ctx, {
        family,
        wishlistId: list.id,
        profileId: lateMember.profileId,
        createdAt: late,
      });
      for (const member of earlyMembers) {
        await shareWishlist(ctx, {
          family,
          wishlistId: list.id,
          profileId: member.profileId,
          createdAt: early,
        });
      }

      const body = expectAccess(await getAccess(list.id, await sessionCookie(ctx, admin)));

      const sortedEarly = [...earlyMembers].sort((a, b) => a.profileId.localeCompare(b.profileId));
      expect(body.recipients).toEqual(
        [...sortedEarly, lateMember].map((member) => ({
          profileId: member.profileId,
          displayName: member.displayName,
        })),
      );
    });

    it('F5 T017 FR-002: displayName — текущее имя профиля получателя после E-3', async () => {
      const { owner, recipient, wishlistId } = await setup();
      const renamed = await ctx.app.inject({
        method: 'PATCH',
        url: '/api/me',
        headers: { cookie: await sessionCookie(ctx, recipient), origin: ctx.config.appUrl },
        payload: { displayName: 'Борис Новый' },
      });
      expect(renamed.statusCode).toBe(200);

      const body = expectAccess(await getAccess(wishlistId, await sessionCookie(ctx, owner)));

      expect(body.recipients).toEqual([
        { profileId: recipient.profileId, displayName: 'Борис Новый' },
      ]);
    });

    it('F5 T017 FR-002, R-10: link.active — false без ссылки, true с активной; id, токена и хеша ссылки в ответе нет', async () => {
      const { family, admin } = await createFamily(ctx);
      const list = await createWishlist(ctx, { family, profileId: admin.profileId });
      const cookie = await sessionCookie(ctx, admin);

      expect(expectAccess(await getAccess(list.id, cookie)).link).toEqual({ active: false });

      const link = await createShareLink(ctx, { family, wishlistId: list.id });
      const response = await getAccess(list.id, cookie);

      expect(expectAccess(response)).toEqual({ recipients: [], link: { active: true } });
      expect(response.body).not.toContain(link.id);
      expect(response.body).not.toContain(link.token);
      expect(response.body).not.toContain(invitationTokenHash(link.token));
    });

    it('F5 T017 FR-002, R-10: одна отозванная ссылка → link.active: false', async () => {
      const { family, admin } = await createFamily(ctx);
      const list = await createWishlist(ctx, { family, profileId: admin.profileId });
      await createShareLink(ctx, {
        family,
        wishlistId: list.id,
        revokedAt: new Date('2026-12-03T10:00:00.000Z'),
      });

      const body = expectAccess(await getAccess(list.id, await sessionCookie(ctx, admin)));

      expect(body).toEqual({ recipients: [], link: { active: false } });
    });

    it('F5 T017 FR-040, N-PRV-01: ответ владельцу — только получатели и link.active, полей брони нет', async () => {
      const { owner, recipient, wishlistId } = await setup();

      const body = expectAccess(await getAccess(wishlistId, await sessionCookie(ctx, owner)));

      expect(body).toEqual({
        recipients: [{ profileId: recipient.profileId, displayName: recipient.displayName }],
        link: { active: false },
      });
    });
  });

  describe('только владелец: получатель, член семьи без доступа, admin — 404 (✅ Q-64, US2 сценарии 5, 8)', () => {
    it.each(['recipient', 'outsider', 'admin'] as const)(
      'F5 T017 ✅ Q-64, N-SEC-02: %s читает доступ вишлиста владельца → 404, данных нет, БД без изменений; владелец → 200',
      async (who) => {
        const users = await setup();
        const link = await createShareLink(ctx, {
          family: users.family,
          wishlistId: users.wishlistId,
        });

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[who]),
          request: { method: 'GET', url: `/api/wishlists/${users.wishlistId}/access` },
        });

        expect(response.body).not.toContain(users.recipient.profileId);
        expect(response.body).not.toContain(users.recipient.displayName);
        expect(response.body).not.toContain(link.id);
        // Тот же запрос под владельцем проходит: 404 выше — из-за области, а не отсутствия роута.
        expect(
          expectAccess(await getAccess(users.wishlistId, await sessionCookie(ctx, users.owner)))
            .recipients,
        ).toHaveLength(1);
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
      'F5 T017 AC-16, N-SEC-02: %s семьи А читает доступ вишлиста %s семьи Б → 404, данных нет; владелец → 200',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const owner = b[ownerRole];
        const other = ownerRole === 'admin' ? b.member : b.admin;
        const list = await createWishlist(ctx, { family: b.family, profileId: owner.profileId });
        await shareWishlist(ctx, {
          family: b.family,
          wishlistId: list.id,
          profileId: other.profileId,
        });
        await createShareLink(ctx, { family: b.family, wishlistId: list.id });

        const response = await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: { method: 'GET', url: `/api/wishlists/${list.id}/access` },
        });

        expect(response.body).not.toContain(other.profileId);
        expect(response.body).not.toContain(other.displayName);
        expect(expectAccess(await getAccess(list.id, await sessionCookie(ctx, owner)))).toEqual({
          recipients: [{ profileId: other.profileId, displayName: other.displayName }],
          link: { active: true },
        });
      },
    );
  });

  describe('единый 404 (FR-038, FR-039)', () => {
    it('F5 T017 FR-038: несуществующий UUID → 404 NOT_FOUND; свой вишлист → 200', async () => {
      const { family, admin } = await createFamily(ctx);
      const own = await createWishlist(ctx, { family, profileId: admin.profileId });
      const cookie = await sessionCookie(ctx, admin);

      expectNotFound(await getAccess(UNKNOWN_ID, cookie));
      expectAccess(await getAccess(own.id, cookie));
    });

    it.each(NON_UUID_IDS)(
      'F5 T017 FR-039, C19: wishlistId не в формате UUID (%s) → 404 NOT_FOUND, БД без изменений; свой вишлист → 200',
      async (_title, rawId) => {
        const { family, admin } = await createFamily(ctx);
        const own = await createWishlist(ctx, { family, profileId: admin.profileId });
        const cookie = await sessionCookie(ctx, admin);
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await getAccess(rawId, cookie));
        expect(await dbSnapshot(ctx.db)).toEqual(before);
        expectAccess(await getAccess(own.id, cookie));
      },
    );

    it('F5 T017 FR-038: тела ответов на вишлист получателя, чужой в семье, чужой семьи, несуществующий и не-UUID равны', async () => {
      const { a, b } = await createTwoFamilies(ctx);
      const shared = await createWishlist(ctx, { family: a.family, profileId: a.admin.profileId });
      await shareWishlist(ctx, {
        family: a.family,
        wishlistId: shared.id,
        profileId: a.member.profileId,
      });
      const otherFamily = await createWishlist(ctx, {
        family: b.family,
        profileId: b.admin.profileId,
      });
      const cookie = await sessionCookie(ctx, a.member);

      const responses = [
        await getAccess(shared.id, cookie),
        await getAccess(otherFamily.id, cookie),
        await getAccess(UNKNOWN_ID, cookie),
        await getAccess('not-a-uuid', cookie),
      ];

      for (const response of responses) expectNotFound(response);
      expect(new Set(responses.map((response) => response.body)).size).toBe(1);

      const own = await createWishlist(ctx, { family: a.family, profileId: a.member.profileId });
      expectAccess(await getAccess(own.id, cookie));
    });
  });

  describe('порядок отказов (R-3, C19)', () => {
    it('F5 T017 R-3: без сессии → 401 UNAUTHENTICATED, данных нет; владелец → 200', async () => {
      const { owner, recipient, wishlistId } = await setup();

      const response = await getAccess(wishlistId);

      expectEnvelope(response, 401, 'UNAUTHENTICATED');
      expect(response.body).not.toContain(recipient.displayName);
      expectAccess(await getAccess(wishlistId, await sessionCookie(ctx, owner)));
    });

    it.each([
      ['не в формате UUID', 'not-a-uuid'],
      ['несуществующий UUID', UNKNOWN_ID],
    ])('F5 T017 C19, R-3: wishlistId %s без сессии → 401, а не 404', async (_title, rawId) => {
      const { family, admin } = await createFamily(ctx);
      const own = await createWishlist(ctx, { family, profileId: admin.profileId });

      expectEnvelope(await getAccess(rawId), 401, 'UNAUTHENTICATED');
      // Контроль: роут есть.
      expectAccess(await getAccess(own.id, await sessionCookie(ctx, admin)));
    });

    it.each([
      ['с сессией', true],
      ['без сессии', false],
    ])(
      'F5 T017 contracts/api.md «Уточнения»: wishlistId 101 символ %s → 400 VALIDATION_ERROR, fields: [], без эха; свой вишлист → 200',
      async (_title, withSession) => {
        const { family, admin } = await createFamily(ctx);
        const own = await createWishlist(ctx, { family, profileId: admin.profileId });
        const cookie = await sessionCookie(ctx, admin);

        const response = await getAccess(LONG_ID, withSession ? cookie : undefined);
        const body = response.json<Record<string, unknown>>();

        expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
        expect(response.statusCode).toBe(400);
        expect(body).toEqual({
          error: { code: 'VALIDATION_ERROR', message: 'VALIDATION_ERROR', fields: [] },
        });
        expect(response.body).not.toContain(LONG_ID);
        expectAccess(await getAccess(own.id, cookie));
      },
    );
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Доступ к вишлисту», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 L-11 GET /api/wishlists/:wishlistId/access: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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
    'F8 T036 AC-7, FR-032, permissions.md «Доступ к вишлисту» «%s» ❌: L-11, доступ вишлиста ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 200',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await sharedList(fixture, fixture.child.profileId, 'Р');
      const request = { method: 'GET' as const, url: `/api/wishlists/${data.id}/access` };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(200);
    },
  );

  it('F8 T036 S-2, FR-033: L-11, управляющий Р и Р2 — доступ вишлиста Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 200', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await sharedList(fixture, fixture.sibling.profileId, 'Р2');
    const request = { method: 'GET' as const, url: `/api/wishlists/${data.id}/access` };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(200);
  });
});
