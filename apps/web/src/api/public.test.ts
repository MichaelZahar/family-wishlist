import { sharedWishlistPageSchema, type SharedWishlistPage } from '@family-wishlist/shared';
import {
  focusManager,
  onlineManager,
  QueryClientProvider,
  type QueryClient,
} from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  availableView,
  bearerOf,
  closedView,
  giftedGuestView,
  GUEST_CANCEL_ROUTE,
  GUEST_RESERVATION_PATH,
  GUEST_RESERVATION_ROUTE,
  GUEST_RESERVE_PATH,
  GUEST_RESERVE_ROUTE,
  guestReservationHandler,
  OWN_TOKEN,
  record,
  RESERVED_PATH,
  RESERVED_ROUTE,
  reservedResponse,
  SECOND_OWN_TOKEN,
  seedRecords,
  storedRecords,
  TOKEN_FORMAT,
  viewResponse,
} from '../test/guest-reservations';
import {
  allRequests,
  deferredResponse,
  expectNoBody,
  jsonBody,
  requestsTo,
  respondInOrder,
} from '../test/page';
import { refocusWindow, settle } from '../test/reminders';
import {
  errorResponse,
  jsonResponse,
  stubFetch,
  type FetchHandlers,
  type FetchMock,
} from '../test/render';
import { noContentResponse } from '../test/reservations';
import { ApiError } from './client';
import {
  createGuestReservation,
  fetchGuestReservation,
  fetchReservedWishes,
  useCancelAsGuest,
  useGuestReservation,
  useReserveAsGuest,
  useReservedWishes,
} from './public';
import { createQueryClient } from './query-client';
import {
  guestReservationQueryKey,
  guestReservationsQueryKey,
  reservedWishesQueryKey,
} from './query-keys';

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

// F6 T050 · G-2, G-3, G-4 из web (specs/010-reservations/research.md, R-3, R-12, S-4, S-5;
// contracts/api.md; spec.md FR-023, FR-028, FR-031). Данные вымышленные (C14).
//
// Интерфейс (реализует T057):
//   apps/web/src/api/query-keys.ts — `guestReservationsQueryKey` = `['guest-reservations']`,
//   `reservedWishesQueryKey` = `['guest-reservations', 'reserved']`,
//   `guestReservationQueryKey(wishId)` = `['guest-reservations', 'own', wishId]`;
//   apps/web/src/api/public.ts —
//   `fetchReservedWishes(linkToken): Promise<ReservedWishesResponse>` (G-2);
//   `createGuestReservation(linkToken, input): Promise<void>` (G-3);
//   `fetchGuestReservation(reservationToken): Promise<ReservationView>` (G-4);
//   `useReservedWishes(linkToken, enabled)`, `useGuestReservation(wishId, reservationToken, enabled)`
//   — результат `useQuery`; второй обновляет запись браузера по таблице R-12;
//   `useReserveAsGuest(linkToken)` — `{ reserve({ wishId, guestName }): Promise<void>, isPending }`:
//   весь порядок отправки R-12 вместе с записью и G-4 перед G-3; отказ — `ApiError`.
const GUEST_NAME = 'Гость-образец';
const WISH_ID = '00000000-0000-4000-8000-000000000f21';
const G3_INPUT = { wishId: WISH_ID, guestName: GUEST_NAME, reservationToken: OWN_TOKEN };

function onlyRequest(fetchMock: FetchMock) {
  const requests = allRequests(fetchMock);
  expect(requests).toHaveLength(1);
  return requests[0];
}

