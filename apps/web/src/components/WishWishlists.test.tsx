import {
  wishlistsResponseSchema,
  type WishlistsResponse,
  type WishWishlistsResponse,
} from '@family-wishlist/shared';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { wishlistsQueryKey, wishQueryKey, wishWishlistsQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import { expectNoBody, findAlert, jsonBody, requestsTo, text, writeRequests } from '../test/page';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandlers,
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
import { WishWishlists } from './WishWishlists';

// F4 T048 · User Story 3, блок «Вишлисты» на странице желания: L-1 `GET /api/wishlists`,
// L-10 `GET /api/wishes/:wishId/wishlists`, отметка — L-7 с одним желанием, снятие — L-8
// (FR-009, SC-002; contracts/api.md, «Страницы web»; research.md, R-14, R-19). Компонент:
// `<WishWishlists wishId={…} />`. Данные вымышленные (C14).

const WISH_ID = '00000000-0000-4000-8000-000000000801';
const BIRTHDAY_ID = '00000000-0000-4000-8000-000000000811';
const NEW_YEAR_ID = '00000000-0000-4000-8000-000000000812';
const MEMBERSHIP_PATH = `/api/wishes/${WISH_ID}/wishlists`;

const WISHLISTS: WishlistsResponse = wishlistsResponseSchema.parse({
  wishlists: [
    {
      id: BIRTHDAY_ID,
      title: 'На день рождения',
      event: null,
      createdAt: '2026-12-05T10:00:01.000Z',
      isOpen: false,
      archivesOn: null,
      archive: null,
    },
    {
      id: NEW_YEAR_ID,
      title: 'На Новый год',
      event: null,
      createdAt: '2026-12-05T10:00:00.000Z',
      isOpen: false,
      archivesOn: null,
      archive: null,
    },
  ],
});

// Состав вишлистов меняется запросами L-7 и L-8: перезапрос L-10 видит новое состояние.
function renderBlock(initial: { wishlists: WishlistsResponse; wishlistIds: string[] }) {
  const membership = new Set(initial.wishlistIds);
  const handlers: Record<string, () => Response> = {
    'GET /api/wishlists': () => jsonResponse(200, initial.wishlists),
    [`GET ${MEMBERSHIP_PATH}`]: () =>
      jsonResponse(200, { wishlistIds: [...membership] } satisfies WishWishlistsResponse),
  };
  for (const { id } of initial.wishlists.wishlists) {
    handlers[`POST /api/wishlists/${id}/wishes`] = () => {
      membership.add(id);
      return new Response(null, { status: 204 });
    };
    handlers[`DELETE /api/wishlists/${id}/wishes/${WISH_ID}`] = () => {
      membership.delete(id);
      return new Response(null, { status: 204 });
    };
  }
  return renderWithProviders(<WishWishlists wishId={WISH_ID} />, { handlers });
}

function checkboxOf(title: string): HTMLInputElement {
  const box = screen.getByRole('checkbox', { name: title });
  expect(box).toBeInstanceOf(HTMLInputElement);
  return box as HTMLInputElement;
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

describe('WishWishlists', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F4 T048 R-14, FR-009: заголовок wishlists.wishBlock.title; флажок с подписью на каждый вишлист L-1; отмечены вишлисты из L-10 (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderBlock({ wishlists: WISHLISTS, wishlistIds: [NEW_YEAR_ID] });

      expect(
        await screen.findByRole('heading', { name: text(language, 'wishlists.wishBlock.title') }),
      ).toBeDefined();
      await waitFor(() => {
        expect(checkboxOf('На Новый год').checked).toBe(true);
      });
      expect(checkboxOf('На день рождения').checked).toBe(false);
      expect(screen.getAllByRole('checkbox')).toHaveLength(2);
      expect(requestsTo(fetchMock, 'GET', '/api/wishlists')).toHaveLength(1);
      expect(requestsTo(fetchMock, 'GET', MEMBERSHIP_PATH)).toHaveLength(1);
      expect(writeRequests(fetchMock)).toEqual([]);
      expect(screen.queryByText(text(language, 'wishlists.wishBlock.empty'))).toBeNull();
    },
  );

  it("F4 T048 R-14, SC-002: отметка отправляет L-7 с wishIds: [wishId]; флажок отмечен; инвалидация ['wishlists'] и ['wishes', wishId, 'wishlists']", async () => {
    const { fetchMock, queryClient } = renderBlock({ wishlists: WISHLISTS, wishlistIds: [] });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await screen.findByRole('checkbox', { name: 'На день рождения' });

    fireEvent.click(checkboxOf('На день рождения'));

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', `/api/wishlists/${BIRTHDAY_ID}/wishes`)).toHaveLength(1);
    });
    const body = jsonBody(requestsTo(fetchMock, 'POST', `/api/wishlists/${BIRTHDAY_ID}/wishes`)[0]);
    expect(body).toEqual({ wishIds: [WISH_ID] });
    expect(writeRequests(fetchMock)).toEqual([`POST /api/wishlists/${BIRTHDAY_ID}/wishes`]);
    await waitFor(() => {
      expect(checkboxOf('На день рождения').checked).toBe(true);
    });
    expect(checkboxOf('На Новый год').checked).toBe(false);
    await waitFor(() => {
      expect(invalidates(invalidate, wishWishlistsQueryKey(undefined, WISH_ID))).toBe(true);
      expect(invalidates(invalidate, wishlistsQueryKey(undefined))).toBe(true);
    });
  });

  it("F4 T048 R-14: снятие отметки отправляет L-8 без тела; флажок снят; инвалидация ['wishlists'] и ['wishes', wishId, 'wishlists']", async () => {
    const { fetchMock, queryClient } = renderBlock({
      wishlists: WISHLISTS,
      wishlistIds: [BIRTHDAY_ID, NEW_YEAR_ID],
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await waitFor(() => {
      expect(checkboxOf('На Новый год').checked).toBe(true);
    });

    fireEvent.click(checkboxOf('На Новый год'));

    const path = `/api/wishlists/${NEW_YEAR_ID}/wishes/${WISH_ID}`;
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'DELETE', path)).toHaveLength(1);
    });
    expectNoBody(requestsTo(fetchMock, 'DELETE', path)[0]);
    expect(writeRequests(fetchMock)).toEqual([`DELETE ${path}`]);
    await waitFor(() => {
      expect(checkboxOf('На Новый год').checked).toBe(false);
    });
    expect(checkboxOf('На день рождения').checked).toBe(true);
    await waitFor(() => {
      expect(invalidates(invalidate, wishWishlistsQueryKey(undefined, WISH_ID))).toBe(true);
      expect(invalidates(invalidate, wishlistsQueryKey(undefined))).toBe(true);
    });
  });

  it.each(['ru', 'en'] as const)(
    'F4 T048 R-14, «Страницы web»: нет вишлистов — wishlists.wishBlock.empty и ссылка «Создать вишлист» на /wishlists/new, флажков нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderBlock({ wishlists: { wishlists: [] }, wishlistIds: [] });

      expect(await screen.findByText(text(language, 'wishlists.wishBlock.empty'))).toBeDefined();
      const links = screen
        .getAllByRole('link')
        .filter((link) => link.getAttribute('href') === '/wishlists/new');
      expect(links).toHaveLength(1);
      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );
});

