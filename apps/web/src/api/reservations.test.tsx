import type {
  MyReservation,
  MyReservationsResponse,
  WishlistReservationsResponse,
} from '@family-wishlist/shared';
import {
  focusManager,
  useQuery,
  type QueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { Route, Routes } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { closedView } from '../test/guest-reservations';
import {
  deferredResponse,
  expectNoBody,
  jsonBody,
  requestsTo,
  respondInOrder,
  writeRequests,
} from '../test/page';
import { ProfileRoute } from '../profiles/ProfileRoute';
import { CHILD, CHILDREN_ROUTE, childrenHandler, MANAGER, profileHeaderOf } from '../test/profiles';
import { refocusWindow, settle } from '../test/reminders';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
  type FetchHandlers,
  type FetchMock,
} from '../test/render';
import {
  cancelPath,
  cancelRoute,
  GIFTED_PATH,
  GIFTED_ROUTE,
  mine,
  noContentResponse,
  RESERVATION_ID,
  RESERVE_PATH,
  RESERVE_ROUTE,
  reservationsBody,
  reservationsHandler,
  reservationsResponse,
  sharedReservationsPath,
  sharedReservationsRoute,
  taken,
  takenByGuest,
  takenByMember,
  wishlistReservationsPath,
  wishlistReservationsRoute,
} from '../test/reservations';
import { ApiError } from './client';
import * as queryKeys from './query-keys';
import { reservationsQueryKey, sharedReservationsQueryKey } from './query-keys';
import * as reservationsApi from './reservations';
import { useCancelReservation, useReserveWish, useSharedReservations } from './reservations';
import { useSharedWishlist, useSharedWishlists } from './shared';
import { useWishlistWishes } from './wishlists';

// F6 T027 · SH-3, RS-1, RS-3 из web (specs/010-reservations/research.md, R-12, R-13; contracts/api.md;
// spec.md FR-006…FR-008, FR-021). Данные вымышленные (C14).
//
// Интерфейс (реализует T031):
//   apps/web/src/api/query-keys.ts — `sharedReservationsQueryKey(wishlistId)` =
//   `['shared', wishlistId, 'reservations']`; `reservationsQueryKey` = `['reservations']`;
//   apps/web/src/api/reservations.ts —
//   `useSharedReservations(wishlistId)`: результат `useQuery`, `data` — `SharedReservationsResponse`;
//   `useReserveWish()`: результат `useMutation`, `mutate({ wishId })`;
//   `useCancelReservation()`: результат `useMutation`, `mutate(reservationId)`; `data` — `'cancelled'`
//   при `204`, `'gone'` при `404`: страница не объявляет отмену, которой не было.

const WISHLIST_ID = '00000000-0000-4000-8000-000000000e11';
const WISH_ID = '00000000-0000-4000-8000-000000000e21';
const OTHER_WISH_ID = '00000000-0000-4000-8000-000000000e22';
const SH1_PATH = '/api/shared-wishlists';
const SH2_PATH = `/api/shared-wishlists/${WISHLIST_ID}`;
const SH3_PATH = sharedReservationsPath(WISHLIST_ID);
const SH3_ROUTE = sharedReservationsRoute(WISHLIST_ID);
const SH3_KEY = ['shared', WISHLIST_ID, 'reservations'];
const RESERVE = 'забронировать';
const CANCEL = 'отменить';

function StateProbe() {
  const { status, data } = useSharedReservations(WISHLIST_ID);
  const states = data?.reservations.map((item) => `${item.wishId.slice(-2)}:${item.state}`) ?? [];
  return <output data-testid="state">{`${status}|${states.join(',')}`}</output>;
}

// Открытые экраны, которые зависят от броней: SH-1, SH-2 и список `['reservations']` (RS-2, US4).
function Dependents({ onList }: { onList: () => void }) {
  useSharedWishlists();
  useSharedWishlist(WISHLIST_ID);
  useQuery({
    queryKey: ['reservations'],
    queryFn: () => {
      onList();
      return null;
    },
  });
  return null;
}

