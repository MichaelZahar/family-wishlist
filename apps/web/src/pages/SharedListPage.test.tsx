import {
  sharedWishlistsResponseSchema,
  type SharedWishlistsResponse,
} from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import {
  deferredResponse,
  eventDateText,
  expectBidiIsolated,
  findAlert,
  findButton,
  requestsTo,
  respondInOrder,
  text,
  visibleText,
  writeRequests,
  type Language,
} from '../test/page';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
} from '../test/render';
import {
  hiddenResponse,
  hidePath,
  hideRoute,
  makeReminder,
  REMINDERS_ROUTE,
  remindersHandler,
  settle,
} from '../test/reminders';
import { SharedListPage } from './SharedListPage';

// F5 T023 · User Story 1 (сценарии 2, 5, 6), страница «Открытые мне» `/shared`: SH-1
// `GET /api/shared-wishlists`, первая страница (FR-008, FR-009; contracts/api.md, «Страницы web»,
// «Ключи i18n»; research.md R-17; S-10). Компонент: `<SharedListPage />`. «Показать ещё» — US7.
// Данные вымышленные (C14).

const LIST_PATH = '/api/shared-wishlists';
const WISHLIST_PAGE = 'страница открытого вишлиста';

const FIRST_ID = '00000000-0000-4000-8000-000000000901';
const SECOND_ID = '00000000-0000-4000-8000-000000000902';
const THIRD_ID = '00000000-0000-4000-8000-000000000903';

const EMPTY: SharedWishlistsResponse = { wishlists: [], nextCursor: null };

// Порядок ответа — порядок открытия, новые первыми (✅ Q-58).
const LIST: SharedWishlistsResponse = sharedWishlistsResponseSchema.parse({
  wishlists: [
    {
      id: FIRST_ID,
      title: 'На Новый год',
      ownerDisplayName: 'Анна',
      event: { title: 'Новый год', date: '2027-12-31', yearly: false },
    },
    {
      id: SECOND_ID,
      title: 'На день рождения',
      ownerDisplayName: 'Борис',
      event: { title: 'День рождения Бориса', date: '1990-06-15', yearly: true },
    },
    { id: THIRD_ID, title: 'Просто так', ownerDisplayName: 'Анна', event: null },
  ],
  nextCursor: null,
});

function TestRoutes() {
  return (
    <Routes>
      <Route path="/shared" element={<SharedListPage />} />
      <Route path="/shared/:wishlistId" element={<p>{WISHLIST_PAGE}</p>} />
    </Routes>
  );
}

function renderList(list: SharedWishlistsResponse) {
  return renderWithProviders(<TestRoutes />, {
    route: '/shared',
    handlers: {
      [`GET ${LIST_PATH}`]: () => jsonResponse(200, list),
      [REMINDERS_ROUTE]: remindersHandler(),
    },
  });
}

function ownerText(language: Language, name: string): string {
  return text(language, 'shared.owner').replace('{{name}}', name);
}

function itemText(title: string): string {
  return visibleText(screen.getByRole('link', { name: title }).closest('li')?.textContent);
}

