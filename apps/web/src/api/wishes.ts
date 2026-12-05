import {
  wishPoolResponseSchema,
  wishSchema,
  type Wish,
  type WishInput,
  type WishPoolResponse,
} from '@family-wishlist/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiFetch } from './client';
import { wishesQueryKey, wishQueryKey } from './query-keys';

// Пул желаний, создание, просмотр, изменение и удаление (contracts/api.md, W-1…W-5; research.md, R-15).

async function fetchWishPool(cursor: string | undefined): Promise<WishPoolResponse> {
  const query = cursor === undefined ? '' : `?${new URLSearchParams({ cursor }).toString()}`;
  return wishPoolResponseSchema.parse(await apiFetch<unknown>(`/api/wishes${query}`));
}

// `wishId` уходит как есть: формат проверяет API, ответ — `404` (FR-029).
async function fetchWish(wishId: string): Promise<Wish> {
  return wishSchema.parse(await apiFetch<unknown>(`/api/wishes/${encodeURIComponent(wishId)}`));
}

async function createWish(body: WishInput): Promise<Wish> {
  return wishSchema.parse(await apiFetch<unknown>('/api/wishes', { method: 'POST', body }));
}

async function updateWish({ wishId, input }: { wishId: string; input: WishInput }): Promise<Wish> {
  return wishSchema.parse(
    await apiFetch<unknown>(`/api/wishes/${encodeURIComponent(wishId)}`, {
      method: 'PUT',
      body: input,
    }),
  );
}

// W-5: без тела; ответ `204`.
async function deleteWish(wishId: string): Promise<void> {
  await apiFetch<undefined>(`/api/wishes/${encodeURIComponent(wishId)}`, { method: 'DELETE' });
}

// W-1: страницы пула по `nextCursor`; первая — без `cursor`.
export function useWishPool() {
  return useInfiniteQuery({
    queryKey: wishesQueryKey,
    queryFn: ({ pageParam }) => fetchWishPool(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

// W-2: после создания загруженные страницы пула перезапрашиваются (FR-020).
export function useCreateWish() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createWish,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: wishesQueryKey }),
  });
}

// W-3: одно желание владельца.
export function useWish(wishId: string) {
  return useQuery({
    queryKey: wishQueryKey(wishId),
    queryFn: () => fetchWish(wishId),
  });
}

// W-4: после изменения пул и желание перезапрашиваются (FR-020, FR-021).
export function useUpdateWish() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: updateWish,
    // Без ожидания перезапроса: открытая форма не держит переход на страницу желания.
    onSuccess: (wish, { wishId }) => {
      queryClient.setQueryData(wishQueryKey(wishId), wish);
      void queryClient.invalidateQueries({ queryKey: wishesQueryKey });
      void queryClient.invalidateQueries({ queryKey: wishQueryKey(wishId) });
    },
  });
}

// W-5: удалённое желание убирается из кэша, пул перезапрашивается (FR-020).
export function useDeleteWish() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: deleteWish,
    onSuccess: async (_data, wishId) => {
      queryClient.removeQueries({ queryKey: wishQueryKey(wishId), exact: true });
      await queryClient.invalidateQueries({ queryKey: wishesQueryKey });
    },
  });
}
