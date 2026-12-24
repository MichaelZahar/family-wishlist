import {
  remindersResponseSchema,
  type HideReminderInput,
  type Reminder,
} from '@family-wishlist/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { localToday } from '../components/event-date';
import { apiFetch, isNotFoundError } from './client';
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

// Показанное напоминание, которое скрывает пользователь.
export type HideReminderTarget = Pick<Reminder, 'eventId' | 'occurrenceDate'>;

// RM-2: без тела ответа, `204`.
async function hideReminder({
  eventId,
  ...input
}: HideReminderInput & Pick<Reminder, 'eventId'>): Promise<void> {
  await apiFetch<undefined>(`/api/reminders/${encodeURIComponent(eventId)}/hide`, {
    method: 'POST',
    body: input,
  });
}

// Скрытие (R-5, R-9). `today` — дата показанного списка в момент нажатия, не текущая.
export function useHideReminder() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: remindersQueryKey });

  const mutation = useMutation({
    mutationFn: hideReminder,
    onSuccess: async (_data, { eventId, occurrenceDate }) => {
      // Ответ RM-1, начатый до скрытия, вернул бы строку.
      await queryClient.cancelQueries({ queryKey: remindersQueryKey });
      queryClient.setQueryData<RemindersData>(
        remindersQueryKey,
        (data) =>
          data && {
            ...data,
            reminders: data.reminders.filter(
              (reminder) =>
                reminder.eventId !== eventId || reminder.occurrenceDate !== occurrenceDate,
            ),
          },
      );
      void refresh();
    },
    // `404` — показанного напоминания уже нет: мутация ждёт обновлённый список.
    onError: async (error) => {
      if (isNotFoundError(error)) await refresh();
    },
  });

  const { mutate } = mutation;
  return {
    ...mutation,
    mutate: (
      { eventId, occurrenceDate }: HideReminderTarget,
      options?: Parameters<typeof mutate>[1],
    ) => {
      const shown = queryClient.getQueryData<RemindersData>(remindersQueryKey);
      mutate({ eventId, occurrenceDate, today: shown?.today ?? localToday() }, options);
    },
  };
}
