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
import { ProfileRoute } from '../profiles/ProfileRoute';
import {
  CHILD,
  CHILDREN_ROUTE,
  childrenHandler,
  expectNoProfileLabel,
  expectProfileHeader,
  findProfileLabel,
  MANAGER,
} from '../test/profiles';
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
      gifted: false,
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
      gifted: false,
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
      gifted: false,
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
      gifted: false,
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

// T055 · F3 User Story 3: миниатюра и магазин в пуле (specs/004-link-parsing/research.md, R-22;
// spec.md FR-016, FR-017, FR-019, FR-020; AC-9; решение M3 2026-12-06).
// Интерфейс, зафиксированный тестом:
//   - у КАЖДОГО желания пула — `WishImage` 64 × 64 с `loading="lazy"`: при `imageUrl` —
//     `<img width="64" height="64" loading="lazy" referrerpolicy="no-referrer" alt="">`, без
//     картинки (включая желания F2) и при ошибке загрузки — заглушка `aria-hidden="true"` с
//     inline-размером 64px × 64px;
//   - магазин — отдельный элемент с текстом магазина без подписи, после ссылки-названия и вне её;
//     без магазина (`store: null`) элемента магазина нет.
const IMAGE_ID = '00000000-0000-4000-8000-000000000111';
const STORE_ONLY_ID = '00000000-0000-4000-8000-000000000112';
const LEGACY_ID = '00000000-0000-4000-8000-000000000113';
const IMAGE_SRC = 'https://img.shop.test/pool-a.jpg';
const IMAGE_STORE = 'Магазин A';
const PARTIAL_STORE = 'shop.test';

const F3_POOL: WishPoolResponse = wishPoolResponseSchema.parse({
  wishes: [
    {
      id: IMAGE_ID,
      title: 'Кофемолка',
      description: null,
      url: 'https://www.shop.test/item/a',
      price: null,
      currency: null,
      imageUrl: IMAGE_SRC,
      store: IMAGE_STORE,
      parseStatus: 'success',
      createdAt: '2026-12-06T10:00:02.000Z',
      gifted: false,
    },
    {
      id: STORE_ONLY_ID,
      title: 'Только название',
      description: null,
      url: 'https://shop.test/item/b',
      price: null,
      currency: null,
      imageUrl: null,
      store: PARTIAL_STORE,
      parseStatus: 'partial',
      createdAt: '2026-12-06T10:00:01.000Z',
      gifted: false,
    },
    {
      // Желание F2: без ссылки, картинки и магазина (FR-020).
      id: LEGACY_ID,
      title: 'Желание до F3',
      description: null,
      url: null,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
      createdAt: '2026-12-06T10:00:00.000Z',
      gifted: false,
    },
  ],
  nextCursor: null,
});

// Заглушка `WishImage`: `aria-hidden="true"` с inline-размером.
function placeholdersIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[aria-hidden="true"]')).filter(
    (element) => element.style.width !== '' && element.style.height !== '',
  );
}

function imagesIn(root: HTMLElement): HTMLImageElement[] {
  return Array.from(root.querySelectorAll('img'));
}

function expectPlaceholder64(item: HTMLElement, title: string) {
  expect(imagesIn(item), `${title}: <img> вместо заглушки`).toHaveLength(0);
  const placeholders = placeholdersIn(item);
  expect(placeholders, `${title}: заглушка 64 × 64 с aria-hidden="true"`).toHaveLength(1);
  expect(placeholders[0]?.style.width).toBe('64px');
  expect(placeholders[0]?.style.height).toBe('64px');
}

// Магазин — текст после названия, вне ссылки-названия.
function expectStoreUnderTitle(item: HTMLElement, title: string, store: string) {
  const titleLink = within(item).getByRole('link', { name: title });
  const storeElement = within(item).getByText(store);
  expect(titleLink.contains(storeElement), 'магазин внутри ссылки-названия').toBe(false);
  expect(
    titleLink.compareDocumentPosition(storeElement) & Node.DOCUMENT_POSITION_FOLLOWING,
    'магазин не после названия',
  ).toBeTruthy();
}

