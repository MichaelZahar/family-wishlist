import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addToWishlist,
  createFamily,
  createShareLink,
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
  closeTo,
  deleteWish,
  excludeWish,
  expectStatus,
  feedEntries,
  feedRows,
  longAgo,
  openTo,
  updateWish,
} from '../../test/feed-requests.js';
import { expectEnvelope } from '../../test/http.js';

// F14 T043 · кто видит записи о вишлисте. Источник: specs/009-updates-feed/tasks.md T043; spec.md US2
// (сценарии 1, 3, 4), FR-010, FR-011, FR-014, FR-015, SC-003; D-28; docs/permissions.md. Изменения — через
// роуты. Записи «вам открыли вишлист» (US4) из проверок исключены: доступ открыт 100 дней назад либо
// записи отобраны по виду. Данные вымышленные (C14).

const PEOPLE = ['владелец А', 'Б', 'В', 'admin', 'admin без доступа'] as const;
type Person = (typeof PEOPLE)[number];

type Setup = {
  family: TestFamily;
  users: Record<Person, TestUser>;
  cookies: Record<Person, string>;
  ownerCookie: string;
  list: TestWishlist;
  // Давно в вишлисте.
  wish: TestWish;
};

describe('F14 T043: записи видит только тот, кому вишлист открыт (US2)', () => {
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

  // Вишлист А с одним желанием, никому не открыт.
  async function setup(): Promise<Setup> {
    const { family, admin } = await createFamily(ctx);
    const users: Record<Person, TestUser> = {
      'владелец А': await addMember(ctx, family),
      Б: await addMember(ctx, family),
      В: await addMember(ctx, family),
      admin,
      'admin без доступа': await addMember(ctx, family, { role: 'admin' }),
    };
    const cookies = {} as Record<Person, string>;
    for (const person of PEOPLE) cookies[person] = await sessionCookie(ctx, users[person]);
    const ownerId = users['владелец А'].profileId;
    const list = await createWishlist(ctx, { family, profileId: ownerId });
    const wish = await poolWish(family, ownerId);
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });

    return { family, users, cookies, ownerCookie: cookies['владелец А'], list, wish };
  }

  function poolWish(family: TestFamily, profileId: string): Promise<TestWish> {
    return createWish(ctx, { family, profileId, price: '10.00', currency: 'RUB' });
  }

  async function openLongAgo(s: Setup, ...people: Person[]): Promise<void> {
    for (const person of people) {
      await shareWishlist(ctx, {
        family: s.family,
        wishlistId: s.list.id,
        profileId: s.users[person].profileId,
        createdAt: longAgo(),
      });
    }
  }

  // Виды записей о желаниях в ленте каждого.
  async function seen(s: Setup): Promise<Record<Person, string[]>> {
    const result = {} as Record<Person, string[]>;
    for (const person of PEOPLE) result[person] = await wishTypes(s.cookies[person]);
    return result;
  }

  async function wishTypes(cookie: string): Promise<string[]> {
    return (await feedEntries(ctx, cookie))
      .map(({ type }) => type)
      .filter((type) => type !== 'wishlist_opened')
      .sort();
  }

  // Правка, добавление и исчезновение: по одной записи каждого вида.
  async function changeEverything(s: Setup): Promise<void> {
    const added = await poolWish(s.family, s.users['владелец А'].profileId);
    await expectStatus(updateWish(ctx, s.ownerCookie, s.wish, { price: '20' }), 200);
    await expectStatus(addWishes(ctx, s.ownerCookie, s.list.id, [added.id]), 204);
    await expectStatus(excludeWish(ctx, s.ownerCookie, s.list.id, s.wish.id), 204);
  }

  const ALL_TYPES = ['wish_added', 'wish_removed', 'wish_updated'];

  it('F14 T043 US2.1, US2.3, FR-010, FR-014, SC-003, Q-12: вишлист открыт Б, admin и по ссылке → записи у Б и у admin; у владельца, В и admin без доступа их нет', async () => {
    const s = await setup();
    await openLongAgo(s, 'Б', 'admin');
    await createShareLink(ctx, { family: s.family, wishlistId: s.list.id });

    await changeEverything(s);

    expect(await seen(s)).toEqual({
      'владелец А': [],
      Б: ALL_TYPES,
      В: [],
      admin: ALL_TYPES,
      'admin без доступа': [],
    });
  });

  it('F14 T043 US2.1, FR-010, FR-014: вишлист открыт только по ссылке → записей нет ни у кого, система их не хранит', async () => {
    const s = await setup();
    await createShareLink(ctx, { family: s.family, wishlistId: s.list.id });

    await changeEverything(s);

    expect(await seen(s)).toEqual({
      'владелец А': [],
      Б: [],
      В: [],
      admin: [],
      'admin без доступа': [],
    });
    expect(await feedRows(ctx)).toEqual([]);
  });

  it('F14 T043 FR-015: гость с действующей ссылкой → 401 UNAUTHENTICATED, данных вишлиста в ответе нет', async () => {
    const s = await setup();
    const { token } = await createShareLink(ctx, { family: s.family, wishlistId: s.list.id });
    await openLongAgo(s, 'Б');
    await changeEverything(s);

    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/feed',
      headers: { authorization: `Bearer ${token}` },
    });

    expectEnvelope(response, 401, 'UNAUTHENTICATED');
    expect(response.body).not.toContain(s.list.id);
  });

  it('F14 T043 US2.4, FR-011, D-28: добавление, правка и удаление до открытия Б в его ленте не видны, у прежнего получателя видны; изменение после открытия видно обоим', async () => {
    const s = await setup();
    await openLongAgo(s, 'В');
    const brief = await poolWish(s.family, s.users['владелец А'].profileId);
    await addToWishlist(ctx, { wishlistId: s.list.id, wishId: brief.id, familyId: s.family.id });
    const kept = await poolWish(s.family, s.users['владелец А'].profileId);
    await expectStatus(addWishes(ctx, s.ownerCookie, s.list.id, [kept.id]), 204);
    await expectStatus(updateWish(ctx, s.ownerCookie, brief, { price: '20' }), 200);
    await expectStatus(deleteWish(ctx, s.ownerCookie, brief.id), 204);

    await expectStatus(openTo(ctx, s.ownerCookie, s.list.id, [s.users['Б'].profileId]), 204);

    expect(await wishTypes(s.cookies['Б'])).toEqual([]);
    expect(await wishTypes(s.cookies['В'])).toEqual(ALL_TYPES);

    await expectStatus(excludeWish(ctx, s.ownerCookie, s.list.id, s.wish.id), 204);

    expect(await wishTypes(s.cookies['Б'])).toEqual(['wish_removed']);
    expect(await wishTypes(s.cookies['В'])).toEqual([...ALL_TYPES, 'wish_removed'].sort());
  });

  it('F14 T043 FR-011, D-28: доступ отозван и открыт в первые 24 часа после добавления → «добавлено» нет; следующая правка даёт запись', async () => {
    const s = await setup();
    await openLongAgo(s, 'Б');
    const recipientId = s.users['Б'].profileId;
    const added = await poolWish(s.family, s.users['владелец А'].profileId);
    await expectStatus(addWishes(ctx, s.ownerCookie, s.list.id, [added.id]), 204);
    expect(await wishTypes(s.cookies['Б'])).toEqual(['wish_added']);

    await expectStatus(closeTo(ctx, s.ownerCookie, s.list.id, recipientId), 204);
    await expectStatus(openTo(ctx, s.ownerCookie, s.list.id, [recipientId]), 204);

    expect(await wishTypes(s.cookies['Б'])).toEqual([]);

    await expectStatus(updateWish(ctx, s.ownerCookie, added, { price: '20' }), 200);

    expect(await wishTypes(s.cookies['Б'])).toEqual(['wish_updated']);
  });
});
