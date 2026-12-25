import { SELECTED_PROFILE_HEADER, type ErrorCode } from '@family-wishlist/shared';
import { and, eq, isNull } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { profile, shareLink, wishlistShare } from '../../db/schema/index.js';
import { buildLoggerOptions } from '../../plugins/errors.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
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
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { pauseTransaction, type TxGate } from '../../test/tx-gate.js';

// F8 T044 · User Story 5 — доступ к вишлисту ребёнка. Источник: specs/007-child-profiles/tasks.md
// T044; research.md R-7 (P-23); data-model.md D-07, D-25, I-4; contracts/api.md, «Выбранный
// профиль» (L-12 в области детского профиля), L-12…L-15, SH-1, SH-2, G-1; spec.md US5 (сценарии 1–4),
// FR-017, FR-018, FR-019, FR-022; бриф AC-6, AC-10, AC-11. Перенос из T015: L-12 с заголовком
// ребёнка и `profileIds` = [управляющий] → `404` (AC-11).
//
// Управляющий Б открывает вишлист ребёнка взрослым семьи, кроме себя (D-25), и не открывает свой
// вишлист ребёнку (D-07, прежнее условие F5 `user_id IS NOT NULL`). L-12 в области ребёнка сверяет
// управление первой блокировкой транзакции: строка ребёнка `FOR NO KEY UPDATE` (`lockOwnerProfile`,
// R-7; F14 R-3). Получатель и гость видят имя ребёнка; имени управляющего в их ответах нет (FR-022).
// Расход L-14 (30 в час на пользователя): управляющий новый в каждом тесте. Данные вымышленные (C14).

// Имя управляющего — уникальная строка: поиск по телу ответа SH-1, SH-2, G-1 (FR-022).
const MANAGER_NAME = 'Опекун Зорин';
const CHILD_NAME = 'Маша Тестова';
const LOCK_TIMEOUT_MS = 5000;
const LOCK_SLACK_MS = 2000;

type Setup = {
  family: TestFamily;
  // Б — управляющий ребёнка Р.
  manager: TestUser;
  managerCookie: string;
  // В — взрослый участник без управления: получатель.
  recipient: TestUser;
  recipientCookie: string;
  // Г — второй взрослый участник; новый управляющий в гонке R-7.
  other: TestUser;
  // Р — ребёнок под управлением Б.
  child: TestChildProfile;
  // Детский профиль той же семьи под управлением Г.
  otherChild: TestChildProfile;
  childWishlist: TestWishlist;
  managerWishlist: TestWishlist;
};

async function setup(ctx: TestApp): Promise<Setup> {
  const { family } = await createFamily(ctx);
  const manager = await addMember(ctx, family, { displayName: MANAGER_NAME });
  const recipient = await addMember(ctx, family, { displayName: 'Получатель Вера' });
  const other = await addMember(ctx, family, { displayName: 'Участник Глеб' });
  const child = await createChildProfile(ctx, family, manager, CHILD_NAME);
  const otherChild = await createChildProfile(ctx, family, other, 'Ребёнок Глеба');
  const childWishlist = await createWishlist(ctx, {
    family,
    profileId: child.profileId,
    title: 'День рождения Маши',
  });
  const managerWishlist = await createWishlist(ctx, {
    family,
    profileId: manager.profileId,
    title: 'Вишлист управляющего',
  });

  return {
    family,
    manager,
    managerCookie: await sessionCookie(ctx, manager),
    recipient,
    recipientCookie: await sessionCookie(ctx, recipient),
    other,
    child,
    otherChild,
    childWishlist,
    managerWishlist,
  };
}

// Сначала статус, затем конверт: при `204` без тела падение показывает статус, а не ошибку разбора JSON.
function expectStatusEnvelope(response: TestResponse, status: number, code: ErrorCode): void {
  expect(response.statusCode).toBe(status);
  expectEnvelope(response, status, code);
}

let ipSequence = 0;

function nextIp(): string {
  ipSequence += 1;
  return `198.51.100.${(ipSequence % 250) + 1}`;
}

// Запрос управляющего; `childId` — значение `X-Profile-Id`, `null` — без заголовка.
function asManager(
  ctx: TestApp,
  s: Setup,
  options: InjectOptions,
  childId: string | null = s.child.profileId,
): Promise<TestResponse> {
  return ctx.app.inject({
    remoteAddress: nextIp(),
    ...options,
    headers: {
      ...options.headers,
      cookie: s.managerCookie,
      origin: ctx.config.appUrl,
      ...(childId === null ? {} : { [SELECTED_PROFILE_HEADER]: childId }),
    },
  });
}

