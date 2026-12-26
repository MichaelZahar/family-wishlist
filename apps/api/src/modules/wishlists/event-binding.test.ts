import {
  EVENT_LIMIT,
  WISHLIST_LIMIT,
  eventSchema,
  wishlistSchema,
  type ErrorEnvelope,
  type Wishlist,
  type WishlistsResponse,
} from '@family-wishlist/shared';
import { count, eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { event, wishlist, wishlistItem } from '../../db/schema/index.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { listRow, LONG_AGO, setDay } from '../../test/archive.js';
import {
  addMember,
  addToWishlist,
  createEvent,
  createFamily,
  createTwoFamilies,
  createWish,
  createWishlist,
  resetDb,
  sessionCookie,
  type TestEvent,
  type TestFamily,
} from '../../test/factories.js';
import { expectEnvelope, type TestResponse } from '../../test/http.js';
import { dbSnapshot } from '../../test/isolation.js';

// F4 T061, L-2 и L-4 с событием. Источник: specs/003-wishlists/tasks.md T061; spec.md US5, Edge
// Cases, FR-003, FR-022, FR-030, FR-034…FR-036, FR-047; contracts/api.md L-2, L-4, `WishlistInput`,
// «Уточнения», «Примеры ошибок валидации»; research.md R-7, R-8, R-10, R-13; AC-8, AC-13; D-13,
// D-15, D-17, D-18; ✅ Q-32, ✅ Q-42, ✅ Q-44. Даты — подмена только `Date` (R-8).

const WISHLIST_KEYS = Object.keys(wishlistSchema.shape).sort();
const EVENT_KEYS = Object.keys(eventSchema.shape).sort();
const NOT_FOUND_BODY = { error: { code: 'NOT_FOUND', message: 'NOT_FOUND' } };
const UNKNOWN_ID = '00000000-0000-4000-8000-000000000000';
const DAY_MS = 86_400_000;

const NEW_EVENT = { type: 'custom', title: 'Новый год', date: '2099-12-31', yearly: false };

type Owner = { family: TestFamily; profileId: string };

function isoDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

// «Сейчас» — 05:00 UTC текущих суток: «сегодня» в UTC−12 — предыдущие сутки (R-8).
function freezeClock() {
  const real = new Date();
  const now = Date.UTC(real.getUTCFullYear(), real.getUTCMonth(), real.getUTCDate(), 5);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);

  return { today: isoDay(now - DAY_MS), yesterday: isoDay(now - 2 * DAY_MS) };
}

// Событие в ответе — объект `Event` со значениями строки БД.
function asEvent(row: TestEvent) {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    date: row.date,
    yearly: row.yearly,
    createdAt: row.createdAt.toISOString(),
  };
}

