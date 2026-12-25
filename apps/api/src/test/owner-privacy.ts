import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import { sql } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import pg from 'pg';
import { vi } from 'vitest';

import type { TestApp } from './app.js';
import { nextIp } from './family-requests.js';
import type { TestResponse } from './http.js';

// Тайна брони (F6 US2, T034…T036): запрос владельца или управляющего и сравнение ответов «с бронью»
// и «без брони» (specs/010-reservations/research.md, R-10, R-15; C13). Данные вымышленные (C14).

export type OwnerRequest = {
  method: NonNullable<InjectOptions['method']>;
  url: string;
  payload?: object;
  // Пустая строка — запрос без сессии.
  cookie: string;
  // `X-Profile-Id`: детский профиль под управлением; без него — свой профиль.
  profileId?: string | undefined;
  authorization?: string | undefined;
};

export function ownerSend(ctx: TestApp, request: OwnerRequest): Promise<TestResponse> {
  const { method, url, payload, cookie, profileId, authorization } = request;

  return ctx.app.inject({
    method,
    url,
    remoteAddress: nextIp(),
    headers: {
      origin: ctx.config.appUrl,
      ...(cookie === '' ? {} : { cookie }),
      ...(profileId === undefined ? {} : { [SELECTED_PROFILE_HEADER]: profileId }),
      ...(authorization === undefined ? {} : { authorization }),
    },
    ...(payload === undefined ? {} : { payload }),
  });
}

export type ComparableResponse = {
  status: number;
  headers: Record<string, unknown>;
  body: string;
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g;
const LINK_TOKEN = /\/s#[A-Za-z0-9_-]{43}/g;
// Зависят от часов и счётчика запросов, не от брони.
const VOLATILE_HEADERS = new Set(['date', 'x-ratelimit-remaining', 'x-ratelimit-reset']);

// Ответ, пригодный для сравнения: известные идентификаторы заменены именами из `names`, прочие
// идентификаторы, время и токен ссылки — метками. Тело остаётся строкой: порядок ключей, лишний ключ
// и `content-length` видны сравнению.
export function comparable(
  response: TestResponse,
  names: Readonly<Record<string, string>>,
): ComparableResponse {
  let body = response.body;
  for (const [id, name] of Object.entries(names)) body = body.replaceAll(id, `<${name}>`);

  return {
    status: response.statusCode,
    headers: Object.fromEntries(
      Object.entries(response.headers).filter(([name]) => !VOLATILE_HEADERS.has(name)),
    ),
    body: body.replace(UUID, '<id>').replace(TIMESTAMP, '<time>').replace(LINK_TOKEN, '/s#<token>'),
  };
}

// Слова, по которым узнаётся ключ брони в ответе (C13, N-PRV-01).
const RESERVATION_KEY = /reserv|taken|booked|claim|occupied|giver|guest|бронь|занят/i;

function keysDeep(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(keysDeep);
  if (typeof value !== 'object' || value === null) return [];

  return Object.entries(value).flatMap(([key, nested]) => [key, ...keysDeep(nested)]);
}

// Ключи тела, похожие на ключи брони; у ответа владельцу их нет.
export function reservationKeys(response: TestResponse): string[] {
  if (response.body === '') return [];

  return keysDeep(response.json<unknown>()).filter((key) => RESERVATION_KEY.test(key));
}

// Все строки `reservation` текстом Postgres: сравнение побайтно, вместе со временем и отпечатком.
export async function reservationBytes(ctx: TestApp): Promise<string[]> {
  const { rows } = await ctx.db.execute<{ row: string }>(
    sql`SELECT r::text AS row FROM reservation AS r ORDER BY r.id`,
  );

  return rows.map(({ row }) => row);
}

export type Reserver = 'member' | 'guest';
export const RESERVERS = [
  ['участник', 'member'],
  ['гость', 'guest'],
] as const satisfies readonly (readonly [string, Reserver])[];

// Результат `run` и тексты всех запросов к БД за время `run`. Drizzle вызывает `query` пула и
// соединения; оба доходят до `pg.Client.prototype.query`.
export async function withQueries<T>(
  run: () => Promise<T>,
): Promise<{ result: T; queries: string[] }> {
  const queries: string[] = [];
  const query = Reflect.get(pg.Client.prototype, 'query') as (...args: unknown[]) => unknown;
  const spy = vi.spyOn(pg.Client.prototype, 'query') as unknown as {
    mockImplementation(fn: (this: unknown, ...args: unknown[]) => unknown): void;
    mockRestore(): void;
  };

  spy.mockImplementation(function (this: unknown, ...args: unknown[]) {
    const [config] = args;
    queries.push(typeof config === 'string' ? config : (config as { text: string }).text);
    return query.apply(this, args);
  });

  try {
    return { result: await run(), queries };
  } finally {
    spy.mockRestore();
  }
}
