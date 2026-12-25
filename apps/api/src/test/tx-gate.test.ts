import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wishlistShare } from '../db/schema/index.js';
import { createTestApp, type TestApp } from './app.js';
import { addMember, createFamily, createWishlist, resetDb, sessionCookie } from './factories.js';
import {
  delayQueriesUntil,
  pauseTransaction,
  waitForLockWaitOrSettle,
  type TxGate,
} from './tx-gate.js';

// Помощник `pauseTransaction` (T037 S-2, T038 S-3) на готовом роуте с транзакцией — L-12
// (specs/006-wishlist-access/research.md, R-8: SELECT … FOR KEY SHARE, INSERT в одной транзакции).
// Без этой проверки тест гонки мог бы пройти потому, что пауза не сработала.

describe('test/tx-gate: пауза транзакции приложения', () => {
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

  // L-12 владельца: открыть вишлист одному участнику.
  async function setup() {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const recipient = await addMember(ctx, family);
    const list = await createWishlist(ctx, { family, profileId: owner.profileId });
    const cookie = await sessionCookie(ctx, owner);

    return {
      wishlistId: list.id,
      share: () =>
        ctx.app.inject({
          method: 'POST',
          url: `/api/wishlists/${list.id}/shares`,
          headers: { cookie, origin: ctx.config.appUrl },
          payload: { profileIds: [recipient.profileId] },
        }),
    };
  }

  function shares(wishlistId: string) {
    return ctx.db.select().from(wishlistShare).where(eq(wishlistShare.wishlistId, wishlistId));
  }

  it("'first-query': транзакция L-12 стоит после BEGIN до освобождения; после — 204", async () => {
    const { wishlistId, share } = await setup();
    gate = pauseTransaction(ctx.db, { at: 'first-query', match: /wishlist/i });

    const pending = share();
    await gate.paused;
    let finished = false;
    void pending.then(() => {
      finished = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(finished).toBe(false);
    expect(await shares(wishlistId)).toEqual([]);

    gate.release();
    expect((await pending).statusCode).toBe(204);
    expect(await shares(wishlistId)).toHaveLength(1);
  });

  it("'commit': строка L-12 не видна другому соединению до освобождения; второй L-12 ждёт блокировку", async () => {
    const { wishlistId, share } = await setup();
    gate = pauseTransaction(ctx.db, { at: 'commit', match: /wishlist_share/i });

    const pending = share();
    await gate.paused;

    expect(await shares(wishlistId)).toEqual([]);
    // Второй L-12 той же пары ждёт вставку первой транзакции (первичный ключ).
    const second = share();
    expect(await waitForLockWaitOrSettle(ctx.db, second)).toBe('lock-wait');

    gate.release();
    expect((await pending).statusCode).toBe(204);
    expect((await second).statusCode).toBe(204);
    expect(await shares(wishlistId)).toHaveLength(1);
  });

  it('delayQueriesUntil: запрос пула и транзакция L-12 ждут завершения change; после отмены подмены — не ждут', async () => {
    const { wishlistId, share } = await setup();
    let finish!: () => void;
    const undelay = delayQueriesUntil(
      ctx.db,
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    try {
      let settled = 0;
      const count = () => {
        settled += 1;
      };
      const query = shares(wishlistId).then((rows) => {
        count();
        return rows;
      });
      const pending = share().finally(count);
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(settled).toBe(0);

      finish();
      expect(await query).toEqual([]);
      expect((await pending).statusCode).toBe(204);
    } finally {
      finish();
      undelay();
    }

    expect(await shares(wishlistId)).toHaveLength(1);
  });
});
