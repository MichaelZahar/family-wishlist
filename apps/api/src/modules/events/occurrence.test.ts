import { afterEach, describe, expect, it, vi } from 'vitest';

import { daysBetween, nextOccurrence, occurrenceInYear, reminderFor } from './occurrence.js';

// F15 T005: ближайшее наступление события и срок напоминания (specs/008-event-reminders/research.md,
// R-3; FR-001, FR-003, FR-004, FR-008…FR-010, SC-002). «Сегодня» передаётся аргументом.

const DAY_MS = 86_400_000;

function daysBefore(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) - days * DAY_MS).toISOString().slice(0, 10);
}

describe('F15 T005 occurrenceInYear', () => {
  it.each([
    { label: 'обычная дата', date: '1990-06-15', year: 2027, expected: '2027-06-15' },
    {
      label: '29 февраля, невисокосный год',
      date: '2000-02-29',
      year: 2027,
      expected: '2027-02-28',
    },
    { label: '29 февраля, високосный год', date: '2000-02-29', year: 2028, expected: '2028-02-29' },
    {
      label: '29 февраля, 2100 — невисокосный',
      date: '2000-02-29',
      year: 2100,
      expected: '2100-02-28',
    },
    { label: '28 февраля, високосный год', date: '1999-02-28', year: 2028, expected: '2028-02-28' },
    { label: '31 декабря', date: '1990-12-31', year: 2026, expected: '2026-12-31' },
  ])('F15 T005 FR-009: $label — $date в $year → $expected', ({ date, year, expected }) => {
    expect(occurrenceInYear(date, year)).toBe(expected);
  });
});

describe('F15 T005 daysBetween', () => {
  it.each([
    { from: '2027-03-15', to: '2027-03-15', expected: 0 },
    { from: '2027-03-16', to: '2027-03-15', expected: -1 },
    { from: '2026-12-31', to: '2027-01-01', expected: 1 },
    { from: '2027-02-28', to: '2027-03-01', expected: 1 },
    { from: '2028-02-28', to: '2028-03-01', expected: 2 },
    { from: '2027-01-01', to: '2028-01-01', expected: 365 },
    { from: '2028-01-01', to: '2029-01-01', expected: 366 },
    // Смена летнего времени не меняет число календарных дней.
    { from: '2027-03-01', to: '2027-04-01', expected: 31 },
    { from: '2027-10-01', to: '2027-11-15', expected: 45 },
  ])('F15 T005 R-3 FR-004: $from → $to = $expected', ({ from, to, expected }) => {
    expect(daysBetween(from, to)).toBe(expected);
  });
});

describe('F15 T005 таблица R-3', () => {
  it.each([
    {
      date: '1990-01-05',
      yearly: true,
      today: '2026-12-22',
      next: '2027-01-05',
      days: 14,
      offset: 14,
    },
    {
      date: '2000-02-29',
      yearly: true,
      today: '2027-02-14',
      next: '2027-02-28',
      days: 14,
      offset: 14,
    },
    {
      date: '2000-02-29',
      yearly: true,
      today: '2028-02-15',
      next: '2028-02-29',
      days: 14,
      offset: 14,
    },
    {
      date: '2000-02-29',
      yearly: true,
      today: '2027-03-01',
      next: '2028-02-29',
      days: 365,
      offset: null,
    },
    {
      date: '2028-06-01',
      yearly: true,
      today: '2027-05-18',
      next: '2028-06-01',
      days: 380,
      offset: null,
    },
    {
      date: '2027-03-15',
      yearly: false,
      today: '2027-03-16',
      next: null,
      days: null,
      offset: null,
    },
  ])(
    'F15 T005 R-3 SC-002: $date (yearly: $yearly), сегодня $today → $next, дней $days, срок $offset',
    ({ date, yearly, today, next, days, offset }) => {
      const event = { date, yearly };

      expect(nextOccurrence(event, today)).toBe(next);
      if (next !== null) expect(daysBetween(today, next)).toBe(days);
      expect(reminderFor(event, today)).toEqual(
        offset === null ? null : { occurrenceDate: next, daysLeft: days, offsetDays: offset },
      );
    },
  );
});

