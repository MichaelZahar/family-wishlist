import { z } from 'zod';

import { wishTitleSchema } from '../wishes/schemas.js';

// Контракт F4: specs/003-wishlists/contracts/api.md, «Типы» и «Схемы `packages/shared`».

// R-9, ✅ Q-31: holiday — с F15 (expand-миграция CHECK).
export const EVENT_TYPES = ['birthday', 'anniversary', 'custom'] as const;
export const eventTypeSchema = z.enum(EVENT_TYPES);
export type EventType = z.infer<typeof eventTypeSchema>;

// D-17: событий в профиле не больше 50 (R-7).
export const EVENT_LIMIT = 50;

// R-8: границы даты; Postgres отклоняет год 0000 ошибкой 22008.
export const EVENT_DATE_MIN = '1900-01-01';
export const EVENT_DATE_MAX = '2100-12-31';

const ISO_DATE_SHAPE = /^\d{4}-\d{2}-\d{2}$/;

// --- Поля EventInput ---

// FR-031, R-9: правила названия желания F2 — обрезка, 1…200, без управляющих символов ASCII.
export const eventTitleSchema = wishTitleSchema;

// R-8: календарная дата YYYY-MM-DD (z.iso.date() проверяет 29 февраля), затем границы.
// Границы — сравнение строк; при ошибке формата не проверяются: одна ошибка на поле.
// Прошедшая дата здесь не отклоняется: правило «сегодня» в UTC−12 — в API.
export const eventDateSchema = z.iso.date().superRefine((date, ctx) => {
  if (!ISO_DATE_SHAPE.test(date)) return;
  if (date < EVENT_DATE_MIN) {
    ctx.addIssue({
      code: 'too_small',
      origin: 'date',
      minimum: Date.parse(EVENT_DATE_MIN),
      inclusive: true,
      input: date,
    });
  } else if (date > EVENT_DATE_MAX) {
    ctx.addIssue({
      code: 'too_big',
      origin: 'date',
      maximum: Date.parse(EVENT_DATE_MAX),
      inclusive: true,
      input: date,
    });
  }
});

// --- Тела запросов ---

// EV-2 · POST /events, EV-4 · PUT /events/:eventId; newEvent в L-2, L-4.
// FR-031: все поля обязательны; yearly сервер из типа не выводит (✅ Q-46). Поля вне схемы отбрасываются.
export const eventInputSchema = z.object({
  type: eventTypeSchema,
  title: eventTitleSchema,
  date: eventDateSchema,
  yearly: z.boolean(),
});
// Входной тип — тело запроса; результат разбора — z.output<typeof eventInputSchema>.
export type EventInput = z.input<typeof eventInputSchema>;

// FR-049, R-9: «ежегодное» по умолчанию в форме.
export function defaultYearly(type: EventType): boolean {
  return type !== 'custom';
}

// --- Ответы ---

// EV-1…EV-4. Без .transform(): сериализатор вызывает encode (F2, R-13).
// Полей familyId, profileId нет.
export const eventSchema = z.object({
  id: z.uuid(),
  type: eventTypeSchema,
  title: z.string().min(1).max(200),
  date: eventDateSchema,
  yearly: z.boolean(),
  createdAt: z.iso.datetime({ precision: 3 }),
});
export type Event = z.infer<typeof eventSchema>;

// EV-1: createdAt по убыванию, при равенстве — id по убыванию (✅ Q-43, R-4).
export const eventsResponseSchema = z.object({
  events: z.array(eventSchema).max(EVENT_LIMIT),
});
export type EventsResponse = z.infer<typeof eventsResponseSchema>;