function MutationProbe() {
  const reserve = useReserveWish();
  const cancel = useCancelReservation();
  const code = (error: unknown) => (error instanceof ApiError ? error.code : '');
  return (
    <>
      <button
        type="button"
        onClick={() => {
          reserve.mutate({ wishId: WISH_ID });
        }}
      >
        {RESERVE}
      </button>
      <button
        type="button"
        onClick={() => {
          cancel.mutate(RESERVATION_ID);
        }}
      >
        {CANCEL}
      </button>
      <output data-testid="reserve">{`${reserve.status}|${code(reserve.error)}`}</output>
      <output data-testid="cancel">
        {`${cancel.status}|${cancel.data ?? ''}|${code(cancel.error)}`}
      </output>
    </>
  );
}

async function expectOutput(id: string, value: string) {
  await waitFor(() => {
    expect(screen.getByTestId(id).textContent).toBe(value);
  });
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

function stateRequests(fetchMock: FetchMock): number {
  return requestsTo(fetchMock, 'GET', SH3_PATH).length;
}

afterEach(() => {
  focusManager.setFocused(undefined);
});

describe('F6 T027 useSharedReservations (SH-3)', () => {
  it('F6 T027 R-12: ключи — ["shared", wishlistId, "reservations"] и ["reservations"]', () => {
    expect(sharedReservationsQueryKey(WISHLIST_ID)).toEqual(SH3_KEY);
    expect(reservationsQueryKey).toEqual(['reservations']);
  });

  it('F6 T027 R-12, FR-006: один GET без X-Profile-Id; ответ — в кэше под ключом R-12', async () => {
    const { fetchMock, queryClient } = renderWithProviders(<StateProbe />, {
      handlers: { [SH3_ROUTE]: reservationsHandler(mine(WISH_ID), taken(OTHER_WISH_ID)) },
    });

    await expectOutput('state', 'success|21:mine,22:taken');
    expect(queryClient.getQueryData(SH3_KEY)).toEqual(
      reservationsBody(mine(WISH_ID), taken(OTHER_WISH_ID)),
    );
    const requests = requestsTo(fetchMock, 'GET', SH3_PATH);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url.search).toBe('');
    expect(profileHeaderOf(requests[0])).toBeNull();
  });

  it('F6 T027 R-12, FR-021: gcTime: 0 — страница закрыта, данных в кэше нет; повторное открытие прежних не показывает', async () => {
    function Toggle() {
      const [shown, setShown] = useState(true);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setShown((value) => !value);
            }}
          >
            переключить
          </button>
          {shown && <StateProbe />}
        </>
      );
    }
    const second = deferredResponse();
    const { queryClient } = renderWithProviders(<Toggle />, {
      handlers: {
        [SH3_ROUTE]: respondInOrder(
          () => reservationsResponse(taken(WISH_ID)),
          () => second.promise,
        ),
      },
    });
    await expectOutput('state', 'success|21:taken');

    click('переключить');
    await waitFor(() => {
      expect(queryClient.getQueryCache().find({ queryKey: SH3_KEY })).toBeUndefined();
    });

    click('переключить');
    await expectOutput('state', 'pending|');
    second.resolve(reservationsResponse());
    await expectOutput('state', 'success|');
  });

  it.each<[string, FetchHandler]>([
    ['500 INTERNAL_ERROR', () => errorResponse(500, 'INTERNAL_ERROR')],
    [
      '200 с телом не по sharedReservationsResponseSchema',
      () => jsonResponse(200, { reservations: [{ wishId: WISH_ID, state: 'mine' }] }),
    ],
  ])('F6 T027 contracts/api.md, «Типы»: %s — ошибка запроса', async (_title, handler) => {
    renderWithProviders(<StateProbe />, { handlers: { [SH3_ROUTE]: handler } });

    await expectOutput('state', 'error|');
  });
});

