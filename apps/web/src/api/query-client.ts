import type { Me } from '@family-wishlist/shared';
import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query';

import { removePreviousSessionCache } from '../auth/session-cache';
import { meQueryKey } from '../auth/use-me';
import { ApiError } from './client';

// Глобальный `401` (specs/005-admin-panel/research.md, R-11; FR-012): отказ `UNAUTHENTICATED`
// любого запроса или мутации значит, что сессии больше нет (участник удалён, сессия истекла).
// Кэш прежней сессии удаляется, `me` = null — `RequireAuth` ведёт на `/login`.
// E-2 (`fetchMe`) сам превращает `401` в `null` и сюда не попадает. Обработчик срабатывает, только
// пока в кэше есть сессия (`me` — объект): повторный `401` после `me` = null ничего не удаляет,
// и удалённый запрос с живым наблюдателем не уходит в цикл перезапросов. Страница вне
// `RequireAuth` (тесты страниц) без `me` в кэше показывает `errors.unauthenticated` сама.
function isUnauthenticated(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'UNAUTHENTICATED';
}

export function createQueryClient(): QueryClient {
  const onError = (error: unknown) => {
    if (!isUnauthenticated(error)) return;
    if (!queryClient.getQueryData<Me | null>(meQueryKey)) return;
    queryClient.setQueryData(meQueryKey, null);
    removePreviousSessionCache(queryClient);
    // I-2 (ревью безопасности T035): переменные и ошибки мутаций прежней сессии — тоже её данные.
    queryClient.getMutationCache().clear();
  };
  const queryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: { retry: false },
    },
  });
  return queryClient;
}
