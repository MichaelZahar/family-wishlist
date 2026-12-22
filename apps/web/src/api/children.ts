import {
  childProfileSchema,
  childProfilesResponseSchema,
  type ChildProfile,
  type ChildProfileCreateInput,
  type ChildProfileManagerInput,
  type ChildProfilesResponse,
} from '@family-wishlist/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { meQueryKey } from '../auth/use-me';
import { ApiError, apiFetch } from './client';
import { childProfilesQueryKey, profileQueryKey } from './query-keys';

// Детские профили семьи (specs/007-child-profiles/contracts/api.md, CH-1, CH-2, «Страницы web»;
// research.md, R-11). CH-4 — US6.

const CHILDREN_PATH = '/api/family/children';

// CH-1: все детские профили семьи, порядок — как в ответе.
async function fetchChildProfiles(): Promise<ChildProfilesResponse> {
  return childProfilesResponseSchema.parse(await apiFetch<unknown>(CHILDREN_PATH));
}

// `enabled: false` — запроса нет (сессии нет: переключатель и метка профиля не запрашивают CH-1).
export function useChildProfiles({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({ queryKey: childProfilesQueryKey, queryFn: fetchChildProfiles, enabled });
}

// CH-2: тело — ровно `ChildProfileCreateInput`; проверку схемой делает вызывающий.
async function createChildProfile(body: ChildProfileCreateInput): Promise<ChildProfile> {
  return childProfileSchema.parse(await apiFetch<unknown>(CHILDREN_PATH, { method: 'POST', body }));
}

// После `201` — перезапрос CH-1. `404` (управляющий устарел) — перезапрос CH-1; `403` (актор снят
// с роли) — перезапрос E-2 и CH-1, форма скрывается без перезагрузки.
export function useCreateChildProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createChildProfile,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: childProfilesQueryKey });
    },
    onError: (error) => {
      if (!(error instanceof ApiError)) return;
      if (error.code === 'FORBIDDEN') {
        void queryClient.invalidateQueries({ queryKey: meQueryKey });
        void queryClient.invalidateQueries({ queryKey: childProfilesQueryKey });
      } else if (error.code === 'NOT_FOUND') {
        void queryClient.invalidateQueries({ queryKey: childProfilesQueryKey });
      }
    },
  });
}

// CH-4: тело — ровно `ChildProfileManagerInput`.
async function changeChildManager({
  childId,
  body,
}: {
  childId: string;
  body: ChildProfileManagerInput;
}): Promise<ChildProfile> {
  return childProfileSchema.parse(
    await apiFetch<unknown>(`${CHILDREN_PATH}/${encodeURIComponent(childId)}/manager`, {
      method: 'PUT',
      body,
    }),
  );
}

// После `200` — перезапрос CH-1 и удаление кэша данных ребёнка (`['profile', <id>]`): прежний
// управляющий со следующего запроса получает `404` (FR-016, S-5). `404` — перезапрос CH-1; `403`
// (актор снят с роли) — перезапрос E-2 и CH-1.
export function useChangeChildManager() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: changeChildManager,
    onSuccess: (_child, { childId }) => {
      queryClient.removeQueries({ queryKey: profileQueryKey(childId) });
      void queryClient.invalidateQueries({ queryKey: childProfilesQueryKey });
    },
    onError: (error) => {
      if (!(error instanceof ApiError)) return;
      if (error.code === 'FORBIDDEN') {
        void queryClient.invalidateQueries({ queryKey: meQueryKey });
        void queryClient.invalidateQueries({ queryKey: childProfilesQueryKey });
      } else if (error.code === 'NOT_FOUND') {
        void queryClient.invalidateQueries({ queryKey: childProfilesQueryKey });
      }
    },
  });
}
