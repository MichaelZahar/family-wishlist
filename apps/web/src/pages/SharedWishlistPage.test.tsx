import {
  recipientWishlistPageSchema,
  type SharedReservation,
  type RecipientWishlistPage as PageData,
  type SharedWishlistsResponse,
} from '@family-wishlist/shared';
import { focusManager, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useFeedCount } from '../api/feed';
import { sharedWishlistQueryKey, sharedWishlistsQueryKey } from '../api/query-keys';
import { useReminders } from '../api/reminders';
import { App } from '../App';
import i18n from '../i18n';
import { FEED_COUNT_PATH, FEED_COUNT_ROUTE, feedCountHandler, FIRST_ME } from '../test/feed';
import {
  deferredResponse,
  eventDateText,
  expectBidiIsolated,
  findAlert,
  findButton,
  findDialog,
  jsonBody,
  queryDialog,
  requestsTo,
  respondInOrder,
  text,
  visibleText,
  writeRequests,
  type Language,
} from '../test/page';
import { CHILDREN_ROUTE, childrenHandler } from '../test/profiles';
import {
  makeReminder,
  refocusWindow,
  REMINDERS_PATH,
  REMINDERS_ROUTE,
  remindersHandler,
  settle,
} from '../test/reminders';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  stubFetch,
  type FetchHandlers,
} from '../test/render';
import {
  cancelRoute,
  gifted,
  mine,
  noContentResponse,
  RESERVATION_ID,
  RESERVE_PATH,
  RESERVE_ROUTE,
  reservationsHandler,
  reservationsResponse,
  sharedReservationsPath,
  sharedReservationsRoute,
  taken,
} from '../test/reservations';
import { openOtherTab } from '../test/session-channel';
import { SharedWishlistPage } from './SharedWishlistPage';

// F5 T023 · User Story 1 (сценарии 3, 4, 7), страница открытого вишлиста `/shared/:wishlistId`: SH-2
// `GET /api/shared-wishlists/:wishlistId`, первая страница (FR-010…FR-012, FR-015; contracts/api.md,
// «Страницы web», «Ключи i18n»; research.md R-17; S-10). Компонент: `<SharedWishlistPage />`;
// заголовок и желания — `SharedWishlistView`, строки — `SharedWishRow` (`<li>`). «Показать ещё» и
// `404` — US5, US7. Данные вымышленные (C14).

const WISHLIST_ID = '00000000-0000-4000-8000-000000000951';
const PAGE_PATH = `/api/shared-wishlists/${WISHLIST_ID}`;
// F6: страница запрашивает SH-3; в тестах F5 и F15 все желания свободны.
const NO_RESERVATIONS: FetchHandlers = {
  [sharedReservationsRoute(WISHLIST_ID)]: reservationsHandler(),
};

const PAGE: PageData = recipientWishlistPageSchema.parse({
  wishlist: {
    title: 'На день рождения',
    ownerDisplayName: 'Анна',
    event: { title: 'День рождения Анны', date: '1990-06-15', yearly: true },
    archived: false,
  },
  // Порядок ответа — порядок вишлиста (position).
  wishes: [
    {
      id: '00000000-0000-4000-8000-000000000961',
      title: 'Наушники',
      description: 'Беспроводные',
      url: 'https://shop.example.test/item/1',
      price: '12990.00',
      currency: 'RUB',
      imageUrl: 'https://img.example.test/1.jpg',
      store: 'Магазин',
    },
    {
      id: '00000000-0000-4000-8000-000000000962',
      title: 'Что-нибудь к чаю',
      description: null,
      url: null,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
    },
    {
      id: '00000000-0000-4000-8000-000000000963',
      title: 'Книга',
      description: null,
      url: null,
      price: '990.00',
      currency: 'RUB',
      imageUrl: null,
      store: null,
    },
  ],
  nextCursor: null,
});

const EMPTY: PageData = {
  wishlist: { title: 'Пока пусто', ownerDisplayName: 'Анна', event: null, archived: false },
  wishes: [],
  nextCursor: null,
};

function TestRoutes() {
  return (
    <Routes>
      <Route path="/shared/:wishlistId" element={<SharedWishlistPage />} />
    </Routes>
  );
}

function renderPage(page: PageData) {
  return renderWithProviders(<TestRoutes />, {
    route: `/shared/${WISHLIST_ID}`,
    handlers: { ...NO_RESERVATIONS, [`GET ${PAGE_PATH}`]: () => jsonResponse(200, page) },
  });
}

function ownerText(language: Language, name: string): string {
  return text(language, 'shared.owner').replace('{{name}}', name);
}

function rowTitles(): string[] {
  return screen
    .getAllByRole('listitem')
    .map((item) => PAGE.wishes.find((wish) => item.textContent.includes(wish.title))?.title ?? '');
}

