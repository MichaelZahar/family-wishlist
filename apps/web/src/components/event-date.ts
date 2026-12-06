// Дата события (specs/003-wishlists/research.md, R-18; FR-038): `YYYY-MM-DD` форматируется по
// `Date.UTC` в поясе UTC — без сдвига на сутки в поясах западнее UTC. Разовое — полная дата,
// ежегодное — день и месяц.
export function formatEventDate(language: string, date: string, yearly: boolean): string {
  const [year = 0, month = 1, day = 1] = date.split('-').map(Number);
  const options: Intl.DateTimeFormatOptions = yearly
    ? { timeZone: 'UTC', day: 'numeric', month: 'long' }
    : { timeZone: 'UTC', dateStyle: 'long' };
  return new Intl.DateTimeFormat(language, options).format(Date.UTC(year, month - 1, day));
}

// Сегодняшняя дата `YYYY-MM-DD` по календарю пользователя (FR-032, FR-048).
export function localToday(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

// Разовое событие с датой раньше сегодняшней по календарю пользователя (FR-032, FR-048).
export function isPastOneTime({ date, yearly }: { date: string; yearly: boolean }): boolean {
  return !yearly && date < localToday();
}
