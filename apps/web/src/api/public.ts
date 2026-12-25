import {
  errorEnvelopeSchema,
  reservationViewSchema,
  reservedWishesResponseSchema,
  sharedWishlistPageSchema,
  type CreateGuestReservationInput,
  type ReservationView,
  type ReservedWishesResponse,
  type SharedWishlistPage,
} from '@family-wishlist/shared';
import {
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';

import {
  confirmGuestReservation,
  forgetGuestReservation,
  forgetGuestReservationByToken,
  forgetMissingGuestReservation,
  listGuestReservations,
  readGuestReservation,
  startGuestReservation,
  type GuestReservationRecord,
} from '../guest/reservation-store';
import { ApiError, isAbortError, isAlreadyReservedError, isNotFoundError } from './client';
import {
  guestReservationLinkQueryKey,
  guestReservationQueryKey,
  publicWishlistQueryKey,
  reservedWishesQueryKey,
} from './query-keys';
import type { CancelReservationResult } from './reservations';

// G-1 `GET /api/public/wishlist` — гостевой просмотр по ссылке (specs/006-wishlist-access/
// contracts/api.md, G-1, «Гостевой просмотр»; research.md, R-5, R-15, R-17). Токен — только в
// заголовке `Authorization: Bearer <token>`: в пути, query и теле его нет (FR-018). `apiFetch` не
// используется: он отправляет cookie сессии (`credentials: 'include'`), а G-1 — без неё.
// Токен не входит в текст ошибок (S-11): ошибка — `ApiError` по коду конверта F1.
// Так же отправляются гостевые брони G-2…G-5 (specs/010-reservations/contracts/api.md; FR-028,
// FR-031).

export const PUBLIC_WISHLIST_PATH = '/api/public/wishlist';

async function readJson(response: Response): Promise<unknown> {
  try {
    return (await response.json()) as unknown;
  } catch {
    return undefined;
  }
}

async function publicFetch(
  path: string,
  token: string,
  { method = 'GET', body }: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown } = {},
): Promise<Response> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  const request: RequestInit = { method, headers, credentials: 'omit', cache: 'no-store' };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    request.body = JSON.stringify(body);
  }

  let response: Response;
  try {
    response = await fetch(path, request);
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
  return response;
}

interface ResponseSchema<T> {
  safeParse: (value: unknown) => { success: true; data: T } | { success: false };
}

async function publicGet<T>(path: string, token: string, schema: ResponseSchema<T>): Promise<T> {
  const response = await publicFetch(path, token);
  const parsed = schema.safeParse(await readJson(response));
  if (!parsed.success) throw new ApiError('UNKNOWN', response.status);
  return parsed.data;
}

