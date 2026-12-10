import { APP_INFO } from '@family-wishlist/shared';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { App, AppRoutes } from './App';
import i18n from './i18n';
import { allRequests } from './test/page';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  stubFetch,
  translation,
} from './test/render';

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
    renderWithProviders(<AppRoutes />, { route, me: null });

    await expectPage(titleKey);
  });

  it.each([
    ['/', 'family.title'],
    ['/invitations', 'invitations.title'],
    ['/settings', 'settings.title'],
  ])('T026: с сессией %s открывает свою страницу', async (route, titleKey) => {
    renderWithProviders(<AppRoutes />, { route, me: makeMe({ role: 'admin' }) });

    await expectPage(titleKey);
  });

  it.each([
    ['/invite#invitation-token-stub', 'invite.title'],
    ['/reset-password#reset-token-stub', 'resetPassword.title'],
  ])('T026: %s открывается и без сессии, и с сессией', async (route, titleKey) => {
    const guest = renderWithProviders(<AppRoutes />, { route, me: null });
    await expectPage(titleKey);
    guest.unmount();

    renderWithProviders(<AppRoutes />, { route, me: makeMe() });
    await expectPage(titleKey);
  });

  it.each(['/', '/invitations', '/settings'])(
    'T026: без сессии защищённый путь %s ведёт на /login',
    async (route) => {
      renderWithProviders(<AppRoutes />, { route, me: null });

      await expectPage('login.title');
    },
  );

  // T032 · User Story 2, сценарий 4 (FR-030): маршруты F2 под `RequireAuth`; без сессии запросов
  // W-1…W-3 нет.
  it.each(['/wishes', '/wishes/new', `/wishes/${WISH_ID}`])(
    'T032, FR-030, US2-4: без сессии %s ведёт на /login, запросов к /api/wishes нет',
    async (route) => {
      const { fetchMock } = renderWithProviders(<AppRoutes />, { route, me: null });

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
      const { fetchMock } = renderWithProviders(<AppRoutes />, { route, me: null });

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
      const { fetchMock } = renderWithProviders(<AppRoutes />, { route, me: null });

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
      const { fetchMock } = renderWithProviders(<AppRoutes />, { route, me: null });

      await expectPage('login.title');
      const sharedRequests = allRequests(fetchMock).filter((request) =>
        request.url.pathname.startsWith('/api/shared-wishlists'),
      );
      expect(sharedRequests).toEqual([]);
    },
  );

  it('F5 T033 FR-042: с сессией /shared открывает «Открытые мне», не ведёт на /login', async () => {
    renderWithProviders(<AppRoutes />, {
      route: '/shared',
      me: makeMe(),
      handlers: {
        'GET /api/shared-wishlists': () => jsonResponse(200, { wishlists: [], nextCursor: null }),
      },
    });

    await expectPage('shared.list.title');
  });

  it.each([
    ['/events', 'events.list.title'],
    ['/events/new', 'events.new.title'],
    [`/events/${EVENT_ID}/edit`, 'events.edit.title'],
  ])('F4 T064: с сессией %s открывает свою страницу', async (route, titleKey) => {
    renderWithProviders(<AppRoutes />, {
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
    const { fetchMock } = renderWithProviders(<AppRoutes />, {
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
    renderWithProviders(<AppRoutes />, { route, me: makeMe() });

    await expectPage('family.title');
  });

  it('T026: неизвестный путь с сессией ведёт на /', async () => {
    renderWithProviders(<AppRoutes />, { route: '/no-such-page', me: makeMe() });

    await expectPage('family.title');
  });

  it('T026: неизвестный путь без сессии ведёт через / на /login', async () => {
    renderWithProviders(<AppRoutes />, { route: '/no-such-page', me: null });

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
    renderWithProviders(<AppRoutes />, {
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
    const { fetchMock } = renderWithProviders(<AppRoutes />, { route: '/', me: null });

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
      renderWithProviders(<AppRoutes />, { route, me: makeMe() });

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
    renderWithProviders(<AppRoutes />, {
      route: '/',
      me: { ...me, profile: { ...me.profile, language } },
    });

    expect(await screen.findByText(tagline)).toBeDefined();
  });

  it.each(['/login', '/register'])('T026: на %s навигации каркаса нет', async (route) => {
    renderWithProviders(<AppRoutes />, { route, me: null });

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
