import type { FeedEntry } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { shareLink } from '../../db/schema/index.js';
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
  type TestWish,
} from '../../test/factories.js';
import {
  addWishes,
  deleteWish,
  excludeWish,
  expectStatus,
  feedRows,
  longAgo,
  requestFeed,
  updateWish,
} from '../../test/feed-requests.js';
import type { TestResponse } from '../../test/http.js';

// F14 T046 · что лента раскрывает. Источник: specs/009-updates-feed/tasks.md T046; spec.md US2
// (сценарии 9 и 13), FR-008, FR-016…FR-018, FR-020, SC-005; contracts/api.md, «Общие правила», «Типы»;
// research.md R-4; AC-11, C13. Состав проверяется по телу ответа, а не по схеме: разбор схемой убрал бы
// лишние поля.
//
// ⚠️ Броней до F6 нет: F6 ДОЛЖНА повторить оба теста с бронью, её отменой и отметкой «подарено» — тот
// же набор ключей (FR-018) и те же ответы W-4, W-5, L-7, L-8 (FR-020, US2.13).
// Данные вымышленные (C14).

const BASE_KEYS = ['id', 'ownerDisplayName', 'time', 'type', 'wishlists'];
const ENTRY_KEYS: Record<FeedEntry['type'], string[]> = {
  wishlist_opened: BASE_KEYS,
  wish_added: [...BASE_KEYS, 'wishCount', 'wishTitles'].sort(),
  wish_updated: [...BASE_KEYS, 'changedFields', 'wishTitle'].sort(),
  wish_removed: [...BASE_KEYS, 'wishTitle'].sort(),
};

const FIELDS = {
  description: 'Твёрдая обложка',
  url: 'https://shop.example.test/atlas',
  price: '4321.00',
  currency: 'RUB',
  store: 'Книжный',
};

