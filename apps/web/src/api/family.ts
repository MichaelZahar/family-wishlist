import {
  familySchema,
  memberSchema,
  membersResponseSchema,
  type Family,
  type FamilyRenameInput,
  type Me,
  type Member,
  type MembersResponse,
  type RoleInput,
} from '@family-wishlist/shared';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { meQueryKey } from '../auth/use-me';
import { ApiError, apiFetch } from './client';
import { invalidateFeedCount } from './feed';
import { familiesQueryKey, familyMembersQueryKey, remindersQueryKey } from './query-keys';

// Действия admin над участником (specs/005-admin-panel/contracts/api.md, E-11, E-12,
// «Страницы web»; research.md, R-11).

// E-4: участники семьи. Общий кэш страницы семьи, выбора управляющего F8 (CH-2) и блока «Доступ» F5.
async function fetchMembers(): Promise<MembersResponse> {
  return membersResponseSchema.parse(await apiFetch<unknown>('/api/family/members'));
}

export function useFamilyMembers() {
  return useQuery({ queryKey: familyMembersQueryKey, queryFn: fetchMembers });
}

// `profileId` уходит как есть: формат проверяет API, ответ — `404`.
function memberPath(profileId: string): string {
  return `/api/family/members/${encodeURIComponent(profileId)}`;
}

export interface ChangeRoleVariables extends RoleInput {
  profileId: string;
}

// E-11: тело — только `RoleInput`.
async function changeRole({ profileId, role }: ChangeRoleVariables): Promise<Member> {
  const body: RoleInput = { role };
  return memberSchema.parse(
    await apiFetch<unknown>(`${memberPath(profileId)}/role`, { method: 'PUT', body }),
  );
}

// E-12: без тела; ответ `204`.
async function removeMember(profileId: string): Promise<void> {
  await apiFetch<undefined>(memberPath(profileId), { method: 'DELETE' });
}

export function isSelf(queryClient: QueryClient, profileId: string): boolean {
  return queryClient.getQueryData<Me | null>(meQueryKey)?.profile.id === profileId;
}

// Отказ действия: `404` (участник уже удалён) и `409 LAST_ADMIN` — состав семьи устарел,
// перезапрос E-4; `403 FORBIDDEN` (актор снят с роли) — устарели и роль актора, и состав:
// перезапрос E-2 и E-4, действия admin скрываются без перезагрузки.
function refreshAfterError(queryClient: QueryClient, error: unknown): void {
  if (!(error instanceof ApiError)) return;
  if (error.code === 'FORBIDDEN') {
    void queryClient.invalidateQueries({ queryKey: meQueryKey });
    void queryClient.invalidateQueries({ queryKey: familyMembersQueryKey });
  } else if (error.code === 'NOT_FOUND' || error.code === 'LAST_ADMIN') {
    void queryClient.invalidateQueries({ queryKey: familyMembersQueryKey });
  }
}

// E-11: после `200` — перезапрос E-4; своей роли — также E-2 (FR-004).
export function useChangeRole() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: changeRole,
    onSuccess: (_member, { profileId }) => {
      if (isSelf(queryClient, profileId)) {
        void queryClient.invalidateQueries({ queryKey: meQueryKey });
      }
      void queryClient.invalidateQueries({ queryKey: familyMembersQueryKey });
    },
    onError: (error) => {
      refreshAfterError(queryClient, error);
    },
  });
}

// E-13: тело — ровно `FamilyRenameInput` после обрезки; проверку схемой делает вызывающий.
async function renameFamily(body: FamilyRenameInput): Promise<Family> {
  return familySchema.parse(await apiFetch<unknown>('/api/family', { method: 'PATCH', body }));
}

// E-13: после `200` — перезапрос E-2, новое название из `Me.family.name` (FR-030). `403` —
// актор снят с роли: перезапрос E-2 скрывает форму.
export function useRenameFamily() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: renameFamily,
    onSuccess: () => {
      // F12: название — и в переключателе семей.
      void queryClient.invalidateQueries({ queryKey: familiesQueryKey });
      void queryClient.invalidateQueries({ queryKey: meQueryKey });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'FORBIDDEN') {
        void queryClient.invalidateQueries({ queryKey: meQueryKey });
      }
    },
  });
}

// E-12: после `204` — перезапрос E-4, RM-1 (F15, R-9) и FD-2 (F14, R-14). Удаление себя завершает
// сессию (AC-9): кэш очищает вызывающий (`endSession`), перезапрос с недействительной cookie не нужен.
export function useRemoveMember() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: removeMember,
    onSuccess: (_data, profileId) => {
      if (isSelf(queryClient, profileId)) return;
      void queryClient.invalidateQueries({ queryKey: familyMembersQueryKey });
      void queryClient.invalidateQueries({ queryKey: remindersQueryKey });
      void invalidateFeedCount(queryClient);
    },
    onError: (error) => {
      refreshAfterError(queryClient, error);
    },
  });
}
