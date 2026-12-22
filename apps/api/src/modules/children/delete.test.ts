import { CHILD_PROFILES_MAX, SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import { and, count, eq, isNull } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { profile } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createEvent,
  createFamily,
  createShareLink,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestChildProfile,
  type TestFamily,
  type TestShareLink,
  type TestUser,
  type TestWishlist,
} from '../../test/factories.js';
import { get, nextIp, send, type SendOptions } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot, expectIsolated, type DbSnapshot } from '../../test/isolation.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';

// F8 T058 · CH-5 `DELETE /api/family/children/:profileId`. Источник:
// specs/007-child-profiles/contracts/api.md, «Общие правила», CH-5, «Права», «Порядок отказов»,
// «Уточнения», «Изоляция»; research.md R-6, R-19 (RK-1); spec.md US7 (сценарии 2, 3), Edge Cases,
// FR-003, FR-031; бриф AC-13; data-model.md D-24, D-14, D-22, I-7; SC-005.
//
// Порядок CH-5: `403 ORIGIN_NOT_ALLOWED` → `401` → `403 FORBIDDEN` → формат `:profileId` (`404`) →
// блокировка семьи → актор перечитан (`401`/`403`) → детский профиль (`404`). Удаление — строка
// `profile`; желания, вишлисты, состав, события, доступы и ссылки — каскад БД (D-24). RK-1 (гонка
// W-2 и CH-5 → `500`) — принятый риск, тестом не закрепляется (R-19). Данные вымышленные (C14).

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const FOREIGN_ORIGIN = 'https://evil.example.com';
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };

function childUrl(profileId: string): string {
  return `/api/family/children/${profileId}`;
}

type Setup = {
  family: TestFamily;
  admin: TestUser;
  adminCookie: string;
  // Б — управляющий «Маши».
  manager: TestUser;
  managerCookie: string;
  // В — получатель вишлиста «Маши».
  recipient: TestUser;
  recipientCookie: string;
  // «Маша» под управлением Б: желания, событие, вишлист с составом, доступ В, ссылки.
  child: TestChildProfile;
  childWishIds: string[];
  childWishlist: TestWishlist;
  activeLink: TestShareLink;
  revokedLink: TestShareLink;
  // Второй детский профиль Б с собственными данными: не затрагивается.
  sibling: TestChildProfile;
};

async function setup(ctx: TestApp): Promise<Setup> {
  const { family, admin } = await createFamily(ctx);
  const manager = await addMember(ctx, family, { displayName: 'Борис' });
  const recipient = await addMember(ctx, family, { displayName: 'Вера' });
  const child = await createChildProfile(ctx, family, manager, 'Маша');
  const sibling = await createChildProfile(ctx, family, manager, 'Петя');

  // Данные «Маши».
  const childEvent = await createEvent(ctx, { family, profileId: child.profileId });
  const firstWish = await createWish(ctx, { family, profileId: child.profileId, title: 'Самокат' });
  const secondWish = await createWish(ctx, { family, profileId: child.profileId, title: 'Книга' });
  const childWishlist = await createWishlist(ctx, {
    family,
    profileId: child.profileId,
    eventId: childEvent.id,
    title: 'День рождения Маши',
  });
  for (const item of [firstWish, secondWish]) {
    await addToWishlist(ctx, {
      wishlistId: childWishlist.id,
      wishId: item.id,
      familyId: family.id,
    });
  }
  await shareWishlist(ctx, {
    family,
    wishlistId: childWishlist.id,
    profileId: recipient.profileId,
  });
  const revokedLink = await createShareLink(ctx, {
    family,
    wishlistId: childWishlist.id,
    revokedAt: new Date(Date.now() - 60_000),
  });
  const activeLink = await createShareLink(ctx, { family, wishlistId: childWishlist.id });

  // Данные управляющего, получателя и второго ребёнка: остаются как есть.
  for (const owner of [manager.profileId, recipient.profileId, sibling.profileId]) {
    const ownEvent = await createEvent(ctx, { family, profileId: owner });
    const ownWish = await createWish(ctx, { family, profileId: owner });
    const ownWishlist = await createWishlist(ctx, {
      family,
      profileId: owner,
      eventId: ownEvent.id,
    });
    await addToWishlist(ctx, {
      wishlistId: ownWishlist.id,
      wishId: ownWish.id,
      familyId: family.id,
    });
    await shareWishlist(ctx, {
      family,
      wishlistId: ownWishlist.id,
      profileId: owner === recipient.profileId ? manager.profileId : recipient.profileId,
    });
    await createShareLink(ctx, { family, wishlistId: ownWishlist.id });
  }

  return {
    family,
    admin,
    adminCookie: await sessionCookie(ctx, admin),
    manager,
    managerCookie: await sessionCookie(ctx, manager),
    recipient,
    recipientCookie: await sessionCookie(ctx, recipient),
    child,
    childWishIds: [firstWish.id, secondWish.id],
    childWishlist,
    activeLink,
    revokedLink,
    sibling,
  };
}

