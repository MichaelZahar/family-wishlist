// «Сегодня» и правило даты события (specs/003-wishlists/research.md, R-8; ✅ Q-45; D-16, D-18).
// Дата принимается, если хотя бы в одном поясе она ещё не прошла; самый западный пояс — UTC−12.
// Даты — строки YYYY-MM-DD, сравнение строк.

const UTC_MINUS_12_MS = 12 * 3_600_000;

export type EventDateState = { yearly: boolean; date: string };

export function todayUtcMinus12(now: Date): string {
  return new Date(now.getTime() - UTC_MINUS_12_MS).toISOString().slice(0, 10);
}

// Разовое событие с датой раньше «сегодня» прошло; ежегодное не проходит никогда.
export function isPastOneTime(value: EventDateState, now: Date): boolean {
  return !value.yearly && value.date < todayUtcMinus12(now);
}

// EV-4: отказ, если новое состояние — прошедшее разовое событие, и дата изменилась или событие
// было ежегодным. Неизменённое прошедшее разовое событие принимается (Edge Cases).
export function rejectsEventDate(
  previous: EventDateState,
  next: EventDateState,
  now: Date,
): boolean {
  if (!isPastOneTime(next, now)) return false;

  return previous.yearly || previous.date !== next.date;
}
