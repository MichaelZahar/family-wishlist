import type { FeedEntry } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  ageFeed,
  createFamily,
  createFeedEntry,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import {
  addWishes,
  deleteWish,
  excludeWish,
  expectStatus,
  feedCount,
  feedEntries,
  HOUR_MS,
  longAgo,
  newEntries,
  openFeed,
  openTo,
  requestFeed,
  updateWish,
} from '../../test/feed-requests.js';

// F14 T074 · объединение записей через роуты продукта. Источник: specs/009-updates-feed/tasks.md T074;
// spec.md US5 (сценарии 1–12), Edge Cases, FR-029, FR-031…FR-039, SC-007; AC-17…AC-22, AC-24;
// research.md R-4, R-8. «Прошло N часов» — `ageFeed`: время ленты, доступов и отметок сдвигается в
// прошлое. Границу ровно 24 часа проверяет `merge.test.ts` временем в аргументе. «Давно в вишлисте» —
// строка состава без «добавлено». Данные вымышленные (C14).

// Валюта без цены недопустима (F2): правка цены меняет одно поле, если обе уже заданы.
const PRICED = { price: '5.00', currency: 'RUB' } as const;

type Setup = {
  family: TestFamily;
  owner: TestUser;
  recipient: TestUser;
  ownerCookie: string;
  cookie: string;
};

