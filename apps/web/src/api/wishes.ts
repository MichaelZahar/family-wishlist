import {
  wishPoolResponseSchema,
  wishSchema,
  type Wish,
  type WishInput,
  type WishPoolResponse,
} from '@family-wishlist/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { isNotFoundError } from './client';
import { useProfileApi, type ProfileRequest } from './profile-api';
import { wishesQueryKey, wishlistsQueryKey, wishQueryKey } from './query-keys';

// Пул желаний, создание, просмотр, изменение и удаление (contracts/api.md, W-1…W-5; research.md, R-15).
// F8: запросы и ключи кэша — выбранного профиля (specs/007-child-profiles/research.md, R-11).

async function fetchWishPool(
  request: ProfileRequest,
  cursor: string | undefined,
): Promise<WishPoolResponse> {
  const query = cursor === undefined ? '' : `?${new URLSearchParams({ cursor }).toString()}`;
  return wishPoolResponseSchema.parse(await request<unknown>(`/api/wishes${query}`));
}

// `wishId` уходит как есть: формат проверяет API, ответ — `404` (FR-029).
async function fetchWish(request: ProfileRequest, wishId: string): Promise<Wish> {
  return wishSchema.parse(await request<unknown>(`/api/wishes/${encodeURIComponent(wishId)}`));
}

// W-1: страницы пула по `nextCursor`; первая — без `cursor`.
export function useWishPool() {
  const { profileId, request } = useProfileApi();
  return useInfiniteQuery({
    queryKey: wishesQueryKey(profileId),
    queryFn: ({ pageParam }) => fetchWishPool(request, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

// W-2: после создания загруженные страницы пула перезапрашиваются (FR-020).
export function useCreateWish() {
  const queryClient = useQueryClient();
  const { profileId, request } = useProfileApi();
  return useMutation({
    mutationFn: async (body: WishInput): Promise<Wish> =>
      wishSchema.parse(await request<unknown>('/api/wishes', { method: 'POST', body })),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: wishesQueryKey(profileId) }),
  });
}

// W-3: одно желание владельца.
export function useWish(wishId: string) {
  const { profileId, request } = useProfileApi();
  return useQuery({
    queryKey: wishQueryKey(profileId, wishId),
    queryFn: () => fetchWish(request, wishId),
  });
}

// W-4: после изменения пул и желание перезапрашиваются (FR-020, FR-021).
export function useUpdateWish() {
  const queryClient = useQueryClient();
  const { profileId, request } = useProfileApi();
  return useMutation({
    mutationFn: async ({ wishId, input }: { wishId: string; input: WishInput }): Promise<Wish> =>
      wishSchema.parse(
        await request<unknown>(`/api/wishes/${encodeURIComponent(wishId)}`, {
          method: 'PUT',
          body: input,
        }),
      ),
    // Без ожидания перезапроса: открытая форма не держит переход на страницу желания.
    onSuccess: (wish, { wishId }) => {
      queryClient.setQueryData(wishQueryKey(profileId, wishId), wish);
      void queryClient.invalidateQueries({ queryKey: wishesQueryKey(profileId) });
      void queryClient.invalidateQueries({ queryKey: wishQueryKey(profileId, wishId) });
      // F4: вишлисты показывают изменённое желание (specs/003-wishlists/research.md, R-19).
      void queryClient.invalidateQueries({ queryKey: wishlistsQueryKey(profileId) });
    },
  });
}

// W-5: удалённое желание убирается из кэша, пул перезапрашивается (FR-020). `404` — желание уже
// удалено (другая вкладка): кэш желания и пула так же устарел (R-5, FR-024, FR-029).
export function useDeleteWish() {
  const queryClient = useQueryClient();
  const { profileId, request } = useProfileApi();
  async function forget(wishId: string) {
    queryClient.removeQueries({ queryKey: wishQueryKey(profileId, wishId), exact: true });
    // F4: вишлисты скрывают удалённое желание (specs/003-wishlists/research.md, R-19).
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: wishesQueryKey(profileId) }),
      queryClient.invalidateQueries({ queryKey: wishlistsQueryKey(profileId) }),
    ]);
  }
  return useMutation({
    // W-5: без тела; ответ `204`.
    mutationFn: async (wishId: string): Promise<void> => {
      await request<undefined>(`/api/wishes/${encodeURIComponent(wishId)}`, { method: 'DELETE' });
    },
    onSuccess: (_data, wishId) => forget(wishId),
    onError: async (error, wishId) => {
      if (isNotFoundError(error)) await forget(wishId);
    },
  });
}
