import { APP_INFO, type Me } from '@family-wishlist/shared';
import { focusManager, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createRef, useImperativeHandle, type Ref } from 'react';
import { useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { App, AppRoutes } from './App';
import i18n from './i18n';
import {
  FEED_COUNT_ROUTE,
  FEED_PATH,
  feedCountHandler,
  feedHandlers,
  feedResponse,
  makeAddedEntry,
  makeRemovedEntry,
  makeUpdatedEntry,
} from './test/feed';
import { allRequests, deferredResponse, requestsTo, text } from './test/page';
import {
  ARCHIVE_PATH,
  ARCHIVE_ROUTE,
  archiveResponse,
  SHARED_ARCHIVE_PATH,
  SHARED_ARCHIVE_ROUTE,
} from './test/archive';
import { LocationProbe } from './test/location';
import {
  CHILD,
  CHILDREN_ROUTE,
  childrenHandler,
  currentPath,
  expectNoProfileHeaderOutsideScope,
  expectProfileHeader,
  MANAGER,
  profileHeaderOf,
  SECOND_CHILD,
} from './test/profiles';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  stubFetch,
  translation,
  type FetchMock,
  type RenderWithProvidersOptions,
} from './test/render';
import {
  makeReminder,
  refocusWindow,
  REMINDERS_PATH,
  REMINDERS_ROUTE,
  remindersHandler,
  remindersResponse,
  settle,
} from './test/reminders';
import {
  availableView,
  bearerOf,
  GUEST_RESERVATION_PATH,
  GUEST_RESERVATION_ROUTE,
  OWN_TOKEN,
  viewResponse,
} from './test/guest-reservations';
import {
  GIFTED_ROUTE,
  reservationsHandler,
  reservationsResponse,
  sharedReservationsRoute,
  takenByMember,
  wishlistReservationsPath,
  wishlistReservationsRoute,
} from './test/reservations';
import { openOtherTab } from './test/session-channel';

// Маршруты приложения. `Layout` запрашивает RM-1 (F15 T018, R-12) и FD-2 (F14 T061) на каждой странице
// с сессией.
function renderRoutes({ handlers, ...options }: RenderWithProvidersOptions) {
  return renderWithProviders(<AppRoutes />, {
    ...options,
    handlers: {
      [REMINDERS_ROUTE]: remindersHandler(),
      [FEED_COUNT_ROUTE]: feedCountHandler(),
      ...handlers,
    },
  });
}

// Заголовок страницы-заглушки: `<h1>` с текстом ключа `<страница>.title` в локали ru.
async function expectPage(titleKey: string) {
  const title = translation('ru', titleKey);
  if (!title) throw new Error(`В ru.json нет ключа ${titleKey}`);

  const heading = await screen.findByRole('heading', { level: 1 });
  expect(heading.textContent).toBe(title);
  expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
}

const PAGE_TITLE_KEYS = [
  'register.title',
  'login.title',
  'invite.title',
  'resetPassword.title',
  'family.title',
  'invitations.title',
  'settings.title',
];

// Желание для маршрута `/wishes/:wishId` (T032). Данные вымышленные (C14).
const WISH_ID = '00000000-0000-4000-8000-000000000301';
const WISH = {
  id: WISH_ID,
  title: 'Настольная игра',
  description: null,
  url: null,
  price: null,
  currency: null,
  imageUrl: null,
  store: null,
  parseStatus: 'not_parsed',
  createdAt: '2026-12-05T10:00:00.000Z',
  gifted: false,
};

// Вишлист для маршрутов `/wishlists/:wishlistId` (F4 T042). Данные вымышленные (C14).
const WISHLIST_ID = '00000000-0000-4000-8000-000000000501';

// Событие для маршрута `/events/:eventId/edit` (F4 T064). Данные вымышленные (C14).
const EVENT_ID = '00000000-0000-4000-8000-000000000831';
const EVENT = {
  id: EVENT_ID,
  type: 'custom',
  title: 'Выпускной',
  date: '2099-06-25',
  yearly: false,
  createdAt: '2026-12-05T10:00:00.000Z',
};

