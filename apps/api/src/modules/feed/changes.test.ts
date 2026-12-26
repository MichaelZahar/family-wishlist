import {
  WISH_FIELDS,
  type FeedEntry,
  type WishField,
  type WishInput,
} from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createFamily,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestFamily,
  type TestUser,
  type TestWish,
  type TestWishlist,
  createFeedEntry,
} from '../../test/factories.js';
import { send } from '../../test/family-requests.js';
import {
  addWishes,
  databaseNow,
  deleteWish,
  excludeWish,
  expectStatus,
  feedEntries,
  feedRows,
  longAgo,
  requestFeed,
  updateWish,
  wishBody,
  HOUR_MS,
} from '../../test/feed-requests.js';
import { randomUUID } from 'node:crypto';
import { createArchivedList, rowBytes } from '../../test/archive.js';
import { feedEntry, wishlistShare } from '../../db/schema/index.js';

// F14 T021 · записи об изменениях через роуты W-4, W-5, L-7, L-8. Источник:
// specs/009-updates-feed/tasks.md T021; spec.md US1 (сценарии 1–4, 6), FR-002…FR-006, FR-008, SC-002;
// contracts/api.md, «Типы», «Уточнения»; research.md R-4, R-6. Желание «давно в вишлисте» создаётся
// фабрикой, без «добавлено»; доступ открыт 100 дней назад. Данные вымышленные (C14).

const OWNER_NAME = 'Анна Тестова';
const LIST_TITLE = 'Книги';
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';

// Все семь полей заданы: каждое можно изменить отдельно. Целая часть цены — четыре цифры: во времени
// ответа (`…:10.004Z`) такое значение не встретится.
const FULL_WISH = {
  title: 'Атлас мира',
  description: 'Твёрдая обложка',
  url: 'https://shop.example.test/atlas',
  price: '4321.00',
  currency: 'RUB',
  imageUrl: 'https://img.example.test/atlas.jpg',
  store: 'Книжный',
  parseStatus: 'success',
} as const;

const NEW_VALUES: Record<WishField, string> = {
  title: 'Глобус',
  description: 'Мягкая обложка',
  url: 'https://shop.example.test/globe',
  price: '8765.50',
  currency: 'USD',
  imageUrl: 'https://img.example.test/globe.jpg',
  store: 'Глобусный',
};

type Setup = {
  family: TestFamily;
  owner: TestUser;
  ownerCookie: string;
  cookie: string;
  list: TestWishlist;
  wish: TestWish;
};

