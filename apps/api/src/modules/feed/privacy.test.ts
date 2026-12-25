import type { FeedEntry } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, afterEach, vi } from 'vitest';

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
  createFeedEntry,
  createReservation,
  setFeedMark,
} from '../../test/factories.js';
import {
  addWishes,
  deleteWish,
  excludeWish,
  expectStatus,
  feedRows,
  longAgo,
  requestCount,
  requestFeed,
  updateWish,
  databaseNow,
} from '../../test/feed-requests.js';
import {
  cancelGuestReservation,
  guestReserve,
  newReservationToken,
} from '../../test/guest-reservation-requests.js';
import type { TestResponse } from '../../test/http.js';
import { comparable, reservationKeys, type Reserver, RESERVERS } from '../../test/owner-privacy.js';
import {
  cancelReservation,
  expectNoContent,
  reservationRows,
  reserve,
} from '../../test/reservation-requests.js';
import {
  ARCHIVE_DAY,
  createDatedList,
  dayStart,
  giftState,
  LONG_AGO,
  rowBytes,
  setDay,
  SHARED_ARCHIVE_URL,
  statusOf,
} from '../../test/archive.js';
import { send } from '../../test/family-requests.js';

// F14 T046 · что лента раскрывает. Источник: specs/009-updates-feed/tasks.md T046; spec.md US2
// (сценарии 9 и 13), FR-008, FR-016…FR-018, FR-020, SC-005; contracts/api.md, «Общие правила», «Типы»;
// research.md R-4; AC-11, C13. Состав проверяется по телу ответа, а не по схеме: разбор схемой убрал бы
// лишние поля.
//
// Повтор с бронью и её отменой (FR-018, FR-020, US2.13; F6 FR-015) — блок «F6» в конце файла. Отметку
// «подарено» проверит F9: до неё данных «подарено» нет.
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

