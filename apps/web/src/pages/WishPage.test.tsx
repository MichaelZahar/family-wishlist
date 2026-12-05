import { wishSchema, type Wish } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { wishQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import { findAlert, requestsTo, text } from '../test/page';
import { errorResponse, jsonResponse, renderWithProviders } from '../test/render';
import { WishPage } from './WishPage';

// T032 · User Story 2, W-3 `GET /api/wishes/:wishId` (FR-015, FR-029, FR-030; contracts/api.md,
// «Страницы web»). Действия «Изменить» и «Удалить» — T037, T042. Данные вымышленные (C14).

const POOL_PAGE = 'страница пула';

const CONCRETE_ID = '00000000-0000-4000-8000-000000000201';
const ABSTRACT_ID = '00000000-0000-4000-8000-000000000202';
// Желание другого профиля или семьи, удалённое или несуществующее: API отвечает одинаково (FR-029).
const FOREIGN_ID = '00000000-0000-4000-8000-000000000203';
const CONCRETE_URL = 'https://Example.test/A%20b/?q=1#x';

const CONCRETE: Wish = wishSchema.parse({
  id: CONCRETE_ID,
  title: 'Наушники',
  description: 'Закрытые, с проводом',
  url: CONCRETE_URL,
  price: '1500.50',
  currency: 'AED',
  createdAt: '2026-12-05T10:00:00.000Z',
});

const ABSTRACT: Wish = wishSchema.parse({
  id: ABSTRACT_ID,
  title: 'Что-нибудь к чаю',
  description: null,
  url: null,
  price: null,
  currency: null,
  createdAt: '2026-12-05T10:00:01.000Z',
});

function TestRoutes() {
  return (
    <Routes>
      <Route path="/wishes" element={<p>{POOL_PAGE}</p>} />
      <Route path="/wishes/:wishId" element={<WishPage />} />
    </Routes>
  );
}

function renderWish(wishId: string, respond: () => Response) {
  return renderWithProviders(<TestRoutes />, {
    route: `/wishes/${wishId}`,
    handlers: { [`GET /api/wishes/${wishId}`]: respond },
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

async function findWishTitle(title: string): Promise<HTMLElement> {
  return screen.findByRole('heading', { level: 1, name: title });
}

// Отказ без данных желания: ни заголовка желания, ни внешней ссылки, ни цены.
function expectNoWishData(): void {
  for (const wish of [CONCRETE, ABSTRACT]) {
    expect(document.body.textContent).not.toContain(wish.title);
  }
  expect(document.body.textContent).not.toContain(CONCRETE.description ?? '');
  expect(document.querySelectorAll('a[target="_blank"]')).toHaveLength(0);
  expect(visible(document.body.textContent)).not.toContain(formattedPrice('1500.50', 'AED'));
}

describe('WishPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T032, FR-015, W-3: запрос — GET /api/wishes/:wishId с wishId из пути, один', async () => {
    const { fetchMock } = renderWish(CONCRETE_ID, () => jsonResponse(200, CONCRETE));

    await findWishTitle(CONCRETE.title);
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', `/api/wishes/${CONCRETE_ID}`)).toHaveLength(1);
    });
    expect(fetchMock.mock.calls).toHaveLength(1);
  });

  it('T032, FR-015, R-15: ответ W-3 лежит в кэше под ключом wishQueryKey(wishId)', async () => {
    const { queryClient } = renderWish(CONCRETE_ID, () => jsonResponse(200, CONCRETE));

    await findWishTitle(CONCRETE.title);
    expect(queryClient.getQueryData(wishQueryKey(CONCRETE_ID))).toEqual(CONCRETE);
  });

  it('T032, FR-015: показаны название (заголовок h1) и описание', async () => {
    renderWish(CONCRETE_ID, () => jsonResponse(200, CONCRETE));

    await findWishTitle(CONCRETE.title);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByText(CONCRETE.description ?? '')).toBeDefined();
  });

  it('T032, FR-015, R-7: цена показана компонентом Price в валюте желания по локали', async () => {
    renderWish(CONCRETE_ID, () => jsonResponse(200, CONCRETE));

    await findWishTitle(CONCRETE.title);
    expect(visible(document.body.textContent)).toContain(formattedPrice('1500.50', 'AED'));
  });

  it('T032, FR-015, R-8: ссылка — <a target="_blank" rel="noopener noreferrer"> с href без изменений', async () => {
    renderWish(CONCRETE_ID, () => jsonResponse(200, CONCRETE));

    await findWishTitle(CONCRETE.title);
    const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]'));
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.getAttribute('href')).toBe(CONCRETE_URL);
    expect(anchors[0]?.getAttribute('rel')?.split(/\s+/).sort()).toEqual([
      'noopener',
      'noreferrer',
    ]);
  });

  it('T032, FR-015: абстрактное желание без описания, ссылки и цены — только название', async () => {
    renderWish(ABSTRACT_ID, () => jsonResponse(200, ABSTRACT));

    await findWishTitle(ABSTRACT.title);
    expect(document.querySelectorAll('a[target="_blank"]')).toHaveLength(0);
    expect(document.body.textContent).not.toContain('AED');
    expect(document.body.textContent).not.toContain('null');
  });

  it('T032, AC-7, AC-8, FR-029: 404 — текст errors.notFound и ссылка wishes.view.backToPool на /wishes, данных желания нет', async () => {
    renderWish(FOREIGN_ID, () => errorResponse(404, 'NOT_FOUND'));

    await findAlert(text('ru', 'errors.notFound'));
    const back = screen.getByRole('link', { name: text('ru', 'wishes.view.backToPool') });
    expect(back.getAttribute('href')).toBe('/wishes');
    expectNoWishData();

    fireEvent.click(back);
    expect(await screen.findByText(POOL_PAGE)).toBeDefined();
  });

  it('T032, FR-029: wishId не в формате UUID — запрос уходит как есть, 404 даёт тот же отказ', async () => {
    const { fetchMock } = renderWish('not-a-uuid', () => errorResponse(404, 'NOT_FOUND'));

    await findAlert(text('ru', 'errors.notFound'));
    expect(requestsTo(fetchMock, 'GET', '/api/wishes/not-a-uuid')).toHaveLength(1);
    expect(screen.getByRole('link', { name: text('ru', 'wishes.view.backToPool') })).toBeDefined();
    expectNoWishData();
  });

  it('T032, FR-030: 401 на W-3 — текст errors.unauthenticated, данных желания нет', async () => {
    renderWish(CONCRETE_ID, () => errorResponse(401, 'UNAUTHENTICATED'));

    await findAlert(text('ru', 'errors.unauthenticated'));
    expectNoWishData();
  });
});