describe('SharedWishlistPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F5 T023 FR-010, ✅ Q-59: название (h1), shared.owner с именем владельца, событие через EventDate с пометкой ежегодного; первая страница SH-2 — без cursor (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderPage(PAGE);

      expect(
        await screen.findByRole('heading', { level: 1, name: 'На день рождения' }),
      ).toBeDefined();
      const body = visibleText(document.body.textContent);
      expect(body).toContain(ownerText(language, 'Анна'));
      expect(body).toContain('День рождения Анны');
      expect(body).toContain(eventDateText(language, '1990-06-15', true));
      expect(body).toContain(text(language, 'events.yearly'));
      const requests = requestsTo(fetchMock, 'GET', PAGE_PATH);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url.searchParams.has('cursor')).toBe(false);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('F5 T023 FR-010, FR-011: строки SharedWishRow в порядке ответа; поля строки — картинка, цена, ссылка', async () => {
    renderPage(PAGE);
    await screen.findByText('Наушники');

    expect(rowTitles()).toEqual(['Наушники', 'Что-нибудь к чаю', 'Книга']);
    const first = screen.getAllByRole('listitem')[0] as HTMLElement;
    expect(first.querySelector('img')?.getAttribute('loading')).toBe('lazy');
    expect(first.querySelector('img')?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(first.querySelector('a[target="_blank"]')?.getAttribute('href')).toBe(
      'https://shop.example.test/item/1',
    );
    expect(
      within(first).getByRole('button', { name: text('ru', 'shared.wish.showDescription') }),
    ).toBeDefined();
    expect(screen.queryByText(text('ru', 'shared.view.empty'))).toBeNull();
  });

  it('F5 T023 FR-011, FR-015: ссылок на /wishes/:wishId и /wishlists, действий изменения нет; без nextCursor кнопки shared.view.loadMore нет', async () => {
    const { fetchMock } = renderPage(PAGE);
    await screen.findByText('Наушники');

    expect(document.querySelector('a[href^="/wishes"]')).toBeNull();
    expect(document.querySelector('a[href^="/wishlists"]')).toBeNull();
    for (const key of [
      'wishlists.view.edit',
      'wishlists.view.delete',
      'wishlists.view.removeWish',
      'wishlists.view.addWishes',
      'wishes.view.edit',
      'wishes.view.delete',
      'shared.view.loadMore',
    ]) {
      expect(screen.queryByRole('button', { name: text('ru', key) })).toBeNull();
      expect(screen.queryByRole('link', { name: text('ru', key) })).toBeNull();
    }
    expect(requestsTo(fetchMock, 'GET', PAGE_PATH)).toHaveLength(1);
  });

  it.each(['ru', 'en'] as const)(
    'F5 T023 FR-015, US1 сценарий 7: пустой вишлист — название, имя владельца и shared.view.empty; строк и действий изменения нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderPage(EMPTY);

      expect(await screen.findByText(text(language, 'shared.view.empty'))).toBeDefined();
      expect(screen.getByRole('heading', { level: 1, name: 'Пока пусто' })).toBeDefined();
      expect(visibleText(document.body.textContent)).toContain(ownerText(language, 'Анна'));
      expect(screen.queryAllByRole('listitem')).toHaveLength(0);
      expect(screen.queryAllByRole('button')).toHaveLength(0);
      expect(document.querySelector('a[href^="/wishlists"]')).toBeNull();
    },
  );

  // F5 T033 · User Story 2 (FR-042, R-17; contracts/api.md, «Страницы web»; Edge Cases «Доступ
  // отозван, пока страница вишлиста у получателя открыта»): `404` SH-2 — текст
  // `shared.view.unavailable`, ссылка `shared.view.backToList` на `/shared`, данных вишлиста нет,
  // кэш «Открытые мне» `['shared']` инвалидирован.
  describe('404 SH-2 (T033)', () => {
    const SHARED_LIST: SharedWishlistsResponse = {
      wishlists: [
        { id: WISHLIST_ID, title: 'На день рождения', ownerDisplayName: 'Анна', event: null },
      ],
      nextCursor: null,
    };

    // Кэш «Открытые мне» до ответа SH-2: после 404 его запись должна стать инвалидированной.
    function seedSharedList(queryClient: QueryClient) {
      queryClient.setQueryData(sharedWishlistsQueryKey, {
        pages: [SHARED_LIST],
        pageParams: [undefined],
      });
      expect(queryClient.getQueryState(sharedWishlistsQueryKey)?.isInvalidated).toBe(false);
    }

    async function expectUnavailable(language: Language, queryClient: QueryClient) {
      expect(await screen.findByText(text(language, 'shared.view.unavailable'))).toBeDefined();
      const back = screen.getByRole('link', { name: text(language, 'shared.view.backToList') });
      expect(back.getAttribute('href')).toBe('/shared');
      // Данных вишлиста нет: ни названия, ни имени владельца, ни желаний.
      const body = visibleText(document.body.textContent);
      expect(body).not.toContain('На день рождения');
      expect(body).not.toContain(ownerText(language, 'Анна'));
      for (const wish of PAGE.wishes) expect(body).not.toContain(wish.title);
      expect(screen.queryAllByRole('listitem')).toHaveLength(0);
      expect(screen.queryByText(text(language, 'shared.view.empty'))).toBeNull();
      await waitFor(() => {
        expect(queryClient.getQueryState(sharedWishlistsQueryKey)?.isInvalidated).toBe(true);
      });
    }

    it.each(['ru', 'en'] as const)(
      "F5 T033 FR-042, R-17: ответ SH-2 — 404 → shared.view.unavailable, ссылка shared.view.backToList на /shared, данных нет, ['shared'] инвалидирован (%s)",
      async (language) => {
        await i18n.changeLanguage(language);
        const { queryClient, fetchMock } = renderWithProviders(<TestRoutes />, {
          route: `/shared/${WISHLIST_ID}`,
          handlers: {
            ...NO_RESERVATIONS,
            [`GET ${PAGE_PATH}`]: () => errorResponse(404, 'NOT_FOUND'),
          },
        });
        seedSharedList(queryClient);

        await expectUnavailable(language, queryClient);
        expect(writeRequests(fetchMock)).toEqual([]);
      },
    );

    it("F5 T033 Edge Cases: доступ отозван при открытой странице — повторный SH-2 → 404: загруженные желания скрыты, shared.view.unavailable, ['shared'] инвалидирован", async () => {
      let status = 200;
      const { queryClient } = renderWithProviders(<TestRoutes />, {
        route: `/shared/${WISHLIST_ID}`,
        handlers: {
          ...NO_RESERVATIONS,
          [`GET ${PAGE_PATH}`]: () =>
            status === 200 ? jsonResponse(200, PAGE) : errorResponse(404, 'NOT_FOUND'),
        },
      });
      await screen.findByText('Наушники');
      seedSharedList(queryClient);

      status = 404;
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: sharedWishlistQueryKey(WISHLIST_ID) });
      });

      await expectUnavailable('ru', queryClient);
    });

    // F15 T074 (specs/008-event-reminders/research.md, R-9): вишлист закрыт — напоминание о нём
    // устарело. Счётчик `Layout` остаётся на странице, здесь его заменяет `ReminderCount`.
    function ReminderCount() {
      const { data } = useReminders();
      return <output data-testid="reminders">{data?.reminders.length ?? 'нет данных'}</output>;
    }

    it.each([
      ['первый SH-2', false],
      ['повторный SH-2 при открытой странице', true],
    ])(
      'F15 T074 R-9: %s — 404 → RM-1 запрошен снова один раз, данные новые',
      async (_title, opened) => {
        const denied = deferredResponse();
        const { queryClient, fetchMock } = renderWithProviders(
          <>
            <ReminderCount />
            <TestRoutes />
          </>,
          {
            route: `/shared/${WISHLIST_ID}`,
            handlers: {
              ...NO_RESERVATIONS,
              [`GET ${PAGE_PATH}`]: respondInOrder(
                ...(opened ? [() => jsonResponse(200, PAGE)] : []),
                () => denied.promise,
              ),
              [REMINDERS_ROUTE]: respondInOrder(
                () => remindersHandler(makeReminder())(undefined),
                () => remindersHandler()(undefined),
              ),
            },
          },
        );
        const count = () => screen.getByTestId('reminders').textContent;
        await waitFor(() => {
          expect(count()).toBe('1');
        });
        if (opened) {
          await screen.findByText('Наушники');
          act(() => {
            void queryClient.refetchQueries({ queryKey: sharedWishlistQueryKey(WISHLIST_ID) });
          });
        }
        expect(requestsTo(fetchMock, 'GET', REMINDERS_PATH)).toHaveLength(1);

        denied.resolve(errorResponse(404, 'NOT_FOUND'));
        await screen.findByText(text('ru', 'shared.view.unavailable'));

        await waitFor(() => {
          expect(count()).toBe('0');
        });
        await settle();
        expect(requestsTo(fetchMock, 'GET', REMINDERS_PATH)).toHaveLength(2);
      },
    );

    // F14 T061 (specs/009-updates-feed/research.md, R-14): записи закрытого вишлиста из ленты исчезли,
    // счётчик устарел. `Layout` здесь заменяет `NewCount`.
    function NewCount() {
      const { data } = useFeedCount();
      return <output data-testid="new-count">{data?.count ?? 'нет данных'}</output>;
    }

    it.each([
      ['первый SH-2', false],
      ['повторный SH-2 при открытой странице', true],
    ])(
      'F14 T061 R-14, FR-029: %s — 404 → FD-2 запрошен снова один раз, число новое',
      async (_title, opened) => {
        const denied = deferredResponse();
        const { queryClient, fetchMock } = renderWithProviders(
          <>
            <NewCount />
            <TestRoutes />
          </>,
          {
            route: `/shared/${WISHLIST_ID}`,
            me: FIRST_ME,
            handlers: {
              [`GET ${PAGE_PATH}`]: respondInOrder(
                ...(opened ? [() => jsonResponse(200, PAGE)] : []),
                () => denied.promise,
              ),
              [FEED_COUNT_ROUTE]: respondInOrder(
                () => feedCountHandler(1)(undefined),
                () => feedCountHandler(0)(undefined),
              ),
            },
          },
        );
        const count = () => screen.getByTestId('new-count').textContent;
        await waitFor(() => {
          expect(count()).toBe('1');
        });
        if (opened) {
          await screen.findByText('Наушники');
          act(() => {
            void queryClient.refetchQueries({ queryKey: sharedWishlistQueryKey(WISHLIST_ID) });
          });
        }
        expect(requestsTo(fetchMock, 'GET', FEED_COUNT_PATH)).toHaveLength(1);

        denied.resolve(errorResponse(404, 'NOT_FOUND'));
        await screen.findByText(text('ru', 'shared.view.unavailable'));

        await waitFor(() => {
          expect(count()).toBe('0');
        });
        await settle();
        expect(requestsTo(fetchMock, 'GET', FEED_COUNT_PATH)).toHaveLength(2);
      },
    );
  });

  it('F5 T023 S-10, R-17: в SharedWishlistView имя владельца и название вишлиста с U+202E — в <bdi> или с unicode-bidi: isolate', async () => {
    const title = '‮На праздник';
    const owner = '‮Анна';
    renderPage({
      ...EMPTY,
      wishlist: { title, ownerDisplayName: owner, event: null, archived: false },
    });

    await screen.findByText(text('ru', 'shared.view.empty'));
    expectBidiIsolated(title);
    expectBidiIsolated(owner);
  });
});

