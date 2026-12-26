import { eventSchema, type Event, type EventsResponse } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { eventsQueryKey, wishlistsQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import {
  fieldErrorText,
  findAlert,
  jsonBody,
  queryDialog,
  requestsTo,
  respondInOrder,
  text,
  writeRequests,
} from '../test/page';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
} from '../test/render';
import { ProfileRoute } from '../profiles/ProfileRoute';
import { LocationProbe } from '../test/location';
import {
  CHILD,
  CHILDREN_ROUTE,
  childrenHandler,
  currentPath,
  expectProfileHeader,
  MANAGER,
  profileHeaderOf,
} from '../test/profiles';
import { EventEditPage } from './EventEditPage';

// F4 T064 · User Story 5, EV-3 `GET` и EV-4 `PUT /api/events/:eventId` (FR-028, US5-4; R-19: после
// EV-4 — инвалидация `['events']` и `['wishlists']`: вишлисты показывают новое название и дату;
// contracts/api.md, «Страницы web»: `/events/:eventId/edit`, «404 на страницах … события —
// errors.notFound и ссылка на список»). Данные вымышленные (C14).

const EVENT_ID = '00000000-0000-4000-8000-000000000821';
const FOREIGN_ID = '00000000-0000-4000-8000-000000000822';
const EVENT_PATH = `/api/events/${EVENT_ID}`;
const LIST_PAGE = 'список событий';

const EVENT: Event = eventSchema.parse({
  id: EVENT_ID,
  type: 'custom',
  title: 'Выпускной',
  date: '2099-06-25',
  yearly: false,
  createdAt: '2026-12-05T10:00:00.000Z',
});
const UPDATED: Event = { ...EVENT, title: 'Выпускной вечер' };
const CACHED: EventsResponse = { events: [EVENT] };

function TestRoutes() {
  return (
    <Routes>
      <Route path="/events/:eventId/edit" element={<EventEditPage />} />
      <Route path="/events" element={<p>{LIST_PAGE}</p>} />
    </Routes>
  );
}

function renderEdit(eventId: string, { get, put }: { get: FetchHandler; put?: FetchHandler }) {
  const result = renderWithProviders(<TestRoutes />, {
    route: `/events/${eventId}/edit`,
    handlers: {
      [`GET /api/events/${eventId}`]: get,
      ...(put ? { [`PUT /api/events/${eventId}`]: put } : {}),
    },
  });
  result.queryClient.setQueryData(eventsQueryKey(undefined), CACHED);
  result.queryClient.setQueryData(wishlistsQueryKey(undefined), { wishlists: [] });
  return result;
}

async function findTitle(): Promise<HTMLInputElement> {
  return screen.findByLabelText<HTMLInputElement>(text('ru', 'events.form.title'));
}

// Форма заполнена данными события, а не пуста.
async function findFilledForm(): Promise<HTMLInputElement> {
  const title = await findTitle();
  await waitFor(() => {
    expect(title.value).toBe(EVENT.title);
  });
  return title;
}

function save(): void {
  fireEvent.click(screen.getByRole('button', { name: text('ru', 'events.form.save') }));
}