describe('AppRoutes', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'T026, N-UX-04: заголовки страниц есть в локали %s и различаются между страницами',
    (language) => {
      const titles = PAGE_TITLE_KEYS.map((key) => translation(language, key)?.trim());

      expect(titles.filter((title) => !title)).toEqual([]);
      expect(new Set(titles).size).toBe(PAGE_TITLE_KEYS.length);
    },
  );

  it.each([
    ['/register', 'register.title'],
    ['/login', 'login.title'],
  ])('T026: без сессии %s открывает свою страницу', async (route, titleKey) => {
    renderRoutes({ route, me: null });

    await expectPage(titleKey);
  });

  it.each([
    ['/', 'family.title'],
    ['/invitations', 'invitations.title'],
    ['/settings', 'settings.title'],
  ])('T026: с сессией %s открывает свою страницу', async (route, titleKey) => {
    renderRoutes({ route, me: makeMe({ role: 'admin' }) });

    await expectPage(titleKey);
  });

  it.each([
    ['/invite#invitation-token-stub', 'invite.title'],
    ['/reset-password#reset-token-stub', 'resetPassword.title'],
  ])('T026: %s открывается и без сессии, и с сессией', async (route, titleKey) => {
    const guest = renderRoutes({ route, me: null });
    await expectPage(titleKey);
    guest.unmount();

    renderRoutes({ route, me: makeMe() });
    await expectPage(titleKey);
  });

  it.each(['/', '/invitations', '/settings'])(
    'T026: без сессии защищённый путь %s ведёт на /login',
    async (route) => {
      renderRoutes({ route, me: null });

      await expectPage('login.title');
    },
  );

  // T032 · User Story 2, сценарий 4 (FR-030): маршруты F2 под `RequireAuth`; без сессии запросов
  // W-1…W-3 нет.
  it.each(['/wishes', '/wishes/new', `/wishes/${WISH_ID}`])(
    'T032, FR-030, US2-4: без сессии %s ведёт на /login, запросов к /api/wishes нет',
    async (route) => {
      const { fetchMock } = renderRoutes({ route, me: null });

      await expectPage('login.title');
      const wishRequests = allRequests(fetchMock).filter((request) =>
        request.url.pathname.startsWith('/api/wishes'),
      );
      expect(wishRequests).toEqual([]);
    },
  );

  // F4 T042 · User Story 2, сценарий 5 (FR-043): маршруты F4 под `RequireAuth`; без сессии
  // запросов L-1…L-9 нет.
  it.each([
    '/wishlists',
    '/wishlists/new',
    `/wishlists/${WISHLIST_ID}`,
    `/wishlists/${WISHLIST_ID}/add`,
  ])(
    'F4 T042, FR-043, US2-5: без сессии %s ведёт на /login, запросов к /api/wishlists нет',
    async (route) => {
      const { fetchMock } = renderRoutes({ route, me: null });

      await expectPage('login.title');
      const wishlistRequests = allRequests(fetchMock).filter((request) =>
        request.url.pathname.startsWith('/api/wishlists'),
      );
      expect(wishlistRequests).toEqual([]);
    },
  );

  // F4 T064 · User Story 5 (FR-043): маршруты событий под `RequireAuth`; без сессии запросов
  // EV-1…EV-5 нет. Контроль — с сессией те же пути открывают свои страницы, а не `/`.
  it.each(['/events', '/events/new', `/events/${EVENT_ID}/edit`])(
    'F4 T064, FR-043: без сессии %s ведёт на /login, запросов к /api/events нет',
    async (route) => {
      const { fetchMock } = renderRoutes({ route, me: null });

      await expectPage('login.title');
      const eventRequests = allRequests(fetchMock).filter((request) =>
        request.url.pathname.startsWith('/api/events'),
      );
      expect(eventRequests).toEqual([]);
    },
  );

  // F5 T033 · User Story 2, сценарий 10 (FR-042, R-17): маршруты `/shared` и `/shared/:wishlistId`
  // под `RequireAuth`; без сессии запросов SH-1, SH-2 нет. Контроль — с сессией `/shared` открывает
  // «Открытые мне», а не `/login`.
  it.each(['/shared', `/shared/${WISHLIST_ID}`])(
    'F5 T033 FR-042, US2 сценарий 10: без сессии %s ведёт на /login, запросов к /api/shared-wishlists нет',
    async (route) => {
      const { fetchMock } = renderRoutes({ route, me: null });

      await expectPage('login.title');
      const sharedRequests = allRequests(fetchMock).filter((request) =>
        request.url.pathname.startsWith('/api/shared-wishlists'),
      );
      expect(sharedRequests).toEqual([]);
    },
  );

  it('F5 T033 FR-042: с сессией /shared открывает «Открытые мне», не ведёт на /login', async () => {
    renderRoutes({
      route: '/shared',
      me: makeMe(),
      handlers: {
        'GET /api/shared-wishlists': () => jsonResponse(200, { wishlists: [], nextCursor: null }),
      },
    });

    await expectPage('shared.list.title');
  });

  // F14 T028 (FR-001; specs/009-updates-feed/contracts/api.md, «Страницы web»): `/feed` под
  // `RequireAuth`. Случай с сессией — в том же тесте: без маршрута `/feed` тоже ведёт на `/login`,
  // через `*` и `/`.
  it('F14 T028 FR-001, FR-015: /feed с сессией открывает «Обновления»; без сессии ведёт на /login, FD-1 не уходит', async () => {
    const withSession = renderRoutes({ route: '/feed', me: makeMe(), handlers: feedHandlers() });
    expect(await screen.findByRole('heading', { level: 1, name: 'Обновления' })).toBeDefined();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    await waitFor(() => {
      expect(requestsTo(withSession.fetchMock, 'GET', FEED_PATH)).toHaveLength(1);
    });
    withSession.unmount();

    const { fetchMock } = renderRoutes({ route: '/feed', me: null, handlers: feedHandlers() });
    await expectPage('login.title');
    expect(
      allRequests(fetchMock).filter((request) => request.url.pathname.startsWith(FEED_PATH)),
    ).toEqual([]);
  });

  it.each([
    ['/events', 'events.list.title'],
    ['/events/new', 'events.new.title'],
    [`/events/${EVENT_ID}/edit`, 'events.edit.title'],
  ])('F4 T064: с сессией %s открывает свою страницу', async (route, titleKey) => {
    renderRoutes({
      route,
      me: makeMe(),
      handlers: {
        'GET /api/events': () => jsonResponse(200, { events: [] }),
        [`GET /api/events/${EVENT_ID}`]: () => jsonResponse(200, EVENT),
      },
    });

    await expectPage(titleKey);
  });

  it('T032, FR-015: с сессией /wishes/:wishId открывает страницу желания, не ведёт на /', async () => {
    const { fetchMock } = renderRoutes({
      route: `/wishes/${WISH_ID}`,
      me: makeMe(),
      handlers: { [`GET /api/wishes/${WISH_ID}`]: () => jsonResponse(200, WISH) },
    });

    const heading = await screen.findByRole('heading', { level: 1, name: WISH.title });
    expect(heading).toBeDefined();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(
      allRequests(fetchMock).filter((request) => request.url.pathname === `/api/wishes/${WISH_ID}`),
    ).toHaveLength(1);
  });

  it.each(['/login', '/register'])('T026: с сессией %s ведёт на /', async (route) => {
    renderRoutes({ route, me: makeMe() });

    await expectPage('family.title');
  });

  it('T026: неизвестный путь с сессией ведёт на /', async () => {
    renderRoutes({ route: '/no-such-page', me: makeMe() });

    await expectPage('family.title');
  });

  it('T026: неизвестный путь без сессии ведёт через / на /login', async () => {
    renderRoutes({ route: '/no-such-page', me: null });

    await expectPage('login.title');
  });
});

// F7 T014: глобальный 401 (specs/005-admin-panel/research.md, R-11; FR-012; US4 сценарий 5).
// Участника удалили в другой вкладке: E-4 отвечает 401 — RequireAuth ведёт на /login.
describe('F7 T014 R-11 глобальный 401', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  function meRequests(fetchMock: Parameters<typeof allRequests>[0]) {
    return allRequests(fetchMock).filter(
      (request) => request.method === 'GET' && request.url.pathname === '/api/me',
    );
  }

  it('F7 T014 R-11 FR-012 US4-5: вошедший на /, E-4 → 401 UNAUTHENTICATED — переход на /login, данных семьи на экране нет', async () => {
    const me = makeMe({ role: 'admin' });
    renderRoutes({
      route: '/',
      me,
      handlers: { 'GET /api/family/members': () => errorResponse(401, 'UNAUTHENTICATED') },
    });

    // FamilyPage рендерит свой <h1> до ответа E-4: ждём заголовок страницы входа по имени.
    const loginTitle = translation('ru', 'login.title');
    if (!loginTitle) throw new Error('В ru.json нет ключа login.title');
    await screen.findByRole('heading', { level: 1, name: loginTitle });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.queryByText(me.family.name)).toBeNull();
    expect(screen.queryByText(me.profile.displayName)).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  // Страж цикла: fetchMe сам превращает 401 E-2 в null, глобальный обработчик его не видит.
  // До F7 переход `/` → `/login` уже даёт 2 запроса E-2 (новый наблюдатель `me` в RequireGuest
  // перезапрашивает устаревшие данные); F7 не добавляет запросов сверх этого.
  it('F7 T014 R-11: E-2 → 401 без сессии — запросы /api/me не повторяются после перехода, цикла нет', async () => {
    const { fetchMock } = renderRoutes({ route: '/', me: null });

    await expectPage('login.title');
    await new Promise((resolve) => setTimeout(resolve, 50));
    const settled = meRequests(fetchMock).length;
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(settled).toBeLessThanOrEqual(2);
    expect(meRequests(fetchMock)).toHaveLength(settled);
  });
});

