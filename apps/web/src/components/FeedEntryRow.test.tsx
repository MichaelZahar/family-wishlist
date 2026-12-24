import { WISH_FIELDS, type FeedEntry } from '@family-wishlist/shared';
import { screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../i18n';
import { makeAddedEntry, makeOpenedEntry, makeRemovedEntry, makeUpdatedEntry } from '../test/feed';
import { expectBidiIsolated, visibleText, type Language } from '../test/page';
import { renderWithProviders } from '../test/render';
import { FeedEntryRow } from './FeedEntryRow';

// F14 T027 · запись ленты (US1.1, US1.2, US1.4, US1.9; specs/009-updates-feed/spec.md FR-003, FR-004,
// FR-006, FR-008, FR-043, N-UX-05; contracts/api.md, «Ключи i18n»; research.md, R-15).
// Данные вымышленные (C14).
//
// Интерфейс (реализует T039): `<FeedEntryRow entry={FeedEntry} />` — один `<li>`. Вид
// `wishlist_opened` — T070, несколько желаний и вишлистов — T076, пометка «Новое» — T062.

function renderRow(entry: FeedEntry) {
  const result = renderWithProviders(
    <ul>
      <FeedEntryRow entry={entry} />
    </ul>,
  );
  const list = screen.getByRole('list');
  expect(list.children).toHaveLength(1);
  const row = list.children[0] as HTMLElement;
  expect(row.tagName).toBe('LI');
  return { ...result, row };
}

function rowText(row: HTMLElement): string {
  return visibleText(row.textContent);
}

const TEXTS: readonly (readonly [Language, FeedEntry, string])[] = [
  ['ru', makeAddedEntry(), 'Добавлено: «Атлас мира»'],
  ['en', makeAddedEntry(), 'Added: “Атлас мира”'],
  ['ru', makeUpdatedEntry(), '«Настольная игра». Изменено: ссылка, цена'],
  ['en', makeUpdatedEntry(), '“Настольная игра”. Changed: link, price'],
  ['ru', makeRemovedEntry(), 'Желания «Гамак» больше нет в вишлисте'],
  ['en', makeRemovedEntry(), '“Гамак” is no longer in the wishlist'],
];

const ENTRIES: readonly (readonly [string, FeedEntry])[] = [
  ['wish_added', makeAddedEntry()],
  ['wish_updated', makeUpdatedEntry()],
  ['wish_removed', makeRemovedEntry()],
];

describe('F14 T027 FeedEntryRow', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(TEXTS)(
    'F14 T027 US1.1, US1.2, US1.4, FR-006: текст по виду записи и имя владельца (%s, $1.type)',
    async (language, entry, expected) => {
      await i18n.changeLanguage(language);
      const { row } = renderRow(entry);

      expect(rowText(row)).toContain(expected);
      expect(rowText(row)).toContain(entry.ownerDisplayName);
    },
  );

  it.each<[Language, string]>([
    ['ru', 'Изменено: название, описание, ссылка, цена, валюта, картинка, магазин'],
    ['en', 'Changed: title, description, link, price, currency, image, store'],
  ])(
    'F14 T027 US1.2, FR-003: семь полей — названиями в порядке WISH_FIELDS (%s)',
    async (language, expected) => {
      await i18n.changeLanguage(language);
      const { row } = renderRow(makeUpdatedEntry({ changedFields: [...WISH_FIELDS] }));

      expect(rowText(row)).toContain(expected);
    },
  );

  it('F14 T027 FR-003, Edge Cases: описание и картинка — только названия полей, картинки нет', () => {
    const { row } = renderRow(makeUpdatedEntry({ changedFields: ['description', 'imageUrl'] }));

    expect(rowText(row)).toContain('Изменено: описание, картинка');
    expect(row.querySelector('img')).toBeNull();
  });

  it.each(
    ENTRIES.flatMap(([type, entry]) =>
      (['ru', 'en'] as const).map((l) => [type, l, entry] as const),
    ),
  )(
    'F14 T027 FR-006, N-UX-05: %s — время записи по локали (%s)',
    async (_type, language, entry) => {
      await i18n.changeLanguage(language);
      const { row } = renderRow(entry);

      const times = row.querySelectorAll('time');
      expect(times).toHaveLength(1);
      expect(times[0]?.getAttribute('datetime')).toBe(entry.time);
      expect(visibleText(times[0]?.textContent)).toBe(
        visibleText(
          new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }).format(
            new Date(entry.time),
          ),
        ),
      );
    },
  );

  it.each(ENTRIES)(
    'F14 T027 US1.1, FR-008: %s — одна ссылка, название вишлиста ведёт на /shared/:wishlistId',
    (_type, entry) => {
      const { row } = renderRow(entry);

      const links = within(row).getAllByRole('link');
      expect(links).toHaveLength(1);
      expect(links[0]?.textContent.trim()).toBe(entry.wishlists[0]?.title);
      expect(links[0]?.getAttribute('href')).toBe(`/shared/${entry.wishlists[0]?.id ?? ''}`);
    },
  );

  // Записи трёх видов, где желание, вишлист и владелец названы `value` с разными приставками.
  function entriesNamed(value: string) {
    const names = {
      ownerDisplayName: `${value} владелец`,
      wishlists: [{ id: '00000000-0000-4000-8000-000000001421', title: `${value} вишлист` }],
    };
    return [
      [makeAddedEntry({ ...names, wishTitles: [value] }), `Добавлено: «${value}»`],
      [makeUpdatedEntry({ ...names, wishTitle: value }), `«${value}». Изменено: ссылка, цена`],
      [
        makeRemovedEntry({ ...names, wishTitle: value }),
        `Желания «${value}» больше нет в вишлисте`,
      ],
    ] as const;
  }

  function expectNamesAsText(value: string) {
    for (const [entry, expected] of entriesNamed(value)) {
      const { row, unmount } = renderRow(entry);

      expect(rowText(row)).toContain(expected);
      expectBidiIsolated(value, row);
      expectBidiIsolated(`${value} вишлист`, row);
      expectBidiIsolated(`${value} владелец`, row);
      // Разметка из названия элементов не создаёт: ссылка — одна, на вишлист.
      expect(row.querySelector('b, i, strong, br, img')).toBeNull();
      expect(row.querySelectorAll('a')).toHaveLength(1);
      unmount();
    }
  }

  it.each([
    ['иврит', 'אטלס העולם'],
    ['U+202E', '\u202EАтлас'],
  ])(
    'F14 T027 US1.9, FR-043: %s — желание, вишлист и владелец каждый в своём <bdi>, текст записи цел',
    (_title, value) => {
      expectNamesAsText(value);
    },
  );

  // `Trans` разбирает строку после подстановки: без защиты название стало бы разметкой, ключом или
  // подстановкой. `i`, `strong`, `br` `Trans` по умолчанию оставляет элементами.
  it.each([
    '<b>x</b>',
    '<i>x</i>',
    '<strong>x</strong><br/>',
    '<bdi>x</bdi>',
    '</bdi><a href="/login">x</a>',
    '<0>x</0><1>y</1>',
    '{{x}}',
    '{{title}}',
    '{{fields}}',
    '$t(nav.feed)',
    'A & B < C',
    '&lt;b&gt;x&amp;',
  ])('F14 T027 R-15, FR-043: название %s показано текстом', (value) => {
    expectNamesAsText(value);
  });
});

