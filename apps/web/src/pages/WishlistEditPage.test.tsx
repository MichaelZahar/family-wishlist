import { wishlistSchema, type Wishlist } from '@family-wishlist/shared';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { wishlistsQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import { fieldErrorText, findAlert, jsonBody, requestsTo, text, writeRequests } from '../test/page';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
} from '../test/render';
import { WishlistEditPage } from './WishlistEditPage';

// F4 T055 · User Story 4, L-3 `GET` и L-4 `PUT /api/wishlists/:wishlistId` без события (FR-005,
// FR-006, FR-022, FR-023; R-19; contracts/api.md, «Страницы web»: `/wishlists/:wishlistId/edit`,
// `WishlistForm`, «404 на страницах вишлиста … — errors.notFound и ссылка на список»). Событие
// в форме — US5. Данные вымышленные (C14).

const WISHLIST_ID = '00000000-0000-4000-8000-000000000701';
const FOREIGN_ID = '00000000-0000-4000-8000-000000000702';
const WISHLIST_PATH = `/api/wishlists/${WISHLIST_ID}`;
const WISHLIST_PAGE = 'страница вишлиста';
const LIST_PAGE = 'список вишлистов';

const WISHLIST: Wishlist = wishlistSchema.parse({
  id: WISHLIST_ID,
  title: 'На день рождения',
  event: null,
  createdAt: '2026-12-05T10:00:00.000Z',
  isOpen: false,
});

const UPDATED: Wishlist = { ...WISHLIST, title: 'На юбилей' };

function TestRoutes() {
  return (
    <Routes>
      <Route path="/wishlists" element={<p>{LIST_PAGE}</p>} />
      <Route path="/wishlists/:wishlistId" element={<p>{WISHLIST_PAGE}</p>} />
      <Route path="/wishlists/:wishlistId/edit" element={<WishlistEditPage />} />
    </Routes>
  );
}

function renderEdit(wishlistId: string, { get, put }: { get: FetchHandler; put?: FetchHandler }) {
  const result = renderWithProviders(<TestRoutes />, {
    route: `/wishlists/${wishlistId}/edit`,
    handlers: {
      [`GET /api/wishlists/${wishlistId}`]: get,
      ...(put ? { [`PUT /api/wishlists/${wishlistId}`]: put } : {}),
      // Выбор события (US5) читает EV-1: заглушка, чтобы тест US4 не зависел от него.
      'GET /api/events': () => jsonResponse(200, { events: [] }),
    },
  });
  // Загруженный ранее список: после L-4 он устарел (R-19).
  result.queryClient.setQueryData(wishlistsQueryKey(undefined), { wishlists: [WISHLIST] });
  return result;
}

async function findTitleField(): Promise<HTMLInputElement> {
  return screen.findByLabelText<HTMLInputElement>(text('ru', 'wishlists.form.title'));
}

// Форма заполнена данными вишлиста, а не пуста: ждём название.
async function findFilledForm(): Promise<HTMLInputElement> {
  const title = await findTitleField();
  await waitFor(() => {
    expect(title.value).toBe(WISHLIST.title);
  });
  return title;
}

