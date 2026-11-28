import { screen } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { makeMe, renderWithProviders } from '../test/render';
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