describe('PoolPage F3 T055: миниатюра и магазин', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T055, R-22, FR-016, FR-017, FR-018, AC-9: желание с картинкой — <img> 64 × 64, loading="lazy", referrerpolicy="no-referrer", alt=""', async () => {
    renderPool(F3_POOL);
    await findItems();

    const images = imagesIn(itemOf('Кофемолка'));
    expect(images).toHaveLength(1);
    const img = images[0];
    expect(img?.getAttribute('src')).toBe(IMAGE_SRC);
    expect(img?.getAttribute('width')).toBe('64');
    expect(img?.getAttribute('height')).toBe('64');
    expect(img?.getAttribute('loading')).toBe('lazy');
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(img?.getAttribute('alt')).toBe('');
    expect(placeholdersIn(itemOf('Кофемолка'))).toHaveLength(0);
  });

  it('T055, R-22, FR-020, решение M3: у каждого желания — ровно одна миниатюра 64 × 64: картинка или заглушка; желания без картинки, включая F2, — заглушка', async () => {
    renderPool(F3_POOL);
    const items = await findItems();

    for (const item of items) {
      const count = imagesIn(item).length + placeholdersIn(item).length;
      expect(count, item.textContent).toBe(1);
    }
    expectPlaceholder64(itemOf('Только название'), 'Только название');
    expectPlaceholder64(itemOf('Желание до F3'), 'Желание до F3');
    // Ни одной картинки, кроме картинки желания: адрес из ответа — только в src.
    expect(imagesIn(document.body).map((img) => img.getAttribute('src'))).toEqual([IMAGE_SRC]);
  });

  it('T055, R-22, FR-020, решение M3: пул желаний F2 (POOL) — заглушка у каждого желания', async () => {
    renderPool(POOL);
    const items = await findItems();

    expect(items).toHaveLength(POOL.wishes.length);
    for (const wish of POOL.wishes) {
      expectPlaceholder64(itemOf(wish.title), wish.title);
    }
  });

  it('T055, FR-019, N-UX-06, AC-9: ошибка загрузки картинки — заглушка 64 × 64, магазин виден', async () => {
    renderPool(F3_POOL);
    await findItems();
    const img = imagesIn(itemOf('Кофемолка'))[0];
    expect(img).toBeDefined();

    fireEvent.error(img as HTMLImageElement);

    await waitFor(() => {
      expectPlaceholder64(itemOf('Кофемолка'), 'Кофемолка');
    });
    expectStoreUnderTitle(itemOf('Кофемолка'), 'Кофемолка', IMAGE_STORE);
  });

  it('T055, R-22, FR-016: магазин — текст под названием у желаний с картинкой и без неё', async () => {
    renderPool(F3_POOL);
    await findItems();

    expectStoreUnderTitle(itemOf('Кофемолка'), 'Кофемолка', IMAGE_STORE);
    expectStoreUnderTitle(itemOf('Только название'), 'Только название', PARTIAL_STORE);
  });

  it('T055, FR-020: желание F2 (imageUrl: null, store: null) — заглушка картинки, магазина нет', async () => {
    renderPool(F3_POOL);
    await findItems();

    const legacy = itemOf('Желание до F3');
    expectPlaceholder64(legacy, 'Желание до F3');
    // Без ссылки, цены и магазина в элементе — только название.
    expect(legacy.textContent.trim()).toBe('Желание до F3');
    expect(legacy.textContent).not.toContain('null');
  });
});

