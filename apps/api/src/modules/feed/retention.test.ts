import { randomUUID } from 'node:crypto';

import { FEED_PAGE_SIZE } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { recipientOf } from '../../authz/policy.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createFamily,
  createFeedEntry,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestWishlist,
} from '../../test/factories.js';
import { send } from '../../test/family-requests.js';
import {
  DAY_MS,
  feedCount,
  feedPage,
  HOUR_MS,
  longAgo,
  wholeFeed,
} from '../../test/feed-requests.js';
import { decodeCursor } from '../wishes/cursor.js';
import { createFeedRepository } from './repository.js';

// F14 T081 · срок 90 дней при чтении. Источник: specs/009-updates-feed/tasks.md T081; spec.md US6
// (сценарий 3), Edge Cases («ровно 90 дней — в срок хранения»), FR-041, SC-006, SC-008; AC-23;
// research.md R-8, R-9, R-11: `now` — аргумент репозитория. Очистка здесь не запускается: просроченные
// строки есть в БД. Данные вымышленные (C14).

const RETENTION_MS = 90 * DAY_MS;

describe('F14 T081: записи старше 90 дней не показываются (US6)', () => {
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

  async function setup() {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const recipient = await addMember(ctx, family);

    return {
      recipient,
      cookie: await sessionCookie(ctx, recipient),
      scope: recipientOf({ ...recipient, familyId: family.id }),
      async openedList(createdAt: Date): Promise<TestWishlist> {
        const list = await createWishlist(ctx, { family, profileId: owner.profileId });
        await shareWishlist(ctx, {
          family,
          wishlistId: list.id,
          profileId: recipient.profileId,
          createdAt,
        });

        return list;
      },
      // Запись «изменена цена»: по строке на вишлист, у каждой своё время.
      async entry(...rows: [TestWishlist, Date][]): Promise<string> {
        const wish = await createWish(ctx, { family, profileId: owner.profileId });
        const entryId = randomUUID();
        for (const [{ id: wishlistId }, occurredAt] of rows) {
          await addToWishlist(ctx, { wishlistId, wishId: wish.id, familyId: family.id });
          await createFeedEntry(ctx, {
            family,
            wishlistId,
            wishId: wish.id,
            profileId: recipient.profileId,
            entryId,
            occurredAt,
          });
        }

        return entryId;
      },
    };
  }

  const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

  it('F14 T081 US6.3, FR-041, SC-006, SC-008, AC-23: желания и открытия 89 и 91 день назад → видны и посчитаны только 89-дневные; оба вишлиста доступны', async () => {
    const s = await setup();
    const fresh = await s.openedList(daysAgo(89));
    const old = await s.openedList(daysAgo(91));
    const freshEntry = await s.entry([fresh, daysAgo(89)]);
    await s.entry([old, daysAgo(91)]);

    const { entries } = await wholeFeed(ctx, s.cookie);

    expect(entries.map(({ id }) => id).sort()).toEqual([freshEntry, fresh.id].sort());
    expect(await feedCount(ctx, s.cookie)).toBe(2);
    for (const { id } of [fresh, old]) {
      const response = await send(ctx, 'GET', `/api/shared-wishlists/${id}`, undefined, {
        cookie: s.cookie,
      });
      expect(response.statusCode).toBe(200);
    }
  });

  it.each([
    ['ровно 90 дней', 0, true],
    ['90 дней и 1 мс', 1, false],
  ])(
    'F14 T081 FR-041, R-8, R-9, Edge Cases: возраст желания и открытия — %s → в странице и счётчике одно и то же',
    async (_title, extraMs, visible) => {
      const s = await setup();
      const now = new Date();
      const time = new Date(now.getTime() - RETENTION_MS - extraMs);
      const list = await s.openedList(time);
      const entryId = await s.entry([list, time]);
      const feed = createFeedRepository(ctx.db);

      const page = await feed.feedPage(s.scope, undefined, now);

      expect(page.entries.map(({ id }) => id).sort()).toEqual(
        visible ? [entryId, list.id].sort() : [],
      );
      expect(await feed.countNew(s.scope, now)).toBe(visible ? 2 : 0);
    },
  );

  it('F14 T081 FR-041, SC-006, R-8: у объединённой записи строки 91 и 89 дней → срок считается от времени записи: она видна со всеми ссылками и посчитана', async () => {
    const s = await setup();
    const lists = [await s.openedList(longAgo()), await s.openedList(longAgo())] as const;
    const id = await s.entry([lists[0], daysAgo(91)], [lists[1], daysAgo(89)]);

    const { entries } = await feedPage(ctx, s.cookie);

    expect(entries.map((entry) => entry.id)).toEqual([id]);
    expect(entries[0]!.wishlists.map((list) => list.id).sort()).toEqual(
      lists.map((list) => list.id).sort(),
    );
    expect(await feedCount(ctx, s.cookie)).toBe(1);
  });

  it('F14 T081 FR-040, FR-041, R-8: срок действует и на следующей странице; на ней последняя запись — без курсора', async () => {
    const s = await setup();
    const list = await s.openedList(longAgo());
    for (let index = 0; index < FEED_PAGE_SIZE; index += 1) {
      await s.entry([list, new Date(Date.now() - (index + 1) * HOUR_MS)]);
    }
    const last = await s.entry([list, daysAgo(89)]);
    await s.entry([list, daysAgo(91)]);

    const first = await feedPage(ctx, s.cookie);
    expect(decodeCursor(first.nextCursor!)).not.toBeNull();
    const second = await feedPage(ctx, s.cookie, first.nextCursor!);

    expect(second.entries.map(({ id }) => id)).toEqual([last]);
    expect(second.nextCursor).toBeNull();
  });
});
