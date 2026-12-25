import {
  SELECTED_PROFILE_HEADER,
  wishlistSchema,
  type Event,
  type Wishlist,
} from '@family-wishlist/shared';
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
  archivesOn: null,
  archive: null,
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

// F8 T041 · создание вишлиста выбранного профиля (specs/007-child-profiles/research.md, R-11;
// contracts/api.md, «Страницы web»; spec.md FR-013, FR-014, FR-041; US4 сценарий 1). Под
// `/profiles/:profileId` (`ProfileRoute`) варианты события — события ребёнка (EV-1 с заголовком),
// L-2 несёт `X-Profile-Id`, после `201` — вишлист того же профиля. Данные вымышленные (C14).
describe('F8 T041 WishlistCreatePage: выбранный профиль', () => {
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

  const CHILD_EVENT = event('00000000-0000-4000-8000-000000000411', 'День рождения Маши');
  const OWN_EVENT = event('00000000-0000-4000-8000-000000000412', 'День рождения Анны');

  // EV-1 отвечает по заголовку: события ребёнка — только с `X-Profile-Id` ребёнка.
  const eventsByProfile: FetchHandler = (init) => {
    const profileId = new Headers(init?.headers).get(SELECTED_PROFILE_HEADER);
    return jsonResponse(200, { events: [profileId === CHILD.id ? CHILD_EVENT : OWN_EVENT] });
  };

  function ProfileRoutes() {
    return (
      <>
        <Routes>
          <Route path="/wishlists/new" element={<WishlistCreatePage />} />
          <Route path="/wishlists/:wishlistId" element={<WishlistStub />} />
          <Route path="/profiles/:profileId" element={<ProfileRoute />}>
            <Route path="wishlists/new" element={<WishlistCreatePage />} />
            <Route path="wishlists/:wishlistId" element={<WishlistStub />} />
          </Route>
        </Routes>
        <LocationProbe />
      </>
    );
  }

  function renderProfileCreate(route: string) {
    const result = renderWithProviders(<ProfileRoutes />, {
      route,
      me: MANAGER,
      handlers: {
        [CHILDREN_ROUTE]: childrenHandler(CHILD),
        [CREATE_ROUTE]: () => jsonResponse(201, CREATED),
        'GET /api/events': eventsByProfile,
      },
    });
    result.queryClient.setQueryData(wishlistsQueryKey(undefined), CACHED_LIST);
    result.queryClient.setQueryData(wishlistsQueryKey(CHILD.id), CACHED_LIST);
    return result;
  }

  async function eventOptions(title: string): Promise<string[]> {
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

  it('F8 T041 FR-014, R-11: варианты события на странице ребёнка — события ребёнка из EV-1 с X-Profile-Id; событий управляющего нет', async () => {
    const { fetchMock } = renderProfileCreate(`${CHILD_BASE}/wishlists/new`);

    const values = await eventOptions(CHILD_EVENT.title);

    expect(values).toContain(CHILD_EVENT.id);
    expect(values).not.toContain(OWN_EVENT.id);
    expect(profileHeaderOf(requestsTo(fetchMock, 'GET', '/api/events')[0])).toBe(CHILD.id);
  });

  it('F8 T041 FR-013, FR-041: L-2 со страницы ребёнка — с X-Profile-Id и eventId события ребёнка; переход на /profiles/<ребёнок>/wishlists/:id; инвалидированы вишлисты ребёнка, свои — нет', async () => {
    const { fetchMock, queryClient } = renderProfileCreate(`${CHILD_BASE}/wishlists/new`);
    await eventOptions(CHILD_EVENT.title);
    fireEvent.change(screen.getByLabelText(text('ru', 'wishlists.form.event')), {
      target: { value: CHILD_EVENT.id },
    });

    await fillAndSubmit();

    expect(await screen.findByText(`страница вишлиста ${CREATED_ID}`)).toBeDefined();
    expect(currentPath()).toBe(`${CHILD_BASE}/wishlists/${CREATED_ID}`);
    const created = requestsTo(fetchMock, 'POST', '/api/wishlists');
    expect(created).toHaveLength(1);
    expect(profileHeaderOf(created[0])).toBe(CHILD.id);
    expect(jsonBody(created[0]).eventId).toBe(CHILD_EVENT.id);
    expectProfileHeader(fetchMock, CHILD.id);
    expect(queryClient.getQueryState(wishlistsQueryKey(CHILD.id))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(wishlistsQueryKey(undefined))?.isInvalidated).toBe(false);
  });

  it('F8 T041 FR-011: своя страница — события управляющего, L-2 без X-Profile-Id, переход на /wishlists/:id', async () => {
    const { fetchMock, queryClient } = renderProfileCreate('/wishlists/new');

    const values = await eventOptions(OWN_EVENT.title);
    expect(values).toContain(OWN_EVENT.id);
    expect(values).not.toContain(CHILD_EVENT.id);

    await fillAndSubmit();

    expect(await screen.findByText(`страница вишлиста ${CREATED_ID}`)).toBeDefined();
    expect(currentPath()).toBe(`/wishlists/${CREATED_ID}`);
    expectProfileHeader(fetchMock, null);
    expect(queryClient.getQueryState(wishlistsQueryKey(undefined))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(wishlistsQueryKey(CHILD.id))?.isInvalidated).toBe(false);
  });
});
