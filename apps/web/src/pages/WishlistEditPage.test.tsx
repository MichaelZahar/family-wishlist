import {
  SELECTED_PROFILE_HEADER,
  wishlistSchema,
  type Event,
  type Wishlist,
} from '@family-wishlist/shared';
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
import { ProfileRoute } from '../profiles/ProfileRoute';
import { archivedWishlist } from '../test/archive';
import { settle } from '../test/reminders';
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
  archivesOn: null,
  archive: null,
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

// F8 T041 · изменение вишлиста выбранного профиля (specs/007-child-profiles/research.md, R-11;
// contracts/api.md, «Страницы web»; spec.md FR-013, FR-014, FR-041; US4 сценарий 4). Под
// `/profiles/:profileId` (`ProfileRoute`) L-3, L-4 и EV-1 несут `X-Profile-Id`, варианты события —
// события ребёнка, переход после сохранения и «К списку» — с префиксом. Данные вымышленные (C14).
describe('F8 T041 WishlistEditPage: выбранный профиль', () => {
  const CHILD_BASE = `/profiles/${CHILD.id}`;

  function event(id: string, title: string): Event {
    return {
      id,
      type: 'birthday',
      title,
      date: '2018-04-12',
      yearly: true,
      createdAt: '2026-12-05T09:00:00.000Z',
    };
  }

  const CHILD_EVENT = event('00000000-0000-4000-8000-000000000711', 'День рождения Маши');
  const OWN_EVENT = event('00000000-0000-4000-8000-000000000712', 'День рождения Анны');

  const eventsByProfile: FetchHandler = (init) => {
    const profileId = new Headers(init?.headers).get(SELECTED_PROFILE_HEADER);
    return jsonResponse(200, { events: [profileId === CHILD.id ? CHILD_EVENT : OWN_EVENT] });
  };

  function ProfileRoutes() {
    return (
      <>
        <Routes>
          <Route path="/wishlists" element={<p>{LIST_PAGE}</p>} />
          <Route path="/wishlists/:wishlistId" element={<p>{WISHLIST_PAGE}</p>} />
          <Route path="/wishlists/:wishlistId/edit" element={<WishlistEditPage />} />
          <Route path="/profiles/:profileId" element={<ProfileRoute />}>
            <Route path="wishlists" element={<p>{LIST_PAGE}</p>} />
            <Route path="wishlists/:wishlistId" element={<p>{WISHLIST_PAGE}</p>} />
            <Route path="wishlists/:wishlistId/edit" element={<WishlistEditPage />} />
          </Route>
        </Routes>
        <LocationProbe />
      </>
    );
  }

  function renderProfileEdit(route: string, get: FetchHandler = () => jsonResponse(200, WISHLIST)) {
    const result = renderWithProviders(<ProfileRoutes />, {
      route,
      me: MANAGER,
      handlers: {
        [CHILDREN_ROUTE]: childrenHandler(CHILD),
        [`GET ${WISHLIST_PATH}`]: get,
        [`PUT ${WISHLIST_PATH}`]: () => jsonResponse(200, UPDATED),
        'GET /api/events': eventsByProfile,
      },
    });
    result.queryClient.setQueryData(wishlistsQueryKey(undefined), { wishlists: [WISHLIST] });
    result.queryClient.setQueryData(wishlistsQueryKey(CHILD.id), { wishlists: [WISHLIST] });
    return result;
  }

  async function eventValues(title: string): Promise<string[]> {
    const select = await screen.findByLabelText<HTMLSelectElement>(
      text('ru', 'wishlists.form.event'),
    );
    await waitFor(() => {
      expect(Array.from(select.options).some((option) => option.text.startsWith(title))).toBe(true);
    });
    return Array.from(select.options).map((option) => option.value);
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T041 FR-014, R-11: на странице ребёнка L-3 и EV-1 — с X-Profile-Id; варианты события — события ребёнка', async () => {
    const { fetchMock } = renderProfileEdit(`${CHILD_BASE}/wishlists/${WISHLIST_ID}/edit`);
    await findFilledForm();

    const values = await eventValues(CHILD_EVENT.title);

    expect(values).toContain(CHILD_EVENT.id);
    expect(values).not.toContain(OWN_EVENT.id);
    expectProfileHeader(fetchMock, CHILD.id);
  });

  it('F8 T041 FR-013, FR-041, US4-4: сохранение — L-4 с X-Profile-Id; переход на /profiles/<ребёнок>/wishlists/:id; инвалидированы вишлисты ребёнка, свои — нет', async () => {
    const { fetchMock, queryClient } = renderProfileEdit(
      `${CHILD_BASE}/wishlists/${WISHLIST_ID}/edit`,
    );
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const title = await findFilledForm();
    await eventValues(CHILD_EVENT.title);

    fireEvent.change(title, { target: { value: UPDATED.title } });
    fireEvent.change(screen.getByLabelText(text('ru', 'wishlists.form.event')), {
      target: { value: CHILD_EVENT.id },
    });
    save();

    expect(await screen.findByText(WISHLIST_PAGE)).toBeDefined();
    expect(currentPath()).toBe(`${CHILD_BASE}/wishlists/${WISHLIST_ID}`);
    const puts = requestsTo(fetchMock, 'PUT', WISHLIST_PATH);
    expect(puts).toHaveLength(1);
    expect(profileHeaderOf(puts[0])).toBe(CHILD.id);
    expect(jsonBody(puts[0]).eventId).toBe(CHILD_EVENT.id);
    expect(invalidates(invalidate, wishlistsQueryKey(CHILD.id))).toBe(true);
    expect(invalidates(invalidate, wishlistsQueryKey(undefined))).toBe(false);
  });

  it('F8 T041 FR-041: 404 на L-3 ребёнка — «К списку» ведёт на /profiles/<ребёнок>/wishlists', async () => {
    renderProfileEdit(`${CHILD_BASE}/wishlists/${WISHLIST_ID}/edit`, () =>
      errorResponse(404, 'NOT_FOUND'),
    );

    await findAlert(text('ru', 'errors.notFound'));
    const back = screen.getByRole('link', { name: text('ru', 'wishlists.view.backToList') });
    expect(back.getAttribute('href')).toBe(`${CHILD_BASE}/wishlists`);
    fireEvent.click(back);
    expect(await screen.findByText(LIST_PAGE)).toBeDefined();
  });

  it('F8 T041 FR-011: своя страница — без X-Profile-Id, события управляющего, переход на /wishlists/:id', async () => {
    const { fetchMock } = renderProfileEdit(`/wishlists/${WISHLIST_ID}/edit`);
    await findFilledForm();
    const values = await eventValues(OWN_EVENT.title);
    expect(values).not.toContain(CHILD_EVENT.id);

    save();

    expect(await screen.findByText(WISHLIST_PAGE)).toBeDefined();
    expect(currentPath()).toBe(`/wishlists/${WISHLIST_ID}`);
    expectProfileHeader(fetchMock, null);
  });
});

