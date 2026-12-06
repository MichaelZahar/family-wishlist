import { wishSchema, type Wish } from '@family-wishlist/shared';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { wishesQueryKey, wishlistsQueryKey, wishQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import { fieldErrorText, findAlert, jsonBody, requestsTo, text, writeRequests } from '../test/page';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
} from '../test/render';
import { WishEditPage } from './WishEditPage';

// T037 · User Story 3, W-3 `GET` и W-4 `PUT /api/wishes/:wishId` (FR-015, FR-020, FR-021,
// SC-002; contracts/api.md, «Страницы web»; research.md, R-15). После сохранения — переход на
// `/wishes/:wishId` (решение tasks). F4 T048: после W-4 инвалидируется `['wishlists']` (R-19, FR-010).
// Данные вымышленные (C14).

const WISH_ID = '00000000-0000-4000-8000-000000000301';
const FOREIGN_ID = '00000000-0000-4000-8000-000000000302';
const WISH_PATH = `/api/wishes/${WISH_ID}`;
const WISH_PAGE = 'страница желания';
const POOL = 'страница пула';

const WISH: Wish = wishSchema.parse({
  id: WISH_ID,
  title: 'Наушники',
  description: 'Закрытые, с проводом',
  url: 'https://example.test/headphones',
  price: '1500.50',
  currency: 'AED',
  createdAt: '2026-12-05T10:00:00.000Z',
});

const UPDATED: Wish = { ...WISH, title: 'Наушники беспроводные', url: null };

// Загруженный ранее пул: после W-4 он устарел (R-15).
const CACHED_POOL = { pages: [{ wishes: [WISH], nextCursor: null }], pageParams: [undefined] };

function TestRoutes() {
  return (
    <Routes>
      <Route path="/wishes" element={<p>{POOL}</p>} />
      <Route path="/wishes/:wishId" element={<p>{WISH_PAGE}</p>} />
      <Route path="/wishes/:wishId/edit" element={<WishEditPage />} />
    </Routes>
  );
}

function renderEdit(
  wishId: string,
  { get, put }: { get: FetchHandler; put?: FetchHandler },
): ReturnType<typeof renderWithProviders> {
  const result = renderWithProviders(<TestRoutes />, {
    route: `/wishes/${wishId}/edit`,
    handlers: {
      [`GET /api/wishes/${wishId}`]: get,
      ...(put ? { [`PUT /api/wishes/${wishId}`]: put } : {}),
    },
  });
  result.queryClient.setQueryData(wishesQueryKey, CACHED_POOL);
  return result;
}

async function findField(key: string): Promise<HTMLInputElement | HTMLTextAreaElement> {
  const field = await screen.findByLabelText(text('ru', key));
  return field as HTMLInputElement | HTMLTextAreaElement;
}

// Форма заполнена данными желания, а не пуста: ждём название.
async function findFilledForm(): Promise<void> {
  await waitFor(() => {
    const title = screen.getByLabelText(text('ru', 'wishes.form.title'));
    expect((title as HTMLInputElement).value).toBe(WISH.title);
  });
}

function save(): void {
  fireEvent.click(screen.getByRole('button', { name: text('ru', 'wishes.form.save') }));
}

// Ключ запроса покрыт инвалидацией: префикс ключа вызова совпадает, `exact` не задан.
function invalidates(spy: MockInstance<QueryClient['invalidateQueries']>, key: QueryKey): boolean {
  return spy.mock.calls.some(([filters]) => {
    const options: { queryKey?: QueryKey; exact?: boolean } = filters ?? {};
    const prefix = options.queryKey ?? [];
    if (options.exact && prefix.length !== key.length) return false;
    return prefix.every((part, index) => JSON.stringify(part) === JSON.stringify(key[index]));
  });
}

function spyInvalidate(queryClient: QueryClient) {
  return vi.spyOn(queryClient, 'invalidateQueries');
}

