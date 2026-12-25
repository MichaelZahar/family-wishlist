import { describe, expect, it } from 'vitest';

import { translation } from '../test/render';
import i18n from './index';

// F14 T030 · тексты ленты (US1.8; specs/009-updates-feed/contracts/api.md, «Ключи i18n»;
// research.md, R-15; spec.md FR-042, SC-012; AC-13).

type Language = 'ru' | 'en';

// Таблица контракта дословно. В `en` `_few` и `_many` повторяют `_other`: набор ключей в локалях
// одинаков (`index.test.ts`).
const KEYS: readonly (readonly [key: string, ru: string, en: string])[] = [
  ['nav.feed', 'Обновления', 'Updates'],
  ['feed.title', 'Обновления', 'Updates'],
  ['feed.newCount_one', '{{count}} новая запись', '{{count}} new update'],
  ['feed.newCount_few', '{{count}} новые записи', '{{count}} new updates'],
  ['feed.newCount_many', '{{count}} новых записей', '{{count}} new updates'],
  ['feed.newCount_other', '{{count}} новой записи', '{{count}} new updates'],
  ['feed.empty', 'Обновлений пока нет', 'No updates yet'],
  ['feed.new', 'Новое', 'New'],
  ['feed.loadMore', 'Показать ещё', 'Show more'],
  ['feed.opened', 'Вам открыли вишлист', 'A wishlist was shared with you'],
  ['feed.added_one', 'Добавлено {{count}} желание', '{{count}} wish added'],
  ['feed.added_few', 'Добавлено {{count}} желания', '{{count}} wishes added'],
  ['feed.added_many', 'Добавлено {{count}} желаний', '{{count}} wishes added'],
  ['feed.added_other', 'Добавлено {{count}} желания', '{{count}} wishes added'],
  ['feed.field.title', 'название', 'title'],
  ['feed.field.description', 'описание', 'description'],
  ['feed.field.url', 'ссылка', 'link'],
  ['feed.field.price', 'цена', 'price'],
  ['feed.field.currency', 'валюта', 'currency'],
  ['feed.field.imageUrl', 'картинка', 'image'],
  ['feed.field.store', 'магазин', 'store'],
];

// Название желания в этих строках — в `<bdi>` через `Trans` (FR-043): тег компонента вокруг
// `{{title}}` допустим, остальное — дословно.
const TITLE_KEYS: typeof KEYS = [
  ['feed.addedOne', 'Добавлено: «{{title}}»', 'Added: “{{title}}”'],
  ['feed.updated', '«{{title}}». Изменено: {{fields}}', '“{{title}}”. Changed: {{fields}}'],
  [
    'feed.removed',
    'Желания «{{title}}» больше нет в вишлисте',
    '“{{title}}” is no longer in the wishlist',
  ],
];

function withoutTitleTag(value: string | undefined): string | undefined {
  return value?.replace(/<(\w+)>\{\{title\}\}<\/\1>/, '{{title}}');
}

// Перевод в обход типов i18next: тест написан раньше ключей.
function plural(language: Language, key: string, count: number): string {
  const t = i18n.getFixedT(language) as unknown as (
    key: string,
    options: { count: number },
  ) => string;
  return t(key, { count });
}

describe('F14 T030 тексты ленты', () => {
  it.each(KEYS)('F14 T030 FR-042, SC-012: %s — в ru и en по контракту', (key, ru, en) => {
    expect(translation('ru', key)).toBe(ru);
    expect(translation('en', key)).toBe(en);
  });

  it.each(TITLE_KEYS)('F14 T030 FR-042, FR-043: %s — в ru и en по контракту', (key, ru, en) => {
    expect(withoutTitleTag(translation('ru', key))).toBe(ru);
    expect(withoutTitleTag(translation('en', key))).toBe(en);
  });

  it.each<[Language, number, string]>([
    ['ru', 1, '1 новая запись'],
    ['ru', 2, '2 новые записи'],
    ['ru', 5, '5 новых записей'],
    ['en', 1, '1 new update'],
    ['en', 2, '2 new updates'],
  ])('F14 T030 US1.8, AC-13: feed.newCount, %s, %i — «%s»', (language, count, expected) => {
    expect(plural(language, 'feed.newCount', count)).toBe(expected);
  });

  it.each<[Language, number, string]>([
    ['ru', 2, 'Добавлено 2 желания'],
    ['ru', 12, 'Добавлено 12 желаний'],
    ['ru', 21, 'Добавлено 21 желание'],
    ['en', 1, '1 wish added'],
    ['en', 2, '2 wishes added'],
  ])('F14 T030 US1.8, AC-13: feed.added, %s, %i — «%s»', (language, count, expected) => {
    expect(plural(language, 'feed.added', count)).toBe(expected);
  });
});
