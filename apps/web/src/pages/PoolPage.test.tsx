import { wishPoolResponseSchema, type WishPoolResponse } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { deferredResponse, findAlert, findButton, requestsTo, text, urlOf } from '../test/page';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
  type FetchMock,
} from '../test/render';
import { PoolPage } from './PoolPage';

// T020 · User Story 1, W-1 `GET /api/wishes` (FR-013, FR-014, FR-019, SC-002; contracts/api.md,
// «Страницы web»). Данные вымышленные (C14).

const POOL_ROUTE = 'GET /api/wishes';
const NEW_WISH = 'страница создания желания';
const WISH_PAGE = 'страница желания';

const ABSTRACT_ID = '00000000-0000-4000-8000-000000000101';
const CONCRETE_ID = '00000000-0000-4000-8000-000000000102';
const UNSAFE_ID = '00000000-0000-4000-8000-000000000103';
const CONCRETE_URL = 'https://Example.test/A%20b/?q=1#x';
// Ответ API такую ссылку не содержит (R-8); web — второй рубеж.
const UNSAFE_URL = 'javascript:alert(1)';

const EMPTY: WishPoolResponse = { wishes: [], nextCursor: null };

// Порядок ответа — порядок пула (FR-013): новое — первое.
const POOL: WishPoolResponse = wishPoolResponseSchema.parse({
  wishes: [
    {
      id: CONCRETE_ID,
      title: 'Наушники',
      description: null,
      url: CONCRETE_URL,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
      createdAt: '2026-12-05T10:00:02.000Z',
    },
    {
      id: ABSTRACT_ID,
      title: 'Что-нибудь к чаю',
      description: 'Любой листовой',
      url: null,
      price: '1500.50',
      currency: 'AED',
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
      createdAt: '2026-12-05T10:00:01.000Z',
    },
    {
      id: UNSAFE_ID,
      title: 'Странная ссылка',
      description: null,
      url: UNSAFE_URL,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
      createdAt: '2026-12-05T10:00:00.000Z',
    },
  ],
  nextCursor: null,
});

function TestRoutes() {
  return (
    <Routes>
      <Route path="/wishes" element={<PoolPage />} />
      <Route path="/wishes/new" element={<p>{NEW_WISH}</p>} />
      <Route path="/wishes/:wishId" element={<p>{WISH_PAGE}</p>} />
    </Routes>
  );
}

function renderPool(pool: WishPoolResponse) {
  return renderWithProviders(<TestRoutes />, {
    route: '/wishes',
    handlers: { [POOL_ROUTE]: () => jsonResponse(200, pool) },
  });
}

// T047 · User Story 5, «Показать ещё» (FR-016, R-15). Курсор для web непрозрачен (R-3).
const CURSOR_1 = 'b3BhcXVlLWN1cnNvci0x';
const CURSOR_2 = 'b3BhcXVlLWN1cnNvci0y';

const PAGED_TITLES = ['Первое', 'Второе', 'Третье', 'Четвёртое'];

function page(titles: string[], nextCursor: string | null): WishPoolResponse {
  return wishPoolResponseSchema.parse({
    wishes: titles.map((title) => ({
      id: `00000000-0000-4000-8000-${String(PAGED_TITLES.indexOf(title) + 1).padStart(12, '0')}`,
      title,
      description: null,
      url: null,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
      createdAt: '2026-12-05T10:00:00.000Z',
    })),
    nextCursor,
  });
}

// Страницы пула по `cursor` запроса: `''` — первая страница (без `cursor`).
// `custom` — обработчик страницы вместо готового ответа.
function renderPages(
  pages: Record<string, WishPoolResponse>,
  custom: Record<string, FetchHandler> = {},
) {
  return renderWithProviders(<TestRoutes />, {
    route: '/wishes',
    handlers: {
      [POOL_ROUTE]: (init) => {
        // Текущий запрос — последний вызов заглушки: обработчик получает только `init`.
        const input = (globalThis.fetch as FetchMock).mock.calls.at(-1)?.[0];
        const cursor = input === undefined ? null : urlOf(input).searchParams.get('cursor');
        const key = cursor ?? '';
        const handler = custom[key];
        if (handler) return handler(init);
        const response = pages[key];
        return response ? jsonResponse(200, response) : errorResponse(404, 'NOT_FOUND');
      },
    },
  });
}

function titlesInOrder(): string[] {
  return screen
    .getAllByRole('listitem')
    .map((item) => within(item).getAllByRole('link')[0]?.textContent ?? '');
}

// Кнопка недоступна: `disabled`, `aria-disabled` или убрана на время загрузки.
function unavailable(button: HTMLButtonElement): boolean {
  return !button.isConnected || button.disabled || button.getAttribute('aria-disabled') === 'true';
}

function visible(value: string | null | undefined): string {
  return (value ?? '').replace(/[\u00A0\u202F]/g, ' ');
}

