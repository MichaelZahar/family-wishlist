import {
  myReservationsResponseSchema,
  sharedReservationsResponseSchema,
  wishlistReservationsResponseSchema,
  type CreateReservationInput,
  type MyReservation,
  type MyReservationsResponse,
  type SharedReservationsResponse,
  type WishlistReservationsResponse,
} from '@family-wishlist/shared';
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';

import { useSelectedProfile } from '../profiles/selected-profile';
import { apiFetch, isAlreadyReservedError, isNotFoundError } from './client';
import { useProfileApi, type ProfileRequest } from './profile-api';
import {
  giftedReservationsQueryKey,
  reservationsQueryKey,
  sharedReservationsQueryKey,
  sharedWishlistsQueryKey,
  wishlistReservationsQueryKey,
  wishlistsQueryKey,
} from './query-keys';

// Брони вошедшего взрослого (specs/010-reservations/contracts/api.md, SH-3, L-16, RS-1…RS-3;
// research.md, R-12, R-13). `X-Profile-Id` — только у L-16: дарящий — всегда сам взрослый (FR-002).

async function fetchSharedReservations(wishlistId: string): Promise<SharedReservationsResponse> {
  return sharedReservationsResponseSchema.parse(
    await apiFetch<unknown>(`/api/shared-wishlists/${encodeURIComponent(wishlistId)}/reservations`),
  );
}

// SH-3: занятые желания всего вишлиста, без страниц; желания нет в ответе — оно свободно.
// `gcTime: 0` — после потери роли или доступа прежние состояния не показываются (FR-021).
export function useSharedReservations(wishlistId: string) {
  return useQuery({
    queryKey: sharedReservationsQueryKey(wishlistId),
    queryFn: () => fetchSharedReservations(wishlistId),
    gcTime: 0,
  });
}

async function fetchWishlistReservations(
  request: ProfileRequest,
  wishlistId: string,
): Promise<WishlistReservationsResponse> {
  return wishlistReservationsResponseSchema.parse(
    await request<unknown>(`/api/wishlists/${encodeURIComponent(wishlistId)}/reservations`),
  );
}

// L-16: брони вишлиста детского профиля. О своём вишлисте запроса нет (FR-012). `gcTime: 0` — после
// снятия управления имена не показываются (FR-021).
export function useWishlistReservations(wishlistId: string) {
  const { profileId, request } = useProfileApi();
  return useQuery({
    queryKey: wishlistReservationsQueryKey(profileId, wishlistId),
    queryFn: () => fetchWishlistReservations(request, wishlistId),
    enabled: profileId !== undefined,
    gcTime: 0,
  });
}

async function fetchMyReservations(
  path: string,
  cursor: string | undefined,
): Promise<MyReservationsResponse> {
  const query = cursor === undefined ? '' : `?${new URLSearchParams({ cursor }).toString()}`;
  return myReservationsResponseSchema.parse(await apiFetch<unknown>(`${path}${query}`));
}

// RS-2: «Мои брони» по `nextCursor`. `gcTime: 0` — как у SH-3.
export function useMyReservations() {
  return useInfiniteQuery({
    queryKey: reservationsQueryKey,
    queryFn: ({ pageParam }) => fetchMyReservations('/api/reservations', pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    gcTime: 0,
  });
}

// RS-4: «Подаренные» (F9, specs/011-gift-history/contracts/api.md; FR-036). `gcTime: 0` — как у RS-2.
export function useGiftedReservations() {
  return useInfiniteQuery({
    queryKey: giftedReservationsQueryKey,
    queryFn: ({ pageParam }) => fetchMyReservations('/api/reservations/gifted', pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    gcTime: 0,
  });
}

// При склейке страниц повтор по `id` убирается, остаётся последнее вхождение, как в SH-1.
export function mergeMyReservations(
  pages: readonly MyReservationsResponse[] | undefined,
): MyReservation[] {
  const all = pages?.flatMap((page) => page.reservations) ?? [];
  const lastIndex = new Map(all.map((reservation, index) => [reservation.id, index]));
  return all.filter((reservation, index) => lastIndex.get(reservation.id) === index);
}

// Только инвалидация: `setQueryData` в мутациях броней ЗАПРЕЩЁН — поздний ответ прежнего
// пользователя записал бы его данные в кэш нового (R-13, «Остаток, мутации»). Мутация ждёт
// перечитывания: до него она `pending`, и повторное нажатие второй запрос не отправляет.
//
// На странице ребёнка устарел и его вишлист: состав L-6 и состояния L-16.
async function refreshReservations(
  queryClient: QueryClient,
  profileId: string | undefined,
): Promise<void> {
  await Promise.all([
    profileId !== undefined &&
      queryClient.invalidateQueries({ queryKey: wishlistsQueryKey(profileId) }),
    queryClient.invalidateQueries({ queryKey: sharedWishlistsQueryKey }),
    queryClient.invalidateQueries({ queryKey: reservationsQueryKey }),
  ]);
}

// RS-1. `409` — желание уже занято, `404` — недоступно: показанное состояние устарело.
export function useReserveWish() {
  const queryClient = useQueryClient();
  const { profileId } = useSelectedProfile();
  return useMutation({
    mutationFn: async ({ wishId }: CreateReservationInput): Promise<void> => {
      await apiFetch<undefined>('/api/reservations', { method: 'POST', body: { wishId } });
    },
    onSuccess: () => refreshReservations(queryClient, profileId),
    onError: async (error) => {
      const outdated = isNotFoundError(error) || isAlreadyReservedError(error);
      if (outdated) await refreshReservations(queryClient, profileId);
    },
  });
}

// `gone` — `404`: брони уже нет. Это не ошибка, но и не отмена: `reservations.cancelled` не
// объявляется («Итог действия и фокус»).
export type CancelReservationResult = 'cancelled' | 'gone';

// RS-3.
export function useCancelReservation() {
  const queryClient = useQueryClient();
  const { profileId } = useSelectedProfile();
  return useMutation({
    mutationFn: async (reservationId: string): Promise<CancelReservationResult> => {
      try {
        await apiFetch<undefined>(`/api/reservations/${encodeURIComponent(reservationId)}`, {
          method: 'DELETE',
        });
        return 'cancelled';
      } catch (error) {
        if (isNotFoundError(error)) return 'gone';
        throw error;
      }
    },
    onSuccess: () => refreshReservations(queryClient, profileId),
  });
}
