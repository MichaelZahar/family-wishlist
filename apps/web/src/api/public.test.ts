import { sharedWishlistPageSchema, type SharedWishlistPage } from '@family-wishlist/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { errorResponse, jsonResponse } from '../test/render';
import { ApiError } from './client';

// F5 T045 · User Story 3, клиент G-1 `GET /api/public/wishlist` (specs/006-wishlist-access/
// contracts/api.md, G-1, «Страницы web» → `/s`; research.md R-5, R-15, R-17; FR-018, FR-024, S-11).
// Токен — только в заголовке `Authorization: Bearer <token>`; `fetch` без cookie
// (`credentials: 'omit'`) и без HTTP-кэша (`cache: 'no-store'`); `apiFetch` не используется.
// Ошибка — `ApiError` по конверту F1. Токен — заведомо фиктивная строка формата R-4 (C14).
//
// Интерфейс модуля `apps/web/src/api/public.ts` (T049), зафиксированный тестом:
// `fetchPublicWishlist(token: string, cursor?: string): Promise<SharedWishlistPage>` — ответ
// разобран `sharedWishlistPageSchema`; `cursor` — query `?cursor=`, первая страница — без него.

interface PublicModule {
  fetchPublicWishlist: (token: string, cursor?: string) => Promise<SharedWishlistPage>;
}

const TOKEN = 'fake-guest-token-AAAAAAAAAAAAAAAAAAAAAAAAAA';
const G1_PATH = '/api/public/wishlist';

// Модуль создаётся в T049: путь не литерал, чтобы до реализации падали тесты, а не сбор файла
// и typecheck (как `language-sync.test.tsx`).
const MODULE_PATH = './public';

async function loadModule(): Promise<PublicModule> {
  // Предусловие: фиктивный токен — формат R-4, 43 символа base64url.
  expect(TOKEN).toMatch(/^[A-Za-z0-9_-]{43}$/);
  const loaded = (await import(/* @vite-ignore */ MODULE_PATH)) as Partial<PublicModule>;
  expect(loaded.fetchPublicWishlist, 'public.ts экспортирует fetchPublicWishlist').toBeTypeOf(
    'function',
  );
  return loaded as PublicModule;
}

const PAGE: SharedWishlistPage = sharedWishlistPageSchema.parse({
  wishlist: {
    title: 'На день рождения',
    ownerDisplayName: 'Анна',
    event: { title: 'День рождения Анны', date: '2027-03-01', yearly: false },
  },
  wishes: [
    {
      id: '00000000-0000-4000-8000-000000000a01',
      title: 'Наушники',
      description: null,
      url: null,
      price: '12990.00',
      currency: 'RUB',
      imageUrl: null,
      store: null,
    },
  ],
  nextCursor: 'cursor-next-1',
});

type FetchArgs = [input: RequestInfo | URL, init?: RequestInit];

