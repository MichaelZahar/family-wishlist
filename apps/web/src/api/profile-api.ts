import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { useSelectedProfile } from '../profiles/selected-profile';
import { apiFetch, isNotFoundError, type ApiFetchInit } from './client';
import { childProfilesQueryKey } from './query-keys';

// Запросы W-1…W-5, L-1…L-15, EV-1…EV-5 выбранного профиля (F8, specs/007-child-profiles/
// research.md, R-2, R-11). Профиль — из контекста страницы: на странице ребёнка каждый запрос несёт
// `X-Profile-Id`, на своей — нет. `404` на странице ребёнка — перезапрос CH-1: управление могло
// быть снято или ребёнок удалён (Edge Cases); `ProfileRoute` сверит профиль с новым списком.

export type ProfileRequest = <T>(
  path: string,
  init?: Omit<ApiFetchInit, 'profileId'>,
) => Promise<T>;

export function useProfileApi(): { profileId: string | undefined; request: ProfileRequest } {
  const { profileId } = useSelectedProfile();
  const queryClient = useQueryClient();
  const request = useCallback<ProfileRequest>(
    async function request<T>(
      path: string,
      init: Omit<ApiFetchInit, 'profileId'> = {},
    ): Promise<T> {
      try {
        return await apiFetch<T>(path, { ...init, profileId });
      } catch (error) {
        if (profileId !== undefined && isNotFoundError(error)) {
          void queryClient.invalidateQueries({ queryKey: childProfilesQueryKey });
        }
        throw error;
      }
    },
    [profileId, queryClient],
  );
  return { profileId, request };
}
