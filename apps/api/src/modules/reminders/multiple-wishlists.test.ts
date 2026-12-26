import type { SharedWishlistsResponse } from '@family-wishlist/shared';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  createEvent,
  createFamily,
  createWishlist,
  resetDb,
  sessionCookie,
  shareWishlist,
  type TestEvent,
  type TestUser,
  type TestWishlist,
} from '../../test/factories.js';
import { get, send } from '../../test/family-requests.js';
import { hide, remindersAt, shown } from '../../test/reminder-requests.js';
import {
  ARCHIVE_DAY,
  createDatedList,
  LONG_AGO,
  setDay,
  statusOf,
  visit,
} from '../../test/archive.js';

// F15 T056, RM-1 и RM-2 при нескольких вишлистах события. Источник: specs/008-event-reminders/tasks.md
// T056; spec.md US6 (сценарии 1–4), FR-015, FR-021, FR-029, SC-006, AC-10; contracts/api.md, «Типы»;
// research.md R-2, R-7. А открывает и закрывает вишлисты через L-12 и L-13, Б скрывает через RM-2.

// EV-4 отклоняет прошедшие даты по часам сервера (D-16), поэтому даты — далеко в будущем.
const EVENT_DATE = '2099-03-19';
const DAY_14 = '2099-03-05';
const DAY_3 = '2099-03-16';

type Setup = {
  boris: TestUser;
  cookies: { anna: string; boris: string };
  event: TestEvent;
  // Б открыты `first`, затем `second`; `third` не открыт.
  first: TestWishlist;
  second: TestWishlist;
  third: TestWishlist;
};

