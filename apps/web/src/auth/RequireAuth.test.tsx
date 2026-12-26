import { recipientWishlistPageSchema, type Me } from '@family-wishlist/shared';
import { focusManager, useQueryClient } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Link, Outlet, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { sharedWishlistQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import { SharedWishlistPage } from '../pages/SharedWishlistPage';
import { deferredResponse, requestsTo } from '../test/page';
import { refocusWindow, settle } from '../test/reminders';
import { errorResponse, jsonResponse, makeMe, renderWithProviders } from '../test/render';
import { reservationsHandler, sharedReservationsRoute } from '../test/reservations';
import { RequireAuth } from './RequireAuth';
import { RequireGuest } from './RequireGuest';

const PROTECTED = 'защищённая страница';
const SETTINGS = 'страница настроек';
const LOGIN = 'страница входа';
const REGISTER = 'страница регистрации';

function TestRoutes() {
  return (
    <Routes>
      <Route element={<RequireAuth />}>
        <Route path="/" element={<p>{PROTECTED}</p>} />
        <Route path="/settings" element={<p>{SETTINGS}</p>} />
      </Route>
      <Route element={<RequireGuest />}>
        <Route path="/login" element={<p>{LOGIN}</p>} />
        <Route path="/register" element={<p>{REGISTER}</p>} />
      </Route>
    </Routes>
  );
}

// Запрос `me` не завершается: состояние загрузки.
const pendingMe = { 'GET /api/me': () => new Promise<Response>(() => {}) };

describe('RequireAuth', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['/', '/settings'])('T025: без сессии %s ведёт на /login', async (route) => {
    renderWithProviders(<TestRoutes />, { route, me: null });

    expect(await screen.findByText(LOGIN)).toBeDefined();
    expect(screen.queryByText(PROTECTED)).toBeNull();
    expect(screen.queryByText(SETTINGS)).toBeNull();
  });

  it('T025: с сессией показывает вложенный маршрут', async () => {
    renderWithProviders(<TestRoutes />, { route: '/settings', me: makeMe() });

    expect(await screen.findByText(SETTINGS)).toBeDefined();
    expect(screen.queryByText(LOGIN)).toBeNull();
  });

  it('T025: пока запрос me идёт — role="status", без страницы и без перенаправления', async () => {
    renderWithProviders(<TestRoutes />, { route: '/', handlers: pendingMe });

    expect(await screen.findByRole('status')).toBeDefined();
    expect(screen.queryByText(PROTECTED)).toBeNull();
    expect(screen.queryByText(LOGIN)).toBeNull();
  });
});

describe('RequireGuest', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['/login', '/register'])('T025: с сессией %s ведёт на /', async (route) => {
    renderWithProviders(<TestRoutes />, { route, me: makeMe() });

    expect(await screen.findByText(PROTECTED)).toBeDefined();
    expect(screen.queryByText(LOGIN)).toBeNull();
    expect(screen.queryByText(REGISTER)).toBeNull();
  });

  it.each([
    ['/login', LOGIN],
    ['/register', REGISTER],
  ])('T025: без сессии %s показывает вложенный маршрут', async (route, text) => {
    renderWithProviders(<TestRoutes />, { route, me: null });

    expect(await screen.findByText(text)).toBeDefined();
    expect(screen.queryByText(PROTECTED)).toBeNull();
  });

  it('T025: пока запрос me идёт — role="status", без страницы и без перенаправления', async () => {
    renderWithProviders(<TestRoutes />, { route: '/login', handlers: pendingMe });

    expect(await screen.findByRole('status')).toBeDefined();
    expect(screen.queryByText(LOGIN)).toBeNull();
    expect(screen.queryByText(PROTECTED)).toBeNull();
  });
});

