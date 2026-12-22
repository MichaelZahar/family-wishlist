import {
  invitationHistoryResponseSchema,
  type InvitationHistoryItem,
  type InvitationHistoryResponse,
} from '@family-wishlist/shared';
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';

import { apiFetch } from './client';
import { invitationHistoryQueryKey, invitationsQueryKey } from './query-keys';

// История приглашений и отзыв (specs/005-admin-panel/contracts/api.md, E-6, «Страницы web»;
// research.md, R-10, R-11). E-8 F1 не меняется.

// E-6: первая страница — без query, следующая — только `cursor`.
async function fetchHistory(cursor: string | undefined): Promise<InvitationHistoryResponse> {
  const path =
    cursor === undefined
      ? '/api/invitations'
      : `/api/invitations?${new URLSearchParams({ cursor }).toString()}`;
  return invitationHistoryResponseSchema.parse(await apiFetch<unknown>(path));
}

// E-8: без тела; ответ `204`. `id` уходит как есть: формат проверяет API.
async function revokeInvitation(invitationId: string): Promise<void> {
  await apiFetch<undefined>(`/api/invitations/${encodeURIComponent(invitationId)}`, {
    method: 'DELETE',
  });
}

// Склейка страниц: повтор по `id` убирается, остаётся последнее вхождение (как F4, R-5).
export function mergeHistoryPages(
  pages: readonly InvitationHistoryResponse[] | undefined,
): InvitationHistoryItem[] {
  const all = pages?.flatMap((page) => page.invitations) ?? [];
  const lastIndex = new Map(all.map((item, index) => [item.id, index]));
  return all.filter((item, index) => lastIndex.get(item.id) === index);
}

// E-6: страницы истории по `nextCursor` (FR-022).
export function useInvitationHistory() {
  return useInfiniteQuery({
    queryKey: invitationHistoryQueryKey,
    queryFn: ({ pageParam }) => fetchHistory(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
}

// Перезапрос истории: состояние и дату отзыва или создания задаёт сервер (FR-021, FR-025).
export function useRefreshInvitations() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: invitationsQueryKey });
}

// E-8: после ответа — перезапрос истории, и после отказа: приглашение могло стать
// недействующим в другой вкладке (`409`, `404`).
export function useRevokeInvitation() {
  const refresh = useRefreshInvitations();
  return useMutation({
    mutationFn: revokeInvitation,
    onSettled: () => {
      void refresh();
    },
  });
}