describe('SharedListPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F5 T023 FR-008: заголовок shared.list.title; первая страница SH-1 — без cursor (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderList(LIST);

      expect(
        await screen.findByRole('heading', { name: text(language, 'shared.list.title') }),
      ).toBeDefined();
      await screen.findByRole('link', { name: 'На Новый год' });
      const requests = requestsTo(fetchMock, 'GET', LIST_PATH);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.url.searchParams.has('cursor')).toBe(false);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('F5 T023 FR-008, ✅ Q-58: элементы в порядке ответа; название — ссылка на /shared/:wishlistId', async () => {
    renderList(LIST);

    await screen.findByRole('link', { name: 'На Новый год' });
    const titles = screen
      .getAllByRole('listitem')
      .map((item) => within(item).queryAllByRole('link')[0]?.textContent.trim());
    expect(titles).toEqual(['На Новый год', 'На день рождения', 'Просто так']);
    expect(screen.getByRole('link', { name: 'На Новый год' }).getAttribute('href')).toBe(
      `/shared/${FIRST_ID}`,
    );
    expect(screen.getByRole('link', { name: 'Просто так' }).getAttribute('href')).toBe(
      `/shared/${THIRD_ID}`,
    );
    expect(screen.queryByText(text('ru', 'shared.list.empty'))).toBeNull();
  });

  it('F5 T023 FR-008: переход по названию открывает вишлист', async () => {
    renderList(LIST);

    fireEvent.click(await screen.findByRole('link', { name: 'На день рождения' }));

    expect(await screen.findByText(WISHLIST_PAGE)).toBeDefined();
  });

  it.each(['ru', 'en'] as const)(
    'F5 T023 FR-008, Edge Cases: элемент — shared.owner с именем владельца, событие через EventDate; ежегодное — с пометкой events.yearly; без события — нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderList(LIST);
      await screen.findByRole('link', { name: 'На Новый год' });

      expect(itemText('На Новый год')).toContain(ownerText(language, 'Анна'));
      expect(itemText('На Новый год')).toContain('Новый год');
      expect(itemText('На Новый год')).toContain(eventDateText(language, '2027-12-31', false));
      expect(itemText('На Новый год')).not.toContain(text(language, 'events.yearly'));

      expect(itemText('На день рождения')).toContain(ownerText(language, 'Борис'));
      expect(itemText('На день рождения')).toContain('День рождения Бориса');
      expect(itemText('На день рождения')).toContain(eventDateText(language, '1990-06-15', true));
      expect(itemText('На день рождения')).toContain(text(language, 'events.yearly'));

      expect(itemText('Просто так')).toContain(ownerText(language, 'Анна'));
      expect(itemText('Просто так')).not.toContain(text(language, 'events.yearly'));
      expect(
        screen.getByRole('link', { name: 'Просто так' }).closest('li')?.querySelector('time'),
      ).toBeNull();
    },
  );

  it.each(['ru', 'en'] as const)(
    'F5 T023 FR-009, US1 сценарий 6: пусто — shared.list.empty, элементов нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderList(EMPTY);

      expect(await screen.findByText(text(language, 'shared.list.empty'))).toBeDefined();
      expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    },
  );

  it('F5 T023 R-11: при nextCursor: null кнопки shared.list.loadMore нет', async () => {
    const { fetchMock } = renderList(LIST);
    await screen.findByRole('link', { name: 'На Новый год' });

    expect(screen.queryByRole('button', { name: text('ru', 'shared.list.loadMore') })).toBeNull();
    expect(requestsTo(fetchMock, 'GET', LIST_PATH)).toHaveLength(1);
  });

  it('F5 T023 S-10, R-17: имя владельца и название с U+202E — в <bdi> или с unicode-bidi: isolate', async () => {
    const title = '‮На праздник';
    const owner = '‮Анна';
    renderList({
      wishlists: [{ id: FIRST_ID, title, ownerDisplayName: owner, event: null }],
      nextCursor: null,
    });

    await screen.findByText(owner);
    expectBidiIsolated(owner);
    expectBidiIsolated(title);
  });
});