describe('F6 T027 useReserveWish (RS-1), useCancelReservation (RS-3)', () => {
  // `states` — ответы SH-3 по порядку; остальные экраны отвечают одинаково.
  async function renderMutations(
    states: (() => Response | Promise<Response>)[],
    handlers: FetchHandlers,
    initial: string,
  ) {
    const onList = vi.fn();
    const result = renderWithProviders(
      <>
        <StateProbe />
        <Dependents onList={onList} />
        <MutationProbe />
      </>,
      {
        handlers: {
          [SH3_ROUTE]: respondInOrder(...states),
          [`GET ${SH1_PATH}`]: () => jsonResponse(200, { wishlists: [], nextCursor: null }),
          [`GET ${SH2_PATH}`]: () =>
            jsonResponse(200, {
              wishlist: {
                title: 'Книги',
                ownerDisplayName: 'Галина',
                event: null,
                archived: false,
              },
              wishes: [],
              nextCursor: null,
            }),
          ...handlers,
        },
      },
    );
    // Запросы SH-1, SH-2, SH-3 и `['reservations']`.
    const counts = () => [
      requestsTo(result.fetchMock, 'GET', SH1_PATH).length,
      requestsTo(result.fetchMock, 'GET', SH2_PATH).length,
      stateRequests(result.fetchMock),
      onList.mock.calls.length,
    ];
    await expectOutput('state', initial);
    await settle();
    expect(counts()).toEqual([1, 1, 1, 1]);
    return { ...result, counts };
  }

  const FREE = 'success|';
  const MINE = 'success|21:mine';
  const TAKEN = 'success|21:taken';

  it("F6 T027 R-12, FR-006: RS-1 — один POST, тело ровно { wishId }, без X-Profile-Id; после 204 перечитаны ['shared'] и ['reservations']", async () => {
    const { fetchMock, counts } = await renderMutations(
      [() => reservationsResponse(), () => reservationsResponse(mine(WISH_ID))],
      { [RESERVE_ROUTE]: noContentResponse },
      FREE,
    );

    click(RESERVE);

    await expectOutput('reserve', 'success|');
    await expectOutput('state', MINE);
    await settle();
    expect(counts()).toEqual([2, 2, 2, 2]);
    expect(writeRequests(fetchMock)).toEqual([RESERVE_ROUTE]);
    const [request] = requestsTo(fetchMock, 'POST', RESERVE_PATH);
    expect(jsonBody(request)).toEqual({ wishId: WISH_ID });
    expect(profileHeaderOf(request)).toBeNull();
  });

  it("F6 T027 R-12, FR-007, FR-008: RS-3 — один DELETE без тела и X-Profile-Id; после 204 перечитаны ['shared'] и ['reservations'], data — 'cancelled'", async () => {
    const { fetchMock, counts } = await renderMutations(
      [() => reservationsResponse(mine(WISH_ID)), () => reservationsResponse()],
      { [cancelRoute(RESERVATION_ID)]: noContentResponse },
      MINE,
    );

    click(CANCEL);

    await expectOutput('cancel', 'success|cancelled|');
    await expectOutput('state', FREE);
    await settle();
    expect(counts()).toEqual([2, 2, 2, 2]);
    expect(writeRequests(fetchMock)).toEqual([cancelRoute(RESERVATION_ID)]);
    const [request] = requestsTo(fetchMock, 'DELETE', cancelPath(RESERVATION_ID));
    expectNoBody(request);
    expect(profileHeaderOf(request)).toBeNull();
  });

  it('F6 T027 «Страницы web», FR-004: RS-1 — 409 → ошибка WISH_ALREADY_RESERVED, SH-3 перечитан', async () => {
    const { fetchMock } = await renderMutations(
      [() => reservationsResponse(), () => reservationsResponse(taken(WISH_ID))],
      { [RESERVE_ROUTE]: () => errorResponse(409, 'WISH_ALREADY_RESERVED') },
      FREE,
    );

    click(RESERVE);

    await expectOutput('reserve', 'error|WISH_ALREADY_RESERVED');
    await expectOutput('state', TAKEN);
    await settle();
    expect(stateRequests(fetchMock)).toBe(2);
  });

  it('F6 T027 «Страницы web», FR-010: RS-1 — 404 → ошибка NOT_FOUND, перечитаны SH-3 и желания SH-2', async () => {
    const { fetchMock } = await renderMutations(
      [() => reservationsResponse(), () => reservationsResponse()],
      { [RESERVE_ROUTE]: () => errorResponse(404, 'NOT_FOUND') },
      FREE,
    );

    click(RESERVE);

    await expectOutput('reserve', 'error|NOT_FOUND');
    await waitFor(() => {
      expect(stateRequests(fetchMock)).toBe(2);
      expect(requestsTo(fetchMock, 'GET', SH2_PATH)).toHaveLength(2);
    });
  });

  it("F6 T027 «Страницы web», FR-008: RS-3 — 404 не ошибка: data — 'gone', перечитаны SH-3 и ['reservations']", async () => {
    const { counts } = await renderMutations(
      [() => reservationsResponse(mine(WISH_ID)), () => reservationsResponse(taken(WISH_ID))],
      { [cancelRoute(RESERVATION_ID)]: () => errorResponse(404, 'NOT_FOUND') },
      MINE,
    );

    click(CANCEL);

    await expectOutput('cancel', 'success|gone|');
    await expectOutput('state', TAKEN);
    await waitFor(() => {
      expect(counts().slice(2)).toEqual([2, 2]);
    });
  });

  // Контроль к предыдущему: `404` — единственный отказ RS-3, который не считается ошибкой.
  it('F6 T027 «Страницы web»: RS-3 — 500 → ошибка INTERNAL_ERROR, состояние прежнее', async () => {
    await renderMutations(
      [
        () => reservationsResponse(mine(WISH_ID)),
        // Перечитывание при 500 документ не задаёт: допустимо, состояние то же.
        () => reservationsResponse(mine(WISH_ID)),
      ],
      { [cancelRoute(RESERVATION_ID)]: () => errorResponse(500, 'INTERNAL_ERROR') },
      MINE,
    );

    click(CANCEL);

    await expectOutput('cancel', 'error||INTERNAL_ERROR');
    await expectOutput('state', MINE);
  });

  // R-13, «Остаток, мутации»: поздний `onSuccess` прежнего пользователя не должен писать в кэш
  // нового. Состояние меняет только ответ SH-3.
  it.each<[string, string, string, FetchHandlers, () => Response, () => Response, string, string]>([
    [
      'RS-1',
      RESERVE,
      'reserve',
      { [RESERVE_ROUTE]: noContentResponse },
      () => reservationsResponse(),
      () => reservationsResponse(mine(WISH_ID)),
      FREE,
      MINE,
    ],
    [
      'RS-3',
      CANCEL,
      'cancel',
      { [cancelRoute(RESERVATION_ID)]: noContentResponse },
      () => reservationsResponse(mine(WISH_ID)),
      () => reservationsResponse(),
      MINE,
      FREE,
    ],
  ])(
    'F6 T027 R-13, S-1: %s только инвалидирует кэш — setQueryData нет, до ответа SH-3 данные прежние',
    async (_title, action, output, handlers, before, after, shownBefore, shownAfter) => {
      const refreshed = deferredResponse();
      const { fetchMock, queryClient } = await renderMutations(
        [before, () => refreshed.promise],
        handlers,
        shownBefore,
      );
      const writes = spyOnCacheWrites(queryClient);
      const cached = queryClient.getQueryData(SH3_KEY);

      click(action);

      await waitFor(() => {
        expect(stateRequests(fetchMock)).toBe(2);
      });
      await settle();
      expect(queryClient.getQueryData(SH3_KEY)).toBe(cached);
      expect(screen.getByTestId('state').textContent).toBe(shownBefore);

      await act(async () => {
        refreshed.resolve(after());
        await refreshed.promise;
      });
      await expectOutput('state', shownAfter);
      await waitFor(() => {
        expect(screen.getByTestId(output).textContent).toMatch(/^success/);
      });
      expect(writes()).toBe(0);
    },
  );

  it('F6 T027 R-12, FR-006: SH-3, начатый до брони, прежнее состояние не возвращает', async () => {
    const stale = deferredResponse();
    const { fetchMock } = await renderMutations(
      [
        () => reservationsResponse(),
        () => stale.promise,
        () => reservationsResponse(mine(WISH_ID)),
      ],
      { [RESERVE_ROUTE]: noContentResponse },
      FREE,
    );
    refocusWindow();
    await waitFor(() => {
      expect(stateRequests(fetchMock)).toBe(2);
    });

    click(RESERVE);
    await expectOutput('state', MINE);

    stale.resolve(reservationsResponse());
    await settle();
    expect(screen.getByTestId('state').textContent).toBe(MINE);
  });
});

