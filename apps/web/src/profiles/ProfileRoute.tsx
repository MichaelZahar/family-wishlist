import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router';

import { ApiError } from '../api/client';
import { profileQueryKey } from '../api/query-keys';
import { useManagedProfiles } from './managed-profiles';
import {
  parseProfilePath,
  SelectedProfileContext,
  type ProfileUnavailableState,
} from './selected-profile';

// Элемент маршрута `/profiles/:profileId` (F8, specs/007-child-profiles/research.md, R-11, S-5;
// contracts/api.md, «Страницы web»). Сверяет `:profileId` со списком CH-1 и задаёт контекст
// выбранного профиля страницам F2–F5:
// - свой профиль — тот же путь без префикса;
// - не UUID, не среди детских профилей под управлением вошедшего — свой пул и
//   `profiles.unavailable` (US2 сценарий 9, FR-033); данные профиля удаляются из кэша (S-5);
// - `404` запроса W-, L-, EV- перезапрашивает CH-1 (`api/profile-api.ts`): управление снято —
//   тот же отказ (Edge Cases);
// - ошибка первой загрузки CH-1 — профиль не подтверждён и не опровергнут: путь и кэш профиля
//   остаются, вместо содержимого — `errors.generic` (T075-R3); `401` — глобальный обработчик.

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Рендерится вместо страниц профиля: их наблюдатели запросов размонтированы раньше, чем эффект
// удалит записи, — удалённый запрос не создаётся заново.
function ProfileUnavailable({ profileId }: { profileId: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  useEffect(() => {
    queryClient.removeQueries({ queryKey: profileQueryKey(profileId) });
    const state: ProfileUnavailableState = { profileUnavailable: true };
    void navigate('/wishes', { replace: true, state });
  }, [navigate, profileId, queryClient]);

  return null;
}

export function ProfileRoute() {
  const { profileId = '' } = useParams();
  const location = useLocation();
  const { t } = useTranslation();
  const { me, managed, isError, error } = useManagedProfiles();

  // Сессию проверяет `RequireAuth`; до ответа E-2 страница профиля не рендерится.
  if (!me) return null;

  if (profileId === me.profile.id) {
    const { path } = parseProfilePath(location.pathname);
    // `/profiles/<свой id>` — свой пул, как `/profiles/<ребёнок>` → `…/wishes`.
    const pathname = path === '/' ? '/wishes' : path;
    return <Navigate to={{ pathname, search: location.search, hash: location.hash }} replace />;
  }

  // Не UUID — отказ без ожидания CH-1.
  if (!UUID_PATTERN.test(profileId)) return <ProfileUnavailable profileId={profileId} />;

  if (managed === undefined) {
    if (!isError || (error instanceof ApiError && error.status === 401)) return null;
    return (
      <p role="alert" className="form-error">
        {t('errors.generic')}
      </p>
    );
  }

  if (!managed.some((child) => child.id === profileId))
    return <ProfileUnavailable profileId={profileId} />;

  return (
    <SelectedProfileContext value={profileId}>
      <Outlet />
    </SelectedProfileContext>
  );
}
