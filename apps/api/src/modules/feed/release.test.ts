import { readdir, readFile } from 'node:fs/promises';

import { asc, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { feedMark } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createFamily,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
} from '../../test/factories.js';
import {
  databaseNow,
  DAY_MS,
  excludeWish,
  expectStatus,
  feedCount,
  feedEntries,
  newEntries,
  openTo,
  updateWish,
} from '../../test/feed-requests.js';

// F14 T069 · день выпуска. Источник: specs/009-updates-feed/tasks.md T069; spec.md US4 (сценарии 4, 5),
// FR-024, FR-026, FR-034; research.md R-12; AC-25. Тест выполняет из файла миграции только оператор
// `INSERT INTO feed_mark`: схема не меняется, строки удаляет `resetDb`. Данные вымышленные (C14).

const MIGRATIONS = new URL('../../../drizzle/', import.meta.url);
const INSERT_MARKS = /\binsert\s+into\s+(?:"?public"?\s*\.\s*)?"?feed_mark"?(?![\w"])/i;

// Операторы `INSERT INTO feed_mark` всех миграций. Файл ищется по содержимому: имя может смениться.
async function markStatements(): Promise<string[]> {
  const names = (await readdir(MIGRATIONS)).filter((name) => name.endsWith('.sql'));
  const files = await Promise.all(names.map((name) => readFile(new URL(name, MIGRATIONS), 'utf8')));
  const found = files.filter((text) => INSERT_MARKS.test(text));
  expect(found, 'миграций с INSERT INTO feed_mark').toHaveLength(1);

  return found[0]!
    .split('--> statement-breakpoint')
    .filter((statement) => INSERT_MARKS.test(statement));
}

describe('F14 T069: день выпуска (US4.4, US4.5, R-12)', () => {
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

  // Выпуск: оператор миграции на заполненной БД.
  async function release(): Promise<void> {
    const statements = await markStatements();
    expect(statements, 'операторов INSERT INTO feed_mark').toHaveLength(1);
    await ctx.db.execute(sql.raw(statements[0]!));
  }

  // До выпуска: вишлисты с желанием открыты получателю 10 и 100 дней назад; ещё один не открыт.
  async function beforeRelease() {
    const { family, admin: owner } = await createFamily(ctx);
    const recipient = await addMember(ctx, family);
    const wish = await createWish(ctx, { family, profileId: owner.profileId, title: 'Атлас' });
    const lists = { recent: '', old: '', closed: '' };
    for (const [name, days] of [
      ['recent', 10],
      ['old', 100],
      ['closed', null],
    ] as const) {
      const list = await createWishlist(ctx, { family, profileId: owner.profileId, title: name });
      lists[name] = list.id;
      if (days === null) continue;
      await shareWishlist(ctx, {
        family,
        wishlistId: list.id,
        profileId: recipient.profileId,
        createdAt: new Date(Date.now() - days * DAY_MS),
      });
      await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    }

    return {
      family,
      owner,
      recipient,
      wish,
      lists,
      ownerCookie: await sessionCookie(ctx, owner),
      cookie: await sessionCookie(ctx, recipient),
    };
  }

  it('F14 T069 R-12, FR-024: миграция → отметка «сейчас» у каждого взрослого обеих семей, у детского профиля её нет', async () => {
    const s = await beforeRelease();
    const child = await createChildProfile(ctx, s.family, s.owner);
    const other = await createFamily(ctx);
    const before = (await databaseNow(ctx)).getTime();

    await release();

    const after = (await databaseNow(ctx)).getTime();
    const marks = await ctx.db.select().from(feedMark).orderBy(asc(feedMark.recipientProfileId));
    expect(marks.map((mark) => [mark.recipientProfileId, mark.familyId])).toEqual(
      [
        [s.owner.profileId, s.family.id],
        [s.recipient.profileId, s.family.id],
        [other.admin.profileId, other.family.id],
      ].sort(([a], [b]) => (a! < b! ? -1 : 1)),
    );
    expect(marks.map((mark) => mark.recipientProfileId)).not.toContain(child.profileId);
    for (const { viewedAt } of marks) {
      // `timestamptz(3)` округляет время до миллисекунды.
      expect(viewedAt.getTime()).toBeGreaterThanOrEqual(before);
      expect(viewedAt.getTime()).toBeLessThanOrEqual(after + 1);
    }
  });

  it('F14 T069 US4.4, FR-024, AC-25, Q-97: открытия 10 и 100 дней назад → в ленте только первое, не новое, счётчик 0', async () => {
    const s = await beforeRelease();

    await release();

    expect(await feedEntries(ctx, s.cookie)).toMatchObject([
      { id: s.lists.recent, type: 'wishlist_opened' },
    ]);
    expect(await newEntries(ctx, s.cookie)).toEqual([]);
    expect(await feedCount(ctx, s.cookie)).toBe(0);
  });

  it('F14 T069 US4.5, FR-026, AC-25: после выпуска открыт ещё один вишлист → счётчик 1, новое — только он', async () => {
    const s = await beforeRelease();
    await release();

    await expectStatus(openTo(ctx, s.ownerCookie, s.lists.closed, [s.recipient.profileId]), 204);

    expect(await feedCount(ctx, s.cookie)).toBe(1);
    expect((await newEntries(ctx, s.cookie)).map(({ id }) => id)).toEqual([s.lists.closed]);
  });

  it('F14 T069 R-12, FR-026, Q-86: вступил после выпуска → отметки нет, новые все его записи', async () => {
    const s = await beforeRelease();
    await release();
    const newcomer = await addMember(ctx, s.family);
    const cookie = await sessionCookie(ctx, newcomer);

    await expectStatus(openTo(ctx, s.ownerCookie, s.lists.recent, [newcomer.profileId]), 204);
    await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, { description: 'Твёрдая' }), 200);

    expect((await newEntries(ctx, cookie)).map(({ type }) => type)).toEqual([
      'wish_updated',
      'wishlist_opened',
    ]);
    expect(await feedCount(ctx, cookie)).toBe(2);
  });

  it('F14 T069 FR-034, FR-024, R-12: желание добавлено до выпуска → правка и исчезновение после него дают обычные новые записи', async () => {
    const s = await beforeRelease();
    await release();

    await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, { description: 'Твёрдая' }), 200);
    await expectStatus(excludeWish(ctx, s.ownerCookie, s.lists.recent, s.wish.id), 204);

    expect(await newEntries(ctx, s.cookie)).toMatchObject([
      { type: 'wish_removed', wishTitle: 'Атлас', wishlists: [{ id: s.lists.recent }] },
      { type: 'wish_updated', wishTitle: 'Атлас', changedFields: ['description'] },
    ]);
    expect(await feedCount(ctx, s.cookie)).toBe(2);
  });
});
