import { addDays, nextOccurrence, type OccurrenceEvent } from '../events/occurrence.js';

// День архива (specs/011-gift-history/research.md, R-1; FR-002, D-48). Даты — строки YYYY-MM-DD;
// чистая функция, часы не читаются.

// R-HIS-01: вишлист уходит в архив через столько дней после наступления.
const ARCHIVE_DELAY_DAYS = 7;

// Наступление — первое не раньше начала отсчёта; разовое событие, которое к нему уже прошло, даёт
// отсчёт от `countFrom`.
export function archiveDay(event: OccurrenceEvent, countFrom: string): string {
  return addDays(nextOccurrence(event, countFrom) ?? countFrom, ARCHIVE_DELAY_DAYS);
}
