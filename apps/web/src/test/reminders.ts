import {
  remindersResponseSchema,
  type Reminder,
  type RemindersResponse,
} from '@family-wishlist/shared';
import { focusManager } from '@tanstack/react-query';
import { act } from '@testing-library/react';

import { jsonResponse, type FetchHandler } from './render';

// F15 · помощники тестов напоминаний (specs/008-event-reminders/contracts/api.md, RM-1;
// RM-2; research.md, R-5, R-9, R-12). Заглушка RM-1 нужна каждому тесту, где рендерится `Layout` или
// `SharedListPage`. Данные вымышленные (C14).

export const REMINDERS_PATH = '/api/reminders';
export const REMINDERS_ROUTE = `GET ${REMINDERS_PATH}`;

// RM-2 — скрытие напоминания.
export function hidePath(eventId: string): string {
  return `${REMINDERS_PATH}/${eventId}/hide`;
}

export function hideRoute(eventId: string): string {
  return `POST ${hidePath(eventId)}`;
}

// Успех RM-2 — `204` без тела.
export function hiddenResponse(): Response {
  return new Response(null, { status: 204 });
}

// `daysLeft` намеренно не выводится из текущей даты: число дней считает сервер (R-3).
export function makeReminder(overrides: Partial<Reminder> = {}): Reminder {
  return {
    eventId: '00000000-0000-4000-8000-000000000f01',
    eventTitle: 'День рождения',
    yearly: true,
    occurrenceDate: '2027-02-28',
    daysLeft: 14,
    ownerDisplayName: 'Галина',
    wishlists: [{ id: '00000000-0000-4000-8000-000000000f11', title: 'Книги' }],
    ...overrides,
  };
}

// `count` напоминаний о разных событиях.
export function makeReminders(count: number): Reminder[] {
  return Array.from({ length: count }, (_, index) => {
    const suffix = String(index + 1).padStart(2, '0');
    return makeReminder({
      eventId: `00000000-0000-4000-8000-0000000001${suffix}`,
      eventTitle: `Событие ${suffix}`,
      wishlists: [
        { id: `00000000-0000-4000-8000-0000000002${suffix}`, title: `Вишлист события ${suffix}` },
      ],
    });
  });
}

// Фикстура проходит схему контракта: иначе тест проверял бы ошибку разбора, а не напоминания.
export function remindersResponse(...reminders: Reminder[]): RemindersResponse {
  return remindersResponseSchema.parse({ reminders });
}

// Без аргументов — напоминаний нет.
export function remindersHandler(...reminders: Reminder[]): FetchHandler {
  return () => jsonResponse(200, remindersResponse(...reminders));
}

// Возврат фокуса на вкладку: TanStack Query перезапрашивает устаревшие данные.
// После теста — `focusManager.setFocused(undefined)`.
export function refocusWindow(): void {
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
}

// Очередь микрозадач, таймеров и эффектов React отработала: перед проверкой «запроса нет».
export async function settle(ms = 20): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}
