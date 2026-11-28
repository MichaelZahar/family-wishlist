import { APP_INFO } from '@family-wishlist/shared';
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { App, AppRoutes } from './App';
import i18n from './i18n';
import { makeMe, renderWithProviders, stubFetch, translation } from './test/render';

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
