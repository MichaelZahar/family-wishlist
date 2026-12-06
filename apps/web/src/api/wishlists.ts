import {
  wishlistPoolResponseSchema,
  wishlistSchema,
  wishlistsResponseSchema,
  wishlistWishesResponseSchema,
  type Wishlist,
  type WishlistInput,
  type WishlistPoolResponse,
  type WishlistsResponse,
  type WishlistWishesResponse,
} from '@family-wishlist/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { apiFetch } from './client';
import {
  wishlistPoolQueryKey,
  wishlistQueryKey,
  wishlistsQueryKey,
  wishlistWishesQueryKey,
  wishWishlistsQueryKey,
} from './query-keys';

// Вишлисты: список, создание, просмотр, состав и пул для выбора
// (specs/003-wishlists/contracts/api.md, L-1, L-2, L-3, L-6, L-7, L-9; research.md, R-19).

// `wishlistId` уходит как есть: формат проверяет API, ответ — `404`.
function wishlistPath(wishlistId: string): string {
  return `/api/wishlists/${encodeURIComponent(wishlistId)}`;
}

function withCursor(path: string, cursor: string | undefined): string {
  return cursor === undefined ? path : `${path}?${new URLSearchParams({ cursor }).toString()}`;
}

async function fetchWishlists(): Promise<WishlistsResponse> {
  return wishlistsResponseSchema.parse(await apiFetch<unknown>('/api/wishlists'));
}

async function fetchWishlist(wishlistId: string): Promise<Wishlist> {
  return wishlistSchema.parse(await apiFetch<unknown>(wishlistPath(wishlistId)));
}

async function fetchWishlistWishes(
  wishlistId: string,
  cursor: string | undefined,
): Promise<WishlistWishesResponse> {
  return wishlistWishesResponseSchema.parse(
    await apiFetch<unknown>(withCursor(`${wishlistPath(wishlistId)}/wishes`, cursor)),
  );
}

async function fetchWishlistPool(
  wishlistId: string,
  cursor: string | undefined,
): Promise<WishlistPoolResponse> {
  return wishlistPoolResponseSchema.parse(
    await apiFetch<unknown>(withCursor(`${wishlistPath(wishlistId)}/pool`, cursor)),
  );
}

async function createWishlist(body: WishlistInput): Promise<Wishlist> {
  return wishlistSchema.parse(await apiFetch<unknown>('/api/wishlists', { method: 'POST', body }));
}

// L-7: без тела ответа, `204`.
async function addWishes(wishlistId: string, wishIds: string[]): Promise<void> {
  await apiFetch<undefined>(`${wishlistPath(wishlistId)}/wishes`, {
    method: 'POST',
    body: { wishIds },
  });
}

// При склейке страниц повтор по `id` убирается, остаётся последнее вхождение (FR-019; R-5).
export function mergePages<T extends { id: string }>(
  pages: readonly { wishes: readonly T[] }[] | undefined,
): T[] {
  const all = pages?.flatMap((page) => page.wishes) ?? [];
  const lastIndex = new Map(all.map((wish, index) => [wish.id, index]));
  return all.filter((wish, index) => lastIndex.get(wish.id) === index);
}

// L-1: вишлисты актора.
export function useWishlists() {
  return useQuery({ queryKey: wishlistsQueryKey, queryFn: fetchWishlists });
}

// L-3: один вишлист.
export function useWishlist(wishlistId: string) {
  return useQuery({
    queryKey: wishlistQueryKey(wishlistId),
    queryFn: () => fetchWishlist(wishlistId),
  });
}

// L-6: желания вишлиста по `nextCursor`; первая страница — без `cursor`.
export function useWishlistWishes(wishlistId: string) {
  return useInfiniteQuery({
    queryKey: wishlistWishesQueryKey(wishlistId),
    queryFn: ({ pageParam }) => fetchWishlistWishes(wishlistId, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

// L-9: пул для выбора с признаком `inWishlist`.
export function useWishlistPool(wishlistId: string) {
  return useInfiniteQuery({
    queryKey: wishlistPoolQueryKey(wishlistId),
    queryFn: ({ pageParam }) => fetchWishlistPool(wishlistId, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

// L-2: после создания список вишлистов устарел (R-19).
export function useCreateWishlist() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createWishlist,
    onSuccess: (wishlist) => {
      queryClient.setQueryData(wishlistQueryKey(wishlist.id), wishlist);
      void queryClient.invalidateQueries({ queryKey: wishlistsQueryKey, exact: true });
    },
  });
}

// L-7: после добавления устарели вишлисты (состав, пул) и блоки «Вишлисты» добавленных желаний
// (R-19). Перезапрос — при открытии страницы: страница пула после L-7 уходит на вишлист, и
// перезапрос открытого пула был бы лишним.
export function useAddWishes(wishlistId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (wishIds: string[]) => addWishes(wishlistId, wishIds),
    onSuccess: (_data, wishIds) => {
      void queryClient.invalidateQueries({ queryKey: wishlistsQueryKey, refetchType: 'none' });
      for (const wishId of wishIds) {
        void queryClient.invalidateQueries({ queryKey: wishWishlistsQueryKey(wishId) });
      }
    },
  });
}
