import {
  EVENT_TYPES,
  defaultYearly,
  eventInputSchema,
  type Event,
  type EventInput,
  type EventType,
} from '@family-wishlist/shared';

import { fieldErrorKey, type FieldErrorKey } from '../i18n/error-message';
import { isPastOneTime } from './event-date';

// Значения, проверка и ошибки полей события для `EventFields` (specs/003-wishlists/contracts/api.md,
// «Страницы web», «Ошибки полей формы»; FR-031, FR-032, FR-049).

export const EVENT_FIELDS = ['type', 'title', 'date', 'yearly'] as const;
export type EventField = (typeof EVENT_FIELDS)[number];

export interface EventValues {
  type: EventType;
  title: string;
  date: string;
  yearly: boolean;
  // Признак изменён вручную: смена типа его больше не меняет (FR-049).
  yearlyTouched: boolean;
}

export type EventFieldErrorKey =
  | FieldErrorKey
  | 'events.form.errors.titleRequired'
  | 'events.form.errors.datePast'
  | 'events.form.errors.dateInvalid';
export type EventFieldErrors = Partial<Record<EventField, EventFieldErrorKey>>;

const DEFAULT_TYPE: EventType = EVENT_TYPES[0];

// Значения новой формы или изменяемого события; признак события — как задан, а не по типу.
export function eventValues(initial?: Event): EventValues {
  if (!initial) {
    return {
      type: DEFAULT_TYPE,
      title: '',
      date: '',
      yearly: defaultYearly(DEFAULT_TYPE),
      yearlyTouched: false,
    };
  }
  return {
    type: initial.type,
    title: initial.title,
    date: initial.date,
    yearly: initial.yearly,
    yearlyTouched: true,
  };
}

// Таблица «Ошибки полей формы», строки событий; прочее — `fieldErrorKey` F1.
export function eventFieldErrorKey(field: EventField, code: string): EventFieldErrorKey {
  if (field === 'title' && code === 'too_small') return 'events.form.errors.titleRequired';
  if (field === 'date') {
    if (code === 'custom') return 'events.form.errors.datePast';
    if (code === 'invalid_format' || code === 'too_small' || code === 'too_big') {
      return 'events.form.errors.dateInvalid';
    }
  }
  return fieldErrorKey(code);
}

export function isEventField(value: unknown): value is EventField {
  return EVENT_FIELDS.some((field) => field === value);
}

// Первая ошибка каждого поля; `path` — имя поля события.
export function collectEventErrors(
  issues: readonly { path: unknown; code: string }[],
): EventFieldErrors {
  const errors: EventFieldErrors = {};
  for (const { path, code } of issues) {
    if (isEventField(path) && !errors[path]) errors[path] = eventFieldErrorKey(path, code);
  }
  return errors;
}

export type EventCheck = { input: EventInput; errors?: undefined } | { errors: EventFieldErrors };

// Проверка до запроса: схема контракта и разовая дата раньше сегодняшней (FR-032).
// `keepDate` — дата, которая не проверяется на прошедшую: неизменённая дата разового события
// при изменении (Edge Cases; R-8).
export function checkEvent(values: EventValues, keepDate?: string): EventCheck {
  const raw = {
    type: values.type,
    title: values.title.trim(),
    date: values.date,
    yearly: values.yearly,
  };
  const parsed = eventInputSchema.safeParse(raw);
  const errors = parsed.success
    ? {}
    : collectEventErrors(
        parsed.error.issues.map((issue) => ({ path: issue.path[0], code: issue.code })),
      );
  if (!errors.date && parsed.success && isPastOneTime(raw) && raw.date !== keepDate) {
    errors.date = 'events.form.errors.datePast';
  }
  if (!parsed.success || Object.keys(errors).length > 0) return { errors };
  return { input: parsed.data };
}

export function eventFieldId(idPrefix: string, field: EventField): string {
  return `${idPrefix}-${field}`;
}