// F6 T095 · лента и брони. Источник: specs/010-reservations/spec.md FR-015, AC-16; research.md R-17;
// specs/009-updates-feed/spec.md US2.13, FR-018, FR-020, AC-11; D-10, C13. Брони и отмены — через
// RS-1, RS-3, G-3, G-5.
describe('F6 T095: лента не зависит от броней (FR-015, D-10, C13)', () => {
  const GUEST_NAME = 'Тётя Зоя';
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

  // Одинаковые данные при каждом вызове: различаются идентификаторы и время. Второй admin видит имена
  // дарящих в SH-3 — в ленте их быть не должно и у него.
  async function createWorld() {
    await resetDb(ctx.db);
    const { family, admin } = await createFamily(ctx, { admin: { displayName: 'Галина' } });
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const giver = await addMember(ctx, family, { displayName: 'Борис' });
    const other = await addMember(ctx, family, { displayName: 'Вера' });
    const { profileId } = owner;
    const list = await createWishlist(ctx, { family, profileId, title: 'Книги' });
    const poolWish = (title: string) => createWish(ctx, { family, profileId, title, ...FIELDS });
    const reserved = await poolWish('Атлас мира');
    const free = await poolWish('Глобус');
    for (const { id } of [reserved, free]) {
      await addToWishlist(ctx, { wishlistId: list.id, wishId: id, familyId: family.id });
    }
    for (const recipient of [admin, giver, other]) {
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });
    }
    const link = await createShareLink(ctx, { family, wishlistId: list.id });

    return {
      owner,
      giver,
      list,
      reserved,
      free,
      link,
      cookie: await sessionCookie(ctx, owner),
      giverCookie: await sessionCookie(ctx, giver),
      readers: {
        admin: await sessionCookie(ctx, admin),
        дарящий: await sessionCookie(ctx, giver),
        'другой получатель': await sessionCookie(ctx, other),
        владелец: await sessionCookie(ctx, owner),
      },
      names: { [reserved.id]: 'желание 1', [free.id]: 'желание 2', [list.id]: 'вишлист' },
    };
  }

  type World = Awaited<ReturnType<typeof createWorld>>;

  // Бронь `reserved`; возвращает её отмену.
  async function book(w: World, reserver: Reserver): Promise<() => Promise<void>> {
    const token = newReservationToken();
    if (reserver === 'member') {
      expectNoContent(await reserve(ctx, w.reserved.id, { cookie: w.giverCookie }));
    } else {
      expectNoContent(
        await guestReserve(
          ctx,
          { wishId: w.reserved.id, guestName: GUEST_NAME, reservationToken: token },
          { token: w.link.token },
        ),
      );
    }
    const rows = await reservationRows(ctx);
    expect(rows.map(({ wishId }) => wishId)).toEqual([w.reserved.id]);

    return async () => {
      expectNoContent(
        reserver === 'member'
          ? await cancelReservation(ctx, rows[0]!.id, { cookie: w.giverCookie })
          : await cancelGuestReservation(ctx, { token }),
      );
      expect(await reservationRows(ctx)).toEqual([]);
    };
  }

  // FD-1 и FD-2 всех читателей.
  async function feeds(w: World) {
    const seen: Record<string, TestResponse[]> = {};
    for (const [who, cookie] of Object.entries(w.readers)) {
      seen[who] = [
        await expectStatus(requestFeed(ctx, cookie), 200),
        await expectStatus(requestCount(ctx, cookie), 200),
      ];
    }

    return seen;
  }

  function comparableFeeds(seen: Record<string, TestResponse[]>, names: Record<string, string>) {
    return Object.fromEntries(
      Object.entries(seen).map(([who, all]) => [who, all.map((one) => comparable(one, names))]),
    );
  }

  // Правка, исключение, возврат и удаление: каждое действие — над забронированным и свободным желанием.
  async function ownerActs(w: World) {
    const responses = [];
    for (const wish of [w.reserved, w.free]) {
      for (const [run, status] of [
        [() => updateWish(ctx, w.cookie, wish, { price: '8765.50' }), 200],
        [() => excludeWish(ctx, w.cookie, w.list.id, wish.id), 204],
        [() => addWishes(ctx, w.cookie, w.list.id, [wish.id]), 204],
        [() => deleteWish(ctx, w.cookie, wish.id), 204],
      ] as const) {
        responses.push(comparable(await expectStatus(run(), status), w.names));
      }
    }

    return responses;
  }

  it.each(RESERVERS)(
    'F6 T095 FR-015, F14 FR-018, AC-11: бронирует %s — бронь и отмена не создают и не меняют записей ленты; FD-1 и FD-2 всех читателей прежние',
    async (_by, reserver) => {
      const w = await createWorld();
      // Запись о желании в ленте уже есть.
      await expectStatus(updateWish(ctx, w.cookie, w.reserved, { price: '20' }), 200);
      const rows = await feedRows(ctx);
      expect(rows).toHaveLength(3);
      const before = comparableFeeds(await feeds(w), w.names);

      const cancel = await book(w, reserver);
      expect(await feedRows(ctx)).toEqual(rows);
      expect(comparableFeeds(await feeds(w), w.names)).toEqual(before);

      await cancel();
      expect(await feedRows(ctx)).toEqual(rows);
      expect(comparableFeeds(await feeds(w), w.names)).toEqual(before);
    },
  );

  it.each(
    RESERVERS.flatMap(([by, reserver]) => [
      [by, 'бронь есть', reserver, false] as const,
      [by, 'бронь отменена', reserver, true] as const,
    ]),
  )(
    'F6 T095 FR-015, F14 US2.13, FR-020: бронировал %s, %s — ответы W-4, L-8, L-7, W-5 и лента всех читателей те же, что без брони; данных брони нет',
    async (_by, _state, reserver, cancelled) => {
      const plain = await createWorld();
      const plainResponses = await ownerActs(plain);
      const plainFeeds = comparableFeeds(await feeds(plain), plain.names);

      const w = await createWorld();
      const cancel = await book(w, reserver);
      const reservationId = (await reservationRows(ctx))[0]!.id;
      if (cancelled) await cancel();
      const responses = await ownerActs(w);
      const seen = await feeds(w);

      // Контроль: записи о забронированном желании в ленте есть.
      expect(seen['дарящий']![0]!.body).toContain(w.reserved.title);
      expect(responses).toEqual(plainResponses);
      expect(comparableFeeds(seen, w.names)).toEqual(plainFeeds);
      for (const [who, all] of Object.entries(seen)) {
        for (const response of all) {
          expect(reservationKeys(response), who).toEqual([]);
          for (const secret of [reservationId, GUEST_NAME, w.giver.displayName]) {
            expect(response.body.includes(secret), who).toBe(false);
          }
        }
      }
    },
  );
});

