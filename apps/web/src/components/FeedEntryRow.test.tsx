import { WISH_FIELDS, type FeedEntry } from '@family-wishlist/shared';
import { screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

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
