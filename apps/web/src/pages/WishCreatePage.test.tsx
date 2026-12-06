import { wishSchema, type Wish } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { wishesQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import { fieldErrorText, jsonBody, requestsTo, text } from '../test/page';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
} from '../test/render';
import { WishCreatePage } from './WishCreatePage';

// T021 · User Story 1, W-2 `POST /api/wishes` (R-15; contracts/api.md, «Страницы web»).
// Данные вымышленные (C14).

const CREATE_ROUTE = 'POST /api/wishes';
const POOL = 'страница пула';

const CREATED: Wish = wishSchema.parse({
  id: '00000000-0000-4000-8000-000000000201',
  title: 'Кружка',
  description: null,
  url: 'https://example.test/mug',
  price: '1500.50',
  currency: 'AED',
  imageUrl: null,
  store: null,
  parseStatus: 'not_parsed',
  createdAt: '2026-12-05T10:00:00.000Z',
});

// Загруженный ранее пул: после W-2 он устарел (R-15).
const CACHED_POOL = { pages: [{ wishes: [], nextCursor: null }], pageParams: [undefined] };

function TestRoutes() {
  return (
    <Routes>
      <Route path="/wishes/new" element={<WishCreatePage />} />
      <Route path="/wishes" element={<p>{POOL}</p>} />
    </Routes>
  );
}

function renderCreate(create: FetchHandler) {
  const result = renderWithProviders(<TestRoutes />, {
    route: '/wishes/new',
    handlers: { [CREATE_ROUTE]: create },
  });
  result.queryClient.setQueryData(wishesQueryKey, CACHED_POOL);
  return result;
}

async function findField(key: string): Promise<HTMLElement> {
  return screen.findByLabelText(text('ru', key));
}

async function fillAndSubmit() {
  fireEvent.change(await findField('wishes.form.title'), { target: { value: '  Кружка ' } });
  fireEvent.change(await findField('wishes.form.url'), {
    target: { value: ' https://example.test/mug ' },
  });
  fireEvent.change(await findField('wishes.form.price'), { target: { value: '1 500,50' } });
  fireEvent.change(await findField('wishes.form.currency'), { target: { value: 'AED' } });
  fireEvent.click(await screen.findByRole('button', { name: text('ru', 'wishes.form.save') }));
}

describe('WishCreatePage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T021, N-UX-04: заголовок страницы — wishes.new.title', async () => {
    renderCreate(() => jsonResponse(201, CREATED));
    expect(
      await screen.findByRole('heading', { level: 1, name: text('ru', 'wishes.new.title') }),
    ).toBeDefined();
  });

  it('T021, AC-1, AC-2, W-2: создание отправляет POST /api/wishes с обработанными полями', async () => {
    const { fetchMock } = renderCreate(() => jsonResponse(201, CREATED));
    await fillAndSubmit();

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', '/api/wishes')).toHaveLength(1);
    });
    const body = jsonBody(requestsTo(fetchMock, 'POST', '/api/wishes')[0]);
    expect(body.title).toBe('Кружка');
    expect(body.url).toBe('https://example.test/mug');
    expect(body.price).toBe('1500.50');
    expect(body.currency).toBe('AED');
  });

  it("T021, R-15, US1-8: успешное создание ведёт на /wishes и инвалидирует ['wishes']", async () => {
    const { queryClient } = renderCreate(() => jsonResponse(201, CREATED));
    expect(queryClient.getQueryState(wishesQueryKey)?.isInvalidated).toBe(false);

    await fillAndSubmit();

    expect(await screen.findByText(POOL)).toBeDefined();
    expect(queryClient.getQueryState(wishesQueryKey)?.isInvalidated).toBe(true);
  });

  it('T021, AC-6, FR-012: 400 VALIDATION_ERROR с fields — ошибка под полем, переход не выполняется', async () => {
    const { fetchMock, queryClient } = renderCreate(() =>
      errorResponse(400, 'VALIDATION_ERROR', [{ path: 'url', code: 'invalid_format' }]),
    );
    await fillAndSubmit();

    const url = await findField('wishes.form.url');
    await waitFor(() => {
      expect(fieldErrorText(url)).toBe(text('ru', 'wishes.form.errors.urlInvalid'));
    });
    expect(requestsTo(fetchMock, 'POST', '/api/wishes')).toHaveLength(1);
    expect(screen.queryByText(POOL)).toBeNull();
    expect(queryClient.getQueryState(wishesQueryKey)?.isInvalidated).toBe(false);
  });
});