// F8 T041 · блок «Вишлисты» на странице желания выбранного профиля (specs/007-child-profiles/
// research.md, R-11; contracts/api.md, «Страницы web»; spec.md FR-013, FR-014, FR-041; US4).
// Под `/profiles/:profileId` (`ProfileRoute`) L-1, L-10, L-7, L-8 несут `X-Profile-Id` — флажки
// только вишлистов ребёнка; «Создать вишлист» — с префиксом. Данные вымышленные (C14).
describe('F8 T041 WishWishlists: выбранный профиль', () => {
  const CHILD_BASE = `/profiles/${CHILD.id}`;
  const NEW_WISHLIST = 'страница создания вишлиста';

  function ProfileRoutes() {
    return (
      <>
        <Routes>
          <Route path="/wishes/:wishId" element={<WishWishlists wishId={WISH_ID} />} />
          <Route path="/wishlists/new" element={<p>{NEW_WISHLIST}</p>} />
          <Route path="/profiles/:profileId" element={<ProfileRoute />}>
            <Route path="wishes/:wishId" element={<WishWishlists wishId={WISH_ID} />} />
            <Route path="wishlists/new" element={<p>{NEW_WISHLIST}</p>} />
          </Route>
        </Routes>
        <LocationProbe />
      </>
    );
  }

  function renderProfileBlock(route: string, wishlists: WishlistsResponse, wishlistIds: string[]) {
    const membership = new Set(wishlistIds);
    const handlers: FetchHandlers = {
      [CHILDREN_ROUTE]: childrenHandler(CHILD),
      'GET /api/wishlists': () => jsonResponse(200, wishlists),
      [`GET ${MEMBERSHIP_PATH}`]: () =>
        jsonResponse(200, { wishlistIds: [...membership] } satisfies WishWishlistsResponse),
    };
    for (const { id } of wishlists.wishlists) {
      handlers[`POST /api/wishlists/${id}/wishes`] = () => {
        membership.add(id);
        return new Response(null, { status: 204 });
      };
      handlers[`DELETE /api/wishlists/${id}/wishes/${WISH_ID}`] = () => {
        membership.delete(id);
        return new Response(null, { status: 204 });
      };
    }
    return renderWithProviders(<ProfileRoutes />, { route, me: MANAGER, handlers });
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T041 FR-013, R-11: на желании ребёнка L-1 и L-10 — с X-Profile-Id ребёнка', async () => {
    const { fetchMock } = renderProfileBlock(`${CHILD_BASE}/wishes/${WISH_ID}`, WISHLISTS, [
      BIRTHDAY_ID,
    ]);

    await screen.findByRole('checkbox', { name: 'На день рождения' });
    expect(requestsTo(fetchMock, 'GET', '/api/wishlists')).toHaveLength(1);
    expect(requestsTo(fetchMock, 'GET', MEMBERSHIP_PATH)).toHaveLength(1);
    expectProfileHeader(fetchMock, CHILD.id);
  });

  it('F8 T041 FR-013, FR-014: отметка и снятие на желании ребёнка — L-7 и L-8 с X-Profile-Id; инвалидированы ключи ребёнка, свои — нет', async () => {
    const { fetchMock, queryClient } = renderProfileBlock(
      `${CHILD_BASE}/wishes/${WISH_ID}`,
      WISHLISTS,
      [BIRTHDAY_ID],
    );
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await screen.findByRole('checkbox', { name: 'На Новый год' });

    fireEvent.click(checkboxOf('На Новый год'));
    await waitFor(() => {
      expect(checkboxOf('На Новый год').checked).toBe(true);
    });
    await waitFor(() => {
      expect(checkboxOf('На Новый год').disabled).toBe(false);
    });
    fireEvent.click(checkboxOf('На день рождения'));
    await waitFor(() => {
      expect(checkboxOf('На день рождения').checked).toBe(false);
    });

    const added = requestsTo(fetchMock, 'POST', `/api/wishlists/${NEW_YEAR_ID}/wishes`);
    const removed = requestsTo(
      fetchMock,
      'DELETE',
      `/api/wishlists/${BIRTHDAY_ID}/wishes/${WISH_ID}`,
    );
    expect(added).toHaveLength(1);
    expect(removed).toHaveLength(1);
    expect(profileHeaderOf(added[0])).toBe(CHILD.id);
    expect(profileHeaderOf(removed[0])).toBe(CHILD.id);
    expectProfileHeader(fetchMock, CHILD.id);
    await waitFor(() => {
      expect(invalidates(invalidate, wishWishlistsQueryKey(CHILD.id, WISH_ID))).toBe(true);
    });
    expect(invalidates(invalidate, wishlistsQueryKey(CHILD.id))).toBe(true);
    expect(invalidates(invalidate, wishWishlistsQueryKey(undefined, WISH_ID))).toBe(false);
    expect(invalidates(invalidate, wishlistsQueryKey(undefined))).toBe(false);
  });

  it('F8 T041 FR-041: у ребёнка нет вишлистов — «Создать вишлист» ведёт на /profiles/<ребёнок>/wishlists/new', async () => {
    renderProfileBlock(`${CHILD_BASE}/wishes/${WISH_ID}`, { wishlists: [] }, []);

    const create = await screen.findByRole('link', { name: text('ru', 'wishlists.list.create') });
    expect(create.getAttribute('href')).toBe(`${CHILD_BASE}/wishlists/new`);
    fireEvent.click(create);
    expect(await screen.findByText(NEW_WISHLIST)).toBeDefined();
    expect(currentPath()).toBe(`${CHILD_BASE}/wishlists/new`);
  });

  it('F8 T041 FR-011: на своём желании — L-1 и L-10 без X-Profile-Id, «Создать вишлист» — /wishlists/new', async () => {
    const { fetchMock } = renderProfileBlock(`/wishes/${WISH_ID}`, { wishlists: [] }, []);

    const create = await screen.findByRole('link', { name: text('ru', 'wishlists.list.create') });
    expect(create.getAttribute('href')).toBe('/wishlists/new');
    expectProfileHeader(fetchMock, null);
  });
});