// F5 T065 · User Story 7, «Показать ещё» на «Открытые мне» (FR-036; contracts/api.md, «Страницы
// web» → `/shared`: «Показать ещё», склейка страниц без повторов по `id`, последнее вхождение;
// F4 R-5). Следующая страница SH-1 — `?cursor=<nextCursor>`. Данные вымышленные (C14).
describe('SharedListPage F5 T065: следующие страницы (FR-036)', () => {
  const CURSOR_1 = 'sh1-cursor-1';
  const CURSOR_2 = 'sh1-cursor-2';

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  function summary(n: number, title: string) {
    return {
      id: `00000000-0000-4000-8000-0000000009${String(n).padStart(2, '0')}`,
      title,
      ownerDisplayName: 'Анна',
      event: null,
    };
  }

  const ALPHA = summary(11, 'Альфа');
  const BETA = summary(12, 'Бета');
  const GAMMA = summary(13, 'Гамма');
  const DELTA = summary(14, 'Дельта');

  function page(
    wishlists: ReturnType<typeof summary>[],
    nextCursor: string | null,
  ): SharedWishlistsResponse {
    return sharedWishlistsResponseSchema.parse({ wishlists, nextCursor });
  }

  function renderPaged(...responses: (() => Response | Promise<Response>)[]) {
    return renderWithProviders(<TestRoutes />, {
      route: '/shared',
      handlers: {
        [`GET ${LIST_PATH}`]: respondInOrder(...responses),
        [REMINDERS_ROUTE]: remindersHandler(),
      },
    });
  }

  function listTitles(): string[] {
    return screen
      .getAllByRole('listitem')
      .map((item) => within(item).queryAllByRole('link')[0]?.textContent.trim() ?? '');
  }

  function queryLoadMore(language: Language = 'ru'): HTMLElement | null {
    return screen.queryByRole('button', { name: text(language, 'shared.list.loadMore') });
  }

  it.each(['ru', 'en'] as const)(
    'F5 T065 FR-036: при nextCursor — кнопка shared.list.loadMore; нажатие — SH-1 с cursor, элементы добавлены под загруженными; при nextCursor: null кнопки нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderPaged(
        () => jsonResponse(200, page([ALPHA, BETA], CURSOR_1)),
        () => jsonResponse(200, page([GAMMA, DELTA], null)),
      );
      await screen.findByRole('link', { name: ALPHA.title });

      fireEvent.click(await findButton(text(language, 'shared.list.loadMore')));

      await screen.findByRole('link', { name: DELTA.title });
      expect(listTitles()).toEqual([ALPHA.title, BETA.title, GAMMA.title, DELTA.title]);
      const requests = requestsTo(fetchMock, 'GET', LIST_PATH);
      expect(requests).toHaveLength(2);
      expect(requests[0]?.url.search).toBe('');
      expect([...(requests[1]?.url.searchParams.entries() ?? [])]).toEqual([['cursor', CURSOR_1]]);
      await waitFor(() => {
        expect(queryLoadMore(language)).toBeNull();
      });
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('F5 T065 FR-036: во время загрузки кнопка shared.list.loadMore недоступна, повторного запроса нет; после ответа с nextCursor — доступна и запрашивает его', async () => {
    const second = deferredResponse();
    const { fetchMock } = renderPaged(
      () => jsonResponse(200, page([ALPHA], CURSOR_1)),
      () => second.promise,
      () => jsonResponse(200, page([GAMMA], null)),
    );
    await screen.findByRole('link', { name: ALPHA.title });

    const button = await findButton(text('ru', 'shared.list.loadMore'));
    fireEvent.click(button);

    await waitFor(() => {
      expect(button.disabled).toBe(true);
    });
    fireEvent.click(button);
    expect(requestsTo(fetchMock, 'GET', LIST_PATH)).toHaveLength(2);

    second.resolve(jsonResponse(200, page([BETA], CURSOR_2)));
    await screen.findByRole('link', { name: BETA.title });
    await waitFor(() => {
      expect(button.disabled).toBe(false);
    });

    fireEvent.click(button);
    await screen.findByRole('link', { name: GAMMA.title });
    const requests = requestsTo(fetchMock, 'GET', LIST_PATH);
    expect(requests).toHaveLength(3);
    expect([...(requests[2]?.url.searchParams.entries() ?? [])]).toEqual([['cursor', CURSOR_2]]);
    expect(listTitles()).toEqual([ALPHA.title, BETA.title, GAMMA.title]);
  });

  it('F5 T065 FR-036, F4 R-5: вишлист, пришедший повторно на следующей странице, показан один раз — на последнем месте', async () => {
    renderPaged(
      () => jsonResponse(200, page([ALPHA, BETA, GAMMA], CURSOR_1)),
      () => jsonResponse(200, page([DELTA, BETA], null)),
    );
    await screen.findByRole('link', { name: ALPHA.title });

    fireEvent.click(await findButton(text('ru', 'shared.list.loadMore')));

    await screen.findByRole('link', { name: DELTA.title });
    await waitFor(() => {
      expect(listTitles()).toEqual([ALPHA.title, GAMMA.title, DELTA.title, BETA.title]);
    });
    expect(screen.getAllByRole('link', { name: BETA.title })).toHaveLength(1);
  });

  // RV-7 (финальное ревью T076): ошибка следующей страницы SH-1 показывается текстом
  // `errorMessageKey` в `role="alert"`; загруженные вишлисты остаются на месте.
  const NEXT_PAGE_FAILURES: readonly (readonly [
    string,
    string,
    () => Response | Promise<Response>,
  ])[] = [
    ['500 INTERNAL_ERROR', 'errors.generic', () => errorResponse(500, 'INTERNAL_ERROR')],
    [
      'сетевая ошибка',
      'errors.generic',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ];

  for (const language of ['ru', 'en'] as const) {
    it.each(NEXT_PAGE_FAILURES)(
      `F5 T076 RV-7, FR-036: «Показать ещё» — %s: текст %s в role="alert", загруженные вишлисты остаются (${language})`,
      async (_case, key, failure) => {
        await i18n.changeLanguage(language);
        const { fetchMock } = renderPaged(
          () => jsonResponse(200, page([ALPHA, BETA], CURSOR_1)),
          failure,
        );
        await screen.findByRole('link', { name: ALPHA.title });

        fireEvent.click(await findButton(text(language, 'shared.list.loadMore')));

        await findAlert(text(language, key));
        expect(requestsTo(fetchMock, 'GET', LIST_PATH)).toHaveLength(2);
        expect(listTitles()).toEqual([ALPHA.title, BETA.title]);
        expect(writeRequests(fetchMock)).toEqual([]);
      },
    );
  }
});

// F15 T017 · блок напоминаний на «Открытые мне» (specs/008-event-reminders/contracts/api.md,
// «Страницы web»; research.md, R-9; spec.md US1.2, US1.6, FR-012, FR-016). Содержание блока —
// `components/RemindersBlock.test.tsx`. Данные вымышленные (C14).
describe('SharedListPage F15 T017: напоминания', () => {
  const REMINDERS_TITLE = 'Напоминания';
  const REMINDER = makeReminder({ wishlists: [{ id: THIRD_ID, title: 'Подарки к празднику' }] });

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  function renderShared(
    reminders: FetchHandler,
    list: FetchHandler = () => jsonResponse(200, LIST),
  ) {
    return renderWithProviders(<TestRoutes />, {
      route: '/shared',
      handlers: { [`GET ${LIST_PATH}`]: list, [REMINDERS_ROUTE]: reminders },
    });
  }

  function findReminders(): Promise<HTMLElement> {
    return screen.findByRole('heading', { level: 2, name: REMINDERS_TITLE });
  }

  function expectBefore(first: Element, second: Element) {
    expect(
      first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
      'порядок элементов страницы',
    ).toBeTruthy();
  }

  it('F15 T017 US1.2, FR-016: блок — между h1 и списком вишлистов', async () => {
    renderShared(remindersHandler(REMINDER));

    const heading = await findReminders();
    const block = heading.closest('section');
    if (!block) throw new Error('Заголовок напоминаний не в <section>');
    const listLink = await screen.findByRole('link', { name: 'На Новый год' });
    expect(block.contains(listLink)).toBe(false);
    expectBefore(screen.getByRole('heading', { level: 1 }), block);
    expectBefore(block, listLink);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('F15 T017 US1.2, FR-012: ссылка напоминания открывает вишлист', async () => {
    renderShared(remindersHandler(REMINDER));

    fireEvent.click(await screen.findByRole('link', { name: 'Подарки к празднику' }));

    expect(await screen.findByText(WISHLIST_PAGE)).toBeDefined();
  });

  it('F15 T017 R-9: ошибка RM-1 — role="alert", блока нет, список вишлистов работает', async () => {
    renderShared(() => errorResponse(500, 'INTERNAL_ERROR'));

    await findAlert(text('ru', 'errors.generic'));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.queryByRole('heading', { name: REMINDERS_TITLE })).toBeNull();
    fireEvent.click(await screen.findByRole('link', { name: 'На день рождения' }));
    expect(await screen.findByText(WISHLIST_PAGE)).toBeDefined();
  });

  it('F15 T017 FR-016: список ещё загружается или ответил ошибкой — напоминания показаны', async () => {
    const pending = deferredResponse();
    renderShared(remindersHandler(REMINDER), () => pending.promise);

    await findReminders();
    pending.resolve(errorResponse(500, 'INTERNAL_ERROR'));

    await findAlert(text('ru', 'errors.generic'));
    expect(await findReminders()).toBeDefined();
  });
});

// F15 T049 · скрытие последнего напоминания (specs/008-event-reminders/spec.md US5.6, FR-019;
// research.md, R-11). Остальное о «Скрыть» — `components/RemindersBlock.test.tsx`.
describe('SharedListPage F15 T049: «Скрыть»', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F15 T049 R-11, US5.6: скрыто не последнее — фокус на h2; последнее — блока нет, фокус на h1, вишлисты в списке', async () => {
    const first = makeReminder();
    const last = makeReminder({
      eventId: '00000000-0000-4000-8000-000000000f02',
      eventTitle: 'Новоселье',
    });
    let shown = [first, last];
    const hide = (eventId: string) => () => {
      shown = shown.filter((reminder) => reminder.eventId !== eventId);
      return hiddenResponse();
    };
    const { fetchMock } = renderWithProviders(<TestRoutes />, {
      route: '/shared',
      handlers: {
        [`GET ${LIST_PATH}`]: () => jsonResponse(200, LIST),
        [REMINDERS_ROUTE]: () => remindersHandler(...shown)(undefined),
        [hideRoute(first.eventId)]: hide(first.eventId),
        [hideRoute(last.eventId)]: hide(last.eventId),
      },
    });
    await screen.findByRole('link', { name: 'На Новый год' });

    for (const [title, level] of [
      ['День рождения', 2],
      ['Новоселье', 1],
    ] as const) {
      const button = await findButton(`Скрыть: ${title}`);
      button.focus();
      fireEvent.click(button);
      await waitFor(() => {
        expect(screen.queryByRole('button', { name: `Скрыть: ${title}` })).toBeNull();
        expect(document.activeElement).toBe(screen.getByRole('heading', { level }));
      });
      await settle();
      expect(document.activeElement).toBe(screen.getByRole('heading', { level }));
    }

    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('link', { name: 'На Новый год' })).toBeDefined();
    expect(writeRequests(fetchMock)).toEqual([
      `POST ${hidePath(first.eventId)}`,
      `POST ${hidePath(last.eventId)}`,
    ]);
  });

  it('F15 T049 R-9, R-11: 404 на последнее напоминание, в обновлённом списке его нет — блока и сообщения нет, фокус на h1', async () => {
    const reminder = makeReminder();
    let shown = [reminder];
    renderWithProviders(<TestRoutes />, {
      route: '/shared',
      handlers: {
        [`GET ${LIST_PATH}`]: () => jsonResponse(200, LIST),
        [REMINDERS_ROUTE]: () => remindersHandler(...shown)(undefined),
        [hideRoute(reminder.eventId)]: () => {
          shown = [];
          return errorResponse(404, 'NOT_FOUND');
        },
      },
    });

    const button = await findButton('Скрыть: День рождения');
    button.focus();
    fireEvent.click(button);

    await waitFor(() => {
      expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    });
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

// F6 T063 · ссылка «Мои брони» (specs/010-reservations/contracts/api.md, «Страницы web»:
// `/shared` — под `h1`, всегда; spec.md US4.1, FR-039, ✅ Q-107). Данные вымышленные (C14).
describe('SharedListPage F6 T063: «Мои брони»', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  function renderShared(list: FetchHandler, reminders: FetchHandler = remindersHandler()) {
    return renderWithProviders(<TestRoutes />, {
      route: '/shared',
      handlers: { [`GET ${LIST_PATH}`]: list, [REMINDERS_ROUTE]: reminders },
    });
  }

  function reservationsLink(language: Language = 'ru'): HTMLElement {
    return screen.getByRole('link', { name: text(language, 'reservations.my.title') });
  }

  it.each(['ru', 'en'] as const)(
    'F6 T063 US4.1, FR-039: одна ссылка на /reservations — после h1, до напоминаний и списка (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderShared(() => jsonResponse(200, LIST), remindersHandler(makeReminder()));
      const first = await screen.findByRole('link', { name: 'На Новый год' });
      const reminders = await screen.findByRole('heading', { level: 2 });

      const link = reservationsLink(language);

      expect(link.getAttribute('href')).toBe('/reservations');
      expect(link.closest('h1, li')).toBeNull();
      const order = [screen.getByRole('heading', { level: 1 }), link, reminders, first];
      const sorted = [...order].sort((a, b) =>
        a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
      );
      expect(sorted).toEqual(order);
    },
  );

  it.each<[string, FetchHandler]>([
    ['загрузка', () => new Promise<Response>(() => {})],
    ['вишлистов нет', () => jsonResponse(200, EMPTY)],
    ['ошибка', () => errorResponse(500, 'INTERNAL_ERROR')],
  ])('F6 T063 FR-039, Edge Cases: список — %s: ссылка есть', async (_title, list) => {
    renderShared(list);
    await settle();

    expect(reservationsLink().getAttribute('href')).toBe('/reservations');
  });
});

