// Наступление события и срок напоминания (specs/008-event-reminders/research.md, R-3;
// FR-001, FR-003, FR-004, FR-008…FR-010). Даты — строки YYYY-MM-DD, сравнение строк; «сегодня»
// передаётся аргументом, часы не читаются.

const DAY_MS = 86_400_000;

export type OccurrenceEvent = { date: string; yearly: boolean };

// Напоминание действует не раньше чем за столько дней до наступления (FR-003).
export const REMINDER_DAYS_MAX = 14;

// Сроки напоминания в днях (D-26).
export type ReminderOffset = 14 | 3;

export type DueReminder = {
  occurrenceDate: string;
  daysLeft: number;
  offsetDays: ReminderOffset;
};

function toUtcMs(date: string): number {
  return Date.UTC(yearOf(date), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)));
}

function yearOf(date: string): number {
  return Number(date.slice(0, 4));
}

function isLeapYear(year: number): boolean {
  return new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1;
}

// FR-009: 29 февраля в невисокосный год — 28 февраля.
export function occurrenceInYear(date: string, year: number): string {
  const monthDay = date.slice(5);

  return `${year}-${monthDay === '02-29' && !isLeapYear(year) ? '02-28' : monthDay}`;
}

// Разовое: сама дата, пока не прошла. Ежегодное: первое наступление не раньше «сегодня» и не раньше
// даты события (FR-010).
export function nextOccurrence(event: OccurrenceEvent, today: string): string | null {
  if (!event.yearly) return event.date >= today ? event.date : null;

  const start = today > event.date ? today : event.date;
  const year = yearOf(start);
  const occurrence = occurrenceInYear(event.date, year);

  return occurrence >= start ? occurrence : occurrenceInYear(event.date, year + 1);
}

export function daysBetween(from: string, to: string): number {
  return (toUtcMs(to) - toUtcMs(from)) / DAY_MS;
}

// Результат может выйти за 2100-12-31 — границу дат запроса (R-4): это обычная дата Postgres.
export function addDays(date: string, days: number): string {
  return new Date(toUtcMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

// FR-003: 0…3 дня — срок 3, 4…14 — срок 14, больше — напоминания нет.
export function reminderFor(event: OccurrenceEvent, today: string): DueReminder | null {
  const occurrenceDate = nextOccurrence(event, today);
  if (occurrenceDate === null) return null;

  const daysLeft = daysBetween(today, occurrenceDate);
  if (daysLeft > REMINDER_DAYS_MAX) return null;

  return { occurrenceDate, daysLeft, offsetDays: daysLeft > 3 ? 14 : 3 };
}