describe('F14 T074: объединение записей (US5)', () => {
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

  async function setup(): Promise<Setup> {
    const { family } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const recipient = await addMember(ctx, family);

    return {
      family,
      owner,
      recipient,
      ownerCookie: await sessionCookie(ctx, owner),
      cookie: await sessionCookie(ctx, recipient),
    };
  }

  const closedList = (s: Setup, title: string) =>
    createWishlist(ctx, { family: s.family, profileId: s.owner.profileId, title });

  // Вишлист, давно открытый Б: «вам открыли вишлист» старше срока ленты.
  async function openedList(s: Setup, title: string): Promise<TestWishlist> {
    const list = await closedList(s, title);
    await shareWishlist(ctx, {
      family: s.family,
      wishlistId: list.id,
      profileId: s.recipient.profileId,
      createdAt: longAgo(),
    });

    return list;
  }

  // Желание пула, давно добавленное в `lists`.
  async function wishIn(s: Setup, title: string, ...lists: TestWishlist[]): Promise<TestWish> {
    const wish = await createWish(ctx, {
      family: s.family,
      profileId: s.owner.profileId,
      title,
      ...PRICED,
    });
    for (const { id } of lists) {
      await addToWishlist(ctx, { wishlistId: id, wishId: wish.id, familyId: s.family.id });
    }

    return wish;
  }

  const hoursPass = (hours: number) => ageFeed(ctx, hours * HOUR_MS, { marks: true });

  const add = (s: Setup, list: TestWishlist, ...wishes: TestWish[]) =>
    expectStatus(
      addWishes(
        ctx,
        s.ownerCookie,
        list.id,
        wishes.map(({ id }) => id),
      ),
      204,
    );
  // W-4 заменяет поля целиком: `changes` перечисляет и ранее изменённые.
  const edit = (s: Setup, wish: TestWish, changes: Parameters<typeof updateWish>[3]) =>
    expectStatus(updateWish(ctx, s.ownerCookie, wish, changes), 200);
  const exclude = (s: Setup, list: TestWishlist, wish: TestWish) =>
    expectStatus(excludeWish(ctx, s.ownerCookie, list.id, wish.id), 204);
  const remove = (s: Setup, wish: TestWish) =>
    expectStatus(deleteWish(ctx, s.ownerCookie, wish.id), 204);

  // Записи о желаниях: без «вам открыли вишлист».
  const wishEntries = async (s: Setup): Promise<FeedEntry[]> =>
    (await feedEntries(ctx, s.cookie)).filter(({ type }) => type !== 'wishlist_opened');

  const links = (...lists: TestWishlist[]) =>
    expect.toSatisfy(
      (wishlists: { id: string }[]) =>
        JSON.stringify(wishlists.map(({ id }) => id).sort()) ===
        JSON.stringify(lists.map(({ id }) => id).sort()),
      `ссылки: ${lists.map(({ title }) => title).join(', ')}`,
    ) as FeedEntry['wishlists'];

  // Время записи после `hoursPass(hours)`.
  const shifted = (time: string, hours: number) =>
    new Date(new Date(time).getTime() - hours * HOUR_MS).toISOString();

  // FD-2 равен ожидаемому и числу новых записей FD-1 (SC-006).
  async function expectCount(s: Setup, expected: number): Promise<void> {
    expect(await feedCount(ctx, s.cookie), 'FD-2').toBe(expected);
    expect(await newEntries(ctx, s.cookie), 'новые записи FD-1').toHaveLength(expected);
  }

  describe('правки за 24 часа (FR-031)', () => {
    it('F14 T074 US5.1, FR-031, AC-17: цена, через 10 часов ссылка, через 25 часов после первой название → «цена, ссылка» со временем второй правки и отдельная «название»', async () => {
      const s = await setup();
      const list = await openedList(s, 'Книги');
      const wish = await wishIn(s, 'Атлас', list);

      await edit(s, wish, { price: '10' });
      const [first] = await wishEntries(s);
      await hoursPass(10);
      const second = { price: '10', url: 'https://shop.example.test/atlas' };
      await edit(s, wish, second);
      const [merged] = await wishEntries(s);
      expect(new Date(merged!.time).getTime()).toBeGreaterThan(
        new Date(shifted(first!.time, 10)).getTime(),
      );
      await hoursPass(15);
      await edit(s, wish, { ...second, title: 'Глобус' });

      expect(await wishEntries(s)).toMatchObject([
        { type: 'wish_updated', wishTitle: 'Глобус', changedFields: ['title'] },
        {
          type: 'wish_updated',
          id: first!.id,
          changedFields: ['url', 'price'],
          time: shifted(merged!.time, 15),
        },
      ]);
      await expectCount(s, 2);
    });

    it('F14 T074 US5.2, FR-029, FR-031, AC-17: Б открыл ленту между правками → дополненная запись снова новая, счётчик 1', async () => {
      const s = await setup();
      const list = await openedList(s, 'Книги');
      const wish = await wishIn(s, 'Атлас', list);
      await edit(s, wish, { price: '10' });
      await openFeed(ctx, s.cookie);
      await expectCount(s, 0);

      await hoursPass(10);
      await edit(s, wish, { price: '10', url: 'https://shop.example.test/atlas' });

      await expectCount(s, 1);
      expect(await newEntries(ctx, s.cookie)).toMatchObject([{ changedFields: ['url', 'price'] }]);
      expect(await wishEntries(s)).toHaveLength(1);
    });

    it('F14 T074 Edge Cases, FR-031, SC-007: поле изменено и возвращено, пять правок за 24 часа → одна запись, поле названо', async () => {
      const s = await setup();
      const list = await openedList(s, 'Книги');
      const wish = await wishIn(s, 'Атлас', list);

      for (const description of ['Твёрдая', null, 'Мягкая', 'Твёрдая', null]) {
        await edit(s, wish, { description });
        await hoursPass(4);
      }

      expect(await wishEntries(s)).toMatchObject([
        { type: 'wish_updated', changedFields: ['description'] },
      ]);
      await expectCount(s, 1);
    });
  });

  describe('«добавлено» моложе 24 часов (FR-032, FR-033)', () => {
    it('F14 T074 US5.3, FR-032, AC-18: Б видел «добавлено», через час правка цены → «добавлено» прежнее и не новое, записи о правке нет', async () => {
      const s = await setup();
      const list = await openedList(s, 'Книги');
      const wish = await wishIn(s, 'Атлас');
      await add(s, list, wish);
      await openFeed(ctx, s.cookie);
      await hoursPass(1);
      const before = await wishEntries(s);
      expect(before).toMatchObject([{ type: 'wish_added', wishTitles: ['Атлас'] }]);

      await edit(s, wish, { price: '10' });

      expect(await wishEntries(s)).toEqual(before);
      await expectCount(s, 0);
    });

    it('F14 T074 US5.4, FR-033, AC-18: правка через час, исключение через 2 часа после добавления → записей о желании нет', async () => {
      const s = await setup();
      const list = await openedList(s, 'Книги');
      const wish = await wishIn(s, 'Атлас');
      await add(s, list, wish);
      await hoursPass(1);
      await edit(s, wish, { price: '10' });
      await hoursPass(1);

      await exclude(s, list, wish);

      expect(await wishEntries(s)).toEqual([]);
      await expectCount(s, 0);
    });

    it('F14 T074 FR-032, FR-034: через 25 часов после добавления правка и исчезновение → обычные записи, «добавлено» остаётся', async () => {
      const s = await setup();
      const list = await openedList(s, 'Книги');
      const wish = await wishIn(s, 'Атлас');
      await add(s, list, wish);
      await hoursPass(25);

      await edit(s, wish, { price: '10' });
      await exclude(s, list, wish);

      expect((await wishEntries(s)).map(({ type }) => type)).toEqual([
        'wish_removed',
        'wish_updated',
        'wish_added',
      ]);
    });
  });

  describe('желания одного действия (FR-035, FR-036)', () => {
    // 12 желаний «Желание 01»…«Желание 12» одним L-7. Порядок вишлиста — порядок пула: новые первыми.
    async function twelve(s: Setup, list: TestWishlist): Promise<TestWish[]> {
      const wishes: TestWish[] = [];
      for (let index = 1; index <= 12; index += 1) {
        wishes.push(
          await createWish(ctx, {
            family: s.family,
            profileId: s.owner.profileId,
            title: `Желание ${String(index).padStart(2, '0')}`,
            ...PRICED,
            createdAt: new Date(Date.now() - index * HOUR_MS),
          }),
        );
      }
      // Порядок в теле запроса обратный порядку вишлиста.
      await add(s, list, ...wishes.toReversed());

      return wishes;
    }

    it('F14 T074 US5.5, FR-029, FR-035, AC-19, SC-007: 12 желаний одним действием → одна запись, первые три названия, ссылка; счётчик 1', async () => {
      const s = await setup();
      const list = await openedList(s, 'Книги');

      await twelve(s, list);

      expect(await wishEntries(s)).toMatchObject([
        {
          type: 'wish_added',
          wishCount: 12,
          wishTitles: ['Желание 01', 'Желание 02', 'Желание 03'],
          wishlists: [{ id: list.id, title: 'Книги' }],
        },
      ]);
      await expectCount(s, 1);
    });

    it('F14 T074 US5.6, FR-036, AC-19: через час исключено одно, через двое суток другое → «добавлено 11», число больше не меняется; о втором — отдельная запись', async () => {
      const s = await setup();
      const list = await openedList(s, 'Книги');
      const wishes = await twelve(s, list);
      await hoursPass(1);

      await exclude(s, list, wishes[0]!);
      const added = {
        type: 'wish_added',
        wishCount: 11,
        wishTitles: ['Желание 02', 'Желание 03', 'Желание 04'],
      };
      expect(await wishEntries(s)).toMatchObject([added]);

      await hoursPass(47);
      await exclude(s, list, wishes[1]!);

      expect(await wishEntries(s)).toMatchObject([
        { type: 'wish_removed', wishTitle: 'Желание 02' },
        added,
      ]);
    });

    it('F14 T074 Edge Cases, FR-032, FR-036: правка одного из 12 в первые 24 часа → запись и счётчик прежние', async () => {
      const s = await setup();
      const list = await openedList(s, 'Книги');
      const wishes = await twelve(s, list);
      await openFeed(ctx, s.cookie);
      await hoursPass(1);
      const before = await wishEntries(s);

      await edit(s, wishes[6]!, { price: '10' });

      expect(await wishEntries(s)).toEqual(before);
      await expectCount(s, 0);
    });

    it('F14 T074 Edge Cases, FR-036: все желания одного добавления исчезли за 24 часа (L-8 и W-5) → записи нет, счётчик 0', async () => {
      const s = await setup();
      const list = await openedList(s, 'Книги');
      const wishes = [await wishIn(s, 'Атлас'), await wishIn(s, 'Глобус')] as const;
      await add(s, list, ...wishes);
      await expectCount(s, 1);
      await hoursPass(1);

      await exclude(s, list, wishes[0]);
      await remove(s, wishes[1]);

      expect(await wishEntries(s)).toEqual([]);
      await expectCount(s, 0);
    });

    it('F14 T074 FR-035: два действия подряд → две записи, у каждой своё число', async () => {
      const s = await setup();
      const list = await openedList(s, 'Книги');
      const wishes = [
        await wishIn(s, 'Атлас'),
        await wishIn(s, 'Глобус'),
        await wishIn(s, 'Компас'),
      ] as const;

      await add(s, list, wishes[0]);
      await add(s, list, wishes[1], wishes[2]);

      expect(
        (await wishEntries(s)).map((entry) => (entry.type === 'wish_added' ? entry.wishCount : 0)),
      ).toEqual([2, 1]);
      await expectCount(s, 2);
    });

    it('F14 T074 FR-035, R-8: wishTitles — первые три по position, а не по порядку строк', async () => {
      const s = await setup();
      const list = await openedList(s, 'Книги');
      const entry = { entryId: undefined as string | undefined };
      // Порядок вставки не совпадает с position ни в прямом, ни в обратном виде.
      for (const position of [4, 1, 5, 3, 2]) {
        const wish = await wishIn(s, `Место ${position}`, list);
        const row = await createFeedEntry(ctx, {
          family: s.family,
          wishlistId: list.id,
          wishId: wish.id,
          profileId: s.recipient.profileId,
          type: 'wish_added',
          position,
          createdAt: new Date(Date.now() - HOUR_MS),
          ...(entry.entryId === undefined ? {} : { entryId: entry.entryId }),
        });
        entry.entryId = row.entryId;
      }

      expect(await wishEntries(s)).toMatchObject([
        { wishCount: 5, wishTitles: ['Место 1', 'Место 2', 'Место 3'] },
      ]);
    });
  });

  describe('несколько вишлистов (FR-037, FR-038)', () => {
    it('F14 T074 US5.7, FR-037, FR-017, AC-20, SC-007: желание в трёх вишлистах, два открыты Б; правка, затем W-5 → по одной записи с двумя ссылками, о третьем ничего', async () => {
      const s = await setup();
      const lists = [await openedList(s, 'Книги'), await openedList(s, 'Игры')] as const;
      const hidden = await closedList(s, 'Секретный');
      const wish = await wishIn(s, 'Атлас', ...lists, hidden);

      await edit(s, wish, { price: '10' });
      await remove(s, wish);

      expect(await wishEntries(s)).toMatchObject([
        { type: 'wish_removed', wishTitle: 'Атлас', wishlists: links(...lists) },
        { type: 'wish_updated', changedFields: ['price'], wishlists: links(...lists) },
      ]);
      await expectCount(s, 2);
      const { body } = await requestFeed(ctx, s.cookie);
      expect(body).not.toContain(hidden.id);
      expect(body).not.toContain('Секретный');
    });

    // Желание давно в вишлисте 1, час назад добавлено в вишлист 2; оба давно открыты Б.
    async function addedToSecond(s: Setup) {
      const list1 = await openedList(s, 'Книги');
      const list2 = await openedList(s, 'Игры');
      const wish = await wishIn(s, 'Атлас', list1);
      await add(s, list2, wish);
      await hoursPass(1);

      return { list1, list2, wish };
    }

    it('F14 T074 US5.8, FR-032, FR-038, AC-21: правка → «изменено» только о вишлисте 1, о вишлисте 2 — «добавлено»', async () => {
      const s = await setup();
      const { list1, list2, wish } = await addedToSecond(s);

      await edit(s, wish, { price: '10' });

      expect(await wishEntries(s)).toMatchObject([
        { type: 'wish_updated', changedFields: ['price'], wishlists: links(list1) },
        { type: 'wish_added', wishlists: links(list2) },
      ]);
    });

    it('F14 T074 US5.9, FR-033, FR-038: W-5 → «больше нет» только о вишлисте 1, «добавлено» о вишлисте 2 нет', async () => {
      const s = await setup();
      const { list1, wish } = await addedToSecond(s);

      await remove(s, wish);

      expect(await wishEntries(s)).toMatchObject([
        { type: 'wish_removed', wishTitle: 'Атлас', wishlists: links(list1) },
      ]);
      await expectCount(s, 1);
    });

    it('F14 T074 US5.12, FR-034, FR-037: добавлено в вишлист 2 за час до его открытия Б, правка ещё через час → одна запись со ссылками на оба вишлиста', async () => {
      const s = await setup();
      const list1 = await openedList(s, 'Книги');
      const list2 = await closedList(s, 'Игры');
      const wish = await wishIn(s, 'Атлас', list1);
      await add(s, list2, wish);
      await hoursPass(1);
      await expectStatus(openTo(ctx, s.ownerCookie, list2.id, [s.recipient.profileId]), 204);
      await hoursPass(1);

      await edit(s, wish, { price: '10' });

      expect(await wishEntries(s)).toMatchObject([
        { type: 'wish_updated', changedFields: ['price'], wishlists: links(list1, list2) },
      ]);
    });

    it('F14 T074 FR-007, FR-038, R-7: исключено из вишлиста 1, осталось в 2, переименовано → «больше нет» с прежним названием, общая запись о правке — с текущим', async () => {
      const s = await setup();
      const list1 = await openedList(s, 'Книги');
      const list2 = await openedList(s, 'Игры');
      const wish = await wishIn(s, 'Атлас', list1, list2);
      await edit(s, wish, { price: '10' });

      await exclude(s, list1, wish);
      await edit(s, wish, { price: '10', title: 'Глобус' });

      expect(await wishEntries(s)).toMatchObject([
        { type: 'wish_updated', wishTitle: 'Глобус', wishlists: links(list1, list2) },
        { type: 'wish_removed', wishTitle: 'Атлас', wishlists: links(list1) },
      ]);
    });
  });

  describe('открытие после изменения (FR-034, FR-038)', () => {
    it('F14 T074 US5.10, FR-038, AC-22: цена изменена до открытия Б, ссылка — после → у Б «изменена ссылка» со временем второй правки; у В, видевшего обе, — «цена, ссылка»', async () => {
      const s = await setup();
      const other = await addMember(ctx, s.family);
      const list = await closedList(s, 'Книги');
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: list.id,
        profileId: other.profileId,
        createdAt: longAgo(),
      });
      const wish = await wishIn(s, 'Атлас', list);
      await edit(s, wish, { price: '10' });
      await hoursPass(1);
      await expectStatus(openTo(ctx, s.ownerCookie, list.id, [s.recipient.profileId]), 204);
      await hoursPass(1);

      await edit(s, wish, { price: '10', url: 'https://shop.example.test/atlas' });

      const [seenByOther] = await feedEntries(ctx, await sessionCookie(ctx, other));
      expect(seenByOther).toMatchObject({ changedFields: ['url', 'price'] });
      expect(await wishEntries(s)).toMatchObject([
        { type: 'wish_updated', changedFields: ['url'], time: seenByOther!.time },
      ]);
    });

    it('F14 T074 US5.11, FR-034, AC-24: два желания добавлены за час до открытия; через час правка первого и исключение второго → «изменена цена» и «больше нет», «добавлено» нет', async () => {
      const s = await setup();
      const list = await closedList(s, 'Книги');
      const [first, second] = [await wishIn(s, 'Атлас'), await wishIn(s, 'Глобус')] as const;
      await add(s, list, first, second);
      await hoursPass(1);
      await expectStatus(openTo(ctx, s.ownerCookie, list.id, [s.recipient.profileId]), 204);
      await hoursPass(1);

      await edit(s, first, { price: '10' });
      await exclude(s, list, second);

      expect(await wishEntries(s)).toMatchObject([
        { type: 'wish_removed', wishTitle: 'Глобус' },
        { type: 'wish_updated', wishTitle: 'Атлас', changedFields: ['price'] },
      ]);
    });
  });

  it('F14 T074 Edge Cases, FR-033, FR-039: исчезло и добавлено снова → две записи; снова исчезло за 24 часа → только первая запись об исчезновении', async () => {
    const s = await setup();
    const list = await openedList(s, 'Книги');
    const wish = await wishIn(s, 'Атлас', list);
    await exclude(s, list, wish);
    const [removed] = await wishEntries(s);
    expect(removed).toMatchObject({ type: 'wish_removed', wishTitle: 'Атлас' });

    await add(s, list, wish);
    expect(await wishEntries(s)).toMatchObject([{ type: 'wish_added' }, removed!]);

    await hoursPass(1);
    await exclude(s, list, wish);

    expect(await wishEntries(s)).toEqual([{ ...removed!, time: shifted(removed!.time, 1) }]);
  });
});
