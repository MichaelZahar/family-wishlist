import { wishlistSchema, type Wishlist } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes, useParams } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { wishlistsQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import { fieldErrorText, jsonBody, requestsTo, text } from '../test/page';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
} from '../test/render';
import { WishlistCreatePage } from './WishlistCreatePage';

// F4 T030 · User Story 1, L-2 `POST /api/wishlists` (R-19; contracts/api.md, «Страницы web»).
// Данные вымышленные (C14).

const CREATE_ROUTE = 'POST /api/wishlists';
const CREATED_ID = '00000000-0000-4000-8000-000000000401';

const CREATED: Wishlist = wishlistSchema.parse({
  id: CREATED_ID,
  title: 'На день рождения',
  event: null,
  createdAt: '2026-12-05T10:00:00.000Z',
  isOpen: false,
});

// Загруженный ранее список: после L-2 он устарел (R-19).
const CACHED_LIST = { wishlists: [] };

function WishlistStub() {
  const { wishlistId } = useParams();
  return <p>{`страница вишлиста ${wishlistId ?? ''}`}</p>;
}

function TestRoutes() {
  return (
    <Routes>
      <Route path="/wishlists/new" element={<WishlistCreatePage />} />
      <Route path="/wishlists/:wishlistId" element={<WishlistStub />} />
    </Routes>
  );
}

function renderCreate(create: FetchHandler) {
  const result = renderWithProviders(<TestRoutes />, {
    route: '/wishlists/new',
    handlers: {
      [CREATE_ROUTE]: create,
      // Выбор события (US5) читает EV-1: заглушка, чтобы тест US1 не зависел от него.
      'GET /api/events': () => jsonResponse(200, { events: [] }),
    },
  });
  result.queryClient.setQueryData(wishlistsQueryKey(undefined), CACHED_LIST);
  return result;
}

async function fillAndSubmit(title = '  На день рождения ') {
  fireEvent.change(await screen.findByLabelText(text('ru', 'wishlists.form.title')), {
    target: { value: title },
  });
  fireEvent.click(await screen.findByRole('button', { name: text('ru', 'wishlists.form.save') }));
}

describe('WishlistCreatePage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F4 T030, N-UX-04: заголовок страницы — wishlists.new.title', async () => {
    renderCreate(() => jsonResponse(201, CREATED));

    expect(
      await screen.findByRole('heading', { level: 1, name: text('ru', 'wishlists.new.title') }),
    ).toBeDefined();
  });

  it('F4 T030 AC-1, L-2: создание отправляет POST /api/wishlists с обрезанным названием', async () => {
    const { fetchMock } = renderCreate(() => jsonResponse(201, CREATED));
    await fillAndSubmit();

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', '/api/wishlists')).toHaveLength(1);
    });
    const body = jsonBody(requestsTo(fetchMock, 'POST', '/api/wishlists')[0]);
    expect(body.title).toBe('На день рождения');
  });

  it("F4 T030 R-19: успешное создание ведёт на /wishlists/:wishlistId и инвалидирует ['wishlists']", async () => {
    const { queryClient } = renderCreate(() => jsonResponse(201, CREATED));
    expect(queryClient.getQueryState(wishlistsQueryKey(undefined))?.isInvalidated).toBe(false);

    await fillAndSubmit();

    expect(await screen.findByText(`страница вишлиста ${CREATED_ID}`)).toBeDefined();
    expect(queryClient.getQueryState(wishlistsQueryKey(undefined))?.isInvalidated).toBe(true);
  });

  it('F4 T030 AC-15, FR-006: 400 VALIDATION_ERROR с fields — ошибка под полем, переход не выполняется', async () => {
    const { fetchMock, queryClient } = renderCreate(() =>
      errorResponse(400, 'VALIDATION_ERROR', [{ path: 'title', code: 'too_big' }]),
    );
    await fillAndSubmit('Новый год');

    const title = await screen.findByLabelText(text('ru', 'wishlists.form.title'));
    await waitFor(() => {
      expect(fieldErrorText(title)).toBe(text('ru', 'errors.validation.too_big'));
    });
    expect(requestsTo(fetchMock, 'POST', '/api/wishlists')).toHaveLength(1);
    expect(screen.queryByText(`страница вишлиста ${CREATED_ID}`)).toBeNull();
    expect(queryClient.getQueryState(wishlistsQueryKey(undefined))?.isInvalidated).toBe(false);
  });
});