// F9 T048. Источник: specs/011-gift-history/tasks.md T048; spec.md US6.1, US6.2, FR-038, FR-039;
// research.md R-12; AC-10, D-10, D-29, SC-007. День теста сдвинут подменой `Date`, лента живёт по часам
// БД: время записей и доступа берётся до сдвига.
describe('F9 T048: архив и «Не подарил(а)» новостей не создают (US6, FR-038, FR-039)', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Накануне архива: в ленте Бориса и Веры — «изменено» о желании, подаренном Борисом; у Бориса есть
  // отметка просмотра.
  async function setup() {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family, { displayName: 'Анна' });
    const giver = await addMember(ctx, family, { displayName: 'Борис' });
    const other = await addMember(ctx, family, { displayName: 'Вера' });
    const wish = await createWish(ctx, { family, profileId: owner.profileId, title: 'Атлас' });
    const { list } = await createDatedList(ctx, {
      family,
      profileId: owner.profileId,
      wishes: [wish],
      recipients: [giver, other],
      openedAt: longAgo(),
    });
    const changedAt = new Date((await databaseNow(ctx)).getTime() - 60_000);
    for (const { profileId } of [giver, other]) {
      await createFeedEntry(ctx, {
        family,
        wishlistId: list.id,
        wishId: wish.id,
        profileId,
        createdAt: changedAt,
      });
    }
    await setFeedMark(ctx, {
      family,
      profileId: giver.profileId,
      viewedAt: new Date(changedAt.getTime() - 60_000),
    });
    const row = await createReservation(ctx, {
      wish,
      reserver: giver,
      createdAt: dayStart(LONG_AGO),
    });
    setDay(ARCHIVE_DAY);

    return {
      wish,
      list,
      row,
      ownerCookie: await sessionCookie(ctx, owner),
      giverCookie: await sessionCookie(ctx, giver),
      otherCookie: await sessionCookie(ctx, other),
    };
  }

  const bytes = async () => [await rowBytes(ctx, 'feed_entry'), await rowBytes(ctx, 'feed_mark')];

  // Чтения архива: ответ 200, с архивным вишлистом.
  async function read(cookie: string, urls: string[], listId?: string): Promise<void> {
    for (const url of urls) {
      const response = await send(ctx, 'GET', url, undefined, { cookie });
      expect(response.statusCode, `${url}: ${response.body}`).toBe(200);
      if (listId !== undefined) expect(response.body, url).toContain(listId);
    }
  }

  it('F9 T048 US6.1, US6.2, AC-10, FR-038, FR-039, D-10, SC-007: переход, чтение L-17, SH-2, SH-3 и «Не подарил(а)» — строки ленты и отметки побайтно прежние, число новых у получателей прежнее', async () => {
    const s = await setup();
    const before = await bytes();
    expect(before[0]).toHaveLength(2);

    await read(s.ownerCookie, ['/api/wishlists/archive'], s.list.id);
    expect(await statusOf(ctx, s.list.id)).toBe('archived');
    expect(await giftState(ctx, s.wish.id)).toBe('gifted');
    expect(await bytes(), 'после перехода').toEqual(before);

    const url = `/api/shared-wishlists/${s.list.id}`;
    await read(s.giverCookie, [url, `${url}/reservations`]);
    expect(await bytes(), 'после чтения').toEqual(before);

    expectNoContent(await cancelReservation(ctx, s.row.id, { cookie: s.giverCookie }));
    expect(await giftState(ctx, s.wish.id)).toBe('none');
    expect(await bytes(), 'после снятия').toEqual(before);
    for (const cookie of [s.giverCookie, s.otherCookie]) {
      expect((await requestCount(ctx, cookie)).json<unknown>()).toEqual({ count: 1 });
    }
  });

  it('F9 T048 AC-10, FR-038, FR-039: чтение архива «Открытые мне» (SH-4) — строки ленты и отметки побайтно прежние', async () => {
    const s = await setup();
    const before = await bytes();

    await read(s.giverCookie, [SHARED_ARCHIVE_URL], s.list.id);

    expect(await bytes()).toEqual(before);
  });

  it('F9 T048 US6.2, FR-038, D-29: прежняя запись остаётся, ссылка ведёт на архивный вишлист: SH-2 → 200, archived: true', async () => {
    const s = await setup();
    await read(s.ownerCookie, ['/api/events']);

    const feed = await requestFeed(ctx, s.otherCookie);
    const [entry, ...rest] = feed.json<{ entries: FeedEntry[] }>().entries;
    expect(rest).toEqual([]);
    expect(entry?.wishlists.map(({ id }) => id)).toEqual([s.list.id]);

    const page = await send(
      ctx,
      'GET',
      `/api/shared-wishlists/${entry!.wishlists[0]!.id}`,
      undefined,
      { cookie: s.otherCookie },
    );
    expect(page.statusCode).toBe(200);
    expect(page.json<{ wishlist: { archived: boolean } }>().wishlist.archived).toBe(true);
  });
});
