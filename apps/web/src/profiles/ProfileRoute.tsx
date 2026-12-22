import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router';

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
//   тот же отказ (Edge Cases).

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
  const { me, managed, isError } = useManagedProfiles();

  // Сессию проверяет `RequireAuth`; до ответа E-2 страница профиля не рендерится.
  if (!me) return null;

  if (profileId === me.profile.id) {
    const { path } = parseProfilePath(location.pathname);
    // `/profiles/<свой id>` — свой пул, как `/profiles/<ребёнок>` → `…/wishes`.
    const pathname = path === '/' ? '/wishes' : path;
    return <Navigate to={{ pathname, search: location.search, hash: location.hash }} replace />;
  }

  // Ошибка CH-1 — профиль не подтверждён: отказ, как для чужого профиля.
  if (managed === undefined && !isError) return null;

  const allowed =
    UUID_PATTERN.test(profileId) && (managed ?? []).some((child) => child.id === profileId);
  if (!allowed) return <ProfileUnavailable profileId={profileId} />;

  return (
    <SelectedProfileContext value={profileId}>
      <Outlet />
    </SelectedProfileContext>
  );
}
