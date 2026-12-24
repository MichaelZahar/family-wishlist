import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import { and, eq, inArray } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { profile, user, wishlist, wishlistShare } from '../../db/schema/index.js';
import { buildLoggerOptions } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createChildProfile,
  createFamily,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestChildProfile,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { changeRole, nextIp, removeMember, roleOf, send } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import { pauseTransaction, type TxGate } from '../../test/tx-gate.js';

// F8 T050 · E-12 F7 `DELETE /api/family/members/:profileId` и E-11 F7 для управляющего детского
// профиля. Источник: specs/007-child-profiles/contracts/api.md, E-12 («Изменение роута F7»),
// «Порядок отказов» (E-12: порядок F7 до `409 LAST_ADMIN` включительно → `409 MANAGES_CHILD_PROFILE`),
// «Уточнения», «Выбранный профиль» (S-4); research.md R-4, R-6, «Ревью безопасности плана» S-4;
// spec.md US6 (сценарии 3…5), Edge Cases (E1), FR-024…FR-026; бриф AC-9, AC-12; data-model.md D-22,
// D-23, I-2.
//
// R-CHD-06: участник, который управляет хотя бы одним детским профилем, не удаляется — `409`,
// ничего не изменено. Шаг — после `assertOtherAdmin` F7 (FR-026). Тесты E-12 F7 (`remove.test.ts`,
// `last-admin.test.ts`, `remove-race.test.ts`) не меняются. Данные вымышленные (C14).

const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

type Setup = {
  family: TestFamily;
  admin: TestUser;
  adminCookie: string;
  // Б — member, управляющий ребёнка.
  manager: TestUser;
  managerCookie: string;
  // В — member без управления.
  other: TestUser;
  otherCookie: string;
  // Р — ребёнок под управлением Б.
  child: TestChildProfile;
};

async function setup(ctx: TestApp): Promise<Setup> {
  const { family, admin } = await createFamily(ctx);
  const manager = await addMember(ctx, family, { displayName: 'Борис' });
  const other = await addMember(ctx, family, { displayName: 'Вера' });
  const child = await createChildProfile(ctx, family, manager, 'Маша');

  return {
    family,
    admin,
    adminCookie: await sessionCookie(ctx, admin),
    manager,
    managerCookie: await sessionCookie(ctx, manager),
    other,
    otherCookie: await sessionCookie(ctx, other),
    child,
  };
}

// CH-4 `PUT /api/family/children/:profileId/manager`.
function changeManager(
  ctx: TestApp,
  childId: string,
  managerProfileId: string,
  cookie: string,
): Promise<TestResponse> {
  return send(
    ctx,
    'PUT',
    `/api/family/children/${childId}/manager`,
    { managerProfileId },
    { cookie },
  );
}

async function managerOf(ctx: TestApp, childId: string): Promise<string | null | undefined> {
  const [row] = await ctx.db
    .select({ managedBy: profile.managedByProfileId })
    .from(profile)
    .where(eq(profile.id, childId));

  return row?.managedBy;
}

async function userExists(ctx: TestApp, target: TestUser): Promise<boolean> {
  const rows = await ctx.db.select({ id: user.id }).from(user).where(eq(user.id, target.userId));

  return rows.length > 0;
}

// Сначала статус, затем конверт: при `204` без тела падение показывает статус.
function expectStatusEnvelope(
  response: TestResponse,
  status: number,
  code: Parameters<typeof expectEnvelope>[2],
): void {
  expect(response.statusCode).toBe(status);
  expectEnvelope(response, status, code);
}

function expectManagesChild(response: TestResponse): void {
  expectStatusEnvelope(response, 409, 'MANAGES_CHILD_PROFILE');
  expect(response.json<unknown>()).toEqual({
    error: { code: 'MANAGES_CHILD_PROFILE', message: 'MANAGES_CHILD_PROFILE' },
  });
}