describe('EventEditPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F4 T064 N-UX-04: заголовок — events.edit.title; событие запрошено через GET /api/events/:eventId (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderEdit(EVENT_ID, { get: () => jsonResponse(200, EVENT) });

      expect(
        await screen.findByRole('heading', { level: 1, name: text(language, 'events.edit.title') }),
      ).toBeDefined();
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET', EVENT_PATH)).toHaveLength(1);
      });
    },
  );

  it('F4 T064 FR-028: форма заполнена данными события', async () => {
    renderEdit(EVENT_ID, { get: () => jsonResponse(200, EVENT) });

    await findFilledForm();
    expect(screen.getByLabelText<HTMLInputElement>(text('ru', 'events.form.date')).value).toBe(
      EVENT.date,
    );
    expect(screen.getByLabelText<HTMLInputElement>(text('ru', 'events.form.yearly')).checked).toBe(
      false,
    );
  });

  it('F4 T064 US5-4: сохранение отправляет PUT /api/events/:eventId с EventInput', async () => {
    const { fetchMock } = renderEdit(EVENT_ID, {
      get: () => jsonResponse(200, EVENT),
      put: () => jsonResponse(200, UPDATED),
    });
    const title = await findFilledForm();

    fireEvent.change(title, { target: { value: '  Выпускной вечер ' } });
    save();

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'PUT', EVENT_PATH)).toHaveLength(1);
    });
    expect(jsonBody(requestsTo(fetchMock, 'PUT', EVENT_PATH)[0])).toEqual({
      type: 'custom',
      title: 'Выпускной вечер',
      date: EVENT.date,
      yearly: false,
    });
    expect(writeRequests(fetchMock)).toEqual([`PUT ${EVENT_PATH}`]);
  });

  it("F4 T064 US5-4, R-19: успешное сохранение ведёт на /events и инвалидирует ['events'] и ['wishlists']", async () => {
    const { queryClient } = renderEdit(EVENT_ID, {
      get: () => jsonResponse(200, EVENT),
      put: () => jsonResponse(200, UPDATED),
    });
    const title = await findFilledForm();

    fireEvent.change(title, { target: { value: 'Выпускной вечер' } });
    save();

    expect(await screen.findByText(LIST_PAGE)).toBeDefined();
    expect(queryClient.getQueryState(eventsQueryKey(undefined))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(wishlistsQueryKey(undefined))?.isInvalidated).toBe(true);
  });

  it('F4 T064 Edge Cases: 400 { date, custom } — events.form.errors.datePast под датой, переход не выполняется', async () => {
    const { queryClient } = renderEdit(EVENT_ID, {
      get: () => jsonResponse(200, EVENT),
      put: () => errorResponse(400, 'VALIDATION_ERROR', [{ path: 'date', code: 'custom' }]),
    });
    await findFilledForm();
    save();

    const date = screen.getByLabelText(text('ru', 'events.form.date'));
    await waitFor(() => {
      expect(fieldErrorText(date)).toBe(text('ru', 'events.form.errors.datePast'));
    });
    expect(screen.queryByText(LIST_PAGE)).toBeNull();
    expect(queryClient.getQueryState(eventsQueryKey(undefined))?.isInvalidated).toBe(false);
  });

  // F-2 (ревью гейта 3): вишлист события ушёл в архив — список вишлистов в кэше устарел.
  it('F9 T063 F-2, FR-024, R-14: 409 WISHLIST_ARCHIVED на EV-4 — errors.wishlistArchived, список вишлистов инвалидирован, перехода нет', async () => {
    const { queryClient } = renderEdit(EVENT_ID, {
      get: () => jsonResponse(200, EVENT),
      put: () => errorResponse(409, 'WISHLIST_ARCHIVED'),
    });
    await findFilledForm();
    expect(queryClient.getQueryState(wishlistsQueryKey(undefined))?.isInvalidated).toBe(false);
    save();

    await findAlert(text('ru', 'errors.wishlistArchived'));
    await waitFor(() => {
      expect(queryClient.getQueryState(wishlistsQueryKey(undefined))?.isInvalidated).toBe(true);
    });
    expect(screen.queryByText(LIST_PAGE)).toBeNull();
  });

  it('F4 T064 FR-040…FR-042: 404 на EV-3 — errors.notFound и ссылка на /events, формы нет', async () => {
    const { fetchMock } = renderEdit(FOREIGN_ID, {
      get: () => errorResponse(404, 'NOT_FOUND'),
    });

    await findAlert(text('ru', 'errors.notFound'));
    expect(screen.queryByLabelText(text('ru', 'events.form.title'))).toBeNull();
    expect(screen.queryByRole('button', { name: text('ru', 'events.form.save') })).toBeNull();
    expect(writeRequests(fetchMock)).toEqual([]);

    const back = screen
      .getAllByRole('link')
      .find((link) => link.getAttribute('href') === '/events');
    expect(back, 'нет ссылки на /events').toBeDefined();
    fireEvent.click(back as HTMLElement);
    expect(await screen.findByText(LIST_PAGE)).toBeDefined();
  });
});

