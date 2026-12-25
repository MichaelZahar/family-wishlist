import { SELECTED_PROFILE_HEADER } from '@family-wishlist/shared';
import { and, eq } from 'drizzle-orm';
import type { InjectOptions } from 'fastify';
import { expect } from 'vitest';

import { member, profile } from '../db/schema/index.js';
import type { TestApp } from './app.js';
import { sessionCookie, type TestFamily, type TestUser } from './factories.js';
import type { TestResponse } from './http.js';

// Запросы тестов F7 к роутам семьи (specs/005-admin-panel/contracts/api.md, E-11, E-12) и роутам
// F1, через которые тесты проверяют последствия: вход, E-2, E-4, E-6, E-5, B-4, E-9, E-10.
// Данные вымышленные (C14).

export type SendOptions = {
  cookie?: string;
  // `undefined` — Origin приложения, `null` — без заголовка.
  origin?: string | null;
  // Лимиты входа и B-4 — по адресу (F1 R-7): запрос без явного адреса идёт с нового адреса.
  ip?: string;
  // F14 T047: выбранный профиль, `X-Profile-Id`.
  profileId?: string;
};

// Пароль только для тестов (C14), не короче minPasswordLength.
export const NEW_PASSWORD = 'family-new-password-01';

let ipSequence = 0;

export function nextIp(): string {
  ipSequence += 1;

  return `100.64.${Math.floor(ipSequence / 250) % 250}.${(ipSequence % 250) + 1}`;
}

export function send(
  ctx: TestApp,
  method: NonNullable<InjectOptions['method']>,
  url: string,
  payload?: unknown,
  options: SendOptions = {},
): Promise<TestResponse> {
  const headers: Record<string, string> = {};
  const origin = options.origin === undefined ? ctx.config.appUrl : options.origin;

  if (origin !== null) headers.origin = origin;
  if (options.cookie) headers.cookie = options.cookie;
  if (options.profileId !== undefined) headers[SELECTED_PROFILE_HEADER] = options.profileId;

  return ctx.app.inject({
    method,
    url,
    headers,
    remoteAddress: options.ip ?? nextIp(),
    ...(payload === undefined ? {} : { payload: payload as object }),
  });
}

// E-11 `PUT /api/family/members/:profileId/role`; `profileId` — уже сегмент URL.
export function changeRole(
  ctx: TestApp,
  profileId: string,
  payload: unknown,
  options: SendOptions = {},
): Promise<TestResponse> {
  return send(ctx, 'PUT', `/api/family/members/${profileId}/role`, payload, options);
}

// E-12 `DELETE /api/family/members/:profileId`: тела нет.
export function removeMember(
  ctx: TestApp,
  profileId: string,
  options: SendOptions = {},
): Promise<TestResponse> {
  return send(ctx, 'DELETE', `/api/family/members/${profileId}`, undefined, options);
}

export function get(ctx: TestApp, url: string, cookie: string): Promise<TestResponse> {
  return ctx.app.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
}

// E-2.
export function getMe(ctx: TestApp, cookie: string): Promise<TestResponse> {
  return get(ctx, '/api/me', cookie);
}

// E-4.
export function listMembers(ctx: TestApp, cookie: string): Promise<TestResponse> {
  return get(ctx, '/api/family/members', cookie);
}

// E-6: доступ к нему — признак роли admin (`invitation.list`).
export function listInvitations(ctx: TestApp, cookie: string): Promise<TestResponse> {
  return get(ctx, '/api/invitations', cookie);
}

export function signIn(ctx: TestApp, email: string, password: string): Promise<TestResponse> {
  return send(ctx, 'POST', '/api/auth/sign-in/email', { email, password });
}

// B-4.
export function resetPassword(ctx: TestApp, token: string): Promise<TestResponse> {
  return send(ctx, 'POST', '/api/auth/reset-password', { token, newPassword: NEW_PASSWORD });
}

// E-9.
export function lookupInvitation(ctx: TestApp, token: string): Promise<TestResponse> {
  return send(ctx, 'POST', '/api/invitations/lookup', { token });
}

let inviteeSequence = 0;

// E-10. Без `email` — новый адрес.
export function acceptInvitation(
  ctx: TestApp,
  token: string,
  overrides: Record<string, unknown> = {},
): Promise<TestResponse> {
  inviteeSequence += 1;

  return send(ctx, 'POST', '/api/invitations/accept', {
    token,
    email: `invitee-${inviteeSequence}@example.test`,
    password: NEW_PASSWORD,
    displayName: 'Приглашённый',
    language: 'ru',
    ...overrides,
  });
}

// Ссылка сброса E-5 F1, выпущенная `actor` для `target`; токен — фрагмент ссылки (F1 R-3).
export async function issueResetToken(
  ctx: TestApp,
  actor: TestUser,
  target: TestUser,
): Promise<string> {
  const response = await send(
    ctx,
    'POST',
    `/api/family/members/${target.profileId}/password-reset`,
    undefined,
    { cookie: await sessionCookie(ctx, actor) },
  );

  expect(response.statusCode).toBe(201);

  return new URL(response.json<{ url: string }>().url).hash.slice(1);
}

// Ответ Better Auth `{ code, message }` без конверта (F1 contracts/api.md).
export function betterAuthCode(response: TestResponse): unknown {
  return response.json<{ code?: unknown }>().code;
}

// admin семьи — строка `member` с `role = 'admin'` и профилем в семье: то же соединение, что у E-4
// (specs/005-admin-panel/research.md, R-4). Результат — `profile.id`, по возрастанию.
export async function adminProfileIds(ctx: TestApp, family: TestFamily): Promise<string[]> {
  const rows = await ctx.db
    .select({ profileId: profile.id })
    .from(member)
    .innerJoin(
      profile,
      and(eq(profile.userId, member.userId), eq(profile.familyId, member.organizationId)),
    )
    .where(and(eq(member.organizationId, family.id), eq(member.role, 'admin')));

  return rows.map((row) => row.profileId).sort();
}

// Роль участника по `member`; `null` — участия нет.
export async function roleOf(ctx: TestApp, target: TestUser): Promise<string | null> {
  const [row] = await ctx.db
    .select({ role: member.role })
    .from(member)
    .where(eq(member.userId, target.userId));

  return row?.role ?? null;
}