// F9 T029 · архивный вишлист (specs/011-gift-history/spec.md US1.6, FR-028; contracts/api.md, L-4,
// «Страницы web»; research.md, R-14). Реализует T031. Данные вымышленные (C14).
describe('F9 T029 WishlistEditPage: архив', () => {
  const ARCHIVED = archivedWishlist(WISHLIST_ID);

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  // Вместо формы — сообщение и ссылка на вишлист.
  function expectArchivedInsteadOfForm(language: 'ru' | 'en'): void {
    expect(screen.getAllByText(text(language, 'errors.wishlistArchived'))).toHaveLength(1);
    expect(screen.queryByLabelText(text(language, 'wishlists.form.title'))).toBeNull();
    expect(
      screen.queryByRole('button', { name: text(language, 'wishlists.form.save') }),
    ).toBeNull();
    expect(
      screen.getAllByRole('link').map((link) => link.getAttribute('href')),
      'ссылка на вишлист',
    ).toContain(`/wishlists/${WISHLIST_ID}`);
  }

  it.each(['ru', 'en'] as const)(
    'F9 T029 US1.6, FR-028: архивный вишлист — errors.wishlistArchived и ссылка на вишлист вместо формы (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderEdit(WISHLIST_ID, { get: () => jsonResponse(200, ARCHIVED) });

      expect(await screen.findByText(text(language, 'errors.wishlistArchived'))).toBeDefined();
      await settle();
      expectArchivedInsteadOfForm(language);
    },
  );

  it('F9 T029 US1.6, FR-028, R-14: 409 WISHLIST_ARCHIVED на L-4 — сообщение в role="alert", вишлист перечитан, формы больше нет, список устарел', async () => {
    let archived = false;
    const { fetchMock, queryClient } = renderEdit(WISHLIST_ID, {
      get: () => jsonResponse(200, archived ? ARCHIVED : WISHLIST),
      put: () => {
        archived = true;
        return errorResponse(409, 'WISHLIST_ARCHIVED');
      },
    });
    await findFilledForm();
    save();

    await findAlert(text('ru', 'errors.wishlistArchived'));
    await waitFor(() => {
      expect(screen.queryByLabelText(text('ru', 'wishlists.form.title'))).toBeNull();
    });
    await settle();
    expectArchivedInsteadOfForm('ru');
    await findAlert(text('ru', 'errors.wishlistArchived'));
    expect(screen.queryByText(WISHLIST_PAGE)).toBeNull();
    expect(queryClient.getQueryState(wishlistsQueryKey(undefined))?.isInvalidated).toBe(true);
    expect(writeRequests(fetchMock)).toEqual([`PUT ${WISHLIST_PATH}`]);
  });
});
