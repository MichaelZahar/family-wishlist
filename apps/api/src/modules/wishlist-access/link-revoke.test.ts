import { and, asc, eq, isNull } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { shareLink } from '../../db/schema/index.js';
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
import { pauseTransaction, waitForLockWaitOrSettle, type TxGate } from '../../test/tx-gate.js';

// F5 T038, L-15 DELETE /api/wishlists/:wishlistId/link. Источник: specs/006-wishlist-access/tasks.md
// T038; spec.md US3 (сценарий 2), US2 (сценарии 3, 7, 8), Edge Cases («Отзыв без активной ссылки»),
// FR-021, FR-035, FR-037…FR-039, FR-041; contracts/api.md L-15, «Уточнения», «Изоляция»;
// research.md R-3, R-7, R-9, S-3; data-model.md I-3, I-7; N-SEC-02, N-SEC-13. `assertCan`
// настоящий; отказ `assertCan` — `forbidden.test.ts`. Токены — случайные значения фабрик (C14).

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
  linkId: string;
  ownerCookie: string;
};

describe('F5 T038 L-15 DELETE /api/wishlists/:wishlistId/link', () => {
  let ctx: TestApp;
  let gate: TxGate | undefined;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    gate?.restore();
    gate = undefined;
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function send(method: 'POST' | 'DELETE', wishlistId: string, options: SendOptions = {}) {
    const headers: Record<string, string> = {};
    const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

    if (origin !== null) headers.origin = origin;
    if (options.cookie) headers.cookie = options.cookie;

    return ctx.app.inject({ method, url: `/api/wishlists/${wishlistId}/link`, headers });
  }

  function revokeLink(wishlistId: string, options: SendOptions = {}) {
    return send('DELETE', wishlistId, options);
  }

  // Владелец — member; вишлист открыт получателю и по активной ссылке.
  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const recipient = await addMember(ctx, family);
    const outsider = await addMember(ctx, family);
    const list = await createWishlist(ctx, { family, profileId: owner.profileId });
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });
    const link = await createShareLink(ctx, { family, wishlistId: list.id });

    return {
      family,
      admin,
      owner,
      recipient,
      outsider,
      wishlistId: list.id,
      linkId: link.id,
      ownerCookie: await sessionCookie(ctx, owner),
    };
  }

  function linkRows(wishlistId: string) {
    return ctx.db
      .select()
      .from(shareLink)
      .where(eq(shareLink.wishlistId, wishlistId))
      .orderBy(asc(shareLink.createdAt), asc(shareLink.id));
  }

  function activeRows(wishlistId: string) {
    return ctx.db
      .select()
      .from(shareLink)
      .where(and(eq(shareLink.wishlistId, wishlistId), isNull(shareLink.revokedAt)));
  }

  async function linkRow(id: string) {
    const [row] = await ctx.db.select().from(shareLink).where(eq(shareLink.id, id));
    expect(row).toBeDefined();
    return row;
  }

  function expectNoContent(response: TestResponse): void {
    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  describe('отзыв (FR-021, R-7, R-9)', () => {
    it('F5 T038 FR-021, R-7: 204 без тела; revoked_at задан и ≥ created_at, строка сохранена; Cache-Control: no-store', async () => {
      const { wishlistId, linkId, ownerCookie } = await setup();

      const response = await revokeLink(wishlistId, { cookie: ownerCookie });

      expectNoContent(response);
      expect(response.headers['cache-control']).toBe('no-store');
      const row = await linkRow(linkId);
      expect(row?.revokedAt).toBeInstanceOf(Date);
      expect(row?.revokedAt?.getTime()).toBeGreaterThanOrEqual(row?.createdAt.getTime() ?? 0);
      expect(await linkRows(wishlistId)).toHaveLength(1);
      expect(await activeRows(wishlistId)).toEqual([]);
    });

    it('F5 T038 Edge Cases: активной ссылки нет → 204, состояние не меняется (повторный отзыв и вишлист без ссылок)', async () => {
      const { family, owner, wishlistId, ownerCookie } = await setup();
      const empty = await createWishlist(ctx, { family, profileId: owner.profileId });

      expectNoContent(await revokeLink(wishlistId, { cookie: ownerCookie }));
      const before = await dbSnapshot(ctx.db);

      expectNoContent(await revokeLink(wishlistId, { cookie: ownerCookie }));
      expectNoContent(await revokeLink(empty.id, { cookie: ownerCookie }));

      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F5 T038 R-9: отзыв не трогает отозванные ранее ссылки и ссылки других вишлистов', async () => {
      const { family, owner, wishlistId, linkId, ownerCookie } = await setup();
      const other = await createWishlist(ctx, { family, profileId: owner.profileId });
      const otherLink = await createShareLink(ctx, { family, wishlistId: other.id });
      const oldRevokedAt = new Date(Date.now() - 60_000);
      const old = await createShareLink(ctx, { family, wishlistId, revokedAt: oldRevokedAt });

      expectNoContent(await revokeLink(wishlistId, { cookie: ownerCookie }));

      expect((await linkRow(linkId))?.revokedAt).toBeInstanceOf(Date);
      expect((await linkRow(old.id))?.revokedAt?.getTime()).toBe(oldRevokedAt.getTime());
      expect((await linkRow(otherLink.id))?.revokedAt).toBeNull();
    });

    it('F5 T038 I-7: отозванная ссылка не становится активной ни одним роутом — L-14, L-15, L-1, L-3, L-4, L-11 после отзыва', async () => {
      const { wishlistId, linkId, ownerCookie } = await setup();

      expectNoContent(await revokeLink(wishlistId, { cookie: ownerCookie }));
      const revokedAt = (await linkRow(linkId))?.revokedAt?.getTime();
      expect(revokedAt).toBeDefined();

      const issued = await send('POST', wishlistId, { cookie: ownerCookie });
      expect(issued.statusCode).toBe(201);
      expectNoContent(await revokeLink(wishlistId, { cookie: ownerCookie }));
      expect((await send('POST', wishlistId, { cookie: ownerCookie })).statusCode).toBe(201);
      for (const request of [
        { method: 'GET' as const, url: '/api/wishlists' },
        { method: 'GET' as const, url: `/api/wishlists/${wishlistId}` },
        {
          method: 'PUT' as const,
          url: `/api/wishlists/${wishlistId}`,
          payload: { title: 'Новое название' },
        },
        { method: 'GET' as const, url: `/api/wishlists/${wishlistId}/access` },
      ]) {
        const response = await ctx.app.inject({
          ...request,
          headers: { cookie: ownerCookie, origin: ctx.config.appUrl },
        });
        expect(response.statusCode, `${request.method} ${request.url}`).toBe(200);
      }

      const row = await linkRow(linkId);
      expect(row?.revokedAt?.getTime()).toBe(revokedAt);
      const rows = await linkRows(wishlistId);
      expect(rows).toHaveLength(3);
      expect(await activeRows(wishlistId)).toHaveLength(1);
      expect((await activeRows(wishlistId))[0]?.id).not.toBe(linkId);
    });
  });

  describe('L-15 одновременно с L-14 (S-3, R-9)', () => {
    it(
      'F5 T038 S-3: L-14 держит блокировку строки вишлиста, L-15 того же вишлиста идёт параллельно — после обоих активной ссылки нет; revoked_at ≥ created_at у каждой строки',
      { timeout: 20_000 },
      async () => {
        const { wishlistId, ownerCookie } = await setup();
        gate = pauseTransaction(ctx.db, { at: 'commit', match: /share_link/i });

        const issue = send('POST', wishlistId, { cookie: ownerCookie });
        const first = await Promise.race([
          gate.paused.then(() => 'paused' as const),
          issue.then(() => 'finished' as const),
        ]);
        expect(first, 'L-14 не дошёл до COMMIT транзакции с share_link').toBe('paused');

        const revoke = revokeLink(wishlistId, { cookie: ownerCookie });
        // L-15 ждёт блокировку строки вишлиста; без блокировки он завершится раньше L-14.
        await waitForLockWaitOrSettle(ctx.db, revoke);

        gate.release();
        const [issued, revoked] = await Promise.all([issue, revoke]);

        expect(issued.statusCode).toBe(201);
        expectNoContent(revoked);
        expect(await activeRows(wishlistId)).toEqual([]);
        const rows = await linkRows(wishlistId);
        expect(rows).toHaveLength(2);
        for (const row of rows) {
          expect(row.revokedAt).toBeInstanceOf(Date);
          expect(row.revokedAt?.getTime()).toBeGreaterThanOrEqual(row.createdAt.getTime());
        }
      },
    );
  });

  describe('только владелец: получатель, член семьи без доступа, admin — 404 (AC-8, FR-014, US2 сценарии 3, 8)', () => {
    it.each(['recipient', 'outsider', 'admin'] as const)(
      'F5 T038 AC-8, FR-014, ✅ Q-64, N-SEC-02: %s отзывает ссылку вишлиста владельца → 404, БД без изменений; владелец → 204',
      async (who) => {
        const users = await setup();

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, users[who]),
          request: {
            method: 'DELETE',
            url: `/api/wishlists/${users.wishlistId}/link`,
            headers: { origin: ctx.config.appUrl },
          },
        });

        expect((await linkRow(users.linkId))?.revokedAt).toBeNull();
        // Тот же запрос под владельцем проходит: 404 выше — из-за области, а не отсутствия роута.
        expectNoContent(await revokeLink(users.wishlistId, { cookie: users.ownerCookie }));
        expect((await linkRow(users.linkId))?.revokedAt).toBeInstanceOf(Date);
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
      'F5 T038 AC-16, N-SEC-02: %s семьи А отзывает ссылку вишлиста %s семьи Б → 404, БД без изменений; владелец → 204',
      async (actorRole, ownerRole) => {
        const { a, b } = await createTwoFamilies(ctx);
        const owner = b[ownerRole];
        const list = await createWishlist(ctx, { family: b.family, profileId: owner.profileId });
        const link = await createShareLink(ctx, { family: b.family, wishlistId: list.id });

        await expectIsolated({
          app: ctx.app,
          db: ctx.db,
          actorCookie: await sessionCookie(ctx, a[actorRole]),
          request: {
            method: 'DELETE',
            url: `/api/wishlists/${list.id}/link`,
            headers: { origin: ctx.config.appUrl },
          },
        });

        expect((await linkRow(link.id))?.revokedAt).toBeNull();
        expectNoContent(await revokeLink(list.id, { cookie: await sessionCookie(ctx, owner) }));
        expect((await linkRow(link.id))?.revokedAt).toBeInstanceOf(Date);
      },
    );
  });

  describe('единый 404 (FR-038, FR-039, C19)', () => {
    it('F5 T038 FR-038, FR-039: несуществующий UUID и не-UUID → тот же 404, БД без изменений; свой вишлист → 204', async () => {
      const { wishlistId, ownerCookie } = await setup();
      const before = await dbSnapshot(ctx.db);

      const responses = [
        await revokeLink(UNKNOWN_ID, { cookie: ownerCookie }),
        await revokeLink('not-a-uuid', { cookie: ownerCookie }),
        await revokeLink(`${UNKNOWN_ID}0`, { cookie: ownerCookie }),
        await revokeLink(encodeURIComponent("' OR 1=1 --"), { cookie: ownerCookie }),
      ];

      for (const response of responses) expectNotFound(response);
      expect(new Set(responses.map((response) => response.body)).size).toBe(1);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expectNoContent(await revokeLink(wishlistId, { cookie: ownerCookie }));
    });
  });

  describe('порядок отказов (R-3, C19, FR-041)', () => {
    it.each([
      ['свой вишлист', 'own'],
      ['не в формате UUID', 'not-a-uuid'],
      ['несуществующий UUID', UNKNOWN_ID],
    ])(
      'F5 T038 R-3, C19: без сессии, wishlistId — %s → 401, revoked_at не задан; владелец → 204',
      async (_title, key) => {
        const { wishlistId, linkId, ownerCookie } = await setup();

        expectEnvelope(await revokeLink(key === 'own' ? wishlistId : key), 401, 'UNAUTHENTICATED');
        expect((await linkRow(linkId))?.revokedAt).toBeNull();

        expectNoContent(await revokeLink(wishlistId, { cookie: ownerCookie }));
      },
    );

    it.each([
      ['без Origin', null],
      ['с чужим Origin', FOREIGN_ORIGIN],
    ] as const)(
      'F5 T038 FR-041, N-SEC-13: %s → 403 ORIGIN_NOT_ALLOWED, revoked_at не задан; с Origin приложения → 204',
      async (_title, origin) => {
        const { wishlistId, linkId, ownerCookie } = await setup();

        expectEnvelope(
          await revokeLink(wishlistId, { cookie: ownerCookie, origin }),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
        expect((await linkRow(linkId))?.revokedAt).toBeNull();

        expectNoContent(await revokeLink(wishlistId, { cookie: ownerCookie }));
        expect((await linkRow(linkId))?.revokedAt).toBeInstanceOf(Date);
      },
    );
  });
});