describe('F4 T061 L-2 и L-4 с событием', () => {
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

  function send(method: 'POST' | 'PUT', url: string, payload: unknown, cookie: string) {
    return ctx.app.inject({
      method,
      url,
      headers: { cookie, origin: ctx.config.appUrl },
      payload: payload as object,
    });
  }

  function postWishlist(payload: unknown, cookie: string) {
    return send('POST', '/api/wishlists', payload, cookie);
  }

  function putWishlist(wishlistId: string, payload: unknown, cookie: string) {
    return send('PUT', `/api/wishlists/${wishlistId}`, payload, cookie);
  }

  async function getWishlist(wishlistId: string, cookie: string): Promise<Wishlist> {
    const response = await ctx.app.inject({
      method: 'GET',
      url: `/api/wishlists/${wishlistId}`,
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    return response.json<Wishlist>();
  }

  async function listWishlists(cookie: string): Promise<Wishlist[]> {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/api/wishlists',
      headers: { cookie },
    });
    expect(response.statusCode).toBe(200);
    return response.json<WishlistsResponse>().wishlists;
  }

  async function actor(): Promise<{ owner: Owner; cookie: string }> {
    const { family, admin } = await createFamily(ctx);

    return {
      owner: { family, profileId: admin.profileId },
      cookie: await sessionCookie(ctx, admin),
    };
  }

  async function eventCount(): Promise<number> {
    const [row] = await ctx.db.select({ value: count() }).from(event);
    return row?.value ?? -1;
  }

  async function wishlistCount(): Promise<number> {
    const [row] = await ctx.db.select({ value: count() }).from(wishlist);
    return row?.value ?? -1;
  }

  async function boundEventId(wishlistId: string): Promise<string | null | undefined> {
    const [row] = await ctx.db
      .select({ eventId: wishlist.eventId })
      .from(wishlist)
      .where(eq(wishlist.id, wishlistId));
    return row?.eventId;
  }

  function expectWishlist(response: TestResponse, status: 200 | 201): Wishlist {
    expect(response.statusCode).toBe(status);
    const body = response.json<Wishlist>();

    expect(Object.keys(body).sort()).toEqual(WISHLIST_KEYS);
    expect(wishlistSchema.safeParse(body).success).toBe(true);
    if (body.event) expect(Object.keys(body.event).sort()).toEqual(EVENT_KEYS);

    return body;
  }

  function expectNotFound(response: TestResponse): void {
    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.json<unknown>()).toEqual(NOT_FOUND_BODY);
  }

  function expectFields(response: TestResponse, fields: { path: string; code: string }[]) {
    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(response.json<ErrorEnvelope>().error.fields).toEqual(fields);
  }

  async function fillEvents(owner: Owner, total: number) {
    for (let index = 0; index < total; index += 1) await createEvent(ctx, owner);
  }

  describe('привязка своего события (FR-003, FR-034, FR-036, AC-8)', () => {
    it('F4 T061 AC-8, FR-003: L-2 с eventId своего события → 201, event — объект Event; L-1 и L-3 его показывают', async () => {
      const { owner, cookie } = await actor();
      const own = await createEvent(ctx, { ...owner, title: 'День рождения', date: '1990-06-15' });

      const body = expectWishlist(
        await postWishlist({ title: 'На день рождения', eventId: own.id }, cookie),
        201,
      );

      expect(body.event).toEqual(asEvent(own));
      expect(await boundEventId(body.id)).toBe(own.id);
      expect((await getWishlist(body.id, cookie)).event).toEqual(asEvent(own));
      expect((await listWishlists(cookie)).find((item) => item.id === body.id)?.event).toEqual(
        asEvent(own),
      );
    });

    it('F4 T061 FR-034: к одному событию привязаны два вишлиста', async () => {
      const { owner, cookie } = await actor();
      const own = await createEvent(ctx, owner);

      const first = expectWishlist(
        await postWishlist({ title: 'Первый', eventId: own.id }, cookie),
        201,
      );
      const second = expectWishlist(
        await postWishlist({ title: 'Второй', eventId: own.id }, cookie),
        201,
      );

      expect(first.event?.id).toBe(own.id);
      expect(second.event?.id).toBe(own.id);
      const listed = await listWishlists(cookie);
      expect(listed.filter((item) => item.event?.id === own.id)).toHaveLength(2);
    });

    it('F4 T061 FR-036, R-10: L-4 без eventId отвязывает событие (полная замена)', async () => {
      const { owner, cookie } = await actor();
      const own = await createEvent(ctx, owner);
      const list = await createWishlist(ctx, { ...owner, eventId: own.id });

      const body = expectWishlist(
        await putWishlist(list.id, { title: 'Без события' }, cookie),
        200,
      );

      expect(body.event).toBeNull();
      expect(await boundEventId(list.id)).toBeNull();
      expect(await eventCount()).toBe(1);
    });

    it('F4 T061 FR-036: L-4 с eventId: null отвязывает событие', async () => {
      const { owner, cookie } = await actor();
      const own = await createEvent(ctx, owner);
      const list = await createWishlist(ctx, { ...owner, eventId: own.id });

      const body = expectWishlist(
        await putWishlist(list.id, { title: 'Без события', eventId: null }, cookie),
        200,
      );

      expect(body.event).toBeNull();
      expect(await boundEventId(list.id)).toBeNull();
    });

    it('F4 T061 FR-036, FR-022: L-4 меняет название и событие на другое своё — ответ и L-3 показывают новые значения', async () => {
      const { owner, cookie } = await actor();
      const first = await createEvent(ctx, { ...owner, title: 'Первое' });
      const second = await createEvent(ctx, { ...owner, title: 'Второе', type: 'anniversary' });
      const list = await createWishlist(ctx, { ...owner, eventId: first.id, title: 'Старое' });

      const body = expectWishlist(
        await putWishlist(list.id, { title: 'Новое', eventId: second.id }, cookie),
        200,
      );

      expect(body).toMatchObject({ id: list.id, title: 'Новое', event: asEvent(second) });
      expect(await getWishlist(list.id, cookie)).toMatchObject({
        title: 'Новое',
        event: asEvent(second),
      });
    });
  });

  describe('чужое, несуществующее и удалённое событие → 404 (AC-13, D-13, ✅ Q-42)', () => {
    async function foreignEvent(kind: 'sameFamily' | 'otherFamily') {
      const { a, b } = await createTwoFamilies(ctx);
      const owner = { family: a.family, profileId: a.admin.profileId };
      const foreign =
        kind === 'sameFamily'
          ? await createEvent(ctx, { family: a.family, profileId: a.member.profileId })
          : await createEvent(ctx, { family: b.family, profileId: b.admin.profileId });
      const own = await createEvent(ctx, owner);

      return { owner, own, foreign, cookie: await sessionCookie(ctx, a.admin) };
    }

    it.each([
      ['другого профиля семьи', 'sameFamily'],
      ['другой семьи', 'otherFamily'],
    ] as const)(
      'F4 T061 AC-13, D-13: L-2 с eventId события %s → 404, снимок БД без изменений; своё → 201',
      async (_title, kind) => {
        const { own, foreign, cookie } = await foreignEvent(kind);
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await postWishlist({ title: 'Чужое событие', eventId: foreign.id }, cookie));
        expect(await dbSnapshot(ctx.db)).toEqual(before);

        expect(
          expectWishlist(await postWishlist({ title: 'Своё', eventId: own.id }, cookie), 201).event
            ?.id,
        ).toBe(own.id);
      },
    );

    it.each([
      ['другого профиля семьи', 'sameFamily'],
      ['другой семьи', 'otherFamily'],
    ] as const)(
      'F4 T061 AC-13, D-13: L-4 с eventId события %s → 404, снимок БД без изменений; своё → 200',
      async (_title, kind) => {
        const { owner, own, foreign, cookie } = await foreignEvent(kind);
        const list = await createWishlist(ctx, { ...owner, title: 'Прежнее' });
        const before = await dbSnapshot(ctx.db);

        expectNotFound(await putWishlist(list.id, { title: 'Новое', eventId: foreign.id }, cookie));
        expect(await dbSnapshot(ctx.db)).toEqual(before);

        expect(
          expectWishlist(
            await putWishlist(list.id, { title: 'Новое', eventId: own.id }, cookie),
            200,
          ).event?.id,
        ).toBe(own.id);
      },
    );

    it('F4 T061 R-13: eventId несуществующего события → 404 в L-2 и L-4; вишлист не создан и не изменён', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, { ...owner, title: 'Прежнее' });
      const before = await dbSnapshot(ctx.db);

      expectNotFound(await postWishlist({ title: 'Новый', eventId: UNKNOWN_ID }, cookie));
      expectNotFound(await putWishlist(list.id, { title: 'Новое', eventId: UNKNOWN_ID }, cookie));
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F4 T061 R-13: eventId события, удалённого через EV-5 → 404 в L-2 и L-4; вишлист не создан и не изменён', async () => {
      const { owner, cookie } = await actor();
      const removedEvent = await createEvent(ctx, owner);
      const list = await createWishlist(ctx, { ...owner, title: 'Прежнее' });
      const removed = await ctx.app.inject({
        method: 'DELETE',
        url: `/api/events/${removedEvent.id}`,
        headers: { cookie, origin: ctx.config.appUrl },
      });
      expect(removed.statusCode).toBe(204);
      const before = await dbSnapshot(ctx.db);

      expectNotFound(await postWishlist({ title: 'Новый', eventId: removedEvent.id }, cookie));
      expectNotFound(
        await putWishlist(list.id, { title: 'Новое', eventId: removedEvent.id }, cookie),
      );
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  describe('прошедшее разовое событие (FR-047, D-18, ✅ Q-44)', () => {
    it('F4 T061 FR-047, D-18: L-2 с eventId разового события накануне «сегодня» в UTC−12 → 400 { eventId, custom }; вишлист не создан', async () => {
      const { yesterday } = freezeClock();
      const { owner, cookie } = await actor();
      const past = await createEvent(ctx, {
        ...owner,
        type: 'custom',
        date: yesterday,
        yearly: false,
      });
      const before = await dbSnapshot(ctx.db);

      expectFields(await postWishlist({ title: 'Поздно', eventId: past.id }, cookie), [
        { path: 'eventId', code: 'custom' },
      ]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F4 T061 ✅ Q-45: L-2 с eventId разового события «сегодня» в UTC−12 → 201; ежегодного с прошедшей датой → 201', async () => {
      const { today, yesterday } = freezeClock();
      const { owner, cookie } = await actor();
      const todayEvent = await createEvent(ctx, {
        ...owner,
        type: 'custom',
        date: today,
        yearly: false,
      });
      const yearlyPast = await createEvent(ctx, { ...owner, date: yesterday, yearly: true });

      expect(
        expectWishlist(
          await postWishlist({ title: 'Сегодня', eventId: todayEvent.id }, cookie),
          201,
        ).event?.id,
      ).toBe(todayEvent.id);
      expect(
        expectWishlist(
          await postWishlist({ title: 'Ежегодно', eventId: yearlyPast.id }, cookie),
          201,
        ).event?.id,
      ).toBe(yearlyPast.id);
    });

    it('F4 T061 FR-047, D-18: L-4 с новой привязкой к прошедшему разовому событию → 400 { eventId, custom }; вишлист не изменён', async () => {
      const { yesterday } = freezeClock();
      const { owner, cookie } = await actor();
      const past = await createEvent(ctx, {
        ...owner,
        type: 'custom',
        date: yesterday,
        yearly: false,
      });
      const current = await createEvent(ctx, owner);
      const list = await createWishlist(ctx, { ...owner, eventId: current.id, title: 'Прежнее' });
      const before = await dbSnapshot(ctx.db);

      expectFields(await putWishlist(list.id, { title: 'Новое', eventId: past.id }, cookie), [
        { path: 'eventId', code: 'custom' },
      ]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F4 T061 ✅ Q-44, FR-047: L-4 с текущей привязкой к прошедшему разовому событию и новым названием → 200, привязка сохранена', async () => {
      const { yesterday } = freezeClock();
      const { owner, cookie } = await actor();
      const past = await createEvent(ctx, {
        ...owner,
        type: 'custom',
        date: yesterday,
        yearly: false,
      });
      const list = await createWishlist(ctx, { ...owner, eventId: past.id, title: 'Прежнее' });

      const body = expectWishlist(
        await putWishlist(list.id, { title: 'Новое', eventId: past.id }, cookie),
        200,
      );

      expect(body).toMatchObject({ title: 'Новое', event: asEvent(past) });
      expect(await boundEventId(list.id)).toBe(past.id);
    });
  });

  describe('newEvent — событие из формы вишлиста (FR-030, R-10, ✅ Q-32)', () => {
    it('F4 T061 FR-030: L-2 с newEvent → событие создано в профиле актора и привязано одним запросом', async () => {
      const { owner, cookie } = await actor();

      const body = expectWishlist(
        await postWishlist(
          { title: 'На праздник', newEvent: { ...NEW_EVENT, title: ' Новый год ' } },
          cookie,
        ),
        201,
      );

      expect(body.event).toMatchObject(NEW_EVENT);
      const rows = await ctx.db.select().from(event);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        ...NEW_EVENT,
        id: body.event?.id,
        familyId: owner.family.id,
        profileId: owner.profileId,
      });
      expect(await boundEventId(body.id)).toBe(rows[0]?.id);
    });

    it('F4 T061 FR-030: L-4 с newEvent → событие создано и привязано вместо прежнего', async () => {
      const { owner, cookie } = await actor();
      const current = await createEvent(ctx, owner);
      const list = await createWishlist(ctx, { ...owner, eventId: current.id });

      const body = expectWishlist(
        await putWishlist(list.id, { title: 'На праздник', newEvent: NEW_EVENT }, cookie),
        200,
      );

      expect(body.event).toMatchObject(NEW_EVENT);
      expect(body.event?.id).not.toBe(current.id);
      expect(await eventCount()).toBe(2);
      expect(await boundEventId(list.id)).toBe(body.event?.id);
    });

    it('F4 T061 FR-032: newEvent разовое с прошедшей датой → 400 { newEvent.date, custom }; событий и вишлистов не добавлено', async () => {
      const { yesterday } = freezeClock();
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, { ...owner, title: 'Прежнее' });
      const before = await dbSnapshot(ctx.db);
      const newEvent = { ...NEW_EVENT, date: yesterday, yearly: false };

      expectFields(await postWishlist({ title: 'Поздно', newEvent }, cookie), [
        { path: 'newEvent.date', code: 'custom' },
      ]);
      expectFields(await putWishlist(list.id, { title: 'Поздно', newEvent }, cookie), [
        { path: 'newEvent.date', code: 'custom' },
      ]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F4 T061 R-10: eventId и newEvent вместе → 400 { newEvent, custom }; только newEvent → 201 с событием', async () => {
      const { owner, cookie } = await actor();
      const own = await createEvent(ctx, owner);

      expectFields(
        await postWishlist({ title: 'Оба', eventId: own.id, newEvent: NEW_EVENT }, cookie),
        [{ path: 'newEvent', code: 'custom' }],
      );
      expect(await wishlistCount()).toBe(0);

      // Контроль: без eventId тот же newEvent создаётся и привязывается.
      expect(
        expectWishlist(await postWishlist({ title: 'Оба', newEvent: NEW_EVENT }, cookie), 201)
          .event,
      ).toMatchObject(NEW_EVENT);
    });

    it('F4 T061 R-7, D-17: newEvent при 50 событиях → 409 EVENT_LIMIT_REACHED; вишлист не создан и не изменён', async () => {
      const { owner, cookie } = await actor();
      await fillEvents(owner, EVENT_LIMIT);
      const list = await createWishlist(ctx, { ...owner, title: 'Прежнее' });
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(
        await postWishlist({ title: 'Новый', newEvent: NEW_EVENT }, cookie),
        409,
        'EVENT_LIMIT_REACHED',
      );
      expectEnvelope(
        await putWishlist(list.id, { title: 'Новое', newEvent: NEW_EVENT }, cookie),
        409,
        'EVENT_LIMIT_REACHED',
      );
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });

    it('F4 T061 R-7, R-10, D-15: L-2 с newEvent при 50 вишлистах → 409 WISHLIST_LIMIT_REACHED, событие не создано; после освобождения места — 201 с событием', async () => {
      const { owner, cookie } = await actor();
      const lists = [];
      for (let index = 0; index < WISHLIST_LIMIT; index += 1) {
        lists.push(await createWishlist(ctx, owner));
      }
      const before = await dbSnapshot(ctx.db);

      expectEnvelope(
        await postWishlist({ title: 'Пятьдесят первый', newEvent: NEW_EVENT }, cookie),
        409,
        'WISHLIST_LIMIT_REACHED',
      );
      expect(await dbSnapshot(ctx.db)).toEqual(before);
      expect(await eventCount()).toBe(0);

      // Контроль: место освободилось — тот же запрос создаёт вишлист и событие.
      await ctx.db.delete(wishlist).where(eq(wishlist.id, lists[0]!.id));
      const body = expectWishlist(
        await postWishlist({ title: 'Пятьдесят первый', newEvent: NEW_EVENT }, cookie),
        201,
      );
      expect(body.event).toMatchObject(NEW_EVENT);
      expect(await eventCount()).toBe(1);
    });

    it('F4 T061 D-17: newEvent — лимит событий по профилю: 50 событий другого участника семьи не мешают', async () => {
      const { family, admin } = await createFamily(ctx);
      const member = await addMember(ctx, family);
      await fillEvents({ family, profileId: admin.profileId }, EVENT_LIMIT);

      const body = expectWishlist(
        await postWishlist(
          { title: 'Свой', newEvent: NEW_EVENT },
          await sessionCookie(ctx, member),
        ),
        201,
      );

      expect(body.event).toMatchObject(NEW_EVENT);
    });
  });

  // spec.md Edge Cases, EC-15: вишлист с прошедшим разовым событием остаётся рабочим; отвязанное
  // прошедшее событие снова не привязывается (FR-047, D-18, ✅ Q-44).
  describe('вишлист с прошедшим разовым событием (EC-15)', () => {
    it('F4 EC-15, ✅ Q-44: L-7 и L-8 у вишлиста, привязанного к прошедшему разовому событию → 204; привязка сохранена', async () => {
      const { yesterday } = freezeClock();
      const { owner, cookie } = await actor();
      const past = await createEvent(ctx, {
        ...owner,
        type: 'custom',
        date: yesterday,
        yearly: false,
      });
      const list = await createWishlist(ctx, { ...owner, eventId: past.id });
      const kept = await createWish(ctx, owner);
      const removed = await createWish(ctx, owner);
      await addToWishlist(ctx, {
        wishlistId: list.id,
        wishId: removed.id,
        familyId: owner.family.id,
      });

      const added = await send(
        'POST',
        `/api/wishlists/${list.id}/wishes`,
        { wishIds: [kept.id] },
        cookie,
      );
      expect(added.statusCode, added.body).toBe(204);
      const excluded = await ctx.app.inject({
        method: 'DELETE',
        url: `/api/wishlists/${list.id}/wishes/${removed.id}`,
        headers: { cookie, origin: ctx.config.appUrl },
      });
      expect(excluded.statusCode, excluded.body).toBe(204);

      const items = await ctx.db
        .select({ wishId: wishlistItem.wishId })
        .from(wishlistItem)
        .where(eq(wishlistItem.wishlistId, list.id));
      expect(items.map((item) => item.wishId)).toEqual([kept.id]);
      expect(await boundEventId(list.id)).toBe(past.id);
    });

    it('F4 EC-15, FR-047, D-18: L-4 отвязывает прошедшее разовое событие → 200; повторная привязка того же события → 400 { eventId, custom }, привязки нет', async () => {
      const { yesterday } = freezeClock();
      const { owner, cookie } = await actor();
      const past = await createEvent(ctx, {
        ...owner,
        type: 'custom',
        date: yesterday,
        yearly: false,
      });
      const list = await createWishlist(ctx, { ...owner, eventId: past.id, title: 'Прежнее' });

      const unbound = expectWishlist(
        await putWishlist(list.id, { title: 'Прежнее', eventId: null }, cookie),
        200,
      );
      expect(unbound.event).toBeNull();
      const before = await dbSnapshot(ctx.db);

      expectFields(await putWishlist(list.id, { title: 'Прежнее', eventId: past.id }, cookie), [
        { path: 'eventId', code: 'custom' },
      ]);
      expect(await boundEventId(list.id)).toBeNull();
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  // spec.md Edge Cases, EC-21: `eventId` не в формате UUID отклоняет схема тела — 400, а не 404.
  describe('eventId не в формате UUID (EC-21)', () => {
    it('F4 EC-21: L-2 и L-4 с eventId "not-a-uuid" → 400 { eventId, invalid_format }; БД без изменений', async () => {
      const { owner, cookie } = await actor();
      const list = await createWishlist(ctx, { ...owner, title: 'Прежнее' });
      const before = await dbSnapshot(ctx.db);

      expectFields(await postWishlist({ title: 'Новый', eventId: 'not-a-uuid' }, cookie), [
        { path: 'eventId', code: 'invalid_format' },
      ]);
      expectFields(await putWishlist(list.id, { title: 'Новое', eventId: 'not-a-uuid' }, cookie), [
        { path: 'eventId', code: 'invalid_format' },
      ]);
      expect(await dbSnapshot(ctx.db)).toEqual(before);
    });
  });

  // --- Находки финального ревью S-6, S-5 (specs/003-wishlists/tasks.md T083; research.md R-13;
  // data-model.md D-13, D-14). Чередование транзакций задаётся детерминированно: удерживающая
  // транзакция теста держит блокировку строки, запросы приложения встают в очередь, тест ждёт по
  // `pg_stat_activity`, пока они не начнут ждать, и только затем фиксирует удерживающую транзакцию.
  // Очередь ожидания блокировки строки в PostgreSQL — по порядку прихода (блокировка кортежа).

  describe('гонки привязки события (S-6, S-5)', () => {
    const RACE_TIMEOUT_MS = 20_000;

    // Ждём, пока `waiters` сеансов базы ждут блокировку; иначе — провал с числом.
    async function waitForLockWaiters(waiters: number): Promise<void> {
      const deadline = Date.now() + 5_000;
      let current = 0;
      while (Date.now() < deadline) {
        const result = await ctx.db.execute<{ waiting: number }>(
          sql`SELECT count(*)::int AS waiting FROM pg_stat_activity
              WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        current = result.rows[0]?.waiting ?? 0;
        if (current >= waiters) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`ждут блокировку ${current} сеансов, ожидалось ${waiters}`);
    }

    it(
      'F4 S-6, R-13, D-13: L-2 с eventId события, удаление которого не зафиксировано — после фиксации удаления 404, не 500; вишлист не создан',
      async () => {
        const { owner, cookie } = await actor();
        const own = await createEvent(ctx, owner);
        let pending: Promise<TestResponse> | undefined;

        await ctx.db.transaction(async (tx) => {
          await tx.delete(event).where(eq(event.id, own.id));
          // L-2 читает событие, пока удаление не зафиксировано, и встаёт в очередь за ним.
          pending = postWishlist({ title: 'Гонка с удалением', eventId: own.id }, cookie);
          await waitForLockWaiters(1);
        });
        const response = await pending!;

        expectNotFound(response);
        expect(await wishlistCount()).toBe(0);
      },
      RACE_TIMEOUT_MS,
    );

    it(
      'F4 S-5, D-14: L-4 с текущей привязкой и одновременный EV-5 того же события — без взаимной блокировки: EV-5 → 204, L-4 → 200 или 404, у вишлиста event: null',
      async () => {
        const { owner, cookie } = await actor();
        const own = await createEvent(ctx, owner);
        const list = await createWishlist(ctx, { ...owner, eventId: own.id, title: 'Прежнее' });
        let update: Promise<TestResponse> | undefined;
        let remove: Promise<TestResponse> | undefined;

        // Чередование находки: L-4 держит строку вишлиста и просит событие; EV-5 держит событие
        // и через ON DELETE SET NULL просит строку вишлиста.
        await ctx.db.transaction(async (tx) => {
          await tx.execute(sql`SELECT id FROM wishlist WHERE id = ${list.id} FOR NO KEY UPDATE`);
          update = putWishlist(list.id, { title: 'Новое', eventId: own.id }, cookie);
          await waitForLockWaiters(1);
          remove = ctx.app.inject({
            method: 'DELETE',
            url: `/api/events/${own.id}`,
            headers: { cookie, origin: ctx.config.appUrl },
          });
          await waitForLockWaiters(2);
        });
        const [updated, removed] = await Promise.all([update!, remove!]);

        // Взаимная блокировка (40P01) даёт 500 одному из запросов.
        expect(removed.statusCode, `EV-5: ${removed.body}`).toBe(204);
        expect([200, 404], `L-4: ${updated.body}`).toContain(updated.statusCode);
        expect(await boundEventId(list.id)).toBeNull();
        expect(await eventCount()).toBe(0);
      },
      RACE_TIMEOUT_MS,
    );
  });

  // F9 T020. Источник: specs/011-gift-history/tasks.md T020; spec.md FR-002, FR-003, FR-006, FR-007,
  // US1.5; data-model.md, «Кто меняет начало отсчёта»; contracts/api.md, L-1…L-4; AC-3, D-48.
  describe('F9 T020: начало отсчёта и день архива (R-1, R-6)', () => {
    const TODAY = '2027-03-01';
    const ONCE = { type: 'custom', title: 'Разовое', date: '2027-03-15', yearly: false } as const;

    async function dated() {
      setDay(TODAY);
      const { family, admin } = await createFamily(ctx);
      // Cookie создаётся после сдвига времени.
      const login = () => sessionCookie(ctx, admin);

      return { owner: { family, profileId: admin.profileId }, cookie: await login(), login };
    }

    // Ответ L-1, L-3 и строка БД согласованы (FR-006).
    async function expectCount(
      id: string,
      cookie: string,
      { countFrom, archivesOn }: { countFrom: string; archivesOn: string | null },
    ) {
      expect(await listRow(ctx, id)).toMatchObject({ countFrom, status: 'active' });
      if (archivesOn !== null) {
        expect(await listRow(ctx, id)).toMatchObject({ archiveOn: archivesOn });
      }
      expect(await getWishlist(id, cookie)).toMatchObject({ archivesOn, archive: null });
      expect((await listWishlists(cookie)).find((list) => list.id === id)).toMatchObject({
        archivesOn,
        archive: null,
      });
    }

    it.each([
      ['разовое впереди', { date: '2027-03-15', yearly: false }, '2027-03-22'],
      ['разовое сегодня', { date: TODAY, yearly: false }, '2027-03-08'],
      ['ежегодное впереди', { date: '1990-03-15', yearly: true }, '2027-03-22'],
      ['ежегодное вчера — следующий год', { date: '1990-02-28', yearly: true }, '2028-03-06'],
      ['ежегодное 29 февраля', { date: '2020-02-29', yearly: true }, '2028-03-07'],
    ])(
      'F9 T020 FR-002, FR-006: L-2 и L-4 с eventId, %s — отсчёт от «сегодня», archivesOn в ответе, L-1 и L-3',
      async (_case, date, archivesOn) => {
        const { owner, cookie } = await dated();
        const own = await createEvent(ctx, { ...owner, ...date });
        const plain = await createWishlist(ctx, { ...owner, countFrom: LONG_AGO });

        const created = expectWishlist(
          await postWishlist({ title: 'Новый', eventId: own.id }, cookie),
          201,
        );
        const bound = expectWishlist(
          await putWishlist(plain.id, { title: 'Привязан', eventId: own.id }, cookie),
          200,
        );

        for (const list of [created, bound]) {
          expect(list).toMatchObject({ archivesOn, archive: null });
          await expectCount(list.id, cookie, { countFrom: TODAY, archivesOn });
        }
      },
    );

    it('F9 T020 FR-002, FR-006: L-2 и L-4 с newEvent — отсчёт от «сегодня», archivesOn в ответе', async () => {
      const { owner, cookie } = await dated();
      const plain = await createWishlist(ctx, { ...owner, countFrom: LONG_AGO });

      const created = expectWishlist(
        await postWishlist({ title: 'Новый', newEvent: ONCE }, cookie),
        201,
      );
      const bound = expectWishlist(
        await putWishlist(plain.id, { title: 'Привязан', newEvent: ONCE }, cookie),
        200,
      );

      for (const list of [created, bound]) {
        expect(list.archivesOn).toBe('2027-03-22');
        await expectCount(list.id, cookie, { countFrom: TODAY, archivesOn: '2027-03-22' });
      }
    });

    it('F9 T020 FR-002: «сегодня» отсчёта — дата в UTC−12, а не в UTC', async () => {
      const { owner, login } = await dated();
      const own = await createEvent(ctx, { ...owner, date: TODAY, yearly: false });
      // 2027-03-02 05:00 UTC — ещё 2027-03-01 в UTC−12.
      vi.setSystemTime(new Date('2027-03-02T05:00:00.000Z'));
      const cookie = await login();

      const body = expectWishlist(
        await postWishlist({ title: 'Новый', eventId: own.id }, cookie),
        201,
      );

      expect(body.archivesOn).toBe('2027-03-08');
      expect(await listRow(ctx, body.id)).toMatchObject({ countFrom: TODAY });
    });

    it('F9 T020 FR-003, US1.5: L-4 с прежним событием, с тем же или новым названием — count_from и день архива прежние', async () => {
      const { owner, cookie } = await dated();
      const own = await createEvent(ctx, { ...owner, date: '1990-02-25', yearly: true });
      // Новый отсчёт, с 1 марта, дал бы наступление 2028 года.
      const list = await createWishlist(ctx, {
        ...owner,
        title: 'Прежнее',
        eventId: own.id,
        countFrom: '2027-02-20',
      });

      for (const title of ['Прежнее', 'Новое']) {
        const body = expectWishlist(
          await putWishlist(list.id, { title, eventId: own.id }, cookie),
          200,
        );
        expect(body).toMatchObject({ title, archivesOn: '2027-03-04' });
        await expectCount(list.id, cookie, { countFrom: '2027-02-20', archivesOn: '2027-03-04' });
      }
    });

    it('F9 T020 FR-003, D-48: L-4 с прежним разовым событием, которое прошло, — день архива не отодвигается', async () => {
      const { owner, cookie } = await dated();
      const own = await createEvent(ctx, { ...owner, date: '2026-03-01', yearly: false });
      const list = await createWishlist(ctx, {
        ...owner,
        eventId: own.id,
        countFrom: '2027-02-25',
      });

      const body = expectWishlist(
        await putWishlist(list.id, { title: 'Новое', eventId: own.id }, cookie),
        200,
      );

      expect(body.archivesOn).toBe('2027-03-04');
      await expectCount(list.id, cookie, { countFrom: '2027-02-25', archivesOn: '2027-03-04' });
    });

    it('F9 T020 FR-003, AC-3: L-4 на другое событие с той же датой — отсчёт заново', async () => {
      const { owner, cookie } = await dated();
      const past = { ...owner, date: '1990-02-25', yearly: true };
      const first = await createEvent(ctx, past);
      const second = await createEvent(ctx, past);
      const list = await createWishlist(ctx, {
        ...owner,
        eventId: first.id,
        countFrom: '2027-02-20',
      });

      const body = expectWishlist(
        await putWishlist(list.id, { title: 'Новое', eventId: second.id }, cookie),
        200,
      );

      expect(list.archiveOn).toBe('2027-03-04');
      expect(body.archivesOn).toBe('2028-03-03');
      await expectCount(list.id, cookie, { countFrom: TODAY, archivesOn: '2028-03-03' });
    });

    it('F9 T020 FR-003, FR-007: отвязка в L-4 — archivesOn null, архива нет и через год; повторная привязка того же события — отсчёт заново', async () => {
      const { owner, cookie, login } = await dated();
      const own = await createEvent(ctx, { ...owner, date: '1990-02-25', yearly: true });
      const list = await createWishlist(ctx, {
        ...owner,
        eventId: own.id,
        countFrom: '2027-02-20',
      });

      const unbound = expectWishlist(
        await putWishlist(list.id, { title: 'Без события' }, cookie),
        200,
      );
      expect(unbound).toMatchObject({ event: null, archivesOn: null, archive: null });

      setDay('2028-03-01');
      const later = await login();
      expect(await getWishlist(list.id, later)).toMatchObject({ archivesOn: null, archive: null });

      const bound = expectWishlist(
        await putWishlist(list.id, { title: 'С событием', eventId: own.id }, later),
        200,
      );
      expect(bound.archivesOn).toBe('2029-03-04');
      await expectCount(list.id, later, { countFrom: '2028-03-01', archivesOn: '2029-03-04' });
    });

    it('F9 T020 FR-006, FR-007: L-2 без события — archivesOn null', async () => {
      const { cookie } = await dated();

      expect(expectWishlist(await postWishlist({ title: 'Просто' }, cookie), 201)).toMatchObject({
        archivesOn: null,
        archive: null,
      });
    });

    it('F9 T020 FR-009: L-4 с eventId события, чей другой вишлист в архиве, — архивный не изменён, у нового свой день', async () => {
      const { owner, cookie } = await dated();
      const own = await createEvent(ctx, { ...owner, date: '1990-02-10', yearly: true });
      const archived = await createWishlist(ctx, {
        ...owner,
        archived: { eventTitle: own.title, eventDate: '2027-02-10' },
      });

      const body = expectWishlist(
        await postWishlist({ title: 'На следующий год', eventId: own.id }, cookie),
        201,
      );

      expect(body.archivesOn).toBe('2028-02-17');
      expect(await listRow(ctx, archived.id)).toEqual(archived);
    });
  });
});
