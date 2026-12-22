import {
  wishlistsResponseSchema,
  type WishlistsResponse,
  type WishWishlistsResponse,
} from '@family-wishlist/shared';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { wishlistsQueryKey, wishWishlistsQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import { expectNoBody, jsonBody, requestsTo, text, writeRequests } from '../test/page';
import { jsonResponse, renderWithProviders } from '../test/render';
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
    },
    {
      id: NEW_YEAR_ID,
      title: 'На Новый год',
      event: null,
      createdAt: '2026-12-05T10:00:00.000Z',
      isOpen: false,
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
