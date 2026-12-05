import { wishPoolResponseSchema, type WishPoolResponse } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { requestsTo, text } from '../test/page';
import { jsonResponse, renderWithProviders, translation } from '../test/render';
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
      createdAt: '2026-12-05T10:00:02.000Z',
    },
    {
      id: ABSTRACT_ID,
      title: 'Что-нибудь к чаю',
      description: 'Любой листовой',
      url: null,
      price: '1500.50',
      currency: 'AED',
      createdAt: '2026-12-05T10:00:01.000Z',
    },
    {
      id: UNSAFE_ID,
      title: 'Странная ссылка',
      description: null,
      url: UNSAFE_URL,
      price: null,
      currency: null,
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

  it('T020, FR-016, R-15: при nextCursor: null кнопки «Показать ещё» нет и второй страницы не запрашивается', async () => {
    const { fetchMock } = renderPool(POOL);
    await findItems();

    // Ключ wishes.pool.loadMore добавляет T049; до него кнопки с таким текстом нет тем более.
    const loadMore = translation('ru', 'wishes.pool.loadMore');
    if (loadMore) {
      expect(screen.queryByRole('button', { name: loadMore })).toBeNull();
    }
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', '/api/wishes')).toHaveLength(1);
    });
  });
});
