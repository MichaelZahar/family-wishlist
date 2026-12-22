import {
  membersResponseSchema,
  shareLinkCreatedSchema,
  wishlistAccessSchema,
  type MembersResponse,
  type ShareLinkCreated,
  type WishlistAccess,
} from '@family-wishlist/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiFetch } from './client';
import { useProfileApi, type ProfileRequest } from './profile-api';
import { familyMembersQueryKey, wishlistAccessQueryKey, wishlistsQueryKey } from './query-keys';

// Доступ к вишлисту: получатели, открытие участникам и ссылка для гостя
// (specs/006-wishlist-access/contracts/api.md, L-11, L-12, L-14, L-15; research.md, R-9, R-17).
// F8: L-11…L-15 — выбранного профиля (specs/007-child-profiles/research.md, R-11); E-4 — без профиля.

// `wishlistId` уходит как есть: формат проверяет API, ответ — `404`.
function accessPath(wishlistId: string): string {
  return `/api/wishlists/${encodeURIComponent(wishlistId)}`;
}

async function fetchAccess(request: ProfileRequest, wishlistId: string): Promise<WishlistAccess> {
  return wishlistAccessSchema.parse(await request<unknown>(`${accessPath(wishlistId)}/access`));
}

async function fetchMembers(): Promise<MembersResponse> {
  return membersResponseSchema.parse(await apiFetch<unknown>('/api/family/members'));
}

// L-12: без тела ответа, `204`. Тело — ровно `{ profileIds }`.
async function shareWishlist(
  request: ProfileRequest,
  wishlistId: string,
  profileIds: string[],
): Promise<void> {
  await request<undefined>(`${accessPath(wishlistId)}/shares`, {
    method: 'POST',
    body: { profileIds },
  });
}

// L-13: без тела и `Content-Type`, `204`. `profileId` уходит как есть: формат проверяет API.
async function unshareWishlist(
  request: ProfileRequest,
  wishlistId: string,
  profileId: string,
): Promise<void> {
  await request<undefined>(`${accessPath(wishlistId)}/shares/${encodeURIComponent(profileId)}`, {
    method: 'DELETE',
  });
}

// L-14: без тела; ответ `201 { url }` — ссылка с токеном, показывается один раз (FR-017).
async function issueLink(request: ProfileRequest, wishlistId: string): Promise<ShareLinkCreated> {
  return shareLinkCreatedSchema.parse(
    await request<unknown>(`${accessPath(wishlistId)}/link`, { method: 'POST' }),
  );
}

// L-15: без тела, `204`.
async function revokeLink(request: ProfileRequest, wishlistId: string): Promise<void> {
  await request<undefined>(`${accessPath(wishlistId)}/link`, { method: 'DELETE' });
}

// L-11: получатели и состояние ссылки; только владелец.
export function useWishlistAccess(wishlistId: string) {
  const { profileId, request } = useProfileApi();
  return useQuery({
    queryKey: wishlistAccessQueryKey(profileId, wishlistId),
    queryFn: () => fetchAccess(request, wishlistId),
  });
}

// E-4: взрослые семьи — кандидаты на открытие доступа.
export function useFamilyMembers() {
  return useQuery({ queryKey: familyMembersQueryKey, queryFn: fetchMembers });
}

// L-12: после открытия устарели `isOpen` вишлистов и блок «Доступ» (R-17). `404` — участник уже не
// в семье или вишлист удалён в другой вкладке: кэш так же устарел.
export function useShareWishlist(wishlistId: string) {
  const refresh = useRefreshAccess(wishlistId);
  const { request } = useProfileApi();
  return useMutation({
    mutationFn: (profileIds: string[]) => shareWishlist(request, wishlistId, profileIds),
    onSuccess: refresh,
    onError: refresh,
  });
}

// L-13: «Отозвать доступ» без подтверждения (FR-006, Clarifications). `404` — доступ уже отозван
// или участник ушёл из семьи в другой вкладке: кэш так же устарел.
export function useUnshareWishlist(wishlistId: string) {
  const refresh = useRefreshAccess(wishlistId);
  const { request } = useProfileApi();
  return useMutation({
    mutationFn: (profileId: string) => unshareWishlist(request, wishlistId, profileId),
    onSuccess: refresh,
    onError: refresh,
  });
}

// После L-12…L-15 устарели `isOpen` вишлистов и блок «Доступ» (R-17).
function useRefreshAccess(wishlistId: string) {
  const queryClient = useQueryClient();
  const { profileId } = useProfileApi();
  return async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: wishlistsQueryKey(profileId) }),
      queryClient.invalidateQueries({ queryKey: wishlistAccessQueryKey(profileId, wishlistId) }),
    ]);
  };
}

// L-14: «Выпустить ссылку» и «Новая ссылка». Ответ с токеном не остаётся в кэше мутаций (S-11,
// R-15): вызывающий забирает `url` в состояние компонента и сразу вызывает `reset()`; `gcTime: 0`
// удаляет мутацию из `MutationCache` без наблюдателя. Ошибка — тоже инвалидация: `429` и `404`
// не меняют ссылку, но блок мог устареть в другой вкладке.
export function useIssueLink(wishlistId: string) {
  const refresh = useRefreshAccess(wishlistId);
  const { request } = useProfileApi();
  return useMutation({
    mutationFn: () => issueLink(request, wishlistId),
    gcTime: 0,
    onSuccess: refresh,
    onError: refresh,
  });
}

// L-15: «Отозвать ссылку».
export function useRevokeLink(wishlistId: string) {
  const refresh = useRefreshAccess(wishlistId);
  const { request } = useProfileApi();
  return useMutation({
    mutationFn: () => revokeLink(request, wishlistId),
    onSuccess: refresh,
    onError: refresh,
  });
}
