import { meSchema, type Me } from '@family-wishlist/shared';
import { useQuery } from '@tanstack/react-query';

import { ApiError, apiFetch } from '../api/client';

export const meQueryKey = ['me'] as const;

// E-2 `GET /api/me`. `null` — сессии нет (`401 UNAUTHENTICATED`); прочие ошибки — ошибка запроса.
async function fetchMe(): Promise<Me | null> {
  try {
    return meSchema.parse(await apiFetch<unknown>('/api/me'));
  } catch (error) {
    if (error instanceof ApiError && error.code === 'UNAUTHENTICATED') return null;
    throw error;
  }
}

export function useMe() {
  return useQuery({ queryKey: meQueryKey, queryFn: fetchMe });
}
