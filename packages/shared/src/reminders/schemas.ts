import { z } from 'zod';

import { displayNameValueSchema } from '../auth/schemas.js';
import { eventDateSchema, eventSchema } from '../events/schemas.js';
import { wishlistSchema } from '../wishlists/schemas.js';

// Контракт F15: specs/008-event-reminders/contracts/api.md, «Типы» и «Схемы `packages/shared`».
// Схемы ответа — без преобразований: сериализатор вызывает encode и отбрасывает поля вне схемы
// (F2 R-13). Данных о бронях, других получателях, ссылке и управляющем нет (C13, FR-028…FR-031).

// --- Запросы ---

// RM-1 · GET /reminders: дата устройства обязательна (R-4).
export const remindersQuerySchema = z.object({
  today: eventDateSchema,
});
export type RemindersQuery = z.infer<typeof remindersQuerySchema>;

// RM-2 · POST /reminders/:eventId/hide: today — дата, с которой получен показанный список;
// occurrenceDate — из показанного напоминания.
export const hideReminderInputSchema = z.object({
  today: eventDateSchema,
  occurrenceDate: eventDateSchema,
});
export type HideReminderInput = z.infer<typeof hideReminderInputSchema>;

// --- Ответ ---

// occurrenceDate — без границ: наступление после 2100-12-31 не ломает сериализацию.
// daysLeft: 0 — сегодня (FR-013). wishlists — открытые последними первыми (FR-012).
export const reminderSchema = z.object({
  eventId: z.uuid(),
  eventTitle: eventSchema.shape.title,
  yearly: eventSchema.shape.yearly,
  occurrenceDate: z.iso.date(),
  daysLeft: z.number().int().min(0).max(14),
  ownerDisplayName: displayNameValueSchema,
  wishlists: z.array(wishlistSchema.pick({ id: true, title: true })).min(1),
});
export type Reminder = z.infer<typeof reminderSchema>;
export type ReminderWishlist = Reminder['wishlists'][number];

// RM-1: порядок — occurrenceDate, затем eventId по возрастанию; страниц нет (R-7).
export const remindersResponseSchema = z.object({
  reminders: z.array(reminderSchema),
});
export type RemindersResponse = z.infer<typeof remindersResponseSchema>;
