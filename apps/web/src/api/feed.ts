import {
  feedCountResponseSchema,
  feedResponseSchema,
  type FeedCountResponse,
  type FeedEntry,
  type FeedResponse,
  type FeedViewedInput,
} from '@family-wishlist/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type Query,
  type QueryClient,
} from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { useMe } from '../auth/use-me';
import { apiFetch } from './client';
import { feedCountQueryKey, feedListQueryKey, feedRootQueryKey } from './query-keys';

// Лента обновлений вошедшего взрослого (specs/009-updates-feed/contracts/api.md, FD-1…FD-3;
// research.md, R-14).

async function fetchFeed(cursor: string | undefined): Promise<FeedResponse> {
  const query = cursor === undefined ? '' : `?${new URLSearchParams({ cursor }).toString()}`;
  return feedResponseSchema.parse(await apiFetch<unknown>(`/api/feed${query}`));
}

// Повтор по `id` при склейке страниц: после частичного отзыва время записи меньше, и она приходит
// ещё раз (R-8). Остаётся последнее вхождение на своём месте, как у `mergeSharedWishlists`.
export function mergeFeedEntries(pages: readonly FeedResponse[] | undefined): FeedEntry[] {
  const all = pages?.flatMap((page) => page.entries) ?? [];
  const lastIndex = new Map(all.map((entry, index) => [entry.id, index]));
  return all.filter((entry, index) => lastIndex.get(entry.id) === index);
}

// FD-1 по `nextCursor`; первая страница — без `cursor`. Открытая лента не меняется сама (FR-027):
// обновления по фокусу и сети нет; после ухода со страницы кэша нет — новое открытие
// загружает первую страницу. Без `me` запроса нет; `me` сменился — ключ другой, лента новая (SR-3).
export function useFeed() {
  const { data: me } = useMe();
  return useInfiniteQuery({
    queryKey: feedListQueryKey(me?.profile.id),
    enabled: Boolean(me),
    queryFn: ({ pageParam }) => fetchFeed(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    gcTime: 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

async function fetchFeedCount(): Promise<FeedCountResponse> {
  return feedCountResponseSchema.parse(await apiFetch<unknown>('/api/feed/count'));
}

// FD-2: число новых записей. Запрос — при загрузке, возврате фокуса и восстановлении сети.
export function useFeedCount() {
  const { data: me } = useMe();
  return useQuery({
    queryKey: feedCountQueryKey(me?.profile.id),
    queryFn: fetchFeedCount,
    enabled: Boolean(me),
  });
}

// Счётчик любого профиля. Префикс `['feed']` перезапросил бы и открытую ленту: пометки «Новое»
// исчезли бы (FR-027).
const feedCountFilter = {
  predicate: ({ queryKey }: Query) =>
    queryKey[0] === feedRootQueryKey[0] && queryKey[2] === 'count',
};

export function invalidateFeedCount(queryClient: QueryClient): Promise<void> {
  return queryClient.invalidateQueries(feedCountFilter);
}

// FD-3: без тела ответа, `204`.
async function markFeedViewed(body: FeedViewedInput): Promise<void> {
  await apiFetch<undefined>('/api/feed/viewed', { method: 'PUT', body });
}

// Отметка просмотра: один FD-3 на загруженную первую страницу, с её `asOf` (FR-027, FR-028).
// `firstPage` — из данных `useFeed`, то есть текущего профиля (SR-3). Ошибка ленту не меняет:
// повтор — при следующем открытии.
export function useMarkFeedViewed(firstPage: FeedResponse | undefined): void {
  const queryClient = useQueryClient();
  const { mutate } = useMutation({
    mutationFn: markFeedViewed,
    // Без сети — сразу ошибка: отложенный запрос ушёл бы позже, возможно, уже в другой сессии.
    networkMode: 'always',
    onSuccess: async () => {
      // Первый FD-2, начатый до отметки, `invalidateQueries` не отменяет: он вернул бы прежнее число.
      await queryClient.cancelQueries(feedCountFilter);
      void invalidateFeedCount(queryClient);
    },
  });

  // Повторный запуск эффекта (StrictMode) второй FD-3 не отправляет.
  const markedPage = useRef<FeedResponse>(undefined);
  useEffect(() => {
    if (!firstPage?.asOf || markedPage.current === firstPage) return;
    markedPage.current = firstPage;
    mutate({ asOf: firstPage.asOf });
  }, [firstPage, mutate]);
}
