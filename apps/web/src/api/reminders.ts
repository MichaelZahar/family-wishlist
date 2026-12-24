import { remindersResponseSchema, type Reminder } from '@family-wishlist/shared';
import { useQuery } from '@tanstack/react-query';

import { localToday } from '../components/event-date';
import { apiFetch } from './client';
import { remindersQueryKey } from './query-keys';

// Напоминания вошедшего взрослого (specs/008-event-reminders/contracts/api.md, RM-1; research.md,
// R-9). `today` — дата устройства в момент запроса; хранится вместе с ответом, который по ней
// получен.
export interface RemindersData {
  today: string;
  reminders: Reminder[];
}

async function fetchReminders(): Promise<RemindersData> {
  const today = localToday();
  const { reminders } = remindersResponseSchema.parse(
    await apiFetch<unknown>(`/api/reminders?${new URLSearchParams({ today }).toString()}`),
  );
  return { today, reminders };
}

export function useReminders({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({ queryKey: remindersQueryKey, queryFn: fetchReminders, enabled });
}
