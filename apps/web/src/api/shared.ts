import {
  recipientWishlistPageSchema,
  sharedWishlistsResponseSchema,
  type RecipientWishlistPage,
  type SharedWishlistsResponse,
  type SharedWishlistSummary,
} from '@family-wishlist/shared';
import { useInfiniteQuery } from '@tanstack/react-query';

import { apiFetch } from './client';
import {
  sharedArchiveQueryKey,
  sharedWishlistQueryKey,
  sharedWishlistsQueryKey,
} from './query-keys';

// Вишлисты, открытые актору (specs/006-wishlist-access/contracts/api.md, SH-1, SH-2;
// research.md, R-17).

function withCursor(path: string, cursor: string | undefined): string {
  return cursor === undefined ? path : `${path}?${new URLSearchParams({ cursor }).toString()}`;
}

async function fetchSharedWishlists(cursor: string | undefined): Promise<SharedWishlistsResponse> {
  return sharedWishlistsResponseSchema.parse(
    await apiFetch<unknown>(withCursor('/api/shared-wishlists', cursor)),
  );
}

async function fetchSharedArchive(cursor: string | undefined): Promise<SharedWishlistsResponse> {
  return sharedWishlistsResponseSchema.parse(
    await apiFetch<unknown>(withCursor('/api/shared-wishlists/archive', cursor)),
  );
}

// `wishlistId` уходит как есть: формат проверяет API, ответ — `404`.
async function fetchSharedWishlist(
  wishlistId: string,
  cursor: string | undefined,
): Promise<RecipientWishlistPage> {
  return recipientWishlistPageSchema.parse(
    await apiFetch<unknown>(
      withCursor(`/api/shared-wishlists/${encodeURIComponent(wishlistId)}`, cursor),
    ),
  );
}

// При склейке страниц повтор по `id` убирается, остаётся последнее вхождение (FR-036; F4 R-5).
export function mergeSharedWishlists(
  pages: readonly SharedWishlistsResponse[] | undefined,
): SharedWishlistSummary[] {
  const all = pages?.flatMap((page) => page.wishlists) ?? [];
  const lastIndex = new Map(all.map((wishlist, index) => [wishlist.id, index]));
  return all.filter((wishlist, index) => lastIndex.get(wishlist.id) === index);
}

// SH-1: «Открытые мне» по `nextCursor`; первая страница — без `cursor`.
export function useSharedWishlists() {
  return useInfiniteQuery({
    queryKey: sharedWishlistsQueryKey,
    queryFn: ({ pageParam }) => fetchSharedWishlists(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

// SH-4: архив открытых вишлистов (F9, specs/011-gift-history/contracts/api.md; FR-026).
export function useSharedArchive() {
  return useInfiniteQuery({
    queryKey: sharedArchiveQueryKey,
    queryFn: ({ pageParam }) => fetchSharedArchive(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

// SH-2: открытый вишлист — заголовок и желания по `nextCursor`.
export function useSharedWishlist(wishlistId: string) {
  return useInfiniteQuery({
    queryKey: sharedWishlistQueryKey(wishlistId),
    queryFn: ({ pageParam }) => fetchSharedWishlist(wishlistId, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}
