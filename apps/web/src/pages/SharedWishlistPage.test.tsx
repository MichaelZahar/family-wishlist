import {
  sharedWishlistPageSchema,
  type SharedWishlistPage as PageData,
  type SharedWishlistsResponse,
} from '@family-wishlist/shared';
import type { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { sharedWishlistQueryKey, sharedWishlistsQueryKey } from '../api/query-keys';
import { useReminders } from '../api/reminders';
import i18n from '../i18n';
import {
  deferredResponse,
  eventDateText,
  expectBidiIsolated,
  findAlert,
  findButton,
  findDialog,
  jsonBody,
  requestsTo,
  respondInOrder,
  text,
  visibleText,
  writeRequests,
  type Language,
} from '../test/page';
import {
  makeReminder,
  REMINDERS_PATH,
  REMINDERS_ROUTE,
  remindersHandler,
  settle,
} from '../test/reminders';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandlers,
} from '../test/render';
import {
  cancelRoute,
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

const PAGE: PageData = sharedWishlistPageSchema.parse({
  wishlist: {
    title: 'На день рождения',
    ownerDisplayName: 'Анна',
    event: { title: 'День рождения Анны', date: '1990-06-15', yearly: true },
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
  wishlist: { title: 'Пока пусто', ownerDisplayName: 'Анна', event: null },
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
  });

  it('F5 T023 S-10, R-17: в SharedWishlistView имя владельца и название вишлиста с U+202E — в <bdi> или с unicode-bidi: isolate', async () => {
    const title = '‮На праздник';
    const owner = '‮Анна';
    renderPage({ ...EMPTY, wishlist: { title, ownerDisplayName: owner, event: null } });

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
  const HEADER = { title: 'Большой вишлист', ownerDisplayName: 'Анна', event: null };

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
    return sharedWishlistPageSchema.parse({ wishlist: HEADER, wishes, nextCursor });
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
});