describe('F6 T050 api/public: запросы G-2, G-3, G-4', () => {
  // Роут, вызов, токен заголовка.
  const CALLS: [string, string, () => Promise<unknown>, string, () => Response][] = [
    ['G-2', RESERVED_ROUTE, () => fetchReservedWishes(TOKEN), TOKEN, () => reservedResponse()],
    [
      'G-3',
      GUEST_RESERVE_ROUTE,
      () => createGuestReservation(TOKEN, G3_INPUT),
      TOKEN,
      noContentResponse,
    ],
    [
      'G-4',
      GUEST_RESERVATION_ROUTE,
      () => fetchGuestReservation(OWN_TOKEN),
      OWN_TOKEN,
      () => viewResponse(),
    ],
  ];

  it.each(CALLS)(
    'F6 T050 FR-028, FR-031, S-5: %s — %s, credentials: omit, cache: no-store; токен в Authorization, не в адресе',
    async (_name, route, call, token, answer) => {
      const fetchMock = stubFetch({ handlers: { [route]: answer } });

      await call();

      const request = onlyRequest(fetchMock);
      expect(`${request?.method ?? ''} ${request?.url.pathname ?? ''}`).toBe(route);
      expect(request?.url.search).toBe('');
      expect(request?.url.hash).toBe('');
      expect(request?.init.credentials).toBe('omit');
      expect(request?.init.cache).toBe('no-store');
      expect(bearerOf(request)).toBe(`Bearer ${token}`);
    },
  );

  it('F6 T050 contracts/api.md, «Типы»: тело G-3 — ровно { wishId, guestName, reservationToken }; у G-2 и G-4 тела нет', async () => {
    const fetchMock = stubFetch({
      handlers: Object.fromEntries(CALLS.map(([, route, , , answer]) => [route, answer])),
    });

    for (const [, , call] of CALLS) await call();

    expect(jsonBody(requestsTo(fetchMock, 'POST', GUEST_RESERVE_PATH)[0])).toEqual(G3_INPUT);
    expectNoBody(requestsTo(fetchMock, 'GET', RESERVED_PATH)[0]);
    expectNoBody(requestsTo(fetchMock, 'GET', GUEST_RESERVATION_PATH)[0]);
  });

  it('F6 T050 contracts/api.md: ответы G-2 и G-4 разобраны схемами; не по схеме — отклонение', async () => {
    stubFetch({
      handlers: {
        [RESERVED_ROUTE]: respondInOrder(
          () => reservedResponse(WISH_ID),
          () => jsonResponse(200, { wishIds: 'нет' }),
        ),
        [GUEST_RESERVATION_ROUTE]: respondInOrder(
          () => viewResponse(closedView('deleted')),
          () => jsonResponse(200, { status: 'deleted' }),
        ),
      },
    });

    await expect(fetchReservedWishes(TOKEN)).resolves.toEqual({ wishIds: [WISH_ID] });
    await expect(fetchReservedWishes(TOKEN)).rejects.toBeInstanceOf(ApiError);
    await expect(fetchGuestReservation(OWN_TOKEN)).resolves.toEqual(closedView('deleted'));
    await expect(fetchGuestReservation(OWN_TOKEN)).rejects.toBeInstanceOf(ApiError);
  });

  it('F6 T050: отказ — ApiError с кодом, статусом и полями конверта', async () => {
    const fields = [{ path: 'guestName', code: 'too_small' }];
    stubFetch({
      handlers: { [GUEST_RESERVE_ROUTE]: () => errorResponse(400, 'VALIDATION_ERROR', fields) },
    });

    const error = await rejection(createGuestReservation(TOKEN, G3_INPUT));

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ code: 'VALIDATION_ERROR', status: 400, fields });
  });

  it.each(CALLS)(
    'F6 T050 FR-031, S-11 F5: %s — токенов и имени нет в ошибке отказа и сбоя сети',
    async (_name, route, call) => {
      const answers: (() => Response)[] = [
        () => errorResponse(404, 'NOT_FOUND'),
        () => errorResponse(429, 'RATE_LIMITED'),
        () => {
          throw new TypeError(`Failed to fetch ${TOKEN} ${OWN_TOKEN} ${GUEST_NAME}`);
        },
      ];
      for (const answer of answers) {
        stubFetch({ handlers: { [route]: answer } });
        const error = await rejection(call());
        expect(error).toBeInstanceOf(ApiError);
        const { message, stack, cause } = error as Error;
        const dump = `${message}\n${stack ?? ''}\n${String(cause)}\n${JSON.stringify(error)}`;
        for (const secret of [TOKEN, OWN_TOKEN, GUEST_NAME]) expect(dump).not.toContain(secret);
      }
    },
  );
});

