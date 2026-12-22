import { eventSchema, type Event, type EventsResponse } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { eventsQueryKey, wishlistsQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import { fieldErrorText, findAlert, jsonBody, requestsTo, text, writeRequests } from '../test/page';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
} from '../test/render';
import { EventCreatePage } from './EventCreatePage';

// F4 T064 · User Story 5, EV-2 `POST /api/events` (FR-028, FR-029; R-19: после EV-2 — инвалидация
// `['events']` и `['wishlists']`; contracts/api.md, «Страницы web»: `/events/new`, «409 … —
// сообщение над формой»). Данные вымышленные (C14).

const CREATE_ROUTE = 'POST /api/events';
const LIST_PAGE = 'список событий';
const FUTURE = '2099-06-15';

const CREATED: Event = eventSchema.parse({
  id: '00000000-0000-4000-8000-000000000811',
  type: 'birthday',
  title: 'День рождения мамы',
  date: FUTURE,
  yearly: true,
  createdAt: '2026-12-05T10:00:00.000Z',
});
const CACHED: EventsResponse = { events: [] };

function TestRoutes() {
  return (
    <Routes>
      <Route path="/events/new" element={<EventCreatePage />} />
      <Route path="/events" element={<p>{LIST_PAGE}</p>} />
    </Routes>
  );
}

function renderCreate(create: FetchHandler) {
  const result = renderWithProviders(<TestRoutes />, {
    route: '/events/new',
    handlers: { [CREATE_ROUTE]: create },
  });
  // Загруженные ранее списки: после EV-2 они устарели (R-19).
  result.queryClient.setQueryData(eventsQueryKey(undefined), CACHED);
  result.queryClient.setQueryData(wishlistsQueryKey(undefined), { wishlists: [] });
  return result;
}

async function fillAndSubmit(title = '  День рождения мамы ') {
  const type = await screen.findByLabelText(text('ru', 'events.form.type'));
  const option = within(type).getByRole('option', { name: text('ru', 'events.types.birthday') });
  fireEvent.change(type, { target: { value: (option as HTMLOptionElement).value } });
  fireEvent.change(await screen.findByLabelText(text('ru', 'events.form.title')), {
    target: { value: title },
  });
  fireEvent.change(await screen.findByLabelText(text('ru', 'events.form.date')), {
    target: { value: FUTURE },
  });
  fireEvent.click(await screen.findByRole('button', { name: text('ru', 'events.form.save') }));
}

describe('EventCreatePage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F4 T064 N-UX-04: заголовок страницы — events.new.title; запросов при открытии нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderCreate(() => jsonResponse(201, CREATED));

      expect(
        await screen.findByRole('heading', { level: 1, name: text(language, 'events.new.title') }),
      ).toBeDefined();
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('F4 T064 AC-10, EV-2: создание отправляет POST /api/events с EventInput', async () => {
    const { fetchMock } = renderCreate(() => jsonResponse(201, CREATED));
    await fillAndSubmit();

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', '/api/events')).toHaveLength(1);
    });
    expect(jsonBody(requestsTo(fetchMock, 'POST', '/api/events')[0])).toEqual({
      type: 'birthday',
      title: 'День рождения мамы',
      date: FUTURE,
      yearly: true,
    });
    expect(writeRequests(fetchMock)).toEqual(['POST /api/events']);
  });

  it("F4 T064 R-19: успешное создание ведёт на /events и инвалидирует ['events'] и ['wishlists']", async () => {
    const { queryClient } = renderCreate(() => jsonResponse(201, CREATED));
    expect(queryClient.getQueryState(eventsQueryKey(undefined))?.isInvalidated).toBe(false);

    await fillAndSubmit();

    expect(await screen.findByText(LIST_PAGE)).toBeDefined();
    expect(queryClient.getQueryState(eventsQueryKey(undefined))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(wishlistsQueryKey(undefined))?.isInvalidated).toBe(true);
  });

  it('F4 T064 AC-17: 400 { date, custom } — events.form.errors.datePast под датой, переход не выполняется', async () => {
    const { queryClient } = renderCreate(() =>
      errorResponse(400, 'VALIDATION_ERROR', [{ path: 'date', code: 'custom' }]),
    );
    await fillAndSubmit();

    const date = await screen.findByLabelText(text('ru', 'events.form.date'));
    await waitFor(() => {
      expect(fieldErrorText(date)).toBe(text('ru', 'events.form.errors.datePast'));
    });
    expect(screen.queryByText(LIST_PAGE)).toBeNull();
    expect(queryClient.getQueryState(eventsQueryKey(undefined))?.isInvalidated).toBe(false);
  });

  it('F4 T064 FR-029, D-17: 409 EVENT_LIMIT_REACHED — errors.eventLimitReached над формой, переход не выполняется', async () => {
    renderCreate(() => errorResponse(409, 'EVENT_LIMIT_REACHED'));
    await fillAndSubmit('Пятьдесят первое');

    await findAlert(text('ru', 'errors.eventLimitReached'));
    expect(screen.queryByText(LIST_PAGE)).toBeNull();
  });
});
