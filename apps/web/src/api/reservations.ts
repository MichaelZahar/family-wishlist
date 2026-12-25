import {
  sharedReservationsResponseSchema,
  type CreateReservationInput,
  type SharedReservationsResponse,
} from '@family-wishlist/shared';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { ApiError, apiFetch, isNotFoundError } from './client';
import {
  reservationsQueryKey,
  sharedReservationsQueryKey,
  sharedWishlistsQueryKey,
} from './query-keys';

// Брони вошедшего взрослого (specs/010-reservations/contracts/api.md, SH-3, RS-1, RS-3;
// research.md, R-12, R-13). `X-Profile-Id` не отправляется: дарящий — всегда сам взрослый (FR-002).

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

// Только инвалидация: `setQueryData` в мутациях броней ЗАПРЕЩЁН — поздний ответ прежнего
// пользователя записал бы его данные в кэш нового (R-13, «Остаток, мутации»). Мутация ждёт
// перечитывания: до него она `pending`, и повторное нажатие второй запрос не отправляет.
async function refreshReservations(queryClient: QueryClient): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: sharedWishlistsQueryKey }),
    queryClient.invalidateQueries({ queryKey: reservationsQueryKey }),
  ]);
}

// RS-1. `409` — желание уже занято, `404` — недоступно: показанное состояние устарело.
export function useReserveWish() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ wishId }: CreateReservationInput): Promise<void> => {
      await apiFetch<undefined>('/api/reservations', { method: 'POST', body: { wishId } });
    },
    onSuccess: () => refreshReservations(queryClient),
    onError: async (error) => {
      const outdated =
        isNotFoundError(error) ||
        (error instanceof ApiError && error.code === 'WISH_ALREADY_RESERVED');
      if (outdated) await refreshReservations(queryClient);
    },
  });
}

// `gone` — `404`: брони уже нет. Это не ошибка, но и не отмена: `reservations.cancelled` не
// объявляется («Итог действия и фокус»).
export type CancelReservationResult = 'cancelled' | 'gone';

// RS-3.
export function useCancelReservation() {
  const queryClient = useQueryClient();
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
    onSuccess: () => refreshReservations(queryClient),
  });
}
