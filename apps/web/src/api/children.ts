import {
  childProfileSchema,
  childProfilesResponseSchema,
  type ChildProfile,
  type ChildProfileCreateInput,
  type ChildProfileManagerInput,
  type ChildProfileRenameInput,
  type ChildProfilesResponse,
} from '@family-wishlist/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { meQueryKey } from '../auth/use-me';
import { ApiError, apiFetch } from './client';
import { invalidateFeedCount } from './feed';
import {
  childProfilesQueryKey,
  profileQueryKey,
  remindersQueryKey,
  sharedWishlistsQueryKey,
} from './query-keys';

// Детские профили семьи (specs/007-child-profiles/contracts/api.md, CH-1, CH-2, «Страницы web»;
// research.md, R-11). CH-4 — US6, CH-3 и CH-5 — US7.

const CHILDREN_PATH = '/api/family/children';

// `404` — перезапрос CH-1; `403` (актор снят с роли) — перезапрос E-2 и CH-1.
function refreshAfterError(queryClient: ReturnType<typeof useQueryClient>, error: unknown): void {
  if (!(error instanceof ApiError)) return;
  if (error.code === 'FORBIDDEN') {
    void queryClient.invalidateQueries({ queryKey: meQueryKey });
    void queryClient.invalidateQueries({ queryKey: childProfilesQueryKey });
  } else if (error.code === 'NOT_FOUND') {
    void queryClient.invalidateQueries({ queryKey: childProfilesQueryKey });
  }
}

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
      refreshAfterError(queryClient, error);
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
// (актор снят с роли) — перезапрос E-2 и CH-1. После `200` — RM-1 и FD-2: новый управляющий теряет
// доступ к вишлистам ребёнка (F15, R-9; F14, R-14).
export function useChangeChildManager() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: changeChildManager,
    onSuccess: (_child, { childId }) => {
      queryClient.removeQueries({ queryKey: profileQueryKey(childId) });
      void queryClient.invalidateQueries({ queryKey: childProfilesQueryKey });
      void queryClient.invalidateQueries({ queryKey: remindersQueryKey });
      void invalidateFeedCount(queryClient);
    },
    onError: (error) => {
      refreshAfterError(queryClient, error);
    },
  });
}

// CH-3: тело — ровно `ChildProfileRenameInput`; проверку схемой делает вызывающий.
async function renameChildProfile({
  childId,
  body,
}: {
  childId: string;
  body: ChildProfileRenameInput;
}): Promise<ChildProfile> {
  return childProfileSchema.parse(
    await apiFetch<unknown>(`${CHILDREN_PATH}/${encodeURIComponent(childId)}`, {
      method: 'PATCH',
      body,
    }),
  );
}

// После `200` — перезапрос CH-1, «Открытые мне» и RM-1: там имя владельца вишлиста (AC-13; F15, R-9).
export function useRenameChildProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: renameChildProfile,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: childProfilesQueryKey });
      void queryClient.invalidateQueries({ queryKey: sharedWishlistsQueryKey });
      void queryClient.invalidateQueries({ queryKey: remindersQueryKey });
    },
    onError: (error) => {
      refreshAfterError(queryClient, error);
    },
  });
}

// CH-5: без тела.
async function deleteChildProfile(childId: string): Promise<void> {
  await apiFetch<undefined>(`${CHILDREN_PATH}/${encodeURIComponent(childId)}`, {
    method: 'DELETE',
  });
}

// После `204` — удаление кэша данных ребёнка (`['profile', <id>]`, S-5), перезапрос CH-1,
// «Открытые мне», RM-1 и FD-2: вишлисты и события ребёнка удалены каскадом (FR-031; F15, R-9;
// F14, R-14).
export function useDeleteChildProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: deleteChildProfile,
    onSuccess: (_data, childId) => {
      queryClient.removeQueries({ queryKey: profileQueryKey(childId) });
      void queryClient.invalidateQueries({ queryKey: childProfilesQueryKey });
      void queryClient.invalidateQueries({ queryKey: sharedWishlistsQueryKey });
      void queryClient.invalidateQueries({ queryKey: remindersQueryKey });
      void invalidateFeedCount(queryClient);
    },
    onError: (error) => {
      refreshAfterError(queryClient, error);
    },
  });
}