// Ожидаемый вывод `Price` (R-7) для языка ru.
function formattedPrice(price: string, currency: string): string {
  const digits = new Intl.NumberFormat('ru', {
    style: 'currency',
    currency,
  }).resolvedOptions().maximumFractionDigits;
  return visible(
    new Intl.NumberFormat('ru', {
      style: 'currency',
      currency,
      minimumFractionDigits: Math.min(digits ?? 2, 2),
      maximumFractionDigits: 2,
    }).format(price as `${number}`),
  );
}

async function findTitle(): Promise<HTMLElement> {
  return screen.findByRole('heading', { level: 1, name: text('ru', 'wishes.pool.title') });
}

async function findItems(): Promise<HTMLElement[]> {
  return screen.findAllByRole('listitem');
}

function itemOf(title: string): HTMLElement {
  const link = screen.getByRole('link', { name: title });
  const item = link.closest('li');
  expect(item, `элемент пула «${title}» не в listitem`).not.toBeNull();
  return item as HTMLElement;
}

describe('PoolPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T020, FR-013, W-1: первая страница — GET /api/wishes без cursor', async () => {
    const { fetchMock } = renderPool(POOL);

    await findTitle();
    await findItems();
    const requests = requestsTo(fetchMock, 'GET', '/api/wishes');
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url.searchParams.has('cursor')).toBe(false);
  });

  it('T020, FR-019, US1-7: пустой пул — текст wishes.pool.empty и действие «Создать желание» на /wishes/new', async () => {
    renderPool(EMPTY);

    await findTitle();
    expect(await screen.findByText(text('ru', 'wishes.pool.empty'))).toBeDefined();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    // Пустой пул: ни элементов, ни «Показать ещё».
    expect(screen.queryAllByRole('button')).toHaveLength(0);

    const create = screen.getByRole('link', { name: text('ru', 'wishes.pool.create') });
    expect(create.getAttribute('href')).toBe('/wishes/new');
    fireEvent.click(create);
    expect(await screen.findByText(NEW_WISH)).toBeDefined();
  });

  it('T020, FR-013, FR-014: элементы пула — в порядке ответа, название — ссылка на /wishes/:wishId', async () => {
    renderPool(POOL);

    const items = await findItems();
    expect(items).toHaveLength(POOL.wishes.length);
    POOL.wishes.forEach((wish, index) => {
      const link = within(items[index] as HTMLElement).getByRole('link', { name: wish.title });
      expect(link.getAttribute('href')).toBe(`/wishes/${wish.id}`);
    });
    expect(screen.queryByText(text('ru', 'wishes.pool.empty'))).toBeNull();

    fireEvent.click(screen.getByRole('link', { name: 'Что-нибудь к чаю' }));
    expect(await screen.findByText(WISH_PAGE)).toBeDefined();
  });

  it('T020, FR-014, FR-018, R-7: цена показана компонентом Price в валюте желания по локали', async () => {
    renderPool(POOL);
    await findItems();

    expect(visible(itemOf('Что-нибудь к чаю').textContent)).toContain(
      formattedPrice('1500.50', 'AED'),
    );
    // Без цены — ни кода, ни символа валюты.
    expect(itemOf('Наушники').textContent).not.toContain('AED');
  });

  it('T020, FR-014, R-8: ссылка желания — <a target="_blank" rel="noopener noreferrer"> с href без изменений', async () => {
    renderPool(POOL);
    await findItems();

    const anchors = Array.from(
      itemOf('Наушники').querySelectorAll<HTMLAnchorElement>('a[target="_blank"]'),
    );
    expect(anchors).toHaveLength(1);
    const anchor = anchors[0];
    expect(anchor?.getAttribute('href')).toBe(CONCRETE_URL);
    expect(anchor?.getAttribute('rel')?.split(/\s+/).sort()).toEqual(['noopener', 'noreferrer']);

    // У желания без ссылки внешней ссылки нет.
    expect(itemOf('Что-нибудь к чаю').querySelectorAll('a[target="_blank"]')).toHaveLength(0);
  });

  it('T020, R-8: href выставляется только для http:/https: — ссылки javascript: в разметке нет', async () => {
    renderPool(POOL);
    await findItems();

    for (const anchor of document.querySelectorAll('a[href]')) {
      const href = anchor.getAttribute('href') ?? '';
      expect(href.toLowerCase().startsWith('javascript:'), href).toBe(false);
    }
    const unsafeItem = itemOf('Странная ссылка');
    for (const anchor of unsafeItem.querySelectorAll('a[href]')) {
      expect(anchor.getAttribute('href')).toBe(`/wishes/${UNSAFE_ID}`);
    }
  });

  it('T020, T047, FR-016, R-15: при nextCursor: null кнопки wishes.pool.loadMore нет и второй страницы не запрашивается', async () => {
    const { fetchMock } = renderPool(POOL);
    await findItems();

    expect(screen.queryByRole('button', { name: text('ru', 'wishes.pool.loadMore') })).toBeNull();
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', '/api/wishes')).toHaveLength(1);
    });
  });

  it('T047, FR-016, R-15: при nextCursor есть кнопка wishes.pool.loadMore', async () => {
    renderPages({ '': page(['Первое', 'Второе'], CURSOR_1) });
    await findItems();

    const loadMore = await findButton(text('ru', 'wishes.pool.loadMore'));
    expect(loadMore.disabled).toBe(false);
  });

  it('T047, FR-016, AC-3: «Показать ещё» запрашивает GET /api/wishes?cursor=<nextCursor> и добавляет желания под загруженными', async () => {
    const { fetchMock } = renderPages({
      '': page(['Первое', 'Второе'], CURSOR_1),
      [CURSOR_1]: page(['Третье', 'Четвёртое'], null),
    });
    await findItems();

    fireEvent.click(await findButton(text('ru', 'wishes.pool.loadMore')));

    await screen.findByRole('link', { name: 'Четвёртое' });
    const requests = requestsTo(fetchMock, 'GET', '/api/wishes');
    expect(requests).toHaveLength(2);
    expect(requests[1]?.url.searchParams.get('cursor')).toBe(CURSOR_1);
    expect(titlesInOrder()).toEqual(['Первое', 'Второе', 'Третье', 'Четвёртое']);
  });

  it('T047, FR-016, US5-3: после страницы с nextCursor: null кнопки нет', async () => {
    const { fetchMock } = renderPages({
      '': page(['Первое'], CURSOR_1),
      [CURSOR_1]: page(['Второе'], CURSOR_2),
      [CURSOR_2]: page(['Третье'], null),
    });
    await findItems();

    fireEvent.click(await findButton(text('ru', 'wishes.pool.loadMore')));
    await screen.findByRole('link', { name: 'Второе' });
    // Вторая страница с nextCursor: кнопка осталась.
    fireEvent.click(await findButton(text('ru', 'wishes.pool.loadMore')));
    await screen.findByRole('link', { name: 'Третье' });

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: text('ru', 'wishes.pool.loadMore') })).toBeNull();
    });
    const cursors = requestsTo(fetchMock, 'GET', '/api/wishes').map((request) =>
      request.url.searchParams.get('cursor'),
    );
    expect(cursors).toEqual([null, CURSOR_1, CURSOR_2]);
    expect(titlesInOrder()).toEqual(['Первое', 'Второе', 'Третье']);
  });

  it('T047, FR-016: во время загрузки кнопка недоступна, повторное нажатие не запрашивает страницу ещё раз', async () => {
    const pending = deferredResponse();
    const { fetchMock } = renderPages(
      { '': page(['Первое'], CURSOR_1) },
      { [CURSOR_1]: () => pending.promise },
    );
    await findItems();

    const loadMore = await findButton(text('ru', 'wishes.pool.loadMore'));
    fireEvent.click(loadMore);

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', '/api/wishes')).toHaveLength(2);
    });
    await waitFor(() => {
      expect(unavailable(loadMore)).toBe(true);
    });
    fireEvent.click(loadMore);
    expect(requestsTo(fetchMock, 'GET', '/api/wishes')).toHaveLength(2);

    pending.resolve(jsonResponse(200, page(['Второе'], null)));
    await screen.findByRole('link', { name: 'Второе' });
    expect(requestsTo(fetchMock, 'GET', '/api/wishes')).toHaveLength(2);
  });

  // R-6 (ревью T058). Источник: contracts/api.md «Страницы web» (код ошибки → i18n-ключ,
  // `errorMessageKey`), W-1; FR-016, FR-030. Ошибка объявляется в `role="alert"`.
  it.each([
    ['500 INTERNAL_ERROR', 'errors.generic', () => errorResponse(500, 'INTERNAL_ERROR')],
    ['500 без конверта', 'errors.generic', () => new Response('oops', { status: 500 })],
    ['401 UNAUTHENTICATED', 'errors.unauthenticated', () => errorResponse(401, 'UNAUTHENTICATED')],
  ] as const)(
    'R-6, W-1, FR-030: ошибка первой страницы (%s) — текст %s в role="alert", пула и «Показать ещё» нет',
    async (_title, key, respond) => {
      renderWithProviders(<TestRoutes />, {
        route: '/wishes',
        handlers: { [POOL_ROUTE]: () => respond() },
      });

      await findTitle();
      await findAlert(text('ru', key));
      expect(screen.queryAllByRole('listitem')).toHaveLength(0);
      expect(screen.queryByText(text('ru', 'wishes.pool.empty'))).toBeNull();
      expect(screen.queryByRole('button', { name: text('ru', 'wishes.pool.loadMore') })).toBeNull();
      expect(screen.queryByRole('status')).toBeNull();
    },
  );

  it('R-6, FR-016: ошибка второй страницы (500) — загруженные желания остаются в прежнем порядке, показан errors.generic в role="alert"', async () => {
    const { fetchMock } = renderPages(
      { '': page(['Первое', 'Второе'], CURSOR_1) },
      { [CURSOR_1]: () => errorResponse(500, 'INTERNAL_ERROR') },
    );
    await findItems();
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(await findButton(text('ru', 'wishes.pool.loadMore')));

    await findAlert(text('ru', 'errors.generic'));
    expect(requestsTo(fetchMock, 'GET', '/api/wishes')).toHaveLength(2);
    expect(titlesInOrder()).toEqual(['Первое', 'Второе']);
  });
});
