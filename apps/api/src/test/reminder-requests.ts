import type { HideReminderInput, Reminder, RemindersResponse } from '@family-wishlist/shared';
import { asc } from 'drizzle-orm';
import { expect } from 'vitest';

import { hiddenReminder } from '../db/schema/index.js';
import type { TestApp } from './app.js';
import {
  createEvent,
  createWishlist,
  shareWishlist,
  type TestEvent,
  type TestFamily,
  type TestHiddenReminder,
  type TestUser,
  type TestWishlist,
} from './factories.js';
import { get, send, type SendOptions } from './family-requests.js';
import type { TestResponse } from './http.js';

// Запросы и данные тестов скрытия напоминания F15 (specs/008-event-reminders/contracts/api.md,
// RM-1, RM-2). Данные вымышленные (C14).

// RM-2 `POST /api/reminders/:eventId/hide`; `eventId` — уже сегмент URL. Без `options.ip` запрос
// идёт с нового адреса.
export function hide(
  ctx: TestApp,
  eventId: string,
  payload: unknown,
  options: SendOptions = {},
): Promise<TestResponse> {
  return send(ctx, 'POST', `/api/reminders/${eventId}/hide`, payload, options);
}

// Тело RM-2.
export function shown(today: string, occurrenceDate: string): HideReminderInput {
  return { today, occurrenceDate };
}

// RM-1; ответ, отличный от 200, — падение теста.
export async function remindersAt(
  ctx: TestApp,
  cookie: string,
  today: string,
): Promise<Reminder[]> {
  const response = await get(ctx, `/api/reminders?today=${today}`, cookie);
  expect(response.statusCode).toBe(200);

  return response.json<RemindersResponse>().reminders;
}

// Скрытия в БД: событие, наступление, получатель, срок — ключ D-26 — и семья.
export async function hiddenKeys(
  ctx: TestApp,
): Promise<
  Pick<
    TestHiddenReminder,
    'eventId' | 'occurrenceDate' | 'recipientProfileId' | 'offsetDays' | 'familyId'
  >[]
> {
  return ctx.db
    .select({
      eventId: hiddenReminder.eventId,
      occurrenceDate: hiddenReminder.occurrenceDate,
      recipientProfileId: hiddenReminder.recipientProfileId,
      offsetDays: hiddenReminder.offsetDays,
      familyId: hiddenReminder.familyId,
    })
    .from(hiddenReminder)
    .orderBy(
      asc(hiddenReminder.occurrenceDate),
      asc(hiddenReminder.offsetDays),
      asc(hiddenReminder.recipientProfileId),
    );
}

export type OpenedEvent = { event: TestEvent; list: TestWishlist };

// Событие профиля с привязанным вишлистом, открытым `recipients`; по умолчанию — разовое.
export async function createOpenedEvent(
  ctx: TestApp,
  opts: {
    family: TestFamily;
    ownerProfileId: string;
    recipients: Pick<TestUser, 'profileId'>[];
    date: string;
    yearly?: boolean;
    title?: string;
  },
): Promise<OpenedEvent> {
  const { family, ownerProfileId, recipients, date, yearly = false, title = 'Новоселье' } = opts;
  const event = await createEvent(ctx, {
    family,
    profileId: ownerProfileId,
    type: 'custom',
    title,
    date,
    yearly,
  });
  const list = await createWishlist(ctx, {
    family,
    profileId: ownerProfileId,
    eventId: event.id,
    title: `Вишлист: ${title}`,
  });
  for (const { profileId } of recipients) {
    await shareWishlist(ctx, { family, wishlistId: list.id, profileId });
  }

  return { event, list };
}