describe('F15 T056 RM-1, RM-2: несколько вишлистов одного события', () => {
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
    const anna = await addMember(ctx, family, { displayName: 'Анна' });
    const boris = await addMember(ctx, family, { displayName: 'Борис' });
    const event = await createEvent(ctx, {
      family,
      profileId: anna.profileId,
      type: 'custom',
      title: 'Новоселье',
      date: EVENT_DATE,
      yearly: false,
    });
    const list = (title: string, createdAt: string) =>
      createWishlist(ctx, {
        family,
        profileId: anna.profileId,
        eventId: event.id,
        title,
        createdAt: new Date(createdAt),
      });
    // Порядок создания обратен порядку открытия: ссылки идут по времени открытия (R-7).
    const second = await list('Посуда', '2026-01-01T10:00:00.000Z');
    const first = await list('Книги', '2026-01-02T10:00:00.000Z');
    const third = await list('Секретный список', '2026-01-03T10:00:00.000Z');
    const open = ({ id }: TestWishlist, createdAt: string) =>
      shareWishlist(ctx, {
        family,
        wishlistId: id,
        profileId: boris.profileId,
        createdAt: new Date(createdAt),
      });
    await open(first, '2026-02-01T10:00:00.000Z');
    await open(second, '2026-02-02T10:00:00.000Z');

    return {
      boris,
      cookies: { anna: await sessionCookie(ctx, anna), boris: await sessionCookie(ctx, boris) },
      event,
      first,
      second,
      third,
    };
  }

  // Ровно одно напоминание события с этими вишлистами в этом порядке.
  function reminderOf({ event }: Setup, daysLeft: number, lists: TestWishlist[]) {
    return [
      {
        eventId: event.id,
        eventTitle: 'Новоселье',
        yearly: false,
        occurrenceDate: EVENT_DATE,
        daysLeft,
        ownerDisplayName: 'Анна',
        wishlists: lists.map(({ id, title }) => ({ id, title })),
      },
    ];
  }

  async function openThird({ cookies, third, boris }: Setup): Promise<void> {
    const response = await send(
      ctx,
      'POST',
      `/api/wishlists/${third.id}/shares`,
      { profileIds: [boris.profileId] },
      { cookie: cookies.anna },
    );
    expect(response.statusCode, response.body).toBe(204);
  }

  async function hideAt({ cookies, event }: Setup, today: string): Promise<void> {
    const response = await hide(ctx, event.id, shown(today, EVENT_DATE), {
      cookie: cookies.boris,
    });
    expect(response.statusCode, response.body).toBe(204);
    expect(await remindersAt(ctx, cookies.boris, today)).toEqual([]);
  }

  it('F15 T056 US6.1, FR-015, FR-029, SC-006, AC-10: два из трёх вишлистов события открыты → одно напоминание, два вишлиста, открытый последним — первым; третьего в ответе нет', async () => {
    const fixture = await setup();
    const { cookies, first, second, third } = fixture;

    const response = await get(ctx, `/api/reminders?today=${DAY_14}`, cookies.boris);

    expect(response.statusCode).toBe(200);
    expect(response.json<unknown>()).toEqual({
      reminders: reminderOf(fixture, 14, [second, first]),
    });
    expect(response.body).not.toContain(third.id);
    expect(response.body).not.toContain(third.title);
  });

  it('F15 T056 US6.2, FR-015: отзыв доступа к одному из двух вишлистов (L-13) → напоминание остаётся со вторым', async () => {
    const fixture = await setup();
    const { boris, cookies, first, second } = fixture;
    expect(await remindersAt(ctx, cookies.boris, DAY_14)).toEqual(
      reminderOf(fixture, 14, [second, first]),
    );

    const revoked = await send(
      ctx,
      'DELETE',
      `/api/wishlists/${second.id}/shares/${boris.profileId}`,
      undefined,
      { cookie: cookies.anna },
    );
    expect(revoked.statusCode, revoked.body).toBe(204);

    expect(await remindersAt(ctx, cookies.boris, DAY_14)).toEqual(reminderOf(fixture, 14, [first]));
  });

  it('F15 T056 US6.3, FR-021, ✅ Q-80: скрыто за 14 дней, затем открыт третий вишлист (L-12) → за 14 дней напоминания нет; за 3 дня — одно с тремя вишлистами, третий первым', async () => {
    const fixture = await setup();
    const { cookies, first, second, third } = fixture;
    await hideAt(fixture, DAY_14);

    await openThird(fixture);

    expect(await remindersAt(ctx, cookies.boris, DAY_14)).toEqual([]);
    expect(await remindersAt(ctx, cookies.boris, DAY_3)).toEqual(
      reminderOf(fixture, 3, [third, second, first]),
    );
  });

  it('F15 T056 US6.4, FR-021, ✅ Q-79, ✅ Q-80: скрыто за 3 дня, затем открыт третий вишлист (L-12) → напоминания нет, в SH-1 третий вишлист есть', async () => {
    const fixture = await setup();
    const { cookies, first, second, third } = fixture;
    await hideAt(fixture, DAY_3);

    await openThird(fixture);

    expect(await remindersAt(ctx, cookies.boris, DAY_3)).toEqual([]);
    const shared = await get(ctx, '/api/shared-wishlists', cookies.boris);
    expect(shared.statusCode).toBe(200);
    expect(shared.json<SharedWishlistsResponse>().wishlists.map(({ id }) => id)).toEqual([
      third.id,
      second.id,
      first.id,
    ]);
  });

  // F9 T048. Источник: specs/011-gift-history/tasks.md T048; spec.md US6.3, FR-040; AC-10, SC-007.
  it('F9 T048 US6.3, AC-10, FR-040, SC-007: вишлист ежегодного события ушёл в архив → через год RM-1 пуст; новый вишлист того же события → напоминание только с ним', async () => {
    try {
      setDay(LONG_AGO);
      const { family } = await createFamily(ctx);
      const anna = await addMember(ctx, family, { displayName: 'Анна' });
      const boris = await addMember(ctx, family, { displayName: 'Борис' });
      const { list, event } = await createDatedList(ctx, {
        family,
        profileId: anna.profileId,
        title: 'Прошлый год',
        eventDate: '1990-03-15',
        yearly: true,
        recipients: [boris],
      });
      // Контроль: до архива вишлист — основание.
      const before = await remindersAt(ctx, await sessionCookie(ctx, boris), '2027-03-10');
      expect(before.map(({ wishlists }) => wishlists.map(({ id }) => id))).toEqual([[list.id]]);

      setDay(ARCHIVE_DAY);
      await visit(ctx, anna);
      expect(await statusOf(ctx, list.id)).toBe('archived');

      const nextYear = '2028-03-10';
      setDay(nextYear);
      const cookie = await sessionCookie(ctx, boris);
      expect(await remindersAt(ctx, cookie, nextYear)).toEqual([]);

      const fresh = await createWishlist(ctx, {
        family,
        profileId: anna.profileId,
        eventId: event!.id,
        title: 'Новый год',
        countFrom: ARCHIVE_DAY,
      });
      await shareWishlist(ctx, { family, wishlistId: fresh.id, profileId: boris.profileId });
      expect(await remindersAt(ctx, cookie, nextYear)).toMatchObject([
        {
          eventId: event!.id,
          occurrenceDate: '2028-03-15',
          wishlists: [{ id: fresh.id, title: 'Новый год' }],
        },
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});
