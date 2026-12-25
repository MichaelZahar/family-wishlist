import { focusManager, useQuery, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  deferredResponse,
  expectNoBody,
  jsonBody,
  requestsTo,
  respondInOrder,
  writeRequests,
} from '../test/page';
import { profileHeaderOf } from '../test/profiles';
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
} from '../test/reservations';
import { ApiError } from './client';
import { reservationsQueryKey, sharedReservationsQueryKey } from './query-keys';
import { useCancelReservation, useReserveWish, useSharedReservations } from './reservations';
import { useSharedWishlist, useSharedWishlists } from './shared';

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
              wishlist: { title: 'Книги', ownerDisplayName: 'Галина', event: null },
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

function spyOnCacheWrites(queryClient: QueryClient): () => number {
  const one = vi.spyOn(queryClient, 'setQueryData');
  const many = vi.spyOn(queryClient, 'setQueriesData');
  return () => one.mock.calls.length + many.mock.calls.length;
}
