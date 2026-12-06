import {
  wishlistSchema,
  wishlistWishesResponseSchema,
  type Wishlist,
  type WishlistWishesResponse,
} from '@family-wishlist/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { findAlert, requestsTo, text } from '../test/page';
import { errorResponse, jsonResponse, renderWithProviders } from '../test/render';
import { WishlistPage } from './WishlistPage';

// F4 T031 · User Story 1, L-3 `GET /api/wishlists/:wishlistId`, L-6 `GET /api/wishlists/:wishlistId/wishes`
// (FR-017, FR-021; contracts/api.md, «Страницы web»). Данные вымышленные (C14).

const WISHLIST_ID = '00000000-0000-4000-8000-000000000501';
const CONCRETE_ID = '00000000-0000-4000-8000-000000000511';
const ABSTRACT_ID = '00000000-0000-4000-8000-000000000512';
const CONCRETE_URL = 'https://Example.test/A%20b/?q=1#x';
const ADD_PAGE = 'страница добавления из пула';
const WISH_PAGE = 'страница желания';
const LIST_PAGE = 'список вишлистов';

const WISHLIST: Wishlist = wishlistSchema.parse({
  id: WISHLIST_ID,
  title: 'На день рождения',
  event: null,
  createdAt: '2026-12-05T10:00:00.000Z',
});

const EMPTY: WishlistWishesResponse = { wishes: [], nextCursor: null };

// Порядок ответа — порядок добавления (FR-013).
const WISHES: WishlistWishesResponse = wishlistWishesResponseSchema.parse({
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
      description: null,
      url: null,
      price: '1500.50',
      currency: 'AED',
      createdAt: '2026-12-05T10:00:01.000Z',
    },
  ],
  nextCursor: null,
});

function TestRoutes() {
  return (
    <Routes>
      <Route path="/wishlists/:wishlistId" element={<WishlistPage />} />
      <Route path="/wishlists/:wishlistId/add" element={<p>{ADD_PAGE}</p>} />
      <Route path="/wishes/:wishId" element={<p>{WISH_PAGE}</p>} />
      <Route path="/wishlists" element={<p>{LIST_PAGE}</p>} />
    </Routes>
  );
}

function renderWishlist(wishes: WishlistWishesResponse) {
  return renderWithProviders(<TestRoutes />, {
    route: `/wishlists/${WISHLIST_ID}`,
    handlers: {
      [`GET /api/wishlists/${WISHLIST_ID}`]: () => jsonResponse(200, WISHLIST),
      [`GET /api/wishlists/${WISHLIST_ID}/wishes`]: () => jsonResponse(200, wishes),
    },
  });
}

function visible(value: string | null | undefined): string {
  return (value ?? '').replace(/[\u00A0\u202F]/g, ' ');
}

// Ожидаемый вывод `Price` (F2, R-7) для языка ru.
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

function itemOf(title: string): HTMLElement {
  const link = screen.getByRole('link', { name: title });
  const item = link.closest('li');
  expect(item, `желание «${title}» не в listitem`).not.toBeNull();
  return item as HTMLElement;
}

