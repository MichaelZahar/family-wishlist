import { eq, or } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { shareLink, wishlist, wishlistShare } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  createWishlist,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { removeMember, send } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import { pauseTransaction, type TxGate } from '../../test/tx-gate.js';

// Гонки E-12 (specs/005-admin-panel, US1, R-2, R-4) с путями записи F5 (specs/006-wishlist-access):
// L-12 к удаляемому (research.md R-8, S-9: `FOR KEY SHARE` профиля получателя) и L-14 удаляемого
// на своём вишлисте (R-9: `FOR NO KEY UPDATE` вишлиста). D-22, F5 FR-034, AC-12: после обеих
// транзакций строк `wishlist_share` и `share_link` удалённого нет, ответа 500 нет. Ревью гейта 3
// после мержа F5, security L-1.
//
// Транзакция F5 останавливается `pauseTransaction` (`test/tx-gate.ts`) в нужной точке; E-12 ждёт её
// блокировку — проверка `waitUntilBlockedBy` по соединению остановленной транзакции. Обратный
// порядок: E-12 останавливается перед COMMIT, путь F5 ждёт его блокировку. Данные вымышленные (C14).

type Setup = {
  family: TestFamily;
  admin: TestUser;
  owner: TestUser;
  target: TestUser;
  adminCookie: string;
  ownerCookie: string;
  targetCookie: string;
  ownerListId: string;
  targetListId: string;
};

async function setup(ctx: TestApp): Promise<Setup> {
  const { family, admin } = await createFamily(ctx);
  const owner = await addMember(ctx, family);
  const target = await addMember(ctx, family);
  const ownerList = await createWishlist(ctx, { family, profileId: owner.profileId });
  const targetList = await createWishlist(ctx, { family, profileId: target.profileId });

  return {
    family,
    admin,
    owner,
    target,
    adminCookie: await sessionCookie(ctx, admin),
    ownerCookie: await sessionCookie(ctx, owner),
    targetCookie: await sessionCookie(ctx, target),
    ownerListId: ownerList.id,
    targetListId: targetList.id,
  };
}

// L-12 `POST /api/wishlists/:wishlistId/shares`.
function share(ctx: TestApp, s: Setup): Promise<TestResponse> {
  return send(
    ctx,
    'POST',
    `/api/wishlists/${s.ownerListId}/shares`,
    { profileIds: [s.target.profileId] },
    { cookie: s.ownerCookie },
  );
}

// L-14 `POST /api/wishlists/:wishlistId/link` удаляемого на своём вишлисте.
function issueLink(ctx: TestApp, s: Setup): Promise<TestResponse> {
  return send(ctx, 'POST', `/api/wishlists/${s.targetListId}/link`, undefined, {
    cookie: s.targetCookie,
  });
}

function remove(ctx: TestApp, s: Setup): Promise<TestResponse> {
  return removeMember(ctx, s.target.profileId, { cookie: s.adminCookie });
}

// Строки F5 удалённого: доступы, где он получатель, доступы и ссылки его вишлиста, его вишлист.
async function leftovers(ctx: TestApp, s: Setup) {
  return {
    wishlistShare: await ctx.db
      .select()
      .from(wishlistShare)
      .where(
        or(
          eq(wishlistShare.recipientProfileId, s.target.profileId),
          eq(wishlistShare.wishlistId, s.targetListId),
        ),
      ),
    shareLink: await ctx.db
      .select()
      .from(shareLink)
      .where(eq(shareLink.wishlistId, s.targetListId)),
    wishlist: await ctx.db.select().from(wishlist).where(eq(wishlist.id, s.targetListId)),
  };
}

const NOTHING_LEFT = { wishlistShare: [], shareLink: [], wishlist: [] };

// Запрос, остановленный в точке `gate`: пауза должна наступить раньше ответа.
async function pausedRequest(gate: TxGate, pending: Promise<TestResponse>): Promise<void> {
  const first = await Promise.race([
    gate.paused.then(() => 'paused' as const),
    pending.then(() => 'finished' as const),
  ]);

  expect(first, 'транзакция не дошла до точки паузы').toBe('paused');
}