// Каждый день от 15-го до наступления и день после него (SC-002).
const SERIES = [
  {
    label: 'разовое',
    event: { date: '2027-03-15', yearly: false },
    occurrence: '2027-03-15',
    dayAfter: '2027-03-16',
    following: null,
  },
  {
    label: 'ежегодное',
    event: { date: '1990-06-15', yearly: true },
    occurrence: '2027-06-15',
    dayAfter: '2027-06-16',
    following: '2028-06-15',
  },
  {
    label: 'ежегодное через границу года',
    event: { date: '1990-01-05', yearly: true },
    occurrence: '2027-01-05',
    dayAfter: '2027-01-06',
    following: '2028-01-05',
  },
  {
    label: 'разовое через границу года',
    event: { date: '2027-01-05', yearly: false },
    occurrence: '2027-01-05',
    dayAfter: '2027-01-06',
    following: null,
  },
  {
    label: '29 февраля, високосный год',
    event: { date: '2000-02-29', yearly: true },
    occurrence: '2028-02-29',
    dayAfter: '2028-03-01',
    following: '2029-02-28',
  },
  {
    label: '29 февраля, невисокосный год',
    event: { date: '2000-02-29', yearly: true },
    occurrence: '2027-02-28',
    dayAfter: '2027-03-01',
    following: '2028-02-29',
  },
  {
    label: 'ежегодное с датой в будущем году',
    event: { date: '2028-06-01', yearly: true },
    occurrence: '2028-06-01',
    dayAfter: '2028-06-02',
    following: '2029-06-01',
  },
];

function offsetFor(daysLeft: number): 14 | 3 | null {
  if (daysLeft > 14) return null;
  return daysLeft > 3 ? 14 : 3;
}

describe.each(SERIES)(
  'F15 T005 SC-002 по дням: $label',
  ({ event, occurrence, dayAfter, following }) => {
    const days = Array.from({ length: 16 }, (_, index) => {
      const daysLeft = 15 - index;
      return { daysLeft, today: daysBefore(occurrence, daysLeft), offset: offsetFor(daysLeft) };
    });

    it.each(days)(
      'F15 T005 FR-001 FR-003 FR-004: осталось $daysLeft (сегодня $today) → срок $offset',
      ({ daysLeft, today, offset }) => {
        expect(nextOccurrence(event, today)).toBe(occurrence);
        expect(reminderFor(event, today)).toEqual(
          offset === null ? null : { occurrenceDate: occurrence, daysLeft, offsetDays: offset },
        );
      },
    );

    it(`F15 T005 FR-008: на следующий день (${dayAfter}) наступление — ${following}, напоминания нет`, () => {
      expect(nextOccurrence(event, dayAfter)).toBe(following);
      expect(reminderFor(event, dayAfter)).toBeNull();
    });
  },
);

describe('F15 T005 границы сроков', () => {
  const event = { date: '2027-03-15', yearly: false };

  it.each([
    { edge: '15', today: '2027-02-28', expected: null },
    { edge: '14', today: '2027-03-01', expected: { daysLeft: 14, offsetDays: 14 } },
    { edge: '4', today: '2027-03-11', expected: { daysLeft: 4, offsetDays: 14 } },
    { edge: '3', today: '2027-03-12', expected: { daysLeft: 3, offsetDays: 3 } },
    { edge: '0', today: '2027-03-15', expected: { daysLeft: 0, offsetDays: 3 } },
    { edge: '−1', today: '2027-03-16', expected: null },
  ])('F15 T005 FR-003: дней $edge, сегодня $today', ({ today, expected }) => {
    expect(reminderFor(event, today)).toEqual(
      expected && { occurrenceDate: '2027-03-15', ...expected },
    );
  });
});

describe('F15 T005 крайние даты', () => {
  it('F15 T005 FR-010: ежегодное не наступает раньше года своей даты', () => {
    // День и месяц через 14 дней, но год события — следующий.
    expect(nextOccurrence({ date: '2028-06-01', yearly: true }, '2027-05-18')).toBe('2028-06-01');
    expect(reminderFor({ date: '2028-06-01', yearly: true }, '2027-05-18')).toBeNull();
  });

  it('F15 T005 FR-008 R-4: наступление после 2100-12-31 допустимо', () => {
    expect(reminderFor({ date: '1990-01-05', yearly: true }, '2100-12-31')).toEqual({
      occurrenceDate: '2101-01-05',
      daysLeft: 5,
      offsetDays: 14,
    });
  });
});

describe('F15 T005 часы не читаются', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(['1999-01-01T00:00:00.000Z', '2050-07-01T23:59:59.999Z'])(
    'F15 T005 R-3: часы процесса %s не меняют результат',
    (now) => {
      vi.useFakeTimers({ now: new Date(now), toFake: ['Date'] });

      expect(reminderFor({ date: '1990-01-05', yearly: true }, '2026-12-22')).toEqual({
        occurrenceDate: '2027-01-05',
        daysLeft: 14,
        offsetDays: 14,
      });
    },
  );
});
