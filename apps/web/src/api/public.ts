import {
  errorEnvelopeSchema,
  sharedWishlistPageSchema,
  type SharedWishlistPage,
} from '@family-wishlist/shared';
import { useInfiniteQuery } from '@tanstack/react-query';

import { ApiError, isAbortError } from './client';
import { publicWishlistQueryKey } from './query-keys';

// G-1 `GET /api/public/wishlist` — гостевой просмотр по ссылке (specs/006-wishlist-access/
// contracts/api.md, G-1, «Гостевой просмотр»; research.md, R-5, R-15, R-17). Токен — только в
// заголовке `Authorization: Bearer <token>`: в пути, query и теле его нет (FR-018). `apiFetch` не
// используется: он отправляет cookie сессии (`credentials: 'include'`), а G-1 — без неё.
// Токен не входит в текст ошибок (S-11): ошибка — `ApiError` по коду конверта F1.

export const PUBLIC_WISHLIST_PATH = '/api/public/wishlist';

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}

export async function fetchPublicWishlist(
  token: string,
  cursor?: string,
): Promise<SharedWishlistPage> {
  const path =
    cursor === undefined
      ? PUBLIC_WISHLIST_PATH
      : `${PUBLIC_WISHLIST_PATH}?${new URLSearchParams({ cursor }).toString()}`;

  let response: Response;
  try {
    response = await fetch(path, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    // Исходная ошибка сети не пробрасывается: её текст задаёт браузер.
    throw new ApiError('UNKNOWN', 0);
  }

  if (!response.ok) {
    const envelope = errorEnvelopeSchema.safeParse(await readJson(response));
    if (!envelope.success) throw new ApiError('UNKNOWN', response.status);
    throw new ApiError(envelope.data.error.code, response.status, envelope.data.error.fields);
  }

  const parsed = sharedWishlistPageSchema.safeParse(await readJson(response));
  if (!parsed.success) throw new ApiError('UNKNOWN', response.status);
  return parsed.data;
}

// G-1 по `nextCursor`. Ключ — без токена; страница удаляет кэш ключа при смене фрагмента (S-12).
// Возврат во вкладку не повторяет запросы: лимит G-1 — 60 в минуту на адрес (R-13, R-17). Повторов
// при ошибке нет. `gcTime: 0` — данные вишлиста не остаются в кэше после ухода со страницы.
export function usePublicWishlist(token: string) {
  return useInfiniteQuery({
    queryKey: publicWishlistQueryKey,
    queryFn: ({ pageParam }) => fetchPublicWishlist(token, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
    refetchOnWindowFocus: false,
    retry: false,
    gcTime: 0,
  });
}
