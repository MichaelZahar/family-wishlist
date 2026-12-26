import {
  eventSchema,
  eventsResponseSchema,
  type Event,
  type EventInput,
  type EventsResponse,
} from '@family-wishlist/shared';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { isNotFoundError, isWishlistArchivedError } from './client';
import { useProfileApi, type ProfileRequest } from './profile-api';
import { eventQueryKey, eventsQueryKey, wishlistsQueryKey } from './query-keys';

// События профиля (specs/003-wishlists/contracts/api.md, EV-1…EV-5; research.md, R-19).
// F8: запросы и ключи кэша — выбранного профиля (specs/007-child-profiles/research.md, R-11).

// `eventId` уходит как есть: формат проверяет API, ответ — `404`.
function eventPath(eventId: string): string {
  return `/api/events/${encodeURIComponent(eventId)}`;
}

async function fetchEvents(request: ProfileRequest): Promise<EventsResponse> {
  return eventsResponseSchema.parse(await request<unknown>('/api/events'));
}

async function fetchEvent(request: ProfileRequest, eventId: string): Promise<Event> {
  return eventSchema.parse(await request<unknown>(eventPath(eventId)));
}

async function createEvent(request: ProfileRequest, body: EventInput): Promise<Event> {
  return eventSchema.parse(await request<unknown>('/api/events', { method: 'POST', body }));
}

async function updateEvent(
  request: ProfileRequest,
  { eventId, input }: { eventId: string; input: EventInput },
): Promise<Event> {
  return eventSchema.parse(
    await request<unknown>(eventPath(eventId), { method: 'PUT', body: input }),
  );
}

// EV-5: без тела; ответ `204`.
async function deleteEvent(request: ProfileRequest, eventId: string): Promise<void> {
  await request<undefined>(eventPath(eventId), { method: 'DELETE' });
}

// После EV-2, EV-4, EV-5 устарели список событий и вишлисты: вишлисты показывают событие (R-19).
// Без ожидания перезапроса: открытая форма не держит переход на список.
function invalidateEventViews(queryClient: QueryClient, profileId: string | undefined) {
  void queryClient.invalidateQueries({ queryKey: eventsQueryKey(profileId), exact: true });
  void queryClient.invalidateQueries({ queryKey: wishlistsQueryKey(profileId) });
}

// EV-1: события актора, новые первыми.
export function useEvents() {
  const { profileId, request } = useProfileApi();
  return useQuery({ queryKey: eventsQueryKey(profileId), queryFn: () => fetchEvents(request) });
}

// EV-3: одно событие.
export function useEvent(eventId: string) {
  const { profileId, request } = useProfileApi();
  return useQuery({
    queryKey: eventQueryKey(profileId, eventId),
    queryFn: () => fetchEvent(request, eventId),
  });
}

// EV-2.
export function useCreateEvent() {
  const queryClient = useQueryClient();
  const { profileId, request } = useProfileApi();
  return useMutation({
    mutationFn: (body: EventInput) => createEvent(request, body),
    onSuccess: (event) => {
      queryClient.setQueryData(eventQueryKey(profileId, event.id), event);
      invalidateEventViews(queryClient, profileId);
    },
  });
}

// EV-4. `WISHLIST_ARCHIVED` — вишлист события ушёл в архив: вишлисты перечитываются (F9, R-14).
export function useUpdateEvent() {
  const queryClient = useQueryClient();
  const { profileId, request } = useProfileApi();
  return useMutation({
    mutationFn: (variables: { eventId: string; input: EventInput }) =>
      updateEvent(request, variables),
    onSuccess: (event, { eventId }) => {
      queryClient.setQueryData(eventQueryKey(profileId, eventId), event);
      invalidateEventViews(queryClient, profileId);
    },
    onError: async (error) => {
      if (isWishlistArchivedError(error)) {
        await queryClient.invalidateQueries({ queryKey: wishlistsQueryKey(profileId) });
      }
    },
  });
}

// EV-5: у вишлистов события `event` становится `null` (✅ Q-34). `404` — событие уже удалено
// в другой вкладке: кэш так же устарел.
export function useDeleteEvent() {
  const queryClient = useQueryClient();
  const { profileId, request } = useProfileApi();
  function forget(eventId: string) {
    queryClient.removeQueries({ queryKey: eventQueryKey(profileId, eventId), exact: true });
    invalidateEventViews(queryClient, profileId);
  }
  return useMutation({
    mutationFn: (eventId: string) => deleteEvent(request, eventId),
    onSuccess: (_data, eventId) => {
      forget(eventId);
    },
    onError: (error, eventId) => {
      if (isNotFoundError(error)) forget(eventId);
    },
  });
}
