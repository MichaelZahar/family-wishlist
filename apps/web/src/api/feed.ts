import { feedResponseSchema, type FeedResponse } from '@family-wishlist/shared';
import { useInfiniteQuery } from '@tanstack/react-query';

import { apiFetch } from './client';
import { feedListQueryKey } from './query-keys';

// Лента обновлений вошедшего взрослого (specs/009-updates-feed/contracts/api.md, FD-1;
// research.md, R-14).

async function fetchFeed(cursor: string | undefined): Promise<FeedResponse> {
  const query = cursor === undefined ? '' : `?${new URLSearchParams({ cursor }).toString()}`;
  return feedResponseSchema.parse(await apiFetch<unknown>(`/api/feed${query}`));
}

// FD-1 по `nextCursor`; первая страница — без `cursor`. Открытая лента не меняется сама (FR-027):
// обновления по фокусу и сети нет; после ухода со страницы кэша нет — новое открытие
// загружает первую страницу.
export function useFeed() {
  return useInfiniteQuery({
    queryKey: feedListQueryKey,
    queryFn: ({ pageParam }) => fetchFeed(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}