// F5 T065 · User Story 7, «Показать ещё» на странице открытого вишлиста (FR-036; contracts/api.md,
// «Страницы web» → `/shared/:wishlistId`: «Показать ещё», склейка страниц без повторов по `id`,
// последнее вхождение; `404` следующей страницы — как `404` SH-2, загруженные желания скрыты;
// F4 R-5; R-17). Следующая страница SH-2 — `?cursor=<nextCursor>`. Данные вымышленные (C14).
describe('SharedWishlistPage F5 T065: следующие страницы (FR-036)', () => {
  const CURSOR_1 = 'sh2-cursor-1';
  const CURSOR_2 = 'sh2-cursor-2';
  const HEADER = {
    title: 'Большой вишлист',
    ownerDisplayName: 'Анна',
    event: null,
    archived: false,
  };

  function wish(n: number, title: string) {
    return {
      id: `00000000-0000-4000-8000-0000000009${String(n).padStart(2, '0')}`,
      title,
      description: null,
      url: null,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
    };
  }

  const HEADPHONES = wish(71, 'Наушники');
  const BOOK = wish(72, 'Книга');
  const KETTLE = wish(73, 'Чайник');
  const LAMP = wish(74, 'Лампа');
  const ALL = [HEADPHONES, BOOK, KETTLE, LAMP];

  function page(wishes: ReturnType<typeof wish>[], nextCursor: string | null): PageData {
    return recipientWishlistPageSchema.parse({ wishlist: HEADER, wishes, nextCursor });
  }

  function renderPaged(...responses: (() => Response | Promise<Response>)[]) {
    return renderWithProviders(<TestRoutes />, {
      route: `/shared/${WISHLIST_ID}`,
      handlers: { ...NO_RESERVATIONS, [`GET ${PAGE_PATH}`]: respondInOrder(...responses) },
    });
  }

  function titles(): string[] {
    return screen
      .getAllByRole('listitem')
      .map((item) => ALL.find((one) => item.textContent.includes(one.title))?.title ?? '');
  }

  function queryLoadMore(language: Language = 'ru'): HTMLElement | null {
    return screen.queryByRole('button', { name: text(language, 'shared.view.loadMore') });
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F5 T065 FR-036: при nextCursor — кнопка shared.view.loadMore; нажатие — SH-2 с cursor, желания добавлены под загруженными; при nextCursor: null кнопки нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderPaged(
        () => jsonResponse(200, page([HEADPHONES, BOOK], CURSOR_1)),
        () => jsonResponse(200, page([KETTLE, LAMP], null)),
      );
      await screen.findByText(HEADPHONES.title);

      fireEvent.click(await findButton(text(language, 'shared.view.loadMore')));

      await screen.findByText(LAMP.title);
      expect(titles()).toEqual([HEADPHONES.title, BOOK.title, KETTLE.title, LAMP.title]);
      expect(screen.getAllByRole('heading', { level: 1, name: HEADER.title })).toHaveLength(1);
      const requests = requestsTo(fetchMock, 'GET', PAGE_PATH);
      expect(requests).toHaveLength(2);
      expect(requests[0]?.url.search).toBe('');
      expect([...(requests[1]?.url.searchParams.entries() ?? [])]).toEqual([['cursor', CURSOR_1]]);
      await waitFor(() => {
        expect(queryLoadMore(language)).toBeNull();
      });
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('F5 T065 FR-036: во время загрузки кнопка shared.view.loadMore недоступна, повторного запроса нет; после ответа с nextCursor — доступна и запрашивает его', async () => {
    const second = deferredResponse();
    const { fetchMock } = renderPaged(
      () => jsonResponse(200, page([HEADPHONES], CURSOR_1)),
      () => second.promise,
      () => jsonResponse(200, page([KETTLE], null)),
    );
    await screen.findByText(HEADPHONES.title);

    const button = await findButton(text('ru', 'shared.view.loadMore'));
    fireEvent.click(button);

    await waitFor(() => {
      expect(button.disabled).toBe(true);
    });
    fireEvent.click(button);
    expect(requestsTo(fetchMock, 'GET', PAGE_PATH)).toHaveLength(2);

    second.resolve(jsonResponse(200, page([BOOK], CURSOR_2)));
    await screen.findByText(BOOK.title);
    await waitFor(() => {
      expect(button.disabled).toBe(false);
    });

    fireEvent.click(button);
    await screen.findByText(KETTLE.title);
    const requests = requestsTo(fetchMock, 'GET', PAGE_PATH);
    expect(requests).toHaveLength(3);
    expect([...(requests[2]?.url.searchParams.entries() ?? [])]).toEqual([['cursor', CURSOR_2]]);
    expect(titles()).toEqual([HEADPHONES.title, BOOK.title, KETTLE.title]);
  });

  it('F5 T065 FR-036, F4 R-5: желание, пришедшее повторно на следующей странице, показано один раз — на последнем месте', async () => {
    renderPaged(
      () => jsonResponse(200, page([HEADPHONES, BOOK, KETTLE], CURSOR_1)),
      () => jsonResponse(200, page([LAMP, BOOK], null)),
    );
    await screen.findByText(HEADPHONES.title);

    fireEvent.click(await findButton(text('ru', 'shared.view.loadMore')));

    await screen.findByText(LAMP.title);
    await waitFor(() => {
      expect(titles()).toEqual([HEADPHONES.title, KETTLE.title, LAMP.title, BOOK.title]);
    });
    expect(screen.getAllByText(BOOK.title)).toHaveLength(1);
  });

  it.each(['ru', 'en'] as const)(
    "F5 T065 FR-036, «Страницы web», R-17: 404 следующей страницы SH-2 — shared.view.unavailable и ссылка на /shared; загруженные желания и данные вишлиста скрыты; ['shared'] инвалидирован (%s)",
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock, queryClient } = renderPaged(
        () => jsonResponse(200, page([HEADPHONES, BOOK], CURSOR_1)),
        () => errorResponse(404, 'NOT_FOUND'),
      );
      await screen.findByText(HEADPHONES.title);
      queryClient.setQueryData(sharedWishlistsQueryKey, {
        pages: [{ wishlists: [], nextCursor: null }],
        pageParams: [undefined],
      });

      fireEvent.click(await findButton(text(language, 'shared.view.loadMore')));

      expect(await screen.findByText(text(language, 'shared.view.unavailable'))).toBeDefined();
      const back = screen.getByRole('link', { name: text(language, 'shared.view.backToList') });
      expect(back.getAttribute('href')).toBe('/shared');
      const body = visibleText(document.body.textContent);
      expect(body).not.toContain(HEADER.title);
      expect(body).not.toContain(ownerText(language, 'Анна'));
      expect(body).not.toContain(HEADPHONES.title);
      expect(body).not.toContain(BOOK.title);
      expect(screen.queryAllByRole('listitem')).toHaveLength(0);
      expect(queryLoadMore(language)).toBeNull();
      const requests = requestsTo(fetchMock, 'GET', PAGE_PATH);
      expect(requests).toHaveLength(2);
      expect([...(requests[1]?.url.searchParams.entries() ?? [])]).toEqual([['cursor', CURSOR_1]]);
      await waitFor(() => {
        expect(queryClient.getQueryState(sharedWishlistsQueryKey)?.isInvalidated).toBe(true);
      });
    },
  );
});