// F6 T016 · смена пользователя без сигнала соседней вкладки (specs/010-reservations/research.md,
// R-13; S-1, A-1; spec.md FR-012, N-SEC-02): E-2 по фокусу вернул другого пользователя.
// `SharedWishlistPage` не вызывает `useMe` и сама не перерисовывается. Данные вымышленные (C14).
describe('F6 T016 RequireAuth: E-2 вернул другого пользователя', () => {
  const WISHLIST_ID = '00000000-0000-4000-8000-000000000d01';
  const PAGE_PATH = `/api/shared-wishlists/${WISHLIST_ID}`;
  const PAGE_LINK = 'к вишлисту';
  const HOME_LINK = 'на главную';
  const DRAFT = 'черновик';
  const FIRST: Me = makeMe();
  const SECOND: Me = makeMe({
    user: { id: '00000000-0000-4000-8000-000000000d02', email: 'boris@example.test' },
    profile: {
      id: '00000000-0000-4000-8000-000000000d03',
      displayName: 'Борис',
      language: 'ru',
    },
  });
  const FIRST_TITLE = 'Вишлист прежнего';
  const SECOND_TITLE = 'Вишлист нового';

  function sharedPage(title: string): Response {
    return jsonResponse(
      200,
      recipientWishlistPageSchema.parse({
        wishlist: { title, ownerDisplayName: 'Галина', event: null, archived: false },
        wishes: [],
        nextCursor: null,
      }),
    );
  }

  function Frame() {
    return (
      <>
        <Link to="/">{HOME_LINK}</Link>
        <Link to={`/shared/${WISHLIST_ID}`}>{PAGE_LINK}</Link>
        <input aria-label={DRAFT} />
        <Outlet />
      </>
    );
  }

  // Состояние кэша на момент рендера страницы: очистка после рендера сюда уже не попадёт.
  function CacheProbe() {
    const queryClient = useQueryClient();
    const cached = queryClient.getQueryData(sharedWishlistQueryKey(WISHLIST_ID)) !== undefined;
    return <output>{cached ? 'кэш есть' : 'кэша нет'}</output>;
  }

  function SwitchRoutes() {
    return (
      <Routes>
        <Route element={<RequireAuth />}>
          <Route element={<Frame />}>
            <Route path="/" element={<CacheProbe />} />
            <Route path="/shared/:wishlistId" element={<SharedWishlistPage />} />
          </Route>
        </Route>
        <Route element={<RequireGuest />}>
          <Route path="/login" element={<p>{LOGIN}</p>} />
        </Route>
      </Routes>
    );
  }

  // `shared` — ответы SH-2 по порядку запросов.
  function renderSwitch(...shared: (() => Response | Promise<Response>)[]) {
    const server: { session: Me | null } = { session: FIRST };
    let index = 0;
    const result = renderWithProviders(<SwitchRoutes />, {
      route: `/shared/${WISHLIST_ID}`,
      handlers: {
        'GET /api/me': () =>
          server.session
            ? jsonResponse(200, server.session)
            : errorResponse(401, 'UNAUTHENTICATED'),
        [sharedReservationsRoute(WISHLIST_ID)]: reservationsHandler(),
        [`GET ${PAGE_PATH}`]: () => {
          const next = shared[index];
          index += 1;
          if (!next) throw new Error('Лишний SH-2');
          return next();
        },
      },
    });
    const sharedRequests = () => requestsTo(result.fetchMock, 'GET', PAGE_PATH).length;
    return { ...result, server, sharedRequests };
  }

  function draft(): HTMLInputElement {
    return screen.getByLabelText<HTMLInputElement>(DRAFT);
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  it.each([
    ['данные прежнего на экране, повторный SH-2 в полёте', true],
    ['первый SH-2 прежнего в полёте', false],
  ])(
    'F6 T016 R-13, S-1, FR-012, N-SEC-02: %s — данных прежнего нет ни до, ни после позднего ответа',
    async (_title, loaded) => {
      const late = deferredResponse();
      const second = deferredResponse();
      const { server, sharedRequests } = renderSwitch(
        ...(loaded ? [() => sharedPage(FIRST_TITLE)] : []),
        () => late.promise,
        () => second.promise,
      );
      const inFlight = loaded ? 2 : 1;
      if (loaded) {
        await screen.findByText(FIRST_TITLE);
        refocusWindow();
      }
      await waitFor(() => {
        expect(sharedRequests()).toBe(inFlight);
      });
      await settle();

      server.session = SECOND;
      refocusWindow();

      // Новое поддерево начинает со своего SH-2.
      await waitFor(() => {
        expect(sharedRequests()).toBe(inFlight + 1);
      });
      expect(screen.queryByText(FIRST_TITLE)).toBeNull();
      late.resolve(sharedPage(FIRST_TITLE));
      await settle();
      expect(screen.queryByText(FIRST_TITLE)).toBeNull();

      second.resolve(sharedPage(SECOND_TITLE));
      expect(await screen.findByText(SECOND_TITLE)).toBeDefined();
      expect(screen.queryByText(FIRST_TITLE)).toBeNull();
    },
  );

  it('F6 T016 R-13: тот же пользователь с новой ролью дерево не перемонтирует, кэш остаётся; другой — перемонтирует', async () => {
    const { server, fetchMock } = renderSwitch(
      () => sharedPage(FIRST_TITLE),
      () => sharedPage(FIRST_TITLE),
      // Перезапрос по фокусу и запрос нового поддерева: сессия уже другого пользователя.
      () => sharedPage(SECOND_TITLE),
      () => sharedPage(SECOND_TITLE),
    );
    await screen.findByText(FIRST_TITLE);
    fireEvent.change(draft(), { target: { value: 'не отправлено' } });

    server.session = { ...FIRST, role: 'member' };
    refocusWindow();
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', '/api/me')).toHaveLength(2);
    });
    await settle();
    expect(draft().value).toBe('не отправлено');
    expect(screen.getByText(FIRST_TITLE)).toBeDefined();

    server.session = SECOND;
    refocusWindow();
    await waitFor(() => {
      expect(draft().value).toBe('');
    });
    expect(await screen.findByText(SECOND_TITLE)).toBeDefined();
  });

  it('F6 T016 R-13, A-1, FR-012: me — null, затем по фокусу другой пользователь — кэш прежнего удалён до рендера страницы', async () => {
    const second = deferredResponse();
    const { server, queryClient, sharedRequests } = renderSwitch(
      () => sharedPage(FIRST_TITLE),
      () => second.promise,
    );
    await screen.findByText(FIRST_TITLE);
    fireEvent.click(screen.getByRole('link', { name: HOME_LINK }));
    expect(await screen.findByText('кэш есть')).toBeDefined();

    // Сессия закончилась: E-2 → null, глобального `401` нет, кэш прежнего остаётся.
    server.session = null;
    refocusWindow();
    await screen.findByText(LOGIN);
    expect(queryClient.getQueryData(sharedWishlistQueryKey(WISHLIST_ID))).toBeDefined();

    server.session = SECOND;
    refocusWindow();
    expect((await screen.findByRole('status')).textContent).toBe('кэша нет');
    expect(queryClient.getQueryData(sharedWishlistQueryKey(WISHLIST_ID))).toBeUndefined();

    fireEvent.click(screen.getByRole('link', { name: PAGE_LINK }));
    await waitFor(() => {
      expect(sharedRequests()).toBe(2);
    });
    expect(screen.queryByText(FIRST_TITLE)).toBeNull();
    second.resolve(sharedPage(SECOND_TITLE));
    expect(await screen.findByText(SECOND_TITLE)).toBeDefined();
  });
});