// F8 T033 · пул выбранного профиля (specs/007-child-profiles/research.md, R-11; contracts/api.md,
// «Страницы web»; spec.md FR-009, FR-012, FR-041; US2 сценарии 1, 2, 5, 10). Под
// `/profiles/:profileId` (`ProfileRoute`) каждый W-1 несёт `X-Profile-Id`, ссылки сохраняют префикс.
// Данные вымышленные (C14).
describe('F8 T033 PoolPage: выбранный профиль', () => {
  function ProfileRoutes() {
    return (
      <Routes>
        <Route path="/wishes" element={<PoolPage />} />
        <Route path="/profiles/:profileId" element={<ProfileRoute />}>
          <Route path="wishes" element={<PoolPage />} />
          <Route path="wishes/new" element={<p>{NEW_WISH}</p>} />
          <Route path="wishes/:wishId" element={<p>{WISH_PAGE}</p>} />
        </Route>
      </Routes>
    );
  }

  function renderProfilePool(
    route: string,
    pool: FetchHandler = () => jsonResponse(200, POOL),
    children = [CHILD],
  ) {
    return renderWithProviders(<ProfileRoutes />, {
      route,
      me: MANAGER,
      handlers: { [CHILDREN_ROUTE]: childrenHandler(...children), [POOL_ROUTE]: pool },
    });
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T033 FR-012, US2 сценарий 1: пул ребёнка — W-1 с X-Profile-Id ребёнка, желания показаны', async () => {
    const { fetchMock } = renderProfilePool(`/profiles/${CHILD.id}/wishes`);

    expect(await screen.findByText('Наушники')).toBeDefined();
    expectProfileHeader(fetchMock, CHILD.id);
  });

  it('F8 T033 FR-041: ссылки пула ребёнка — «Добавить» и желание — с префиксом /profiles/<ребёнок>', async () => {
    renderProfilePool(`/profiles/${CHILD.id}/wishes`);

    const create = await screen.findByRole('link', { name: text('ru', 'wishes.pool.create') });
    expect(create.getAttribute('href')).toBe(`/profiles/${CHILD.id}/wishes/new`);
    const wish = await screen.findByRole('link', { name: 'Наушники' });
    expect(wish.getAttribute('href')).toBe(`/profiles/${CHILD.id}/wishes/${CONCRETE_ID}`);

    fireEvent.click(wish);
    expect(await screen.findByText(WISH_PAGE)).toBeDefined();
  });

  it('F8 T033 FR-012: «Показать ещё» в пуле ребёнка — W-1 с cursor и X-Profile-Id', async () => {
    const { fetchMock } = renderProfilePool(`/profiles/${CHILD.id}/wishes`, () => {
      const input = (globalThis.fetch as FetchMock).mock.calls.at(-1)?.[0];
      const cursor = input === undefined ? null : urlOf(input).searchParams.get('cursor');
      return jsonResponse(
        200,
        cursor === null ? page(['Первое'], CURSOR_1) : page(['Второе'], null),
      );
    });

    fireEvent.click(await findButton(text('ru', 'wishes.pool.loadMore')));

    expect(await screen.findByText('Второе')).toBeDefined();
    expect(requestsTo(fetchMock, 'GET', '/api/wishes')).toHaveLength(2);
    expectProfileHeader(fetchMock, CHILD.id);
  });

  it('F8 T033 FR-009, US2 сценарий 2: в пуле ребёнка — метка с его именем', async () => {
    renderProfilePool(`/profiles/${CHILD.id}/wishes`);

    await findProfileLabel(text('ru', 'profiles.label'), CHILD.displayName);
  });

  it('F8 T033 FR-011, FR-009, US2 сценарий 10: свой пул управляющего — W-1 без X-Profile-Id, ссылки без префикса, метка с его именем', async () => {
    const { fetchMock } = renderProfilePool('/wishes');

    expect(await screen.findByText('Наушники')).toBeDefined();
    expectProfileHeader(fetchMock, null);
    const create = await screen.findByRole('link', { name: text('ru', 'wishes.pool.create') });
    expect(create.getAttribute('href')).toBe('/wishes/new');
    await findProfileLabel(text('ru', 'profiles.label'), MANAGER.profile.displayName);
  });

  it('F8 T033 FR-009, US2 сценарий 5, I1: без управляемых детей метки нет, пул как в F2', async () => {
    const { fetchMock } = renderProfilePool('/wishes', () => jsonResponse(200, POOL), []);

    expect(await screen.findByText('Наушники')).toBeDefined();
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', '/api/family/children').length).toBeGreaterThan(0);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expectNoProfileLabel(text('ru', 'profiles.label'));
    expectProfileHeader(fetchMock, null);
  });
});

// F9 T030 · «Подарено» в пуле владельца (specs/011-gift-history/spec.md US2.1, FR-016, FR-023;
// contracts/api.md, «Страницы web»; research.md, «Сверка с `main`»). Реализует T032.
describe('F9 T030 PoolPage: «Подарено»', () => {
  it.each(['ru', 'en'] as const)(
    'F9 T030 US2.1, FR-016, FR-023: «Подарено» текстом только у подаренного, без имени; место в пуле прежнее (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderPool({
        ...POOL,
        wishes: POOL.wishes.map((wish) => ({ ...wish, gifted: wish.id === ABSTRACT_ID })),
      });
      await screen.findByText('Наушники');

      const marks = screen.getAllByText(text(language, 'history.gifted'));
      expect(marks).toHaveLength(1);
      expect(itemOf('Что-нибудь к чаю').contains(marks[0]!)).toBe(true);
      expect(marks[0]?.closest('a, button')).toBeNull();
      for (const key of ['history.giftedBy', 'history.giftedByYou']) {
        expect(document.body.textContent, key).not.toContain(text(language, key));
      }
      expect(titlesInOrder()).toEqual(POOL.wishes.map((wish) => wish.title));
    },
  );
});
