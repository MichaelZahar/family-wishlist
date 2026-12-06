import {
  wishlistPoolResponseSchema,
  wishlistSchema,
  wishlistsResponseSchema,
  wishlistWishesResponseSchema,
  wishWishlistsResponseSchema,
  type Wishlist,
  type WishlistInput,
  type WishlistPoolResponse,
  type WishlistsResponse,
  type WishlistWishesResponse,
  type WishWishlistsResponse,
} from '@family-wishlist/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { ApiError, apiFetch } from './client';
import {
  eventsQueryKey,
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

async function fetchWishWishlists(wishId: string): Promise<WishWishlistsResponse> {
  return wishWishlistsResponseSchema.parse(
    await apiFetch<unknown>(`/api/wishes/${encodeURIComponent(wishId)}/wishlists`),
  );
}

async function updateWishlist({
  wishlistId,
  input,
}: {
  wishlistId: string;
  input: WishlistInput;
}): Promise<Wishlist> {
  return wishlistSchema.parse(
    await apiFetch<unknown>(wishlistPath(wishlistId), { method: 'PUT', body: input }),
  );
}

// L-5: без тела; ответ `204`.
async function deleteWishlist(wishlistId: string): Promise<void> {
  await apiFetch<undefined>(wishlistPath(wishlistId), { method: 'DELETE' });
}

// L-8: без тела; ответ `204`.
async function removeWish(wishlistId: string, wishId: string): Promise<void> {
  await apiFetch<undefined>(`${wishlistPath(wishlistId)}/wishes/${encodeURIComponent(wishId)}`, {
    method: 'DELETE',
  });
}

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'NOT_FOUND';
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
    onSuccess: (wishlist, input) => {
      queryClient.setQueryData(wishlistQueryKey(wishlist.id), wishlist);
      void queryClient.invalidateQueries({ queryKey: wishlistsQueryKey, exact: true });
      // «Новое событие» создано вместе с вишлистом (FR-030): список событий устарел.
      if (input.newEvent) void queryClient.invalidateQueries({ queryKey: eventsQueryKey });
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

// L-10: вишлисты актора, в которые входит желание (блок «Вишлисты», R-14).
export function useWishWishlists(wishId: string) {
  return useQuery({
    queryKey: wishWishlistsQueryKey(wishId),
    queryFn: () => fetchWishWishlists(wishId),
  });
}

// Флажок блока «Вишлисты»: отметка — L-7 с одним желанием, снятие — L-8 (R-14). После обоих
// устарели вишлисты и состав желания (R-19). `404` — вишлист или желание уже удалены в другой
// вкладке: кэш так же устарел.
export function useToggleWishInWishlist(wishId: string) {
  const queryClient = useQueryClient();
  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: wishlistsQueryKey }),
      queryClient.invalidateQueries({ queryKey: wishWishlistsQueryKey(wishId) }),
    ]);
  }
  return useMutation({
    mutationFn: ({ wishlistId, include }: { wishlistId: string; include: boolean }) =>
      include ? addWishes(wishlistId, [wishId]) : removeWish(wishlistId, wishId),
    onSuccess: (_data, { wishlistId, include }) => {
      queryClient.setQueryData<WishWishlistsResponse>(wishWishlistsQueryKey(wishId), (current) => {
        if (!current) return current;
        const others = current.wishlistIds.filter((id) => id !== wishlistId);
        return { wishlistIds: include ? [...others, wishlistId] : others };
      });
      return refresh();
    },
    onError: refresh,
  });
}

// L-8 «Исключить» на странице вишлиста: без подтверждения, действие обратимо (FR-016). После него
// устарели вишлисты (состав) и блок «Вишлисты» желания (R-19); `404` — желание уже исключено.
export function useRemoveWish(wishlistId: string) {
  const queryClient = useQueryClient();
  async function refresh(wishId: string) {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: wishlistsQueryKey }),
      queryClient.invalidateQueries({ queryKey: wishWishlistsQueryKey(wishId) }),
    ]);
  }
  return useMutation({
    mutationFn: (wishId: string) => removeWish(wishlistId, wishId),
    onSuccess: (_data, wishId) => refresh(wishId),
    onError: async (error, wishId) => {
      if (isNotFound(error)) await refresh(wishId);
    },
  });
}

// L-4: после сохранения устарел список вишлистов и блоки «Вишлисты» (R-19).
export function useUpdateWishlist() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: updateWishlist,
    // Без ожидания перезапроса: открытая форма не держит переход на страницу вишлиста.
    onSuccess: (wishlist, { wishlistId, input }) => {
      queryClient.setQueryData(wishlistQueryKey(wishlistId), wishlist);
      void queryClient.invalidateQueries({ queryKey: wishlistsQueryKey, exact: true });
      // «Новое событие» создано вместе с изменением (FR-030): список событий устарел.
      if (input.newEvent) void queryClient.invalidateQueries({ queryKey: eventsQueryKey });
    },
  });
}

// L-5: список и блоки «Вишлисты» желаний устарели (R-19). `404` — вишлист уже удалён в другой
// вкладке: кэш так же устарел.
export function useDeleteWishlist() {
  const queryClient = useQueryClient();
  async function forget(wishlistId: string) {
    await Promise.all([
      // Данные удалённого вишлиста помечаются устаревшими без перезапроса: открытая страница
      // после L-5 уходит на список; возврат к ней перезапросит L-3 и покажет `404`.
      queryClient.invalidateQueries({
        queryKey: wishlistQueryKey(wishlistId),
        refetchType: 'none',
      }),
      queryClient.invalidateQueries({ queryKey: wishlistsQueryKey, exact: true }),
      queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey[0] === 'wishes' && queryKey[2] === 'wishlists',
      }),
    ]);
  }
  return useMutation({
    mutationFn: deleteWishlist,
    onSuccess: (_data, wishlistId) => forget(wishlistId),
    onError: async (error, wishlistId) => {
      if (isNotFound(error)) await forget(wishlistId);
    },
  });
}

export function isWishlistNotFound(error: unknown): boolean {
  return isNotFound(error);
}