describe('Layout', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['/', '/invitations', '/settings'])(
    'T026: на %s навигация показывает название приложения и ссылки на / и /settings',
    async (route) => {
      renderRoutes({ route, me: makeMe() });

      const nav = await screen.findByRole('navigation');
      expect(within(nav).getByText(APP_INFO.name)).toBeDefined();
      const hrefs = within(nav)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href'));
      expect(hrefs).toContain('/');
      expect(hrefs).toContain('/settings');
    },
  );

  it.each([
    ['ru', 'Семейные вишлисты с бронированием подарков'],
    ['en', 'Family wishlists with gift reservations'],
  ] as const)('T026, N-UX-04: показывает подзаголовок на языке %s', async (language, tagline) => {
    await i18n.changeLanguage(language);
    const me = makeMe();
    renderRoutes({
      route: '/',
      me: { ...me, profile: { ...me.profile, language } },
    });

    expect(await screen.findByText(tagline)).toBeDefined();
  });

  it.each(['/login', '/register'])('T026: на %s навигации каркаса нет', async (route) => {
    renderRoutes({ route, me: null });

    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('navigation')).toBeNull();
  });
});

describe('App', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
    window.history.replaceState(null, '', '/');
  });

  it('T026: собирает провайдеры и роутер — без сессии / ведёт на /login', async () => {
    stubFetch({ me: null });

    render(<App />);

    await expectPage('login.title');
    expect(window.location.pathname).toBe('/login');
  });
});