// F14 T070 · «Вам открыли вишлист» (US4.1; spec.md FR-006, FR-008, FR-022, FR-043, N-UX-05;
// contracts/api.md, «Ключи i18n», `feed.opened`).
describe('F14 T070 FeedEntryRow: wishlist_opened', () => {
  const OPENED = makeOpenedEntry();
  const OPENED_TEXT = { ru: 'Вам открыли вишлист', en: 'A wishlist was shared with you' };

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F14 T070 US4.1, FR-006, FR-022: текст, имя владельца, время открытия, одна ссылка на вишлист (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { row } = renderRow(OPENED);

      expect(within(row).getByText(OPENED_TEXT[language])).toBeDefined();
      expect(rowText(row)).toContain('Дарья');
      const links = within(row).getAllByRole('link');
      expect(links).toHaveLength(1);
      expect(links[0]?.textContent.trim()).toBe('Для кухни');
      expect(links[0]?.getAttribute('href')).toBe('/shared/00000000-0000-4000-8000-000000001414');
      const times = row.querySelectorAll('time');
      expect(times).toHaveLength(1);
      expect(times[0]?.getAttribute('datetime')).toBe(OPENED.time);
    },
  );

  it.each([
    ['иврит', 'אטלס העולם'],
    ['U+202E', '\u202EАтлас'],
    ['разметка', '<b>x</b>'],
    ['подстановка', '{{title}}'],
  ])(
    'F14 T070 FR-043, R-15: %s — вишлист и владелец каждый в своём <bdi>, показаны текстом',
    (_title, value) => {
      const { row } = renderRow(
        makeOpenedEntry({
          ownerDisplayName: `${value} владелец`,
          wishlists: [{ id: OPENED.id, title: `${value} вишлист` }],
        }),
      );

      expect(within(row).getByText(OPENED_TEXT.ru)).toBeDefined();
      expectBidiIsolated(`${value} вишлист`, row);
      expectBidiIsolated(`${value} владелец`, row);
      expect(row.querySelector('b')).toBeNull();
    },
  );
});

