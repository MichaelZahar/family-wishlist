import { SELECTED_PROFILE_HEADER, type WishPoolResponse } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Link, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { profileQueryKey, wishesQueryKey } from '../api/query-keys';
import { AppRoutes } from '../App';
import i18n from '../i18n';
import { text } from '../test/page';
import { LocationProbe } from '../test/location';
import {
  CHILD,
  CHILDREN_PATH,
  CHILDREN_ROUTE,
  childrenHandler,
  childrenResponse,
  currentPath,
  expectProfileHeader,
  FOREIGN_CHILD,
  MANAGER,
  requestCount,
  SECOND_CHILD,
  UNKNOWN_PROFILE_ID,
} from '../test/profiles';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandlers,
} from '../test/render';
import { FEED_COUNT_ROUTE, feedCountHandler } from '../test/feed';
import { REMINDERS_ROUTE, remindersHandler } from '../test/reminders';
import { ProfileRoute } from './ProfileRoute';
import { useSelectedProfile } from './selected-profile';

// F8 T031 · `ProfileRoute`: выбранный профиль из адреса `/profiles/:profileId/…` (specs/007-child-
// profiles/research.md, R-11, S-5; contracts/api.md, «Страницы web»; spec.md FR-011, FR-033,
// FR-041; US2 сценарии 4, 7, 9; Edge Cases — смена управляющего, удаление ребёнка).
// Данные вымышленные (C14).
//
// Интерфейс (реализует T034): `apps/web/src/profiles/ProfileRoute.tsx` — `ProfileRoute()`, элемент
// маршрута `/profiles/:profileId`; сверяет `:profileId` со списком CH-1 (`manager.profileId` =
// `Me.profile.id`), задаёт контекст `useSelectedProfile` и рендерит `<Outlet />`.
// `:profileId` = свой профиль — замена адреса на тот же путь без префикса. Не UUID, не среди
// управляемых — переход на `/wishes`, уведомление `profiles.unavailable`, `removeQueries` ключей
// `['profile', <id>]`. `404` запроса W-, L-, EV- со страницы ребёнка — перезапрос CH-1.

const WISH_ID = '00000000-0000-4000-8000-000000000b01';
const EMPTY_POOL: WishPoolResponse = { wishes: [], nextCursor: null };
const CHILD_POOL: WishPoolResponse = {
  wishes: [
    {
      id: WISH_ID,
      title: 'Самокат',
      description: null,
      url: null,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
      createdAt: '2026-12-05T10:00:00.000Z',
      gifted: false,
    },
  ],
  nextCursor: null,
};

const OWN_PROBE = 'страница без префикса';
const POOL_STUB = 'пул';

function Probe() {
  const { profileId, profilePath } = useSelectedProfile();
  return (
    <main>
      <h1>{OWN_PROBE}</h1>
      <p data-testid="profile-id">{profileId ?? 'own'}</p>
      <p data-testid="profile-path">{profilePath('/wishes/new')}</p>
    </main>
  );
}

function ProbeRoutes() {
  return (
    <>
      <Routes>
        <Route path="/probe" element={<Probe />} />
        <Route path="/wishes" element={<p>{POOL_STUB}</p>} />
        <Route path="/profiles/:profileId" element={<ProfileRoute />}>
          <Route path="probe" element={<Probe />} />
        </Route>
      </Routes>
      <LocationProbe />
    </>
  );
}

function renderProbe(route: string, handlers: FetchHandlers = {}) {
  return renderWithProviders(<ProbeRoutes />, {
    route,
    me: MANAGER,
    handlers: {
      [CHILDREN_ROUTE]: childrenHandler(CHILD, SECOND_CHILD, FOREIGN_CHILD),
      ...handlers,
    },
  });
}

const PROFILE_LINK = 'ссылка теста';

// `linkTo` — адрес ссылки теста рядом с приложением.
function renderApp(route: string, handlers: FetchHandlers = {}, linkTo?: string) {
  return renderWithProviders(
    <>
      <AppRoutes />
      {linkTo !== undefined && <Link to={linkTo}>{PROFILE_LINK}</Link>}
      <LocationProbe />
    </>,
    {
      route,
      me: MANAGER,
      handlers: {
        [CHILDREN_ROUTE]: childrenHandler(CHILD, SECOND_CHILD, FOREIGN_CHILD),
        // F15 T018 (R-12): каркас запрашивает RM-1.
        [REMINDERS_ROUTE]: remindersHandler(),
        // F14 T061: и FD-2.
        [FEED_COUNT_ROUTE]: feedCountHandler(),
        'GET /api/wishes': () => jsonResponse(200, EMPTY_POOL),
        ...handlers,
      },
    },
  );
}

