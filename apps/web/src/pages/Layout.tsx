import { APP_INFO } from '@family-wishlist/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Outlet, useNavigate } from 'react-router';

import { authClient } from '../api/auth-client';
import { meQueryKey, useMe } from '../auth/use-me';
import i18n, { detectLanguage } from '../i18n';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';

// Общий каркас страниц с сессией. Mobile-first, от 360 px (N-UX-01).
export function Layout() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: me } = useMe();

  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<ErrorMessageKey | null>(null);
  // Защита от повторного запроса до перерисовки кнопки.
  const inFlight = useRef(false);

  // Сессия на сервере жива: участник остаётся на странице, кэш не трогается (FR-016).
  function showSignOutError(error: unknown) {
    inFlight.current = false;
    setSigningOut(false);
    setSignOutError(errorMessageKey(error));
  }

  // User Story 2, B-2 `POST /api/auth/sign-out` (contracts/api.md, «Страницы web»).
  async function handleSignOut() {
    if (inFlight.current) return;
    inFlight.current = true;
    setSigningOut(true);
    setSignOutError(null);
    try {
      const { error } = await authClient.signOut();
      if (error) {
        showSignOutError(error);
        return;
      }
      // Данные семьи не остаются гостю; `me` — «сессии нет».
      queryClient.clear();
      queryClient.setQueryData(meQueryKey, null);
      // FR-029: гостю — язык браузера. Страницы с сессией размонтируются раньше, чем
      // `useLanguageSync` увидит выход, поэтому язык переключается здесь.
      await i18n.changeLanguage(detectLanguage());
      await navigate('/login', { replace: true });
    } catch (error) {
      // Сетевую ошибку `authClient` бросает.
      showSignOutError(error);
    }
  }

  return (
    <>
      <header className="layout-header">
        <nav className="layout-nav" aria-label={t('nav.label')}>
          <Link to="/" className="layout-brand">
            {APP_INFO.name}
          </Link>
          {/* Пул желаний — первым после бренда (contracts/api.md F2, «Страницы web»). */}
          <Link to="/wishes">{t('nav.wishes')}</Link>
          {/* Вишлисты — сразу после пула (specs/003-wishlists/contracts/api.md, «Страницы web»). */}
          <Link to="/wishlists">{t('nav.wishlists')}</Link>
          {/* «Открытые мне» — после «Мои вишлисты» (specs/006-wishlist-access/contracts/api.md). */}
          <Link to="/shared">{t('nav.shared')}</Link>
          <Link to="/events">{t('nav.events')}</Link>
          {/* Приглашениями управляет только admin (`docs/permissions.md`, «Семья»). */}
          {me?.role === 'admin' && <Link to="/invitations">{t('nav.invitations')}</Link>}
          <Link to="/settings">{t('nav.settings')}</Link>
          <button
            type="button"
            className="layout-sign-out"
            disabled={signingOut}
            onClick={() => {
              void handleSignOut();
            }}
          >
            {t('nav.signOut')}
          </button>
        </nav>
        {signOutError && (
          <p role="alert" className="form-error">
            {t(signOutError)}
          </p>
        )}
        <p className="layout-tagline">{t('app.tagline')}</p>
      </header>
      <Outlet />
    </>
  );
}