// F-1 (ревью гейта 3 F9) · желание подарили, пока страница открыта (specs/011-gift-history/spec.md,
// US2.7, FR-020). Недоступные флажки и метка — `WishPage.test.tsx`. Данные вымышленные (C14).
describe('F9 T063 F-1 WishWishlists: подаренное желание', () => {
  it('F9 T063 F-1, FR-020: 409 WISH_GIFTED на L-7 — errors.wishGifted, флажок не отмечен, желание W-3 инвалидировано', async () => {
    await i18n.changeLanguage('ru');
    const { queryClient } = renderWithProviders(<WishWishlists wishId={WISH_ID} />, {
      handlers: {
        'GET /api/wishlists': () => jsonResponse(200, WISHLISTS),
        [`GET ${MEMBERSHIP_PATH}`]: () => jsonResponse(200, { wishlistIds: [] }),
        [`POST /api/wishlists/${BIRTHDAY_ID}/wishes`]: () => errorResponse(409, 'WISH_GIFTED'),
      },
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await screen.findByRole('checkbox', { name: 'На день рождения' });
    expect(invalidates(invalidate, wishQueryKey(undefined, WISH_ID))).toBe(false);

    fireEvent.click(checkboxOf('На день рождения'));

    await findAlert(text('ru', 'errors.wishGifted'));
    expect(checkboxOf('На день рождения').checked).toBe(false);
    await waitFor(() => {
      expect(invalidates(invalidate, wishQueryKey(undefined, WISH_ID))).toBe(true);
    });
  });
});