// F6 T070 · L-16 из web (specs/010-reservations/contracts/api.md, L-16; research.md, R-6, R-12;
// spec.md FR-002, FR-018, FR-021). Интерфейс (реализует T072):
//   query-keys.ts — `wishlistReservationsQueryKey(profileId, wishlistId)` =
//   `[...wishlistQueryKey(profileId, wishlistId), 'reservations']`;
//   reservations.ts — `useWishlistReservations(wishlistId)`: результат `useQuery`, профиль — из
//   контекста `ProfileRoute`; вне его запроса нет. `useReserveWish`, `useCancelReservation` — без
//   новых аргументов: на странице ребёнка перечитывают и его вишлист.
//
// Тест написан раньше экспортов: модули читаются в обход типов, как `translation` — ключи локалей.
const { useWishlistReservations } = reservationsApi as unknown as {
  useWishlistReservations: (wishlistId: string) => UseQueryResult<WishlistReservationsResponse>;
};
const { wishlistReservationsQueryKey } = queryKeys as unknown as {
  wishlistReservationsQueryKey: (
    profileId: string | undefined,
    wishlistId: string,
  ) => readonly unknown[];
};

describe('F6 T070 useWishlistReservations (L-16)', () => {
  const L16_PATH = wishlistReservationsPath(WISHLIST_ID);
  const L16_ROUTE = wishlistReservationsRoute(WISHLIST_ID);
  const L6_PATH = `/api/wishlists/${WISHLIST_ID}/wishes`;
  const L16_KEY = ['profile', CHILD.id, 'wishlists', WISHLIST_ID, 'reservations'];

  function ChildProbe() {
    const { status, fetchStatus, data } = useWishlistReservations(WISHLIST_ID);
    useWishlistWishes(WISHLIST_ID);
    const states = data?.reservations.map((item) => `${item.wishId.slice(-2)}:${item.state}`) ?? [];
    return <output data-testid="state">{`${status}|${fetchStatus}|${states.join(',')}`}</output>;
  }

  function renderChild(handlers: FetchHandlers, base = `/profiles/${CHILD.id}`) {
    const page = (
      <>
        <ChildProbe />
        <MutationProbe />
      </>
    );
    return renderWithProviders(
      <Routes>
        <Route path="/wishlists/:wishlistId" element={page} />
        <Route path="/profiles/:profileId" element={<ProfileRoute />}>
          <Route path="wishlists/:wishlistId" element={page} />
        </Route>
      </Routes>,
      {
        route: `${base}/wishlists/${WISHLIST_ID}`,
        me: MANAGER,
        handlers: {
          [CHILDREN_ROUTE]: childrenHandler(CHILD),
          [`GET ${L6_PATH}`]: () => jsonResponse(200, { wishes: [], nextCursor: null }),
          ...handlers,
        },
      },
    );
  }

  it('F6 T070 R-12: ключ вложен в ключ вишлиста и содержит profileId', () => {
    expect(wishlistReservationsQueryKey(CHILD.id, WISHLIST_ID)).toEqual(L16_KEY);
    expect(wishlistReservationsQueryKey(undefined, WISHLIST_ID)).toEqual([
      'profile',
      'own',
      'wishlists',
      WISHLIST_ID,
      'reservations',
    ]);
  });

  it('F6 T070 US5.4, FR-018: вишлист ребёнка — один GET с X-Profile-Id; ответ в кэше под ключом R-12, gcTime: 0', async () => {
    const { fetchMock, queryClient, unmount } = renderChild({
      [L16_ROUTE]: reservationsHandler(
        takenByMember(WISH_ID, 'Борис'),
        takenByGuest(OTHER_WISH_ID, 'Оля'),
      ),
    });

    await expectOutput('state', 'success|idle|21:takenByMember,22:takenByGuest');
    expect(queryClient.getQueryData(L16_KEY)).toEqual(
      reservationsBody(takenByMember(WISH_ID, 'Борис'), takenByGuest(OTHER_WISH_ID, 'Оля')),
    );
    const requests = requestsTo(fetchMock, 'GET', L16_PATH);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url.search).toBe('');
    expect(profileHeaderOf(requests[0])).toBe(CHILD.id);

    unmount();
    await waitFor(() => {
      expect(queryClient.getQueryCache().find({ queryKey: L16_KEY })).toBeUndefined();
    });
  });

  it('F6 T070 FR-012, «Страницы web»: свой вишлист — запроса L-16 нет, в том числе после возврата фокуса', async () => {
    const { fetchMock } = renderChild({}, '');

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', L6_PATH)).toHaveLength(1);
    });
    refocusWindow();
    await settle();
    expect(screen.getByTestId('state').textContent).toBe('pending|idle|');
    expect(requestsTo(fetchMock, 'GET', L16_PATH)).toEqual([]);
  });

  // F9: L-16 получает вариант taken — обезличенная бронь (specs/011-gift-history/contracts/api.md,
  // «Типы»; research.md, R-11). До F9 такой ответ был ошибкой разбора.
  it('F9 T010 FR-041: taken в ответе L-16 — состояние taken, не ошибка разбора', async () => {
    renderChild({
      [L16_ROUTE]: () => jsonResponse(200, { reservations: [{ ...taken(WISH_ID), gifted: true }] }),
    });

    await expectOutput('state', 'success|idle|21:taken');
  });

  it.each<[string, string, string, FetchHandlers]>([
    ['RS-1 204', RESERVE, 'success|', { [RESERVE_ROUTE]: noContentResponse }],
    [
      'RS-1 409',
      RESERVE,
      'error|WISH_ALREADY_RESERVED',
      { [RESERVE_ROUTE]: () => errorResponse(409, 'WISH_ALREADY_RESERVED') },
    ],
    [
      'RS-1 404',
      RESERVE,
      'error|NOT_FOUND',
      { [RESERVE_ROUTE]: () => errorResponse(404, 'NOT_FOUND') },
    ],
    [
      'RS-3 204',
      CANCEL,
      'success|cancelled|',
      { [cancelRoute(RESERVATION_ID)]: noContentResponse },
    ],
    [
      'RS-3 404',
      CANCEL,
      'success|gone|',
      { [cancelRoute(RESERVATION_ID)]: () => errorResponse(404, 'NOT_FOUND') },
    ],
  ])(
    'F6 T070 US5.6, FR-002, R-12: %s на странице ребёнка — без X-Profile-Id; L-16 и L-6 перечитаны по одному разу',
    async (_title, action, result, handlers) => {
      const { fetchMock } = renderChild({
        [L16_ROUTE]: respondInOrder(
          () => reservationsResponse(),
          () => reservationsResponse(mine(WISH_ID)),
        ),
        ...handlers,
      });
      await expectOutput('state', 'success|idle|');
      expect(requestsTo(fetchMock, 'GET', L6_PATH)).toHaveLength(1);

      click(action);

      await expectOutput(action === RESERVE ? 'reserve' : 'cancel', result);
      await expectOutput('state', 'success|idle|21:mine');
      await settle();
      expect(requestsTo(fetchMock, 'GET', L16_PATH)).toHaveLength(2);
      expect(requestsTo(fetchMock, 'GET', L6_PATH)).toHaveLength(2);
      const [method, path] =
        action === RESERVE ? ['POST', RESERVE_PATH] : ['DELETE', cancelPath(RESERVATION_ID)];
      const [request, ...rest] = requestsTo(fetchMock, method, path);
      expect(rest).toEqual([]);
      expect(profileHeaderOf(request)).toBeNull();
    },
  );
});

