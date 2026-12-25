import { randomUUID } from 'node:crypto';

import type { FeedResponse } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { feedEntry } from '../../db/schema/index.js';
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
  type TestWish,
} from '../../test/factories.js';
import {
  addWishes,
  expectStatus,
  feedCount,
  feedEntries,
  feedPage,
  HOUR_MS,
  longAgo,
  updateWish,
} from '../../test/feed-requests.js';

// F14 T080 · страницы ленты. Источник: specs/009-updates-feed/tasks.md T080; spec.md US6 (сценарии 1,
// 2), FR-040, SC-008; N-PERF-04; AC-9; research.md R-8; contracts/api.md, «Уточнения». Записи с
// заданным временем создаёт фабрика, изменения между страницами — роуты продукта. Данные вымышленные
// (C14).

const TOTAL = 120;
const MINUTE_MS = 60_000;

type Entry = { id: string; wish: TestWish };

describe('F14 T080: страницы ленты (US6)', () => {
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

  // 120 записей «изменена цена», новые первыми; `timeAt` — время записи с номером. Каждая третья — о
  // двух вишлистах: страница считает записи, а не строки.
  async function setup(timeAt: (index: number) => Date) {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const recipient = await addMember(ctx, family);
    const lists = [
      await createWishlist(ctx, { family, profileId: owner.profileId }),
      await createWishlist(ctx, { family, profileId: owner.profileId }),
    ];
    for (const { id } of lists) {
      await shareWishlist(ctx, {
        family,
        wishlistId: id,
        profileId: recipient.profileId,
        createdAt: longAgo(),
      });
    }
    const entries: Entry[] = [];
    for (let index = 0; index < TOTAL; index += 1) {
      const wish = await createWish(ctx, { family, profileId: owner.profileId });
      const entryId = randomUUID();
      for (const { id: wishlistId } of index % 3 === 0 ? lists : lists.slice(0, 1)) {
        await addToWishlist(ctx, { wishlistId, wishId: wish.id, familyId: family.id });
        await createFeedEntry(ctx, {
          family,
          wishlistId,
          wishId: wish.id,
          profileId: recipient.profileId,
          entryId,
          occurredAt: timeAt(index),
        });
      }
      entries.push({ id: entryId, wish });
    }

    return {
      entries,
      ids: entries.map(({ id }) => id),
      list: lists[0]!,
      newWish: await createWish(ctx, { family, profileId: owner.profileId }),
      ownerCookie: await sessionCookie(ctx, owner),
      cookie: await sessionCookie(ctx, recipient),
    };
  }

  // Время — по минуте назад на запись; первая — 2 часа назад.
  const minutesApart = () => {
    const base = Date.now() - 2 * HOUR_MS;
    return (index: number) => new Date(base - index * MINUTE_MS);
  };

  const idsOf = ({ entries }: FeedResponse) => entries.map(({ id }) => id);

  // Страницы после `page` до последней.
  async function pagesAfter(cookie: string, page: FeedResponse): Promise<string[][]> {
    const pages: string[][] = [];
    for (let cursor = page.nextCursor; cursor !== null;) {
      const next = await feedPage(ctx, cookie, cursor);
      pages.push(idsOf(next));
      cursor = next.nextCursor;
    }

    return pages;
  }

  it('F14 T080 US6.1, FR-040, SC-008, N-PERF-04, AC-9: 120 записей → 50, 50 и 20, каждая один раз, новые первыми; последняя страница — без курсора', async () => {
    const s = await setup(minutesApart());

    const first = await feedPage(ctx, s.cookie);
    const pages = [idsOf(first), ...(await pagesAfter(s.cookie, first))];

    expect(pages.map(({ length }) => length)).toEqual([50, 50, 20]);
    expect(pages.flat()).toEqual(s.ids);
    expect(await feedCount(ctx, s.cookie)).toBe(TOTAL);
  });

  it('F14 T080 FR-040, SC-008, contracts «Уточнения»: у всех записей одно время → порядок по id по убыванию, 50, 50 и 20 без пропусков и повторов', async () => {
    const same = new Date(Date.now() - 2 * HOUR_MS);
    const s = await setup(() => same);

    const first = await feedPage(ctx, s.cookie);
    const pages = [idsOf(first), ...(await pagesAfter(s.cookie, first))];

    expect(pages.map(({ length }) => length)).toEqual([50, 50, 20]);
    expect(pages.flat()).toEqual(s.ids.toSorted().toReversed());
  });

  it('F14 T080 US6.2, FR-040: между страницами появилась новая запись → следующие страницы продолжают с места, остальные записи без пропусков и повторов', async () => {
    const s = await setup(minutesApart());
    const first = await feedPage(ctx, s.cookie);

    await expectStatus(addWishes(ctx, s.ownerCookie, s.list.id, [s.newWish.id]), 204);

    expect(await pagesAfter(s.cookie, first)).toEqual([s.ids.slice(50, 100), s.ids.slice(100)]);
    const [newest, next] = await feedEntries(ctx, s.cookie);
    expect(newest).toMatchObject({ type: 'wish_added' });
    expect(next!.id).toBe(s.ids[0]);
  });

  it.each([
    ['со второй страницы', 70],
    ['показанная последней на первой', 49],
  ])(
    'F14 T080 US6.2, FR-040, R-8: между страницами дополнена запись, %s → на следующих её нет, остальные без пропусков и повторов; в новой ленте она первая',
    async (_title, index) => {
      const s = await setup(minutesApart());
      const first = await feedPage(ctx, s.cookie);
      const { id, wish } = s.entries[index]!;

      await expectStatus(updateWish(ctx, s.ownerCookie, wish, { description: 'Твёрдая' }), 200);

      const rest = s.ids.slice(50).filter((other) => other !== id);
      expect((await pagesAfter(s.cookie, first)).flat()).toEqual(rest);
      expect((await feedEntries(ctx, s.cookie))[0]).toMatchObject({
        id,
        changedFields: ['description', 'price'],
      });
    },
  );

  it.each([
    ['со второй страницы', 70],
    ['показанная последней на первой', 49],
  ])(
    'F14 T080 FR-040, R-8: между страницами удалена запись, %s → на следующих её нет, остальные без пропусков и повторов',
    async (_title, index) => {
      const s = await setup(minutesApart());
      const first = await feedPage(ctx, s.cookie);
      const { id } = s.entries[index]!;

      await ctx.db.delete(feedEntry).where(eq(feedEntry.entryId, id));

      const rest = s.ids.slice(50).filter((other) => other !== id);
      expect((await pagesAfter(s.cookie, first)).flat()).toEqual(rest);
    },
  );
});