export async function fetchPublicWishlist(
  token: string,
  cursor?: string,
): Promise<SharedWishlistPage> {
  const path =
    cursor === undefined
      ? PUBLIC_WISHLIST_PATH
      : `${PUBLIC_WISHLIST_PATH}?${new URLSearchParams({ cursor }).toString()}`;
  return publicGet(path, token, sharedWishlistPageSchema);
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

// G-2: занятые желания вишлиста по токену ссылки.
export async function fetchReservedWishes(linkToken: string): Promise<ReservedWishesResponse> {
  return publicGet('/api/public/wishlist/reserved', linkToken, reservedWishesResponseSchema);
}

// G-3: токен ссылки — в заголовке, токен брони — в теле.
export async function createGuestReservation(
  linkToken: string,
  { wishId, guestName, reservationToken }: CreateGuestReservationInput,
): Promise<void> {
  await publicFetch('/api/public/reservations', linkToken, {
    method: 'POST',
    body: { wishId, guestName, reservationToken },
  });
}

// G-4: одна бронь по её токену.
export async function fetchGuestReservation(reservationToken: string): Promise<ReservationView> {
  return publicGet('/api/public/reservation', reservationToken, reservationViewSchema);
}

// G-5: отмена брони по её токену.
export async function deleteGuestReservation(reservationToken: string): Promise<void> {
  await publicFetch('/api/public/reservation', reservationToken, { method: 'DELETE' });
}

// G-1…G-5 делят 60 запросов в минуту на адрес: G-2 и G-4 — только по действию или при открытии,
// без повторов при ошибке, по фокусу и при восстановлении сети (R-12). Загруженный ответ второй
// наблюдатель того же ключа не перезапрашивает.
const guestQueryDefaults = {
  staleTime: Infinity,
  refetchOnWindowFocus: false,
  refetchOnReconnect: false,
  retry: false,
  gcTime: 0,
} as const;

// `enabled` — только после «Показать занятые» (FR-023).
export function useReservedWishes(linkToken: string, enabled: boolean) {
  return useQuery({
    ...guestQueryDefaults,
    queryKey: reservedWishesQueryKey,
    queryFn: () => fetchReservedWishes(linkToken),
    enabled,
  });
}

// G-4 обновляет запись браузера (R-12): `200` — подтверждена, `404` — удаляется.
async function checkGuestReservation(wishId: string, token: string): Promise<ReservationView> {
  try {
    const view = await fetchGuestReservation(token);
    confirmGuestReservation(wishId, token);
    return view;
  } catch (error) {
    if (isNotFoundError(error)) forgetMissingGuestReservation(wishId, token);
    throw error;
  }
}

function guestReservationQuery(wishId: string, reservationToken: string) {
  return queryOptions({
    ...guestQueryDefaults,
    queryKey: guestReservationQueryKey(wishId),
    queryFn: () => checkGuestReservation(wishId, reservationToken),
  });
}

export function useGuestReservation(wishId: string, reservationToken: string, enabled: boolean) {
  return useQuery({ ...guestReservationQuery(wishId, reservationToken), enabled });
}

// Брони блока «Мои брони в этом браузере»: результаты — в порядке записей.
export function useGuestReservations(
  records: readonly (Pick<GuestReservationRecord, 'token'> & { wishId: string })[],
) {
  return useQueries({
    queries: records.map(({ wishId, token }) => guestReservationQuery(wishId, token)),
  });
}

// Личная ссылка желания не знает: запись этого браузера ищется по токену (R-12).
async function checkGuestReservationLink(token: string): Promise<ReservationView> {
  const record = listGuestReservations().find((item) => item.token === token);
  return record ? checkGuestReservation(record.wishId, token) : fetchGuestReservation(token);
}

// G-4 личной ссылки `/s/reservation`.
export function useGuestReservationLink(reservationToken: string, enabled: boolean) {
  return useQuery({
    ...guestQueryDefaults,
    queryKey: guestReservationLinkQueryKey,
    queryFn: () => checkGuestReservationLink(reservationToken),
    enabled,
  });
}

// `reset` и `gcTime: 0` — имя гостя и токен брони не остаются в кэше мутаций (R-14).
function useGuestMutation<TInput, TResult>(mutationFn: (input: TInput) => Promise<TResult>) {
  const { mutateAsync, reset, isPending } = useMutation({ mutationFn, gcTime: 0 });

  async function run(input: TInput): Promise<TResult> {
    try {
      return await mutateAsync(input);
    } finally {
      reset();
    }
  }

  return { run, isPending };
}

interface GuestReserveInput {
  wishId: string;
  guestName: string;
  // Бронь этого браузера уже есть: ответ G-4. Она могла стать подаренной (F9).
  onExisting?: ((view: ReservationView) => void) | undefined;
}

// Порядок отправки R-12. Подтверждённая запись — сначала G-4: у вкладки с устаревшим экраном новый
// токен дал бы `409` на собственную бронь. Цикл: другая вкладка могла за время G-4 подтвердить
// новую бронь.
async function reserveAsGuest(
  queryClient: QueryClient,
  linkToken: string,
  { wishId, guestName, onExisting }: GuestReserveInput,
): Promise<void> {
  let record = readGuestReservation(wishId);
  while (record?.confirmed) {
    try {
      const view = await checkGuestReservation(wishId, record.token);
      onExisting?.(view);
      return;
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
    }
    record = readGuestReservation(wishId);
  }

  const { token } = startGuestReservation(wishId);
  // Ответ G-4 прежнего токена новой брони не соответствует.
  const dropCachedView = () => {
    queryClient.removeQueries({ queryKey: guestReservationQueryKey(wishId), exact: true });
  };
  try {
    await createGuestReservation(linkToken, { wishId, guestName, reservationToken: token });
  } catch (error) {
    // Прочие отказы запись не удаляют: бронь могла быть создана.
    if (isAlreadyReservedError(error)) {
      forgetGuestReservation(wishId, token);
      dropCachedView();
    }
    throw error;
  }
  confirmGuestReservation(wishId, token);
  dropCachedView();
}

// G-3 вместе с записью браузера.
export function useReserveAsGuest(linkToken: string) {
  const queryClient = useQueryClient();
  const { run, isPending } = useGuestMutation((input: GuestReserveInput) =>
    reserveAsGuest(queryClient, linkToken, input),
  );
  return { reserve: run, isPending };
}

// `404` — брони уже нет: не ошибка, но и не отмена. Запись браузера удаляется в обоих случаях;
// показанные занятые перечитываются до завершения («Итог действия и фокус»). Ответ G-4 удаляет
// вызвавший вместе со своим состоянием: иначе смонтированный наблюдатель запросил бы его снова.
async function cancelAsGuest(
  queryClient: QueryClient,
  reservationToken: string,
): Promise<CancelReservationResult> {
  let result: CancelReservationResult = 'cancelled';
  try {
    await deleteGuestReservation(reservationToken);
  } catch (error) {
    if (!isNotFoundError(error)) throw error;
    result = 'gone';
  }
  forgetGuestReservationByToken(reservationToken);
  await queryClient.invalidateQueries({ queryKey: reservedWishesQueryKey });
  return result;
}

// G-5 вместе с записью браузера.
export function useCancelAsGuest() {
  const queryClient = useQueryClient();
  const { run, isPending } = useGuestMutation((reservationToken: string) =>
    cancelAsGuest(queryClient, reservationToken),
  );
  return { cancel: run, isPending };
}
