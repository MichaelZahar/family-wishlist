import {
  membersResponseSchema,
  wishlistAccessSchema,
  type MembersResponse,
  type WishlistAccess,
} from '@family-wishlist/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiFetch } from './client';
import { familyMembersQueryKey, wishlistAccessQueryKey, wishlistsQueryKey } from './query-keys';

// Доступ к вишлисту: получатели и открытие участникам
// (specs/006-wishlist-access/contracts/api.md, L-11, L-12; research.md, R-17).

// `wishlistId` уходит как есть: формат проверяет API, ответ — `404`.
function accessPath(wishlistId: string): string {
  return `/api/wishlists/${encodeURIComponent(wishlistId)}`;
}

async function fetchAccess(wishlistId: string): Promise<WishlistAccess> {
  return wishlistAccessSchema.parse(await apiFetch<unknown>(`${accessPath(wishlistId)}/access`));
}

async function fetchMembers(): Promise<MembersResponse> {
  return membersResponseSchema.parse(await apiFetch<unknown>('/api/family/members'));
}

// L-12: без тела ответа, `204`. Тело — ровно `{ profileIds }`.
async function shareWishlist(wishlistId: string, profileIds: string[]): Promise<void> {
  await apiFetch<undefined>(`${accessPath(wishlistId)}/shares`, {
    method: 'POST',
    body: { profileIds },
  });
}

// L-11: получатели и состояние ссылки; только владелец.
export function useWishlistAccess(wishlistId: string) {
  return useQuery({
    queryKey: wishlistAccessQueryKey(wishlistId),
    queryFn: () => fetchAccess(wishlistId),
  });
}

// E-4: взрослые семьи — кандидаты на открытие доступа.
export function useFamilyMembers() {
  return useQuery({ queryKey: familyMembersQueryKey, queryFn: fetchMembers });
}

// L-12: после открытия устарели `isOpen` вишлистов и блок «Доступ» (R-17). `404` — участник уже не
// в семье или вишлист удалён в другой вкладке: кэш так же устарел.
export function useShareWishlist(wishlistId: string) {
  const queryClient = useQueryClient();
  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: wishlistsQueryKey }),
      queryClient.invalidateQueries({ queryKey: wishlistAccessQueryKey(wishlistId) }),
    ]);
  }
  return useMutation({
    mutationFn: (profileIds: string[]) => shareWishlist(wishlistId, profileIds),
    onSuccess: refresh,
    onError: refresh,
  });
}