// F6 R-15, «Кэш до первого монтирования»: `RequireAuth` удаляет кэш при первом монтировании. Данные
// профиля кладутся на открытой `/settings`, затем — переход на страницу профиля: удалить их может
// только `ProfileRoute`.
async function renderWithCachedPool(profileId: string, handlers: FetchHandlers = {}) {
  const result = renderApp('/settings', handlers, `/profiles/${profileId}/wishes`);
  await screen.findByRole('heading', { level: 1, name: text('ru', 'settings.title') });
  result.queryClient.setQueryData(wishesQueryKey(profileId), {
    pages: [CHILD_POOL],
    pageParams: [null],
  });
  expect(result.queryClient.getQueryData(wishesQueryKey(profileId))).toBeDefined();
  fireEvent.click(screen.getByRole('link', { name: PROFILE_LINK }));
  return result;
}

async function expectUnavailable() {
  await waitFor(() => {
    expect(currentPath()).toBe('/wishes');
  });
  expect(await screen.findByText(text('ru', 'profiles.unavailable'))).toBeDefined();
}

describe('F8 T031 ProfileRoute: контекст выбранного профиля (R-11)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T031 FR-041: /profiles/<управляемый ребёнок>/… — контекст ребёнка, profilePath сохраняет префикс', async () => {
    renderProbe(`/profiles/${CHILD.id}/probe`);

    expect(await screen.findByRole('heading', { level: 1, name: OWN_PROBE })).toBeDefined();
    expect(screen.getByTestId('profile-id').textContent).toBe(CHILD.id);
    expect(screen.getByTestId('profile-path').textContent).toBe(`/profiles/${CHILD.id}/wishes/new`);
    expect(currentPath()).toBe(`/profiles/${CHILD.id}/probe`);
  });

  it('F8 T031 FR-041: второй управляемый ребёнок — свой контекст', async () => {
    renderProbe(`/profiles/${SECOND_CHILD.id}/probe`);

    await screen.findByRole('heading', { level: 1, name: OWN_PROBE });
    expect(screen.getByTestId('profile-id').textContent).toBe(SECOND_CHILD.id);
  });

  it('F8 T031 FR-011, US2 сценарий 4: вне ProfileRoute — свой профиль, profilePath без префикса', async () => {
    renderProbe('/probe');

    await screen.findByRole('heading', { level: 1, name: OWN_PROBE });
    expect(screen.getByTestId('profile-id').textContent).toBe('own');
    expect(screen.getByTestId('profile-path').textContent).toBe('/wishes/new');
  });

  it('F8 T031 R-11: /profiles/<свой id>/… — замена адреса на тот же путь без префикса', async () => {
    renderProbe(`/profiles/${MANAGER.profile.id}/probe`);

    await waitFor(() => {
      expect(currentPath()).toBe('/probe');
    });
    expect(screen.getByTestId('profile-id').textContent).toBe('own');
  });

  it.each([
    ['не UUID', 'not-a-uuid'],
    ['ребёнок под управлением другого', FOREIGN_CHILD.id],
    ['несуществующий профиль', UNKNOWN_PROFILE_ID],
  ])(
    'F8 T031 FR-033, US2 сценарий 9: :profileId — %s → переход на /wishes',
    async (_title, profileId) => {
      renderProbe(`/profiles/${profileId}/probe`);

      await waitFor(() => {
        expect(currentPath()).toBe('/wishes');
      });
      expect(screen.getByText(POOL_STUB)).toBeDefined();
      expect(screen.queryByText(OWN_PROBE)).toBeNull();
    },
  );
});

