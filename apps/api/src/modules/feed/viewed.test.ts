import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
  setFeedMark,
  shareWishlist,
  type TestUser,
} from '../../test/factories.js';
import { get, removeMember } from '../../test/family-requests.js';
import {
  databaseNow,
  expectStatus,
  feedCount,
  feedPage,
  HOUR_MS,
  longAgo,
  markOf,
  markViewed,
  openFeed,
  updateWish,
} from '../../test/feed-requests.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';
import { waitUntilBlockedBy } from '../../test/lock-wait.js';
import { createRace } from '../../test/race.js';

// F14 T057 · FD-3 `PUT /api/feed/viewed`. Источник: specs/009-updates-feed/tasks.md T057;
// contracts/api.md, «Уточнения», «Ошибки валидации», «Порядок отказов»; spec.md US2 (сценарий 10), US3
// (сценарии 2, 7, 9), FR-019, FR-021, FR-026…FR-028; research.md R-5, R-13; N-SEC-13. Доступ открыт
// 100 дней назад: «вам открыли вишлист» US4 в число не входит. Данные вымышленные (C14).

const TIMEOUT_MS = 20_000;
const FOREIGN_ORIGIN = 'https://evil.example.com';

describe('F14 T057 FD-3: отметка просмотра (US3, US2.10)', () => {
  let ctx: TestApp;
  const race = createRace(() => ctx);

  beforeAll(async () => {
    ctx = await createTestApp(race.appOptions);
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
  });

  afterEach(race.cleanup);

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  // Вишлист владельца открыт Б и В; у каждого две записи — три и два часа назад.
  async function setup() {
    const { family, admin } = await createFamily(ctx);
    const owner = await addMember(ctx, family);
    const b = await addMember(ctx, family);
    const c = await addMember(ctx, family);
    const list = await createWishlist(ctx, { family, profileId: owner.profileId });
    const wishes = [];
    for (let index = 0; index < 3; index += 1) {
      const wish = await createWish(ctx, { family, profileId: owner.profileId });
      await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
      wishes.push(wish);
    }
    const now = Date.now();
    for (const { profileId } of [b, c]) {
      await shareWishlist(ctx, { family, wishlistId: list.id, profileId, createdAt: longAgo() });
      for (const [index, hours] of [3, 2].entries()) {
        await createFeedEntry(ctx, {
          family,
          wishlistId: list.id,
          wishId: wishes[index]!.id,
          profileId,
          occurredAt: new Date(now - hours * HOUR_MS),
        });
      }
    }

    return {
      family,
      admin,
      adminCookie: await sessionCookie(ctx, admin),
      ownerCookie: await sessionCookie(ctx, owner),
      b,
      c,
      cookie: await sessionCookie(ctx, b),
      cCookie: await sessionCookie(ctx, c),
      list,
      // Записей ещё нет.
      untouched: wishes[2]!,
    };
  }

  const viewed = (cookie: string, asOf: Date) =>
    expectStatus(markViewed(ctx, cookie, { asOf: asOf.toISOString() }), 204);

  it('F14 T057 US3.2, US3.7, FR-026, FR-027, SC-006: Б открыл ленту → 204 без тела, отметка равна asOf, счётчик 0 в обеих его сессиях; у В счётчик и отметка прежние', async () => {
    const s = await setup();
    const secondDevice = await sessionCookie(ctx, s.b);
    expect(await feedCount(ctx, s.cookie)).toBe(2);
    expect(await feedCount(ctx, secondDevice)).toBe(2);

    const { asOf, viewedAt } = await feedPage(ctx, s.cookie);
    expect(viewedAt).toBeNull();
    const response = await expectStatus(markViewed(ctx, s.cookie, { asOf }), 204);

    expect(response.body).toBe('');
    expect(await markOf(ctx, s.b.profileId)).toEqual(new Date(asOf!));
    expect(await feedCount(ctx, s.cookie)).toBe(0);
    expect(await feedCount(ctx, secondDevice)).toBe(0);
    expect((await feedPage(ctx, secondDevice)).viewedAt).toBe(asOf);
    expect(await feedCount(ctx, s.cCookie)).toBe(2);
    expect(await markOf(ctx, s.c.profileId)).toBeNull();
  });

  it('F14 T057 FR-028, R-5: отметка — по asOf, а не по времени запроса: запись новее asOf остаётся новой', async () => {
    const s = await setup();

    await viewed(s.cookie, new Date(Date.now() - 2.5 * HOUR_MS));

    expect(await feedCount(ctx, s.cookie)).toBe(1);
  });

  it('F14 T057 FR-028, R-5: повтор и меньший asOf со второго устройства → 204, отметка и счётчик прежние; больший — отметка растёт', async () => {
    const s = await setup();
    const now = (await databaseNow(ctx)).getTime();
    const asOf = new Date(now - HOUR_MS);
    await viewed(s.cookie, asOf);

    await viewed(s.cookie, asOf);
    expect(await markOf(ctx, s.b.profileId)).toEqual(asOf);
    await viewed(await sessionCookie(ctx, s.b), new Date(now - 48 * HOUR_MS));
    expect(await markOf(ctx, s.b.profileId)).toEqual(asOf);
    expect(await feedCount(ctx, s.cookie)).toBe(0);

    const later = new Date(asOf.getTime() + 1);
    await viewed(s.cookie, later);
    expect(await markOf(ctx, s.b.profileId)).toEqual(later);
  });

  it.each([
    ['отметки нет', false],
    ['отметка есть', true],
  ])(
    'F14 T057 FR-028, R-5: asOf из будущего, %s → отметка — текущее время БД; следующая правка видна как новая',
    async (_title, marked) => {
      const s = await setup();
      if (marked) {
        const viewedAt = new Date(Date.now() - HOUR_MS);
        await setFeedMark(ctx, { family: s.family, profileId: s.b.profileId, viewedAt });
      }
      const before = await databaseNow(ctx);

      await viewed(s.cookie, new Date('9999-12-31T23:59:59.999Z'));

      const after = await databaseNow(ctx);
      const mark = await markOf(ctx, s.b.profileId);
      expect(mark!.getTime()).toBeGreaterThanOrEqual(before.getTime());
      // Время БД в `timestamptz(3)` округляется, а не усекается.
      expect(mark!.getTime()).toBeLessThanOrEqual(after.getTime() + 1);
      expect(await feedCount(ctx, s.cookie)).toBe(0);

      await expectStatus(
        updateWish(ctx, s.ownerCookie, s.untouched, { description: 'Твёрдая' }),
        200,
      );
      expect(await feedCount(ctx, s.cookie)).toBe(1);
    },
  );

  it('F14 T057 US3.7, FR-027, N-SEC-02, contracts «Уточнения»: profileId, familyId и viewedAt в теле не действуют → отметка только своя, по asOf', async () => {
    const s = await setup();
    const asOf = new Date(Date.now() - HOUR_MS);

    await expectStatus(
      markViewed(ctx, s.cookie, {
        asOf: asOf.toISOString(),
        profileId: s.c.profileId,
        recipientProfileId: s.c.profileId,
        familyId: '00000000-0000-4000-8000-000000000000',
        viewedAt: '2020-01-01T00:00:00.000Z',
      }),
      204,
    );

    expect(await markOf(ctx, s.b.profileId)).toEqual(asOf);
    expect(await markOf(ctx, s.c.profileId)).toBeNull();
    expect(await feedCount(ctx, s.cCookie)).toBe(2);
  });

  it.each([
    ['{}', {}, 'invalid_type'],
    ['asOf: null', { asOf: null }, 'invalid_type'],
    ['только дата', { asOf: '2027-02-14' }, 'invalid_format'],
    ['без миллисекунд', { asOf: '2027-02-14T09:30:00Z' }, 'invalid_format'],
    ['год больше 9999', { asOf: '+010000-01-01T00:00:00.000Z' }, 'invalid_format'],
  ])(
    'F14 T057 N-SEC-03, contracts «Ошибки валидации»: тело %s → 400 VALIDATION_ERROR, одна ошибка поля asOf, отметки нет; без сессии — тоже 400',
    async (_title, payload, code) => {
      const s = await setup();

      for (const cookie of [s.cookie, '']) {
        const response = await markViewed(ctx, cookie, payload);

        expect(response.statusCode).toBe(400);
        expect(response.json<unknown>()).toEqual({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'VALIDATION_ERROR',
            fields: [{ path: 'asOf', code }],
          },
        });
      }
      expect(await markOf(ctx, s.b.profileId)).toBeNull();
    },
  );

  it.each([
    ['без Origin', null],
    ['с чужим Origin', FOREIGN_ORIGIN],
  ])(
    'F14 T057 US3.9, FR-021, N-SEC-13: %s → 403 ORIGIN_NOT_ALLOWED, раньше 400; отметка, счётчик и БД прежние',
    async (_title, origin) => {
      const s = await setup();
      const viewedAt = new Date(Date.now() - 2.5 * HOUR_MS);
      await setFeedMark(ctx, { family: s.family, profileId: s.b.profileId, viewedAt });
      const before = await dbSnapshot(ctx.db);

      for (const payload of [{ asOf: new Date().toISOString() }, {}]) {
        expectEnvelope(
          await markViewed(ctx, s.cookie, payload, { origin }),
          403,
          'ORIGIN_NOT_ALLOWED',
        );
      }

      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await feedCount(ctx, s.cookie)).toBe(1);
      // Контроль: с Origin приложения тот же запрос проходит.
      await viewed(s.cookie, new Date());
    },
  );

  it('F14 T057 FR-015: без сессии → 401 UNAUTHENTICATED, БД прежняя', async () => {
    await setup();
    const before = await dbSnapshot(ctx.db);

    const response = await markViewed(ctx, '', { asOf: new Date().toISOString() });

    expectEnvelope(response, 401, 'UNAUTHENTICATED');
    expect(await dbSnapshot(ctx.db)).toEqual(before);
  });

  it('F14 T057 US2.10, FR-019: ответы владельцу L-1, L-3, L-11, FD-1 и FD-2 до и после просмотра ленты получателем одинаковы', async () => {
    const s = await setup();
    const list = `/api/wishlists/${s.list.id}`;
    const urls = ['/api/wishlists', list, `${list}/access`, '/api/feed/count', '/api/feed'];
    const answers = async () => {
      const result = [];
      for (const url of urls) {
        const { statusCode, headers, body } = await get(ctx, url, s.ownerCookie);
        result.push({
          url,
          statusCode,
          // Различаются у любых двух запросов: дата, остаток лимита FD-1 и `asOf`.
          headers: {
            ...headers,
            date: undefined,
            'x-ratelimit-remaining': undefined,
            'x-ratelimit-reset': undefined,
          },
          body: body.replace(/"asOf":"[^"]+"/, '"asOf":"<asOf>"'),
        });
      }
      return result;
    };
    const before = await answers();
    expect(before.map(({ statusCode }) => statusCode)).toEqual(urls.map(() => 200));

    await openFeed(ctx, s.cookie);

    expect(await markOf(ctx, s.b.profileId)).not.toBeNull();
    expect(await answers()).toEqual(before);
  });

  describe('E-12 получателя одновременно с FD-3', () => {
    const remove = (cookie: string, target: TestUser) =>
      removeMember(ctx, target.profileId, { cookie });

    it.each([
      ['отметки нет', false],
      ['отметка есть', true],
    ])(
      'F14 T057 R-13: E-12 перед COMMIT, FD-3 ждёт, %s → 204 и 401 UNAUTHENTICATED, без 23503 и 500; отметки нет',
      async (_title, marked) => {
        const s = await setup();
        if (marked) {
          const viewedAt = new Date(Date.now() - HOUR_MS);
          await setFeedMark(ctx, { family: s.family, profileId: s.b.profileId, viewedAt });
        }
        const { pending: removing, client } = await race.pausedAtCommit(
          /^delete from "user"/i,
          () => remove(s.adminCookie, s.b),
        );

        const marking = race.start(
          markViewed(ctx, s.cookie, { asOf: new Date(Date.now() - HOUR_MS / 2).toISOString() }),
        );
        await waitUntilBlockedBy(ctx, client);
        race.resume();

        const [removed, response] = await Promise.all([removing, marking]);
        race.expectStatuses([removed, response], [204, 401]);
        expectEnvelope(response, 401, 'UNAUTHENTICATED');
        expect(await markOf(ctx, s.b.profileId)).toBeNull();
      },
      TIMEOUT_MS,
    );
  });
});
