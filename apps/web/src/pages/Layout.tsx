import { APP_INFO } from '@family-wishlist/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  NavigationType,
  NavLink,
  Outlet,
  useLocation,
  useNavigate,
  useNavigationType,
} from 'react-router';

import { authClient } from '../api/auth-client';
import { useFeedCount } from '../api/feed';
import { useReminders } from '../api/reminders';
import { endSession } from '../auth/session-cache';
import { useMe } from '../auth/use-me';
import { FamilySwitcher } from '../components/FamilySwitcher';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';
import { ProfileSwitcher } from '../profiles/ProfileSwitcher';
import {
  isProfileUnavailableState,
  parseProfilePath,
  profilePath,
} from '../profiles/selected-profile';

// Число у пункта навигации (F15 R-11, F14 R-15): доступное имя — «Открытые мне, 2 напоминания».
// Подпись вкладки с числом — в одном `<span>`: внутри `flex` запятая осталась бы без строки.
// Запятая — отдельно: перед элементом с `position: absolute` браузер добавляет в имя пробел.
function NavCount({ visible, label }: { visible: string; label: string }) {
  return (
    <>
      <span className="nav-count-separator">,</span>{' '}
      <span aria-hidden="true" className="nav-count">
        {visible}
      </span>
      <span className="visually-hidden">{label}</span>
    </>
  );
}

// F14 FR-025: больше 99 — «99+»; скринридер получает точное число.
const FEED_COUNT_MAX = 99;

// F11: значок пункта нижней панели; виден только на узком экране, название несёт подпись.
function TabIcon({ children }: { children: ReactNode }) {
  return (
    <svg className="nav-icon" viewBox="0 0 24 24" aria-hidden="true">
      {children}
    </svg>
  );
}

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
  // F14 (specs/009-updates-feed/research.md, R-14): то же для новых записей ленты FD-2.
  const feed = useFeedCount();
  const feedCount = me && feed.isSuccess ? feed.data.count : 0;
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

  // F11: меню открыто на том адресе, где его открыли, — любой переход его закрывает.
  const menuId = useId();
  const menuButton = useRef<HTMLButtonElement>(null);
  const [menuOpenAt, setMenuOpenAt] = useState<string | null>(null);
  const menuOpen = menuOpenAt === location.key;
  // Возврат по истории меню заново не открывает.
  if (menuOpenAt !== null && !menuOpen) setMenuOpenAt(null);

  // Панель внизу: новая страница открывается с начала; при возврате место помнит браузер.
  const navigationType = useNavigationType();
  useEffect(() => {
    if (navigationType !== NavigationType.Pop) document.documentElement.scrollTop = 0;
  }, [location.pathname, navigationType]);

  // Пункт исчезает вместе с меню: фокус — на кнопку. Шире 640 px она скрыта, фокус остаётся.
  function leaveMenu() {
    if (menuOpen) menuButton.current?.focus();
  }

  function closeMenuOnEscape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !menuOpen) return;
    setMenuOpenAt(null);
    menuButton.current?.focus();
  }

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
          <NavLink to="/" end className="layout-brand">
            {APP_INFO.name}
          </NavLink>
          {/* F11 (R-PWA-06): до 640 px — панель внизу экрана, шире — в строке шапки. Пул желаний —
              первым после бренда (contracts/api.md F2, «Страницы web»). */}
          <div className="nav-tabs">
            <NavLink to={profilePath(profileId, '/wishes')}>
              <TabIcon>
                <path d="M12 20S4 15 4 9a4 4 0 0 1 8-1 4 4 0 0 1 8 1c0 6-8 11-8 11Z" />
              </TabIcon>
              {t('nav.wishes')}
            </NavLink>
            {/* Вишлисты — сразу после пула (specs/003-wishlists/contracts/api.md, «Страницы web»). */}
            <NavLink to={profilePath(profileId, '/wishlists')}>
              <TabIcon>
                <path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />
              </TabIcon>
              {t('nav.wishlists')}
            </NavLink>
            {/* «Открытые мне» — после «Мои вишлисты» (specs/006-wishlist-access/contracts/api.md). */}
            <NavLink to="/shared">
              <TabIcon>
                <path d="M4 8h16v4H4zM6 12v8h12v-8M12 8v12M12 8S11 4 8.5 4 6 8 12 8s6-4 3.5-4S12 8 12 8Z" />
              </TabIcon>
              <span>
                {t('nav.shared')}
                {reminderCount > 0 && (
                  <NavCount
                    visible={String(reminderCount)}
                    label={t('reminders.count', { count: reminderCount })}
                  />
                )}
              </span>
            </NavLink>
            {/* «Обновления» — сразу после «Открытые мне» (specs/009-updates-feed/contracts/api.md). */}
            <NavLink to="/feed">
              <TabIcon>
                <path d="M6 17V11a6 6 0 0 1 12 0v6l2 1H4l2-1ZM10 21h4" />
              </TabIcon>
              <span>
                {t('nav.feed')}
                {feedCount > 0 && (
                  <NavCount
                    visible={
                      feedCount > FEED_COUNT_MAX ? `${String(FEED_COUNT_MAX)}+` : String(feedCount)
                    }
                    label={t('feed.newCount', { count: feedCount })}
                  />
                )}
              </span>
            </NavLink>
          </div>
          {/* F11: «Меню» есть только до 640 px; шире пункты видны всегда (styles.css). */}
          <button
            ref={menuButton}
            type="button"
            className="nav-menu-button"
            aria-expanded={menuOpen}
            aria-controls={menuId}
            onClick={() => {
              setMenuOpenAt(menuOpen ? null : location.key);
            }}
            onKeyDown={closeMenuOnEscape}
          >
            {t('nav.menu')}
          </button>
          <div
            id={menuId}
            className={menuOpen ? 'nav-menu nav-menu-open' : 'nav-menu'}
            onKeyDown={closeMenuOnEscape}
          >
            <NavLink to="/gift-notes" onClick={leaveMenu}>
              {t('nav.giftNotes')}
            </NavLink>
            <NavLink to={profilePath(profileId, '/events')} onClick={leaveMenu}>
              {t('nav.events')}
            </NavLink>
            {/* Приглашениями управляет только admin (`docs/permissions.md`, «Семья»). */}
            {me?.role === 'admin' && (
              <NavLink to="/invitations" onClick={leaveMenu}>
                {t('nav.invitations')}
              </NavLink>
            )}
            <NavLink to="/settings" onClick={leaveMenu}>
              {t('nav.settings')}
            </NavLink>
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
          </div>
        </nav>
        {/* Переключатель профиля — вне `<nav>` (F8 R-11): локаторы навигации F2–F7 не меняются. */}
        <FamilySwitcher />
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