// L-12 `POST /api/wishlists/:wishlistId/shares`.
function share(
  ctx: TestApp,
  s: Setup,
  wishlistId: string,
  profileIds: string[],
  childId: string | null = s.child.profileId,
): Promise<TestResponse> {
  return asManager(
    ctx,
    s,
    { method: 'POST', url: `/api/wishlists/${wishlistId}/shares`, payload: { profileIds } },
    childId,
  );
}

async function sharesOf(ctx: TestApp, wishlistId: string): Promise<string[]> {
  const rows = await ctx.db
    .select({ profileId: wishlistShare.recipientProfileId })
    .from(wishlistShare)
    .where(eq(wishlistShare.wishlistId, wishlistId));

  return rows.map(({ profileId }) => profileId).sort();
}

async function allShares(ctx: TestApp) {
  return ctx.db.select().from(wishlistShare);
}

async function activeLinks(ctx: TestApp, wishlistId: string) {
  return ctx.db
    .select({ id: shareLink.id })
    .from(shareLink)
    .where(and(eq(shareLink.wishlistId, wishlistId), isNull(shareLink.revokedAt)));
}

describe('F8 T044 US5: доступ к вишлисту ребёнка (FR-017…FR-022; AC-6, AC-10, AC-11)', () => {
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

  describe('AC-10, D-07: свой вишлист ребёнку не открывается', () => {
    it('F8 T044 AC-10, D-07, US5 сценарий 3: управляющий без заголовка — L-12 своего вишлиста с profileIds = [ребёнок] → 404, строк wishlist_share нет', async () => {
      const s = await setup(ctx);

      const response = await share(ctx, s, s.managerWishlist.id, [s.child.profileId], null);

      expectStatusEnvelope(response, 404, 'NOT_FOUND');
      expect(await allShares(ctx)).toEqual([]);
    });
  });

  describe('AC-11, D-25, FR-018, FR-019: получатели вишлиста ребёнка', () => {
    it('F8 T044 AC-11, D-25, FR-018, US5 сценарий 4 (перенос из T015): с заголовком ребёнка L-12 с profileIds = [управляющий] → 404, строк wishlist_share нет', async () => {
      const s = await setup(ctx);

      const response = await share(ctx, s, s.childWishlist.id, [s.manager.profileId]);

      expectStatusEnvelope(response, 404, 'NOT_FOUND');
      expect(await allShares(ctx)).toEqual([]);
    });

    it('F8 T044 AC-11, D-25, FR-018: с заголовком ребёнка L-12 с profileIds = [управляющий, В] → 404, ни одна строка не создана', async () => {
      const s = await setup(ctx);

      const response = await share(ctx, s, s.childWishlist.id, [
        s.manager.profileId,
        s.recipient.profileId,
      ]);

      expectStatusEnvelope(response, 404, 'NOT_FOUND');
      expect(await allShares(ctx)).toEqual([]);
    });

    it('F8 T044 AC-11, FR-019, D-07: с заголовком ребёнка L-12 с profileIds = [детский профиль семьи] → 404, строк wishlist_share нет', async () => {
      const s = await setup(ctx);

      const response = await share(ctx, s, s.childWishlist.id, [s.otherChild.profileId]);

      expectStatusEnvelope(response, 404, 'NOT_FOUND');
      expect(await allShares(ctx)).toEqual([]);
    });

    it('F8 T044 AC-11, FR-018: с заголовком ребёнка L-12 с profileIds = [В] → 204, доступ В к вишлисту ребёнка', async () => {
      const s = await setup(ctx);

      const response = await share(ctx, s, s.childWishlist.id, [s.recipient.profileId]);

      expect(response.statusCode).toBe(204);
      expect(await sharesOf(ctx, s.childWishlist.id)).toEqual([s.recipient.profileId]);
      expect(await sharesOf(ctx, s.managerWishlist.id)).toEqual([]);
    });
  });

  describe('R-7: управление сверяется в транзакции L-12', () => {
    it('F8 T044 R-7, D-25, FR-016: L-12 с заголовком ребёнка остановлен перед первым запросом транзакции, управление снято прямым UPDATE, транзакция продолжена → 404, строк wishlist_share нет', async () => {
      const s = await setup(ctx);
      // Первый запрос транзакции L-12: `resolveSelectedProfile` уже прошёл вне транзакции.
      gate = pauseTransaction(ctx.db, { at: 'first-query', match: /./ });

      const pending = share(ctx, s, s.childWishlist.id, [s.recipient.profileId]);

      try {
        const first = await Promise.race([
          gate.paused.then(() => 'paused' as const),
          pending.then(() => 'finished' as const),
        ]);
        expect(first, 'транзакция L-12 не дошла до точки паузы').toBe('paused');

        // Новый управляющий — Г (как CH-4 без его транзакции).
        await ctx.db
          .update(profile)
          .set({ managedByProfileId: s.other.profileId })
          .where(eq(profile.id, s.child.profileId));
        gate.release();

        expectStatusEnvelope(await pending, 404, 'NOT_FOUND');
        expect(await allShares(ctx)).toEqual([]);
      } finally {
        gate.release();
        await Promise.allSettled([pending]);
      }
    }, 15_000);
  });

  describe('FR-022, AC-6: имя владельца у получателя и гостя', () => {
    async function openedChildWishlist(s: Setup): Promise<TestShareLink> {
      const wish = await createWish(ctx, {
        family: s.family,
        profileId: s.child.profileId,
        title: 'Велосипед',
      });
      await addToWishlist(ctx, {
        wishlistId: s.childWishlist.id,
        wishId: wish.id,
        familyId: s.family.id,
      });
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.childWishlist.id,
        profileId: s.recipient.profileId,
      });
      return createShareLink(ctx, { family: s.family, wishlistId: s.childWishlist.id });
    }

    function expectNoManager(response: TestResponse, s: Setup): void {
      expect(response.body).not.toContain(MANAGER_NAME);
      expect(response.body).not.toContain(s.manager.profileId);
      expect(response.body).not.toContain(s.manager.email);
    }

    it('F8 T044 FR-022, AC-6, US5 сценарий 1: SH-1 получателя — ownerDisplayName вишлиста ребёнка = имя ребёнка; имени управляющего в теле нет', async () => {
      const s = await setup(ctx);
      await openedChildWishlist(s);

      const response = await ctx.app.inject({
        method: 'GET',
        url: '/api/shared-wishlists',
        headers: { cookie: s.recipientCookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ wishlists: { id: string; ownerDisplayName: string }[] }>();
      expect(body.wishlists.map(({ id, ownerDisplayName }) => ({ id, ownerDisplayName }))).toEqual([
        { id: s.childWishlist.id, ownerDisplayName: CHILD_NAME },
      ]);
      expectNoManager(response, s);
    });

    it('F8 T044 FR-022, AC-6, US5 сценарий 1: SH-2 получателя — ownerDisplayName = имя ребёнка; имени управляющего в теле нет', async () => {
      const s = await setup(ctx);
      await openedChildWishlist(s);

      const response = await ctx.app.inject({
        method: 'GET',
        url: `/api/shared-wishlists/${s.childWishlist.id}`,
        headers: { cookie: s.recipientCookie },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ wishlist: { ownerDisplayName: string }; wishes: unknown[] }>();
      expect(body.wishlist.ownerDisplayName).toBe(CHILD_NAME);
      expect(body.wishes).toHaveLength(1);
      expectNoManager(response, s);
    });

    it('F8 T044 FR-022, AC-6, US5 сценарий 1: G-1 гостя по ссылке — ownerDisplayName = имя ребёнка; имени управляющего в теле нет', async () => {
      const s = await setup(ctx);
      const link = await openedChildWishlist(s);

      const response = await ctx.app.inject({
        method: 'GET',
        url: '/api/public/wishlist',
        headers: { authorization: `Bearer ${link.token}` },
        remoteAddress: nextIp(),
      });

      expect(response.statusCode).toBe(200);
      const body = response.json<{ wishlist: { ownerDisplayName: string }; wishes: unknown[] }>();
      expect(body.wishlist.ownerDisplayName).toBe(CHILD_NAME);
      expect(body.wishes).toHaveLength(1);
      expectNoManager(response, s);
    });
  });

  describe('US5 сценарий 2: отзыв доступа и ссылки', () => {
    it('F8 T044 US5 сценарий 2, R-LST-05: после L-13 управляющего с заголовком ребёнка следующий SH-2 В → 404', async () => {
      const s = await setup(ctx);
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.childWishlist.id,
        profileId: s.recipient.profileId,
      });
      const sharedView = () =>
        ctx.app.inject({
          method: 'GET',
          url: `/api/shared-wishlists/${s.childWishlist.id}`,
          headers: { cookie: s.recipientCookie },
        });
      expect((await sharedView()).statusCode).toBe(200);

      const revoked = await asManager(ctx, s, {
        method: 'DELETE',
        url: `/api/wishlists/${s.childWishlist.id}/shares/${s.recipient.profileId}`,
      });

      expect(revoked.statusCode).toBe(204);
      expectStatusEnvelope(await sharedView(), 404, 'NOT_FOUND');
    });

    it('F8 T044 US5 сценарий 2, R-LST-05: после L-15 управляющего с заголовком ребёнка G-1 по прежней ссылке → 404', async () => {
      const s = await setup(ctx);
      const link = await createShareLink(ctx, { family: s.family, wishlistId: s.childWishlist.id });
      const guestView = () =>
        ctx.app.inject({
          method: 'GET',
          url: '/api/public/wishlist',
          headers: { authorization: `Bearer ${link.token}` },
          remoteAddress: nextIp(),
        });
      expect((await guestView()).statusCode).toBe(200);

      const revoked = await asManager(ctx, s, {
        method: 'DELETE',
        url: `/api/wishlists/${s.childWishlist.id}/link`,
      });

      expect(revoked.statusCode).toBe(204);
      expectStatusEnvelope(await guestView(), 404, 'NOT_FOUND');
    });
  });

  describe('FR-017, AC-17: лимит L-14 — один счётчик на пользователя', () => {
    it('F8 T044 FR-017, AC-17: 30 × L-14 управляющего в своём профиле за час → 201; 31-й с X-Profile-Id ребёнка → 429 RATE_LIMITED с Retry-After, ссылка ребёнка не выпущена', async () => {
      const s = await setup(ctx);
      const issue = (wishlistId: string, childId: string | null) =>
        asManager(ctx, s, { method: 'POST', url: `/api/wishlists/${wishlistId}/link` }, childId);

      for (let attempt = 1; attempt <= 30; attempt += 1) {
        const response = await issue(s.managerWishlist.id, null);
        expect(response.statusCode, `L-14 № ${String(attempt)}`).toBe(201);
      }

      const limited = await issue(s.childWishlist.id, s.child.profileId);

      expectStatusEnvelope(limited, 429, 'RATE_LIMITED');
      expect(limited.headers['retry-after']).toBeDefined();
      expect(await activeLinks(ctx, s.childWishlist.id)).toEqual([]);
      expect(
        await ctx.db.select().from(shareLink).where(eq(shareLink.wishlistId, s.childWishlist.id)),
      ).toEqual([]);
    }, 30_000);
  });
});

