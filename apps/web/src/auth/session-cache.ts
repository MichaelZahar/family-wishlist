import type { QueryClient } from '@tanstack/react-query';

import { meQueryKey } from './use-me';

// Смена сессии в той же вкладке (вход, регистрация, принятие приглашения): кэш всех запросов,
// кроме `me`, удаляется, а не помечается устаревшим — данные прежней сессии новый участник
// не видит даже до ответа нового запроса (FR-031, N-SEC-02).
export function removePreviousSessionCache(queryClient: QueryClient): void {
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== meQueryKey[0] });
}
