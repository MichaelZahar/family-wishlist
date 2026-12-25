import { createHash, randomBytes } from 'node:crypto';

import {
  reservedWishesResponseSchema,
  SELECTED_PROFILE_HEADER,
  type ReservedWishesResponse,
} from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import { expect } from 'vitest';

import { shareLink, wishlist } from '../db/schema/index.js';
import type { TestApp } from './app.js';
import {
  addMember,
  addToWishlist,
  createFamily,
  createShareLink,
  createWish,
  createWishlist,
  shareWishlist,
  type TestContext,
  type TestFamily,
  type TestShareLink,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from './factories.js';
import { nextIp } from './family-requests.js';
import { expectEnvelope, setCookies, type TestResponse } from './http.js';

// Запросы и данные тестов гостевых броней F6 (specs/010-reservations/contracts/api.md, G-2…G-5).
// Токены — случайные значения, данные вымышленные (C14).

export const RESERVED_URL = '/api/public/wishlist/reserved';
export const GUEST_RESERVATIONS_URL = '/api/public/reservations';
export const GUEST_RESERVATION_URL = '/api/public/reservation';

export type GuestRequestOptions = {
  // Токен из фрагмента: заголовок — `Bearer <токен>`.
  token?: string;
  // Заголовок целиком, вместо `token`.
  authorization?: string | undefined;
  cookie?: string;
  // `undefined` — Origin приложения, `null` — без заголовка.
  origin?: string | null;
  // Без адреса — новый адрес: общий лимит 60 в минуту и лимит 10 в час тест не исчерпывает.
  ip?: string;
  // `X-Profile-Id`: гостевые роуты его не читают.
  profileId?: string;
};

export function guestSend(
  ctx: TestApp,
  method: NonNullable<InjectOptions['method']>,
  url: string,
  options: GuestRequestOptions = {},
  payload?: unknown,
): Promise<TestResponse> {
  const { token, cookie, origin, ip, profileId } = options;
  const authorization = token === undefined ? options.authorization : `Bearer ${token}`;
  const headers: Record<string, string> = {};

  if (origin !== null) headers.origin = origin ?? ctx.config.appUrl;
  if (authorization !== undefined) headers.authorization = authorization;
  if (cookie) headers.cookie = cookie;
  if (profileId !== undefined) headers[SELECTED_PROFILE_HEADER] = profileId;

  return ctx.app.inject({
    method,
    url,
    headers,
    remoteAddress: ip ?? nextIp(),
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
}

// G-2 `GET /api/public/wishlist/reserved`.
export function getReservedWishes(
  ctx: TestApp,
  options: GuestRequestOptions = {},
): Promise<TestResponse> {
  return guestSend(ctx, 'GET', RESERVED_URL, options);
}

// G-3 `POST /api/public/reservations` с произвольным телом.
export function postGuestReservation(
  ctx: TestApp,
  payload: unknown,
  options: GuestRequestOptions = {},
): Promise<TestResponse> {
  return guestSend(ctx, 'POST', GUEST_RESERVATIONS_URL, options, payload);
}

export type GuestReserveInput = { wishId: string; guestName?: string; reservationToken?: string };

// G-3 с телом контракта; имя и токен по умолчанию — вымышленные.
export function guestReserve(
  ctx: TestApp,
  { wishId, guestName = 'Тётя Зоя', reservationToken = newReservationToken() }: GuestReserveInput,
  options: GuestRequestOptions = {},
): Promise<TestResponse> {
  return postGuestReservation(ctx, { wishId, guestName, reservationToken }, options);
}

// G-4 `GET /api/public/reservation`.
export function getGuestReservation(
  ctx: TestApp,
  options: GuestRequestOptions = {},
): Promise<TestResponse> {
  return guestSend(ctx, 'GET', GUEST_RESERVATION_URL, options);
}

// G-5 `DELETE /api/public/reservation`.
export function cancelGuestReservation(
  ctx: TestApp,
  options: GuestRequestOptions = {},
): Promise<TestResponse> {
  return guestSend(ctx, 'DELETE', GUEST_RESERVATION_URL, options);
}

// Токен брони, как его создаёт браузер: 32 случайных байта, base64url, 43 символа (R-3).
export function newReservationToken(): string {
  return randomBytes(32).toString('base64url');
}

// SHA-256 hex, как хранит БД (D-08). Считается здесь заново, без `modules/invitations/token.ts`.
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

// Успешный ответ G-2: ровно ключ `wishIds`. Порядок контрактом не определён — сортировка.
export function reservedWishIds(response: TestResponse): string[] {
  expect(response.statusCode, response.body).toBe(200);
  const body = response.json<ReservedWishesResponse>();

  expect(Object.keys(body)).toEqual(['wishIds']);
  expect(reservedWishesResponseSchema.safeParse(body).success).toBe(true);

  return [...body.wishIds].sort();
}

// Заголовки каждого ответа гостевого API (ADR-009, «Общие правила»).
export function expectGuestHeaders(response: TestResponse): void {
  expect(response.headers['x-robots-tag']).toBe('noindex');
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.headers['referrer-policy']).toBe('no-referrer');
  expect(setCookies(response)).toEqual([]);
}

// `429` с целым `Retry-After` в границах окна.
export function expectRateLimited(
  response: TestResponse,
  window: { min?: number; max: number } = { max: 60 },
): void {
  expectEnvelope(response, 429, 'RATE_LIMITED');
  const retryAfter = Number(response.headers['retry-after']);

  expect(Number.isInteger(retryAfter)).toBe(true);
  expect(retryAfter).toBeGreaterThanOrEqual(window.min ?? 1);
  expect(retryAfter).toBeLessThanOrEqual(window.max);
}

// Зависят от часов и счётчика запросов, не от токена и не от брони.
const VOLATILE_HEADERS = new Set(['date', 'x-ratelimit-remaining', 'x-ratelimit-reset']);

// Ответ для побайтного сравнения: код, устойчивые заголовки, тело.
export function stableResponse(response: TestResponse) {
  return {
    status: response.statusCode,
    headers: Object.fromEntries(
      Object.entries(response.headers).filter(([name]) => !VOLATILE_HEADERS.has(name)),
    ),
    body: response.body,
  };
}

// Значения `Authorization`, которые не дают субъекта ни на одном гостевом роуте. `valid` —
// действующий токен роута: его искажения тоже отклоняются.
export function badAuthorizations(valid: string): [string, string | undefined][] {
  return [
    ['нет заголовка', undefined],
    ['схема Basic', `Basic ${valid}`],
    ['токен без схемы', valid],
    ['42 символа', `Bearer ${valid.slice(0, 42)}`],
    ['44 символа', `Bearer ${valid}A`],
    ['символ вне base64url', `Bearer ${valid.slice(0, 42)}=`],
    ['неизвестный токен', `Bearer ${newReservationToken()}`],
  ];
}

export type GuestFixture = {
  family: TestFamily;
  admin: TestUser;
  // Владелец вишлиста — member.
  owner: TestUser;
  // Получатель вишлиста — member.
  recipient: TestUser;
  list: TestWishlist;
  wishes: TestWish[];
  link: TestShareLink;
};

// Вишлист участника с `wishCount` желаниями, открытый получателю и по активной ссылке.
export async function createGuestFixture(
  ctx: TestContext,
  wishCount = 1,
  existing?: { family: TestFamily; admin: TestUser },
): Promise<GuestFixture> {
  const { family, admin } = existing ?? (await createFamily(ctx));
  const owner = await addMember(ctx, family, { displayName: 'Анна' });
  const recipient = await addMember(ctx, family, { displayName: 'Борис' });
  const list = await createWishlist(ctx, { family, profileId: owner.profileId });
  const wishes: TestWish[] = [];

  for (let index = 0; index < wishCount; index += 1) {
    wishes.push(await addListedWish(ctx, { family, list }));
  }
  await shareWishlist(ctx, { family, wishlistId: list.id, profileId: recipient.profileId });
  const link = await createShareLink(ctx, { family, wishlistId: list.id });

  return { family, admin, owner, recipient, list, wishes, link };
}

// Новое желание владельца вишлиста, сразу в вишлисте.
export async function addListedWish(
  ctx: TestContext,
  { family, list }: { family: TestFamily; list: TestWishlist },
  fields: Partial<Omit<Parameters<typeof createWish>[1], 'family' | 'profileId'>> = {},
): Promise<TestWish> {
  const wish = await createWish(ctx, { family, profileId: list.ownerProfileId, ...fields });
  await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });

  return wish;
}