describe('F6 T070 useSharedReservations: имена admin (SH-3)', () => {
  it('F6 T070 US5.8, FR-021: роль снята — ответ без имён заменяет прежний, имён в кэше нет', async () => {
    const { queryClient } = renderWithProviders(<StateProbe />, {
      handlers: {
        [SH3_ROUTE]: respondInOrder(
          () =>
            reservationsResponse(
              takenByMember(WISH_ID, 'Борис'),
              takenByGuest(OTHER_WISH_ID, 'Оля'),
            ),
          () => reservationsResponse(taken(WISH_ID), taken(OTHER_WISH_ID)),
        ),
      },
    });
    await expectOutput('state', 'success|21:takenByMember,22:takenByGuest');

    refocusWindow();

    await expectOutput('state', 'success|21:taken,22:taken');
    const cached = JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map(({ state }) => state),
    );
    expect(cached).not.toContain('Борис');
    expect(cached).not.toContain('Оля');
  });
});

// F9 T045 · RS-4 «Подаренные» из web (specs/011-gift-history/contracts/api.md, RS-4; research.md, R-14;
// spec.md FR-032, FR-036). Интерфейс (реализует T047):
//   query-keys.ts — `giftedReservationsQueryKey` = `['reservations', 'gifted']`: под `['reservations']`,
//   поэтому RS-1 и RS-3 его инвалидируют;
//   reservations.ts — `useGiftedReservations()`: результат `useInfiniteQuery`, как `useMyReservations`.
// Тест написан раньше экспортов: модули читаются в обход типов.
const { useGiftedReservations } = reservationsApi as unknown as {
  useGiftedReservations: () => { status: string; data?: { pages: MyReservationsResponse[] } };
};
const { giftedReservationsQueryKey } = queryKeys as unknown as {
  giftedReservationsQueryKey: readonly unknown[];
};

