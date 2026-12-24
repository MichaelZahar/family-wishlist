import { APP_INFO } from '@family-wishlist/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';

import { authClient } from '../api/auth-client';
import { useReminders } from '../api/reminders';
import { endSession } from '../auth/session-cache';
import { useMe } from '../auth/use-me';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';
import { ProfileSwitcher } from '../profiles/ProfileSwitcher';
import {
  isProfileUnavailableState,
  parseProfilePath,
  profilePath,
} from '../profiles/selected-profile';

// Общий каркас страниц с сессией. Mobile-first, от 360 px (N-UX-01).
export function Layout() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: me } = useMe();
  // F15 (specs/008-event-reminders/research.md, R-9): без сессии RM-1 не уходит; при ошибке, в том
  // числе повторного запроса, счётчика нет.
  const reminders = useReminders({ enabled: Boolean(me) });
  const reminderCount = me && reminders.isSuccess ? reminders.data.reminders.length : 0;
  const location = useLocation();
  // F8 (specs/007-child-profiles/research.md, R-11; FR-010): «Пул», «Вишлисты», «События» — в
  // выбранный профиль адреса; остальные пункты — без префикса. Адрес чужого профиля `ProfileRoute`
  // сразу заменяет на свой пул.
  const { profileId } = parseProfilePath(location.pathname);
  const profileUnavailable = isProfileUnavailableState(location.state);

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
      // Кэш, `me` = null, язык браузера (FR-029) — общий код с удалением себя (F7, R-11).
      await endSession(queryClient);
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
          <Link to={profilePath(profileId, '/wishes')}>{t('nav.wishes')}</Link>
          {/* Вишлисты — сразу после пула (specs/003-wishlists/contracts/api.md, «Страницы web»). */}
          <Link to={profilePath(profileId, '/wishlists')}>{t('nav.wishlists')}</Link>
          {/* «Открытые мне» — после «Мои вишлисты» (specs/006-wishlist-access/contracts/api.md). */}
          <Link to="/shared">
            {t('nav.shared')}
            {/* F15 R-11: доступное имя — «Открытые мне, 2 напоминания» (FR-035). Запятая — отдельно:
                перед элементом с `position: absolute` браузер добавляет в имя пробел. */}
            {reminderCount > 0 && (
              <>
                <span className="nav-count-separator">,</span>{' '}
                <span aria-hidden="true" className="nav-count">
                  {reminderCount}
                </span>
                <span className="visually-hidden">
                  {t('reminders.count', { count: reminderCount })}
                </span>
              </>
            )}
          </Link>
          {/* «Обновления» — сразу после «Открытые мне» (specs/009-updates-feed/contracts/api.md). */}
          <Link to="/feed">{t('nav.feed')}</Link>
          <Link to={profilePath(profileId, '/events')}>{t('nav.events')}</Link>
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
        {/* Переключатель профиля — вне `<nav>` (F8 R-11): локаторы навигации F2–F7 не меняются. */}
        <ProfileSwitcher />
        {signOutError && (
          <p role="alert" className="form-error">
            {t(signOutError)}
          </p>
        )}
        <p className="layout-tagline">{t('app.tagline')}</p>
        {/* F8 US2 сценарий 9: адрес профиля недоступен — открыт свой пул. */}
        {profileUnavailable && (
          <p role="status" className="form-status">
            {t('profiles.unavailable')}
          </p>
        )}
      </header>
      <Outlet />
    </>
  );
}
