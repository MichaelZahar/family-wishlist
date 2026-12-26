import {
  familiesResponseSchema,
  type Family,
  type FamilyCreateInput,
  type FamilyJoinInput,
  type FamilyOpenInput,
  type Me,
  meSchema,
} from '@family-wishlist/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { notifySessionChanged } from '../auth/session-channel';
import { meQueryKey } from '../auth/use-me';
import { apiFetch } from './client';
import { familiesQueryKey } from './query-keys';

// Семьи аккаунта (specs/015-multiple-families/contracts/api.md, FM-1…FM-4).

// FM-1. Без сессии запрос не уходит.
export function useFamilies({ enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: familiesQueryKey,
    enabled,
    queryFn: async (): Promise<Family[]> =>
      familiesResponseSchema.parse(await apiFetch<unknown>('/api/families')).families,
  });
}

// FM-2…FM-4 открывают другую семью. Новый `me` пересоздаёт страницы, данные прежней семьи
// удаляет `RequireAuth` до их показа (FR-003); соседние вкладки обновляются по сигналу (F6 R-13).
function useEnterFamily<Input>(request: (input: Input) => Promise<unknown>) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (input: Input): Promise<Me> => {
      const body = await request(input);
      // Семья уже сменилась, даже если тело ответа не пройдёт контракт.
      notifySessionChanged();
      return meSchema.parse(body);
    },
    onSuccess: async (me) => {
      // Запрос `me`, начатый до смены семьи, вернул бы в кэш прежнюю.
      await queryClient.cancelQueries({ queryKey: meQueryKey });
      queryClient.setQueryData(meQueryKey, me);
    },
    // Из семьи могли удалить, а при сбое ответа новая семья уже могла появиться.
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: familiesQueryKey });
    },
  });
}

export function useOpenFamily() {
  return useEnterFamily((body: FamilyOpenInput) =>
    apiFetch<unknown>('/api/families/open', { method: 'PUT', body }),
  );
}

export function useCreateFamily() {
  return useEnterFamily((body: FamilyCreateInput) =>
    apiFetch<unknown>('/api/families', { method: 'POST', body }),
  );
}

export function useJoinFamily() {
  return useEnterFamily((body: FamilyJoinInput) =>
    apiFetch<unknown>('/api/families/join', { method: 'POST', body }),
  );
}
