import {
  archivedWishlistsResponseSchema,
  wishlistPoolResponseSchema,
  wishlistSchema,
  wishlistsResponseSchema,
  wishlistWishesResponseSchema,
  wishWishlistsResponseSchema,
  type ArchivedWishlistsResponse,
  type Wishlist,
  type WishlistInput,
  type WishlistPoolResponse,
  type WishlistsResponse,
  type WishlistWishesResponse,
  type WishWishlistsResponse,
} from '@family-wishlist/shared';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { isNotFoundError, isWishGiftedError, isWishlistArchivedError } from './client';
import { useProfileApi, type ProfileRequest } from './profile-api';
import {
  eventsQueryKey,
  wishesQueryKey,
  wishlistArchiveQueryKey,
  wishlistPoolQueryKey,
  wishlistQueryKey,
  wishlistsQueryKey,
  wishlistWishesQueryKey,
  wishQueryKey,
  wishWishlistsQueryKey,
} from './query-keys';

// Вишлисты: список, создание, просмотр, состав и пул для выбора
// (specs/003-wishlists/contracts/api.md, L-1, L-2, L-3, L-6, L-7, L-9; research.md, R-19).
// F8: запросы и ключи кэша — выбранного профиля (specs/007-child-profiles/research.md, R-11).

// `wishlistId` уходит как есть: формат проверяет API, ответ — `404`.
function wishlistPath(wishlistId: string): string {
  return `/api/wishlists/${encodeURIComponent(wishlistId)}`;
}

function withCursor(path: string, cursor: string | undefined): string {
  return cursor === undefined ? path : `${path}?${new URLSearchParams({ cursor }).toString()}`;
}

async function fetchWishlists(request: ProfileRequest): Promise<WishlistsResponse> {
  return wishlistsResponseSchema.parse(await request<unknown>('/api/wishlists'));
}

async function fetchWishlistArchive(
  request: ProfileRequest,
  cursor: string | undefined,
): Promise<ArchivedWishlistsResponse> {
  return archivedWishlistsResponseSchema.parse(
    await request<unknown>(withCursor('/api/wishlists/archive', cursor)),
  );
}

async function fetchWishlist(request: ProfileRequest, wishlistId: string): Promise<Wishlist> {
  return wishlistSchema.parse(await request<unknown>(wishlistPath(wishlistId)));
}

async function fetchWishlistWishes(
  request: ProfileRequest,
  wishlistId: string,
  cursor: string | undefined,
): Promise<WishlistWishesResponse> {
  return wishlistWishesResponseSchema.parse(
    await request<unknown>(withCursor(`${wishlistPath(wishlistId)}/wishes`, cursor)),
  );
}

async function fetchWishlistPool(
  request: ProfileRequest,
  wishlistId: string,
  cursor: string | undefined,
): Promise<WishlistPoolResponse> {
  return wishlistPoolResponseSchema.parse(
    await request<unknown>(withCursor(`${wishlistPath(wishlistId)}/pool`, cursor)),
  );
}

async function createWishlist(request: ProfileRequest, body: WishlistInput): Promise<Wishlist> {
  return wishlistSchema.parse(await request<unknown>('/api/wishlists', { method: 'POST', body }));
}

async function fetchWishWishlists(
  request: ProfileRequest,
  wishId: string,
): Promise<WishWishlistsResponse> {
  return wishWishlistsResponseSchema.parse(
    await request<unknown>(`/api/wishes/${encodeURIComponent(wishId)}/wishlists`),
  );
}

async function updateWishlist(
  request: ProfileRequest,
  {
    wishlistId,
    input,
  }: {
    wishlistId: string;
    input: WishlistInput;
  },
): Promise<Wishlist> {
  return wishlistSchema.parse(
    await request<unknown>(wishlistPath(wishlistId), { method: 'PUT', body: input }),
  );
}

// L-5: без тела; ответ `204`.
async function deleteWishlist(request: ProfileRequest, wishlistId: string): Promise<void> {
  await request<undefined>(wishlistPath(wishlistId), { method: 'DELETE' });
}

// L-8: без тела; ответ `204`.
async function removeWish(
  request: ProfileRequest,
  wishlistId: string,
  wishId: string,
): Promise<void> {
  await request<undefined>(`${wishlistPath(wishlistId)}/wishes/${encodeURIComponent(wishId)}`, {
    method: 'DELETE',
  });
}