// F8 T036. Источник: specs/007-child-profiles/tasks.md T036; research.md, R-12 (S-2); spec.md US3,
// FR-032, FR-033, SC-003; бриф AC-7; docs/permissions.md, «Доступ к вишлисту», столбцы «Член семьи»,
// «admin», «Управляющий». Данные детского профиля: взрослый без управления — ни без заголовка
// `X-Profile-Id`, ни с заголовком ребёнка; управляющий двух детей — только с заголовком своего
// ребёнка.
describe('F8 T036 L-15 DELETE /api/wishlists/:wishlistId/link: данные детского профиля (FR-032, SC-003, AC-7)', () => {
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
    'F8 T036 AC-7, FR-032, permissions.md «Доступ к вишлисту» «%s» ❌: L-15, ссылка вишлиста ребёнка без управления — без заголовка и с заголовком ребёнка → 404, БД без изменений; управляющий с заголовком ребёнка → 204',
    async (_cell, actor) => {
      const fixture = await createChildIsolationFixture(ctx);
      const data = await sharedList(fixture, fixture.child.profileId, 'Р');
      const request = {
        method: 'DELETE' as const,
        url: `/api/wishlists/${data.id}/link`,
        headers: { origin: ctx.config.appUrl },
      };

      await expectChildIsolated({ app: ctx.app, db: ctx.db, fixture, actor, request });

      // Тот же запрос управляющего проходит: 404 выше вызван отсутствием управления, а не роутом.
      expect((await injectAsManager(ctx.app, fixture, request)).statusCode).toBe(204);
    },
  );

  it('F8 T036 S-2, FR-033: L-15, управляющий Р и Р2 — ссылка вишлиста Р2 с заголовком Р → 404, БД без изменений; с заголовком Р2 → 204', async () => {
    const fixture = await createChildIsolationFixture(ctx);
    const data = await sharedList(fixture, fixture.sibling.profileId, 'Р2');
    const request = {
      method: 'DELETE' as const,
      url: `/api/wishlists/${data.id}/link`,
      headers: { origin: ctx.config.appUrl },
    };

    await expectSiblingIsolated({ app: ctx.app, db: ctx.db, fixture, request });

    expect(
      (await injectAsManager(ctx.app, fixture, request, fixture.sibling.profileId)).statusCode,
    ).toBe(204);
  });
});