// R-7, P-23 (решение владельца 2026-12-22): ожидание строки ребёнка в L-12 ограничено 5 с —
// 500 INTERNAL_ERROR, доступ не создан; в журнале — код без SQL (образец —
// `modules/family/last-admin.test.ts`, T027 R-4, S-6). F14 T025 (specs/009-updates-feed/research.md,
// R-3, R-16): L-12 идёт под общим бюджетом ожидания `statement_timeout`, поэтому код — 57014 вместо
// 55P03; ответ и предел прежние.
describe('F8 T044 R-7, P-23: предел ожидания блокировки строки ребёнка в L-12', () => {
  let ctx: TestApp;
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

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  it('F8 T044 R-7, P-23: второе соединение держит строку ребёнка FOR UPDATE дольше 5 с → L-12 в области ребёнка → 500 INTERNAL_ERROR через 5…7 с, строк wishlist_share не добавлено, в журнале 57014 без SQL; после ROLLBACK повтор → 204', async () => {
    const s = await setup(ctx);
    const holder = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });

    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT id FROM profile WHERE id = $1 FOR UPDATE', [s.child.profileId]);

      const started = performance.now();
      const response = await share(ctx, s, s.childWishlist.id, [s.recipient.profileId]);
      const elapsed = performance.now() - started;

      expectStatusEnvelope(response, 500, 'INTERNAL_ERROR');
      expect(elapsed).toBeGreaterThanOrEqual(LOCK_TIMEOUT_MS - 100);
      expect(elapsed).toBeLessThanOrEqual(LOCK_TIMEOUT_MS + LOCK_SLACK_MS);
      expect(await allShares(ctx)).toEqual([]);
    } finally {
      await holder.query('ROLLBACK');
      await holder.end();
    }

    const output = chunks.join('');

    expect(output).toContain('57014');
    expect(output.toLowerCase()).not.toContain('for share');
    expect(output.toLowerCase()).not.toContain('for no key update');
    expect(output.toLowerCase()).not.toContain('lock_timeout');
    expect(output.toLowerCase()).not.toContain('statement_timeout');
    expect(output).not.toContain('"params"');
    expect(output).not.toContain('"query"');
    expect(output).not.toContain(s.child.profileId);
    expect(output).not.toContain(s.manager.email);

    const retry = await share(ctx, s, s.childWishlist.id, [s.recipient.profileId]);

    expect(retry.statusCode).toBe(204);
    expect(await sharesOf(ctx, s.childWishlist.id)).toEqual([s.recipient.profileId]);
  }, 20_000);
});