// F8 T031 · маршруты выбранного профиля (specs/007-child-profiles/research.md, R-11;
// contracts/api.md, «Страницы web»; spec.md FR-011, FR-041; US2 сценарии 4, 7). Адреса под
// `/profiles/:profileId` открывают те же страницы F2–F4, что и адреса своего профиля; каждый запрос
// W-, L-, EV- со страницы ребёнка несёт `X-Profile-Id`, со своей страницы — нет.
describe('F8 T031 маршруты /profiles/:profileId/…', () => {
  const CHILD_WISHLIST_ID = '00000000-0000-4000-8000-000000000c01';
  const CHILD_WISHLIST = {
    id: CHILD_WISHLIST_ID,
    title: 'Подарки Маше',
    event: null,
    createdAt: '2026-12-05T10:00:00.000Z',
    isOpen: false,
    archivesOn: null,
    archive: null,
  };
  const EMPTY_PAGE = { wishes: [], nextCursor: null };

  const handlers = {
    [CHILDREN_ROUTE]: childrenHandler(CHILD),
    [REMINDERS_ROUTE]: remindersHandler(),
    [FEED_COUNT_ROUTE]: feedCountHandler(),
    'GET /api/family/members': () =>
      jsonResponse(200, {
        members: [
          {
            profileId: MANAGER.profile.id,
            displayName: MANAGER.profile.displayName,
            role: 'member',
          },
        ],
      }),
    'GET /api/wishes': () => jsonResponse(200, EMPTY_PAGE),
    [`GET /api/wishes/${WISH_ID}`]: () => jsonResponse(200, WISH),
    [`GET /api/wishes/${WISH_ID}/wishlists`]: () => jsonResponse(200, { wishlistIds: [] }),
    'GET /api/wishlists': () => jsonResponse(200, { wishlists: [CHILD_WISHLIST] }),
    [`GET /api/wishlists/${CHILD_WISHLIST_ID}`]: () => jsonResponse(200, CHILD_WISHLIST),
    [`GET /api/wishlists/${CHILD_WISHLIST_ID}/wishes`]: () => jsonResponse(200, EMPTY_PAGE),
    [wishlistReservationsRoute(CHILD_WISHLIST_ID)]: reservationsHandler(),
    [`GET /api/wishlists/${CHILD_WISHLIST_ID}/pool`]: () => jsonResponse(200, EMPTY_PAGE),
    [`GET /api/wishlists/${CHILD_WISHLIST_ID}/access`]: () =>
      jsonResponse(200, { recipients: [], link: { active: false } }),
    'GET /api/events': () => jsonResponse(200, { events: [EVENT] }),
    [`GET /api/events/${EVENT_ID}`]: () => jsonResponse(200, EVENT),
  };

  // Путь своего профиля и заголовок `<h1>` страницы: ключ локали или строка данных.
  const PAGES: [path: string, title: () => string][] = [
    ['/wishes', () => text('ru', 'wishes.pool.title')],
    ['/wishes/new', () => text('ru', 'wishes.new.title')],
    [`/wishes/${WISH_ID}`, () => WISH.title],
    [`/wishes/${WISH_ID}/edit`, () => text('ru', 'wishes.edit.title')],
    ['/wishlists', () => text('ru', 'wishlists.list.title')],
    ['/wishlists/new', () => text('ru', 'wishlists.new.title')],
    [`/wishlists/${CHILD_WISHLIST_ID}`, () => CHILD_WISHLIST.title],
    [`/wishlists/${CHILD_WISHLIST_ID}/add`, () => text('ru', 'wishlists.add.title')],
    [`/wishlists/${CHILD_WISHLIST_ID}/edit`, () => text('ru', 'wishlists.edit.title')],
    ['/events', () => text('ru', 'events.list.title')],
    ['/events/new', () => text('ru', 'events.new.title')],
    [`/events/${EVENT_ID}/edit`, () => text('ru', 'events.edit.title')],
  ];

  // Страницы создания запросов W-, L-, EV- до отправки формы не делают.
  const WITHOUT_REQUESTS = new Set(['/wishes/new', '/events/new']);

  function renderRoute(route: string) {
    return renderWithProviders(
      <>
        <AppRoutes />
        <LocationProbe />
      </>,
      { route, me: MANAGER, handlers },
    );
  }

  // `<Navigate>` меняет адрес в `startTransition`: `<h1>` появляется раньше, чем эффекты страницы
  // отправляют запрос. Запрос с неверным заголовком остаётся в журнале — ожидание его не скрывает.
  async function waitForProfileHeader(fetchMock: FetchMock, profileId: string | null) {
    await waitFor(() => {
      expectProfileHeader(fetchMock, profileId);
    });
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(PAGES)(
    'F8 T031 FR-041, US2 сценарий 7: /profiles/<ребёнок>%s открывает ту же страницу; запросы W-, L-, EV- — с X-Profile-Id ребёнка',
    async (path, title) => {
      const { fetchMock } = renderRoute(`/profiles/${CHILD.id}${path}`);

      expect(await screen.findByRole('heading', { level: 1, name: title() })).toBeDefined();
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      expect(currentPath()).toBe(`/profiles/${CHILD.id}${path}`);
      if (!WITHOUT_REQUESTS.has(path)) expectProfileHeader(fetchMock, CHILD.id);
      expectNoProfileHeaderOutsideScope(fetchMock);
    },
  );

  it.each(PAGES)(
    'F8 T031 FR-011, US2 сценарий 4: %s без префикса — свой профиль, X-Profile-Id нет',
    async (path, title) => {
      const { fetchMock } = renderRoute(path);

      expect(await screen.findByRole('heading', { level: 1, name: title() })).toBeDefined();
      expect(currentPath()).toBe(path);
      if (!WITHOUT_REQUESTS.has(path)) expectProfileHeader(fetchMock, null);
      expectNoProfileHeaderOutsideScope(fetchMock);
    },
  );

  it('F8 T031 R-11: /profiles/<ребёнок> → /profiles/<ребёнок>/wishes', async () => {
    const { fetchMock } = renderRoute(`/profiles/${CHILD.id}`);

    expect(
      await screen.findByRole('heading', { level: 1, name: text('ru', 'wishes.pool.title') }),
    ).toBeDefined();
    expect(currentPath()).toBe(`/profiles/${CHILD.id}/wishes`);
    await waitForProfileHeader(fetchMock, CHILD.id);
  });

  it('F8 T031 R-11: /profiles/<свой id>/wishlists → /wishlists без X-Profile-Id', async () => {
    const { fetchMock } = renderRoute(`/profiles/${MANAGER.profile.id}/wishlists`);

    await waitFor(() => {
      expect(currentPath()).toBe('/wishlists');
    });
    expect(
      await screen.findByRole('heading', { level: 1, name: text('ru', 'wishlists.list.title') }),
    ).toBeDefined();
    await waitForProfileHeader(fetchMock, null);
  });

  it('F8 T031 US2 сценарий 4, FR-030 F2: без сессии /profiles/<ребёнок>/wishes ведёт на /login, запросов W-, CH-1 нет', async () => {
    const { fetchMock } = renderRoutes({
      route: `/profiles/${CHILD.id}/wishes`,
      me: null,
    });

    await expectPage('login.title');
    const leaked = allRequests(fetchMock).filter(
      (request) =>
        request.url.pathname.startsWith('/api/wishes') ||
        request.url.pathname.startsWith('/api/family/children'),
    );
    expect(leaked).toEqual([]);
  });
});

// F8 T038. Источник: specs/007-child-profiles/tasks.md T038; spec.md US3 сценарий 7, FR-037;
// quickstart.md, шаг 24. Маршруты выбранного профиля — под `RequireAuth`: без сессии переход на
// `/login`, запросов W-, L-, EV- и CH-1 нет.
describe('F8 T038 маршруты профиля без сессии', () => {
  const CHILD_WISHLIST_ID = '00000000-0000-4000-8000-000000000c02';

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each([
    `/profiles/${CHILD.id}/wishes`,
    `/profiles/${CHILD.id}/wishlists/${CHILD_WISHLIST_ID}`,
    `/profiles/${CHILD.id}/events`,
  ])(
    'F8 T038 FR-037, US3 сценарий 7: без сессии %s → /login, запросов W-, L-, EV-, CH-1 нет',
    async (route) => {
      const { fetchMock } = renderWithProviders(
        <>
          <AppRoutes />
          <LocationProbe />
        </>,
        { route, me: null },
      );

      await expectPage('login.title');
      await waitFor(() => {
        expect(currentPath()).toBe('/login');
      });
      const leaked = allRequests(fetchMock).filter(({ url }) =>
        ['/api/wishes', '/api/wishlists', '/api/events', '/api/family/children'].some((prefix) =>
          url.pathname.startsWith(prefix),
        ),
      );
      expect(leaked).toEqual([]);
      expect(screen.queryByText(CHILD.displayName)).toBeNull();
    },
  );
});

// Смена сессии в одной вкладке: F15 T031, F14 T049. Данные вымышленные (C14).
const SECOND_USER: Me = makeMe({
  user: { id: '00000000-0000-4000-8000-000000000b01', email: 'boris@example.test' },
  profile: {
    id: '00000000-0000-4000-8000-000000000b02',
    displayName: 'Борис',
    language: 'ru',
  },
  family: { id: '00000000-0000-4000-8000-000000000b03', name: 'Примеровы' },
  role: 'member',
});

// Сервер с одной сессией: B-2 её завершает, B-1 открывает сессию второго пользователя.
function renderSession(
  route: string,
  reminders: (session: Me) => Response | Promise<Response>,
  feed: (session: Me) => Response | Promise<Response> = () => jsonResponse(200, feedResponse()),
) {
  const server: { session: Me | null } = { session: MANAGER };
  const unauthenticated = () => errorResponse(401, 'UNAUTHENTICATED');
  const result = renderWithProviders(
    <>
      <AppRoutes />
      <LocationProbe />
    </>,
    {
      route,
      handlers: {
        'GET /api/me': () =>
          server.session ? jsonResponse(200, server.session) : unauthenticated(),
        'POST /api/auth/sign-out': () => {
          server.session = null;
          return jsonResponse(200, { success: true });
        },
        'POST /api/auth/sign-in/email': () => {
          server.session = SECOND_USER;
          return jsonResponse(200, {
            redirect: false,
            token: 'test-session-token',
            user: { id: SECOND_USER.user.id, email: SECOND_USER.user.email, name: 'Борис' },
          });
        },
        [CHILDREN_ROUTE]: childrenHandler(),
        'GET /api/family/members': () => jsonResponse(200, { members: [] }),
        'GET /api/shared-wishlists': () => jsonResponse(200, { wishlists: [], nextCursor: null }),
        [REMINDERS_ROUTE]: () => (server.session ? reminders(server.session) : unauthenticated()),
        ...feedHandlers(() => (server.session ? feed(server.session) : unauthenticated())),
      },
    },
  );
  return { ...result, server };
}

async function signOut() {
  fireEvent.click(await screen.findByRole('button', { name: text('ru', 'nav.signOut') }));
  await findLogin();
}

async function signInAsSecondUser() {
  fireEvent.change(screen.getByLabelText(text('ru', 'login.email')), {
    target: { value: SECOND_USER.user.email },
  });
  fireEvent.change(screen.getByLabelText(text('ru', 'login.password')), {
    target: { value: 'abcdefghij' },
  });
  fireEvent.click(screen.getByRole('button', { name: text('ru', 'login.submit') }));
  await screen.findByRole('heading', { level: 1, name: text('ru', 'family.title') });
}

async function findLogin() {
  await screen.findByRole('heading', { level: 1, name: text('ru', 'login.title') });
  expect(currentPath()).toBe('/login');
}

// F15 T031 · смена пользователя в той же вкладке и отказ `401` (specs/008-event-reminders/spec.md
// US2.8, FR-032; research.md, R-9, R-13, S-4; N-SEC-02). Данные вымышленные (C14).
describe('F15 T031 напоминания и смена сессии', () => {
  const FIRST_REMINDERS = [
    makeReminder({
      eventId: '00000000-0000-4000-8000-000000000b11',
      eventTitle: 'Юбилей',
      ownerDisplayName: 'Галина',
      wishlists: [{ id: '00000000-0000-4000-8000-000000000b21', title: 'Инструменты' }],
    }),
    makeReminder({
      eventId: '00000000-0000-4000-8000-000000000b12',
      eventTitle: 'Выпускной',
      ownerDisplayName: 'Дмитрий',
      wishlists: [{ id: '00000000-0000-4000-8000-000000000b22', title: 'Книги' }],
    }),
  ];
  const FIRST_TEXTS = ['Юбилей', 'Галина', 'Инструменты', 'Выпускной', 'Дмитрий', 'Книги'];
  const SECOND_REMINDER = makeReminder({
    eventId: '00000000-0000-4000-8000-000000000b13',
    eventTitle: 'Новоселье',
    ownerDisplayName: 'Елена',
    wishlists: [{ id: '00000000-0000-4000-8000-000000000b23', title: 'Посуда' }],
  });
  const SHARED = text('ru', 'nav.shared');

  // Выход переключает язык на язык браузера (FR-029 F1).
  beforeEach(async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['ru-RU', 'ru']);
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function expectNoFirstReminders() {
    const content = document.body.textContent;
    expect(FIRST_TEXTS.filter((value) => content.includes(value))).toEqual([]);
    expect(content).not.toContain('2 напоминания');
  }

  // Второй пользователь вошёл, его RM-1 без ответа: счётчика и блока нет ни на `/`, ни на `/shared`.
  async function expectNothingWhilePending() {
    await settle();
    expectNoFirstReminders();
    const link = screen.getByRole('link', { name: SHARED });
    expect(link.textContent.trim()).toBe(SHARED);
    fireEvent.click(link);
    await screen.findByRole('heading', { level: 1, name: text('ru', 'shared.list.title') });
    await settle();
    expectNoFirstReminders();
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
  }

  async function expectOnlySecondReminder() {
    await screen.findByRole('link', { name: `${SHARED}, 1 напоминание` });
    expect(await screen.findByText('Новоселье')).toBeDefined();
    expectNoFirstReminders();
  }

  it('F15 T031 US2.8, N-SEC-02, R-9: выход и вход другого пользователя в той же вкладке — прежних напоминаний и счётчика нет и до ответа его RM-1', async () => {
    const second = deferredResponse();
    const { fetchMock } = renderSession('/shared', (session) =>
      session === MANAGER
        ? jsonResponse(200, remindersResponse(...FIRST_REMINDERS))
        : second.promise,
    );
    await screen.findByRole('link', { name: `${SHARED}, 2 напоминания` });
    expect(await screen.findByText('Юбилей')).toBeDefined();

    await signOut();
    expectNoFirstReminders();
    await signInAsSecondUser();

    await expectNothingWhilePending();
    expect(requestsTo(fetchMock, 'GET', REMINDERS_PATH)).toHaveLength(2);

    second.resolve(jsonResponse(200, remindersResponse(SECOND_REMINDER)));
    await expectOnlySecondReminder();
  });

  it.each(['до входа', 'после входа'] as const)(
    'F15 T031 US2.8, N-SEC-02, S-4: ответ RM-1, начатый до выхода, пришёл %s другого пользователя — прежние напоминания не возвращаются',
    async (moment) => {
      const first = deferredResponse();
      const second = deferredResponse();
      const { fetchMock, queryClient } = renderSession('/', (session) =>
        session === MANAGER ? first.promise : second.promise,
      );
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET', REMINDERS_PATH)).toHaveLength(1);
      });
      const answerFirst = async () => {
        first.resolve(jsonResponse(200, remindersResponse(...FIRST_REMINDERS)));
        await settle();
      };

      await signOut();
      if (moment === 'до входа') {
        await answerFirst();
        expect(queryClient.getQueryData(['reminders'])).toBeUndefined();
        expect(currentPath()).toBe('/login');
      }
      await signInAsSecondUser();
      if (moment === 'после входа') await answerFirst();

      await expectNothingWhilePending();
      second.resolve(jsonResponse(200, remindersResponse(SECOND_REMINDER)));
      await expectOnlySecondReminder();
    },
  );

  it('F15 T031 FR-032, R-9: 401 первого RM-1 — переход на /login, запрос не повторяется', async () => {
    const { fetchMock, server } = renderSession('/', () => {
      server.session = null;
      return errorResponse(401, 'UNAUTHENTICATED');
    });

    await findLogin();
    await settle(50);
    expect(currentPath()).toBe('/login');
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(requestsTo(fetchMock, 'GET', REMINDERS_PATH)).toHaveLength(1);
  });

  it('F15 T031 FR-032, N-SEC-02, R-9: 401 повторного RM-1 при напоминаниях в кэше — /login, напоминаний нет ни на экране, ни в кэше', async () => {
    let expired = false;
    const { fetchMock, queryClient, server } = renderSession('/', () => {
      if (!expired) return jsonResponse(200, remindersResponse(...FIRST_REMINDERS));
      server.session = null;
      return errorResponse(401, 'UNAUTHENTICATED');
    });
    const link = await screen.findByRole('link', { name: `${SHARED}, 2 напоминания` });

    expired = true;
    fireEvent.click(link);

    await findLogin();
    await settle(50);
    expect(currentPath()).toBe('/login');
    expectNoFirstReminders();
    expect(queryClient.getQueryData(['reminders'])).toBeUndefined();
    // Блок, ещё не размонтированный, может запросить RM-1 ещё раз; цикла нет.
    const sent = requestsTo(fetchMock, 'GET', REMINDERS_PATH).length;
    expect(sent).toBeGreaterThanOrEqual(2);
    await settle(100);
    expect(requestsTo(fetchMock, 'GET', REMINDERS_PATH)).toHaveLength(sent);
  });
});

