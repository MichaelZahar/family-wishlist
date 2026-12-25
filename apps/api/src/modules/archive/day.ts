import { addDays, nextOccurrence, type OccurrenceEvent } from '../events/occurrence.js';

// День архива (specs/011-gift-history/research.md, R-1; FR-002, D-48). Даты — строки YYYY-MM-DD;
// чистые функции, часы не читаются.

// R-HIS-01: вишлист уходит в архив через столько дней после наступления.
const ARCHIVE_DELAY_DAYS = 7;

// Наступление — первое не раньше начала отсчёта; разовое событие, которое к нему уже прошло, даёт
// отсчёт от `countFrom`.
export function archiveDay(event: OccurrenceEvent, countFrom: string): string {
  return addDays(nextOccurrence(event, countFrom) ?? countFrom, ARCHIVE_DELAY_DAYS);
}

// Наступление для снимка D-44. У разового события — сама дата, в том числе прошедшая.
export function archivedOccurrence(event: OccurrenceEvent, countFrom: string): string {
  return nextOccurrence(event, countFrom) ?? event.date;
}

// Начало дня в UTC−12 (D-16).
function dayStart(day: string): Date {
  return new Date(`${day}T12:00:00.000Z`);
}

// FR-015: срок выдержан, если желание добавлено не позже `addedOn`, а доступ открыт раньше
// `openedBefore` — начала следующего за ним дня.
export function giftTerm(archiveOn: string): { addedOn: string; openedBefore: Date } {
  const addedOn = addDays(archiveOn, -ARCHIVE_DELAY_DAYS);

  return { addedOn, openedBefore: dayStart(addDays(addedOn, 1)) };
}
