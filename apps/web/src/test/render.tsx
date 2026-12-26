import type { ErrorCode, Me } from '@family-wishlist/shared';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { cleanup, render, type RenderResult } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, vi, type Mock } from 'vitest';

import { createQueryClient } from '../api/query-client';
import { resources } from '../i18n';

// Тестовый помощник web (T023–T026). Данные фикстур вымышленные (C14).

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

export function makeMe(overrides: Partial<Me> = {}): Me {
  return {
    user: { id: '00000000-0000-4000-8000-000000000001', email: 'anna@example.test' },
    profile: {
      id: '00000000-0000-4000-8000-000000000002',
      displayName: 'Анна',
      language: 'ru',
    },
    family: { id: '00000000-0000-4000-8000-000000000003', name: 'Тестовы' },
    role: 'admin',
    ...overrides,
  };
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

// Конверт ошибки собственных роутов (contracts/api.md, «Общие правила»).
export function errorResponse(
  status: number,
  code: ErrorCode,
  fields?: { path: string; code: string }[],
): Response {
  return jsonResponse(status, { error: { code, message: code, ...(fields ? { fields } : {}) } });
}

// `url` — адрес запроса с query-строкой (F7 T039: страницы истории по `cursor`).
export type FetchHandler = (
  init: RequestInit | undefined,
  url?: URL,
) => Response | Promise<Response>;

// Ключ — `'<МЕТОД> <путь>'`, например `'POST /api/register'`.
export type FetchHandlers = Record<string, FetchHandler>;

export interface StubFetchOptions {
  // Ответ `GET /api/me`; `null` или отсутствие — `401 UNAUTHENTICATED`.
  me?: Me | null;
  handlers?: FetchHandlers;
}

export type FetchMock = Mock<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>;

function requestUrl(input: RequestInfo | URL): URL {
  const isRequest = typeof input === 'object' && 'url' in input;
  return new URL(isRequest ? input.url : input.toString(), 'http://localhost');
}

function requestKey(input: RequestInfo | URL, init: RequestInit | undefined): string {
  const isRequest = typeof input === 'object' && 'url' in input;
  const method = init?.method ?? (isRequest ? input.method : 'GET');
  return `${method.toUpperCase()} ${requestUrl(input).pathname}`;
}

export function stubFetch({ me = null, handlers = {} }: StubFetchOptions = {}): FetchMock {
  const routes: FetchHandlers = {
    'GET /api/me': () => (me ? jsonResponse(200, me) : errorResponse(401, 'UNAUTHENTICATED')),
    // F12: FM-1 запрашивает каждая страница с `Layout`; по умолчанию семья одна.
    'GET /api/families': () => jsonResponse(200, { families: me ? [me.family] : [] }),
    ...handlers,
  };
  const fetchMock: FetchMock = vi.fn(async (input, init) => {
    const key = requestKey(input, init);
    // F16: «Ваши идеи» (GN-7) запрашивает каждый открытый вишлист; по умолчанию идей нет.
    const handler =
      routes[key] ??
      (key.startsWith('GET /api/gift-notes/for-wishlist/')
        ? () => jsonResponse(200, { notes: [] })
        : undefined);
    if (!handler) throw new Error(`Нет заглушки для запроса: ${key}`);
    return handler(init, requestUrl(input));
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

export interface RenderWithProvidersOptions extends StubFetchOptions {
  // Начальный путь `MemoryRouter`, допускает `#hash`.
  route?: string;
}

export function renderWithProviders(
  ui: ReactElement,
  { route = '/', ...fetchOptions }: RenderWithProvidersOptions = {},
): RenderResult & { queryClient: QueryClient; fetchMock: FetchMock } {
  const fetchMock = stubFetch(fetchOptions);
  const queryClient = createQueryClient();
  const result = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...result, queryClient, fetchMock };
}

// Строка локали по ключу в обход типов i18next: тесты пишутся раньше ключей.
export function translation(language: keyof typeof resources, key: string): string | undefined {
  let node: unknown = resources[language].translation;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === 'string' ? node : undefined;
}