// L-7: без тела ответа, `204`.
async function addWishes(
  request: ProfileRequest,
  wishlistId: string,
  wishIds: string[],
): Promise<void> {
  await request<undefined>(`${wishlistPath(wishlistId)}/wishes`, {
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
  const { profileId, request } = useProfileApi();
  return useQuery({
    queryKey: wishlistsQueryKey(profileId),
    queryFn: () => fetchWishlists(request),
  });
}

// L-17: архив по `nextCursor`; первая страница — без `cursor` (F9, FR-026).
export function useWishlistArchive() {
  const { profileId, request } = useProfileApi();
  return useInfiniteQuery({
    queryKey: wishlistArchiveQueryKey(profileId),
    queryFn: ({ pageParam }) => fetchWishlistArchive(request, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

// L-3: один вишлист.
export function useWishlist(wishlistId: string) {
  const { profileId, request } = useProfileApi();
  return useQuery({
    queryKey: wishlistQueryKey(profileId, wishlistId),
    queryFn: () => fetchWishlist(request, wishlistId),
  });
}

// L-6: желания вишлиста по `nextCursor`; первая страница — без `cursor`.
export function useWishlistWishes(wishlistId: string) {
  const { profileId, request } = useProfileApi();
  return useInfiniteQuery({
    queryKey: wishlistWishesQueryKey(profileId, wishlistId),
    queryFn: ({ pageParam }) => fetchWishlistWishes(request, wishlistId, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

// L-9: пул для выбора с признаком `inWishlist`.
export function useWishlistPool(wishlistId: string) {
  const { profileId, request } = useProfileApi();
  return useInfiniteQuery({
    queryKey: wishlistPoolQueryKey(profileId, wishlistId),
    queryFn: ({ pageParam }) => fetchWishlistPool(request, wishlistId, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

// L-2: после создания список вишлистов устарел (R-19).
export function useCreateWishlist() {
  const queryClient = useQueryClient();
  const { profileId, request } = useProfileApi();
  return useMutation({
    mutationFn: (body: WishlistInput) => createWishlist(request, body),
    onSuccess: (wishlist, input) => {
      queryClient.setQueryData(wishlistQueryKey(profileId, wishlist.id), wishlist);
      void queryClient.invalidateQueries({ queryKey: wishlistsQueryKey(profileId), exact: true });
      // «Новое событие» создано вместе с вишлистом (FR-030): список событий устарел.
      if (input.newEvent) {
        void queryClient.invalidateQueries({ queryKey: eventsQueryKey(profileId) });
      }
    },
  });
}

// L-7: после добавления устарели вишлисты (состав, пул) и блоки «Вишлисты» добавленных желаний
// (R-19). Перезапрос — при открытии страницы: страница пула после L-7 уходит на вишлист, и
// перезапрос открытого пула был бы лишним. F9 (R-14): `WISHLIST_ARCHIVED` — перечитываются вишлист и
// списки, `WISH_GIFTED` — пул выбора: подаренное в нём станет недоступным.
export function useAddWishes(wishlistId: string) {
  const queryClient = useQueryClient();
  const { profileId, request } = useProfileApi();
  return useMutation({
    mutationFn: (wishIds: string[]) => addWishes(request, wishlistId, wishIds),
    onSuccess: (_data, wishIds) => {
      void queryClient.invalidateQueries({
        queryKey: wishlistsQueryKey(profileId),
        refetchType: 'none',
      });
      for (const wishId of wishIds) {
        void queryClient.invalidateQueries({ queryKey: wishWishlistsQueryKey(profileId, wishId) });
      }
    },
    onError: async (error) => {
      if (isWishlistArchivedError(error)) {
        await queryClient.invalidateQueries({ queryKey: wishlistsQueryKey(profileId) });
      } else if (isWishGiftedError(error)) {
        await queryClient.invalidateQueries({
          queryKey: wishlistPoolQueryKey(profileId, wishlistId),
        });
      }
    },
  });
}

// L-10: вишлисты актора, в которые входит желание (блок «Вишлисты», R-14).
export function useWishWishlists(wishId: string) {
  const { profileId, request } = useProfileApi();
  return useQuery({
    queryKey: wishWishlistsQueryKey(profileId, wishId),
    queryFn: () => fetchWishWishlists(request, wishId),
  });
}

// Флажок блока «Вишлисты»: отметка — L-7 с одним желанием, снятие — L-8 (R-14). После обоих
// устарели вишлисты и состав желания (R-19). `404` — вишлист или желание уже удалены в другой
// вкладке: кэш так же устарел. `WISH_GIFTED` — желание подарено: перечитывается и оно само, ключ
// состава вложен в ключ желания (F9, R-14).
export function useToggleWishInWishlist(wishId: string) {
  const queryClient = useQueryClient();
  const { profileId, request } = useProfileApi();
  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: wishlistsQueryKey(profileId) }),
      queryClient.invalidateQueries({ queryKey: wishWishlistsQueryKey(profileId, wishId) }),
    ]);
  }
  return useMutation({
    mutationFn: ({ wishlistId, include }: { wishlistId: string; include: boolean }) =>
      include ? addWishes(request, wishlistId, [wishId]) : removeWish(request, wishlistId, wishId),
    onSuccess: (_data, { wishlistId, include }) => {
      queryClient.setQueryData<WishWishlistsResponse>(
        wishWishlistsQueryKey(profileId, wishId),
        (current) => {
          if (!current) return current;
          const others = current.wishlistIds.filter((id) => id !== wishlistId);
          return { wishlistIds: include ? [...others, wishlistId] : others };
        },
      );
      return refresh();
    },
    onError: async (error) => {
      if (!isWishGiftedError(error)) return refresh();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: wishlistsQueryKey(profileId) }),
        queryClient.invalidateQueries({ queryKey: wishQueryKey(profileId, wishId) }),
      ]);
    },
  });
}

// L-8 «Исключить» на странице вишлиста: без подтверждения, действие обратимо (FR-016). После него
// устарели вишлисты (состав) и блок «Вишлисты» желания (R-19); `404` — желание уже исключено,
// `WISHLIST_ARCHIVED` — вишлист ушёл в архив (F9, R-14).
export function useRemoveWish(wishlistId: string) {
  const queryClient = useQueryClient();
  const { profileId, request } = useProfileApi();
  async function refresh(wishId: string) {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: wishlistsQueryKey(profileId) }),
      queryClient.invalidateQueries({ queryKey: wishWishlistsQueryKey(profileId, wishId) }),
    ]);
  }
  return useMutation({
    mutationFn: (wishId: string) => removeWish(request, wishlistId, wishId),
    onSuccess: (_data, wishId) => refresh(wishId),
    onError: async (error, wishId) => {
      if (isNotFoundError(error) || isWishlistArchivedError(error)) await refresh(wishId);
    },
  });
}

// L-4: после сохранения устарел список вишлистов и блоки «Вишлисты» (R-19). `WISHLIST_ARCHIVED` —
// вишлист ушёл в архив: он и списки перечитываются (F9, R-14).
export function useUpdateWishlist() {
  const queryClient = useQueryClient();
  const { profileId, request } = useProfileApi();
  return useMutation({
    mutationFn: (variables: { wishlistId: string; input: WishlistInput }) =>
      updateWishlist(request, variables),
    // Без ожидания перезапроса: открытая форма не держит переход на страницу вишлиста.
    onSuccess: (wishlist, { wishlistId, input }) => {
      queryClient.setQueryData(wishlistQueryKey(profileId, wishlistId), wishlist);
      void queryClient.invalidateQueries({ queryKey: wishlistsQueryKey(profileId), exact: true });
      // «Новое событие» создано вместе с изменением (FR-030): список событий устарел.
      if (input.newEvent) {
        void queryClient.invalidateQueries({ queryKey: eventsQueryKey(profileId) });
      }
    },
    onError: async (error) => {
      if (isWishlistArchivedError(error)) {
        await queryClient.invalidateQueries({ queryKey: wishlistsQueryKey(profileId) });
      }
    },
  });
}

// L-5: список, архив и блоки «Вишлисты» желаний устарели (R-19). `404` — вишлист уже удалён в другой
// вкладке: кэш так же устарел.
export function useDeleteWishlist() {
  const queryClient = useQueryClient();
  const { profileId, request } = useProfileApi();
  async function forget(wishlistId: string) {
    // Блоки «Вишлисты» желаний профиля: `wishWishlistsQueryKey(profileId, <любое желание>)`.
    const wishWishlistsDepth = wishWishlistsQueryKey(profileId, '').length - 1;
    await Promise.all([
      // Данные удалённого вишлиста помечаются устаревшими без перезапроса: открытая страница
      // после L-5 уходит на список; возврат к ней перезапросит L-3 и покажет `404`.
      queryClient.invalidateQueries({
        queryKey: wishlistQueryKey(profileId, wishlistId),
        refetchType: 'none',
      }),
      queryClient.invalidateQueries({ queryKey: wishlistsQueryKey(profileId), exact: true }),
      queryClient.invalidateQueries({ queryKey: wishlistArchiveQueryKey(profileId) }),
      queryClient.invalidateQueries({
        queryKey: wishesQueryKey(profileId),
        predicate: ({ queryKey }) =>
          queryKey.length === wishWishlistsDepth + 1 &&
          queryKey[wishWishlistsDepth] === 'wishlists',
      }),
    ]);
  }
  return useMutation({
    mutationFn: (wishlistId: string) => deleteWishlist(request, wishlistId),
    onSuccess: (_data, wishlistId) => forget(wishlistId),
    onError: async (error, wishlistId) => {
      if (isNotFoundError(error)) await forget(wishlistId);
    },
  });
}