// F14 T049 · лента и смена сессии (US2.2; specs/009-updates-feed/spec.md FR-015, N-SEC-02;
// research.md, R-14: «Очистка кэша при смене сессии и глобальный `401` действуют без правки»).
describe('F14 T049 лента и смена сессии', () => {
  const FIRST_FEED = feedResponse([makeAddedEntry(), makeUpdatedEntry()], {
    nextCursor: 'cursor-1',
  });
  const FIRST_TEXTS = ['Атлас мира', 'Книги', 'Галина', 'Настольная игра', 'На Новый год'];
  const SECOND_ENTRY = makeRemovedEntry();

  // Выход переключает язык на язык браузера (FR-029 F1).
  beforeEach(async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['ru-RU', 'ru']);
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function renderFeedSession(feed: (session: Me) => Response | Promise<Response>) {
    return renderSession('/feed', () => jsonResponse(200, remindersResponse()), feed);
  }

  function expectNoFirstFeed() {
    const content = document.body.textContent;
    expect(FIRST_TEXTS.filter((value) => content.includes(value))).toEqual([]);
  }

  // Данных прежней ленты нет ни под одним ключом `['feed', …]`.
  function expectNoFirstFeedInCache(queryClient: QueryClient) {
    const cached = JSON.stringify(queryClient.getQueriesData({ queryKey: ['feed'] }));
    expect(FIRST_TEXTS.filter((value) => cached.includes(value))).toEqual([]);
  }

  async function openFeed() {
    fireEvent.click(screen.getByRole('link', { name: text('ru', 'nav.feed') }));
    await screen.findByRole('heading', { level: 1, name: text('ru', 'feed.title') });
  }

  function feedRequests(fetchMock: FetchMock) {
    return requestsTo(fetchMock, 'GET', FEED_PATH);
  }

  it('F14 T049 US2.2, FR-015, N-SEC-02: выход и вход другого пользователя в той же вкладке — прежней ленты нет и до ответа его FD-1', async () => {
    const second = deferredResponse();
    const { fetchMock, queryClient } = renderFeedSession((session) =>
      session === MANAGER ? jsonResponse(200, FIRST_FEED) : second.promise,
    );
    await screen.findByRole('link', { name: 'Книги' });

    await signOut();
    expectNoFirstFeed();
    expectNoFirstFeedInCache(queryClient);
    await signInAsSecondUser();
    await openFeed();
    await settle();
    expectNoFirstFeed();
    expect(feedRequests(fetchMock)).toHaveLength(2);

    second.resolve(jsonResponse(200, feedResponse([SECOND_ENTRY])));
    await screen.findByRole('link', { name: 'Для дачи' });
    expectNoFirstFeed();
  });

  it('F14 T049 US2.2, FR-015, N-SEC-02: ответ FD-1, начатый до выхода, пришёл в открытую ленту другого пользователя — прежних записей нет, показан ответ его FD-1', async () => {
    const first = deferredResponse();
    const second = deferredResponse();
    const { fetchMock } = renderFeedSession((session) =>
      session === MANAGER ? first.promise : second.promise,
    );
    await waitFor(() => {
      expect(feedRequests(fetchMock)).toHaveLength(1);
    });

    await signOut();
    await signInAsSecondUser();
    await openFeed();
    await settle();
    first.resolve(jsonResponse(200, FIRST_FEED));
    await settle();
    expectNoFirstFeed();
    expect(feedRequests(fetchMock)).toHaveLength(2);

    second.resolve(jsonResponse(200, feedResponse([SECOND_ENTRY])));
    await screen.findByRole('link', { name: 'Для дачи' });
    expectNoFirstFeed();
  });

  it('F14 T049 US2.2, FR-015: 401 первой страницы FD-1 — переход на /login, запрос не повторяется', async () => {
    const { fetchMock, server } = renderFeedSession(() => {
      server.session = null;
      return errorResponse(401, 'UNAUTHENTICATED');
    });

    await findLogin();
    await settle(50);
    expect(currentPath()).toBe('/login');
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(feedRequests(fetchMock)).toHaveLength(1);
  });

  it('F14 T049 US2.2, FR-015, N-SEC-02: 401 следующей страницы FD-1 — /login, загруженных записей нет ни на экране, ни в кэше', async () => {
    let expired = false;
    const { queryClient, server } = renderFeedSession(() => {
      if (!expired) return jsonResponse(200, FIRST_FEED);
      server.session = null;
      return errorResponse(401, 'UNAUTHENTICATED');
    });
    await screen.findByRole('link', { name: 'Книги' });

    expired = true;
    fireEvent.click(screen.getByRole('button', { name: text('ru', 'feed.loadMore') }));

    await findLogin();
    await settle(50);
    expect(currentPath()).toBe('/login');
    expectNoFirstFeed();
    expectNoFirstFeedInCache(queryClient);
  });
});