describe('WishlistPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F4 T031 L-3, L-6: страница показывает название вишлиста; первая страница желаний — без cursor', async () => {
    const { fetchMock } = renderWishlist(WISHES);

    expect(await screen.findByText('На день рождения')).toBeDefined();
    await screen.findByRole('link', { name: 'Наушники' });
    const requests = requestsTo(fetchMock, 'GET', `/api/wishlists/${WISHLIST_ID}/wishes`);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url.searchParams.has('cursor')).toBe(false);
  });

  it.each(['ru', 'en'] as const)(
    'F4 T031 FR-021: пустой вишлист — wishlists.view.empty и «Добавить желания из пула» на /wishlists/:wishlistId/add (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderWishlist(EMPTY);

      expect(await screen.findByText(text(language, 'wishlists.view.empty'))).toBeDefined();
      expect(screen.queryAllByRole('listitem')).toHaveLength(0);
      const add = await screen.findByRole('link', {
        name: text(language, 'wishlists.view.addWishes'),
      });
      expect(add.getAttribute('href')).toBe(`/wishlists/${WISHLIST_ID}/add`);
    },
  );

  it('F4 T031 FR-021: «Добавить желания из пула» открывает пул для выбора', async () => {
    renderWishlist(EMPTY);

    fireEvent.click(
      await screen.findByRole('link', { name: text('ru', 'wishlists.view.addWishes') }),
    );

    expect(await screen.findByText(ADD_PAGE)).toBeDefined();
  });

  it('F4 T031 FR-017: желания в порядке ответа, название — ссылка на /wishes/:wishId', async () => {
    renderWishlist(WISHES);

    await screen.findByRole('link', { name: 'Наушники' });
    const titles = screen
      .getAllByRole('listitem')
      .map((item) => within(item).queryAllByRole('link')[0]?.textContent.trim());
    expect(titles).toEqual(['Наушники', 'Что-нибудь к чаю']);
    expect(itemOf('Наушники').querySelector(`a[href="/wishes/${CONCRETE_ID}"]`)).not.toBeNull();
    expect(screen.queryByText(text('ru', 'wishlists.view.empty'))).toBeNull();

    fireEvent.click(screen.getByRole('link', { name: 'Что-нибудь к чаю' }));
    expect(await screen.findByText(WISH_PAGE)).toBeDefined();
  });

  it('F4 T031 FR-017: цена показана компонентом Price в валюте желания', async () => {
    renderWishlist(WISHES);
    await screen.findByRole('link', { name: 'Что-нибудь к чаю' });

    expect(visible(itemOf('Что-нибудь к чаю').textContent)).toContain(
      formattedPrice('1500.50', 'AED'),
    );
    expect(itemOf('Наушники').textContent).not.toContain('AED');
  });

  it('F4 T031 FR-017: ссылка желания — WishUrl: <a target="_blank" rel="noopener noreferrer"> с href без изменений', async () => {
    renderWishlist(WISHES);
    await screen.findByRole('link', { name: 'Наушники' });

    const anchors = Array.from(
      itemOf('Наушники').querySelectorAll<HTMLAnchorElement>('a[target="_blank"]'),
    );
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.getAttribute('href')).toBe(CONCRETE_URL);
    expect(anchors[0]?.getAttribute('rel')?.split(/\s+/).sort()).toEqual([
      'noopener',
      'noreferrer',
    ]);
    expect(itemOf('Что-нибудь к чаю').querySelectorAll('a[target="_blank"]')).toHaveLength(0);
  });

  it('F4 T031 R-5: при nextCursor: null кнопки wishlists.view.loadMore нет', async () => {
    const { fetchMock } = renderWishlist(WISHES);
    await screen.findByRole('link', { name: 'Наушники' });

    expect(
      screen.queryByRole('button', { name: text('ru', 'wishlists.view.loadMore') }),
    ).toBeNull();
    expect(requestsTo(fetchMock, 'GET', `/api/wishlists/${WISHLIST_ID}/wishes`)).toHaveLength(1);
  });

  // F4 T042 · User Story 2 (FR-040…FR-042; contracts/api.md, «Страницы web»: «`404` на страницах
  // вишлиста и события — `errors.notFound` и ссылка на список»).
  function renderForeign(wishlistId: string) {
    return renderWithProviders(<TestRoutes />, {
      route: `/wishlists/${wishlistId}`,
      handlers: {
        [`GET /api/wishlists/${wishlistId}`]: () => errorResponse(404, 'NOT_FOUND'),
        [`GET /api/wishlists/${wishlistId}/wishes`]: () => errorResponse(404, 'NOT_FOUND'),
      },
    });
  }

  function expectNoWishlistData() {
    expect(screen.queryByText('На день рождения')).toBeNull();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.queryByRole('link', { name: text('ru', 'wishlists.view.addWishes') })).toBeNull();
  }

  it.each(['ru', 'en'] as const)(
    'F4 T042 AC-13, FR-040: 404 — errors.notFound и ссылка wishlists.view.backToList на /wishlists, данных нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderForeign(WISHLIST_ID);

      await findAlert(text(language, 'errors.notFound'));
      const back = screen.getByRole('link', { name: text(language, 'wishlists.view.backToList') });
      expect(back.getAttribute('href')).toBe('/wishlists');
      expectNoWishlistData();

      fireEvent.click(back);
      expect(await screen.findByText(LIST_PAGE)).toBeDefined();
    },
  );

  it('F4 T042 FR-042: wishlistId не в формате UUID — запрос уходит как есть, 404 даёт тот же отказ', async () => {
    const { fetchMock } = renderForeign('not-a-uuid');

    await findAlert(text('ru', 'errors.notFound'));
    expect(requestsTo(fetchMock, 'GET', '/api/wishlists/not-a-uuid')).toHaveLength(1);
    expect(
      screen.getByRole('link', { name: text('ru', 'wishlists.view.backToList') }),
    ).toBeDefined();
    expectNoWishlistData();
  });
});
