import { FEED_PAGE_SIZE } from '@family-wishlist/shared';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { wishlistShare } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createChildProfile,
  createEvent,
  createFamily,
  createFeedEntry,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
} from '../../test/factories.js';
import { send } from '../../test/family-requests.js';
import {
  addWishes,
  closeTo,
  databaseNow,
  DAY_MS,
  expectStatus,
  feedCount,
  feedEntries,
  feedRows,
  HOUR_MS,
  newEntries,
  openFeed,
  openTo,
  updateWish,
  wholeFeed,
} from '../../test/feed-requests.js';

// F14 T068 · «вам открыли вишлист». Источник: specs/009-updates-feed/tasks.md T068; spec.md US4
// (сценарии 1–3), FR-014, FR-022, FR-023, FR-026, FR-040; contracts/api.md, «Типы», «Уточнения»;
// research.md R-2, R-8, R-9; AC-16, AC-7. Доступы открывает L-12; прямая вставка — только там, где
// нужно заданное время. Данные вымышленные (C14).

describe('F14 T068: «вам открыли вишлист» (US4)', () => {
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

  // Вишлист «Книги» участника «Анна», никому не открыт.
  async function setup() {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const recipient = await addMember(ctx, family);
    const list = await createWishlist(ctx, { family, profileId: owner.profileId, title: 'Книги' });

    return {
      family,
      admin,
      owner,
      recipient,
      list,
      ownerCookie: await sessionCookie(ctx, owner),
      cookie: await sessionCookie(ctx, recipient),
    };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  const open = (s: Setup, wishlistId = s.list.id) =>
    expectStatus(openTo(ctx, s.ownerCookie, wishlistId, [s.recipient.profileId]), 204);

  async function openedAt(s: Setup): Promise<Date> {
    const [share] = await ctx.db
      .select({ createdAt: wishlistShare.createdAt })
      .from(wishlistShare)
      .where(
        and(
          eq(wishlistShare.wishlistId, s.list.id),
          eq(wishlistShare.recipientProfileId, s.recipient.profileId),
        ),
      );

    return share!.createdAt;
  }

  it('F14 T068 US4.1, FR-022, R-2, AC-16: L-12 → одна запись: id вишлиста, время открытия, имя владельца, вишлист; строк feed_entry нет', async () => {
    const s = await setup();
    const from = await databaseNow(ctx);

    await open(s);

    const entries = await feedEntries(ctx, s.cookie);
    expect(entries).toEqual([
      {
        id: s.list.id,
        type: 'wishlist_opened',
        time: (await openedAt(s)).toISOString(),
        ownerDisplayName: 'Анна',
        wishlists: [{ id: s.list.id, title: 'Книги' }],
      },
    ]);
    const time = new Date(entries[0]!.time).getTime();
    expect(time).toBeGreaterThanOrEqual(from.getTime());
    expect(time).toBeLessThanOrEqual((await databaseNow(ctx)).getTime());
    expect(await feedRows(ctx)).toEqual([]);
  });

  it('F14 T068 US4.1, FR-023, FR-006, AC-16: L-4 (название, событие) и EV-4 (дата) записей не дают; название вишлиста и имя владельца — текущие, время прежнее', async () => {
    const s = await setup();
    const event = await createEvent(ctx, {
      family: s.family,
      profileId: s.owner.profileId,
      type: 'custom',
      title: 'Новоселье',
      date: '2027-09-01',
      yearly: false,
    });
    await open(s);
    const [entry] = await feedEntries(ctx, s.cookie);
    await openFeed(ctx, s.cookie);

    const as = { cookie: s.ownerCookie };
    await expectStatus(
      send(ctx, 'PUT', `/api/wishlists/${s.list.id}`, { title: 'Подарки', eventId: event.id }, as),
      200,
    );
    await expectStatus(
      send(
        ctx,
        'PUT',
        `/api/events/${event.id}`,
        { type: 'custom', title: 'Праздник', date: '2027-10-01', yearly: false },
        as,
      ),
      200,
    );
    await expectStatus(send(ctx, 'PATCH', '/api/me', { displayName: 'Анна Новая' }, as), 200);

    expect(await feedEntries(ctx, s.cookie)).toEqual([
      {
        ...entry,
        ownerDisplayName: 'Анна Новая',
        wishlists: [{ id: s.list.id, title: 'Подарки' }],
      },
    ]);
    expect(await feedCount(ctx, s.cookie)).toBe(0);
  });

  it('F14 T068 US4.3, FR-022: повторный L-12 → одна запись с прежним временем, просмотренная новой не становится', async () => {
    const s = await setup();
    await open(s);
    const before = await feedEntries(ctx, s.cookie);
    expect(before).toHaveLength(1);
    await openFeed(ctx, s.cookie);

    await open(s);

    expect(await feedEntries(ctx, s.cookie)).toEqual(before);
    expect(await feedCount(ctx, s.cookie)).toBe(0);
  });

  it('F14 T068 US4.2, FR-012, FR-022, AC-7: отзыв → записи нет, счётчик 0; новое открытие → запись с новым временем, новая', async () => {
    const s = await setup();
    await open(s);
    const [before] = await feedEntries(ctx, s.cookie);
    await openFeed(ctx, s.cookie);

    await expectStatus(closeTo(ctx, s.ownerCookie, s.list.id, s.recipient.profileId), 204);
    expect(await feedEntries(ctx, s.cookie)).toEqual([]);
    expect(await feedCount(ctx, s.cookie)).toBe(0);

    await open(s);
    const entries = await feedEntries(ctx, s.cookie);
    expect(entries).toEqual([{ ...before, time: (await openedAt(s)).toISOString() }]);
    expect(new Date(entries[0]!.time).getTime()).toBeGreaterThan(new Date(before!.time).getTime());
    expect(await feedCount(ctx, s.cookie)).toBe(1);
    expect(await newEntries(ctx, s.cookie)).toEqual(entries);
  });

  it('F14 T068 FR-026, FR-012, SC-006, R-9: FD-2 считает открытия и желания вместе; отзыв непросмотренного открытия уменьшает счётчик, просмотр обнуляет', async () => {
    const s = await setup();
    const second = await createWishlist(ctx, { family: s.family, profileId: s.owner.profileId });
    const wish = await createWish(ctx, { family: s.family, profileId: s.owner.profileId });
    await open(s);
    await open(s, second.id);
    await expectStatus(addWishes(ctx, s.ownerCookie, s.list.id, [wish.id]), 204);

    expect(await feedCount(ctx, s.cookie)).toBe(3);
    expect(await newEntries(ctx, s.cookie)).toHaveLength(3);

    await expectStatus(closeTo(ctx, s.ownerCookie, second.id, s.recipient.profileId), 204);
    expect(await feedCount(ctx, s.cookie)).toBe(2);
    expect(await newEntries(ctx, s.cookie)).toHaveLength(2);

    await openFeed(ctx, s.cookie);
    expect(await feedCount(ctx, s.cookie)).toBe(0);
    expect(await newEntries(ctx, s.cookie)).toEqual([]);
  });

  it('F14 T068 FR-040, R-8: порядок общий с желаниями — по времени, при равенстве по id; страницы продолжаются через оба вида без пропусков и повторов', async () => {
    const s = await setup();
    const base = Date.now() - 48 * HOUR_MS;
    const main = await createWishlist(ctx, { family: s.family, profileId: s.owner.profileId });
    const expected: { id: string; type: string; time: number }[] = [];
    const share = async (wishlistId: string, time: number) => {
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId,
        profileId: s.recipient.profileId,
        createdAt: new Date(time),
      });
      expected.push({ id: wishlistId, type: 'wishlist_opened', time });
    };
    await share(main.id, base - HOUR_MS);
    // Пары «открытие и правка» с одним временем; граница страницы проходит внутри пары.
    for (let index = 0; index < FEED_PAGE_SIZE / 2 + 2; index += 1) {
      const time = base + index;
      const list = await createWishlist(ctx, { family: s.family, profileId: s.owner.profileId });
      await share(list.id, time);
      const wish = await createWish(ctx, { family: s.family, profileId: s.owner.profileId });
      await addToWishlist(ctx, {
        wishlistId: main.id,
        wishId: wish.id,
        familyId: s.family.id,
      });
      const { entryId } = await createFeedEntry(ctx, {
        family: s.family,
        wishlistId: main.id,
        wishId: wish.id,
        profileId: s.recipient.profileId,
        occurredAt: new Date(time),
      });
      expected.push({ id: entryId, type: 'wish_updated', time });
    }
    // Самая новая запись одна: номера в парах сдвинуты на один.
    await share(s.list.id, base + HOUR_MS);

    const { entries } = await wholeFeed(ctx, s.cookie);

    expect(
      entries.map(({ id, type, time }) => ({ id, type, time: new Date(time).getTime() })),
    ).toEqual(expected.toSorted((a, b) => b.time - a.time || (a.id < b.id ? 1 : -1)));
    expect(await feedCount(ctx, s.cookie)).toBe(expected.length);
  });

  it('F14 T068 FR-024, FR-041, R-9: открытие 89 дней назад видно и посчитано, 91 день назад — нет', async () => {
    const s = await setup();
    const old = await createWishlist(ctx, { family: s.family, profileId: s.owner.profileId });
    for (const [wishlistId, days] of [
      [s.list.id, 89],
      [old.id, 91],
    ] as const) {
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId,
        profileId: s.recipient.profileId,
        createdAt: new Date(Date.now() - days * DAY_MS),
      });
    }

    expect((await feedEntries(ctx, s.cookie)).map(({ id }) => id)).toEqual([s.list.id]);
    expect(await feedCount(ctx, s.cookie)).toBe(1);
  });

  it('F14 T068 FR-014, FR-017, N-SEC-02: запись и счётчик — только у получателя: у владельца, другого участника, admin и получателя другой семьи их нет; ссылка L-14 записи не даёт', async () => {
    const s = await setup();
    const other = await addMember(ctx, s.family);
    const foreign = await createFamily(ctx);
    const foreignRecipient = await addMember(ctx, foreign.family);
    const foreignList = await createWishlist(ctx, {
      family: foreign.family,
      profileId: foreign.admin.profileId,
    });
    const { profileId } = foreignRecipient;
    await shareWishlist(ctx, { family: foreign.family, wishlistId: foreignList.id, profileId });
    const link = send(ctx, 'POST', `/api/wishlists/${s.list.id}/link`, undefined, {
      cookie: s.ownerCookie,
    });
    expect((await link).statusCode).toBeLessThan(300);

    await open(s);

    const seen = async (cookie: string) => ({
      ids: (await feedEntries(ctx, cookie)).map(({ id }) => id),
      count: await feedCount(ctx, cookie),
    });
    expect(await seen(s.cookie)).toEqual({ ids: [s.list.id], count: 1 });
    expect(await seen(await sessionCookie(ctx, foreignRecipient))).toEqual({
      ids: [foreignList.id],
      count: 1,
    });
    for (const user of [s.owner, other, s.admin, foreign.admin]) {
      expect(await seen(await sessionCookie(ctx, user))).toEqual({ ids: [], count: 0 });
    }
  });

  it('F14 T068 FR-016, D-25, AC-12: открыт вишлист ребёнка → владелец записи — ребёнок; у управляющего записи нет', async () => {
    const s = await setup();
    const child = await createChildProfile(ctx, s.family, s.owner, 'Маша');
    const list = await createWishlist(ctx, { family: s.family, profileId: child.profileId });

    await expectStatus(
      openTo(ctx, s.ownerCookie, list.id, [s.recipient.profileId], { profileId: child.profileId }),
      204,
    );

    expect(await feedEntries(ctx, s.cookie)).toMatchObject([
      { id: list.id, type: 'wishlist_opened', ownerDisplayName: 'Маша' },
    ]);
    expect(await feedEntries(ctx, s.ownerCookie)).toEqual([]);
    expect(await feedCount(ctx, s.ownerCookie)).toBe(0);
  });

  it('F14 T068 FR-011, FR-022: изменение желания после открытия → «изменено» новее открытия, открытие прежнее', async () => {
    const s = await setup();
    const wish = await createWish(ctx, { family: s.family, profileId: s.owner.profileId });
    await addToWishlist(ctx, {
      wishlistId: s.list.id,
      wishId: wish.id,
      familyId: s.family.id,
    });
    await open(s);
    const [opened] = await feedEntries(ctx, s.cookie);

    await expectStatus(updateWish(ctx, s.ownerCookie, wish, { description: 'Твёрдая' }), 200);

    const entries = await feedEntries(ctx, s.cookie);
    expect(entries.map(({ type }) => type)).toEqual(['wish_updated', 'wishlist_opened']);
    expect(entries[1]).toEqual(opened);
  });
});