// F8 T041 · изменение события выбранного профиля (specs/007-child-profiles/research.md, R-11;
// contracts/api.md, «Страницы web»; spec.md FR-013, FR-041; US4 сценарий 4). Под
// `/profiles/:profileId` (`ProfileRoute`) EV-3 и EV-4 несут `X-Profile-Id`, переход после сохранения
// и «К списку» — с префиксом. Данные вымышленные (C14).
describe('F8 T041 EventEditPage: выбранный профиль', () => {
  const CHILD_BASE = `/profiles/${CHILD.id}`;

  function ProfileRoutes() {
    return (
      <>
        <Routes>
          <Route path="/events/:eventId/edit" element={<EventEditPage />} />
          <Route path="/events" element={<p>{LIST_PAGE}</p>} />
          <Route path="/profiles/:profileId" element={<ProfileRoute />}>
            <Route path="events/:eventId/edit" element={<EventEditPage />} />
            <Route path="events" element={<p>{LIST_PAGE}</p>} />
          </Route>
        </Routes>
        <LocationProbe />
      </>
    );
  }

  function renderProfileEdit(route: string, get: FetchHandler = () => jsonResponse(200, EVENT)) {
    const result = renderWithProviders(<ProfileRoutes />, {
      route,
      me: MANAGER,
      handlers: {
        [CHILDREN_ROUTE]: childrenHandler(CHILD),
        [`GET ${EVENT_PATH}`]: get,
        [`PUT ${EVENT_PATH}`]: () => jsonResponse(200, UPDATED),
      },
    });
    for (const profileId of [undefined, CHILD.id]) {
      result.queryClient.setQueryData(eventsQueryKey(profileId), CACHED);
      result.queryClient.setQueryData(wishlistsQueryKey(profileId), { wishlists: [] });
    }
    return result;
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T041 FR-013, FR-041, US4-4: на странице ребёнка EV-3 и EV-4 — с X-Profile-Id; переход на /profiles/<ребёнок>/events; инвалидированы данные ребёнка, свои — нет', async () => {
    const { fetchMock, queryClient } = renderProfileEdit(`${CHILD_BASE}/events/${EVENT_ID}/edit`);
    const title = await findFilledForm();

    fireEvent.change(title, { target: { value: UPDATED.title } });
    save();

    expect(await screen.findByText(LIST_PAGE)).toBeDefined();
    expect(currentPath()).toBe(`${CHILD_BASE}/events`);
    const puts = requestsTo(fetchMock, 'PUT', EVENT_PATH);
    expect(puts).toHaveLength(1);
    expect(profileHeaderOf(puts[0])).toBe(CHILD.id);
    expectProfileHeader(fetchMock, CHILD.id);
    expect(queryClient.getQueryState(eventsQueryKey(CHILD.id))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(wishlistsQueryKey(CHILD.id))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(eventsQueryKey(undefined))?.isInvalidated).toBe(false);
    expect(queryClient.getQueryState(wishlistsQueryKey(undefined))?.isInvalidated).toBe(false);
  });

  it('F8 T041 FR-041: 404 на EV-3 ребёнка — «К списку» ведёт на /profiles/<ребёнок>/events', async () => {
    renderProfileEdit(`${CHILD_BASE}/events/${EVENT_ID}/edit`, () =>
      errorResponse(404, 'NOT_FOUND'),
    );

    await findAlert(text('ru', 'errors.notFound'));
    const back = screen.getByRole('link', { name: text('ru', 'events.edit.backToList') });
    expect(back.getAttribute('href')).toBe(`${CHILD_BASE}/events`);
    fireEvent.click(back);
    expect(await screen.findByText(LIST_PAGE)).toBeDefined();
  });

  it('F8 T041 FR-011: своя страница — без X-Profile-Id; переход на /events', async () => {
    const { fetchMock } = renderProfileEdit(`/events/${EVENT_ID}/edit`);
    await findFilledForm();

    save();

    expect(await screen.findByText(LIST_PAGE)).toBeDefined();
    expect(currentPath()).toBe('/events');
    expectProfileHeader(fetchMock, null);
  });
});

// F9 T044 · смена даты о бронях не сообщает (specs/011-gift-history/spec.md US3.3, FR-022, N-PRV-02;
// contracts/api.md, EV-4, «Страницы web»). Подтверждения на странице нет: сохранение сразу отправляет
// EV-4. Данные вымышленные (C14).
describe('F9 T044 EventEditPage: ни слова о бронях', () => {
  const FORBIDDEN = {
    ru: /брон|подар|занят|дарящ|гост/i,
    en: /reserv|gift|given|taken|giver|guest/i,
  } as const;

  // Видимый текст и доступные имена.
  function expectSilent(language: 'ru' | 'en', state: string): void {
    const attributes = Array.from(document.body.querySelectorAll('*')).flatMap((element) =>
      ['aria-label', 'title', 'placeholder', 'aria-description'].map(
        (name) => element.getAttribute(name) ?? '',
      ),
    );
    const shown = [document.body.textContent, ...attributes].join('\n');
    expect(shown, state).not.toMatch(FORBIDDEN[language]);
    expect(queryDialog(), state).toBeNull();
  }

  it.each(['ru', 'en'] as const)(
    'F9 T044 US3.3, FR-022: страница, смена даты, отказы 409 WISHLIST_ARCHIVED, 400 и 500 — без слов о бронях и без подтверждения; сообщение — ровно текст кода (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderEdit(EVENT_ID, {
        get: () => jsonResponse(200, EVENT),
        put: respondInOrder(
          () => errorResponse(409, 'WISHLIST_ARCHIVED'),
          () => errorResponse(400, 'VALIDATION_ERROR', [{ path: 'date', code: 'custom' }]),
          () => errorResponse(500, 'INTERNAL_ERROR'),
        ),
      });
      const date = await screen.findByLabelText<HTMLInputElement>(
        text(language, 'events.form.date'),
      );
      expectSilent(language, 'форма');

      fireEvent.change(date, { target: { value: '2099-07-01' } });
      expectSilent(language, 'дата изменена');

      const messages = ['errors.wishlistArchived', 'events.form.errors.datePast', 'errors.generic'];
      for (const [index, key] of messages.entries()) {
        fireEvent.click(screen.getByRole('button', { name: text(language, 'events.form.save') }));
        await findAlert(text(language, key));
        expect(
          screen.getAllByRole('alert').map((alert) => alert.textContent),
          key,
        ).toEqual([text(language, key)]);
        expect(requestsTo(fetchMock, 'PUT', EVENT_PATH)).toHaveLength(index + 1);
        expectSilent(language, key);
      }
    },
  );
});