// F6 T016 · смена пользователя соседней вкладкой (specs/010-reservations/research.md, R-13; F-1,
// S-1; spec.md FR-012, N-SEC-02): по сигналу канала и по `pageshow` с `persisted` `App` заменяет
// `QueryClient` и всё дерево. Данные вымышленные (C14).
describe('F6 T016 App: сессию сменила соседняя вкладка', () => {
  const SECOND_USER: Me = makeMe({
    user: { id: '00000000-0000-4000-8000-000000000c01', email: 'boris@example.test' },
    profile: {
      id: '00000000-0000-4000-8000-000000000c02',
      displayName: 'Борис',
      language: 'ru',
    },
  });
  const PAGE_PATH = `/api/shared-wishlists/${WISHLIST_ID}`;
  const FIRST_TEXTS = ['Инструменты', 'Галина', 'Набор отвёрток'];

  function sharedPage(title: string, ownerDisplayName: string, wishTitle: string): Response {
    return jsonResponse(200, {
      wishlist: { title, ownerDisplayName, event: null, archived: false },
      wishes: [
        {
          id: WISH_ID,
          title: wishTitle,
          description: null,
          url: null,
          price: null,
          currency: null,
          imageUrl: null,
          store: null,
        },
      ],
      nextCursor: null,
    });
  }
  const firstPage = () => sharedPage('Инструменты', 'Галина', 'Набор отвёрток');
  const secondPage = () => sharedPage('Посуда', 'Елена', 'Чайник');

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
    window.history.replaceState(null, '', `/shared/${WISHLIST_ID}`);
  });

  afterEach(() => {
    focusManager.setFocused(undefined);
    window.history.replaceState(null, '', '/');
  });

  function shownFirstTexts(): string[] {
    const content = document.body.textContent;
    return FIRST_TEXTS.filter((value) => content.includes(value));
  }

  function pageShow(persisted: boolean): void {
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted }));
  }

  // Вишлист первого пользователя на экране, повторный SH-2 — в полёте. После `switchUser` E-2 и
  // SH-2 нового пользователя ждут ответа теста.
  async function renderFirstUser() {
    const lateFirst = deferredResponse();
    const secondMe = deferredResponse();
    const second = deferredResponse();
    let switched = false;
    let sharedRequests = 0;
    const fetchMock = stubFetch({
      handlers: {
        'GET /api/me': () => (switched ? secondMe.promise : jsonResponse(200, MANAGER)),
        [CHILDREN_ROUTE]: childrenHandler(),
        [REMINDERS_ROUTE]: remindersHandler(),
        [sharedReservationsRoute(WISHLIST_ID)]: reservationsHandler(),
        [`GET ${PAGE_PATH}`]: () => {
          if (switched) return second.promise;
          sharedRequests += 1;
          return sharedRequests === 1 ? firstPage() : lateFirst.promise;
        },
      },
    });
    render(<App />);
    await screen.findByText('Набор отвёрток');
    expect(shownFirstTexts()).toEqual(FIRST_TEXTS);
    refocusWindow();
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', PAGE_PATH)).toHaveLength(2);
    });
    await settle();

    return {
      fetchMock,
      lateFirst,
      secondMe,
      second,
      switchUser: () => {
        switched = true;
      },
    };
  }

  type Session = Awaited<ReturnType<typeof renderFirstUser>>;

  async function expectReplaced({ fetchMock, lateFirst, secondMe, second }: Session) {
    // E-2 без ответа: прежний `me` тоже удалён — страницы и навигации нет, идёт загрузка.
    await waitFor(() => {
      expect(shownFirstTexts()).toEqual([]);
    });
    expect(screen.getByRole('status').textContent).toBe(text('ru', 'app.loading'));
    expect(screen.queryByRole('navigation')).toBeNull();

    // Поздний ответ прежнего SH-2 на экран не попадает — ни до ответа E-2, ни после.
    lateFirst.resolve(firstPage());
    await settle();
    expect(shownFirstTexts()).toEqual([]);
    secondMe.resolve(jsonResponse(200, SECOND_USER));
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', PAGE_PATH)).toHaveLength(3);
    });
    await settle();
    expect(shownFirstTexts()).toEqual([]);

    second.resolve(secondPage());
    expect(await screen.findByText('Чайник')).toBeDefined();
    expect(shownFirstTexts()).toEqual([]);
    expect(window.location.pathname).toBe(`/shared/${WISHLIST_ID}`);
  }

  it('F6 T016 R-13, FR-012, F-1: сигнал из другого экземпляра канала — данные прежнего пользователя исчезают до ответа me, поздний ответ SH-2 их не возвращает', async () => {
    const tab = openOtherTab();
    const session = await renderFirstUser();

    session.switchUser();
    tab.sendChanged();

    await expectReplaced(session);
  });

  it('F6 T016 R-13, FR-012: pageshow с persisted — как сигнал; без persisted страница остаётся', async () => {
    const session = await renderFirstUser();
    const meRequests = requestsTo(session.fetchMock, 'GET', '/api/me').length;

    pageShow(false);
    await settle();
    expect(shownFirstTexts()).toEqual(FIRST_TEXTS);
    expect(requestsTo(session.fetchMock, 'GET', '/api/me')).toHaveLength(meRequests);

    session.switchUser();
    pageShow(true);

    await expectReplaced(session);
  });
});

