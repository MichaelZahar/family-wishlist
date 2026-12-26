import { describe, expect, it } from 'vitest';

import { translation } from '../test/render';
import en from './locales/en.json';
import ru from './locales/ru.json';

// F9 T004 · тексты архива и «Подарено» (specs/011-gift-history/contracts/api.md, «Ключи i18n»;
// spec.md FR-021, FR-047; N-UX-04, P-30).

// Таблица контракта дословно.
const KEYS: readonly (readonly [key: string, ru: string, en: string])[] = [
  ['history.archive.link', 'Архив', 'Archive'],
  ['history.archive.title', 'Архив вишлистов', 'Archived wishlists'],
  ['history.archive.empty', 'В архиве пусто.', 'The archive is empty.'],
  ['history.archive.loadMore', 'Показать ещё', 'Show more'],
  ['history.archive.mark', 'В архиве, изменить нельзя', 'Archived, read-only'],
  ['history.archive.on', 'Уйдёт в архив {{date}}', 'Moves to the archive on {{date}}'],
  ['history.gifted', 'Подарено', 'Given'],
  ['history.giftedBy', 'Подарено:', 'Given by:'],
  ['history.giftedByYou', 'Вы подарили', 'You gave this'],
  [
    'history.ownerNotice',
    'После события владелец увидит «Подарено» — без имени.',
    'After the event the owner will see “Given”, without a name.',
  ],
  ['history.my.title', 'Подаренные', 'Given gifts'],
  ['history.my.empty', 'Подаренных пока нет.', 'No given gifts yet.'],
  ['history.notGifted.action', 'Не подарил(а)', 'Not given'],
  ['history.notGifted.label', 'Не подарил(а): {{title}}', 'Not given: {{title}}'],
  ['history.notGifted.title', 'Снять отметку «Подарено»?', 'Remove the “Given” mark?'],
  [
    'history.notGifted.text',
    'Желание снова станет свободным. Отметка у владельца исчезнет.',
    'The wish will become available again. The owner will no longer see the mark.',
  ],
  ['history.notGifted.submit', 'Снять отметку', 'Remove mark'],
  ['history.notGifted.back', 'Не снимать', 'Keep it'],
  ['history.notGifted.done', 'Отметка снята.', 'Mark removed.'],
  [
    'errors.wishlistArchived',
    'Вишлист в архиве, изменить его нельзя.',
    'This wishlist is archived and can’t be changed.',
  ],
  [
    'errors.wishGifted',
    'Среди выбранных есть подаренное желание. Обновите список.',
    'One of the selected wishes has already been given. Refresh the list.',
  ],
];

// Полные ключи группы `history` локали.
function historyKeys(locale: object): string[] {
  const collect = (value: unknown, path: string): string[] =>
    typeof value === 'object' && value !== null
      ? Object.entries(value).flatMap(([key, nested]) => collect(nested, `${path}.${key}`))
      : [path];
  const group = (locale as { history?: unknown }).history;

  return group === undefined ? [] : collect(group, 'history').sort();
}

describe('F9 T004 тексты истории подарков', () => {
  it.each(KEYS)('F9 T004 FR-047, N-UX-04: %s — в ru и en по контракту', (key, ruText, enText) => {
    expect(translation('ru', key)).toBe(ruText);
    expect(translation('en', key)).toBe(enText);
  });

  it.each([
    ['ru', ru],
    ['en', en],
  ])('F9 T004 FR-047: группа history в локали %s — ровно ключи контракта', (_language, locale) => {
    const expected = KEYS.map(([key]) => key).filter((key) => key.startsWith('history.'));

    expect(historyKeys(locale)).toEqual(expected.sort());
  });

  // FR-021: предупреждение одно для всех вишлистов и желаний — без подстановок.
  it('F9 T004 FR-021: history.ownerNotice — без подстановок', () => {
    for (const language of ['ru', 'en'] as const) {
      const text = translation(language, 'history.ownerNotice');

      expect(text).toBeDefined();
      expect(text).not.toContain('{{');
    }
  });
});