describe('WishEditPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T037, N-UX-04: заголовок страницы — wishes.edit.title; желание запрошено через GET /api/wishes/:wishId', async () => {
    const { fetchMock } = renderEdit(WISH_ID, { get: () => jsonResponse(200, WISH) });

    expect(
      await screen.findByRole('heading', { level: 1, name: text('ru', 'wishes.edit.title') }),
    ).toBeDefined();
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', WISH_PATH)).toHaveLength(1);
    });
  });

  it('T037, FR-015: форма заполнена всеми полями желания', async () => {
    renderEdit(WISH_ID, { get: () => jsonResponse(200, WISH) });
    await findFilledForm();

    expect((await findField('wishes.form.description')).value).toBe(WISH.description);
    expect((await findField('wishes.form.url')).value).toBe(WISH.url);
    expect((await findField('wishes.form.price')).value.replace(',', '.')).toBe('1500.50');
    expect((await findField('wishes.form.currency')).value).toBe('AED');
  });

  it('T037, AC-4, R-10, ✅ Q-23: сохранение отправляет PUT со всеми полями; убранная ссылка — url: null', async () => {
    const { fetchMock } = renderEdit(WISH_ID, {
      get: () => jsonResponse(200, WISH),
      put: () => jsonResponse(200, UPDATED),
    });
    await findFilledForm();

    fireEvent.change(await findField('wishes.form.title'), {
      target: { value: ' Наушники беспроводные ' },
    });
    fireEvent.change(await findField('wishes.form.url'), { target: { value: '' } });
    save();

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'PUT', WISH_PATH)).toHaveLength(1);
    });
    expect(jsonBody(requestsTo(fetchMock, 'PUT', WISH_PATH)[0])).toEqual({
      title: 'Наушники беспроводные',
      description: WISH.description,
      url: null,
      price: '1500.50',
      currency: 'AED',
    });
    expect(writeRequests(fetchMock)).toEqual([`PUT ${WISH_PATH}`]);
  });

  it("T037, FR-020, FR-021, R-15: успешное сохранение инвалидирует ['wishes'] и ['wishes', wishId], ведёт на /wishes/:wishId", async () => {
    const { queryClient } = renderEdit(WISH_ID, {
      get: () => jsonResponse(200, WISH),
      put: () => jsonResponse(200, UPDATED),
    });
    const invalidate = spyInvalidate(queryClient);
    await findFilledForm();
    expect(queryClient.getQueryState(wishesQueryKey)?.isInvalidated).toBe(false);

    fireEvent.change(await findField('wishes.form.title'), {
      target: { value: UPDATED.title },
    });
    save();

    expect(await screen.findByText(WISH_PAGE)).toBeDefined();
    expect(invalidates(invalidate, wishesQueryKey)).toBe(true);
    expect(invalidates(invalidate, wishQueryKey(WISH_ID))).toBe(true);
    // Пул не открыт: инвалидированные страницы ждут перезапроса (R-15).
    expect(queryClient.getQueryState(wishesQueryKey)?.isInvalidated).toBe(true);
  });

  it("F4 T048 R-19, FR-010: успешное сохранение (W-4) инвалидирует ['wishlists'] — вишлисты покажут новое название", async () => {
    const { queryClient } = renderEdit(WISH_ID, {
      get: () => jsonResponse(200, WISH),
      put: () => jsonResponse(200, UPDATED),
    });
    const invalidate = spyInvalidate(queryClient);
    await findFilledForm();

    fireEvent.change(await findField('wishes.form.title'), {
      target: { value: UPDATED.title },
    });
    save();

    expect(await screen.findByText(WISH_PAGE)).toBeDefined();
    expect(invalidates(invalidate, wishlistsQueryKey)).toBe(true);
  });

  it('T037, AC-6, FR-012: 400 VALIDATION_ERROR с fields — ошибка под полем, переход и инвалидация не выполняются', async () => {
    const { fetchMock, queryClient } = renderEdit(WISH_ID, {
      get: () => jsonResponse(200, WISH),
      put: () => errorResponse(400, 'VALIDATION_ERROR', [{ path: 'url', code: 'invalid_format' }]),
    });
    await findFilledForm();
    save();

    const url = await findField('wishes.form.url');
    await waitFor(() => {
      expect(fieldErrorText(url)).toBe(text('ru', 'wishes.form.errors.urlInvalid'));
    });
    expect(requestsTo(fetchMock, 'PUT', WISH_PATH)).toHaveLength(1);
    expect(screen.queryByText(WISH_PAGE)).toBeNull();
    expect(queryClient.getQueryState(wishesQueryKey)?.isInvalidated).toBe(false);
  });

  it('T037, AC-7, AC-8, FR-029: 404 на W-3 — текст errors.notFound и ссылка на пул, формы нет', async () => {
    const { fetchMock } = renderEdit(FOREIGN_ID, {
      get: () => errorResponse(404, 'NOT_FOUND'),
    });

    await findAlert(text('ru', 'errors.notFound'));
    expect(screen.queryByLabelText(text('ru', 'wishes.form.title'))).toBeNull();
    expect(screen.queryByRole('button', { name: text('ru', 'wishes.form.save') })).toBeNull();
    expect(writeRequests(fetchMock)).toEqual([]);

    const back = screen.getByRole('link', { name: text('ru', 'wishes.view.backToPool') });
    expect(back.getAttribute('href')).toBe('/wishes');
    fireEvent.click(back);
    expect(await screen.findByText(POOL)).toBeDefined();
  });
});