describe('F6 T050 api/public: кэш и порядок отправки', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
    vi.restoreAllMocks();
  });

  function renderGuestHook<Result>(hook: () => Result, handlers: FetchHandlers) {
    const fetchMock = stubFetch({ handlers });
    const queryClient = createQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    return { ...renderHook(hook, { wrapper }), queryClient, fetchMock };
  }

  // Ключи и состояния запросов и мутаций: всё, что осталось в памяти TanStack Query.
  function cacheDump(queryClient: QueryClient): string {
    return JSON.stringify([
      queryClient
        .getQueryCache()
        .getAll()
        .map(({ queryKey, state }) => [queryKey, state]),
      queryClient
        .getMutationCache()
        .getAll()
        .map(({ options, state }) => [options.mutationKey, state]),
    ]);
  }

  const sent = (fetchMock: FetchMock) =>
    allRequests(fetchMock).map(({ method, url }) => `${method} ${url.pathname}`);

  it("F6 T050 R-12, S-5: ключи — под ['guest-reservations'], отдельно от G-1", () => {
    expect(guestReservationsQueryKey).toEqual(['guest-reservations']);
    expect(reservedWishesQueryKey).toEqual(['guest-reservations', 'reserved']);
    expect(guestReservationQueryKey(WISH_ID)).toEqual(['guest-reservations', 'own', WISH_ID]);
  });

  type Answer = () => Response;
  const QUERIES: [string, string, unknown[], () => { status: string }, Answer][] = [
    [
      'G-2',
      RESERVED_ROUTE,
      ['guest-reservations', 'reserved'],
      () => useReservedWishes(TOKEN, true),
      () => reservedResponse(WISH_ID),
    ],
    [
      'G-4',
      GUEST_RESERVATION_ROUTE,
      ['guest-reservations', 'own', WISH_ID],
      () => useGuestReservation(WISH_ID, OWN_TOKEN, true),
      () => viewResponse(),
    ],
  ];

  function expectSingleKey(queryClient: QueryClient, key: unknown[]) {
    const keys = queryClient
      .getQueryCache()
      .getAll()
      .map(({ queryKey }) => queryKey);
    expect(keys).toEqual([key]);
  }

  // Возврат фокуса и сети.
  async function refocusAndReconnect() {
    refocusWindow();
    act(() => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await settle(50);
  }

  it.each(QUERIES)(
    'F6 T050 R-12, S-5: %s успех (%s) — ключ без токена; по фокусу и сети повтора нет',
    async (_name, route, key, hook, answer) => {
      const { result, queryClient, fetchMock } = renderGuestHook(hook, { [route]: answer });
      await waitFor(() => {
        expect(result.current.status).toBe('success');
      });

      await refocusAndReconnect();

      expect(sent(fetchMock)).toEqual([route]);
      expectSingleKey(queryClient, key);
      expect(cacheDump(queryClient)).not.toContain(TOKEN);
      expect(cacheDump(queryClient)).not.toContain(OWN_TOKEN);
    },
  );

  it.each(QUERIES)(
    'F6 T050 R-12, S-5: %s ошибка (%s) — один запрос: ни повтора, ни запроса по фокусу и сети',
    async (_name, route, _key, hook) => {
      const { result, fetchMock } = renderGuestHook(hook, {
        [route]: () => errorResponse(500, 'INTERNAL_ERROR'),
      });
      await waitFor(() => {
        expect(result.current.status).toBe('error');
      });

      await refocusAndReconnect();

      expect(sent(fetchMock)).toEqual([route]);
    },
  );

  it.each(QUERIES)(
    'F6 T050 R-12: %s (%s) — gcTime: 0: страница закрыта, данных в кэше нет',
    async (_name, route, _key, hook, answer) => {
      const { result, queryClient, unmount } = renderGuestHook(hook, { [route]: answer });
      await waitFor(() => {
        expect(result.current.status).toBe('success');
      });

      unmount();

      await waitFor(() => {
        expect(queryClient.getQueryCache().getAll()).toEqual([]);
      });
    },
  );

  it('F6 T050 FR-023: enabled: false — запросов G-2 и G-4 нет', async () => {
    const { fetchMock } = renderGuestHook(
      () => [useReservedWishes(TOKEN, false), useGuestReservation(WISH_ID, OWN_TOKEN, false)],
      {},
    );

    await settle(50);
    await refocusAndReconnect();

    expect(sent(fetchMock)).toEqual([]);
  });

  it.each<[string, () => Response, Record<string, unknown>]>([
    ['200 — подтверждена', () => viewResponse(), { confirmed: true }],
    [
      '200 unavailable — подтверждена',
      () => viewResponse(closedView('unavailable')),
      { confirmed: true },
    ],
    ['429 — прежняя', () => errorResponse(429, 'RATE_LIMITED'), {}],
    ['500 — прежняя', () => errorResponse(500, 'INTERNAL_ERROR'), {}],
  ])('F6 T050 R-12: G-4 %s', async (_title, answer, change) => {
    const own = record({ confirmed: false });
    seedRecords({ [WISH_ID]: own });
    const { result } = renderGuestHook(() => useGuestReservation(WISH_ID, OWN_TOKEN, true), {
      [GUEST_RESERVATION_ROUTE]: answer,
    });

    await waitFor(() => {
      expect(result.current.status).not.toBe('pending');
    });

    expect(storedRecords()).toEqual({ [WISH_ID]: { ...own, ...change } });
  });

  it('F6 T050 R-12: G-4 404 — запись удалена; свежая неподтверждённая остаётся', async () => {
    const fresh = record({ token: SECOND_OWN_TOKEN, confirmed: false, sentAt: Date.now() });
    const freshWish = '00000000-0000-4000-8000-000000000f22';
    seedRecords({ [WISH_ID]: record(), [freshWish]: fresh });
    const { result } = renderGuestHook(
      () => [
        useGuestReservation(WISH_ID, OWN_TOKEN, true),
        useGuestReservation(freshWish, SECOND_OWN_TOKEN, true),
      ],
      { [GUEST_RESERVATION_ROUTE]: () => errorResponse(404, 'NOT_FOUND') },
    );

    await waitFor(() => {
      expect(result.current.map(({ status }) => status)).toEqual(['error', 'error']);
    });

    expect(storedRecords()).toEqual({ [freshWish]: fresh });
  });

  // Отправка брони хуком; возвращает отказ или `undefined`.
  async function reserveOnce(handlers: FetchHandlers) {
    const rendered = renderGuestHook(() => useReserveAsGuest(TOKEN), handlers);
    let error: unknown;
    await act(async () => {
      try {
        await rendered.result.current.reserve({ wishId: WISH_ID, guestName: GUEST_NAME });
      } catch (reason) {
        error = reason;
      }
    });
    return { ...rendered, error };
  }

  it('F6 T050 R-3, S-4: запись с токеном есть в localStorage до отправки G-3; токен тела — из записи; 204 — подтверждена', async () => {
    let atRequest: ReturnType<typeof storedRecords> = {};
    const answer = deferredResponse();
    const { result, fetchMock } = renderGuestHook(() => useReserveAsGuest(TOKEN), {
      [GUEST_RESERVE_ROUTE]: () => {
        atRequest = storedRecords();
        return answer.promise;
      },
    });

    let done: Promise<void> | undefined;
    act(() => {
      done = result.current.reserve({ wishId: WISH_ID, guestName: GUEST_NAME });
    });
    await waitFor(() => {
      expect(sent(fetchMock)).toEqual([GUEST_RESERVE_ROUTE]);
    });
    await waitFor(() => {
      expect(result.current.isPending).toBe(true);
    });
    const token = atRequest[WISH_ID]?.token ?? '';
    expect(token).toMatch(TOKEN_FORMAT);
    expect(atRequest[WISH_ID]?.confirmed).toBe(false);
    expect(jsonBody(requestsTo(fetchMock, 'POST', GUEST_RESERVE_PATH)[0])).toEqual({
      wishId: WISH_ID,
      guestName: GUEST_NAME,
      reservationToken: token,
    });

    await act(async () => {
      answer.resolve(noContentResponse());
      await done;
    });

    expect(storedRecords()[WISH_ID]).toEqual({ ...atRequest[WISH_ID], confirmed: true });
  });

  it.each<[string, boolean, () => Response]>([
    ['409', false, () => errorResponse(409, 'WISH_ALREADY_RESERVED')],
    ['404', true, () => errorResponse(404, 'NOT_FOUND')],
    ['429', true, () => errorResponse(429, 'RATE_LIMITED')],
    ['500', true, () => errorResponse(500, 'INTERNAL_ERROR')],
    [
      'сбой сети',
      true,
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])('F6 T050 R-12: G-3 %s — отказ; запись остаётся: %s', async (_title, stays, answer) => {
    const own = record({ confirmed: false });
    seedRecords({ [WISH_ID]: own });

    const { error, fetchMock } = await reserveOnce({ [GUEST_RESERVE_ROUTE]: answer });

    expect(error).toBeInstanceOf(ApiError);
    // Не подтверждена — прежний токен, без G-4.
    expect(sent(fetchMock)).toEqual([GUEST_RESERVE_ROUTE]);
    expect(jsonBody(allRequests(fetchMock)[0]).reservationToken).toBe(OWN_TOKEN);
    const left = storedRecords()[WISH_ID];
    expect(left && { token: left.token, confirmed: left.confirmed }).toEqual(
      stays ? { token: OWN_TOKEN, confirmed: false } : undefined,
    );
    if (left) expect(left.sentAt).toBeGreaterThan(own.sentAt);
  });

  it('F6 T050 R-12, S-4: подтверждена — сначала G-4 прежним токеном; 200 — G-3 нет', async () => {
    seedRecords({ [WISH_ID]: record() });

    const { error, fetchMock } = await reserveOnce({
      [GUEST_RESERVATION_ROUTE]: guestReservationHandler({ [OWN_TOKEN]: () => viewResponse() }),
    });

    expect(error).toBeUndefined();
    expect(sent(fetchMock)).toEqual([GUEST_RESERVATION_ROUTE]);
    expect(storedRecords()[WISH_ID]).toMatchObject({ token: OWN_TOKEN, confirmed: true });
  });

  it('F6 T050 R-3, R-12, S-4: подтверждена, G-4 404 — G-3 с новым токеном', async () => {
    seedRecords({ [WISH_ID]: record() });

    const { error, fetchMock } = await reserveOnce({
      [GUEST_RESERVATION_ROUTE]: () => errorResponse(404, 'NOT_FOUND'),
      [GUEST_RESERVE_ROUTE]: noContentResponse,
    });

    expect(error).toBeUndefined();
    expect(sent(fetchMock)).toEqual([GUEST_RESERVATION_ROUTE, GUEST_RESERVE_ROUTE]);
    const token = jsonBody(requestsTo(fetchMock, 'POST', GUEST_RESERVE_PATH)[0]).reservationToken;
    expect(token).toMatch(TOKEN_FORMAT);
    expect(token).not.toBe(OWN_TOKEN);
    expect(storedRecords()[WISH_ID]).toMatchObject({ token, confirmed: true });
  });

  it.each([
    [429, 'RATE_LIMITED'],
    [500, 'INTERNAL_ERROR'],
  ] as const)(
    'F6 T050 R-12: подтверждена, G-4 %i — отказ без G-3, запись прежняя',
    async (status, code) => {
      const own = record();
      seedRecords({ [WISH_ID]: own });

      const { error, fetchMock } = await reserveOnce({
        [GUEST_RESERVATION_ROUTE]: () => errorResponse(status, code),
      });

      expect(error).toMatchObject({ code, status });
      expect(sent(fetchMock)).toEqual([GUEST_RESERVATION_ROUTE]);
      expect(storedRecords()).toEqual({ [WISH_ID]: own });
    },
  );

  it.each<[string, () => Response]>([
    ['204', noContentResponse],
    ['409', () => errorResponse(409, 'WISH_ALREADY_RESERVED')],
    ['500', () => errorResponse(500, 'INTERNAL_ERROR')],
  ])(
    'F6 T050 R-12, R-14, FR-031: G-3 %s — мутация сброшена: имени и токенов в кэше TanStack Query нет',
    async (_title, answer) => {
      const { queryClient, fetchMock } = await reserveOnce({ [GUEST_RESERVE_ROUTE]: answer });
      const token = jsonBody(allRequests(fetchMock)[0]).reservationToken as string;

      // Хук ещё смонтирован: одного `gcTime: 0` мало.
      await waitFor(() => {
        expect(queryClient.getMutationCache().getAll()).toEqual([]);
      });
      for (const secret of [GUEST_NAME, TOKEN, token]) {
        expect(cacheDump(queryClient)).not.toContain(secret);
      }
    },
  );

  it('F6 T050 R-12: после G-3 204 ключ желания удалён, G-4 не отправляется', async () => {
    const handlers = { [GUEST_RESERVE_ROUTE]: noContentResponse };
    const { result, queryClient, fetchMock } = renderGuestHook(
      () => useReserveAsGuest(TOKEN),
      handlers,
    );
    queryClient.setQueryData(['guest-reservations', 'own', WISH_ID], availableView());

    await act(() => result.current.reserve({ wishId: WISH_ID, guestName: GUEST_NAME }));
    await settle();

    expect(queryClient.getQueryData(['guest-reservations', 'own', WISH_ID])).toBeUndefined();
    expect(sent(fetchMock)).toEqual([GUEST_RESERVE_ROUTE]);
  });

  // F9 T045 (specs/011-gift-history/contracts/api.md, «Типы», G-4, G-5; spec.md FR-033, FR-037).
  it('F9 T045 FR-033, FR-037: G-4 подаренной — gifted: true, запись подтверждена; ответ без gifted — отказ разбора', async () => {
    const own = record({ confirmed: false });
    seedRecords({ [WISH_ID]: own });
    const { result } = renderGuestHook(() => useGuestReservation(WISH_ID, OWN_TOKEN, true), {
      [GUEST_RESERVATION_ROUTE]: () => viewResponse(giftedGuestView()),
    });
    await waitFor(() => {
      expect(result.current.data).toEqual(giftedGuestView());
    });
    expect(storedRecords()).toEqual({ [WISH_ID]: { ...own, confirmed: true } });

    const withoutGifted: Record<string, unknown> = { ...giftedGuestView() };
    delete withoutGifted.gifted;
    stubFetch({ handlers: { [GUEST_RESERVATION_ROUTE]: () => jsonResponse(200, withoutGifted) } });
    await expect(fetchGuestReservation(OWN_TOKEN)).rejects.toBeInstanceOf(ApiError);
  });

  it.each<[string, () => Response, string]>([
    ['204', noContentResponse, 'cancelled'],
    ['404', () => errorResponse(404, 'NOT_FOUND'), 'gone'],
  ])(
    'F9 T045 FR-033, D-43, R-14 F6: G-5 подаренной %s — запись удалена, токена в кэше нет, G-4 не повторяется',
    async (_title, answer, expected) => {
      seedRecords({ [WISH_ID]: record() });
      const { result, queryClient, fetchMock } = renderGuestHook(() => useCancelAsGuest(), {
        [GUEST_CANCEL_ROUTE]: answer,
      });

      let outcome = '';
      await act(async () => {
        outcome = await result.current.cancel(OWN_TOKEN);
      });
      await settle();

      expect(outcome).toBe(expected);
      expect(storedRecords()).toEqual({});
      expect(sent(fetchMock)).toEqual([GUEST_CANCEL_ROUTE]);
      expect(bearerOf(allRequests(fetchMock)[0])).toBe(`Bearer ${OWN_TOKEN}`);
      expect(cacheDump(queryClient)).not.toContain(OWN_TOKEN);
    },
  );
});