function remove(ctx: TestApp, profileId: string, options: SendOptions = {}): Promise<TestResponse> {
  return send(ctx, 'DELETE', childUrl(profileId), undefined, options);
}

function guestView(ctx: TestApp, token: string): Promise<TestResponse> {
  return ctx.app.inject({
    method: 'GET',
    url: '/api/public/wishlist',
    headers: { authorization: `Bearer ${token}` },
    remoteAddress: nextIp(),
  });
}

// Сначала статус, затем конверт: при `204` падение показывает статус, а не ошибку разбора.
function expectStatusEnvelope(
  response: TestResponse,
  status: number,
  code: Parameters<typeof expectEnvelope>[2],
): void {
  expect(response.statusCode).toBe(status);
  expectEnvelope(response, status, code);
}

function expectNotFound(response: TestResponse, name?: string): void {
  expectStatusEnvelope(response, 404, 'NOT_FOUND');
  expect(response.json<unknown>(), name).toEqual(NOT_FOUND_BODY);
}

function expectDeleted(response: TestResponse): void {
  expect(response.statusCode).toBe(204);
  expect(response.body).toBe('');
}

type Row = Record<string, unknown>;

// Снимок БД без строк ребёнка: профиль, его желания, вишлисты, события, состав его вишлистов,
// доступы и ссылки его вишлистов (D-24). Остальные таблицы и строки — как в исходном снимке.
function withoutChild(snapshot: DbSnapshot, s: Setup): DbSnapshot {
  const childId = s.child.profileId;
  const childWishlistIds = new Set(
    (snapshot.wishlist as Row[])
      .filter((row) => row.owner_profile_id === childId)
      .map((row) => row.id),
  );
  const childWishIds = new Set(
    (snapshot.wish as Row[]).filter((row) => row.owner_profile_id === childId).map((row) => row.id),
  );
  const drop: Record<string, (row: Row) => boolean> = {
    profile: (row) => row.id === childId,
    wish: (row) => row.owner_profile_id === childId,
    wishlist: (row) => row.owner_profile_id === childId,
    event: (row) => row.profile_id === childId,
    wishlist_item: (row) => childWishlistIds.has(row.wishlist_id) || childWishIds.has(row.wish_id),
    wishlist_share: (row) =>
      childWishlistIds.has(row.wishlist_id) || row.recipient_profile_id === childId,
    share_link: (row) => childWishlistIds.has(row.wishlist_id),
  };
  const result: DbSnapshot = {};

  for (const [table, rows] of Object.entries(snapshot)) {
    const predicate = drop[table];
    result[table] = predicate ? (rows as Row[]).filter((row) => !predicate(row)) : rows;
  }

  return result;
}

async function rowsOfChild(ctx: TestApp, s: Setup): Promise<Record<string, number>> {
  const { rows } = await ctx.db.$client.query<Record<string, number>>(
    `SELECT
       (SELECT count(*)::int FROM profile WHERE id = $1) AS profile,
       (SELECT count(*)::int FROM wish WHERE owner_profile_id = $1) AS wish,
       (SELECT count(*)::int FROM wishlist WHERE owner_profile_id = $1) AS wishlist,
       (SELECT count(*)::int FROM event WHERE profile_id = $1) AS event,
       (SELECT count(*)::int FROM wishlist_item WHERE wishlist_id = $2 OR wish_id = ANY ($3::uuid[]))
         AS wishlist_item,
       (SELECT count(*)::int FROM wishlist_share WHERE wishlist_id = $2) AS wishlist_share,
       (SELECT count(*)::int FROM share_link WHERE wishlist_id = $2) AS share_link`,
    [s.child.profileId, s.childWishlist.id, s.childWishIds],
  );

  return rows[0] ?? {};
}

