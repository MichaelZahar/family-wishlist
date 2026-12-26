import { vi } from 'vitest';

import type { TestApp } from './app.js';
import { cookieHeader } from './factories.js';
import { nextIp, send } from './family-requests.js';

// Вход через Google в тестах (F13): сервер Google заменяет подмена `fetch`, которым Better Auth
// меняет код на токен. Данные вымышленные (C14).

export const GOOGLE = { clientId: 'test-client-id', clientSecret: 'test-client-secret' };
export const GOOGLE_CODE = 'test-google-code-000000000001';
export const GOOGLE_TOKENS = {
  access: 'test-google-access-token-0001',
  refresh: 'test-google-refresh-token-0001',
};
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

export type GoogleIdentity = { sub: string; email: string; email_verified?: boolean };

const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

// Подмена обмена кода. `failure: true` — Google отвечает отказом. Возвращает тела запросов.
export function stubGoogle(identity: GoogleIdentity | 'failure'): URLSearchParams[] {
  const requests: URLSearchParams[] = [];
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url !== TOKEN_URL) throw new Error(`Нет заглушки: ${url}`);
    requests.push(init?.body as URLSearchParams);
    if (identity === 'failure') {
      return Promise.resolve(Response.json({ error: 'invalid_grant' }, { status: 400 }));
    }
    const claims = {
      iss: 'https://accounts.google.com',
      aud: GOOGLE.clientId,
      email_verified: true,
      ...identity,
    };

    return Promise.resolve(
      Response.json({
        access_token: GOOGLE_TOKENS.access,
        refresh_token: GOOGLE_TOKENS.refresh,
        id_token: `${part({ alg: 'RS256' })}.${part(claims)}.c2ln`,
        expires_in: 3600,
        scope: 'openid email',
        token_type: 'Bearer',
      }),
    );
  });

  return requests;
}

export type GoogleFlow = { url: URL; state: string; cookie: string };

// GO-2 или GO-3; `cookie` — состояние OAuth, у GO-3 — вместе с сессией.
export async function startGoogle(
  ctx: TestApp,
  path: 'sign-in' | 'link',
  session?: string,
): Promise<GoogleFlow> {
  const response = await send(ctx, 'POST', `/api/google/${path}`, undefined, {
    ...(session ? { cookie: session } : {}),
  });
  if (response.statusCode !== 200) throw new Error(`${path}: ${response.body}`);
  const url = new URL(response.json<{ url: string }>().url);
  const lines = [response.headers['set-cookie'] ?? []].flat();
  const headers = new Headers(lines.map((line) => ['set-cookie', line]));

  return {
    url,
    state: url.searchParams.get('state') ?? '',
    cookie: [session, cookieHeader(headers)].filter(Boolean).join('; '),
  };
}

// B-5: переход браузера со страницы Google, без `Origin`.
export function returnFromGoogle(ctx: TestApp, query: Record<string, string>, cookie?: string) {
  return ctx.app.inject({
    method: 'GET',
    url: '/api/auth/callback/google',
    query,
    headers: cookie ? { cookie } : {},
    remoteAddress: nextIp(),
  });
}