// F6 T063 · маршрут `/reservations` (specs/010-reservations/contracts/api.md, «Страницы web»;
// research.md, R-12: вне `/profiles`; spec.md US4.9, FR-039, FR-050). Данные вымышленные (C14).
describe('F6 T063 маршрут /reservations', () => {
  const LIST_PATH = '/api/reservations';
  const handlers = {
    [`GET ${LIST_PATH}`]: () => jsonResponse(200, { reservations: [], nextCursor: null }),
    // F9 RS-4: «Подаренные» той же страницы.
    [GIFTED_ROUTE]: () => jsonResponse(200, { reservations: [], nextCursor: null }),
  };

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F6 T063 FR-050: без сессии ведёт на /login, RS-2 нет', async () => {
    const { fetchMock } = renderRoutes({ route: '/reservations', me: null, handlers });

    await expectPage('login.title');
    expect(requestsTo(fetchMock, 'GET', LIST_PATH)).toEqual([]);
  });

  it('F6 T063 US4.1, FR-039: с сессией — «Мои брони» с навигацией приложения', async () => {
    const { fetchMock } = renderRoutes({ route: '/reservations', me: makeMe(), handlers });

    await expectPage('reservations.my.title');
    expect(screen.getAllByRole('navigation').length).toBeGreaterThan(0);
    expect(requestsTo(fetchMock, 'GET', LIST_PATH)).toHaveLength(1);
  });

  it('F6 T063 US4.9, R-12: под /profiles/:profileId страницы нет', async () => {
    const { fetchMock } = renderWithProviders(
      <>
        <AppRoutes />
        <LocationProbe />
      </>,
      {
        route: `/profiles/${CHILD.id}/reservations`,
        me: MANAGER,
        handlers: {
          ...handlers,
          [CHILDREN_ROUTE]: childrenHandler(CHILD),
          [REMINDERS_ROUTE]: remindersHandler(),
        },
      },
    );

    await waitFor(() => {
      expect(currentPath()).toBe('/');
    });
    await settle();
    expect(requestsTo(fetchMock, 'GET', LIST_PATH)).toEqual([]);
  });
});

// F6 T070 · имена дарящих и смена выбранного профиля (specs/010-reservations/research.md, R-12: ключ
// L-16 содержит `profileId`; spec.md US5.4, US5.5, FR-012, FR-018). Данные вымышленные (C14).
describe('F6 T070 вишлисты детских профилей: имена не переходят между профилями', () => {
  const NAME = 'Борис-образец';
  const L16_PATH = wishlistReservationsPath(WISHLIST_ID);
  const WISHLIST = {
    id: WISHLIST_ID,
    title: 'Подарки',
    event: null,
    createdAt: '2026-12-05T10:00:00.000Z',
    isOpen: true,
    archivesOn: null,
    archive: null,
  };
  const navigateInApp = createRef<NavigateFunction>();

  function Navigator({ ref }: { ref: Ref<NavigateFunction> }) {
    const navigate = useNavigate();
    useImperativeHandle(ref, () => navigate, [navigate]);
    return null;
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  // Один и тот же `wishlistId`: различие ключей — только в профиле.
  function renderChild(second: () => Response | Promise<Response>) {
    return renderWithProviders(
      <>
        <AppRoutes />
        <Navigator ref={navigateInApp} />
      </>,
      {
        route: `/profiles/${CHILD.id}/wishlists/${WISHLIST_ID}`,
        me: MANAGER,
        handlers: {
          [CHILDREN_ROUTE]: childrenHandler(CHILD, SECOND_CHILD),
          [REMINDERS_ROUTE]: remindersHandler(),
          'GET /api/family/members': () => jsonResponse(200, { members: [] }),
          [`GET /api/wishlists/${WISHLIST_ID}`]: () => jsonResponse(200, WISHLIST),
          [`GET /api/wishlists/${WISHLIST_ID}/wishes`]: () =>
            jsonResponse(200, { wishes: [WISH], nextCursor: null }),
          [`GET /api/wishlists/${WISHLIST_ID}/access`]: () =>
            jsonResponse(200, { recipients: [], link: { active: false } }),
          [wishlistReservationsRoute(WISHLIST_ID)]: (init) =>
            new Headers(init?.headers).get('X-Profile-Id') === CHILD.id
              ? reservationsResponse(takenByMember(WISH_ID, NAME))
              : second(),
        },
      },
    );
  }

  it('F6 T070 US5.4, FR-012: с вишлиста ребёнка на свой — имени и действий брони нет, L-16 не отправлен', async () => {
    const { fetchMock } = renderChild(() => errorResponse(404, 'NOT_FOUND'));
    await screen.findByText(NAME);
    expect(requestsTo(fetchMock, 'GET', L16_PATH).map(profileHeaderOf)).toEqual([CHILD.id]);

    await act(async () => {
      await navigateInApp.current?.(`/wishlists/${WISHLIST_ID}`);
    });
    await screen.findByRole('link', { name: WISH.title });
    await settle(50);

    expect(document.body.textContent).not.toContain(NAME);
    expect(document.body.textContent).not.toContain(text('ru', 'reservations.takenBy'));
    expect(screen.queryByRole('button', { name: /Забронировать/ })).toBeNull();
    expect(requestsTo(fetchMock, 'GET', L16_PATH)).toHaveLength(1);
  });

  it('F6 T070 R-12: с вишлиста одного ребёнка на вишлист другого — до ответа L-16 прежнего имени нет', async () => {
    const second = deferredResponse();
    const { fetchMock } = renderChild(() => second.promise);
    await screen.findByText(NAME);

    await act(async () => {
      await navigateInApp.current?.(`/profiles/${SECOND_CHILD.id}/wishlists/${WISHLIST_ID}`);
    });
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', L16_PATH).map(profileHeaderOf)).toEqual([
        CHILD.id,
        SECOND_CHILD.id,
      ]);
    });
    await screen.findByRole('link', { name: WISH.title });
    expect(document.body.textContent).not.toContain(NAME);

    second.resolve(reservationsResponse());
    expect(
      await screen.findByRole('button', {
        name: text('ru', 'reservations.reserveLabel').replace('{{title}}', WISH.title),
      }),
    ).toBeDefined();
    expect(document.body.textContent).not.toContain(NAME);
  });
});

