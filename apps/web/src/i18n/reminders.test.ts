import { describe, expect, it } from 'vitest';

import { translation } from '../test/render';
import i18n from './index';

// F15 T019 · тексты напоминаний (specs/008-event-reminders/contracts/api.md, «Ключи i18n»;
// research.md, R-11; spec.md FR-013, FR-034, SC-011; AC-16).

type Language = 'ru' | 'en';

// Таблица контракта дословно. В `en` `_few` и `_many` повторяют `_other`: набор ключей в локалях
// одинаков (`index.test.ts`).
const KEYS: readonly (readonly [key: string, ru: string, en: string])[] = [
  ['reminders.title', 'Напоминания', 'Reminders'],
  ['reminders.today', 'сегодня', 'today'],
  ['reminders.daysLeft_one', 'через {{count}} день', 'in {{count}} day'],
  ['reminders.daysLeft_few', 'через {{count}} дня', 'in {{count}} days'],
  ['reminders.daysLeft_many', 'через {{count}} дней', 'in {{count}} days'],
  ['reminders.daysLeft_other', 'через {{count}} дня', 'in {{count}} days'],
  ['reminders.count_one', '{{count}} напоминание', '{{count}} reminder'],
  ['reminders.count_few', '{{count}} напоминания', '{{count}} reminders'],
  ['reminders.count_many', '{{count}} напоминаний', '{{count}} reminders'],
  ['reminders.count_other', '{{count}} напоминания', '{{count}} reminders'],
  ['reminders.hide', 'Скрыть', 'Hide'],
  ['reminders.hideLabel', 'Скрыть: {{title}}', 'Hide: {{title}}'],
];

// Перевод в обход типов i18next: тест написан раньше ключей.
function plural(language: Language, key: string, count: number): string {
  const t = i18n.getFixedT(language) as unknown as (
    key: string,
    options: { count: number },
  ) => string;
  return t(key, { count });
}

describe('F15 T019 тексты напоминаний', () => {
  it.each(KEYS)('F15 T019 FR-034, SC-011: %s — в ru и en по контракту', (key, ru, en) => {
    expect(translation('ru', key)).toBe(ru);
    expect(translation('en', key)).toBe(en);
  });

  it.each<[Language, number, string]>([
    ['ru', 1, 'через 1 день'],
    ['ru', 2, 'через 2 дня'],
    ['ru', 3, 'через 3 дня'],
    ['ru', 5, 'через 5 дней'],
    ['ru', 11, 'через 11 дней'],
    ['ru', 14, 'через 14 дней'],
    ['en', 1, 'in 1 day'],
    ['en', 3, 'in 3 days'],
    ['en', 14, 'in 14 days'],
  ])('F15 T019 FR-013, AC-16: reminders.daysLeft, %s, %i — «%s»', (language, count, expected) => {
    expect(plural(language, 'reminders.daysLeft', count)).toBe(expected);
  });

  it.each<[Language, number, string]>([
    ['ru', 1, '1 напоминание'],
    ['ru', 2, '2 напоминания'],
    ['ru', 5, '5 напоминаний'],
    ['ru', 21, '21 напоминание'],
    ['en', 1, '1 reminder'],
    ['en', 2, '2 reminders'],
    ['en', 5, '5 reminders'],
  ])('F15 T019 FR-034, AC-16: reminders.count, %s, %i — «%s»', (language, count, expected) => {
    expect(plural(language, 'reminders.count', count)).toBe(expected);
  });
});
