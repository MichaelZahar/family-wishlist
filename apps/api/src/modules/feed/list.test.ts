import { randomUUID } from 'node:crypto';

import { FEED_PAGE_SIZE } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
} from '../../test/factories.js';
import { databaseNow, feedPage, HOUR_MS, longAgo, requestFeed } from '../../test/feed-requests.js';
import { expectEnvelope } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';

// F14 T020 · FD-1 `GET /api/feed`. Источник: specs/009-updates-feed/tasks.md T020; contracts/api.md,
// «Типы», «Уточнения», «Ошибки валидации», «Порядок отказов»; research.md R-5, R-8; spec.md FR-009,
// FR-040; N-SEC-03. Доступ открыт 100 дней назад: записи «вам открыли вишлист» US4 в ленту теста не
// попадают. Данные вымышленные (C14).

const MINUTE_MS = 60_000;

describe('F14 T020 FD-1: пусто, порядок, курсор, asOf, viewedAt', () => {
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
    const { family, admin: owner } = await createFamily(ctx);
    const recipient = await addMember(ctx, family);
    const list = await createWishlist(ctx, { family, profileId: owner.profileId });
    await shareWishlist(ctx, {
      family,
      wishlistId: list.id,
      profileId: recipient.profileId,
      createdAt: longAgo(),
    });

    // Запись «изменена цена» о новом желании вишлиста с заданными временем и id.
    async function entry(occurredAt: Date, entryId: string = randomUUID()): Promise<string> {
      const wish = await createWish(ctx, { family, profileId: owner.profileId });
      await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
      await createFeedEntry(ctx, {
        family,
        wishlistId: list.id,
        wishId: wish.id,
        profileId: recipient.profileId,
        entryId,
        occurredAt,
      });

      return entryId;
    }

    return { family, recipient, entry, cookie: await sessionCookie(ctx, recipient) };
  }

  it('F14 T020 FR-009, US1.7: записей нет → 200, entries: [], nextCursor: null; Cache-Control: no-store', async () => {
    const { cookie } = await setup();

    const response = await requestFeed(ctx, cookie);

    expect(response.statusCode).toBe(200);
    expect(response.json<unknown>()).toMatchObject({ entries: [], nextCursor: null });
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('F14 T020 FR-040: порядок — time по убыванию, при равенстве id по убыванию', async () => {
    const { cookie, entry } = await setup();
    const base = Date.now() - 3 * HOUR_MS;
    const same = new Date(base);
    const [low, middle, high] = [
      '10000000-0000-4000-8000-000000000000',
      '80000000-0000-4000-8000-000000000000',
      'f0000000-0000-4000-8000-000000000000',
    ] as const;
    // Порядок вставки не совпадает ни с порядком id, ни с порядком времени.
    await entry(same, middle);
    const oldest = await entry(new Date(base - 1));
    await entry(same, high);
    const newest = await entry(new Date(base + 1));
    await entry(same, low);

    const { entries, nextCursor } = await feedPage(ctx, cookie);

    expect(entries.map(({ id }) => id)).toEqual([newest, high, middle, low, oldest]);
    expect(entries.map(({ time }) => time)).toEqual(
      [base + 1, base, base, base, base - 1].map((ms) => new Date(ms).toISOString()),
    );
    expect(nextCursor).toBeNull();
  });

  it('F14 T020 FR-040, N-PERF-04, R-5: 51 запись → 50 и курсор, по нему — последняя; asOf задан на первой странице и null на следующей', async () => {
    const { cookie, entry } = await setup();
    const base = Date.now() - 3 * HOUR_MS;
    const ids: string[] = [];
    for (let index = 0; index <= FEED_PAGE_SIZE; index += 1) {
      ids.push(await entry(new Date(base - index)));
    }

    const first = await feedPage(ctx, cookie);

    expect(first.entries.map(({ id }) => id)).toEqual(ids.slice(0, FEED_PAGE_SIZE));
    expect(first.asOf).not.toBeNull();
    expect(first.nextCursor).not.toBeNull();

    const second = await feedPage(ctx, cookie, first.nextCursor!);

    expect(second.entries.map(({ id }) => id)).toEqual(ids.slice(FEED_PAGE_SIZE));
    expect(second.nextCursor).toBeNull();
    expect(second.asOf).toBeNull();
  });

  it('F14 T020 R-5: asOf первой страницы — момент загрузки по часам БД: раньше ответа и не раньше начала запроса минус минута', async () => {
    const { cookie } = await setup();

    const before = await databaseNow(ctx);
    const { asOf } = await feedPage(ctx, cookie);
    const after = await databaseNow(ctx);

    expect(asOf).not.toBeNull();
    const loadedAt = new Date(asOf!).getTime();
    expect(loadedAt).toBeLessThan(after.getTime() + 1);
    expect(loadedAt).toBeGreaterThanOrEqual(before.getTime() - MINUTE_MS - 1);
  });

  it('F14 T020 R-5, FR-026: отметки нет → viewedAt: null; отметка есть → её время', async () => {
    const { family, recipient, cookie } = await setup();
    expect((await feedPage(ctx, cookie)).viewedAt).toBeNull();

    const viewedAt = new Date(Date.now() - HOUR_MS);
    await setFeedMark(ctx, { family, profileId: recipient.profileId, viewedAt });

    expect((await feedPage(ctx, cookie)).viewedAt).toBe(viewedAt.toISOString());
  });

  it.each([
    ['без отметки', false],
    ['с отметкой', true],
  ])(
    'F14 T020 FR-028, contracts «Уточнения»: FD-1 состояние не меняет, %s — БД прежняя',
    async (_title, marked) => {
      const { family, recipient, cookie, entry } = await setup();
      await entry(new Date(Date.now() - HOUR_MS));
      if (marked) {
        const viewedAt = new Date(Date.now() - 2 * HOUR_MS);
        await setFeedMark(ctx, { family, profileId: recipient.profileId, viewedAt });
      }
      const before = await dbSnapshot(ctx.db);

      expect((await feedPage(ctx, cookie)).entries).toHaveLength(1);

      expect(await dbSnapshot(ctx.db)).toEqual(before);
    },
  );

  const encoded = (value: string) => Buffer.from(value, 'utf8').toString('base64url');

  it.each([
    ['?cursor=x', 'x', 'invalid_format'],
    ['время без uuid', encoded('2027-02-14T09:30:00.120Z|1'), 'invalid_format'],
    [
      'дата вне календаря',
      encoded('2027-13-45T09:30:00.120Z|10000000-0000-4000-8000-000000000000'),
      'invalid_format',
    ],
    ['129 символов', 'A'.repeat(129), 'too_big'],
  ])(
    'F14 T020 N-SEC-03: неверный курсор, %s → 400 VALIDATION_ERROR, одна ошибка поля cursor; без сессии — тоже 400',
    async (_title, cursor, code) => {
      const { cookie } = await setup();

      for (const actorCookie of [cookie, '']) {
        const response = await requestFeed(ctx, actorCookie, cursor);

        expect(response.statusCode).toBe(400);
        expect(response.json<unknown>()).toEqual({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'VALIDATION_ERROR',
            fields: [{ path: 'cursor', code }],
          },
        });
      }
    },
  );

  it('F14 T020 FR-015: без сессии → 401 UNAUTHENTICATED', async () => {
    expectEnvelope(await requestFeed(ctx, ''), 401, 'UNAUTHENTICATED');
  });
});