describe('F9 T045 useGiftedReservations (RS-4), «Не подарил(а)» (RS-3)', () => {
  const GIFTED_KEY = ['reservations', 'gifted'];
  const GIVEN: MyReservation = {
    ...closedView('unavailable', 'Кубики'),
    gifted: true,
    id: RESERVATION_ID,
  };

  function giftedPage(...reservations: MyReservation[]): Response {
    return jsonResponse(200, { reservations, nextCursor: null });
  }

  function GiftedProbe() {
    const { status, data } = useGiftedReservations();
    const shown = data?.pages.flatMap(({ reservations }) => reservations.map(({ title }) => title));
    return <output data-testid="gifted">{`${status}|${(shown ?? []).join(',')}`}</output>;
  }

  function renderGifted(handler: FetchHandler, handlers: FetchHandlers = {}) {
    return renderWithProviders(
      <>
        <GiftedProbe />
        <MutationProbe />
      </>,
      { handlers: { [GIFTED_ROUTE]: handler, ...handlers } },
    );
  }

  it('F9 T045 FR-036, R-14: ключ под ["reservations"]; один GET без X-Profile-Id и cursor; страница закрыта — данных в кэше нет', async () => {
    expect(giftedReservationsQueryKey).toEqual(GIFTED_KEY);
    const { fetchMock, queryClient, unmount } = renderGifted(() => giftedPage(GIVEN));

    await expectOutput('gifted', 'success|Кубики');
    const requests = requestsTo(fetchMock, 'GET', GIFTED_PATH);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url.search).toBe('');
    expect(profileHeaderOf(requests[0])).toBeNull();
    expect(queryClient.getQueryData(GIFTED_KEY)).toBeDefined();

    unmount();
    await waitFor(() => {
      expect(queryClient.getQueryCache().find({ queryKey: GIFTED_KEY })).toBeUndefined();
    });
  });

  it('F9 T045 contracts/api.md, «Типы»: элемент без gifted — ошибка запроса', async () => {
    const withoutGifted: Record<string, unknown> = { ...GIVEN };
    delete withoutGifted.gifted;
    renderGifted(() => jsonResponse(200, { reservations: [withoutGifted], nextCursor: null }));

    await expectOutput('gifted', 'error|');
  });

  it.each<[string, () => Response, string]>([
    ['204', noContentResponse, 'success|cancelled|'],
    ['404', () => errorResponse(404, 'NOT_FOUND'), 'success|gone|'],
  ])(
    'F9 T045 FR-032, R-13 F6: RS-3 %s — RS-4 перечитан; до ответа данные прежние, setQueryData нет',
    async (_title, answer, outcome) => {
      const refreshed = deferredResponse();
      const { fetchMock, queryClient } = renderGifted(
        respondInOrder(
          () => giftedPage(GIVEN),
          () => refreshed.promise,
        ),
        { [cancelRoute(RESERVATION_ID)]: answer },
      );
      await expectOutput('gifted', 'success|Кубики');
      const writes = spyOnCacheWrites(queryClient);

      click(CANCEL);

      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET', GIFTED_PATH)).toHaveLength(2);
      });
      await settle();
      expect(screen.getByTestId('gifted').textContent).toBe('success|Кубики');

      await act(async () => {
        refreshed.resolve(giftedPage());
        await refreshed.promise;
      });
      await expectOutput('gifted', 'success|');
      await expectOutput('cancel', outcome);
      expect(writes()).toBe(0);
    },
  );
});

function spyOnCacheWrites(queryClient: QueryClient): () => number {
  const one = vi.spyOn(queryClient, 'setQueryData');
  const many = vi.spyOn(queryClient, 'setQueriesData');
  return () => one.mock.calls.length + many.mock.calls.length;
}