describe('F14 T046: состав ответа и ответы владельцу (US2, FR-017, FR-018, FR-020)', () => {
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

  // Вишлисты ребёнка: 1 открыт Б и В и по ссылке, 2 — только В. Все желания — в обоих вишлистах,
  // изменения — от имени ребёнка: по записи каждого вида.
  async function setup() {
    const { family, admin } = await createFamily(ctx);
    const manager = await addMember(ctx, family, { displayName: 'Управляющий Зорин' });
    const r1 = await addMember(ctx, family, { displayName: 'Получатель Борис' });
    const r2 = await addMember(ctx, family, { displayName: 'Получатель Вера' });
    const child = await createChildProfile(ctx, family, manager, 'Маша');
    const { profileId } = child;
    const open = await createWishlist(ctx, { family, profileId, title: 'Книги' });
    const closed = await createWishlist(ctx, { family, profileId, title: 'Закрытый вишлист' });
    const link = await createShareLink(ctx, { family, wishlistId: open.id });
    const wishes = {
      updated: await createWish(ctx, { family, profileId, title: 'Атлас мира', ...FIELDS }),
      removed: await createWish(ctx, { family, profileId, title: 'Глобус', ...FIELDS }),
      added: await createWish(ctx, { family, profileId, title: 'Компас', ...FIELDS }),
    };
    for (const list of [open, closed]) {
      for (const wish of [wishes.updated, wishes.removed]) {
        await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
      }
    }
    // Доступ Б — обычный: с US4 в ленту попадёт и «вам открыли вишлист», его ключи проверятся тоже.
    await shareWishlist(ctx, { family, wishlistId: open.id, profileId: r1.profileId });
    for (const list of [open, closed]) {
      await shareWishlist(ctx, {
        family,
        wishlistId: list.id,
        profileId: r2.profileId,
        createdAt: longAgo(),
      });
    }

    const cookie = await sessionCookie(ctx, manager);
    const as = { profileId };
    await expectStatus(updateWish(ctx, cookie, wishes.updated, { price: '8765.50' }, as), 200);
    await expectStatus(deleteWish(ctx, cookie, wishes.removed.id, as), 204);
    for (const list of [open, closed]) {
      await expectStatus(addWishes(ctx, cookie, list.id, [wishes.added.id], as), 204);
    }

    return {
      family,
      admin,
      manager,
      r1,
      r2,
      child,
      open,
      closed,
      link,
      wishes,
      cookies: [await sessionCookie(ctx, r1), await sessionCookie(ctx, r2)] as const,
    };
  }

  type RawEntry = Record<string, unknown> & { id: string; type: FeedEntry['type'] };

  async function rawFeed(cookie: string) {
    const response = await expectStatus(requestFeed(ctx, cookie), 200);
    return { body: response.body, page: response.json<{ entries: RawEntry[] }>() };
  }

  it('F14 T046 US2.9, FR-018, SC-005, C13: ключи ответа и каждой записи — ровно ключи контракта, лишних нет', async () => {
    const { cookies, open } = await setup();

    const { page } = await rawFeed(cookies[0]);

    expect(Object.keys(page).sort()).toEqual(['asOf', 'entries', 'nextCursor', 'viewedAt']);
    expect(page.entries.map(({ type }) => type)).toEqual(
      expect.arrayContaining(['wish_added', 'wish_updated', 'wish_removed']),
    );
    for (const entry of page.entries) {
      expect(Object.keys(entry).sort(), entry.type).toEqual(ENTRY_KEYS[entry.type]);
      expect(entry.wishlists, entry.type).toEqual([{ id: open.id, title: open.title }]);
    }
  });

  it('F14 T046 US2.9, FR-008, FR-016, FR-017, AC-11, Q-64: в ответе нет других получателей, ссылки, управляющего, неоткрытого вишлиста, идентификаторов желания, владельца и семьи', async () => {
    const s = await setup();
    const [linkRow] = await ctx.db.select().from(shareLink).where(eq(shareLink.id, s.link.id));

    const { body } = await rawFeed(s.cookies[0]);

    // Контроль: записи о вишлисте в ответе есть.
    expect(body).toContain(s.open.id);
    const forbidden: Record<string, string[]> = {
      'другой получатель': [s.r2.profileId, s.r2.userId, s.r2.displayName, s.r2.email],
      'сам получатель': [s.r1.profileId, s.r1.userId, s.r1.email],
      ссылка: [s.link.id, s.link.token, linkRow!.tokenHash],
      управляющий: [s.manager.profileId, s.manager.userId, s.manager.displayName, s.manager.email],
      'неоткрытый вишлист': [s.closed.id, s.closed.title],
      владелец: [s.child.profileId],
      семья: [s.family.id, s.family.name],
      желания: Object.values(s.wishes).map(({ id }) => id),
    };
    for (const [what, values] of Object.entries(forbidden)) {
      // Токен и email в сообщение об ошибке не попадают (C14).
      for (const value of values) expect(body.includes(value), what).toBe(false);
    }
  });

  it('F14 T046 FR-017, R-4: id записи об одном изменении у двух получателей различаются', async () => {
    const { cookies } = await setup();
    const [first, second] = [await rawFeed(cookies[0]), await rawFeed(cookies[1])];

    const idsOf = ({ page }: typeof first) =>
      page.entries.filter(({ type }) => type !== 'wishlist_opened').map(({ id }) => id);

    // У Б — три записи; у В правка и исчезновение объединены по двум вишлистам, «добавлено» — две.
    expect(idsOf(first)).toHaveLength(3);
    expect(idsOf(second)).toHaveLength(4);
    expect(idsOf(first).filter((id) => idsOf(second).includes(id))).toEqual([]);
  });

  // Ответы W-4, L-7, L-8, W-5 владельца: у вишлиста есть получатели и ссылка либо нет никого.
  async function ownerResponses(opened: boolean) {
    const { family, admin: owner } = await createFamily(ctx);
    const recipients = [await addMember(ctx, family), await addMember(ctx, family)];
    const { profileId } = owner;
    const list = await createWishlist(ctx, { family, profileId });
    const createdAt = new Date('2027-02-14T09:30:00.120Z');
    const poolWish = (title: string) =>
      createWish(ctx, { family, profileId, title, ...FIELDS, createdAt });
    const [first, second, added] = [
      await poolWish('Атлас мира'),
      await poolWish('Глобус'),
      await poolWish('Компас'),
    ];
    for (const { id } of [first, second]) {
      await addToWishlist(ctx, { wishlistId: list.id, wishId: id, familyId: family.id });
    }
    if (opened) {
      for (const recipient of recipients) {
        await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });
      }
      await createShareLink(ctx, { family, wishlistId: list.id });
    }
    const cookie = await sessionCookie(ctx, owner);

    const responses = {
      'W-4': normalized(await updateWish(ctx, cookie, first, { price: '20' }), first),
      'W-4 без изменений': normalized(await updateWish(ctx, cookie, second, {}), second),
      'L-7': normalized(await addWishes(ctx, cookie, list.id, [added.id]), added),
      'L-8': normalized(await excludeWish(ctx, cookie, list.id, first.id), first),
      'L-8 повторно': normalized(await excludeWish(ctx, cookie, list.id, first.id), first),
      'W-5': normalized(await deleteWish(ctx, cookie, second.id), second),
      'W-5 повторно': normalized(await deleteWish(ctx, cookie, second.id), second),
    };

    return { responses, rows: (await feedRows(ctx)).length };
  }

  // Статус, заголовки и тело без значений, которые различаются у любых двух запросов: id желания,
  // дата и секунды до конца окна лимита.
  function normalized({ statusCode, headers, body }: TestResponse, wish: TestWish) {
    return {
      statusCode,
      headers: { ...headers, date: undefined, 'x-ratelimit-reset': undefined },
      body: body.replaceAll(wish.id, '<id>'),
    };
  }

  it('F14 T046 US2.13 (без броней), FR-019, FR-020, SC-005: ответы W-4, W-5, L-7, L-8 с получателями и без них одинаковы — статус, заголовки, тело', async () => {
    const alone = await ownerResponses(false);
    expect(alone.rows).toBe(0);
    const opened = await ownerResponses(true);
    // Контроль: с получателями лента записана.
    expect(opened.rows).toBeGreaterThan(0);

    expect(Object.values(alone.responses).map(({ statusCode }) => statusCode)).toEqual([
      200, 200, 204, 204, 404, 204, 404,
    ]);
    expect(opened.responses).toEqual(alone.responses);
  });
});