describe('F8 T031 ProfileRoute в приложении: пул ребёнка, отказ, кэш (R-11, S-5)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T031 US2 сценарий 7, FR-041: /profiles/<ребёнок>/wishes — пул ребёнка, W-1 с X-Profile-Id, ключ кэша [profile, id, …]', async () => {
    const { fetchMock, queryClient } = renderApp(`/profiles/${CHILD.id}/wishes`, {
      'GET /api/wishes': () => jsonResponse(200, CHILD_POOL),
    });

    expect(
      await screen.findByRole('heading', { level: 1, name: text('ru', 'wishes.pool.title') }),
    ).toBeDefined();
    expect(await screen.findByText('Самокат')).toBeDefined();
    expectProfileHeader(fetchMock, CHILD.id);
    expect(queryClient.getQueryData(wishesQueryKey(CHILD.id))).toBeDefined();
    expect(queryClient.getQueryData(wishesQueryKey(undefined))).toBeUndefined();
    expect(currentPath()).toBe(`/profiles/${CHILD.id}/wishes`);
  });

  it.each([
    ['не UUID', 'not-a-uuid'],
    ['ребёнок под управлением другого', FOREIGN_CHILD.id],
    ['несуществующий профиль', UNKNOWN_PROFILE_ID],
  ])(
    'F8 T031 US2 сценарий 9, S-5: :profileId — %s → /wishes, profiles.unavailable, данные профиля удалены из кэша',
    async (_title, profileId) => {
      const { fetchMock, queryClient } = await renderWithCachedPool(profileId);

      await expectUnavailable();
      expect(queryClient.getQueryData(wishesQueryKey(profileId))).toBeUndefined();
      expect(queryClient.getQueryCache().findAll({ queryKey: profileQueryKey(profileId) })).toEqual(
        [],
      );
      // Открыт свой пул: последний W-1 — без заголовка.
      await waitFor(() => {
        expect(requestCount(fetchMock, 'GET', '/api/wishes')).toBeGreaterThan(0);
      });
      expect(
        await screen.findByRole('heading', { level: 1, name: text('ru', 'wishes.pool.title') }),
      ).toBeDefined();
    },
  );

  it('F8 T031 Edge Cases, S-5: 404 W-1 на странице ребёнка → перезапрос CH-1; управление снято → /wishes, profiles.unavailable, кэш ребёнка удалён', async () => {
    // Управление снимается в момент ответа 404: до него CH-1 отдаёт ребёнка под управлением актора.
    let removed = false;
    const { fetchMock, queryClient } = renderApp(`/profiles/${CHILD.id}/wishes`, {
      [CHILDREN_ROUTE]: () =>
        jsonResponse(
          200,
          removed
            ? childrenResponse({
                ...CHILD,
                manager: { profileId: FOREIGN_CHILD.manager.profileId, displayName: 'Борис' },
              })
            : childrenResponse(CHILD),
        ),
      'GET /api/wishes': (init) => {
        if (!new Headers(init?.headers).has(SELECTED_PROFILE_HEADER))
          return jsonResponse(200, EMPTY_POOL);
        removed = true;
        return errorResponse(404, 'NOT_FOUND');
      },
    });

    await expectUnavailable();
    expect(requestCount(fetchMock, 'GET', CHILDREN_PATH)).toBeGreaterThanOrEqual(2);
    expect(queryClient.getQueryCache().findAll({ queryKey: profileQueryKey(CHILD.id) })).toEqual(
      [],
    );
  });

  it('F8 T075-R3: 500 CH-1 на странице ребёнка — путь остаётся, errors.generic в role="alert", без profiles.unavailable, кэш ребёнка не удалён', async () => {
    const { queryClient } = await renderWithCachedPool(CHILD.id, {
      [CHILDREN_ROUTE]: () => errorResponse(500, 'INTERNAL_ERROR'),
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(text('ru', 'errors.generic'));
    expect(currentPath()).toBe(`/profiles/${CHILD.id}/wishes`);
    expect(screen.queryByText(text('ru', 'profiles.unavailable'))).toBeNull();
    expect(queryClient.getQueryData(wishesQueryKey(CHILD.id))).toBeDefined();
    expect(
      queryClient.getQueryCache().findAll({ queryKey: profileQueryKey(CHILD.id) }),
    ).not.toEqual([]);
  });

  it('F8 T031 Edge Cases: 404 W-3 (желание удалено), управление не снято → перезапрос CH-1, профиль ребёнка остаётся', async () => {
    const { fetchMock } = renderApp(`/profiles/${CHILD.id}/wishes/${WISH_ID}`, {
      [CHILDREN_ROUTE]: childrenHandler(CHILD),
      [`GET /api/wishes/${WISH_ID}`]: () => errorResponse(404, 'NOT_FOUND'),
      [`GET /api/wishes/${WISH_ID}/wishlists`]: () => errorResponse(404, 'NOT_FOUND'),
      'GET /api/wishlists': () => jsonResponse(200, { wishlists: [] }),
    });

    await waitFor(() => {
      expect(requestCount(fetchMock, 'GET', CHILDREN_PATH)).toBeGreaterThanOrEqual(2);
    });
    expect(await screen.findByText(text('ru', 'errors.notFound'))).toBeDefined();
    expect(currentPath()).toBe(`/profiles/${CHILD.id}/wishes/${WISH_ID}`);
    expect(screen.queryByText(text('ru', 'profiles.unavailable'))).toBeNull();
  });
});