// F6 T028 · брони на странице открытого вишлиста (specs/010-reservations/spec.md US1.1, US1.3, US1.7,
// FR-005…FR-007, FR-052; contracts/api.md, «Страницы web», «Итог действия и фокус»; research.md,
// R-12). Данные вымышленные (C14).
//
// Интерфейс (реализует T032): страница запрашивает SH-3 один раз на вишлист; `role="status"` — один
// на страницу, вне строк; сообщение об ошибке SH-3 и «Повторить» — одно на страницу.
describe('SharedWishlistPage F6 T028: брони', () => {
  const STATE_PATH = sharedReservationsPath(WISHLIST_ID);
  const [HEADPHONES, TEA, BOOK] = PAGE.wishes as [Wish, Wish, Wish];
  type Wish = PageData['wishes'][number];
  type Answer = Response | Promise<Response>;

  function renderReservations(
    states: (() => Answer)[],
    handlers: FetchHandlers = {},
    pages: (() => Answer)[] = [],
  ) {
    let index = 0;
    return renderWithProviders(<TestRoutes />, {
      route: `/shared/${WISHLIST_ID}`,
      handlers: {
        // После ответов `pages` SH-2 отвечает прежней страницей: мутации перечитывают `['shared']`.
        [`GET ${PAGE_PATH}`]: () => {
          const next = pages[index];
          index += 1;
          return next ? next() : jsonResponse(200, PAGE);
        },
        [sharedReservationsRoute(WISHLIST_ID)]: respondInOrder(...states),
        ...handlers,
      },
    });
  }

  function rowOf(wish: Wish): HTMLElement {
    const row = screen.getByText(wish.title).closest('li');
    if (!row) throw new Error(`Нет строки «${wish.title}»`);
    return row;
  }

  function label(key: 'reserveLabel' | 'cancelLabel', wish: Wish, language: Language = 'ru') {
    return text(language, `reservations.${key}`).replace('{{title}}', wish.title);
  }

  // Кнопки броней всей страницы: по имени, без раскрытия описания.
  function reservationButtons(language: Language = 'ru'): string[] {
    const names = PAGE.wishes.flatMap((wish) => [
      label('reserveLabel', wish, language),
      label('cancelLabel', wish, language),
    ]);
    return names.filter((name) => screen.queryAllByRole('button', { name }).length === 1);
  }

  function status(): HTMLElement {
    return screen.getByRole('status');
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F6 T028 US1.1, FR-005, FR-006: свободно, mine, taken — у своих строк; один SH-3, записей нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderReservations([
        () => reservationsResponse(taken(BOOK.id), mine(HEADPHONES.id)),
      ]);
      await screen.findByRole('button', { name: label('reserveLabel', TEA, language) });

      expect(reservationButtons(language)).toEqual([
        label('cancelLabel', HEADPHONES, language),
        label('reserveLabel', TEA, language),
      ]);
      expect(
        within(rowOf(HEADPHONES)).getByText(text(language, 'reservations.mine')),
      ).toBeDefined();
      expect(within(rowOf(BOOK)).getByText(text(language, 'reservations.taken'))).toBeDefined();
      expect(within(rowOf(BOOK)).queryAllByRole('button')).toHaveLength(0);
      expect(screen.getAllByText(text(language, 'reservations.mine'))).toHaveLength(1);
      expect(screen.getAllByText(text(language, 'reservations.taken'))).toHaveLength(1);
      expect(requestsTo(fetchMock, 'GET', STATE_PATH)).toHaveLength(1);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('F6 T028 FR-005: SH-3 без ответа — желания показаны, действий и состояний ещё нет', async () => {
    const state = deferredResponse();
    renderReservations([() => state.promise]);
    await screen.findByText(HEADPHONES.title);
    await settle();

    expect(reservationButtons()).toEqual([]);
    expect(screen.queryByText(text('ru', 'reservations.taken'))).toBeNull();

    state.resolve(reservationsResponse(taken(HEADPHONES.id)));
    await screen.findByText(text('ru', 'reservations.taken'));
    expect(reservationButtons()).toEqual([label('reserveLabel', TEA), label('reserveLabel', BOOK)]);
  });

  it.each(['ru', 'en'] as const)(
    'F6 T028 R-12: ошибка SH-3 — желания показаны, вместо действий reservations.loadError и «Повторить»; повтор показывает состояния (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderReservations([
        () => errorResponse(500, 'INTERNAL_ERROR'),
        () => reservationsResponse(taken(BOOK.id)),
      ]);

      await findAlert(text(language, 'reservations.loadError'));
      expect(rowTitles()).toEqual(PAGE.wishes.map((wish) => wish.title));
      expect(reservationButtons(language)).toEqual([]);

      fireEvent.click(await findButton(text(language, 'reservations.retry')));

      expect(await screen.findByText(text(language, 'reservations.taken'))).toBeDefined();
      expect(reservationButtons(language)).toEqual([
        label('reserveLabel', HEADPHONES, language),
        label('reserveLabel', TEA, language),
      ]);
      expect(screen.queryByText(text(language, 'reservations.loadError'))).toBeNull();
      expect(
        screen.queryByRole('button', { name: text(language, 'reservations.retry') }),
      ).toBeNull();
      expect(requestsTo(fetchMock, 'GET', STATE_PATH)).toHaveLength(2);
    },
  );

  it('F6 T028 US1.1, FR-052: бронь меняет свою строку; role="status" — один, был до действия, вне строк; фокус на «Отменить»', async () => {
    const { fetchMock } = renderReservations(
      [
        () => reservationsResponse(taken(BOOK.id)),
        () => reservationsResponse(taken(BOOK.id), mine(TEA.id)),
      ],
      { [RESERVE_ROUTE]: noContentResponse },
    );
    const reserve = await findButton(label('reserveLabel', TEA));
    const region = status();
    expect(region.textContent).toBe('');
    expect(region.closest('li')).toBeNull();

    fireEvent.click(reserve);

    const cancel = await findButton(label('cancelLabel', TEA));
    await waitFor(() => {
      expect(document.activeElement).toBe(cancel);
      expect(status().textContent).toBe(text('ru', 'reservations.mine'));
    });
    expect(status()).toBe(region);
    expect(jsonBody(requestsTo(fetchMock, 'POST', RESERVE_PATH)[0])).toEqual({ wishId: TEA.id });
    expect(reservationButtons()).toEqual([
      label('reserveLabel', HEADPHONES),
      label('cancelLabel', TEA),
    ]);
    expect(rowTitles()).toEqual(PAGE.wishes.map((wish) => wish.title));
  });

  it('F6 T028 US1.3, FR-007, FR-052: отмена с подтверждением — reservations.cancelled в том же role="status", фокус на «Забронировать»', async () => {
    renderReservations([() => reservationsResponse(mine(TEA.id)), () => reservationsResponse()], {
      [cancelRoute(RESERVATION_ID)]: noContentResponse,
    });
    const cancel = await findButton(label('cancelLabel', TEA));
    const region = status();
    cancel.focus();
    fireEvent.click(cancel);
    const dialog = await findDialog(text('ru', 'reservations.confirm.title'));
    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', 'reservations.confirm.submit') }),
    );

    const reserve = await findButton(label('reserveLabel', TEA));
    await waitFor(() => {
      expect(document.activeElement).toBe(reserve);
      expect(region.textContent).toBe(text('ru', 'reservations.cancelled'));
    });
    expect(status()).toBe(region);
  });

  it('F6 T028 FR-052: отменённое желание исчезло из вишлиста — reservations.cancelled остаётся на странице', async () => {
    renderReservations(
      [() => reservationsResponse(mine(TEA.id)), () => reservationsResponse()],
      { [cancelRoute(RESERVATION_ID)]: noContentResponse },
      [
        () => jsonResponse(200, PAGE),
        () => jsonResponse(200, { ...PAGE, wishes: [HEADPHONES, BOOK] }),
      ],
    );
    fireEvent.click(await findButton(label('cancelLabel', TEA)));
    const dialog = await findDialog(text('ru', 'reservations.confirm.title'));
    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', 'reservations.confirm.submit') }),
    );

    await waitFor(() => {
      expect(rowTitles()).toEqual([HEADPHONES.title, BOOK.title]);
      expect(status().textContent).toBe(text('ru', 'reservations.cancelled'));
    });
  });

  it('F6 T028 FR-010, «Страницы web»: 404 RS-1 — список перечитан, исчезнувшего желания нет', async () => {
    const { fetchMock } = renderReservations(
      [() => reservationsResponse(), () => reservationsResponse()],
      { [RESERVE_ROUTE]: () => errorResponse(404, 'NOT_FOUND') },
      [
        () => jsonResponse(200, PAGE),
        () => jsonResponse(200, { ...PAGE, wishes: [HEADPHONES, BOOK] }),
      ],
    );

    fireEvent.click(await findButton(label('reserveLabel', TEA)));

    await waitFor(() => {
      expect(rowTitles()).toEqual([HEADPHONES.title, BOOK.title]);
    });
    expect(requestsTo(fetchMock, 'GET', PAGE_PATH)).toHaveLength(2);
    expect(requestsTo(fetchMock, 'GET', STATE_PATH)).toHaveLength(2);
  });

  it('F6 T028 SH-3 «без страниц»: желания второй страницы SH-2 берут состояние из первого ответа SH-3', async () => {
    const { fetchMock } = renderReservations([() => reservationsResponse(taken(BOOK.id))], {}, [
      () => jsonResponse(200, { ...PAGE, wishes: [HEADPHONES], nextCursor: 'sh2-cursor' }),
      () => jsonResponse(200, { ...PAGE, wishes: [TEA, BOOK] }),
    ]);
    await findButton(label('reserveLabel', HEADPHONES));

    fireEvent.click(await findButton(text('ru', 'shared.view.loadMore')));

    await screen.findByText(BOOK.title);
    expect(within(rowOf(BOOK)).getByText(text('ru', 'reservations.taken'))).toBeDefined();
    expect(reservationButtons()).toEqual([
      label('reserveLabel', HEADPHONES),
      label('reserveLabel', TEA),
    ]);
    expect(requestsTo(fetchMock, 'GET', STATE_PATH)).toHaveLength(1);
  });

  // F6 T039 · правила под таблицей «Итог действия и фокус» (contracts/api.md; FR-052, N-UX-02).
  describe('F6 T039 фокус: строка исчезла, фокус уведён, SH-3 упал', () => {
    const WITHOUT_TEA = { ...PAGE, wishes: [HEADPHONES, BOOK] };

    function heading(): HTMLElement {
      return screen.getByRole('heading', { level: 1, name: PAGE.wishlist.title });
    }

    async function confirmCancel(wish: Wish) {
      fireEvent.click(await findButton(label('cancelLabel', wish)));
      const dialog = await findDialog(text('ru', 'reservations.confirm.title'));
      fireEvent.click(
        within(dialog).getByRole('button', { name: text('ru', 'reservations.confirm.submit') }),
      );
      await waitFor(() => {
        expect(queryDialog()).toBeNull();
      });
    }

    it.each(['ru', 'en'] as const)(
      'F6 T039 FR-052, FR-010: 404 RS-1, строка исчезла — фокус на h1, «Желание недоступно.» остаётся в role="status" (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        renderReservations(
          [() => reservationsResponse(), () => reservationsResponse()],
          { [RESERVE_ROUTE]: () => errorResponse(404, 'NOT_FOUND') },
          [() => jsonResponse(200, PAGE), () => jsonResponse(200, WITHOUT_TEA)],
        );
        const reserve = await findButton(label('reserveLabel', TEA, language));
        const region = status();

        fireEvent.click(reserve);

        await waitFor(() => {
          expect(rowTitles()).toEqual([HEADPHONES.title, BOOK.title]);
          expect(document.activeElement).toBe(heading());
          expect(region.textContent).toBe(text(language, 'reservations.wishUnavailable'));
        });
        await settle();
        expect(document.activeElement).toBe(heading());
        expect(heading().tabIndex).toBe(-1);
        expect(status()).toBe(region);
        expect(region.textContent).toBe(text(language, 'reservations.wishUnavailable'));
      },
    );

    it('F6 T039 FR-052: 204 RS-3, строка исчезла — фокус на h1, reservations.cancelled в role="status"', async () => {
      renderReservations(
        [() => reservationsResponse(mine(TEA.id)), () => reservationsResponse()],
        { [cancelRoute(RESERVATION_ID)]: noContentResponse },
        [() => jsonResponse(200, PAGE), () => jsonResponse(200, WITHOUT_TEA)],
      );
      await confirmCancel(TEA);

      await waitFor(() => {
        expect(rowTitles()).toEqual([HEADPHONES.title, BOOK.title]);
        expect(document.activeElement).toBe(heading());
        expect(status().textContent).toBe(text('ru', 'reservations.cancelled'));
      });
    });

    it.each<[string, () => Response, PageData, SharedReservation[]]>([
      ['204 RS-1, строка сменила действие', noContentResponse, PAGE, [mine(TEA.id)]],
      [
        '409 RS-1, действия больше нет',
        () => errorResponse(409, 'WISH_ALREADY_RESERVED'),
        PAGE,
        [taken(TEA.id)],
      ],
      ['404 RS-1, строка исчезла', () => errorResponse(404, 'NOT_FOUND'), WITHOUT_TEA, []],
    ])(
      'F6 T039 FR-052: фокус, уведённый за время запроса, не перехватывается — %s',
      async (_title, answer, nextPage, nextStates) => {
        const response = deferredResponse();
        renderReservations(
          [() => reservationsResponse(), () => reservationsResponse(...nextStates)],
          { [RESERVE_ROUTE]: () => response.promise },
          [() => jsonResponse(200, PAGE), () => jsonResponse(200, nextPage)],
        );
        const reserve = await findButton(label('reserveLabel', TEA));
        fireEvent.click(reserve);
        expect(document.activeElement).toBe(reserve);

        const chosen = await findButton(label('reserveLabel', BOOK));
        chosen.focus();
        response.resolve(answer());

        await waitFor(() => {
          expect(screen.queryByRole('button', { name: label('reserveLabel', TEA) })).toBeNull();
        });
        await settle();
        expect(document.activeElement).toBe(chosen);
      },
    );

    it('F6 T039 FR-052: фокус, уведённый за время RS-3, не перехватывается', async () => {
      const response = deferredResponse();
      renderReservations([() => reservationsResponse(mine(TEA.id)), () => reservationsResponse()], {
        [cancelRoute(RESERVATION_ID)]: () => response.promise,
      });
      await confirmCancel(TEA);

      const chosen = await findButton(label('reserveLabel', BOOK));
      chosen.focus();
      response.resolve(noContentResponse());

      await findButton(label('reserveLabel', TEA));
      await settle();
      expect(document.activeElement).toBe(chosen);
    });

    it.each(['ru', 'en'] as const)(
      'F6 T039 R-12, FR-052: SH-3 упал при перечитывании — прежние состояния, reservations.loadError и «Повторить»; после успеха — новые состояния, фокус на h1 (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock } = renderReservations(
          [
            () => reservationsResponse(taken(BOOK.id)),
            () => errorResponse(500, 'INTERNAL_ERROR'),
            () => reservationsResponse(taken(BOOK.id), mine(TEA.id)),
          ],
          { [RESERVE_ROUTE]: noContentResponse },
        );
        fireEvent.click(await findButton(label('reserveLabel', TEA, language)));

        await findAlert(text(language, 'reservations.loadError'));
        await settle();
        expect(within(rowOf(BOOK)).getByText(text(language, 'reservations.taken'))).toBeDefined();
        expect(reservationButtons(language)).toEqual([
          label('reserveLabel', HEADPHONES, language),
          label('reserveLabel', TEA, language),
        ]);

        const retry = await findButton(text(language, 'reservations.retry'));
        retry.focus();
        fireEvent.click(retry);

        await findButton(label('cancelLabel', TEA, language));
        await waitFor(() => {
          expect(retry.isConnected).toBe(false);
          expect(document.activeElement).toBe(heading());
        });
        expect(screen.queryByText(text(language, 'reservations.loadError'))).toBeNull();
        expect(requestsTo(fetchMock, 'GET', STATE_PATH)).toHaveLength(3);
      },
    );
  });

  // F6 T039 · картинка не зависит от брони (US2.6; FR-016, AC-17; research.md, R-12; ADR-008).
  describe('F6 T039 картинка', () => {
    const IMAGE_URL = 'https://img.example.test/same.jpg';
    // Адрес один: строки отличаются только состоянием брони.
    const IMAGES_PAGE: PageData = {
      ...PAGE,
      wishes: PAGE.wishes.map((wish) => ({ ...wish, imageUrl: IMAGE_URL })),
    };

    function imageOf(wish: Wish): HTMLImageElement {
      const images = rowOf(wish).querySelectorAll('img');
      expect(images, `картинок в строке «${wish.title}»`).toHaveLength(1);
      return images[0] as HTMLImageElement;
    }

    it('F6 T039 US2.6, FR-016, AC-17: <img> свободного, занятого и своего желания одинаковы; ответ SH-3 элементов не меняет', async () => {
      const state = deferredResponse();
      renderReservations([() => state.promise], {}, [() => jsonResponse(200, IMAGES_PAGE)]);
      await screen.findByText(HEADPHONES.title);
      const before = IMAGES_PAGE.wishes.map(imageOf);

      state.resolve(reservationsResponse(taken(BOOK.id), mine(HEADPHONES.id)));
      await screen.findByText(text('ru', 'reservations.taken'));

      const after = IMAGES_PAGE.wishes.map(imageOf);
      for (const [index, image] of after.entries()) expect(image).toBe(before[index]);
      expect(after[0]?.getAttribute('src')).toBe(IMAGE_URL);
      expect(new Set(after.map((image) => image.outerHTML)).size).toBe(1);
    });

    it('F6 T039 US2.6, FR-016, R-12: после RS-1 и после RS-3 <img> — тот же элемент DOM', async () => {
      renderReservations(
        [
          () => reservationsResponse(),
          () => reservationsResponse(mine(TEA.id)),
          () => reservationsResponse(),
        ],
        { [RESERVE_ROUTE]: noContentResponse, [cancelRoute(RESERVATION_ID)]: noContentResponse },
        Array.from({ length: 3 }, () => () => jsonResponse(200, IMAGES_PAGE)),
      );
      const reserve = await findButton(label('reserveLabel', TEA));
      const before = IMAGES_PAGE.wishes.map(imageOf);

      fireEvent.click(reserve);
      const cancel = await findButton(label('cancelLabel', TEA));
      expect(IMAGES_PAGE.wishes.map(imageOf).map((image, i) => image === before[i])).toEqual([
        true,
        true,
        true,
      ]);

      fireEvent.click(cancel);
      const dialog = await findDialog(text('ru', 'reservations.confirm.title'));
      fireEvent.click(
        within(dialog).getByRole('button', { name: text('ru', 'reservations.confirm.submit') }),
      );
      await findButton(label('reserveLabel', TEA));
      expect(IMAGES_PAGE.wishes.map(imageOf).map((image, i) => image === before[i])).toEqual([
        true,
        true,
        true,
      ]);
    });
  });

  // F6 T039 · S-1, SC-003: получатель открыл вишлист, затем в том же браузере вошёл его владелец.
  // Рендерится `App`: `RequireAuth` и подписка на канал — настоящие (research.md, R-13).
  describe('F6 T039 сессию сменил владелец вишлиста', () => {
    const RECIPIENT = makeMe();
    const OWNER = makeMe({
      user: { id: '00000000-0000-4000-8000-000000000e11', email: 'owner@example.test' },
      profile: {
        id: '00000000-0000-4000-8000-000000000e12',
        displayName: 'Галина',
        language: 'ru',
      },
    });

    beforeEach(() => {
      window.history.replaceState(null, '', `/shared/${WISHLIST_ID}`);
    });

    afterEach(() => {
      focusManager.setFocused(undefined);
      window.history.replaceState(null, '', '/');
    });

    // Данные получателя на экране: названия, «Занято», «Вы забронировали», действия брони.
    function recipientData(): string[] {
      const body = document.body.textContent;
      return [
        ...PAGE.wishes.map((wish) => wish.title),
        ...['mine', 'taken', 'reserve', 'cancel'].map((key) => text('ru', `reservations.${key}`)),
      ].filter((value) => body.includes(value));
    }

    it.each<[string, 'focus' | 'signal', boolean]>([
      ['E-2 по фокусу; состояния на экране, повторный SH-3 в полёте', 'focus', true],
      ['E-2 по фокусу; первый SH-3 в полёте', 'focus', false],
      ['сигнал канала; состояния на экране, повторный SH-3 в полёте', 'signal', true],
      ['сигнал канала; первый SH-3 в полёте', 'signal', false],
    ])(
      'F6 T039 S-1, US2.1, FR-012, SC-003: %s — данных прежнего нет ни до, ни после позднего ответа',
      async (_title, trigger, loaded) => {
        const tab = openOtherTab();
        const states = () => reservationsResponse(taken(BOOK.id), mine(HEADPHONES.id));
        const late = deferredResponse();
        const ownerPage = deferredResponse();
        const ownerStates = deferredResponse();
        let session = RECIPIENT;
        let stateRequests = 0;
        const fetchMock = stubFetch({
          handlers: {
            'GET /api/me': () => jsonResponse(200, session),
            [CHILDREN_ROUTE]: childrenHandler(),
            [REMINDERS_ROUTE]: remindersHandler(),
            // Свой вишлист под `/shared` владельцу недоступен: SH-2 и SH-3 — `404`.
            [`GET ${PAGE_PATH}`]: () =>
              session === OWNER
                ? ownerPage.promise.then((response) => response.clone())
                : jsonResponse(200, PAGE),
            [sharedReservationsRoute(WISHLIST_ID)]: () => {
              if (session === OWNER) return ownerStates.promise.then((r) => r.clone());
              stateRequests += 1;
              return loaded && stateRequests === 1 ? states() : late.promise;
            },
          },
        });
        const pageRequests = () => requestsTo(fetchMock, 'GET', PAGE_PATH).length;
        render(<App />);
        await screen.findByText(HEADPHONES.title);
        if (loaded) {
          await screen.findByText(text('ru', 'reservations.taken'));
          expect(recipientData()).toHaveLength(PAGE.wishes.length + 4);
          refocusWindow();
        }
        await waitFor(() => {
          expect(stateRequests).toBe(loaded ? 2 : 1);
        });
        await settle();
        const before = pageRequests();

        session = OWNER;
        if (trigger === 'focus') refocusWindow();
        else tab.sendChanged();

        // До ответа SH-2 владельцу данных прежнего нет.
        await waitFor(() => {
          expect(recipientData()).toEqual([]);
          expect(pageRequests()).toBeGreaterThan(before);
        });

        late.resolve(states());
        await settle();
        expect(recipientData()).toEqual([]);

        ownerPage.resolve(errorResponse(404, 'NOT_FOUND'));
        ownerStates.resolve(errorResponse(404, 'NOT_FOUND'));
        await findAlert(text('ru', 'shared.view.unavailable'));
        await settle();
        expect(recipientData()).toEqual([]);
      },
    );
  });
});

