import type { Wishlist } from '@family-wishlist/shared';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestApp, type TestApp } from '../../test/app.js';
import {
  ARCHIVE_DAY,
  createDatedList,
  DAY_BEFORE,
  dayEnd,
  dayStart,
  giftState,
  LONG_AGO,
  setDay,
  setTime,
  statusOf,
  visit,
  visitWith,
} from '../../test/archive.js';
import {
  addMember,
  createChildProfile,
  createEvent,
  createFamily,
  createReservation,
  createWish,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { get, send } from '../../test/family-requests.js';
import { guestSend } from '../../test/guest-reservation-requests.js';
import type { TestResponse } from '../../test/http.js';
import { addDays, nextOccurrence } from '../events/occurrence.js';

// F9 T020, выпуск и видимость дня архива. Источник: specs/011-gift-history/tasks.md T020; spec.md
// FR-006, FR-008, US1.4, US1.8, US1.9; research.md R-2, R-13; contracts/api.md, «Уточнения»; AC-3,
// AC-9, AC-12; D-44, D-48. День миграции в тестовой БД — «сегодня» её часов: значение по умолчанию
// столбцов вычисляет Postgres. Строки до выпуска вставлены без столбцов F9, как у прежнего кода.

describe('F9 T020: выпуск F9 и день архива', () => {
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

  function ok<T>(response: TestResponse): T {
    expect(response.statusCode, response.body).toBe(200);
    return response.json<T>();
  }

  async function read<T>(user: TestUser, url: string): Promise<T> {
    return ok<T>(await get(ctx, url, await sessionCookie(ctx, user)));
  }

  async function dbToday(): Promise<string> {
    const { rows } = await ctx.db.$client.query<{ day: string }>(
      `SELECT to_char((now() AT TIME ZONE 'Etc/GMT+12')::date, 'YYYY-MM-DD') AS day`,
    );
    return rows[0]!.day;
  }

  // Вишлист прежней версии: столбцы F9 — по умолчанию.
  async function legacyList(family: TestFamily, profileId: string, eventId: string | null) {
    const { rows } = await ctx.db.$client.query<{ id: string }>(
      `INSERT INTO wishlist (family_id, owner_profile_id, title, event_id)
       VALUES ($1, $2, 'До выпуска', $3) RETURNING id`,
      [family.id, profileId, eventId],
    );
    return rows[0]!.id;
  }

  it('F9 T020 US1.9, AC-12, FR-008, D-48: вишлисты до выпуска в день выпуска активны; разовое год назад — архив через 7 дней, ежегодное — через 7 дней после следующего наступления; без события — никогда', async () => {
    const { family, admin } = await createFamily(ctx);
    const giver = await addMember(ctx, family);
    const by = { family, profileId: admin.profileId };
    const released = await dbToday();
    const past = await createEvent(ctx, { ...by, date: addDays(released, -365), yearly: false });
    // Вчерашнее ежегодное: следующее наступление — почти через год.
    const yearly = {
      date: addDays(released, -1).replace(/^\d{4}/, '1992'),
      yearly: true,
    };
    const anniversary = await createEvent(ctx, { ...by, ...yearly });
    const ids = {
      once: await legacyList(family, admin.profileId, past.id),
      yearly: await legacyList(family, admin.profileId, anniversary.id),
      plain: await legacyList(family, admin.profileId, null),
    };
    const wish = await createWish(ctx, by);
    await ctx.db.$client.query(
      `INSERT INTO wishlist_item (wishlist_id, wish_id, family_id, position) VALUES ($1, $2, $3, 1)`,
      [ids.once, wish.id, family.id],
    );
    await ctx.db.$client.query(
      `INSERT INTO wishlist_share (family_id, wishlist_id, recipient_profile_id) VALUES ($1, $2, $3)`,
      [family.id, ids.once, giver.profileId],
    );
    await createReservation(ctx, { wish, reserver: giver });
    const onceDay = addDays(released, 7);
    const yearlyDay = addDays(nextOccurrence(yearly, released)!, 7);

    // День выпуска.
    setDay(released);
    const shown = async (id: string) => {
      const { archivesOn, archive } = await read<Wishlist>(admin, `/api/wishlists/${id}`);
      return { archivesOn, archived: archive !== null };
    };
    expect(await shown(ids.once)).toEqual({ archivesOn: onceDay, archived: false });
    expect(await shown(ids.yearly)).toEqual({ archivesOn: yearlyDay, archived: false });
    expect(await shown(ids.plain)).toEqual({ archivesOn: null, archived: false });

    // Последняя миллисекунда шестого дня — активен; седьмой день — в архиве.
    setTime(dayEnd(addDays(onceDay, -1)));
    expect(await shown(ids.once)).toEqual({ archivesOn: onceDay, archived: false });
    setTime(dayStart(onceDay));
    expect(await shown(ids.once)).toEqual({ archivesOn: null, archived: true });
    expect(await shown(ids.yearly)).toEqual({ archivesOn: yearlyDay, archived: false });
    // R-2: `added_on` и доступ прежних строк — не позже дня выпуска, срок FR-015 выдержан.
    expect(await giftState(ctx, wish.id)).toBe('gifted');

    setTime(dayEnd(addDays(yearlyDay, -1)));
    expect(await shown(ids.yearly)).toEqual({ archivesOn: yearlyDay, archived: false });
    setTime(dayStart(yearlyDay));
    expect(await shown(ids.yearly)).toEqual({ archivesOn: null, archived: true });
    expect(await shown(ids.plain)).toEqual({ archivesOn: null, archived: false });
  });

  it('F9 T020 FR-008: первый запрос через месяц после выпуска — день архива считается от дня выпуска', async () => {
    const { family, admin } = await createFamily(ctx);
    const released = await dbToday();
    const past = await createEvent(ctx, {
      family,
      profileId: admin.profileId,
      date: addDays(released, -365),
      yearly: false,
    });
    const id = await legacyList(family, admin.profileId, past.id);

    setDay(addDays(released, 30));
    await visit(ctx, admin);

    const { rows } = await ctx.db.$client.query(
      `SELECT status, to_char(archive_on, 'YYYY-MM-DD') AS day FROM wishlist WHERE id = $1`,
      [id],
    );
    expect(rows).toEqual([{ status: 'archived', day: addDays(released, 7) }]);
  });

  async function shared() {
    setDay(LONG_AGO);
    const { family, admin } = await createFamily(ctx);
    const giver = await addMember(ctx, family);
    const child = await createChildProfile(ctx, family, admin, 'Маша');
    const wish = await createWish(ctx, { family, profileId: child.profileId });
    const dated = await createDatedList(ctx, {
      family,
      profileId: child.profileId,
      wishes: [wish],
      recipients: [giver],
      link: true,
    });
    setDay(DAY_BEFORE);

    return { family, admin, giver, child, wish, ...dated };
  }

  it('F9 T020 FR-006: archivesOn видят управляющий в L-1 и L-3; в SH-1, SH-2 и G-1 дня архива нет', async () => {
    const { admin, giver, child, list, link } = await shared();
    const cookie = await sessionCookie(ctx, admin);
    const asChild = { cookie, origin: null, profileId: child.profileId };

    const listed = ok<{ wishlists: Wishlist[] }>(
      await send(ctx, 'GET', '/api/wishlists', undefined, asChild),
    );
    expect(listed.wishlists).toMatchObject([{ id: list.id, archivesOn: ARCHIVE_DAY }]);
    expect(
      ok<Wishlist>(await send(ctx, 'GET', `/api/wishlists/${list.id}`, undefined, asChild)),
    ).toMatchObject({ archivesOn: ARCHIVE_DAY });

    const giverCookie = await sessionCookie(ctx, giver);
    const others = [
      await get(ctx, '/api/shared-wishlists', giverCookie),
      await get(ctx, `/api/shared-wishlists/${list.id}`, giverCookie),
      await guestSend(ctx, 'GET', '/api/public/wishlist', { token: link!.token }),
    ];
    for (const response of others) {
      const body = JSON.stringify(ok(response));
      // Контроль: вишлист в ответе есть.
      expect(body).toContain(list.title);
      expect(body).not.toMatch(/archivesOn|archiveOn|countFrom/);
      expect(body).not.toContain(ARCHIVE_DAY);
    }
  });

  it('F9 T020 US1.4, US1.8, AC-3, AC-9: владелец меняет дату накануне — вишлист переживает прежний день архива; после архива правка и удаление события снимок не меняют', async () => {
    setDay(LONG_AGO);
    const { family, admin } = await createFamily(ctx);
    const { list, event } = await createDatedList(ctx, {
      family,
      profileId: admin.profileId,
      eventTitle: 'Именины',
      eventDate: '1990-03-15',
      yearly: true,
    });
    const change = async (method: 'PUT' | 'DELETE', payload?: object) =>
      send(ctx, method, `/api/events/${event!.id}`, payload, {
        cookie: await sessionCookie(ctx, admin),
      });
    const input = { type: 'custom', title: 'Именины', date: '1990-03-20', yearly: true };

    setDay(DAY_BEFORE);
    // 20 марта уже прошло: отсчёт с 21-го даёт 2028 год (D-48).
    ok(await change('PUT', input));
    setDay(ARCHIVE_DAY);
    await visit(ctx, admin);
    expect(await statusOf(ctx, list.id)).toBe('active');
    setTime(dayStart('2028-03-27'));
    const archive = { eventTitle: 'Именины', eventDate: '2028-03-20' };
    expect(await read<Wishlist>(admin, `/api/wishlists/${list.id}`)).toMatchObject({ archive });

    ok(await change('PUT', { ...input, title: 'Другое', date: '1990-05-01' }));
    expect(await read<Wishlist>(admin, `/api/wishlists/${list.id}`)).toMatchObject({ archive });
    expect((await change('DELETE')).statusCode).toBe(204);
    expect(await read<Wishlist>(admin, `/api/wishlists/${list.id}`)).toMatchObject({
      event: null,
      archive,
    });
    expect((await visitWith(ctx, await sessionCookie(ctx, admin))).statusCode).toBe(200);
    expect(await statusOf(ctx, list.id)).toBe('archived');
  });
});
