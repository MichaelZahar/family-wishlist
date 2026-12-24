import type { FeedEntry } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import {
  FEED_PATH,
  FEED_VIEWED_PATH,
  feedHandlers,
  feedResponse,
  makeAddedEntry,
  makeRemovedEntry,
  makeUpdatedEntry,
} from '../test/feed';
import {
  deferredResponse,
  findAlert,
  findButton,
  requestsTo,
  respondInOrder,
  text,
  visibleText,
  type Language,
} from '../test/page';
import { settle } from '../test/reminders';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
} from '../test/render';
import { FeedPage } from './FeedPage';

// F14 T028 · страница «Обновления» `/feed` (US1.7; specs/009-updates-feed/spec.md FR-001, FR-009,
// FR-028, FR-040; contracts/api.md, «Страницы web»; research.md, R-14, R-15). Содержание записи —
// `components/FeedEntryRow.test.tsx`, маршрут — `App.test.tsx`. Данные вымышленные (C14).

const WISHLIST_PAGE = 'страница открытого вишлиста';
const LANGUAGES = ['ru', 'en'] as const;
const TITLE = { ru: 'Обновления', en: 'Updates' };
const EMPTY = { ru: 'Обновлений пока нет', en: 'No updates yet' };
const LOAD_MORE = { ru: 'Показать ещё', en: 'Show more' };

const ADDED = makeAddedEntry();
const UPDATED = makeUpdatedEntry();
const REMOVED = makeRemovedEntry();

function renderFeed(feed: FetchHandler) {
  return renderWithProviders(
    <Routes>
      <Route path="/feed" element={<FeedPage />} />
      <Route path="/shared/:wishlistId" element={<p>{WISHLIST_PAGE}</p>} />
    </Routes>,
    { route: '/feed', handlers: feedHandlers(feed) },
  );
}

function page(entries: FeedEntry[], overrides: Parameters<typeof feedResponse>[1] = {}) {
  return () => jsonResponse(200, feedResponse(entries, overrides));
}

// Записи списка по порядку — названиями вишлистов: у фикстур они разные.
function shownWishlists(): (string | undefined)[] {
  const list = screen.queryAllByRole('list')[0];
  return Array.from(list?.children ?? []).map((row) =>
    within(row as HTMLElement)
      .getAllByRole('link')[0]
      ?.textContent.trim(),
  );
}

async function findEntry(entry: FeedEntry): Promise<HTMLElement> {
  return screen.findByRole('link', { name: entry.wishlists[0]?.title ?? '' });
}

const FAILURES: readonly (readonly [string, string, FetchHandler])[] = [
  ['429 RATE_LIMITED', 'errors.rateLimited', () => errorResponse(429, 'RATE_LIMITED')],
  ['500 INTERNAL_ERROR', 'errors.generic', () => errorResponse(500, 'INTERNAL_ERROR')],
  [
    'сетевая ошибка',
    'errors.generic',
    () => {
      throw new TypeError('Failed to fetch');
    },
  ],
];