function stubFetchOnce(response: Response | Error) {
  const fetchMock = vi.fn<(...args: FetchArgs) => Promise<Response>>(() =>
    response instanceof Error ? Promise.reject(response) : Promise.resolve(response),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function onlyCall(fetchMock: ReturnType<typeof stubFetchOnce>): { url: URL; init: RequestInit } {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [input, init] = fetchMock.mock.calls[0] ?? [];
  if (input === undefined) throw new Error('fetch вызван без аргументов');
  // Строгая форма R-17: `fetch(путь, init)`; объект `Request` унёс бы заголовки мимо `init`.
  expect(typeof input === 'string' || input instanceof URL, 'fetch(путь, init)').toBe(true);
  const href = typeof input === 'string' ? input : (input as URL).href;
  return { url: new URL(href, 'http://localhost'), init: init ?? {} };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Ожидалось отклонение промиса');
}

describe('api/public: G-1 fetchPublicWishlist', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('F5 T045 FR-018, R-5, R-17: GET /api/public/wishlist с Authorization: Bearer <token>, credentials: omit, cache: no-store; без тела и Content-Type', async () => {
    const { fetchPublicWishlist } = await loadModule();
    const fetchMock = stubFetchOnce(jsonResponse(200, PAGE));

    await fetchPublicWishlist(TOKEN);

    const { url, init } = onlyCall(fetchMock);
    expect(url.pathname).toBe(G1_PATH);
    expect(url.search).toBe('');
    expect((init.method ?? 'GET').toUpperCase()).toBe('GET');
    const headers = new Headers(init.headers);
    expect(headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    expect(headers.has('Content-Type')).toBe(false);
    expect(init.credentials).toBe('omit');
    expect(init.cache).toBe('no-store');
    expect(init.body ?? null).toBeNull();
  });

  it('F5 T045 FR-018, R-15: токена нет в адресе запроса — ни в пути, ни в query, ни во фрагменте', async () => {
    const { fetchPublicWishlist } = await loadModule();
    const fetchMock = stubFetchOnce(jsonResponse(200, PAGE));

    await fetchPublicWishlist(TOKEN, 'cursor-next-1');

    const { url } = onlyCall(fetchMock);
    expect(url.href).not.toContain(TOKEN);
    expect(url.hash).toBe('');
  });

  it('F5 T045 FR-036, R-17: следующая страница — ?cursor=<nextCursor>, токен по-прежнему только в заголовке', async () => {
    const { fetchPublicWishlist } = await loadModule();
    const fetchMock = stubFetchOnce(jsonResponse(200, { ...PAGE, nextCursor: null }));

    await fetchPublicWishlist(TOKEN, 'cursor-next-1');

    const { url, init } = onlyCall(fetchMock);
    expect(url.pathname).toBe(G1_PATH);
    expect([...url.searchParams.entries()]).toEqual([['cursor', 'cursor-next-1']]);
    expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${TOKEN}`);
    expect(init.credentials).toBe('omit');
  });

  it('F5 T045 R-17: ответ 200 разобран схемой SharedWishlistPage', async () => {
    const { fetchPublicWishlist } = await loadModule();
    stubFetchOnce(jsonResponse(200, PAGE));

    await expect(fetchPublicWishlist(TOKEN)).resolves.toEqual(PAGE);
  });

  it('F5 T045 R-17: ответ 200 не по схеме SharedWishlistPage — отклонение', async () => {
    const { fetchPublicWishlist } = await loadModule();
    stubFetchOnce(jsonResponse(200, { wishlist: null, wishes: 'нет' }));

    await expect(fetchPublicWishlist(TOKEN)).rejects.toBeDefined();
  });

  it.each([
    [404, 'NOT_FOUND'],
    [429, 'RATE_LIMITED'],
    [400, 'VALIDATION_ERROR'],
    [403, 'FORBIDDEN'],
    [500, 'INTERNAL_ERROR'],
  ] as const)(
    'F5 T045 FR-024, R-17: ответ %i с конвертом F1 — ApiError с кодом %s и статусом',
    async (status, code) => {
      const { fetchPublicWishlist } = await loadModule();
      stubFetchOnce(errorResponse(status, code));

      const error = await rejection(fetchPublicWishlist(TOKEN));

      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe(code);
      expect((error as ApiError).status).toBe(status);
    },
  );

  it('F5 T045 R-17: ответ без конверта — ApiError UNKNOWN со статусом ответа', async () => {
    const { fetchPublicWishlist } = await loadModule();
    stubFetchOnce(new Response('<html>Bad Gateway</html>', { status: 502 }));

    const error = await rejection(fetchPublicWishlist(TOKEN));

    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('UNKNOWN');
    expect((error as ApiError).status).toBe(502);
  });

  it('F5 T045 S-11, R-15: токена нет в тексте, стеке и полях ошибки — 404, 429, сбой сети', async () => {
    const { fetchPublicWishlist } = await loadModule();
    const responses: (Response | Error)[] = [
      errorResponse(404, 'NOT_FOUND'),
      errorResponse(429, 'RATE_LIMITED'),
      new TypeError('Failed to fetch'),
    ];

    for (const response of responses) {
      stubFetchOnce(response);
      const error = await rejection(fetchPublicWishlist(TOKEN));
      expect(error).toBeInstanceOf(Error);
      const { message, stack } = error as Error;
      expect(message).not.toContain(TOKEN);
      expect(stack ?? '').not.toContain(TOKEN);
      expect(String(error)).not.toContain(TOKEN);
      expect(JSON.stringify(error)).not.toContain(TOKEN);
      vi.unstubAllGlobals();
    }
  });
});