describe('F8 T050 E-12 и управляющий детского профиля (R-CHD-06; FR-024…FR-026)', () => {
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

  describe('удаление управляющего (FR-025, AC-12, US6 сценарий 4)', () => {
    it('T050 FR-025, AC-12, I-2: member Б управляет ребёнком — E-12 Б → 409 MANAGES_CHILD_PROFILE, тело — только конверт; dbSnapshot без изменений', async () => {
      const s = await setup(ctx);
      const before = await dbSnapshot(ctx.db);

      const response = await removeMember(ctx, s.manager.profileId, { cookie: s.adminCookie });

      expectManagesChild(response);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      // Сессия Б действует: участник не удалён.
      expect(
        (
          await ctx.app.inject({
            method: 'GET',
            url: '/api/me',
            headers: { cookie: s.managerCookie },
          })
        ).statusCode,
      ).toBe(200);
    });

    it('T050 FR-025: Б управляет двумя детскими профилями → 409 MANAGES_CHILD_PROFILE, БД без изменений', async () => {
      const s = await setup(ctx);
      await createChildProfile(ctx, s.family, s.manager, 'Петя');
      const before = await dbSnapshot(ctx.db);

      expectManagesChild(await removeMember(ctx, s.manager.profileId, { cookie: s.adminCookie }));
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T050 FR-025: второй admin, который управляет ребёнком, — E-12 первым admin → 409 MANAGES_CHILD_PROFILE, второй admin на месте', async () => {
      const s = await setup(ctx);
      const secondAdmin = await addMember(ctx, s.family, { role: 'admin', displayName: 'Галина' });
      await createChildProfile(ctx, s.family, secondAdmin, 'Ваня');
      const before = await dbSnapshot(ctx.db);

      expectManagesChild(await removeMember(ctx, secondAdmin.profileId, { cookie: s.adminCookie }));
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await roleOf(ctx, secondAdmin)).toBe('admin');
    });

    it('T050 FR-025: admin, который управляет ребёнком, удаляет себя при втором admin → 409 MANAGES_CHILD_PROFILE, БД без изменений', async () => {
      const s = await setup(ctx);
      await addMember(ctx, s.family, { role: 'admin' });
      await createChildProfile(ctx, s.family, s.admin, 'Аня');
      const before = await dbSnapshot(ctx.db);

      expectManagesChild(await removeMember(ctx, s.admin.profileId, { cookie: s.adminCookie }));
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T050 US6 сценарий 5, AC-12: после CH-4 на В — E-12 Б → 204; ребёнок управляется В, его строка profile на месте', async () => {
      const s = await setup(ctx);

      const changed = await changeManager(ctx, s.child.profileId, s.other.profileId, s.adminCookie);
      expect(changed.statusCode).toBe(200);

      const response = await removeMember(ctx, s.manager.profileId, { cookie: s.adminCookie });

      expect(response.statusCode).toBe(204);
      expect(await userExists(ctx, s.manager)).toBe(false);
      expect(await managerOf(ctx, s.child.profileId)).toBe(s.other.profileId);
    });

    it('T050 FR-026, R-4: последний admin, который управляет ребёнком, удаляет себя → 409 LAST_ADMIN, не MANAGES_CHILD_PROFILE; БД без изменений', async () => {
      const s = await setup(ctx);
      await createChildProfile(ctx, s.family, s.admin, 'Аня');
      const before = await dbSnapshot(ctx.db);

      const response = await removeMember(ctx, s.admin.profileId, { cookie: s.adminCookie });

      expectStatusEnvelope(response, 409, 'LAST_ADMIN');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  describe('E1, D-22: удаление получателя вишлиста ребёнка', () => {
    it('T050 E1 (Edge Cases), D-22: E-12 участника В, получателя вишлиста ребёнка, → 204; строки wishlist_share В нет; строка profile ребёнка, его вишлисты и доступы других получателей не изменены', async () => {
      const s = await setup(ctx);
      const third = await addMember(ctx, s.family, { displayName: 'Глеб' });
      const childList = await createWishlist(ctx, {
        family: s.family,
        profileId: s.child.profileId,
      });
      const secondList = await createWishlist(ctx, {
        family: s.family,
        profileId: s.child.profileId,
      });
      for (const [wishlistId, recipient] of [
        [childList.id, s.other],
        [childList.id, third],
        [secondList.id, s.other],
        [secondList.id, s.admin],
      ] as const) {
        await shareWishlist(ctx, { family: s.family, wishlistId, profileId: recipient.profileId });
      }
      const childRow = await ctx.db.select().from(profile).where(eq(profile.id, s.child.profileId));
      const childLists = await ctx.db
        .select()
        .from(wishlist)
        .where(eq(wishlist.ownerProfileId, s.child.profileId));
      const othersShares = await ctx.db
        .select()
        .from(wishlistShare)
        .where(inArray(wishlistShare.recipientProfileId, [third.profileId, s.admin.profileId]));

      const response = await removeMember(ctx, s.other.profileId, { cookie: s.adminCookie });

      expect(response.statusCode).toBe(204);
      expect(
        await ctx.db
          .select()
          .from(wishlistShare)
          .where(eq(wishlistShare.recipientProfileId, s.other.profileId)),
      ).toEqual([]);
      expect(await ctx.db.select().from(profile).where(eq(profile.id, s.child.profileId))).toEqual(
        childRow,
      );
      expect(
        await ctx.db.select().from(wishlist).where(eq(wishlist.ownerProfileId, s.child.profileId)),
      ).toEqual(childLists);
      expect(
        await ctx.db
          .select()
          .from(wishlistShare)
          .where(inArray(wishlistShare.recipientProfileId, [third.profileId, s.admin.profileId])),
      ).toEqual(othersShares);
    });
  });

  // FR-024, AC-9, US6 сценарий 3: смена роли управляющего не меняет управление.
  describe('E-11 управляющего (FR-024, AC-9)', () => {
    async function demotedManager(s: Setup) {
      const secondAdmin = await addMember(ctx, s.family, { role: 'admin' });
      const child = await createChildProfile(ctx, s.family, s.admin, 'Аня');
      const demoted = await changeRole(
        ctx,
        s.admin.profileId,
        { role: 'member' },
        { cookie: s.adminCookie },
      );
      expect(demoted.statusCode).toBe(200);
      return { secondAdmin, child };
    }

    it('T050 FR-024, AC-9, US6 сценарий 3: E-11 управляющего admin → member при втором admin — управление не изменилось; снятый с теми же cookie ведёт пул ребёнка (W-1 с заголовком → 200); CH-2 снятого → 403', async () => {
      const s = await setup(ctx);
      const { child } = await demotedManager(s);

      expect(await roleOf(ctx, s.admin)).toBe('member');
      expect(await managerOf(ctx, child.profileId)).toBe(s.admin.profileId);
      expect(await managerOf(ctx, s.child.profileId)).toBe(s.manager.profileId);

      const pool = await ctx.app.inject({
        method: 'GET',
        url: '/api/wishes',
        headers: { cookie: s.adminCookie, [SELECTED_PROFILE_HEADER]: child.profileId },
      });
      expect(pool.statusCode).toBe(200);

      const before = await dbSnapshot(ctx.db);
      const created = await send(
        ctx,
        'POST',
        '/api/family/children',
        { displayName: 'Новый', managerProfileId: s.admin.profileId },
        { cookie: s.adminCookie },
      );
      expectStatusEnvelope(created, 403, 'FORBIDDEN');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T050 AC-9, FR-003: CH-4 снятого с роли управляющего → 403 FORBIDDEN, управление не изменено', async () => {
      const s = await setup(ctx);
      const { child, secondAdmin } = await demotedManager(s);
      const before = await dbSnapshot(ctx.db);

      const response = await changeManager(
        ctx,
        child.profileId,
        secondAdmin.profileId,
        s.adminCookie,
      );

      expectStatusEnvelope(response, 403, 'FORBIDDEN');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await managerOf(ctx, child.profileId)).toBe(s.admin.profileId);
    });

    // CH-5 появляется в US7 (tasks.md T061): тест красный до T061.
    it('T050 AC-9, FR-003: CH-5 снятого с роли управляющего → 403 FORBIDDEN, ребёнок на месте', async () => {
      const s = await setup(ctx);
      const { child } = await demotedManager(s);
      const before = await dbSnapshot(ctx.db);

      const response = await send(
        ctx,
        'DELETE',
        `/api/family/children/${child.profileId}`,
        undefined,
        { cookie: s.adminCookie },
      );

      expectStatusEnvelope(response, 403, 'FORBIDDEN');
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  // S-4: E-12 — не роут выбранного профиля; `X-Profile-Id` управляемого актором ребёнка не меняет
  // ответ. Актор — admin, управляющий ребёнка Ч.
  describe('S-4: E-12 с X-Profile-Id управляемого ребёнка', () => {
    function removeWithHeader(
      s: Setup,
      targetId: string,
      selected: string | undefined,
    ): Promise<TestResponse> {
      const request: InjectOptions = {
        method: 'DELETE',
        url: `/api/family/members/${targetId}`,
        remoteAddress: nextIp(),
        headers: {
          cookie: s.adminCookie,
          origin: ctx.config.appUrl,
          ...(selected === undefined ? {} : { [SELECTED_PROFILE_HEADER]: selected }),
        },
      };
      return ctx.app.inject(request);
    }

    it('T050 S-4, FR-025: цель управляет ребёнком — с заголовком и без → 409 MANAGES_CHILD_PROFILE, тела равны, БД без изменений', async () => {
      const s = await setup(ctx);
      const own = await createChildProfile(ctx, s.family, s.admin, 'Ч');
      const before = await dbSnapshot(ctx.db);

      const withHeader = await removeWithHeader(s, s.manager.profileId, own.profileId);
      const without = await removeWithHeader(s, s.manager.profileId, undefined);

      expectManagesChild(withHeader);
      expect(withHeader.json<unknown>()).toEqual(without.json<unknown>());
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('T050 S-4: цель без управления — с заголовком → 204, как без заголовка у второго такого участника', async () => {
      const s = await setup(ctx);
      const own = await createChildProfile(ctx, s.family, s.admin, 'Ч');
      const another = await addMember(ctx, s.family);

      const withHeader = await removeWithHeader(s, s.other.profileId, own.profileId);
      const without = await removeWithHeader(s, another.profileId, undefined);

      expect(withHeader.statusCode).toBe(204);
      expect(without.statusCode).toBe(204);
      expect(withHeader.body).toBe('');
      expect(await userExists(ctx, s.other)).toBe(false);
      expect(await managerOf(ctx, own.profileId)).toBe(s.admin.profileId);
    });

    it('T050 S-4: несуществующая цель — с заголовком и без → 404 NOT_FOUND, тела равны', async () => {
      const s = await setup(ctx);
      const own = await createChildProfile(ctx, s.family, s.admin, 'Ч');

      const withHeader = await removeWithHeader(s, UNKNOWN_ID, own.profileId);
      const without = await removeWithHeader(s, UNKNOWN_ID, undefined);

      expectStatusEnvelope(withHeader, 404, 'NOT_FOUND');
      expect(withHeader.json<unknown>()).toEqual(without.json<unknown>());
    });
  });
});

// FR-025, R-6: E-12 Б и CH-4 его ребёнка — одна блокировка семьи. Исход — `409` или `204` после
// смены; у ребёнка всегда управляющий; `500` и `23503` нет. В журнале ищется код `23503`:
// без шага R-CHD-06 удаление управляющего упирается в FK `profile_managed_by_family_fk` (R-5).
describe('F8 T050 FR-025: E-12 управляющего одновременно с CH-4 его ребёнка', () => {
  let ctx: TestApp;
  let gate: TxGate | undefined;
  const chunks: string[] = [];

  beforeAll(async () => {
    ctx = await createTestApp({
      logger: {
        ...buildLoggerOptions(),
        level: 'trace',
        stream: {
          write(chunk: string) {
            chunks.push(chunk);
          },
        },
      },
    });
  });

  beforeEach(async () => {
    chunks.length = 0;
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

  async function pausedFirst(g: TxGate, pending: Promise<TestResponse>): Promise<void> {
    const first = await Promise.race([
      g.paused.then(() => 'paused' as const),
      pending.then(() => 'finished' as const),
    ]);
    expect(first, 'транзакция не дошла до точки паузы').toBe('paused');
  }

  function expectNoFkError(): void {
    expect(chunks.join('')).not.toContain('23503');
  }

  it('T050 FR-025, R-6: CH-4 на В держит блокировку семьи до COMMIT → E-12 Б ждёт; после обоих — 200 и 204, ребёнок управляется В', async () => {
    const s = await setup(ctx);
    // Транзакция CH-4 начинается блокировкой семьи; пауза — перед её COMMIT.
    gate = pauseTransaction(ctx.db, { at: 'commit', match: /"organization"/i });

    const pendingChange = changeManager(ctx, s.child.profileId, s.other.profileId, s.adminCookie);
    let pendingRemove: Promise<TestResponse> | undefined;

    try {
      await pausedFirst(gate, pendingChange);

      pendingRemove = removeMember(ctx, s.manager.profileId, { cookie: s.adminCookie });
      await waitUntilBlockedBy(ctx, await gate.client);
      gate.release();

      const [changed, removed] = await Promise.all([pendingChange, pendingRemove]);

      expect(changed.statusCode).toBe(200);
      expect(removed.statusCode).toBe(204);
      expect(await managerOf(ctx, s.child.profileId)).toBe(s.other.profileId);
      expect(await userExists(ctx, s.manager)).toBe(false);
      expectNoFkError();
    } finally {
      gate.release();
      await Promise.allSettled([pendingChange, pendingRemove]);
    }
  }, 15_000);

  it('T050 FR-025, R-6: E-12 Б держит блокировку семьи (пауза перед перечитыванием актора) → CH-4 ждёт; после обоих — 409 MANAGES_CHILD_PROFILE и 200, Б на месте, ребёнок управляется В', async () => {
    const s = await setup(ctx);
    // Первый запрос к `member` в транзакции E-12 — `reloadActor` сразу после блокировки семьи.
    gate = pauseTransaction(ctx.db, { at: 'first-query', match: /"member"/i });

    const pendingRemove = removeMember(ctx, s.manager.profileId, { cookie: s.adminCookie });
    let pendingChange: Promise<TestResponse> | undefined;

    try {
      await pausedFirst(gate, pendingRemove);

      pendingChange = changeManager(ctx, s.child.profileId, s.other.profileId, s.adminCookie);
      await waitUntilBlockedBy(ctx, await gate.client);
      gate.release();

      const [removed, changed] = await Promise.all([pendingRemove, pendingChange]);

      expectManagesChild(removed);
      expect(changed.statusCode).toBe(200);
      expect(await userExists(ctx, s.manager)).toBe(true);
      expect(await managerOf(ctx, s.child.profileId)).toBe(s.other.profileId);
      expectNoFkError();
    } finally {
      gate.release();
      await Promise.allSettled([pendingRemove, pendingChange]);
    }
  }, 15_000);

  it('T050 FR-025, I-2: 5 × одновременно E-12 Б и CH-4 на В — исход 409 или 204 после смены; у ребёнка всегда управляющий; 500 нет, 23503 в журнале нет', async () => {
    for (let round = 1; round <= 5; round += 1) {
      await resetDb(ctx.db);
      const s = await setup(ctx);

      const [removed, changed] = await Promise.all([
        removeMember(ctx, s.manager.profileId, { cookie: s.adminCookie }),
        changeManager(ctx, s.child.profileId, s.other.profileId, s.adminCookie),
      ]);

      expect(changed.statusCode, `CH-4, раунд ${String(round)}`).toBe(200);
      expect([204, 409], `E-12, раунд ${String(round)}`).toContain(removed.statusCode);
      if (removed.statusCode === 409) expectManagesChild(removed);
      expect(await userExists(ctx, s.manager)).toBe(removed.statusCode === 409);
      expect(await managerOf(ctx, s.child.profileId)).toBe(s.other.profileId);
      const [childRow] = await ctx.db
        .select({ id: profile.id })
        .from(profile)
        .where(and(eq(profile.id, s.child.profileId), eq(profile.familyId, s.family.id)));
      expect(childRow?.id).toBe(s.child.profileId);
    }
    expectNoFkError();
  }, 30_000);
});
