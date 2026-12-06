import {
  eventSchema,
  eventsResponseSchema,
  type Event,
  type EventInput,
  type EventsResponse,
} from '@family-wishlist/shared';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import { ApiError, apiFetch } from './client';
import { eventQueryKey, eventsQueryKey, wishlistsQueryKey } from './query-keys';

// События профиля (specs/003-wishlists/contracts/api.md, EV-1…EV-5; research.md, R-19).

// `eventId` уходит как есть: формат проверяет API, ответ — `404`.
function eventPath(eventId: string): string {
  return `/api/events/${encodeURIComponent(eventId)}`;
}

async function fetchEvents(): Promise<EventsResponse> {
  return eventsResponseSchema.parse(await apiFetch<unknown>('/api/events'));
}

async function fetchEvent(eventId: string): Promise<Event> {
  return eventSchema.parse(await apiFetch<unknown>(eventPath(eventId)));
}

async function createEvent(body: EventInput): Promise<Event> {
  return eventSchema.parse(await apiFetch<unknown>('/api/events', { method: 'POST', body }));
}

async function updateEvent({ eventId, input }: { eventId: string; input: EventInput }) {
  return eventSchema.parse(
    await apiFetch<unknown>(eventPath(eventId), { method: 'PUT', body: input }),
  );
}

// EV-5: без тела; ответ `204`.
async function deleteEvent(eventId: string): Promise<void> {
  await apiFetch<undefined>(eventPath(eventId), { method: 'DELETE' });
}

// После EV-2, EV-4, EV-5 устарели список событий и вишлисты: вишлисты показывают событие (R-19).
// Без ожидания перезапроса: открытая форма не держит переход на список.
function invalidateEventViews(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: eventsQueryKey, exact: true });
  void queryClient.invalidateQueries({ queryKey: wishlistsQueryKey });
}

// EV-1: события актора, новые первыми.
export function useEvents() {
  return useQuery({ queryKey: eventsQueryKey, queryFn: fetchEvents });
}

// EV-3: одно событие.
export function useEvent(eventId: string) {
  return useQuery({ queryKey: eventQueryKey(eventId), queryFn: () => fetchEvent(eventId) });
}

// EV-2.
export function useCreateEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createEvent,
    onSuccess: (event) => {
      queryClient.setQueryData(eventQueryKey(event.id), event);
      invalidateEventViews(queryClient);
    },
  });
}

// EV-4.
export function useUpdateEvent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: updateEvent,
    onSuccess: (event, { eventId }) => {
      queryClient.setQueryData(eventQueryKey(eventId), event);
      invalidateEventViews(queryClient);
    },
  });
}

export function isEventNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.code === 'NOT_FOUND';
}

// EV-5: у вишлистов события `event` становится `null` (✅ Q-34). `404` — событие уже удалено
// в другой вкладке: кэш так же устарел.
export function useDeleteEvent() {
  const queryClient = useQueryClient();
  function forget(eventId: string) {
    queryClient.removeQueries({ queryKey: eventQueryKey(eventId), exact: true });
    invalidateEventViews(queryClient);
  }
  return useMutation({
    mutationFn: deleteEvent,
    onSuccess: (_data, eventId) => {
      forget(eventId);
    },
    onError: (error, eventId) => {
      if (isEventNotFound(error)) forget(eventId);
    },
  });
}