describe('F14 T021: «добавлено», «изменено», «больше нет» (US1)', () => {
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
    const owner = await addMember(ctx, family, { displayName: OWNER_NAME });
    const recipient = await addMember(ctx, family);
    const list = await createWishlist(ctx, {
      family,
      profileId: owner.profileId,
      title: LIST_TITLE,
    });
    const wish = await createWish(ctx, { family, profileId: owner.profileId, ...FULL_WISH });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    await shareWishlist(ctx, {
      family,
      wishlistId: list.id,
      profileId: recipient.profileId,
      createdAt: longAgo(),
    });

    return {
      family,
      owner,
      ownerCookie: await sessionCookie(ctx, owner),
      cookie: await sessionCookie(ctx, recipient),
      list,
      wish,
    };
  }

  function poolWish(s: Setup, title: string): Promise<TestWish> {
    return createWish(ctx, { family: s.family, profileId: s.owner.profileId, title });
  }

  // Единственная запись ленты.
  async function onlyEntry(s: Setup): Promise<FeedEntry> {
    const entries = await feedEntries(ctx, s.cookie);
    expect(entries).toHaveLength(1);
    return entries[0]!;
  }

  // Общие поля записи о вишлисте теста; `id` и `time` проверяются отдельно.
  function about(s: Setup, entry: FeedEntry) {
    return {
      id: entry.id,
      time: entry.time,
      ownerDisplayName: OWNER_NAME,
      wishlists: [{ id: s.list.id, title: LIST_TITLE }],
    };
  }

  // Время записи — между `from` и текущим временем БД.
  async function expectTimeSince(from: Date, entry: FeedEntry): Promise<void> {
    const time = new Date(entry.time).getTime();
    expect(time).toBeGreaterThanOrEqual(from.getTime());
    expect(time).toBeLessThanOrEqual((await databaseNow(ctx)).getTime());
  }

  describe('L-7: «добавлено»', () => {
    it('F14 T021 US1.1, FR-002, FR-006, FR-008, AC-1: желание добавлено → запись с именем владельца, вишлистом, названием и временем', async () => {
      const s = await setup();
      const added = await poolWish(s, 'Телескоп');
      const from = await databaseNow(ctx);

      await expectStatus(addWishes(ctx, s.ownerCookie, s.list.id, [added.id]), 204);

      const entry = await onlyEntry(s);
      expect(entry).toEqual({
        ...about(s, entry),
        type: 'wish_added',
        wishCount: 1,
        wishTitles: ['Телескоп'],
      });
      await expectTimeSince(from, entry);
    });

    it('F14 T021 FR-002, FR-005: желание уже в вишлисте → повторное L-7 записи не даёт; вместе с новым — запись только о новом', async () => {
      const s = await setup();
      const added = await poolWish(s, 'Телескоп');

      await expectStatus(addWishes(ctx, s.ownerCookie, s.list.id, [s.wish.id]), 204);
      expect(await feedEntries(ctx, s.cookie)).toEqual([]);

      await expectStatus(addWishes(ctx, s.ownerCookie, s.list.id, [s.wish.id, added.id]), 204);
      const entry = await onlyEntry(s);
      expect(entry).toMatchObject({ type: 'wish_added', wishCount: 1, wishTitles: ['Телескоп'] });

      await expectStatus(addWishes(ctx, s.ownerCookie, s.list.id, [added.id]), 204);
      expect(await onlyEntry(s)).toEqual(entry);
    });
  });

  describe('W-4: «изменено»', () => {
    it.each(WISH_FIELDS)(
      'F14 T021 US1.2, FR-003, AC-2: изменено только поле %s → запись называет его одно',
      async (field) => {
        const s = await setup();
        const from = await databaseNow(ctx);

        await expectStatus(
          updateWish(ctx, s.ownerCookie, s.wish, { [field]: NEW_VALUES[field] }),
          200,
        );

        const entry = await onlyEntry(s);
        expect(entry).toEqual({
          ...about(s, entry),
          type: 'wish_updated',
          wishTitle: field === 'title' ? NEW_VALUES.title : FULL_WISH.title,
          changedFields: [field],
        });
        await expectTimeSince(from, entry);
      },
    );

    it('F14 T021 FR-003: описание удалено → запись называет поле description', async () => {
      const s = await setup();

      await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, { description: null }), 200);

      expect(await onlyEntry(s)).toMatchObject({ changedFields: ['description'] });
    });

    it('F14 T021 FR-003, contracts «Типы»: изменены все поля → changedFields в порядке WISH_FIELDS', async () => {
      const s = await setup();

      await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, NEW_VALUES), 200);

      expect(await onlyEntry(s)).toMatchObject({ changedFields: [...WISH_FIELDS] });
    });

    it('F14 T021 FR-003, FR-031, contracts «Типы»: сначала магазин, затем цена и название → одна запись, поля в порядке WISH_FIELDS, а не правок', async () => {
      const s = await setup();
      const store = { store: NEW_VALUES.store };

      await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, store), 200);
      await expectStatus(
        updateWish(ctx, s.ownerCookie, s.wish, {
          ...store,
          price: NEW_VALUES.price,
          title: NEW_VALUES.title,
        }),
        200,
      );

      expect(await onlyEntry(s)).toMatchObject({ changedFields: ['title', 'price', 'store'] });
    });

    it('F14 T021 US1.2, FR-003, FR-008, AC-2, SC-005: прежних и новых значений полей, id желания и владельца в ответе нет', async () => {
      const s = await setup();
      const { title, ...values } = NEW_VALUES;

      await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, NEW_VALUES), 200);

      const { body } = await requestFeed(ctx, s.cookie);
      expect(body).toContain(title);
      const before = WISH_FIELDS.map((field) => FULL_WISH[field]);
      for (const value of [...before, ...Object.values(values), s.wish.id, s.owner.profileId]) {
        expect(body).not.toContain(value);
      }
    });

    it.each<[string, Partial<Record<keyof WishInput, unknown>>]>([
      ['тело прежнее', {}],
      ['цена 4321.00 → 4321', { price: '4321' }],
      ['пробелы вокруг названия', { title: `  ${FULL_WISH.title}  ` }],
      ['изменён только parseStatus', { parseStatus: 'partial' }],
    ])(
      'F14 T021 US1.3, FR-005, R-6, AC-2: сохранение без изменений полей, %s → 200, записи нет',
      async (_title, changes) => {
        const s = await setup();

        await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, changes), 200);

        expect(await feedEntries(ctx, s.cookie)).toEqual([]);
        expect(await feedRows(ctx)).toEqual([]);
      },
    );

    it('F14 T021 US1.3, FR-005: цена 10 → 10.00 → записи нет', async () => {
      const s = await setup();
      const wish = await createWish(ctx, {
        family: s.family,
        profileId: s.owner.profileId,
        price: '10',
        currency: 'RUB',
      });
      await addToWishlist(ctx, {
        wishlistId: s.list.id,
        wishId: wish.id,
        familyId: s.family.id,
      });

      await expectStatus(updateWish(ctx, s.ownerCookie, wish, { price: '10.00' }), 200);

      expect(await feedEntries(ctx, s.cookie)).toEqual([]);
    });
  });

  describe('L-8, W-5: «больше нет»', () => {
    it('F14 T021 US1.4, FR-004, AC-3: одно желание исключено, другое удалено из пула → две записи, которые различаются только id, временем и названием', async () => {
      const s = await setup();
      const deleted = await poolWish(s, 'Глобус');
      await addToWishlist(ctx, {
        wishlistId: s.list.id,
        wishId: deleted.id,
        familyId: s.family.id,
      });
      const from = await databaseNow(ctx);

      await expectStatus(excludeWish(ctx, s.ownerCookie, s.list.id, s.wish.id), 204);
      await expectStatus(deleteWish(ctx, s.ownerCookie, deleted.id), 204);

      const entries = await feedEntries(ctx, s.cookie);
      expect(entries).toHaveLength(2);
      const byTitle = new Map(
        entries.map((entry) => ['wishTitle' in entry ? entry.wishTitle : '', entry]),
      );
      for (const title of [FULL_WISH.title, 'Глобус']) {
        const entry = byTitle.get(title);
        expect(entry, title).toEqual({
          ...about(s, entry!),
          type: 'wish_removed',
          wishTitle: title,
        });
        await expectTimeSince(from, entry!);
      }
    });
  });

  describe('FR-005: записей нет', () => {
    it('F14 T021 FR-005: изменение отклонено (400, 403, 404) → записей нет', async () => {
      const s = await setup();
      const added = await poolWish(s, 'Телескоп');
      const wishUrl = `/api/wishes/${s.wish.id}`;
      const itemUrl = `/api/wishlists/${s.list.id}/wishes/${s.wish.id}`;
      const body = wishBody(s.wish, { title: 'Глобус' });
      const foreign = { cookie: s.ownerCookie, origin: 'https://evil.example.com' };
      const attempts: [Promise<{ statusCode: number; body: string }>, number][] = [
        [updateWish(ctx, s.ownerCookie, s.wish, { title: '' }), 400],
        [updateWish(ctx, s.ownerCookie, s.wish, { title: 'Глобус', currency: null }), 400],
        [send(ctx, 'PUT', wishUrl, body, foreign), 403],
        [send(ctx, 'DELETE', wishUrl, undefined, foreign), 403],
        [send(ctx, 'DELETE', itemUrl, undefined, foreign), 403],
        // Желания и вишлисты владельца — вне области получателя.
        [updateWish(ctx, s.cookie, s.wish, { title: 'Глобус' }), 404],
        [deleteWish(ctx, s.cookie, s.wish.id), 404],
        [excludeWish(ctx, s.cookie, s.list.id, s.wish.id), 404],
        // Одно из желаний не найдено — L-7 не добавляет ни одного.
        [addWishes(ctx, s.ownerCookie, s.list.id, [added.id, UNKNOWN_ID]), 404],
        [excludeWish(ctx, s.ownerCookie, s.list.id, added.id), 404],
      ];

      for (const [index, [pending, status]] of attempts.entries()) {
        expect((await pending).statusCode, `попытка ${String(index + 1)}`).toBe(status);
      }

      expect(await feedEntries(ctx, s.cookie)).toEqual([]);
      expect(await feedRows(ctx)).toEqual([]);
    });

    it('F14 T021 FR-005: повторные L-8 и W-5 → 404, второй записи «больше нет» нет', async () => {
      const s = await setup();
      await expectStatus(excludeWish(ctx, s.ownerCookie, s.list.id, s.wish.id), 204);
      const entry = await onlyEntry(s);

      await expectStatus(excludeWish(ctx, s.ownerCookie, s.list.id, s.wish.id), 404);
      await expectStatus(deleteWish(ctx, s.ownerCookie, s.wish.id), 204);
      await expectStatus(deleteWish(ctx, s.ownerCookie, s.wish.id), 404);

      expect(await onlyEntry(s)).toEqual(entry);
    });

    it('F14 T021 FR-005, SC-002: желание вне вишлистов — создано, изменено, удалено → записей нет', async () => {
      const s = await setup();
      const created = await send(
        ctx,
        'POST',
        '/api/wishes',
        { title: 'Телескоп' },
        { cookie: s.ownerCookie },
      );
      expect(created.statusCode).toBe(201);
      const wish = await poolWish(s, 'Микроскоп');

      await expectStatus(updateWish(ctx, s.ownerCookie, wish, { title: 'Лупа' }), 200);
      await expectStatus(deleteWish(ctx, s.ownerCookie, wish.id), 204);

      expect(await feedEntries(ctx, s.cookie)).toEqual([]);
      expect(await feedRows(ctx)).toEqual([]);
    });

    it('F14 T021 FR-005, FR-010: вишлист не открыт никому — добавление, правка, исключение, удаление → записей нет', async () => {
      const s = await setup();
      const closed = await createWishlist(ctx, {
        family: s.family,
        profileId: s.owner.profileId,
      });
      const [first, second] = [await poolWish(s, 'Телескоп'), await poolWish(s, 'Микроскоп')];

      await expectStatus(addWishes(ctx, s.ownerCookie, closed.id, [first.id, second.id]), 204);
      await expectStatus(updateWish(ctx, s.ownerCookie, first, { title: 'Лупа' }), 200);
      await expectStatus(excludeWish(ctx, s.ownerCookie, closed.id, first.id), 204);
      await expectStatus(deleteWish(ctx, s.ownerCookie, second.id), 204);

      expect(await feedEntries(ctx, s.cookie)).toEqual([]);
      expect(await feedRows(ctx)).toEqual([]);
    });
  });

  it('F14 T021 US1.6, FR-006, FR-007: желание, вишлист и владелец переименованы → прежние записи показывают текущие названия и имя', async () => {
    const s = await setup();
    const added = await poolWish(s, 'Телескоп');
    await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, { price: '20' }), 200);
    await expectStatus(addWishes(ctx, s.ownerCookie, s.list.id, [added.id]), 204);
    const before = await feedEntries(ctx, s.cookie);
    expect(before.map(({ type }) => type)).toEqual(['wish_added', 'wish_updated']);

    const as = { cookie: s.ownerCookie };
    await expectStatus(updateWish(ctx, s.ownerCookie, added, { title: 'Лупа' }), 200);
    await expectStatus(
      updateWish(ctx, s.ownerCookie, s.wish, { price: '20', title: 'Глобус' }),
      200,
    );
    await expectStatus(
      send(ctx, 'PUT', `/api/wishlists/${s.list.id}`, { title: 'Подарки' }, as),
      200,
    );
    await expectStatus(send(ctx, 'PATCH', '/api/me', { displayName: 'Анна Новая' }, as), 200);

    const current = {
      ownerDisplayName: 'Анна Новая',
      wishlists: [{ id: s.list.id, title: 'Подарки' }],
    };
    const after = await feedEntries(ctx, s.cookie);
    // Правка названия дополнила запись о цене: она стала новее «добавлено».
    expect(after).toEqual([
      {
        ...current,
        id: before[1]!.id,
        time: after[0]!.time,
        type: 'wish_updated',
        wishTitle: 'Глобус',
        changedFields: ['title', 'price'],
      },
      {
        ...current,
        id: before[0]!.id,
        time: before[0]!.time,
        type: 'wish_added',
        wishCount: 1,
        wishTitles: ['Лупа'],
      },
    ]);
  });

  // F9 T048. Источник: specs/011-gift-history/tasks.md T048; spec.md US6.1, FR-039; research.md R-12;
  // AC-10, D-27, SC-007.
  describe('F9 T048: лента — только по активным вишлистам (FR-039, R-12)', () => {
    // К `setup` — архивный вишлист с тем же желанием, открытый тому же получателю.
    async function setupArchive() {
      const s = await setup();
      const recipientId = (await ctx.db.select().from(wishlistShare))[0]!.recipientProfileId;
      const { list: archive } = await createArchivedList(ctx, {
        family: s.family,
        profileId: s.owner.profileId,
        title: 'Прошлый год',
        wishes: [s.wish],
        recipients: [{ profileId: recipientId }],
        openedAt: longAgo(),
      });

      return { ...s, archive, recipientId };
    }

    type ArchiveSetup = Awaited<ReturnType<typeof setupArchive>>;

    // Запись «изменено» о желании часовой давности со строками названных вишлистов.
    async function priorEntry(s: ArchiveSetup, lists: TestWishlist[]) {
      const createdAt = new Date((await databaseNow(ctx)).getTime() - HOUR_MS);
      const entryId = randomUUID();
      for (const { id } of lists) {
        await createFeedEntry(ctx, {
          family: s.family,
          wishlistId: id,
          wishId: s.wish.id,
          profileId: s.recipientId,
          entryId,
          createdAt,
          changedFields: ['store'],
        });
      }

      return entryId;
    }

    // Строки ленты текстом Postgres; с `entryId` — строки записи, с `wishlistId` — вишлиста.
    const rowsWith = async (id: string) =>
      (await rowBytes(ctx, 'feed_entry')).filter((row) => row.includes(id));

    it('F9 T048 US6.1, AC-10, FR-039, D-27: W-4 — запись только с активным вишлистом', async () => {
      const s = await setupArchive();

      await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, { price: '1.00' }), 200);

      expect(await onlyEntry(s)).toMatchObject({
        type: 'wish_updated',
        wishlists: [{ id: s.list.id, title: LIST_TITLE }],
      });
      expect(await rowsWith(s.archive.id)).toEqual([]);
    });

    it('F9 T048 AC-10, FR-039, R-12: запись со строкой архивного вишлиста не дополняется — новая запись, прежняя побайтно та же; следующая правка дополняет новую', async () => {
      const s = await setupArchive();
      const prior = await priorEntry(s, [s.list, s.archive]);
      const before = await rowsWith(prior);
      expect(before).toHaveLength(2);

      await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, { price: '1.00' }), 200);
      expect(await rowsWith(prior)).toEqual(before);
      const created = (await feedRows(ctx)).filter(({ entryId }) => entryId !== prior);
      expect(created).toMatchObject([{ wishlistId: s.list.id, changedFields: ['price'] }]);

      await expectStatus(
        updateWish(ctx, s.ownerCookie, s.wish, { price: '1.00', title: 'Глобус' }),
        200,
      );
      expect(await rowsWith(prior)).toEqual(before);
      const extended = (await feedRows(ctx)).filter(({ entryId }) => entryId !== prior);
      expect(extended).toMatchObject([
        { entryId: created[0]!.entryId, changedFields: ['title', 'price'] },
      ]);
    });

    it('F9 T048 контроль R-12, D-27: запись без строки архивного вишлиста дополняется', async () => {
      const s = await setupArchive();
      const prior = await priorEntry(s, [s.list]);

      await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, { price: '1.00' }), 200);

      expect(await feedRows(ctx)).toMatchObject([
        { entryId: prior, wishlistId: s.list.id, changedFields: ['price', 'store'] },
      ]);
    });

    it('F9 T048 AC-10, FR-039, SC-007: W-5 желания в активном и архивном вишлистах — «больше нет» только по активному, строки архивного побайтно прежние', async () => {
      const s = await setupArchive();
      await priorEntry(s, [s.list, s.archive]);
      const before = await rowsWith(s.archive.id);
      expect(before).toHaveLength(1);

      await expectStatus(deleteWish(ctx, s.ownerCookie, s.wish.id), 204);

      expect(await rowsWith(s.archive.id)).toEqual(before);
      const removed = (await feedRows(ctx)).filter(({ type }) => type === 'wish_removed');
      expect(removed.map(({ wishlistId }) => wishlistId)).toEqual([s.list.id]);
    });

    it('F9 T048 US6.1, AC-10, FR-039, SC-007: желание только в архивном вишлисте — W-4 и W-5 строк не добавляют и не меняют', async () => {
      const s = await setupArchive();
      await expectStatus(excludeWish(ctx, s.ownerCookie, s.list.id, s.wish.id), 204);
      await ctx.db.delete(feedEntry);
      await priorEntry(s, [s.archive]);
      const before = await rowBytes(ctx, 'feed_entry');
      expect(before).toHaveLength(1);

      await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, { price: '1.00' }), 200);
      expect(await rowBytes(ctx, 'feed_entry')).toEqual(before);
      await expectStatus(deleteWish(ctx, s.ownerCookie, s.wish.id), 204);
      expect(await rowBytes(ctx, 'feed_entry')).toEqual(before);
    });
  });
});