// F9 T044 · архивный вишлист у получателя (specs/011-gift-history/spec.md US4.1, US4.2, US4.4, FR-017,
// FR-030, FR-031; contracts/api.md, SH-2, SH-3, «Страницы web»). Реализует T046. Строка без действия и
// состояния фокус принять не может — он уходит на `h1` страницы, как при исчезнувшей строке (F6,
// «Итог действия и фокус»). Данные вымышленные (C14).
describe('SharedWishlistPage F9 T044: архив', () => {
  type Wish = PageData['wishes'][number];
  type Label = 'reservations.reserveLabel' | 'reservations.cancelLabel' | 'history.notGifted.label';
  const [HEADPHONES, TEA, BOOK] = PAGE.wishes as [Wish, Wish, Wish];
  const ACTIVE_PAGE: PageData = PAGE;
  const ARCHIVED_PAGE: PageData = {
    ...PAGE,
    wishlist: {
      ...PAGE.wishlist,
      event: { title: 'День рождения Анны', date: '2027-06-15', yearly: false },
      archived: true,
    },
  };

  // `states` — ответы SH-3 по порядку, `page` — ответ SH-2 на каждый запрос.
  function renderShared(
    page: () => PageData,
    states: SharedReservation[][],
    handlers: FetchHandlers = {},
  ) {
    return renderWithProviders(<TestRoutes />, {
      route: `/shared/${WISHLIST_ID}`,
      handlers: {
        [`GET ${PAGE_PATH}`]: () => jsonResponse(200, page()),
        [sharedReservationsRoute(WISHLIST_ID)]: respondInOrder(
          ...states.map((state) => () => reservationsResponse(...state)),
        ),
        ...handlers,
      },
    });
  }

  function label(key: Label, { title }: Wish, language: Language = 'ru'): string {
    return text(language, key).replace('{{title}}', title);
  }

  function rowOf(wish: Wish): HTMLElement {
    const row = screen.getByText(wish.title).closest('li');
    if (!row) throw new Error(`Нет строки «${wish.title}»`);
    return row;
  }

  // Кнопки броней строки: раскрытие описания имени-метки не имеет.
  function actions(wish: Wish): (string | null)[] {
    return within(rowOf(wish))
      .queryAllByRole('button')
      .map((button) => button.getAttribute('aria-label'))
      .filter((name) => name !== null);
  }

  async function confirm(key: Label, wish: Wish, dialogKey: string): Promise<void> {
    const button = await findButton(label(key, wish));
    button.focus();
    fireEvent.click(button);
    const dialog = await findDialog(text('ru', `${dialogKey}.title`));
    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', `${dialogKey}.submit`) }),
    );
  }

  async function expectFocusOn(find: () => HTMLElement): Promise<void> {
    await waitFor(() => {
      expect(document.activeElement).toBe(find());
    });
    await settle();
    expect(document.activeElement).toBe(find());
  }

  const heading = () => screen.getByRole('heading', { level: 1 });

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F9 T044 US4.1, US4.4, FR-030, FR-031: в архиве у свободного нет «Забронировать» и предупреждения, активную бронь можно отменить, у подаренного — «Вы подарили»; в активном «Забронировать» есть (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const states = [mine(TEA.id), gifted(mine(BOOK.id))];
      const { fetchMock, unmount } = renderShared(() => ARCHIVED_PAGE, [states]);
      await within(await screen.findByRole('main')).findByText(
        text(language, 'history.giftedByYou'),
      );

      expect(rowTitles()).toEqual(PAGE.wishes.map((wish) => wish.title));
      expect(actions(HEADPHONES)).toEqual([]);
      expect(screen.queryByText(text(language, 'history.ownerNotice'))).toBeNull();
      expect(within(rowOf(TEA)).getByText(text(language, 'reservations.mine'))).toBeDefined();
      expect(actions(TEA)).toEqual([label('reservations.cancelLabel', TEA, language)]);
      expect(within(rowOf(BOOK)).getByText(text(language, 'history.giftedByYou'))).toBeDefined();
      expect(actions(BOOK)).toEqual([label('history.notGifted.label', BOOK, language)]);
      expect(visibleText(screen.getByRole('main').textContent)).toContain(
        eventDateText(language, '2027-06-15', false),
      );
      expect(screen.getAllByRole('status')).toHaveLength(1);
      expect(writeRequests(fetchMock)).toEqual([]);
      unmount();

      renderShared(() => ACTIVE_PAGE, [states]);
      await findButton(label('reservations.reserveLabel', HEADPHONES, language));
    },
  );

  it.each([
    ['активный', () => ACTIVE_PAGE, 'shared.view.backToList', '/shared'],
    ['архивный', () => ARCHIVED_PAGE, 'wishlists.view.backToArchive', '/shared/archive'],
  ] as const)(
    'F11 T006 US4.1, R-PWA-08: %s — ссылка на свой список',
    async (_n, page, key, href) => {
      renderShared(page, [[]]);
      const back = await screen.findByRole('link', { name: text('ru', key) });
      expect(back.getAttribute('href')).toBe(href);
    },
  );

  it('F9 T044 FR-030: архив, SH-3 упал — желания показаны, «Забронировать» нет и после «Повторить»', async () => {
    renderShared(() => ARCHIVED_PAGE, [], {
      [sharedReservationsRoute(WISHLIST_ID)]: respondInOrder(
        () => errorResponse(500, 'INTERNAL_ERROR'),
        () => reservationsResponse(gifted(taken(BOOK.id))),
      ),
    });
    fireEvent.click(await findButton(text('ru', 'reservations.retry')));

    await screen.findByText(text('ru', 'history.gifted'));
    for (const wish of PAGE.wishes) expect(actions(wish), wish.title).toEqual([]);
  });

  it.each<[string, SharedReservation, Label, string, string]>([
    [
      'активная бронь, «Отменить»',
      mine(TEA.id),
      'reservations.cancelLabel',
      'reservations.confirm',
      'reservations.cancelled',
    ],
    [
      'подаренная, «Не подарил(а)»',
      gifted(mine(TEA.id)),
      'history.notGifted.label',
      'history.notGifted',
      'history.notGifted.done',
    ],
  ])(
    'F9 T044 FR-031, FR-032, FR-052 F6: в архиве %s — один RS-3, итог в role="status", строка без состояния и действий, фокус на h1',
    async (_title, state, key, dialogKey, done) => {
      const { fetchMock } = renderShared(() => ARCHIVED_PAGE, [[state], []], {
        [cancelRoute(RESERVATION_ID)]: noContentResponse,
      });

      await confirm(key, TEA, dialogKey);

      await expectFocusOn(heading);
      expect(heading().getAttribute('tabindex')).toBe('-1');
      expect(screen.getByRole('status').textContent).toBe(text('ru', done));
      expect(visibleText(rowOf(TEA).textContent)).toBe(TEA.title);
      expect(actions(TEA)).toEqual([]);
      expect(writeRequests(fetchMock)).toEqual([cancelRoute(RESERVATION_ID)]);
    },
  );

  it('F9 T044 FR-032: в активном «Не подарил(а)» — желание свободно, фокус на «Забронировать»', async () => {
    renderShared(() => ACTIVE_PAGE, [[gifted(mine(TEA.id))], []], {
      [cancelRoute(RESERVATION_ID)]: noContentResponse,
    });

    await confirm('history.notGifted.label', TEA, 'history.notGifted');

    await expectFocusOn(() =>
      within(rowOf(TEA)).getByRole('button', { name: label('reservations.reserveLabel', TEA) }),
    );
    expect(screen.getByRole('status').textContent).toBe(text('ru', 'history.notGifted.done'));
  });

  it('F9 T044 US4.2, FR-030: вишлист ушёл в архив при открытой странице — 404 RS-1: «Желание недоступно.», вишлист перечитан, «Забронировать» нет ни у одного желания, фокус на h1', async () => {
    let archived = false;
    const { fetchMock } = renderShared(() => (archived ? ARCHIVED_PAGE : ACTIVE_PAGE), [[], []], {
      [RESERVE_ROUTE]: () => {
        archived = true;
        return errorResponse(404, 'NOT_FOUND');
      },
    });
    const button = await findButton(label('reservations.reserveLabel', TEA));
    button.focus();
    fireEvent.click(button);

    await expectFocusOn(heading);
    expect(screen.getAllByText(text('ru', 'reservations.wishUnavailable'))).toHaveLength(1);
    for (const wish of PAGE.wishes) expect(actions(wish), wish.title).toEqual([]);
    expect(requestsTo(fetchMock, 'GET', PAGE_PATH)).toHaveLength(2);
  });
});

describe('SharedWishlistPage F16 T006: «Ваши идеи»', () => {
  it('US3.1: блок с идеями — перед желаниями вишлиста', async () => {
    await i18n.changeLanguage('ru');
    renderWithProviders(<TestRoutes />, {
      route: `/shared/${WISHLIST_ID}`,
      handlers: {
        ...NO_RESERVATIONS,
        [`GET ${PAGE_PATH}`]: () => jsonResponse(200, PAGE),
        [`GET /api/gift-notes/for-wishlist/${WISHLIST_ID}`]: () =>
          jsonResponse(200, {
            notes: [
              {
                id: '00000000-0000-4000-8000-0000000000c1',
                title: 'Идея для Анны',
                description: null,
                url: null,
                imageUrl: null,
                recipients: [],
                createdAt: '2026-12-26T10:00:00.000Z',
              },
            ],
          }),
      },
    });
    const block = await screen.findByRole('region', { name: 'Ваши идеи' });
    expect(block.textContent).toContain('Идея для Анны');
    const wish = screen.getByText(PAGE.wishes[0]?.title ?? '');
    expect(block.compareDocumentPosition(wish)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});