// F6 T076 · маршрут `/s/reservation` (contracts/api.md, «Страницы web»; research.md, R-12, S-5: защита
// `static.ts` действует только на `/s`). Страница — `pages/GuestReservationPage.test.tsx`.
describe('F6 T076 маршрут /s/reservation', () => {
  const handlers = {
    [GUEST_RESERVATION_ROUTE]: () => viewResponse(availableView({ title: 'Лампа' })),
  };

  function renderApp(route: string, me: Me | null) {
    return renderWithProviders(
      <>
        <AppRoutes />
        <LocationProbe />
      </>,
      {
        route,
        me,
        handlers: {
          ...handlers,
          [REMINDERS_ROUTE]: remindersHandler(),
          [CHILDREN_ROUTE]: childrenHandler(),
        },
      },
    );
  }

  beforeEach(async () => {
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['ru-RU']);
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each<[string, Me | null]>([
    ['без сессии', null],
    ['с сессией', makeMe()],
  ])(
    'F6 T076 US6.2, FR-028, FR-032: %s — страница брони вне каркаса приложения, без переадресации; G-4 с токеном фрагмента',
    async (_title, me) => {
      const { fetchMock } = renderApp(`/s/reservation#${OWN_TOKEN}`, me);

      await expectPage('reservations.link.title');
      expect(await screen.findByText('Лампа')).toBeDefined();
      await settle();
      expect(currentPath()).toBe('/s/reservation');
      expect(screen.queryByRole('navigation')).toBeNull();
      expect(requestsTo(fetchMock, 'GET', GUEST_RESERVATION_PATH).map(bearerOf)).toEqual([
        `Bearer ${OWN_TOKEN}`,
      ]);
      expect(requestsTo(fetchMock, 'GET', REMINDERS_PATH)).toEqual([]);
    },
  );

  it.each(['/S/reservation', '/s/Reservation', '/s/RESERVATION'])(
    'F6 T076 S-5: %s — не страница брони: G-4 нет, адрес сменился',
    async (path) => {
      // Контроль: адрес строчными буквами страницу открывает.
      const lower = renderApp(`/s/reservation#${OWN_TOKEN}`, null);
      await screen.findByText('Лампа');
      lower.unmount();

      const { fetchMock } = renderApp(`${path}#${OWN_TOKEN}`, null);
      await expectPage('login.title');
      await settle();

      expect(requestsTo(fetchMock, 'GET', GUEST_RESERVATION_PATH)).toEqual([]);
      expect(currentPath()).toBe('/login');
    },
  );
});

// F9 T029 · маршруты архива владельца (specs/011-gift-history/contracts/api.md, «Страницы web»;
// spec.md FR-026): `archive` — не `:wishlistId`. Реализует T031. Данные вымышленные (C14).
describe('F9 T029 маршруты /wishlists/archive', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each([
    ['/wishlists/archive', null],
    [`/profiles/${CHILD.id}/wishlists/archive`, CHILD.id],
  ] as const)(
    'F9 T029 FR-026, FR-043 F4: %s открывает архив, L-17 выбранного профиля; без сессии — /login без запросов L-',
    async (route, profileId) => {
      const opened = renderRoutes({
        route,
        me: MANAGER,
        handlers: {
          [CHILDREN_ROUTE]: childrenHandler(CHILD),
          [ARCHIVE_ROUTE]: () => archiveResponse([]),
        },
      });

      expect(
        await screen.findByRole('heading', {
          level: 1,
          name: translation('ru', 'history.archive.title') ?? '',
        }),
      ).toBeDefined();
      await screen.findByText(text('ru', 'history.archive.empty'));
      expect(
        allRequests(opened.fetchMock)
          .map((request) => request.url.pathname)
          .filter((path) => path.startsWith('/api/wishlists')),
      ).toEqual([ARCHIVE_PATH]);
      expectProfileHeader(opened.fetchMock, profileId);
      opened.unmount();

      const { fetchMock } = renderRoutes({ route, me: null });
      await expectPage('login.title');
      expect(
        allRequests(fetchMock).filter((request) =>
          request.url.pathname.startsWith('/api/wishlists'),
        ),
      ).toEqual([]);
    },
  );
});

// F9 T044 · маршрут архива получателя (specs/011-gift-history/contracts/api.md, «Страницы web»; spec.md
// FR-026, FR-045). С сессией — `pages/SharedArchivePage.test.tsx`. Реализует T046.
describe('F9 T044 маршрут /shared/archive', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F9 T044 FR-026: с сессией — архив, не вишлист с id «archive»; без сессии — /login без запросов SH-', async () => {
    const handlers = {
      [CHILDREN_ROUTE]: childrenHandler(),
      [SHARED_ARCHIVE_ROUTE]: () => jsonResponse(200, { wishlists: [], nextCursor: null }),
    };
    const shared = (fetchMock: Parameters<typeof allRequests>[0]) =>
      allRequests(fetchMock)
        .map(({ url }) => url.pathname)
        .filter((path) => path.startsWith('/api/shared-wishlists'));
    const opened = renderRoutes({ route: '/shared/archive', me: MANAGER, handlers });
    await screen.findByRole('heading', { level: 1, name: text('ru', 'history.archive.title') });
    expect(shared(opened.fetchMock)).toEqual([SHARED_ARCHIVE_PATH]);
    opened.unmount();

    const { fetchMock } = renderRoutes({ route: '/shared/archive', me: null, handlers });
    await expectPage('login.title');
    expect(shared(fetchMock)).toEqual([]);
  });
});