describe('F14 T028 FeedPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(LANGUAGES)(
    'F14 T028 FR-001: один h1 с названием страницы; FD-1 — один запрос без cursor (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderFeed(page([ADDED]));

      const heading = await screen.findByRole('heading', { level: 1 });
      expect(heading.textContent.trim()).toBe(TITLE[language]);
      await findEntry(ADDED);
      expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
      expect(requestsTo(fetchMock, 'GET', FEED_PATH).map((request) => request.url.search)).toEqual([
        '',
      ]);
    },
  );

  it('F14 T028 FR-040, R-15: записи — список в порядке ответа; пустого состояния и «Показать ещё» нет', async () => {
    renderFeed(page([ADDED, UPDATED, REMOVED]));

    await findEntry(ADDED);
    expect(shownWishlists()).toEqual(['Книги', 'На Новый год', 'Для дачи']);
    const rows = Array.from(screen.getAllByRole('list')[0]?.children ?? []);
    expect(rows.map((row) => row.tagName)).toEqual(['LI', 'LI', 'LI']);
    expect(visibleText(rows[0]?.textContent)).toContain('Добавлено: «Атлас мира»');
    expect(visibleText(rows[1]?.textContent)).toContain('«Настольная игра». Изменено');
    expect(visibleText(rows[2]?.textContent)).toContain('Желания «Гамак» больше нет');
    expect(screen.queryByText(EMPTY.ru)).toBeNull();
    expect(screen.queryByRole('button', { name: LOAD_MORE.ru })).toBeNull();
  });

  it('F14 T028 FR-008: ссылка записи открывает вишлист', async () => {
    renderFeed(page([ADDED, UPDATED]));

    fireEvent.click(await findEntry(UPDATED));

    expect(await screen.findByText(WISHLIST_PAGE)).toBeDefined();
  });

  it.each(LANGUAGES)(
    'F14 T028 US1.7, FR-009: записей нет — пустое состояние, списка и «Показать ещё» нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderFeed(page([]));

      expect(await screen.findByText(EMPTY[language])).toBeDefined();
      expect(screen.queryAllByRole('listitem')).toHaveLength(0);
      expect(screen.queryByRole('button', { name: LOAD_MORE[language] })).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it('F14 T028 FR-009: до ответа FD-1 пустого состояния нет', async () => {
    const pending = deferredResponse();
    renderFeed(() => pending.promise);

    await screen.findByRole('heading', { level: 1, name: TITLE.ru });
    await settle();
    expect(screen.queryByText(EMPTY.ru)).toBeNull();

    pending.resolve(jsonResponse(200, feedResponse()));
    expect(await screen.findByText(EMPTY.ru)).toBeDefined();
  });

  it.each(LANGUAGES)(
    'F14 T028 FR-040: «Показать ещё» — FD-1 с cursor, записи добавлены под загруженными; при nextCursor: null кнопки нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderFeed(
        respondInOrder(
          page([ADDED, UPDATED], { nextCursor: 'cursor-1' }),
          page([REMOVED], { asOf: null }),
        ),
      );
      await findEntry(ADDED);

      fireEvent.click(await findButton(LOAD_MORE[language]));

      await findEntry(REMOVED);
      expect(shownWishlists()).toEqual(['Книги', 'На Новый год', 'Для дачи']);
      const requests = requestsTo(fetchMock, 'GET', FEED_PATH);
      expect(requests).toHaveLength(2);
      expect([...(requests[1]?.url.searchParams.entries() ?? [])]).toEqual([
        ['cursor', 'cursor-1'],
      ]);
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: LOAD_MORE[language] })).toBeNull();
      });
    },
  );

  it('F14 T028 FR-040: пока следующая страница загружается, повторное нажатие запроса не отправляет', async () => {
    const next = deferredResponse();
    const { fetchMock } = renderFeed(
      respondInOrder(page([ADDED], { nextCursor: 'cursor-1' }), () => next.promise),
    );
    await findEntry(ADDED);

    const button = await findButton(LOAD_MORE.ru);
    fireEvent.click(button);
    await waitFor(() => {
      expect(button.disabled).toBe(true);
    });
    fireEvent.click(button);
    await settle();
    expect(requestsTo(fetchMock, 'GET', FEED_PATH)).toHaveLength(2);

    next.resolve(jsonResponse(200, feedResponse([REMOVED], { asOf: null })));
    await findEntry(REMOVED);
    expect(shownWishlists()).toEqual(['Книги', 'Для дачи']);
  });

  const failuresByLanguage = LANGUAGES.flatMap((language) =>
    FAILURES.map(([title, key, failure]) => [title, language, key, failure] as const),
  );

  it.each(failuresByLanguage)(
    'F14 T028 FR-028, R-14: первая страница — %s (%s): %s в role="alert"; пустого состояния нет, FD-3 не уходит',
    async (_title, language: Language, key, failure) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderFeed(failure);

      await findAlert(text(language, key));
      await settle();
      expect(screen.getAllByRole('alert')).toHaveLength(1);
      expect(screen.getByRole('heading', { level: 1 }).textContent.trim()).toBe(TITLE[language]);
      expect(screen.queryByText(EMPTY[language])).toBeNull();
      expect(screen.queryAllByRole('listitem')).toHaveLength(0);
      expect(requestsTo(fetchMock, 'GET', FEED_PATH)).toHaveLength(1);
      expect(requestsTo(fetchMock, 'PUT', FEED_VIEWED_PATH)).toHaveLength(0);
    },
  );

  it.each(FAILURES)(
    'F14 T028 FR-040, R-14: следующая страница — %s: %s в role="alert", загруженные записи на месте',
    async (_title, key, failure) => {
      const { fetchMock } = renderFeed(
        respondInOrder(page([ADDED, UPDATED], { nextCursor: 'cursor-1' }), () =>
          failure(undefined),
        ),
      );
      await findEntry(ADDED);

      fireEvent.click(await findButton(LOAD_MORE.ru));

      await findAlert(text('ru', key));
      expect(shownWishlists()).toEqual(['Книги', 'На Новый год']);
      expect(screen.queryByText(EMPTY.ru)).toBeNull();
      expect(requestsTo(fetchMock, 'GET', FEED_PATH)).toHaveLength(2);
    },
  );
});
