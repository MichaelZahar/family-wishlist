import { eq } from 'drizzle-orm';
import { expect, vi } from 'vitest';

import { reservation, shareLink, wishlist, wishlistItem } from '../db/schema/index.js';
import type { TestApp } from './app.js';
import {
  addToWishlist,
  createEvent,
  createShareLink,
  createWishlist,
  sessionCookie,
  shareWishlist,
  type TestEvent,
  type TestFamily,
  type TestReservation,
  type TestShareLink,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from './factories.js';
import { send, type SendOptions } from './family-requests.js';
import type { TestResponse } from './http.js';

// Тесты перехода вишлиста в архив F9 (specs/011-gift-history/research.md, R-1, R-4, R-7, R-15). День
// сдвигает подмена `Date`; часы Postgres не меняются, поэтому время доступов и ссылок задаётся явно.
// Cookie создаётся после сдвига. Данные вымышленные (C14).

// Основной случай (US1.1): событие 2027-03-15, день архива — 2027-03-22.
export const EVENT_DAY = '2027-03-15';
export const DAY_BEFORE = '2027-03-21';
export const ARCHIVE_DAY = '2027-03-22';
// Давно до архива: срок FR-015 выдержан.
export const LONG_AGO = '2027-01-01';

const HOUR_MS = 3_600_000;

// Начало дня в UTC−12 (D-16).
export function dayStart(day: string): Date {
  return new Date(`${day}T12:00:00.000Z`);
}

// Последняя миллисекунда дня в UTC−12.
export function dayEnd(day: string): Date {
  return new Date(dayStart(day).getTime() + 24 * HOUR_MS - 1);
}

export function setTime(time: Date): void {
  vi.useFakeTimers({ toFake: ['Date'], now: time });
}

// «Сегодня» в UTC−12 — `day`; время — через 6 часов после начала дня.
export function setDay(day: string): void {
  setTime(new Date(dayStart(day).getTime() + 6 * HOUR_MS));
}

export type DatedList = {
  list: TestWishlist;
  event: TestEvent | null;
  link: TestShareLink | null;
};

// Вишлист профиля с разовым событием, желаниями, получателями и ссылкой. По умолчанию всё создано
// давно, `archive_on` пуст: день рассчитает переход (R-2). `eventDate: null` — без события.
export async function createDatedList(
  ctx: TestApp,
  opts: {
    family: TestFamily;
    profileId: string;
    title?: string;
    eventTitle?: string;
    eventDate?: string | null;
    yearly?: boolean;
    countFrom?: string;
    archiveOn?: string | null;
    wishes?: readonly TestWish[];
    addedOn?: string;
    recipients?: readonly Pick<TestUser, 'profileId'>[];
    openedAt?: Date;
    link?: boolean;
    createdAt?: Date;
  },
): Promise<DatedList> {
  const { family, profileId, eventDate = EVENT_DAY, countFrom = LONG_AGO } = opts;
  const openedAt = opts.openedAt ?? dayStart(LONG_AGO);
  const event =
    eventDate === null
      ? null
      : await createEvent(ctx, {
          family,
          profileId,
          type: 'custom',
          title: opts.eventTitle ?? 'День рождения',
          date: eventDate,
          yearly: opts.yearly ?? false,
        });
  const list = await createWishlist(ctx, {
    family,
    profileId,
    eventId: event?.id ?? null,
    countFrom,
    archiveOn: opts.archiveOn ?? null,
    ...(opts.title === undefined ? {} : { title: opts.title }),
    ...(opts.createdAt === undefined ? {} : { createdAt: opts.createdAt }),
  });
  for (const wish of opts.wishes ?? []) {
    await addToWishlist(ctx, {
      wishlistId: list.id,
      wishId: wish.id,
      familyId: family.id,
      addedOn: opts.addedOn ?? LONG_AGO,
    });
  }
  for (const { profileId: recipient } of opts.recipients ?? []) {
    await shareWishlist(ctx, {
      family,
      wishlistId: list.id,
      profileId: recipient,
      createdAt: openedAt,
    });
  }
  const link = opts.link
    ? await createShareLink(ctx, { family, wishlistId: list.id, createdAt: openedAt })
    : null;

  return { list, event, link };
}

// Вишлист, уже ушедший в архив: переход не нужен. Наступление — `eventDate`, день архива — через 7
// дней. `eventId` — событие осталось у строки: так её мог оставить прежний код после отката (R-13).
// Ссылка — отозванная, как после перехода (I-4). Время доступа задано (P-49).
export async function createArchivedList(
  ctx: TestApp,
  opts: {
    family: TestFamily;
    profileId: string;
    title?: string;
    eventTitle?: string;
    eventDate?: string;
    eventId?: string;
    wishes?: readonly TestWish[];
    recipients?: readonly Pick<TestUser, 'profileId'>[];
    openedAt?: Date;
  },
): Promise<{ list: TestWishlist; link: TestShareLink }> {
  const { family, profileId, eventTitle = 'Именины', eventDate = '2026-03-15' } = opts;
  const openedAt = opts.openedAt ?? dayStart('2026-01-01');
  const list = await createWishlist(ctx, {
    family,
    profileId,
    archived: { eventTitle, eventDate },
    ...(opts.title === undefined ? {} : { title: opts.title }),
    ...(opts.eventId === undefined ? {} : { eventId: opts.eventId }),
  });
  for (const wish of opts.wishes ?? []) {
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
  }
  for (const recipient of opts.recipients ?? []) {
    await shareWishlist(ctx, {
      family,
      wishlistId: list.id,
      profileId: recipient.profileId,
      createdAt: openedAt,
    });
  }
  const link = await createShareLink(ctx, {
    family,
    wishlistId: list.id,
    createdAt: openedAt,
    revokedAt: new Date(openedAt.getTime() + HOUR_MS),
  });

  return { list, link };
}

export const SHARED_ARCHIVE_URL = '/api/shared-wishlists/archive';

// SH-4 `GET /api/shared-wishlists/archive`.
export function getSharedArchive(
  ctx: TestApp,
  { cursor, ...options }: SendOptions & { cursor?: string } = {},
): Promise<TestResponse> {
  const query = cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`;
  return send(ctx, 'GET', `${SHARED_ARCHIVE_URL}${query}`, undefined, { origin: null, ...options });
}

// Строки таблицы текстом Postgres: сравнение побайтно, вместе со временем.
export async function rowBytes(
  ctx: TestApp,
  table: 'feed_entry' | 'feed_mark' | 'reservation',
): Promise<string[]> {
  const { rows } = await ctx.db.$client.query<{ row: string }>(
    `SELECT t::text AS row FROM ${table} AS t ORDER BY 1`,
  );

  return rows.map(({ row }) => row);
}

// EV-1 с cookie: роут вишлистов и броней не читает, переход выполняет только хук (R-3).
export function visitWith(ctx: TestApp, cookie: string): Promise<TestResponse> {
  return send(ctx, 'GET', '/api/events', undefined, { cookie, origin: null });
}

// Запрос участника семьи в «сегодня» теста: после него переход выполнен (FR-004).
export async function visit(ctx: TestApp, user: TestUser): Promise<void> {
  const response = await visitWith(ctx, await sessionCookie(ctx, user));
  expect(response.statusCode, response.body).toBe(200);
}

// Строка вишлиста; удалён — `undefined`.
export async function listRow(ctx: TestApp, id: string): Promise<TestWishlist | undefined> {
  const [row] = await ctx.db.select().from(wishlist).where(eq(wishlist.id, id));

  return row;
}

export async function statusOf(ctx: TestApp, id: string): Promise<string | undefined> {
  return (await listRow(ctx, id))?.status;
}

export async function reservationOf(
  ctx: TestApp,
  wishId: string,
): Promise<TestReservation | undefined> {
  const [row] = await ctx.db.select().from(reservation).where(eq(reservation.wishId, wishId));

  return row;
}

// Состояние брони желания; брони нет — `none`.
export async function giftState(ctx: TestApp, wishId: string): Promise<string> {
  return (await reservationOf(ctx, wishId))?.status ?? 'none';
}

export async function linksOf(ctx: TestApp, wishlistId: string) {
  return ctx.db.select().from(shareLink).where(eq(shareLink.wishlistId, wishlistId));
}

export async function wishIdsOf(ctx: TestApp, wishlistId: string): Promise<string[]> {
  const rows = await ctx.db
    .select({ wishId: wishlistItem.wishId })
    .from(wishlistItem)
    .where(eq(wishlistItem.wishlistId, wishlistId))
    .orderBy(wishlistItem.position);

  return rows.map(({ wishId }) => wishId);
}

// Проверка перехода R-3 — один запрос к `wishlist` до обработчика: есть ли у семьи просроченные.
// Тесты «отказ assertCan — без запросов репозитория» её не считают: она идёт в хуке сессии или при
// установлении субъекта гостя, от ресурса запроса не зависит и броней не читает (C19, FR-005).
export function isArchiveCheck(query: string): boolean {
  return (
    /^select\b.*\bfrom "wishlist" where\b.*"archive_on"/i.test(query) &&
    !/"(wish|wishlist_item|reservation)"|"title"/.test(query)
  );
}