// F9 T044 · ссылка «Архив» (specs/011-gift-history/spec.md US4.1, FR-026; contracts/api.md, «Страницы
// web»; research.md, «Сверка с `main`»: вне списка, порядок прежних элементов тот же). Реализует T046.
describe('SharedListPage F9 T044: «Архив»', () => {
  function renderShared(list: FetchHandler) {
    return renderWithProviders(<TestRoutes />, {
      route: '/shared',
      handlers: { [`GET ${LIST_PATH}`]: list, [REMINDERS_ROUTE]: remindersHandler() },
    });
  }

  it.each(['ru', 'en'] as const)(
    'F9 T044 US4.1, FR-026: одна ссылка на /shared/archive вне заголовка и списка; первая ссылка строки — название (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderShared(() => jsonResponse(200, LIST));
      await screen.findByRole('link', { name: 'На Новый год' });

      const link = screen.getByRole('link', { name: text(language, 'history.archive.link') });
      expect(link.getAttribute('href')).toBe('/shared/archive');
      expect(link.closest('h1, li')).toBeNull();
      expect(
        screen
          .getAllByRole('listitem')
          .map((item) => within(item).getAllByRole('link')[0]?.textContent.trim()),
      ).toEqual(LIST.wishlists.map(({ title }) => title));
      // Архив страница сама не читает (R-14).
      expect(requestsTo(fetchMock, 'GET', `${LIST_PATH}/archive`)).toEqual([]);
    },
  );

  it.each<[string, FetchHandler]>([
    ['загрузка', () => new Promise<Response>(() => {})],
    ['вишлистов нет', () => jsonResponse(200, EMPTY)],
    ['ошибка', () => errorResponse(500, 'INTERNAL_ERROR')],
  ])('F9 T044 FR-026: список — %s: ссылка «Архив» есть', async (_title, list) => {
    await i18n.changeLanguage('ru');
    renderShared(list);
    await settle();

    expect(
      screen.getByRole('link', { name: text('ru', 'history.archive.link') }).getAttribute('href'),
    ).toBe('/shared/archive');
  });
});
