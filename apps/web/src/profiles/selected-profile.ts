import { createContext, useContext, useMemo } from 'react';

// Выбранный профиль страницы (F8, specs/007-child-profiles/research.md, R-11; contracts/api.md,
// «Страницы web»). Адрес `/profiles/:profileId/…` — детский профиль под управлением вошедшего;
// адрес без префикса — свой профиль (FR-011). Контекст задаёт `ProfileRoute`.

const PROFILES_PREFIX = '/profiles/';

// `undefined` — свой профиль: `path` как есть; иначе `/profiles/<profileId><path>`. `path` — адрес
// своего профиля F2–F4, начинается с `/`.
export function profilePath(profileId: string | undefined, path: string): string {
  if (profileId === undefined) return path;
  return `${PROFILES_PREFIX}${encodeURIComponent(profileId)}${path}`;
}

// Профиль и путь своего профиля из адреса `pathname`: вне `/profiles/:profileId` — свой профиль.
export function parseProfilePath(pathname: string): {
  profileId: string | undefined;
  path: string;
} {
  if (!pathname.startsWith(PROFILES_PREFIX)) return { profileId: undefined, path: pathname };
  const rest = pathname.slice(PROFILES_PREFIX.length);
  const slash = rest.indexOf('/');
  const segment = slash === -1 ? rest : rest.slice(0, slash);
  let profileId: string;
  try {
    profileId = decodeURIComponent(segment);
  } catch {
    profileId = segment;
  }
  return { profileId, path: slash === -1 ? '/' : rest.slice(slash) };
}

// Состояние адреса после отказа: `ProfileRoute` задаёт, `Layout` показывает `profiles.unavailable`.
export interface ProfileUnavailableState {
  profileUnavailable: true;
}

export function isProfileUnavailableState(state: unknown): state is ProfileUnavailableState {
  return (
    typeof state === 'object' &&
    state !== null &&
    (state as Partial<ProfileUnavailableState>).profileUnavailable === true
  );
}

export const SelectedProfileContext = createContext<string | undefined>(undefined);

export interface SelectedProfile {
  profileId: string | undefined;
  profilePath: (path: string) => string;
}

// Вне `ProfileRoute` — свой профиль (`profileId` = `undefined`).
export function useSelectedProfile(): SelectedProfile {
  const profileId = useContext(SelectedProfileContext);
  return useMemo(
    () => ({ profileId, profilePath: (path: string) => profilePath(profileId, path) }),
    [profileId],
  );
}
