import { eq, or } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { shareLink, wishlist, wishlistShare } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createFamily,
  addToWishlist,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
  createReservation,
  createWish,
} from '../../test/factories.js';
import { removeMember, send } from '../../test/family-requests.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import { pauseTransaction, type TxGate } from '../../test/tx-gate.js';
import {
  ARCHIVE_DAY,
  createArchivedList,
  createDatedList,
  DAY_BEFORE,
  LONG_AGO,
  reservationOf,
  setDay,
  statusOf,
  visitWith,
} from '../../test/archive.js';
import { createRace } from '../../test/race.js';
import { cancelReservation, reserve } from '../../test/reservation-requests.js';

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

// F9 T049. Источник: specs/011-gift-history/tasks.md T049; spec.md US7.1, US7.2, FR-041; research.md
// R-5, R-9; AC-11, D-42, D-47. Переход идёт во втором приложении: общий `Promise` семьи (R-3) его с E-12
// не упорядочивает. `40P01` в журнале нет — проверяет `expectStatuses`.
describe('F9 T049: E-12 дарящего × переход в архив и RS-3 (R-5, R-9)', () => {
  const TRANSITION = /\bpg_advisory_xact_lock\(/;
  const USER_DELETE = /^delete from "user"/i;
  const RESERVATION_DELETE = /^delete from "reservation"/i;
  const TIMEOUT = 25_000;
  let ctx: TestApp;
  let other: TestApp;
  const race = createRace(() => ctx);
  const transition = createRace(() => other);

  beforeAll(async () => {
    ctx = await createTestApp(race.appOptions);
    other = await createTestApp(transition.appOptions);
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(async () => {
    race.resume();
    transition.resume();
    await race.cleanup();
    await transition.cleanup();
    vi.useRealTimers();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await other.close();
    await ctx.close();
  });

  // Накануне архива: Борис забронировал желание из вишлиста, который завтра уйдёт в архив.
  async function setupDated() {
    setDay(LONG_AGO);
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const giver = await addMember(ctx, family, { displayName: 'Борис' });
    const wish = await createWish(ctx, { family, profileId: owner.profileId });
    const { list } = await createDatedList(ctx, {
      family,
      profileId: owner.profileId,
      wishes: [wish],
      recipients: [giver],
      archiveOn: ARCHIVE_DAY,
    });
    const row = await createReservation(ctx, { wish, reserver: giver });
    setDay(DAY_BEFORE);
    const adminCookie = await sessionCookie(ctx, admin);

    return {
      list,
      wish,
      giver,
      nameless: { ...row, reserverProfileId: null, status: 'gifted' },
      removeGiver: () => removeMember(ctx, giver.profileId, { cookie: adminCookie }),
      visitOther: () => visitWith(other, adminCookie),
    };
  }

  it(
    'F9 T049 AC-11, FR-041, R-5: переход раньше E-12 дарящего → E-12 ждёт; 200 и 204 — «подарено» остаётся без профиля',
    async () => {
      const s = await setupDated();
      setDay(ARCHIVE_DAY);
      const { pending } = await transition.pausedAtCommit(TRANSITION, s.visitOther);
      const removing = race.start(s.removeGiver());
      expect(await race.waitersOrSettled(1, removing)).toBe('waiting');

      transition.resume();

      transition.expectStatuses([await pending], [200]);
      race.expectStatuses([await removing], [204]);
      expect(await statusOf(ctx, s.list.id)).toBe('archived');
      expect(await reservationOf(ctx, s.wish.id)).toEqual(s.nameless);
    },
    TIMEOUT,
  );

  it(
    'F9 T049 AC-11, FR-041, D-42, R-5: E-12 накануне раньше перехода → переход ждёт; активная бронь стёрта, «подарено» нет, вишлист в архиве',
    async () => {
      const s = await setupDated();
      const { pending } = await race.pausedAtCommit(USER_DELETE, s.removeGiver);
      setDay(ARCHIVE_DAY);
      const visiting = transition.start(s.visitOther());
      expect(await race.waitersOrSettled(1, visiting)).toBe('waiting');

      race.resume();

      race.expectStatuses([await pending], [204]);
      transition.expectStatuses([await visiting], [200]);
      expect(await statusOf(ctx, s.list.id)).toBe('archived');
      expect(await reservationOf(ctx, s.wish.id)).toBeUndefined();
    },
    TIMEOUT,
  );

  it(
    'F9 T049 AC-11, FR-041, R-5, R-9: E-12 открыла транзакцию накануне, переход прошёл первым → 204, «подарено» остаётся без профиля',
    async () => {
      const s = await setupDated();
      const gate = race.pause('first-query', /./);
      const removing = race.start(s.removeGiver());
      await pausedRequest(gate, removing);
      setDay(ARCHIVE_DAY);
      transition.expectStatuses([await s.visitOther()], [200]);
      expect(await reservationOf(ctx, s.wish.id)).toMatchObject({
        reserverProfileId: s.giver.profileId,
        status: 'gifted',
      });

      race.resume();

      race.expectStatuses([await removing], [204]);
      expect(await reservationOf(ctx, s.wish.id)).toEqual(s.nameless);
    },
    TIMEOUT,
  );

  // Подаренная бронь участника с этой ролью; архивный вишлист ему открыт.
  async function setupGifted(role: 'member' | 'admin') {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const giver = await addMember(ctx, family, { displayName: 'Борис', role });
    const wish = await createWish(ctx, { family, profileId: owner.profileId });
    await createArchivedList(ctx, {
      family,
      profileId: owner.profileId,
      wishes: [wish],
      recipients: [giver],
    });
    const row = await createReservation(ctx, { wish, reserver: giver, status: 'gifted' });
    const adminCookie = await sessionCookie(ctx, admin);
    const giverCookie = await sessionCookie(ctx, giver);

    return {
      family,
      owner,
      giver,
      wish,
      row,
      removeGiver: () => removeMember(ctx, giver.profileId, { cookie: adminCookie }),
      cancel: () => cancelReservation(ctx, row.id, { cookie: giverCookie }),
      reserveAgain: () => reserve(ctx, wish.id, { cookie: giverCookie }),
    };
  }

  it.each(['member', 'admin'] as const)(
    'F9 T049 FR-032, FR-041, D-43: дарящий-%s — RS-3 раньше E-12 → E-12 ждёт; 204 и 204, брони нет',
    async (role) => {
      const s = await setupGifted(role);
      const { pending } = await race.pausedAtCommit(RESERVATION_DELETE, s.cancel);
      const removing = race.start(s.removeGiver());
      expect(await race.waitersOrSettled(1, removing)).toBe('waiting');

      race.resume();

      race.expectStatuses(await Promise.all([pending, removing]), [204, 204]);
      expect(await reservationOf(ctx, s.wish.id)).toBeUndefined();
    },
    TIMEOUT,
  );

  // Строка после ожидания проверяется заново: обезличенная не ДОЛЖНА сойти за гостевую (D-47).
  it.each(['member', 'admin'] as const)(
    'F9 T049 US5.5, FR-034, FR-041, D-47: дарящий-%s — E-12 раньше RS-3 → RS-3 ждёт; 204 и 404, обезличенная бронь остаётся',
    async (role) => {
      const s = await setupGifted(role);
      const { pending } = await race.pausedAtCommit(USER_DELETE, s.removeGiver);
      const cancelling = race.start(s.cancel());
      expect(await race.waitersOrSettled(1, cancelling)).toBe('waiting');

      race.resume();

      race.expectStatuses(await Promise.all([pending, cancelling]), [204, 404]);
      expect(await reservationOf(ctx, s.wish.id)).toEqual({ ...s.row, reserverProfileId: null });
    },
    TIMEOUT,
  );

  // T062-1 (ревью гейта 3). RS-1 стоит перед вставкой и держит FOR KEY SHARE профиля дарящего. E-12
  // не ДОЛЖНА изменить строку подаренной брони раньше, чем получит профиль: иначе вставка RS-1 ждёт
  // E-12, каскад E-12 ждёт RS-1 — `40P01`.
  it(
    'F9 T062-1 AC-11, FR-019, FR-041, R-9: RS-1 дарящего на подаренное им желание раньше E-12 → E-12 ждёт; 409 и 204 без 40P01, «подарено» остаётся без профиля',
    async () => {
      const s = await setupGifted('member');
      const active = await createWishlist(ctx, {
        family: s.family,
        profileId: s.owner.profileId,
      });
      await addToWishlist(ctx, {
        wishlistId: active.id,
        wishId: s.wish.id,
        familyId: s.family.id,
      });
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: active.id,
        profileId: s.giver.profileId,
      });
      const gate = race.pause('first-query', /^insert into "reservation"/i);
      const reserving = race.start(s.reserveAgain());
      await pausedRequest(gate, reserving);
      const removing = race.start(s.removeGiver());
      expect(await race.waitersOrSettled(1, removing)).toBe('waiting');

      race.resume();

      race.expectStatuses(await Promise.all([reserving, removing]), [409, 204]);
      expect(await reservationOf(ctx, s.wish.id)).toEqual({ ...s.row, reserverProfileId: null });
    },
    TIMEOUT,
  );
});