function save(): void {
  fireEvent.click(screen.getByRole('button', { name: text('ru', 'wishlists.form.save') }));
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

describe('WishlistEditPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F4 T055 N-UX-04: заголовок страницы — wishlists.edit.title; вишлист запрошен через GET /api/wishlists/:wishlistId (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderEdit(WISHLIST_ID, { get: () => jsonResponse(200, WISHLIST) });

      expect(
        await screen.findByRole('heading', {
          level: 1,
          name: text(language, 'wishlists.edit.title'),
        }),
      ).toBeDefined();
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET', WISHLIST_PATH)).toHaveLength(1);
      });
    },
  );

  it('F4 T055 FR-022: форма заполнена названием вишлиста', async () => {
    renderEdit(WISHLIST_ID, { get: () => jsonResponse(200, WISHLIST) });

    await findFilledForm();
  });

  it('F4 T055 AC-5, FR-022: сохранение отправляет PUT /api/wishlists/:id с обрезанным названием, без newEvent', async () => {
    const { fetchMock } = renderEdit(WISHLIST_ID, {
      get: () => jsonResponse(200, WISHLIST),
      put: () => jsonResponse(200, UPDATED),
    });
    const title = await findFilledForm();

    fireEvent.change(title, { target: { value: '  На юбилей ' } });
    save();

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'PUT', WISHLIST_PATH)).toHaveLength(1);
    });
    const body = jsonBody(requestsTo(fetchMock, 'PUT', WISHLIST_PATH)[0]);
    expect(body.title).toBe('На юбилей');
    expect(body).not.toHaveProperty('newEvent');
    // Вишлист без события: L-4 — полная замена, событие не привязывается.
    expect(body.eventId ?? null).toBeNull();
    expect(writeRequests(fetchMock)).toEqual([`PUT ${WISHLIST_PATH}`]);
  });

  it("F4 T055 R-19: успешное сохранение инвалидирует ['wishlists'] и ведёт на /wishlists/:wishlistId", async () => {
    const { queryClient } = renderEdit(WISHLIST_ID, {
      get: () => jsonResponse(200, WISHLIST),
      put: () => jsonResponse(200, UPDATED),
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const title = await findFilledForm();

    fireEvent.change(title, { target: { value: UPDATED.title } });
    save();

    expect(await screen.findByText(WISHLIST_PAGE)).toBeDefined();
    expect(invalidates(invalidate, wishlistsQueryKey(undefined))).toBe(true);
  });

  it('F4 T055 AC-15, FR-006: 400 VALIDATION_ERROR с fields — ошибка под полем, перехода и инвалидации нет', async () => {
    const { fetchMock, queryClient } = renderEdit(WISHLIST_ID, {
      get: () => jsonResponse(200, WISHLIST),
      put: () => errorResponse(400, 'VALIDATION_ERROR', [{ path: 'title', code: 'too_big' }]),
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const title = await findFilledForm();

    save();

    await waitFor(() => {
      expect(fieldErrorText(title)).toBe(text('ru', 'errors.validation.too_big'));
    });
    expect(requestsTo(fetchMock, 'PUT', WISHLIST_PATH)).toHaveLength(1);
    expect(screen.queryByText(WISHLIST_PAGE)).toBeNull();
    expect(invalidates(invalidate, wishlistsQueryKey(undefined))).toBe(false);
  });

  it('F4 T055 FR-005: название из пробелов — ошибка wishlists.form.errors.titleRequired до запроса', async () => {
    const { fetchMock } = renderEdit(WISHLIST_ID, {
      get: () => jsonResponse(200, WISHLIST),
      put: () => jsonResponse(200, UPDATED),
    });
    const title = await findFilledForm();

    fireEvent.change(title, { target: { value: '   ' } });
    save();

    await waitFor(() => {
      expect(fieldErrorText(title)).toBe(text('ru', 'wishlists.form.errors.titleRequired'));
    });
    expect(writeRequests(fetchMock)).toEqual([]);
  });

  it('F4 T055 FR-040…FR-042: 404 на L-3 — errors.notFound и ссылка wishlists.view.backToList на /wishlists, формы нет', async () => {
    const { fetchMock } = renderEdit(FOREIGN_ID, { get: () => errorResponse(404, 'NOT_FOUND') });

    await findAlert(text('ru', 'errors.notFound'));
    expect(screen.queryByLabelText(text('ru', 'wishlists.form.title'))).toBeNull();
    expect(screen.queryByRole('button', { name: text('ru', 'wishlists.form.save') })).toBeNull();
    expect(writeRequests(fetchMock)).toEqual([]);

    const back = screen.getByRole('link', { name: text('ru', 'wishlists.view.backToList') });
    expect(back.getAttribute('href')).toBe('/wishlists');
    fireEvent.click(back);
    expect(await screen.findByText(LIST_PAGE)).toBeDefined();
  });
});