describe('E-12 × F5: гонки с L-12 и L-14 (D-22, security L-1)', () => {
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

  it('F5 R-8, S-9, D-22 (a): L-12 владельца к удаляемому держит FOR KEY SHARE профиля → E-12 ждёт; после обеих — 204 и 204, строки wishlist_share удалённого нет, его данных нет', async () => {
    const s = await setup(ctx);
    // Перед INSERT доступа: профиль получателя уже выбран и заблокирован, строки доступа ещё нет.
    gate = pauseTransaction(ctx.db, { at: 'first-query', match: /^insert into "wishlist_share"/i });

    const pendingShare = share(ctx, s);
    let pendingRemove: Promise<TestResponse> | undefined;

    try {
      await pausedRequest(gate, pendingShare);

      pendingRemove = remove(ctx, s);
      await waitUntilBlockedBy(ctx, await gate.client);
      gate.release();

      const [shared, removed] = await Promise.all([pendingShare, pendingRemove]);

      expect(shared.statusCode).toBe(204);
      expect(removed.statusCode).toBe(204);
      expect(await leftovers(ctx, s)).toEqual(NOTHING_LEFT);
    } finally {
      gate.release();
      await Promise.allSettled([pendingShare, pendingRemove]);
    }
  }, 15_000);

  it('F5 R-8, D-22 (b): E-12 держит блокировки до COMMIT → L-12 к удаляемому ждёт; после COMMIT — 404 NOT_FOUND, доступ не создан', async () => {
    const s = await setup(ctx);
    gate = pauseTransaction(ctx.db, { at: 'commit', match: /^delete from "user"/i });

    const pendingRemove = remove(ctx, s);
    let pendingShare: Promise<TestResponse> | undefined;

    try {
      await pausedRequest(gate, pendingRemove);

      pendingShare = share(ctx, s);
      await waitUntilBlockedBy(ctx, await gate.client);
      gate.release();

      const [removed, shared] = await Promise.all([pendingRemove, pendingShare]);

      expect(removed.statusCode).toBe(204);
      expectEnvelope(shared, 404, 'NOT_FOUND');
      expect(await leftovers(ctx, s)).toEqual(NOTHING_LEFT);
      expect(
        await ctx.db
          .select()
          .from(wishlistShare)
          .where(eq(wishlistShare.wishlistId, s.ownerListId)),
      ).toEqual([]);
    } finally {
      gate.release();
      await Promise.allSettled([pendingRemove, pendingShare]);
    }
  }, 15_000);

  it('F5 R-9, D-22 (c): L-14 удаляемого держит FOR NO KEY UPDATE своего вишлиста → E-12 ждёт; после обеих — 201 и 204, строки share_link нет', async () => {
    const s = await setup(ctx);
    // Перед COMMIT выпуска: ссылка вставлена, блокировка вишлиста держится.
    gate = pauseTransaction(ctx.db, { at: 'commit', match: /^insert into "share_link"/i });

    const pendingLink = issueLink(ctx, s);
    let pendingRemove: Promise<TestResponse> | undefined;

    try {
      await pausedRequest(gate, pendingLink);

      pendingRemove = remove(ctx, s);
      await waitUntilBlockedBy(ctx, await gate.client);
      gate.release();

      const [issued, removed] = await Promise.all([pendingLink, pendingRemove]);

      expect(issued.statusCode).toBe(201);
      expect(removed.statusCode).toBe(204);
      expect(await leftovers(ctx, s)).toEqual(NOTHING_LEFT);
    } finally {
      gate.release();
      await Promise.allSettled([pendingLink, pendingRemove]);
    }
  }, 15_000);

  it('F5 R-9, D-22 (c, обратный порядок): E-12 держит блокировки до COMMIT → L-14 удаляемого ждёт; после COMMIT — 404 NOT_FOUND, строки share_link нет', async () => {
    const s = await setup(ctx);
    gate = pauseTransaction(ctx.db, { at: 'commit', match: /^delete from "user"/i });

    const pendingRemove = remove(ctx, s);
    let pendingLink: Promise<TestResponse> | undefined;

    try {
      await pausedRequest(gate, pendingRemove);

      pendingLink = issueLink(ctx, s);
      await waitUntilBlockedBy(ctx, await gate.client);
      gate.release();

      const [removed, issued] = await Promise.all([pendingRemove, pendingLink]);

      expect(removed.statusCode).toBe(204);
      expectEnvelope(issued, 404, 'NOT_FOUND');
      expect(await leftovers(ctx, s)).toEqual(NOTHING_LEFT);
    } finally {
      gate.release();
      await Promise.allSettled([pendingRemove, pendingLink]);
    }
  }, 15_000);
});
