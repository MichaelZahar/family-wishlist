import { stripInvisible } from '@family-wishlist/shared';
import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';

import { useManagedProfiles } from './managed-profiles';
import { parseProfilePath, profilePath } from './selected-profile';

// Переключатель профиля в шапке `Layout`, вне `<nav>` (F8, specs/007-child-profiles/research.md,
// R-11, R-17; contracts/api.md, «Страницы web»; FR-008, SC-002). Нативный `<select>`: свой профиль
// и детские профили под управлением вошедшего в порядке CH-1; нет управляемых — ничего. Выбранный
// профиль и раздел — из адреса. Выбор ведёт в тот же раздел другого профиля: пул, вишлисты,
// события; с прочих страниц — в пул. После перехода фокус — на заголовке `h1` новой страницы.

const SECTIONS = ['/wishes', '/wishlists', '/events'] as const;
// Сколько ждать `h1` новой страницы, пока она загружается.
const FOCUS_WAIT_MS = 5000;

function sectionOf(path: string): string {
  return (
    SECTIONS.find((section) => path === section || path.startsWith(`${section}/`)) ?? '/wishes'
  );
}

function focusHeading(): boolean {
  const heading = document.querySelector<HTMLElement>('main h1') ?? document.querySelector('h1');
  if (!heading) return false;
  if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
  heading.focus();
  return true;
}

export function ProfileSwitcher() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { me, managed } = useManagedProfiles();
  const selectId = useId();
  // Ключ перехода, после которого фокус уходит на `h1`.
  const focusPending = useRef(false);

  const { profileId, path } = parseProfilePath(location.pathname);

  useEffect(() => {
    if (!focusPending.current) return;
    focusPending.current = false;
    if (focusHeading()) return;
    // Страница ещё загружается: `h1` появится позже.
    const observer = new MutationObserver(() => {
      if (focusHeading()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const timer = window.setTimeout(() => {
      observer.disconnect();
    }, FOCUS_WAIT_MS);
    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [location.key]);

  if (!me || !managed || managed.length === 0) return null;

  const ownValue = me.profile.id;
  const selected = managed.some((child) => child.id === profileId) ? profileId : ownValue;

  function select(value: string) {
    if (!me) return;
    const target = value === me.profile.id ? undefined : value;
    focusPending.current = true;
    void navigate(profilePath(target, sectionOf(path)));
  }

  return (
    <div className="profile-switcher">
      <label htmlFor={selectId}>{t('profiles.switcher.label')}</label>
      <select
        id={selectId}
        value={selected}
        onChange={(event) => {
          select(event.target.value);
        }}
      >
        <option value={ownValue}>
          {t('profiles.switcher.own', { name: stripInvisible(me.profile.displayName) })}
        </option>
        {managed.map((child) => (
          <option key={child.id} value={child.id}>
            {stripInvisible(child.displayName)}
          </option>
        ))}
      </select>
    </div>
  );
}
