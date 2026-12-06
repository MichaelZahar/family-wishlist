import { describe, expect, it } from 'vitest';

import { isPastOneTime, rejectsEventDate, todayUtcMinus12 } from './dates.js';

// F4 T019: «сегодня» и правило даты события (specs/003-wishlists/research.md, R-8; ✅ Q-45; D-16,
// D-18). «Сегодня» — дата в UTC−12: дата принимается, если хотя бы в одном поясе она ещё не прошла.
// Часы передаются аргументом: тест не подменяет Date.

// В UTC−12 ещё 5 декабря.
const LAST_MS_OF_DEC_5 = new Date('2026-12-06T11:59:59.999Z');
// В UTC−12 наступило 6 декабря.
const FIRST_MS_OF_DEC_6 = new Date('2026-12-06T12:00:00.000Z');

describe('F4 T019 todayUtcMinus12', () => {
  it('F4 T019 R-8 Q-45: 2026-12-06T11:59:59.999Z → 2026-12-05', () => {
    expect(todayUtcMinus12(LAST_MS_OF_DEC_5)).toBe('2026-12-05');
  });

  it('F4 T019 R-8 Q-45: 2026-12-06T12:00:00.000Z → 2026-12-06', () => {
    expect(todayUtcMinus12(FIRST_MS_OF_DEC_6)).toBe('2026-12-06');
  });

  it('F4 T019 R-8: результат — строка YYYY-MM-DD, переход года', () => {
    expect(todayUtcMinus12(new Date('2027-01-01T11:59:59.999Z'))).toBe('2026-12-31');
    expect(todayUtcMinus12(new Date('2027-01-01T12:00:00.000Z'))).toBe('2027-01-01');
  });
});

describe('F4 T019 isPastOneTime', () => {
  it('F4 T019 D-16: разовое событие с датой «сегодня» в UTC−12 не прошло', () => {
    expect(isPastOneTime({ yearly: false, date: '2026-12-05' }, LAST_MS_OF_DEC_5)).toBe(false);
    expect(isPastOneTime({ yearly: false, date: '2026-12-06' }, FIRST_MS_OF_DEC_6)).toBe(false);
  });

  it('F4 T019 D-16: разовое событие с датой раньше «сегодня» прошло', () => {
    expect(isPastOneTime({ yearly: false, date: '2026-12-04' }, LAST_MS_OF_DEC_5)).toBe(true);
    expect(isPastOneTime({ yearly: false, date: '2026-12-05' }, FIRST_MS_OF_DEC_6)).toBe(true);
  });

  it('F4 T019 D-16: разовое событие с будущей датой не прошло', () => {
    expect(isPastOneTime({ yearly: false, date: '2026-12-06' }, LAST_MS_OF_DEC_5)).toBe(false);
    expect(isPastOneTime({ yearly: false, date: '2100-12-31' }, LAST_MS_OF_DEC_5)).toBe(false);
  });

  it.each(['1900-01-01', '2026-12-04', '2026-12-05', '2027-03-15'])(
    'F4 T019 D-16: ежегодное событие с датой %s никогда не прошло',
    (date) => {
      expect(isPastOneTime({ yearly: true, date }, LAST_MS_OF_DEC_5)).toBe(false);
    },
  );
});

describe('F4 T019 rejectsEventDate (EV-4)', () => {
  const now = LAST_MS_OF_DEC_5;

  it('F4 T019 R-8 Edge Cases: неизменённая прошедшая дата разового события принимается', () => {
    const previous = { yearly: false, date: '2026-01-01' };

    expect(rejectsEventDate(previous, { yearly: false, date: '2026-01-01' }, now)).toBe(false);
  });

  it('F4 T019 R-8 D-16: дата разового события, изменённая на прошедшую, отклоняется', () => {
    expect(
      rejectsEventDate(
        { yearly: false, date: '2027-01-01' },
        { yearly: false, date: '2026-12-04' },
        now,
      ),
    ).toBe(true);
  });

  it('F4 T019 R-8 D-16: прошедшая дата, изменённая на другую прошедшую, отклоняется', () => {
    expect(
      rejectsEventDate(
        { yearly: false, date: '2026-01-01' },
        { yearly: false, date: '2026-02-01' },
        now,
      ),
    ).toBe(true);
  });

  it('F4 T019 R-8 D-16: ежегодное → разовое с прошедшей датой отклоняется, даже если дата не менялась', () => {
    expect(
      rejectsEventDate(
        { yearly: true, date: '1990-06-01' },
        { yearly: false, date: '1990-06-01' },
        now,
      ),
    ).toBe(true);
  });

  it('F4 T019 R-8: разовое событие, изменённое на дату «сегодня» в UTC−12, принимается', () => {
    expect(
      rejectsEventDate(
        { yearly: false, date: '2027-01-01' },
        { yearly: false, date: '2026-12-05' },
        now,
      ),
    ).toBe(false);
  });

  it('F4 T019 R-8: разовое событие, изменённое на будущую дату, принимается', () => {
    expect(
      rejectsEventDate(
        { yearly: false, date: '2026-01-01' },
        { yearly: false, date: '2027-01-01' },
        now,
      ),
    ).toBe(false);
  });

  it.each([
    {
      label: 'разовое → ежегодное с прошедшей датой',
      previous: { yearly: false, date: '2026-01-01' },
    },
    {
      label: 'ежегодное с изменённой прошедшей датой',
      previous: { yearly: true, date: '1990-06-01' },
    },
  ])('F4 T019 R-8 D-16: $label принимается', ({ previous }) => {
    expect(rejectsEventDate(previous, { yearly: true, date: '1985-02-03' }, now)).toBe(false);
  });
});