type LinkedList = { family: TestFamily; list: TestWishlist; link: TestShareLink };

export async function revokeLink(ctx: TestContext, link: Pick<TestShareLink, 'id'>): Promise<void> {
  // `now()` БД: `share_link_revoked_check` сравнивает с `created_at` тех же часов.
  const { rowCount } = await ctx.db.$client.query(
    'UPDATE share_link SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL',
    [link.id],
  );
  expect(rowCount).toBe(1);
}

// Ссылка перестаёт действовать (S-6). «Заменена»: у вишлиста снова есть активная ссылка, но другая.
export const LINK_CHANGES: readonly (readonly [
  string,
  (ctx: TestContext, target: LinkedList) => Promise<void>,
])[] = [
  ['ссылка отозвана', (ctx, { link }) => revokeLink(ctx, link)],
  [
    'ссылка заменена новой',
    async (ctx, { family, list, link }) => {
      await revokeLink(ctx, link);
      await createShareLink(ctx, { family, wishlistId: list.id });
    },
  ],
  [
    'вишлист удалён',
    async (ctx, { list, link }) => {
      await ctx.db.delete(wishlist).where(eq(wishlist.id, list.id));
      expect(await ctx.db.select().from(shareLink).where(eq(shareLink.id, link.id))).toEqual([]);
    },
  ],
];

// `run` без таблицы: запрос приложения к ней падает настоящей ошибкой Postgres, её обёртка Drizzle
// содержит параметры — имя гостя, хеши токенов. Имя таблицы — литерал теста.
export async function withoutTable<T>(
  ctx: TestContext,
  table: 'reservation' | 'share_link',
  run: () => Promise<T>,
): Promise<T> {
  const hidden = `${table}_hidden_by_test`;

  await ctx.db.$client.query(`ALTER TABLE ${table} RENAME TO ${hidden}`);
  try {
    return await run();
  } finally {
    await ctx.db.$client.query(`ALTER TABLE ${hidden} RENAME TO ${table}`);
  }
}
