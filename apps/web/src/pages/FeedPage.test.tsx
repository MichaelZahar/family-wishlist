import type { FeedEntry } from '@family-wishlist/shared';
import { focusManager } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Link, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { meQueryKey, useMe } from '../auth/use-me';
import i18n from '../i18n';
import {
  FEED_PATH,
  FEED_VIEWED_PATH,
  feedHandlers,
  feedResponse,
  FIRST_ME,
  makeAddedEntry,
  makeOpenedEntry,
  makeRemovedEntry,
  makeUpdatedEntry,
  SECOND_ME,
  viewedBodies,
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
import { refocusWindow, settle } from '../test/reminders';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
  type FetchMock,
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
const OPENED = makeOpenedEntry();

function renderFeed(feed: FetchHandler) {
  return renderWithProviders(
    <Routes>
      <Route path="/feed" element={<FeedPage />} />
      <Route path="/shared/:wishlistId" element={<Link to="/feed">{WISHLIST_PAGE}</Link>} />
    </Routes>,
    { route: '/feed', me: FIRST_ME, handlers: feedHandlers(feed) },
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

// Вкладка открыта у А, в другой вкладке того же браузера вошёл Б: сервер отвечает уже по сессии Б,
// вкладка узнаёт о смене по фокусу (`me` E-2). `switchUser` ждёт ответа E-2 с Б.
function renderSharedBrowser(feeds: { first: FetchHandler; second: FetchHandler }) {
  let me = FIRST_ME;
  // `me` в приложении держит `RequireAuth`.
  function Session() {
    useMe();
    return <FeedPage />;
  }
  const result = renderWithProviders(<Session />, {
    route: '/feed',
    handlers: {
      ...feedHandlers((init, url) => (me === FIRST_ME ? feeds.first : feeds.second)(init, url)),
      'GET /api/me': () => jsonResponse(200, me),
    },
  });
  async function switchUser() {
    me = SECOND_ME;
    refocusWindow();
    await waitFor(() => {
      expect(result.queryClient.getQueryData(meQueryKey)).toEqual(SECOND_ME);
    });
  }
  return { ...result, switchUser };
}

function feedSearches(fetchMock: FetchMock): string[] {
  return requestsTo(fetchMock, 'GET', FEED_PATH).map((request) => request.url.search);
}

// F14 T055-1 · находка SR-3 (FR-015, N-SEC-02; research.md, R-14, «Профиль в ключе»).
describe('F14 T055-1 FeedPage: в другой вкладке вошёл другой пользователь', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  it('F14 T055-1 SR-3: записи и «Показать ещё» А исчезают до ответа FD-1; затем — лента Б, её «Показать ещё» — по курсору Б', async () => {
    const second = deferredResponse();
    const { fetchMock, switchUser } = renderSharedBrowser({
      first: page([ADDED, UPDATED], { nextCursor: 'cursor-first' }),
      second: respondInOrder(() => second.promise, page([OPENED], { asOf: null })),
    });
    await findEntry(ADDED);

    await switchUser();
    await waitFor(() => {
      expect(shownWishlists()).toEqual([]);
    });
    expect(screen.queryByRole('button', { name: LOAD_MORE.ru })).toBeNull();
    expect(screen.queryByText(EMPTY.ru)).toBeNull();
    expect(screen.getByRole('status').textContent).toBe(text('ru', 'app.loading'));

    second.resolve(jsonResponse(200, feedResponse([REMOVED], { nextCursor: 'cursor-second' })));
    await findEntry(REMOVED);
    expect(shownWishlists()).toEqual(['Для дачи']);

    fireEvent.click(await findButton(LOAD_MORE.ru));
    await findEntry(OPENED);
    expect(shownWishlists()).toEqual(['Для дачи', 'Для кухни']);
    expect(feedSearches(fetchMock)).toEqual(['', '', '?cursor=cursor-second']);
  });

  it('F14 T055-1 SR-3: ответ «Показать ещё», начатый при А, в ленте Б не появляется', async () => {
    const next = deferredResponse();
    const { fetchMock, switchUser } = renderSharedBrowser({
      first: respondInOrder(page([ADDED], { nextCursor: 'cursor-first' }), () => next.promise),
      second: page([REMOVED]),
    });
    await findEntry(ADDED);
    fireEvent.click(await findButton(LOAD_MORE.ru));
    await waitFor(() => {
      expect(feedSearches(fetchMock)).toHaveLength(2);
    });

    await switchUser();
    await findEntry(REMOVED);
    next.resolve(jsonResponse(200, feedResponse([UPDATED], { asOf: null })));
    await settle();

    expect(shownWishlists()).toEqual(['Для дачи']);
    expect(feedSearches(fetchMock)).toEqual(['', '?cursor=cursor-first', '']);
  });
});

// F14 T062 · пометка «Новое» (US3.2, US3.3; spec.md FR-026, FR-027; research.md, R-14, R-15).
// Пометка — отдельный элемент записи с текстом `feed.new`, доступный скринридеру.
describe('F14 T062 FeedPage: новые записи', () => {
  const NEW = { ru: 'Новое', en: 'New' };
  // Позже всех фикстур.
  const LATEST = '2027-02-14T10:00:00.000Z';

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  // Названия вишлистов записей с пометкой.
  function markedWishlists(language: Language = 'ru'): (string | undefined)[] {
    return screen.queryAllByText(NEW[language]).map((mark) => {
      expect(mark.closest('[aria-hidden="true"]')).toBeNull();
      const row = mark.closest('li');
      expect(row, 'пометка вне записи').not.toBeNull();
      return within(row as HTMLElement)
        .getAllByRole('link')[0]
        ?.textContent.trim();
    });
  }

  it.each(LANGUAGES)(
    'F14 T062 US3.2, FR-026: помечена только запись позже viewedAt; время, равное viewedAt, — не новое (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderFeed(page([ADDED, UPDATED, REMOVED], { viewedAt: UPDATED.time }));
      await findEntry(ADDED);

      expect(markedWishlists(language)).toEqual(['Книги']);
    },
  );

  it('F14 T062 FR-026: разница в 1 мс — запись новая', async () => {
    renderFeed(page([ADDED], { viewedAt: '2027-02-14T09:30:00.119Z' }));
    await findEntry(ADDED);

    expect(markedWishlists()).toEqual(['Книги']);
  });

  it('F14 T062 FR-026: viewedAt null — помечены все, в том числе «Вам открыли вишлист»', async () => {
    renderFeed(page([ADDED, UPDATED, REMOVED, OPENED], { viewedAt: null }));
    await findEntry(ADDED);

    expect(markedWishlists()).toEqual(['Книги', 'На Новый год', 'Для дачи', 'Для кухни']);
  });

  // `viewedAt` второй страницы уже сдвинут FD-3 и для пометок не берётся.
  it.each([
    ['прежняя отметка', REMOVED.time, LATEST, ['Книги', 'На Новый год']],
    ['null', null, LATEST, ['Книги', 'На Новый год', 'Для дачи']],
    ['отметка позже записей', LATEST, null, []],
  ])(
    'F14 T062 US3.2, FR-027, R-14: вторая страница — по viewedAt первой (%s)',
    async (_title, viewedAt, nextViewedAt, expected) => {
      renderFeed(
        respondInOrder(
          page([ADDED], { nextCursor: 'cursor-1', viewedAt }),
          page([UPDATED, REMOVED], { asOf: null, viewedAt: nextViewedAt }),
        ),
      );
      await findEntry(ADDED);
      fireEvent.click(await findButton(LOAD_MORE.ru));
      await findEntry(REMOVED);

      expect(markedWishlists()).toEqual(expected);
    },
  );

  it('F14 T062 FR-027: пометки держатся после FD-3 и возврата фокуса; FD-1 не повторяется', async () => {
    const { fetchMock } = renderFeed(
      respondInOrder(
        page([ADDED, UPDATED], { viewedAt: null }),
        page([ADDED, UPDATED], { viewedAt: LATEST }),
      ),
    );
    await findEntry(ADDED);
    await waitFor(() => {
      expect(viewedBodies(fetchMock)).toHaveLength(1);
    });
    await settle();
    expect(markedWishlists()).toEqual(['Книги', 'На Новый год']);

    refocusWindow();
    await settle();
    expect(markedWishlists()).toEqual(['Книги', 'На Новый год']);
    expect(feedSearches(fetchMock)).toEqual(['']);
  });

  it('F14 T062 US3.3, FR-027: после ухода со страницы и возврата пометок нет', async () => {
    renderFeed(
      respondInOrder(
        page([ADDED, UPDATED], { viewedAt: null }),
        page([ADDED, UPDATED], { viewedAt: LATEST }),
      ),
    );
    await findEntry(ADDED);
    expect(markedWishlists()).toEqual(['Книги', 'На Новый год']);

    fireEvent.click(await findEntry(ADDED));
    const back = await screen.findByText(WISHLIST_PAGE);
    await settle();
    fireEvent.click(back);

    await findEntry(ADDED);
    expect(markedWishlists()).toEqual([]);
  });

  it('F14 T062 SR-3, FR-026: me сменился — пометки по viewedAt Б', async () => {
    const { switchUser } = renderSharedBrowser({
      first: page([ADDED, UPDATED], { viewedAt: null }),
      second: page([ADDED, REMOVED], { viewedAt: REMOVED.time }),
    });
    await findEntry(UPDATED);
    expect(markedWishlists()).toEqual(['Книги', 'На Новый год']);

    await switchUser();
    await findEntry(REMOVED);
    expect(markedWishlists()).toEqual(['Книги']);
  });
});

// F14 T085 · длинная лента (US6.1, US6.2; spec.md FR-040, SC-008; research.md, R-8, R-14): страницы
// по 50 и повтор записи по `id` — после частичного отзыва время записи уменьшается, и она приходит
// второй раз. Показано последнее вхождение, на своём месте. Повтор убирает T090.
describe('F14 T085 FeedPage: следующие страницы', () => {
  // Время повтора: раньше REMOVED, как у записи второй страницы.
  const REPEAT_TIME = '2027-02-10T08:00:00.000Z';
  // UPDATED после отзыва одного из вишлистов: меньше полей, прежнее время. Вишлист — другой, чтобы
  // отличить вхождения.
  const REPEATED = makeUpdatedEntry({
    time: REPEAT_TIME,
    wishlists: [{ id: '00000000-0000-4000-8000-000000001451', title: 'Подарки' }],
    changedFields: ['price'],
  });

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function rows(): HTMLElement[] {
    return Array.from(document.querySelector('ul')?.children ?? []) as HTMLElement[];
  }

  // Быстрее `shownWishlists`: на 120 записях запросы по роли заметно замедляют тест.
  function rowWishlists(): (string | undefined)[] {
    return rows().map((row) => row.querySelector('a')?.textContent.trim());
  }

  function markedRows(): (string | undefined)[] {
    return rows()
      .filter((row) => within(row).queryByText('Новое'))
      .map((row) => row.querySelector('a')?.textContent.trim());
  }

  async function loadMore() {
    fireEvent.click(await findButton(LOAD_MORE.ru));
  }

  it('F14 T085 US6.1, FR-040, SC-008: 120 записей — 50, 100, 120 по порядку, каждая один раз; на последней странице кнопки нет', async () => {
    const start = Date.parse('2027-02-14T09:30:00.000Z');
    const entries = Array.from({ length: 120 }, (_, index) => {
      const suffix = String(index).padStart(3, '0');
      return makeAddedEntry({
        id: `00000000-0000-4000-8000-000000015${suffix}`,
        time: new Date(start - index * 60_000).toISOString(),
        wishlists: [
          { id: `00000000-0000-4000-8000-000000016${suffix}`, title: `Вишлист ${suffix}` },
        ],
      });
    });
    const titles = entries.map((entry) => entry.wishlists[0]?.title);
    const { fetchMock } = renderFeed(
      respondInOrder(
        page(entries.slice(0, 50), { nextCursor: 'cursor-1' }),
        page(entries.slice(50, 100), { nextCursor: 'cursor-2', asOf: null }),
        page(entries.slice(100), { asOf: null }),
      ),
    );

    await waitFor(() => {
      expect(rowWishlists()).toEqual(titles.slice(0, 50));
    });
    await loadMore();
    await waitFor(() => {
      expect(rowWishlists()).toEqual(titles.slice(0, 100));
    });
    await loadMore();
    await waitFor(() => {
      expect(rowWishlists()).toEqual(titles);
    });

    expect(screen.queryByRole('button', { name: LOAD_MORE.ru })).toBeNull();
    expect(feedSearches(fetchMock)).toEqual(['', '?cursor=cursor-1', '?cursor=cursor-2']);
  });

  it('F14 T085 US6.2, FR-040, R-8: запись пришла второй раз — показана один раз, последним вхождением на его месте', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    renderFeed(
      respondInOrder(
        page([ADDED, UPDATED, REMOVED], { nextCursor: 'cursor-1' }),
        page([REPEATED, OPENED], { asOf: null }),
      ),
    );
    await findEntry(UPDATED);
    expect(rowWishlists()).toEqual(['Книги', 'На Новый год', 'Для дачи']);

    await loadMore();
    await findEntry(OPENED);

    expect(rowWishlists()).toEqual(['Книги', 'Для дачи', 'Подарки', 'Для кухни']);
    const repeated = rows()[2];
    expect(visibleText(repeated?.textContent)).toContain('«Настольная игра». Изменено: цена');
    expect(repeated?.querySelector('time')?.getAttribute('datetime')).toBe(REPEAT_TIME);
    // Одинаковых ключей React нет.
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('F14 T085 FR-040, R-8: запись пришла на первой и третьей странице — показана один раз, на третьей', async () => {
    renderFeed(
      respondInOrder(
        page([UPDATED, ADDED], { nextCursor: 'cursor-1' }),
        page([REMOVED], { nextCursor: 'cursor-2', asOf: null }),
        page([REPEATED], { asOf: null }),
      ),
    );
    await findEntry(ADDED);
    await loadMore();
    await findEntry(REMOVED);
    expect(rowWishlists()).toEqual(['На Новый год', 'Книги', 'Для дачи']);

    await loadMore();
    await screen.findByRole('link', { name: 'Подарки' });

    expect(rowWishlists()).toEqual(['Книги', 'Для дачи', 'Подарки']);
  });

  // `viewedAt` второй страницы уже сдвинут FD-3 (R-14): в каждом случае он дал бы другую пометку.
  it.each([
    ['позже viewedAt — новая', '2027-02-09T00:00:00.000Z', '2027-02-14T10:00:00.000Z', true],
    ['равно viewedAt — не новая', REPEAT_TIME, null, false],
    ['первое вхождение позже viewedAt, последнее раньше — не новая', REMOVED.time, null, false],
  ])(
    'F14 T085 R-8, R-14, FR-026: пометка повтора — по времени последнего вхождения и viewedAt первой страницы (%s)',
    async (_title, viewedAt, nextViewedAt, isNew) => {
      renderFeed(
        respondInOrder(
          page([ADDED, UPDATED], { nextCursor: 'cursor-1', viewedAt }),
          page([REPEATED], { asOf: null, viewedAt: nextViewedAt }),
        ),
      );
      await findEntry(UPDATED);
      expect(markedRows()).toEqual(['Книги', 'На Новый год']);

      await loadMore();
      await screen.findByRole('link', { name: 'Подарки' });

      expect(rowWishlists()).toEqual(['Книги', 'Подарки']);
      expect(markedRows()).toEqual(isNew ? ['Книги', 'Подарки'] : ['Книги']);
    },
  );
});