const NO_ROWS = {
  profile: 0,
  wish: 0,
  wishlist: 0,
  event: 0,
  wishlist_item: 0,
  wishlist_share: 0,
  share_link: 0,
};

async function childCount(ctx: TestApp, family: TestFamily): Promise<number> {
  const [row] = await ctx.db
    .select({ value: count() })
    .from(profile)
    .where(and(eq(profile.familyId, family.id), isNull(profile.userId)));

  return row?.value ?? 0;
}

describe('F8 T058 CH-5 DELETE /api/family/children/:profileId', () => {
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

  describe('удаление (FR-031, D-24, AC-13, US7 сценарий 3)', () => {
    it('T058 FR-031, D-24, SC-005, I-7: admin → 204 без тела; строк profile, wish, wishlist, wishlist_item, event, wishlist_share, share_link ребёнка нет (в том числе отозванной ссылки); Cache-Control: no-store', async () => {
      const s = await setup(ctx);
      expect(await rowsOfChild(ctx, s)).toEqual({
        profile: 1,
        wish: 2,
        wishlist: 1,
        event: 1,
        wishlist_item: 2,
        wishlist_share: 1,
        share_link: 2,
      });

      const response = await remove(ctx, s.child.profileId, { cookie: s.adminCookie });

      expectDeleted(response);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(await rowsOfChild(ctx, s)).toEqual(NO_ROWS);
    });

    it('T058 FR-031, D-24: данные управляющего, получателя, второго ребёнка и прочие таблицы не изменены — БД равна снимку без строк ребёнка', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      expectDeleted(await remove(ctx, s.child.profileId, { cookie: s.adminCookie }));

      expect(await dbSnapshot(ctx.db)).toEqual(withoutChild(before, s));
    });

    it('T058 FR-031, D-22, D-14, AC-13, SC-005: следующий SH-2 получателя → 404, SH-1 без вишлиста ребёнка, G-1 по активной и по отозванной ссылке → 404', async () => {
      const s = await setup(ctx);
      const sharedBefore = await get(
        ctx,
        `/api/shared-wishlists/${s.childWishlist.id}`,
        s.recipientCookie,
      );
      expect(sharedBefore.statusCode).toBe(200);
      expect((await guestView(ctx, s.activeLink.token)).statusCode).toBe(200);

      expectDeleted(await remove(ctx, s.child.profileId, { cookie: s.adminCookie }));

      expectNotFound(
        await get(ctx, `/api/shared-wishlists/${s.childWishlist.id}`, s.recipientCookie),
        'SH-2',
      );
      const list = await get(ctx, '/api/shared-wishlists', s.recipientCookie);
      expect(list.statusCode).toBe(200);
      expect(list.body).not.toContain(s.childWishlist.id);
      expect(list.body).not.toContain('Маша');
      expectNotFound(await guestView(ctx, s.activeLink.token), 'G-1 активная');
      expectNotFound(await guestView(ctx, s.revokedLink.token), 'G-1 отозванная');
    });

    it('T058 FR-016, FR-031: следующий запрос управляющего с X-Profile-Id удалённого ребёнка (W-1, L-1, EV-1) → 404; без заголовка → 200; CH-1 без ребёнка', async () => {
      const s = await setup(ctx);

      expectDeleted(await remove(ctx, s.child.profileId, { cookie: s.adminCookie }));

      for (const url of ['/api/wishes', '/api/wishlists', '/api/events']) {
        const response = await ctx.app.inject({
          method: 'GET',
          url,
          headers: { cookie: s.managerCookie, [SELECTED_PROFILE_HEADER]: s.child.profileId },
        });
        expectNotFound(response, url);
        expect((await get(ctx, url, s.managerCookie)).statusCode, url).toBe(200);
      }
      const list = await get(ctx, '/api/family/children', s.managerCookie);
      expect(list.statusCode).toBe(200);
      expect(list.body).not.toContain(s.child.profileId);
      expect(list.body).toContain(s.sibling.profileId);
    });

    it('T058 FR-031: повторный CH-5 того же ребёнка → 404, БД без изменений', async () => {
      const s = await setup(ctx);
      expectDeleted(await remove(ctx, s.child.profileId, { cookie: s.adminCookie }));
      const before = await dbSnapshot(ctx.db);

      expectNotFound(await remove(ctx, s.child.profileId, { cookie: s.adminCookie }));
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T058 Edge Cases, FR-005, «Уточнения» CH-2: при 20 детских профилях CH-2 → 409; после CH-5 одного CH-2 → 201', async () => {
      const s = await setup(ctx);
      while ((await childCount(ctx, s.family)) < CHILD_PROFILES_MAX) {
        await createChildProfile(ctx, s.family, s.manager);
      }
      const payload = { displayName: 'Новый', managerProfileId: s.manager.profileId };

      expectStatusEnvelope(
        await send(ctx, 'POST', '/api/family/children', payload, { cookie: s.adminCookie }),
        409,
        'CHILD_PROFILE_LIMIT_REACHED',
      );

      expectDeleted(await remove(ctx, s.child.profileId, { cookie: s.adminCookie }));
      expect(await childCount(ctx, s.family)).toBe(CHILD_PROFILES_MAX - 1);

      const created = await send(ctx, 'POST', '/api/family/children', payload, {
        cookie: s.adminCookie,
      });
      expect(created.statusCode).toBe(201);
      expect(await childCount(ctx, s.family)).toBe(CHILD_PROFILES_MAX);
    });
  });

  describe('права (FR-003, AC-13, US7 сценарий 2)', () => {
    it('T058 FR-003, AC-13, US7 сценарий 2, docs/permissions.md «Семья» (управляющий × удалить детский профиль ❌): управляющий-member → 403 FORBIDDEN, ребёнок и данные на месте, БД без изменений', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await remove(ctx, s.child.profileId, { cookie: s.managerCookie });

      expectStatusEnvelope(response, 403, 'FORBIDDEN');
      expect(response.json<unknown>()).toEqual({
        error: { code: 'FORBIDDEN', message: 'FORBIDDEN' },
      });
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T058 FR-003, docs/permissions.md «Семья» (member × удалить детский профиль ❌): member без управления на своего, несуществующего и не-UUID :profileId → 403 FORBIDDEN, БД без изменений', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      for (const id of [s.child.profileId, UNKNOWN_ID, 'not-a-uuid']) {
        expectStatusEnvelope(
          await remove(ctx, id, { cookie: s.recipientCookie }),
          403,
          'FORBIDDEN',
        );
      }
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  describe(':profileId вне области (FR-007, «Уточнения»)', () => {
    it('T058 FR-007, R-4: :profileId — взрослый участник, admin сам, несуществующий UUID, не-UUID → один и тот же 404; взрослые не удалены, БД без изменений', async () => {
      const s = await setup(ctx);
      // Контроль первым: роут есть — второй ребёнок удаляется.
      expectDeleted(await remove(ctx, s.sibling.profileId, { cookie: s.adminCookie }));

      for (const [name, id] of [
        ['взрослый участник', s.recipient.profileId],
        ['управляющий', s.manager.profileId],
        ['admin сам', s.admin.profileId],
        ['несуществующий UUID', UNKNOWN_ID],
        ['не UUID', 'not-a-uuid'],
        ['кавычка и SQL', encodeURIComponent("' OR 1=1 --")],
        ['100 символов', 'a'.repeat(100)],
      ] as const) {
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await remove(ctx, id, { cookie: s.adminCookie }), name);
        expect(await dbSnapshot(ctx.db), name).toEqual(before);
      }
      const [adult] = await ctx.db
        .select({ id: profile.id })
        .from(profile)
        .where(eq(profile.id, s.recipient.profileId));
      expect(adult?.id).toBe(s.recipient.profileId);
    });

    it('T058 «Уточнения»: параметр длиннее 100 символов → 400 VALIDATION_ERROR, fields: []', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await remove(ctx, 'a'.repeat(101), { cookie: s.adminCookie });

      expectStatusEnvelope(response, 400, 'VALIDATION_ERROR');
      expect(response.json<{ error: { fields?: unknown } }>().error.fields).toEqual([]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  describe('изоляция семей (N-SEC-02, «Изоляция»)', () => {
    it('T058 N-SEC-02: admin другой семьи на CH-5 ребёнка семьи А → 404, БД без изменений; тот же запрос admin А → 204', async () => {
      const s = await setup(ctx);
      const foreign = await createFamily(ctx);
      const foreignCookie = await sessionCookie(ctx, foreign.admin);

      await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: foreignCookie,
        request: {
          method: 'DELETE',
          url: childUrl(s.child.profileId),
          headers: { origin: ctx.config.appUrl },
        },
      });

      expectDeleted(await remove(ctx, s.child.profileId, { cookie: s.adminCookie }));
    });

    it('T058 N-SEC-02: admin А на CH-5 детского профиля другой семьи → 404, БД без изменений; тот же запрос admin другой семьи → 204', async () => {
      const s = await setup(ctx);
      const foreign = await createFamily(ctx);
      const foreignChild = await createChildProfile(
        ctx,
        foreign.family,
        foreign.admin,
        'Чужой ребёнок',
      );
      await createWish(ctx, { family: foreign.family, profileId: foreignChild.profileId });

      await expectIsolated({
        app: ctx.app,
        db: ctx.db,
        actorCookie: s.adminCookie,
        request: {
          method: 'DELETE',
          url: childUrl(foreignChild.profileId),
          headers: { origin: ctx.config.appUrl },
        },
      });

      expectDeleted(
        await remove(ctx, foreignChild.profileId, {
          cookie: await sessionCookie(ctx, foreign.admin),
        }),
      );
    });
  });

  describe('сессия и Origin (FR-036, FR-037)', () => {
    it('T058 FR-037: без сессии → 401 UNAUTHENTICATED, БД без изменений', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      expectStatusEnvelope(await remove(ctx, s.child.profileId), 401, 'UNAUTHENTICATED');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T058 FR-036, N-SEC-13: без Origin и с чужим Origin → 403 ORIGIN_NOT_ALLOWED, БД без изменений; с Origin приложения → 204', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      for (const origin of [null, FOREIGN_ORIGIN]) {
        expectStatusEnvelope(
          await remove(ctx, s.child.profileId, { cookie: s.adminCookie, origin }),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
        expect(await dbSnapshot(ctx.db), String(origin)).toEqual(before);
      }

      expectDeleted(await remove(ctx, s.child.profileId, { cookie: s.adminCookie }));
    });
  });

  // R-6, F7 R-4 шаг 1: admin, снятый с роли или удалённый, пока CH-5 ждёт блокировку семьи, —
  // `403` или `401`, ничего не удалено. Держатель — отдельный клиент `pg` (образец — T049 CH-4).
  describe('актор перечитан под блокировкой семьи (R-6, reloadActor)', () => {
    const LOCK_CASES: {
      name: string;
      change: (holder: pg.Client, s: Setup) => Promise<unknown>;
      status: 401 | 403;
      code: 'UNAUTHENTICATED' | 'FORBIDDEN';
    }[] = [
      {
        name: 'удерживающая транзакция снимает роль admin с актора (E-11) → 403 FORBIDDEN',
        change: (holder, s) =>
          holder.query(
            `UPDATE member SET role = 'member' WHERE user_id = $1 AND organization_id = $2`,
            [s.admin.userId, s.family.id],
          ),
        status: 403,
        code: 'FORBIDDEN',
      },
      {
        name: 'удерживающая транзакция удаляет актора (E-12) → 401 UNAUTHENTICATED',
        change: (holder, s) => holder.query('DELETE FROM "user" WHERE id = $1', [s.admin.userId]),
        status: 401,
        code: 'UNAUTHENTICATED',
      },
    ];

    it.each(LOCK_CASES)(
      'T058 R-6, FR-003: CH-5 admin ждёт блокировку семьи, $name; ребёнок и его данные на месте, БД равна снимку после COMMIT',
      async ({ change, status, code }) => {
        const s = await setup(ctx);
        // Второй admin: семья не остаётся без admin после изменения удерживающей транзакции.
        await addMember(ctx, s.family, { role: 'admin' });
        const holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });

        await holder.connect();
        try {
          await holder.query('BEGIN');
          await holder.query('SELECT id FROM organization WHERE id = $1 FOR NO KEY UPDATE', [
            s.family.id,
          ]);

          const pending = remove(ctx, s.child.profileId, { cookie: s.adminCookie });
          pending.catch(() => undefined);

          await waitUntilBlockedBy(ctx, holder);
          await change(holder, s);
          await holder.query('COMMIT');

          const committed = await dbSnapshot(ctx.db);
          const response = await pending;

          expectStatusEnvelope(response, status, code);
          expect(await dbSnapshot(ctx.db)).toEqual(committed);
          expect((await rowsOfChild(ctx, s)).profile).toBe(1);
        } finally {
          await holder.query('ROLLBACK').catch(() => undefined);
          await holder.end();
        }
      },
      15_000,
    );
  });
});