// F14 T076 · пакетное добавление и несколько вишлистов (US5.5, US5.7; spec.md FR-008, FR-035…FR-037,
// FR-042, FR-043; contracts/api.md, «Типы», «Ключи i18n»; research.md, R-15).
//
// Ожидания (реализует T077): `wishCount` 1 — `feed.addedOne`, больше — `feed.added` с `count`; каждое
// из `wishTitles` — в своём `<bdi>` вне строки перевода; каждый из `wishlists` — своя ссылка.
// Разметку вокруг названий (список или строка через запятую) тест не задаёт.
describe('F14 T076 FeedEntryRow: несколько желаний и вишлистов', () => {
  const TITLES = ['Атлас мира', 'Гамак', 'Настольная игра'];
  // Порядок ответа — не по названию и не по `id`.
  const WISHLISTS = [
    { id: '00000000-0000-4000-8000-000000001443', title: 'Дача' },
    { id: '00000000-0000-4000-8000-000000001441', title: 'Книги' },
    { id: '00000000-0000-4000-8000-000000001442', title: 'Ёлка' },
  ];
  const LANGUAGES = ['ru', 'en'] as const;

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // В записи может быть вложенный список названий: строка берётся по месту, а не по роли.
  function renderEntry(entry: FeedEntry): HTMLElement {
    const { container } = renderWithProviders(
      <ul>
        <FeedEntryRow entry={entry} />
      </ul>,
    );
    const row = container.querySelector<HTMLElement>('ul > li');
    if (!row) throw new Error('Записи нет');
    return row;
  }

  // Названия желаний по порядку: `<bdi>` вне ссылок, кроме имени владельца.
  function shownTitles(row: HTMLElement, ownerName: string): HTMLElement[] {
    return Array.from(row.querySelectorAll<HTMLElement>('bdi')).filter(
      (element) => !element.closest('a') && element.textContent !== ownerName,
    );
  }

  function textsOf(elements: readonly HTMLElement[]): string[] {
    return elements.map((element) => element.textContent);
  }

  function linksOf(row: HTMLElement): (readonly [string | null, string])[] {
    return within(row)
      .getAllByRole('link')
      .map((link) => [link.getAttribute('href'), link.textContent.trim()] as const);
  }

  // Соседние названия в одном элементе разделены текстом: иначе скринридер читает их слитно.
  function expectSeparated(titles: readonly HTMLElement[]) {
    titles.slice(1).forEach((title, index) => {
      const previous = titles[index];
      if (previous?.parentElement !== title.parentElement) return;
      let between = '';
      for (let node = previous?.nextSibling; node && node !== title; node = node.nextSibling) {
        between += node.textContent ?? '';
      }
      expect(between.trim(), `«${title.textContent}» слито с предыдущим`).not.toBe('');
    });
  }

  it.each<[Language, number, string]>([
    ['ru', 3, 'Добавлено 3 желания'],
    ['ru', 12, 'Добавлено 12 желаний'],
    // Форма `_one` при 21: число, а не название одного желания.
    ['ru', 21, 'Добавлено 21 желание'],
    ['ru', 22, 'Добавлено 22 желания'],
    ['en', 3, '3 wishes added'],
    ['en', 12, '12 wishes added'],
    ['en', 21, '21 wishes added'],
  ])(
    'F14 T076 US5.5, FR-035, FR-042: %s, %i — «%s» и первые три названия в порядке ответа, каждое в <bdi>',
    async (language, wishCount, expected) => {
      await i18n.changeLanguage(language);
      const entry = makeAddedEntry({ wishCount, wishTitles: TITLES });
      const row = renderEntry(entry);

      expect(rowText(row)).toContain(expected);
      const titles = shownTitles(row, entry.ownerDisplayName);
      expect(textsOf(titles)).toEqual(TITLES);
      expectSeparated(titles);
    },
  );

  it('F14 T076 FR-035, FR-036: два желания — число и оба названия', () => {
    const entry = makeAddedEntry({ wishCount: 2, wishTitles: ['Гамак', 'Атлас мира'] });
    const row = renderEntry(entry);

    expect(rowText(row)).toContain('Добавлено 2 желания');
    expect(textsOf(shownTitles(row, entry.ownerDisplayName))).toEqual(['Гамак', 'Атлас мира']);
  });

  it.each<[Language, string, RegExp]>([
    ['ru', 'Добавлено: «Атлас мира»', /1 желание/],
    ['en', 'Added: “Атлас мира”', /1 wish/],
  ])(
    'F14 T076 US5.5, FR-035: одно желание — его название без числа (%s)',
    async (language, expected, count) => {
      await i18n.changeLanguage(language);
      const entry = makeAddedEntry({ wishCount: 1, wishTitles: ['Атлас мира'] });
      const row = renderEntry(entry);

      expect(rowText(row)).toContain(expected);
      expect(rowText(row)).not.toMatch(count);
      expect(textsOf(shownTitles(row, entry.ownerDisplayName))).toEqual(['Атлас мира']);
    },
  );

  it('F14 T076 US5.5, FR-006, FR-008: 12 желаний — одна ссылка, на вишлист; владелец и время — по одному разу', () => {
    const entry = makeAddedEntry({ wishCount: 12, wishTitles: TITLES });
    const row = renderEntry(entry);

    expect(textsOf(shownTitles(row, entry.ownerDisplayName))).toEqual(TITLES);
    expect(linksOf(row)).toEqual([[`/shared/${entry.wishlists[0]?.id ?? ''}`, 'Книги']]);
    expect(rowText(row).split(entry.ownerDisplayName)).toHaveLength(2);
    expect(row.querySelectorAll('time')).toHaveLength(1);
  });

  it('F14 T076 FR-035: одинаковые названия двух желаний показаны оба, React о ключах не предупреждает', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const wishTitles = ['Гамак', 'Гамак', 'Атлас мира'];
    const entry = makeAddedEntry({ wishCount: 3, wishTitles });
    const row = renderEntry(entry);

    expect(textsOf(shownTitles(row, entry.ownerDisplayName))).toEqual(wishTitles);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it.each([
    ['иврит', 'אטלס העולם'],
    ['U+202E', '\u202EАтлас'],
    ['разметка', '<b>x</b>'],
    ['закрывающий тег', '</bdi><a href="/login">x</a>'],
    ['подстановка числа', '{{count}}'],
    ['ключ', '$t(nav.feed)'],
    ['сущности', '&lt;b&gt;x&amp;'],
  ])(
    'F14 T076 FR-043, R-15: пакетное добавление, %s — каждое название текстом в своём <bdi>, число цело',
    (_title, value) => {
      const wishTitles = [value, 'Гамак', `${value} 3`];
      const entry = makeAddedEntry({ wishCount: 12, wishTitles });
      const row = renderEntry(entry);

      expect(rowText(row)).toContain('Добавлено 12 желаний');
      expect(textsOf(shownTitles(row, entry.ownerDisplayName))).toEqual(wishTitles);
      expect(row.querySelector('b')).toBeNull();
      expect(row.querySelectorAll('a')).toHaveLength(1);
    },
  );

  const MULTIPLE = [
    [
      'wish_updated',
      makeUpdatedEntry({ wishlists: WISHLISTS }),
      { ru: '«Настольная игра». Изменено: ссылка, цена', en: '“Настольная игра”. Changed: link' },
    ],
    [
      'wish_removed',
      makeRemovedEntry({ wishlists: WISHLISTS }),
      {
        ru: 'Желания «Гамак» больше нет в вишлисте',
        en: '“Гамак” is no longer in the wishlist',
      },
    ],
  ] as const;

  it.each(
    MULTIPLE.flatMap(([type, entry, expected]) =>
      LANGUAGES.map((language) => [type, language, entry, expected[language]] as const),
    ),
  )(
    'F14 T076 US5.7, FR-037: %s — ссылка на каждый вишлист в порядке ответа, доступное имя — название (%s)',
    async (_type, language, entry, expected) => {
      await i18n.changeLanguage(language);
      const row = renderEntry(entry);

      expect(linksOf(row)).toEqual(
        WISHLISTS.map((wishlist) => [`/shared/${wishlist.id}`, wishlist.title]),
      );
      for (const { id, title } of WISHLISTS) {
        const link = within(row).getByRole('link', { name: title });
        expect(link.getAttribute('href')).toBe(`/shared/${id}`);
        expectBidiIsolated(title, link);
      }
      // Запись одна: текст, владелец и время не повторяются по числу вишлистов.
      expect(rowText(row).split(expected)).toHaveLength(2);
      expect(rowText(row).split(entry.ownerDisplayName)).toHaveLength(2);
      expect(row.querySelectorAll('time')).toHaveLength(1);
    },
  );

  it('F14 T076 US5.7, FR-037: вишлисты с одинаковым названием — две ссылки на разные адреса', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const wishlists = WISHLISTS.slice(0, 2).map(({ id }) => ({ id, title: 'Книги' }));
    const row = renderEntry(makeUpdatedEntry({ wishlists }));

    expect(linksOf(row)).toEqual(wishlists.map(({ id, title }) => [`/shared/${id}`, title]));
    expect(consoleError).not.toHaveBeenCalled();
  });

  it.each([
    ['иврит', 'אטלס העולם'],
    ['U+202E', '\u202EАтлас'],
    ['разметка', '<b>x</b>'],
  ])(
    'F14 T076 US5.7, FR-043: %s — название каждого вишлиста текстом в своём <bdi>',
    (_title, value) => {
      const titles = [`${value} 1`, 'Дача', `${value} 3`];
      const wishlists = WISHLISTS.map(({ id }, index) => ({ id, title: titles[index] ?? '' }));
      const row = renderEntry(makeRemovedEntry({ wishlists }));

      expect(linksOf(row).map(([, title]) => title)).toEqual(titles);
      for (const title of titles) expectBidiIsolated(title, row);
      expect(row.querySelector('b')).toBeNull();
    },
  );
});
