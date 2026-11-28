import { errorEnvelopeSchema, type ErrorCode, type ErrorEnvelope } from '@family-wishlist/shared';
import { count } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { expect } from 'vitest';

import type { Db } from '../db/client.js';
import {
  account,
  familyInvitation,
  member,
  organization,
  profile,
  session,
  user,
} from '../db/schema/index.js';

// Помощники тестов роутов поверх `app.inject` (T027…T029).

export type TestResponse = LightMyRequestResponse;

export function setCookies(response: TestResponse): string[] {
  const value = response.headers['set-cookie'];

  if (value === undefined) return [];
  return Array.isArray(value) ? value : [String(value)];
}

// Значение заголовка Cookie из Set-Cookie ответа; пустые (очищенные) cookie не включаются.
export function cookieOf(response: TestResponse): string {
  return setCookies(response)
    .map((line) => line.split(';')[0] ?? '')
    .filter((pair) => pair !== '' && !pair.endsWith('='))
    .join('; ');
}

// Конверт ошибки контракта: только ключ `error`, без своего текста `message` равен коду.
export function expectEnvelope(response: TestResponse, status: number, code: ErrorCode): void {
  const body = response.json<ErrorEnvelope>();

  expect(response.statusCode).toBe(status);
  expect(errorEnvelopeSchema.safeParse(body).success).toBe(true);
  expect(Object.keys(body)).toEqual(['error']);
  expect(body.error.code).toBe(code);
}

const TABLES = { user, account, session, organization, member, profile, familyInvitation };

export type RowCounts = Record<keyof typeof TABLES, number>;

export async function rowCounts(db: Db): Promise<RowCounts> {
  const result = {} as RowCounts;

  for (const [name, table] of Object.entries(TABLES)) {
    const [row] = await db.select({ value: count() }).from(table);
    result[name as keyof typeof TABLES] = row?.value ?? -1;
  }

  return result;
}

export const EMPTY_DB: RowCounts = {
  user: 0,
  account: 0,
  session: 0,
  organization: 0,
  member: 0,
  profile: 0,
  familyInvitation: 0,
};
