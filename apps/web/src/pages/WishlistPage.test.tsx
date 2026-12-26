import {
  wishlistSchema,
  wishlistWishesResponseSchema,
  type SharedReservation,
  type Wishlist,
  type WishlistWishesResponse,
} from '@family-wishlist/shared';
import { focusManager, type QueryClient, type QueryKey } from '@tanstack/react-query';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import {
  wishlistsQueryKey,
  wishlistWishesQueryKey,
  wishWishlistsQueryKey,
} from '../api/query-keys';
import i18n from '../i18n';
import { expectNotInAttributes } from '../test/guest-reservations';
import {
  allRequests,
  deferredResponse,
  expectBidiIsolated,
  expectNoBody,
  findAlert,
  findButton,
  findDialog,
  queryDialog,
  requestsTo,
  respondInOrder,
  text,
  urlOf,
  visibleText,
  writeRequests,
  eventDateText,
} from '../test/page';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  type FetchHandler,
  type FetchHandlers,
  type FetchMock,
} from '../test/render';
import { ProfileRoute } from '../profiles/ProfileRoute';
import { ARCHIVE_EVENT, archivedWishlist, archivesOnPrefix, archivesOnText } from '../test/archive';
import { LocationProbe } from '../test/location';
import {
  CHILD,
  CHILDREN_ROUTE,
  childrenHandler,
  currentPath,
  expectNoProfileLabel,
  expectNoProfileHeaderOutsideScope,
  expectProfileHeader,
  findProfileLabel,
  MANAGER,
  profileHeaderOf,
} from '../test/profiles';
import { refocusWindow, settle } from '../test/reminders';
import {
  cancelRoute,
  gifted,
  GUEST_RESERVATION_ID,
  mine,
  noContentResponse,
  RESERVATION_ID,
  RESERVE_PATH,
  RESERVE_ROUTE,
  reservationsHandler,
  reservationsResponse,
  taken,
  takenByGuest,
  takenByMember,
  wishlistReservationsPath,
  wishlistReservationsRoute,
} from '../test/reservations';
import { WishlistPage } from './WishlistPage';

// F4 T031 · User Story 1, L-3 `GET /api/wishlists/:wishlistId`, L-6 `GET /api/wishlists/:wishlistId/wishes`
// (FR-017, FR-021; contracts/api.md, «Страницы web»). Данные вымышленные (C14).

const WISHLIST_ID = '00000000-0000-4000-8000-000000000501';
const CONCRETE_ID = '00000000-0000-4000-8000-000000000511';
const ABSTRACT_ID = '00000000-0000-4000-8000-000000000512';
const CONCRETE_URL = 'https://Example.test/A%20b/?q=1#x';
const ADD_PAGE = 'страница добавления из пула';
const WISH_PAGE = 'страница желания';
const LIST_PAGE = 'список вишлистов';
const EDIT_PAGE = 'страница изменения вишлиста';
const WISHES_PATH = `/api/wishlists/${WISHLIST_ID}/wishes`;

const WISHLIST: Wishlist = wishlistSchema.parse({
  id: WISHLIST_ID,
  title: 'На день рождения',
  event: null,
  createdAt: '2026-12-05T10:00:00.000Z',
  isOpen: false,
  archivesOn: null,
  archive: null,
});

const EMPTY: WishlistWishesResponse = { wishes: [], nextCursor: null };

// Порядок ответа — порядок добавления (FR-013).
const WISHES: WishlistWishesResponse = wishlistWishesResponseSchema.parse({
  wishes: [
    {
      id: CONCRETE_ID,
      title: 'Наушники',
      description: null,
      url: CONCRETE_URL,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
      createdAt: '2026-12-05T10:00:02.000Z',
      gifted: false,
    },
    {
      id: ABSTRACT_ID,
      title: 'Что-нибудь к чаю',
      description: null,
      url: null,
      price: '1500.50',
      currency: 'AED',
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
      createdAt: '2026-12-05T10:00:01.000Z',
      gifted: false,
    },
  ],
  nextCursor: null,
});

function TestRoutes() {
  return (
    <Routes>
      <Route path="/wishlists/:wishlistId" element={<WishlistPage />} />
      <Route path="/wishlists/:wishlistId/add" element={<p>{ADD_PAGE}</p>} />
      <Route path="/wishes/:wishId" element={<p>{WISH_PAGE}</p>} />
      <Route path="/wishlists" element={<p>{LIST_PAGE}</p>} />
      <Route path="/wishlists/:wishlistId/edit" element={<p>{EDIT_PAGE}</p>} />
    </Routes>
  );
}

function renderWishlist(wishes: WishlistWishesResponse) {
  return renderWithProviders(<TestRoutes />, {
    route: `/wishlists/${WISHLIST_ID}`,
    handlers: {
      [`GET /api/wishlists/${WISHLIST_ID}`]: () => jsonResponse(200, WISHLIST),
      [`GET /api/wishlists/${WISHLIST_ID}/wishes`]: () => jsonResponse(200, wishes),
    },
  });
}

function visible(value: string | null | undefined): string {
  return (value ?? '').replace(/[\u00A0\u202F]/g, ' ');
}

// Ожидаемый вывод `Price` (F2, R-7) для языка ru.
function formattedPrice(price: string, currency: string): string {
  const digits = new Intl.NumberFormat('ru', {
    style: 'currency',
    currency,
  }).resolvedOptions().maximumFractionDigits;
  return visible(
    new Intl.NumberFormat('ru', {
      style: 'currency',
      currency,
      minimumFractionDigits: Math.min(digits ?? 2, 2),
      maximumFractionDigits: 2,
    }).format(price as `${number}`),
  );
}

function itemOf(title: string): HTMLElement {
  const link = screen.getByRole('link', { name: title });
  const item = link.closest('li');
  expect(item, `желание «${title}» не в listitem`).not.toBeNull();
  return item as HTMLElement;
}

describe('WishlistPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F4 T031 L-3, L-6: страница показывает название вишлиста; первая страница желаний — без cursor', async () => {
    const { fetchMock } = renderWishlist(WISHES);

    expect(await screen.findByText('На день рождения')).toBeDefined();
    await screen.findByRole('link', { name: 'Наушники' });
    const requests = requestsTo(fetchMock, 'GET', `/api/wishlists/${WISHLIST_ID}/wishes`);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url.searchParams.has('cursor')).toBe(false);
  });

  it.each(['ru', 'en'] as const)(
    'F4 T031 FR-021: пустой вишлист — wishlists.view.empty и «Добавить желания из пула» на /wishlists/:wishlistId/add (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderWishlist(EMPTY);

      expect(await screen.findByText(text(language, 'wishlists.view.empty'))).toBeDefined();
      expect(screen.queryAllByRole('listitem')).toHaveLength(0);
      const add = await screen.findByRole('link', {
        name: text(language, 'wishlists.view.addWishes'),
      });
      expect(add.getAttribute('href')).toBe(`/wishlists/${WISHLIST_ID}/add`);
    },
  );

  it('F4 T031 FR-021: «Добавить желания из пула» открывает пул для выбора', async () => {
    renderWishlist(EMPTY);

    fireEvent.click(
      await screen.findByRole('link', { name: text('ru', 'wishlists.view.addWishes') }),
    );

    expect(await screen.findByText(ADD_PAGE)).toBeDefined();
  });

  it('F4 T031 FR-017: желания в порядке ответа, название — ссылка на /wishes/:wishId', async () => {
    renderWishlist(WISHES);

    await screen.findByRole('link', { name: 'Наушники' });
    const titles = screen
      .getAllByRole('listitem')
      .map((item) => within(item).queryAllByRole('link')[0]?.textContent.trim());
    expect(titles).toEqual(['Наушники', 'Что-нибудь к чаю']);
    expect(itemOf('Наушники').querySelector(`a[href="/wishes/${CONCRETE_ID}"]`)).not.toBeNull();
    expect(screen.queryByText(text('ru', 'wishlists.view.empty'))).toBeNull();

    fireEvent.click(screen.getByRole('link', { name: 'Что-нибудь к чаю' }));
    expect(await screen.findByText(WISH_PAGE)).toBeDefined();
  });

  it('F4 T031 FR-017: цена показана компонентом Price в валюте желания', async () => {
    renderWishlist(WISHES);
    await screen.findByRole('link', { name: 'Что-нибудь к чаю' });

    expect(visible(itemOf('Что-нибудь к чаю').textContent)).toContain(
      formattedPrice('1500.50', 'AED'),
    );
    expect(itemOf('Наушники').textContent).not.toContain('AED');
  });

  it('F4 T031 FR-017: ссылка желания — WishUrl: <a target="_blank" rel="noopener noreferrer"> с href без изменений', async () => {
    renderWishlist(WISHES);
    await screen.findByRole('link', { name: 'Наушники' });

    const anchors = Array.from(
      itemOf('Наушники').querySelectorAll<HTMLAnchorElement>('a[target="_blank"]'),
    );
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.getAttribute('href')).toBe(CONCRETE_URL);
    expect(anchors[0]?.getAttribute('rel')?.split(/\s+/).sort()).toEqual([
      'noopener',
      'noreferrer',
    ]);
    expect(itemOf('Что-нибудь к чаю').querySelectorAll('a[target="_blank"]')).toHaveLength(0);
  });

  it('F4 T031 R-5: при nextCursor: null кнопки wishlists.view.loadMore нет', async () => {
    const { fetchMock } = renderWishlist(WISHES);
    await screen.findByRole('link', { name: 'Наушники' });

    expect(
      screen.queryByRole('button', { name: text('ru', 'wishlists.view.loadMore') }),
    ).toBeNull();
    expect(requestsTo(fetchMock, 'GET', `/api/wishlists/${WISHLIST_ID}/wishes`)).toHaveLength(1);
  });

  // F4 T042 · User Story 2 (FR-040…FR-042; contracts/api.md, «Страницы web»: «`404` на страницах
  // вишлиста и события — `errors.notFound` и ссылка на список»).
  function renderForeign(wishlistId: string) {
    return renderWithProviders(<TestRoutes />, {
      route: `/wishlists/${wishlistId}`,
      handlers: {
        [`GET /api/wishlists/${wishlistId}`]: () => errorResponse(404, 'NOT_FOUND'),
        [`GET /api/wishlists/${wishlistId}/wishes`]: () => errorResponse(404, 'NOT_FOUND'),
      },
    });
  }

  function expectNoWishlistData() {
    expect(screen.queryByText('На день рождения')).toBeNull();
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.queryByRole('link', { name: text('ru', 'wishlists.view.addWishes') })).toBeNull();
  }

  it.each(['ru', 'en'] as const)(
    'F4 T042 AC-13, FR-040: 404 — errors.notFound и ссылка wishlists.view.backToList на /wishlists, данных нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderForeign(WISHLIST_ID);

      await findAlert(text(language, 'errors.notFound'));
      const back = screen.getByRole('link', { name: text(language, 'wishlists.view.backToList') });
      expect(back.getAttribute('href')).toBe('/wishlists');
      expectNoWishlistData();

      fireEvent.click(back);
      expect(await screen.findByText(LIST_PAGE)).toBeDefined();
    },
  );

  it('F4 T042 FR-042: wishlistId не в формате UUID — запрос уходит как есть, 404 даёт тот же отказ', async () => {
    const { fetchMock } = renderForeign('not-a-uuid');

    await findAlert(text('ru', 'errors.notFound'));
    expect(requestsTo(fetchMock, 'GET', '/api/wishlists/not-a-uuid')).toHaveLength(1);
    expect(
      screen.getByRole('link', { name: text('ru', 'wishlists.view.backToList') }),
    ).toBeDefined();
    expectNoWishlistData();
  });

  // --- Общие помощники T049, T055, T072 ---

  function wishItem(index: number, title: string) {
    return {
      id: `00000000-0000-4000-8000-${String(900 + index).padStart(12, '0')}`,
      title,
      description: null,
      url: null,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
      createdAt: '2026-12-05T10:00:00.000Z',
      gifted: false,
    };
  }

  // Ключ запроса покрыт инвалидацией: префикс ключа вызова совпадает, `exact` не задан.
  function invalidates(
    spy: MockInstance<QueryClient['invalidateQueries']>,
    key: QueryKey,
  ): boolean {
    return spy.mock.calls.some(([filters]) => {
      const options: { queryKey?: QueryKey; exact?: boolean } = filters ?? {};
      const prefix = options.queryKey ?? [];
      if (options.exact && prefix.length !== key.length) return false;
      return prefix.every((part, index) => JSON.stringify(part) === JSON.stringify(key[index]));
    });
  }

  function renderWith(handlers: FetchHandlers) {
    return renderWithProviders(<TestRoutes />, {
      route: `/wishlists/${WISHLIST_ID}`,
      handlers: {
        [`GET /api/wishlists/${WISHLIST_ID}`]: () => jsonResponse(200, WISHLIST),
        ...handlers,
      },
    });
  }

  function titlesInOrder(): (string | undefined)[] {
    return screen
      .getAllByRole('listitem')
      .map((item) => within(item).queryAllByRole('link')[0]?.textContent.trim());
  }

  // --- F4 T049 · User Story 3, «Исключить» (L-8; FR-016; R-19; contracts/api.md, «Страницы web»:
  // «Исключить» без подтверждения: действие обратимо добавлением) ---

  describe('F4 T049 «Исключить»', () => {
    // Состав меняется L-8: перезапрос L-6 видит новое состояние.
    function renderRemovable() {
      const present = new Set(WISHES.wishes.map((wish) => wish.id));
      const result = renderWith({
        [`GET ${WISHES_PATH}`]: () =>
          jsonResponse(200, {
            wishes: WISHES.wishes.filter((wish) => present.has(wish.id)),
            nextCursor: null,
          }),
        [`DELETE ${WISHES_PATH}/${CONCRETE_ID}`]: () => {
          present.delete(CONCRETE_ID);
          return new Response(null, { status: 204 });
        },
      });
      return result;
    }

    it.each(['ru', 'en'] as const)(
      'F4 T049 FR-016: у каждого желания кнопка wishlists.view.removeWish (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        renderRemovable();
        await screen.findByRole('link', { name: 'Наушники' });

        for (const title of ['Наушники', 'Что-нибудь к чаю']) {
          expect(
            within(itemOf(title)).getByRole('button', {
              name: text(language, 'wishlists.view.removeWish'),
            }),
          ).toBeDefined();
        }
      },
    );

    it("F4 T049 FR-016, R-19: «Исключить» без диалога отправляет DELETE /api/wishlists/:id/wishes/:wishId без тела; инвалидация ['wishlists', id, 'wishes'] и ['wishes', wishId, 'wishlists']; желание исчезает", async () => {
      const { fetchMock, queryClient } = renderRemovable();
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      await screen.findByRole('link', { name: 'Наушники' });

      fireEvent.click(
        within(itemOf('Наушники')).getByRole('button', {
          name: text('ru', 'wishlists.view.removeWish'),
        }),
      );

      const path = `${WISHES_PATH}/${CONCRETE_ID}`;
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'DELETE', path)).toHaveLength(1);
      });
      expect(queryDialog()).toBeNull();
      expectNoBody(requestsTo(fetchMock, 'DELETE', path)[0]);
      expect(writeRequests(fetchMock)).toEqual([`DELETE ${path}`]);
      await waitFor(() => {
        expect(invalidates(invalidate, wishlistWishesQueryKey(undefined, WISHLIST_ID))).toBe(true);
        expect(invalidates(invalidate, wishWishlistsQueryKey(undefined, CONCRETE_ID))).toBe(true);
      });
      await waitFor(() => {
        expect(screen.queryByRole('link', { name: 'Наушники' })).toBeNull();
      });
      expect(screen.getByRole('link', { name: 'Что-нибудь к чаю' })).toBeDefined();
    });

    // F14 T050 (specs/009-updates-feed/spec.md FR-044; contracts/api.md, «Страницы web»).
    it.each(['ru', 'en'] as const)(
      'F14 T050 FR-044: 429 на L-8 — errors.rateLimited в role="alert", желания в списке, «Исключить» доступна (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const path = `${WISHES_PATH}/${CONCRETE_ID}`;
        const { fetchMock } = renderWith({
          [`GET ${WISHES_PATH}`]: () => jsonResponse(200, WISHES),
          [`DELETE ${path}`]: () => errorResponse(429, 'RATE_LIMITED'),
        });
        await screen.findByRole('link', { name: 'Наушники' });
        const removeButton = () =>
          within(itemOf('Наушники')).getByRole<HTMLButtonElement>('button', {
            name: text(language, 'wishlists.view.removeWish'),
          });

        fireEvent.click(removeButton());

        await findAlert(text(language, 'errors.rateLimited'));
        expect(titlesInOrder()).toEqual(['Наушники', 'Что-нибудь к чаю']);
        await waitFor(() => {
          expect(removeButton().disabled).toBe(false);
        });
        expect(writeRequests(fetchMock)).toEqual([`DELETE ${path}`]);
      },
    );
  });

  // --- F4 T055 · User Story 4, «Изменить» и «Удалить» (L-5; FR-022, FR-024, FR-026; SC-011;
  // contracts/api.md, «Страницы web»: «Удаление вишлиста … — ConfirmDialog; отмена не отправляет
  // запрос. После удаления вишлиста — переход на /wishlists») ---

  describe('F4 T055 «Изменить» и «Удалить»', () => {
    const DELETE_PATH = `/api/wishlists/${WISHLIST_ID}`;

    function renderDeletable(remove: () => Response = () => new Response(null, { status: 204 })) {
      const result = renderWith({
        [`GET ${WISHES_PATH}`]: () => jsonResponse(200, WISHES),
        [`DELETE ${DELETE_PATH}`]: remove,
      });
      result.queryClient.setQueryData(wishlistsQueryKey(undefined), { wishlists: [WISHLIST] });
      return result;
    }

    async function openDeleteDialog(language: 'ru' | 'en' = 'ru') {
      await screen.findByRole('heading', { level: 1, name: WISHLIST.title });
      const trigger = await findButton(text(language, 'wishlists.view.delete'));
      trigger.focus();
      fireEvent.click(trigger);
      const dialog = await findDialog(text(language, 'wishlists.delete.confirmTitle'));
      return { trigger, dialog };
    }

    it.each(['ru', 'en'] as const)(
      'F4 T055 FR-022: «Изменить» — ссылка wishlists.view.edit на /wishlists/:id/edit (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        renderDeletable();

        const edit = await screen.findByRole('link', {
          name: text(language, 'wishlists.view.edit'),
        });
        expect(edit.getAttribute('href')).toBe(`/wishlists/${WISHLIST_ID}/edit`);
        fireEvent.click(edit);
        expect(await screen.findByText(EDIT_PAGE)).toBeDefined();
      },
    );

    it('F4 T055 FR-024: «Удалить» открывает ConfirmDialog с wishlists.delete.confirmText; запроса DELETE нет', async () => {
      const { fetchMock } = renderDeletable();
      const { dialog } = await openDeleteDialog();

      expect(within(dialog).getByText(text('ru', 'wishlists.delete.confirmText'))).toBeDefined();
      expect(
        within(dialog).getByRole('button', { name: text('ru', 'wishlists.delete.confirm') }),
      ).toBeDefined();
      expect(
        within(dialog).getByRole('button', { name: text('ru', 'wishlists.delete.cancel') }),
      ).toBeDefined();
      expect(writeRequests(fetchMock)).toEqual([]);
    });

    it('F4 T055 SC-011: «Отмена» закрывает диалог без запроса, фокус возвращается на «Удалить»', async () => {
      const { fetchMock, queryClient } = renderDeletable();
      const { trigger, dialog } = await openDeleteDialog();

      fireEvent.click(
        within(dialog).getByRole('button', { name: text('ru', 'wishlists.delete.cancel') }),
      );

      await waitFor(() => {
        expect(queryDialog()).toBeNull();
      });
      expect(writeRequests(fetchMock)).toEqual([]);
      expect(document.activeElement).toBe(trigger);
      expect(screen.getByRole('heading', { level: 1, name: WISHLIST.title })).toBeDefined();
      expect(queryClient.getQueryState(wishlistsQueryKey(undefined))?.isInvalidated).toBe(false);
    });

    it("F4 T055 AC-6, FR-024, R-19: подтверждение отправляет DELETE /api/wishlists/:id без тела, инвалидирует ['wishlists'] и ведёт на /wishlists", async () => {
      const { fetchMock, queryClient } = renderDeletable();
      const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
      const { dialog } = await openDeleteDialog();

      fireEvent.click(
        within(dialog).getByRole('button', { name: text('ru', 'wishlists.delete.confirm') }),
      );

      expect(await screen.findByText(LIST_PAGE)).toBeDefined();
      const deletes = requestsTo(fetchMock, 'DELETE', DELETE_PATH);
      expect(deletes).toHaveLength(1);
      expectNoBody(deletes[0]);
      expect(writeRequests(fetchMock)).toEqual([`DELETE ${DELETE_PATH}`]);
      expect(invalidates(invalidate, wishlistsQueryKey(undefined))).toBe(true);
    });

    // F14 (specs/009-updates-feed/spec.md FR-044; contracts/api.md, «Страницы web»).
    it.each(['ru', 'en'] as const)(
      'F14 FR-044: 429 на L-5 — errors.rateLimited в role="alert", вишлист и желания на месте, перехода нет; повтор удаляет и ведёт на /wishlists (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        let limited = true;
        const { fetchMock } = renderDeletable(() =>
          limited ? errorResponse(429, 'RATE_LIMITED') : new Response(null, { status: 204 }),
        );
        await screen.findByRole('link', { name: 'Наушники' });
        const confirmDelete = async () => {
          const { dialog } = await openDeleteDialog(language);
          fireEvent.click(
            within(dialog).getByRole('button', {
              name: text(language, 'wishlists.delete.confirm'),
            }),
          );
        };

        await confirmDelete();

        await findAlert(text(language, 'errors.rateLimited'));
        expect(queryDialog()).toBeNull();
        expect(screen.queryByText(LIST_PAGE)).toBeNull();
        expect(screen.getByRole('heading', { level: 1, name: WISHLIST.title })).toBeDefined();
        expect(titlesInOrder()).toEqual(['Наушники', 'Что-нибудь к чаю']);
        expect(writeRequests(fetchMock)).toEqual([`DELETE ${DELETE_PATH}`]);

        limited = false;
        await confirmDelete();

        expect(await screen.findByText(LIST_PAGE)).toBeDefined();
        expect(writeRequests(fetchMock)).toEqual([
          `DELETE ${DELETE_PATH}`,
          `DELETE ${DELETE_PATH}`,
        ]);
      },
    );
  });

  // --- F4 T072 · User Story 6, «Показать ещё» (L-6 с `cursor`; FR-019; R-5; contracts/api.md,
  // «Страницы web»: «при склейке страниц интерфейс убирает повтор по id и оставляет последнее
  // вхождение») ---

  describe('F4 T072 «Показать ещё»', () => {
    const CURSOR = 'NTA';
    const FIRST = wishlistWishesResponseSchema.parse({
      wishes: [wishItem(1, 'Первое'), wishItem(2, 'Второе')],
      nextCursor: CURSOR,
    });
    const SECOND = wishlistWishesResponseSchema.parse({
      wishes: [wishItem(3, 'Третье'), wishItem(4, 'Четвёртое')],
      nextCursor: null,
    });

    // Страницы L-6 по `cursor` запроса: `''` — первая страница.
    function renderPaged(pages: Record<string, () => Response | Promise<Response>>) {
      return renderWith({
        [`GET ${WISHES_PATH}`]: () => {
          const input = (globalThis.fetch as FetchMock).mock.calls.at(-1)?.[0];
          const cursor = input === undefined ? null : urlOf(input).searchParams.get('cursor');
          const page = pages[cursor ?? ''];
          return page ? page() : errorResponse(404, 'NOT_FOUND');
        },
      });
    }

    function loadMore(language: 'ru' | 'en' = 'ru') {
      return screen.findByRole<HTMLButtonElement>('button', {
        name: text(language, 'wishlists.view.loadMore'),
      });
    }

    it.each(['ru', 'en'] as const)(
      'F4 T072 R-5: при nextCursor есть кнопка wishlists.view.loadMore; нажатие запрашивает следующую страницу с cursor и добавляет желания под загруженными (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock } = renderPaged({
          '': () => jsonResponse(200, FIRST),
          [CURSOR]: () => jsonResponse(200, SECOND),
        });
        await screen.findByRole('link', { name: 'Второе' });

        fireEvent.click(await loadMore(language));

        await screen.findByRole('link', { name: 'Четвёртое' });
        expect(titlesInOrder()).toEqual(['Первое', 'Второе', 'Третье', 'Четвёртое']);
        const requests = requestsTo(fetchMock, 'GET', WISHES_PATH);
        expect(requests).toHaveLength(2);
        expect(requests[0]?.url.searchParams.has('cursor')).toBe(false);
        expect(requests[1]?.url.searchParams.get('cursor')).toBe(CURSOR);
        // Последняя страница — nextCursor: null: кнопки больше нет.
        expect(
          screen.queryByRole('button', { name: text(language, 'wishlists.view.loadMore') }),
        ).toBeNull();
      },
    );

    it('F4 T072 R-5: во время загрузки следующей страницы кнопка недоступна; повторное нажатие запроса не шлёт', async () => {
      const next = deferredResponse();
      const { fetchMock } = renderPaged({
        '': () => jsonResponse(200, FIRST),
        [CURSOR]: () => next.promise,
      });
      await screen.findByRole('link', { name: 'Второе' });
      const button = await loadMore();

      fireEvent.click(button);

      await waitFor(() => {
        expect(button.disabled || button.getAttribute('aria-disabled') === 'true').toBe(true);
      });
      fireEvent.click(button);
      expect(requestsTo(fetchMock, 'GET', WISHES_PATH)).toHaveLength(2);

      next.resolve(jsonResponse(200, SECOND));
      await screen.findByRole('link', { name: 'Четвёртое' });
      expect(requestsTo(fetchMock, 'GET', WISHES_PATH)).toHaveLength(2);
    });

    it('F4 T072 FR-019, R-5: желание, пришедшее повторно со следующей страницей, показано один раз — на последнем месте', async () => {
      const repeated = wishlistWishesResponseSchema.parse({
        wishes: [wishItem(3, 'Третье'), wishItem(1, 'Первое')],
        nextCursor: null,
      });
      renderPaged({
        '': () => jsonResponse(200, FIRST),
        [CURSOR]: () => jsonResponse(200, repeated),
      });
      await screen.findByRole('link', { name: 'Второе' });

      fireEvent.click(await loadMore());

      await screen.findByRole('link', { name: 'Третье' });
      expect(titlesInOrder()).toEqual(['Второе', 'Третье', 'Первое']);
      expect(screen.getAllByRole('link', { name: 'Первое' })).toHaveLength(1);
    });
  });

  // --- F4 T065 · User Story 5, событие вишлиста (FR-003, FR-038; R-18; contracts/api.md,
  // «Страницы web»: «Вишлист: событие …») ---

  describe('F4 T065 событие', () => {
    function renderBound(event: Wishlist['event']) {
      return renderWithProviders(<TestRoutes />, {
        route: `/wishlists/${WISHLIST_ID}`,
        handlers: {
          [`GET /api/wishlists/${WISHLIST_ID}`]: () => jsonResponse(200, { ...WISHLIST, event }),
          [`GET ${WISHES_PATH}`]: () => jsonResponse(200, EMPTY),
        },
      });
    }

    function mainText(): string {
      return visibleText(screen.getByRole('main').textContent);
    }

    it.each(['ru', 'en'] as const)(
      'F4 T065 AC-8, FR-003, FR-038: разовое событие — название и полная дата EventDate (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        renderBound({
          id: '00000000-0000-4000-8000-000000000521',
          type: 'custom',
          title: 'Выпускной',
          date: '2027-03-01',
          yearly: false,
          createdAt: '2026-12-05T09:00:00.000Z',
        });
        await screen.findByRole('heading', { level: 1, name: WISHLIST.title });

        await waitFor(() => {
          expect(mainText()).toContain('Выпускной');
        });
        expect(mainText()).toContain(eventDateText(language, '2027-03-01', false));
        expect(mainText()).not.toContain(text(language, 'events.yearly'));
      },
    );

    it('F4 T065 FR-038: ежегодное событие — название, день и месяц, events.yearly', async () => {
      renderBound({
        id: '00000000-0000-4000-8000-000000000522',
        type: 'birthday',
        title: 'День рождения мамы',
        date: '1990-06-15',
        yearly: true,
        createdAt: '2026-12-05T09:00:00.000Z',
      });
      await screen.findByRole('heading', { level: 1, name: WISHLIST.title });

      await waitFor(() => {
        expect(mainText()).toContain('День рождения мамы');
      });
      expect(mainText()).toContain(eventDateText('ru', '1990-06-15', true));
      expect(mainText()).toContain(text('ru', 'events.yearly'));
    });

    it('F4 T065 FR-003: вишлист без события — пометки события нет', async () => {
      renderBound(null);
      await screen.findByRole('heading', { level: 1, name: WISHLIST.title });
      await screen.findByText(text('ru', 'wishlists.view.empty'));

      expect(mainText()).not.toContain(text('ru', 'events.yearly'));
    });
  });
});

// F3 T095 · User Story 3, сценарий 6: миниатюра и магазин на странице вишлиста F4
// (specs/004-link-parsing/spec.md FR-049; research.md R-29, R-22; contracts/api.md, «Страницы web»:
// `WishlistPage` — строка желания как в пуле). Интерфейс тот же, что зафиксирован в
// PoolPage.test.tsx (T055):
//   - у КАЖДОГО желания — `WishImage` 64 × 64 с `loading="lazy"`: при `imageUrl` —
//     `<img width="64" height="64" loading="lazy" referrerpolicy="no-referrer" alt="">`, без
//     картинки (включая желания F2) и при ошибке загрузки — заглушка `aria-hidden="true"` с
//     inline-размером 64px × 64px;
//   - магазин — отдельный элемент с текстом магазина, после ссылки-названия и вне её;
//     без магазина (`store: null`) элемента магазина нет;
//   - кнопка «Исключить» F4 остаётся в строке.
const F3_IMAGE_ID = '00000000-0000-4000-8000-000000000531';
const F3_STORE_ONLY_ID = '00000000-0000-4000-8000-000000000532';
const F3_LEGACY_ID = '00000000-0000-4000-8000-000000000533';
const F3_IMAGE_SRC = 'https://img.shop.test/wishlist-a.jpg';
const F3_IMAGE_STORE = 'Магазин A';
const F3_PARTIAL_STORE = 'shop.test';
const F3_IMAGE_TITLE = 'Кофемолка';
const F3_STORE_ONLY_TITLE = 'Только название';
const F3_LEGACY_TITLE = 'Желание до F3';

const F3_WISHES: WishlistWishesResponse = wishlistWishesResponseSchema.parse({
  wishes: [
    {
      id: F3_IMAGE_ID,
      title: F3_IMAGE_TITLE,
      description: null,
      url: 'https://www.shop.test/item/a',
      price: null,
      currency: null,
      imageUrl: F3_IMAGE_SRC,
      store: F3_IMAGE_STORE,
      parseStatus: 'success',
      createdAt: '2026-12-06T10:00:02.000Z',
      gifted: false,
    },
    {
      // Картинка не найдена: заглушка, магазин есть.
      id: F3_STORE_ONLY_ID,
      title: F3_STORE_ONLY_TITLE,
      description: null,
      url: 'https://shop.test/item/b',
      price: null,
      currency: null,
      imageUrl: null,
      store: F3_PARTIAL_STORE,
      parseStatus: 'partial',
      createdAt: '2026-12-06T10:00:01.000Z',
      gifted: false,
    },
    {
      // Желание F2: без ссылки, картинки и магазина (FR-020).
      id: F3_LEGACY_ID,
      title: F3_LEGACY_TITLE,
      description: null,
      url: null,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
      createdAt: '2026-12-06T10:00:00.000Z',
      gifted: false,
    },
  ],
  nextCursor: null,
});

// Заглушка `WishImage`: `aria-hidden="true"` с inline-размером.
function placeholdersIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[aria-hidden="true"]')).filter(
    (element) => element.style.width !== '' && element.style.height !== '',
  );
}

function imagesIn(root: HTMLElement): HTMLImageElement[] {
  return Array.from(root.querySelectorAll('img'));
}

function expectPlaceholder64(item: HTMLElement, title: string) {
  expect(imagesIn(item), `${title}: <img> вместо заглушки`).toHaveLength(0);
  const placeholders = placeholdersIn(item);
  expect(placeholders, `${title}: заглушка 64 × 64 с aria-hidden="true"`).toHaveLength(1);
  expect(placeholders[0]?.style.width).toBe('64px');
  expect(placeholders[0]?.style.height).toBe('64px');
}

// Магазин — текст после названия, вне ссылки-названия.
function expectStoreUnderTitle(item: HTMLElement, title: string, store: string) {
  const titleLink = within(item).getByRole('link', { name: title });
  const storeElement = within(item).getByText(store);
  expect(titleLink.contains(storeElement), 'магазин внутри ссылки-названия').toBe(false);
  expect(
    titleLink.compareDocumentPosition(storeElement) & Node.DOCUMENT_POSITION_FOLLOWING,
    'магазин не после названия',
  ).toBeTruthy();
}

describe('WishlistPage F3 T095: миниатюра и магазин (FR-049)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  async function renderF3() {
    renderWishlist(F3_WISHES);
    await screen.findByRole('link', { name: F3_IMAGE_TITLE });
  }

  it('F3 T095 FR-049, US3-6, R-29: желание с картинкой — <img> 64 × 64, loading="lazy", referrerpolicy="no-referrer", alt=""', async () => {
    await renderF3();

    const images = imagesIn(itemOf(F3_IMAGE_TITLE));
    expect(images).toHaveLength(1);
    const img = images[0];
    expect(img?.getAttribute('src')).toBe(F3_IMAGE_SRC);
    expect(img?.getAttribute('width')).toBe('64');
    expect(img?.getAttribute('height')).toBe('64');
    expect(img?.getAttribute('loading')).toBe('lazy');
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(img?.getAttribute('alt')).toBe('');
    expect(placeholdersIn(itemOf(F3_IMAGE_TITLE))).toHaveLength(0);
  });

  it('F3 T095 FR-049, R-29: у каждого желания — ровно одна миниатюра 64 × 64: картинка или заглушка; желания без картинки, включая F2, — заглушка', async () => {
    await renderF3();

    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(F3_WISHES.wishes.length);
    for (const item of items) {
      const count = imagesIn(item).length + placeholdersIn(item).length;
      expect(count, item.textContent).toBe(1);
    }
    expectPlaceholder64(itemOf(F3_STORE_ONLY_TITLE), F3_STORE_ONLY_TITLE);
    expectPlaceholder64(itemOf(F3_LEGACY_TITLE), F3_LEGACY_TITLE);
    // Ни одной картинки, кроме картинки желания: адрес из ответа — только в src.
    expect(imagesIn(document.body).map((img) => img.getAttribute('src'))).toEqual([F3_IMAGE_SRC]);
  });

  it('F3 T095 FR-049, FR-020: вишлист из желаний F2 (WISHES) — заглушка у каждого желания', async () => {
    renderWishlist(WISHES);
    await screen.findByRole('link', { name: 'Наушники' });

    for (const wish of WISHES.wishes) {
      expectPlaceholder64(itemOf(wish.title), wish.title);
    }
  });

  it('F3 T095 FR-049, FR-019: ошибка загрузки картинки — заглушка 64 × 64, магазин виден', async () => {
    await renderF3();
    const img = imagesIn(itemOf(F3_IMAGE_TITLE))[0];
    expect(img, `${F3_IMAGE_TITLE}: нет <img>`).toBeDefined();

    fireEvent.error(img as HTMLImageElement);

    await waitFor(() => {
      expectPlaceholder64(itemOf(F3_IMAGE_TITLE), F3_IMAGE_TITLE);
    });
    expectStoreUnderTitle(itemOf(F3_IMAGE_TITLE), F3_IMAGE_TITLE, F3_IMAGE_STORE);
  });

  it('F3 T095 FR-049, FR-016: магазин — текст под названием у желаний с картинкой и без неё', async () => {
    await renderF3();

    expectStoreUnderTitle(itemOf(F3_IMAGE_TITLE), F3_IMAGE_TITLE, F3_IMAGE_STORE);
    expectStoreUnderTitle(itemOf(F3_STORE_ONLY_TITLE), F3_STORE_ONLY_TITLE, F3_PARTIAL_STORE);
  });

  it('F3 T095 FR-049, FR-020: желание F2 (imageUrl: null, store: null) — заглушка, магазина нет; кнопка «Исключить» на месте', async () => {
    await renderF3();

    const legacy = itemOf(F3_LEGACY_TITLE);
    expectPlaceholder64(legacy, F3_LEGACY_TITLE);
    const remove = text('ru', 'wishlists.view.removeWish');
    // Без ссылки, цены и магазина — только название и кнопка «Исключить».
    expect(visibleText(legacy.textContent)).toBe(visibleText(`${F3_LEGACY_TITLE}${remove}`));
    expect(legacy.textContent).not.toContain('null');
  });

  it('F3 T095 FR-049, R-29: кнопка «Исключить» F4 остаётся в строке у желаний с картинкой, с заглушкой и F2', async () => {
    await renderF3();

    for (const title of [F3_IMAGE_TITLE, F3_STORE_ONLY_TITLE, F3_LEGACY_TITLE]) {
      expect(
        within(itemOf(title)).getByRole('button', {
          name: text('ru', 'wishlists.view.removeWish'),
        }),
        title,
      ).toBeDefined();
    }
  });
});

// F5 T022 · User Story 1, блок «Доступ» на странице вишлиста (FR-001, FR-002; contracts/api.md,
// «Страницы web»: `/wishlists/:wishlistId` — «+ блок «Доступ»»). Подробные проверки блока —
// `components/WishlistAccess.test.tsx`.
describe('WishlistPage: блок «Доступ» F5', () => {
  const ACCESS_PATH = `/api/wishlists/${WISHLIST_ID}/access`;
  const ME = makeMe({ role: 'member' });
  const RECIPIENT_ID = '00000000-0000-4000-8000-000000000521';
  const CANDIDATE_ID = '00000000-0000-4000-8000-000000000522';

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  function renderWithAccess() {
    return renderWithProviders(<TestRoutes />, {
      route: `/wishlists/${WISHLIST_ID}`,
      me: ME,
      handlers: {
        [`GET /api/wishlists/${WISHLIST_ID}`]: () => jsonResponse(200, WISHLIST),
        [`GET ${WISHES_PATH}`]: () => jsonResponse(200, WISHES),
        [`GET ${ACCESS_PATH}`]: () =>
          jsonResponse(200, {
            recipients: [{ profileId: RECIPIENT_ID, displayName: 'Борис' }],
            link: { active: false },
          }),
        'GET /api/family/members': () =>
          jsonResponse(200, {
            members: [
              { profileId: ME.profile.id, displayName: ME.profile.displayName, role: 'member' },
              { profileId: RECIPIENT_ID, displayName: 'Борис', role: 'member' },
              { profileId: CANDIDATE_ID, displayName: 'Вера', role: 'admin' },
            ],
          }),
      },
    });
  }

  it.each(['ru', 'en'] as const)(
    'F5 T022 FR-001, FR-002: на странице вишлиста — блок wishlists.access.title с получателями L-11 и флажками кандидатов (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderWithAccess();

      expect(
        await screen.findByRole('heading', { name: text(language, 'wishlists.access.title') }),
      ).toBeDefined();
      expect(await screen.findByText('Борис')).toBeDefined();
      expect(await screen.findByRole('checkbox', { name: 'Вера' })).toBeDefined();
      expect(screen.queryByRole('checkbox', { name: 'Борис' })).toBeNull();
      expect(requestsTo(fetchMock, 'GET', ACCESS_PATH)).toHaveLength(1);
      // Состав вишлиста на месте.
      expect(await screen.findByRole('link', { name: 'Наушники' })).toBeDefined();
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );
});

// F8 T041 · вишлист выбранного профиля (specs/007-child-profiles/research.md, R-11; contracts/api.md,
// «Страницы web»; spec.md FR-009, FR-013, FR-041; US4). Под `/profiles/:profileId` (`ProfileRoute`)
// L-3, L-6, L-11 несут `X-Profile-Id`, ссылки и переход после удаления сохраняют префикс; метка —
// с именем ребёнка. Свой профиль — как F4. Данные вымышленные (C14).
describe('F8 T041 WishlistPage: выбранный профиль', () => {
  const ACCESS_PATH = `/api/wishlists/${WISHLIST_ID}/access`;
  const DELETE_ROUTE = `DELETE /api/wishlists/${WISHLIST_ID}`;

  function ProfileRoutes() {
    return (
      <>
        <Routes>
          <Route path="/wishlists" element={<p>{LIST_PAGE}</p>} />
          <Route path="/wishlists/:wishlistId" element={<WishlistPage />} />
          <Route path="/profiles/:profileId" element={<ProfileRoute />}>
            <Route path="wishlists" element={<p>{LIST_PAGE}</p>} />
            <Route path="wishlists/:wishlistId" element={<WishlistPage />} />
            <Route path="wishlists/:wishlistId/add" element={<p>{ADD_PAGE}</p>} />
            <Route path="wishlists/:wishlistId/edit" element={<p>{EDIT_PAGE}</p>} />
            <Route path="wishes/:wishId" element={<p>{WISH_PAGE}</p>} />
          </Route>
        </Routes>
        <LocationProbe />
      </>
    );
  }

  function renderProfileWishlist(route: string, children = [CHILD]) {
    return renderWithProviders(<ProfileRoutes />, {
      route,
      me: MANAGER,
      handlers: {
        [CHILDREN_ROUTE]: childrenHandler(...children),
        [`GET /api/wishlists/${WISHLIST_ID}`]: () => jsonResponse(200, WISHLIST),
        [`GET ${WISHES_PATH}`]: () => jsonResponse(200, WISHES),
        [`GET ${ACCESS_PATH}`]: () =>
          jsonResponse(200, { recipients: [], link: { active: false } }),
        'GET /api/family/members': () =>
          jsonResponse(200, {
            members: [
              {
                profileId: MANAGER.profile.id,
                displayName: MANAGER.profile.displayName,
                role: 'member',
              },
            ],
          }),
        // F6 L-16: вишлист ребёнка читает брони.
        [wishlistReservationsRoute(WISHLIST_ID)]: reservationsHandler(),
        [DELETE_ROUTE]: () => new Response(null, { status: 204 }),
      },
    });
  }

  const CHILD_BASE = `/profiles/${CHILD.id}`;

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T041 FR-013, R-11: вишлист ребёнка — L-3, L-6, L-11 с X-Profile-Id ребёнка; E- и CH- без заголовка', async () => {
    const { fetchMock } = renderProfileWishlist(`${CHILD_BASE}/wishlists/${WISHLIST_ID}`);

    expect(await screen.findByRole('heading', { level: 1, name: WISHLIST.title })).toBeDefined();
    expect(await screen.findByRole('link', { name: 'Наушники' })).toBeDefined();
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', ACCESS_PATH).length).toBeGreaterThan(0);
    });
    expect(requestsTo(fetchMock, 'GET', `/api/wishlists/${WISHLIST_ID}`).length).toBeGreaterThan(0);
    expectProfileHeader(fetchMock, CHILD.id);
    expectNoProfileHeaderOutsideScope(fetchMock);
  });

  it('F8 T041 FR-041: ссылки вишлиста ребёнка — «Добавить», «Изменить», желание, «К списку» — с префиксом /profiles/<ребёнок>', async () => {
    renderProfileWishlist(`${CHILD_BASE}/wishlists/${WISHLIST_ID}`);

    const add = await screen.findByRole('link', { name: text('ru', 'wishlists.view.addWishes') });
    expect(add.getAttribute('href')).toBe(`${CHILD_BASE}/wishlists/${WISHLIST_ID}/add`);
    expect(
      screen.getByRole('link', { name: text('ru', 'wishlists.view.edit') }).getAttribute('href'),
    ).toBe(`${CHILD_BASE}/wishlists/${WISHLIST_ID}/edit`);
    expect((await screen.findByRole('link', { name: 'Наушники' })).getAttribute('href')).toBe(
      `${CHILD_BASE}/wishes/${CONCRETE_ID}`,
    );
    expect(
      screen
        .getByRole('link', { name: text('ru', 'wishlists.view.backToList') })
        .getAttribute('href'),
    ).toBe(`${CHILD_BASE}/wishlists`);

    fireEvent.click(add);
    expect(await screen.findByText(ADD_PAGE)).toBeDefined();
    expect(currentPath()).toBe(`${CHILD_BASE}/wishlists/${WISHLIST_ID}/add`);
  });

  it('F8 T041 FR-013, FR-041, R-11: удаление вишлиста ребёнка — L-5 с X-Profile-Id, переход на /profiles/<ребёнок>/wishlists; инвалидирован список вишлистов ребёнка, свой — нет', async () => {
    const { fetchMock, queryClient } = renderProfileWishlist(
      `${CHILD_BASE}/wishlists/${WISHLIST_ID}`,
    );
    queryClient.setQueryData(wishlistsQueryKey(CHILD.id), { wishlists: [WISHLIST] });
    queryClient.setQueryData(wishlistsQueryKey(undefined), { wishlists: [WISHLIST] });

    await screen.findByRole('heading', { level: 1, name: WISHLIST.title });
    fireEvent.click(await findButton(text('ru', 'wishlists.view.delete')));
    const dialog = await findDialog(text('ru', 'wishlists.delete.confirmTitle'));
    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', 'wishlists.delete.confirm') }),
    );

    expect(await screen.findByText(LIST_PAGE)).toBeDefined();
    expect(currentPath()).toBe(`${CHILD_BASE}/wishlists`);
    const deletes = requestsTo(fetchMock, 'DELETE', `/api/wishlists/${WISHLIST_ID}`);
    expect(deletes).toHaveLength(1);
    expect(profileHeaderOf(deletes[0])).toBe(CHILD.id);
    expect(queryClient.getQueryState(wishlistsQueryKey(CHILD.id))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(wishlistsQueryKey(undefined))?.isInvalidated).toBe(false);
  });

  it('F8 T041 FR-009: на вишлисте ребёнка — метка «Профиль: <имя ребёнка>»', async () => {
    renderProfileWishlist(`${CHILD_BASE}/wishlists/${WISHLIST_ID}`);

    await findProfileLabel(text('ru', 'profiles.label'), CHILD.displayName);
  });

  it('F8 T041 FR-011: свой вишлист управляющего — без X-Profile-Id, ссылки без префикса, удаление ведёт на /wishlists', async () => {
    const { fetchMock } = renderProfileWishlist(`/wishlists/${WISHLIST_ID}`);

    const add = await screen.findByRole('link', { name: text('ru', 'wishlists.view.addWishes') });
    expect(add.getAttribute('href')).toBe(`/wishlists/${WISHLIST_ID}/add`);
    expect((await screen.findByRole('link', { name: 'Наушники' })).getAttribute('href')).toBe(
      `/wishes/${CONCRETE_ID}`,
    );
    await findProfileLabel(text('ru', 'profiles.label'), MANAGER.profile.displayName);

    fireEvent.click(await findButton(text('ru', 'wishlists.view.delete')));
    const dialog = await findDialog(text('ru', 'wishlists.delete.confirmTitle'));
    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', 'wishlists.delete.confirm') }),
    );

    expect(await screen.findByText(LIST_PAGE)).toBeDefined();
    expect(currentPath()).toBe('/wishlists');
    expectProfileHeader(fetchMock, null);
  });

  it('F8 T041 FR-009, I1: без управляемых детей метки нет, как в F4', async () => {
    const { fetchMock } = renderProfileWishlist(`/wishlists/${WISHLIST_ID}`, []);

    await screen.findByRole('heading', { level: 1, name: WISHLIST.title });
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', '/api/family/children').length).toBeGreaterThan(0);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expectNoProfileLabel(text('ru', 'profiles.label'));
  });
});

// F6 T039 · свой вишлист: владелец о бронях не узнаёт (specs/010-reservations/spec.md US2.1, US2.6,
// FR-012, FR-016, SC-003, AC-17; contracts/api.md, «Страницы web»: у своего вишлиста запроса и
// элементов нет). Вишлист открыт получателю: брони в нём возможны. Данные вымышленные (C14).
describe('F6 T039 WishlistPage: свой вишлист без броней', () => {
  const IMAGE_URL = 'https://img.example.test/same.jpg';
  const TWINS: WishlistWishesResponse = {
    wishes: WISHES.wishes.map((wish) => ({ ...wish, imageUrl: IMAGE_URL })),
    nextCursor: null,
  };
  // Тексты блока брони в строке и на странице; «Отменить» и «Повторить» проверяет счёт кнопок.
  const RESERVATION_KEYS = ['reserve', 'mine', 'taken', 'takenBy', 'loadError', 'my.title'];

  it.each(['ru', 'en'] as const)(
    'F6 T039 US2.1, US2.6, FR-012, SC-003, AC-17: запросов броней нет; в строке — одна кнопка «Исключить», текстов брони и role="status" нет; картинки одинаковы (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderWithProviders(
        <Routes>
          <Route path="/wishlists/:wishlistId" element={<WishlistPage />} />
        </Routes>,
        {
          route: `/wishlists/${WISHLIST_ID}`,
          me: MANAGER,
          handlers: {
            [CHILDREN_ROUTE]: childrenHandler(CHILD),
            [`GET /api/wishlists/${WISHLIST_ID}`]: () =>
              jsonResponse(200, { ...WISHLIST, isOpen: true }),
            [`GET ${WISHES_PATH}`]: () => jsonResponse(200, TWINS),
            [`GET /api/wishlists/${WISHLIST_ID}/access`]: () =>
              jsonResponse(200, {
                recipients: [
                  { profileId: '00000000-0000-4000-8000-000000000e21', displayName: 'Борис' },
                ],
                link: { active: true },
              }),
            'GET /api/family/members': () => jsonResponse(200, { members: [] }),
          },
        },
      );
      await screen.findByText('Борис');
      await screen.findByRole('link', { name: 'Наушники' });
      await settle();

      const items = TWINS.wishes.map((wish) => itemOf(wish.title));
      for (const item of items) {
        expect(
          within(item)
            .getAllByRole('button')
            .map((button) => button.getAttribute('aria-label') ?? button.textContent),
        ).toEqual([text(language, 'wishlists.view.removeWish')]);
      }
      const body = visibleText(document.body.textContent);
      for (const key of RESERVATION_KEYS) {
        expect(body).not.toContain(text(language, `reservations.${key}`));
      }
      expect(screen.queryByRole('status')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      const images = items.map((item) => item.querySelector('img')?.outerHTML);
      expect(images[0]).toContain(IMAGE_URL);
      expect(images[1]).toBe(images[0]);
      expect(
        allRequests(fetchMock)
          .map((request) => request.url.pathname)
          .filter((path) => path.includes('reservation')),
      ).toEqual([]);
    },
  );
});

// F6 T070, T077 · вишлист детского профиля: состояния и действия управляющего (specs/010-reservations/
// spec.md US5.4–US5.7, US6.7, FR-002, FR-012, FR-016, FR-018, FR-021, FR-035; contracts/api.md, L-16,
// «Страницы web», «Итог действия и фокус»; research.md, R-12, S-8). Реализуют T072, T081. Данные
// вымышленные (C14).
describe('F6 WishlistPage: брони в вишлисте ребёнка', () => {
  const L16_PATH = wishlistReservationsPath(WISHLIST_ID);
  const L16_ROUTE = wishlistReservationsRoute(WISHLIST_ID);
  const CHILD_ROUTE = `/profiles/${CHILD.id}/wishlists/${WISHLIST_ID}`;
  const [HEADPHONES, TEA] = ['Наушники', 'Что-нибудь к чаю'];
  const NAME = '\u202EБорис-образец';
  type Answer = () => Response | Promise<Response>;

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  function childHandlers(handlers: FetchHandlers = {}): FetchHandlers {
    return {
      [CHILDREN_ROUTE]: childrenHandler(CHILD),
      [`GET /api/wishlists/${WISHLIST_ID}`]: () => jsonResponse(200, WISHLIST),
      [`GET ${WISHES_PATH}`]: () => jsonResponse(200, WISHES),
      [`GET /api/wishlists/${WISHLIST_ID}/access`]: () =>
        jsonResponse(200, { recipients: [], link: { active: false } }),
      'GET /api/family/members': () => jsonResponse(200, { members: [] }),
      ...handlers,
    };
  }

  // `states` — ответы L-16 по порядку.
  async function renderChild(states: Answer[], handlers: FetchHandlers = {}) {
    const result = renderWithProviders(
      <>
        <Routes>
          <Route path="/wishes" element={<p>свой пул</p>} />
          <Route path="/wishlists/:wishlistId" element={<WishlistPage />} />
          <Route path="/profiles/:profileId" element={<ProfileRoute />}>
            <Route path="wishlists/:wishlistId" element={<WishlistPage />} />
          </Route>
        </Routes>
        <LocationProbe />
      </>,
      {
        route: CHILD_ROUTE,
        me: MANAGER,
        handlers: childHandlers({ [L16_ROUTE]: respondInOrder(...states), ...handlers }),
      },
    );
    await screen.findByRole('link', { name: HEADPHONES });
    await settle();
    return { ...result, l16: () => requestsTo(result.fetchMock, 'GET', L16_PATH) };
  }

  const shows =
    (...reservations: Parameters<typeof reservationsResponse>): Answer =>
    () =>
      reservationsResponse(...reservations);

  function t(key: string): string {
    return text(i18n.language as 'ru' | 'en', key);
  }

  function label(key: 'reserveLabel' | 'cancelLabel', title: string): string {
    return t(`reservations.${key}`).replace('{{title}}', title);
  }

  function buttonNames(title: string): string[] {
    return within(itemOf(title))
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label') ?? button.textContent)
      .sort();
  }

  // Кнопки строки — точно: действие брони и «Исключить» F4.
  function expectButtons(title: string, ...actions: string[]): void {
    expect(buttonNames(title)).toEqual([...actions, t('wishlists.view.removeWish')].sort());
  }

  // Итог действия: элемент страницы вне строк; `role="status"` блока «Доступ» не считается.
  function pageStatus(): string {
    return screen
      .getAllByRole('status')
      .filter((element) => !element.closest('li') && !element.closest('section'))
      .map((element) => element.textContent)
      .join('');
  }

  function press(title: string, key: 'reserveLabel' | 'cancelLabel'): void {
    const button = within(itemOf(title)).getByRole('button', { name: label(key, title) });
    button.focus();
    fireEvent.click(button);
  }

  async function confirmCancel(title: string): Promise<void> {
    press(title, 'cancelLabel');
    const dialog = await findDialog(t('reservations.confirm.title'));
    fireEvent.click(within(dialog).getByRole('button', { name: t('reservations.confirm.submit') }));
  }

  async function expectFocusOn(find: () => HTMLElement): Promise<void> {
    await waitFor(() => {
      expect(document.activeElement).toBe(find());
    });
    await settle();
    expect(document.activeElement).toBe(find());
  }

  const heading = () => screen.getByRole('heading', { level: 1 });

  it.each(['ru', 'en'] as const)(
    'F6 T070 US5.4, FR-018, FR-020, S-8: занято участником — имя в <bdi> без метки и без «Отменить»; свободно — «Забронировать»; один L-16 с X-Profile-Id (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { l16, fetchMock } = await renderChild([shows(takenByMember(CONCRETE_ID, NAME))]);

      const item = itemOf(HEADPHONES);
      expect(visibleText(item.textContent)).toContain(`${t('reservations.takenBy')} ${NAME}`);
      expectBidiIsolated(NAME, item);
      expect(within(item).queryByText(t('reservations.guestLabel'))).toBeNull();
      expectButtons(HEADPHONES);
      expectButtons(TEA, label('reserveLabel', TEA));
      expect(visibleText(itemOf(TEA).textContent)).not.toContain(t('reservations.taken'));
      expectNotInAttributes(NAME);
      expect(pageStatus()).toBe('');
      expect(l16()).toHaveLength(1);
      expect(profileHeaderOf(l16()[0])).toBe(CHILD.id);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('F6 T070 US5.4, FR-020: занято гостем — имя и метка «гость» отдельным элементом', async () => {
    await renderChild([shows(takenByGuest(CONCRETE_ID, NAME))]);

    const item = itemOf(HEADPHONES);
    expectBidiIsolated(NAME, item);
    expect(within(item).getByText(t('reservations.guestLabel'))).toBeDefined();
    expect(visibleText(item.textContent)).toContain(
      `${t('reservations.takenBy')} ${NAME} ${t('reservations.guestLabel')}`,
    );
  });

  it('F6 T070 US5.6, FR-002, FR-052: бронь управляющего — RS-1 без X-Profile-Id, «Вы забронировали» в строке и role="status", фокус на «Отменить»; отмена — «Забронировать»', async () => {
    const { fetchMock, l16 } = await renderChild([shows(), shows(mine(CONCRETE_ID)), shows()], {
      [RESERVE_ROUTE]: noContentResponse,
      [cancelRoute(RESERVATION_ID)]: noContentResponse,
    });
    const status = screen
      .getAllByRole('status')
      .find((element) => !element.closest('section') && !element.closest('li'));

    press(HEADPHONES, 'reserveLabel');

    await expectFocusOn(() =>
      within(itemOf(HEADPHONES)).getByRole('button', { name: label('cancelLabel', HEADPHONES) }),
    );
    expectButtons(HEADPHONES, label('cancelLabel', HEADPHONES));
    expect(within(itemOf(HEADPHONES)).getByText(t('reservations.mine'))).toBeDefined();
    expect(pageStatus()).toBe(t('reservations.mine'));
    // Элемент был на странице до действия.
    expect(status?.textContent).toBe(t('reservations.mine'));
    expect(profileHeaderOf(requestsTo(fetchMock, 'POST', RESERVE_PATH)[0])).toBeNull();

    await confirmCancel(HEADPHONES);

    await expectFocusOn(() =>
      within(itemOf(HEADPHONES)).getByRole('button', { name: label('reserveLabel', HEADPHONES) }),
    );
    expect(pageStatus()).toBe(t('reservations.cancelled'));
    expect(writeRequests(fetchMock)).toEqual([RESERVE_ROUTE, cancelRoute(RESERVATION_ID)]);
    expect(l16()).toHaveLength(3);
  });

  it('F6 T070 FR-005: L-16 без ответа — желания и «Исключить» есть, действий и состояний брони ещё нет', async () => {
    const pending = deferredResponse();
    await renderChild([() => pending.promise]);

    expectButtons(HEADPHONES);
    expectButtons(TEA);
    expect(screen.queryByText(t('reservations.loadError'))).toBeNull();

    pending.resolve(reservationsResponse());
    expect(
      await screen.findByRole('button', { name: label('reserveLabel', HEADPHONES) }),
    ).toBeDefined();
  });

  it.each(['ru', 'en'] as const)(
    'F6 T070 R-12, FR-052: ошибка L-16 — желания показаны, одно reservations.loadError и «Повторить»; повтор показывает состояния, фокус на h1 (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { l16 } = await renderChild([
        () => errorResponse(500, 'INTERNAL_ERROR'),
        shows(takenByMember(CONCRETE_ID, NAME)),
      ]);
      await findAlert(t('reservations.loadError'));
      expectButtons(HEADPHONES);
      const retry = await findButton(t('reservations.retry'));

      retry.focus();
      fireEvent.click(retry);

      expect(await within(itemOf(HEADPHONES)).findByText(NAME)).toBeDefined();
      expect(screen.queryByText(t('reservations.loadError'))).toBeNull();
      await expectFocusOn(heading);
      expect(l16()).toHaveLength(2);
    },
  );

  it('F6 T070 FR-010, FR-052: 404 RS-1, желание исчезло — «Желание недоступно.» в role="status", фокус на h1', async () => {
    const [, tea] = WISHES.wishes;
    await renderChild([shows(), shows()], {
      [`GET ${WISHES_PATH}`]: respondInOrder(
        () => jsonResponse(200, WISHES),
        () => jsonResponse(200, { wishes: [tea], nextCursor: null }),
      ),
      [RESERVE_ROUTE]: () => errorResponse(404, 'NOT_FOUND'),
    });

    press(HEADPHONES, 'reserveLabel');

    await waitFor(() => {
      expect(screen.queryByRole('link', { name: HEADPHONES })).toBeNull();
    });
    await expectFocusOn(heading);
    await waitFor(() => {
      expect(pageStatus()).toBe(t('reservations.wishUnavailable'));
    });
  });

  it('F6 T070 US5.7, FR-021, N-SEC-06: управление снято — после перечитывания имён нет ни на экране, ни в кэше', async () => {
    let managed = true;
    const lost =
      (handler: () => Response): FetchHandler =>
      () =>
        managed ? handler() : errorResponse(404, 'NOT_FOUND');
    const { queryClient } = await renderChild([], {
      [CHILDREN_ROUTE]: (init) => childrenHandler(...(managed ? [CHILD] : []))(init),
      [`GET /api/wishlists/${WISHLIST_ID}`]: lost(() => jsonResponse(200, WISHLIST)),
      [`GET ${WISHES_PATH}`]: lost(() => jsonResponse(200, WISHES)),
      [L16_ROUTE]: lost(() => reservationsResponse(takenByMember(CONCRETE_ID, NAME))),
    });
    expect(document.body.textContent).toContain(NAME);

    managed = false;
    refocusWindow();

    await waitFor(() => {
      expect(document.body.textContent).not.toContain(NAME);
      expect(currentPath()).toBe('/wishes');
    });
    await settle();
    const cached = queryClient
      .getQueryCache()
      .getAll()
      .map(({ state }) => JSON.stringify(state.data ?? null));
    expect(cached.join()).not.toContain(NAME);
  });

  it('F6 T070 FR-016, R-12: ответ L-16 и бронь картинку не перемонтируют', async () => {
    const pending = deferredResponse();
    await renderChild([() => pending.promise, shows(mine(CONCRETE_ID))], {
      [`GET ${WISHES_PATH}`]: () =>
        jsonResponse(200, {
          wishes: WISHES.wishes.map((wish) => ({
            ...wish,
            imageUrl: 'https://img.example.test/child.jpg',
          })),
          nextCursor: null,
        }),
      [RESERVE_ROUTE]: noContentResponse,
    });
    const images = Array.from(document.querySelectorAll('img'));
    expect(images).toHaveLength(2);

    pending.resolve(reservationsResponse());
    await screen.findByRole('button', { name: label('reserveLabel', HEADPHONES) });
    press(HEADPHONES, 'reserveLabel');
    await within(itemOf(HEADPHONES)).findByText(t('reservations.mine'));

    Array.from(document.querySelectorAll('img')).forEach((image, index) => {
      expect(image).toBe(images[index]);
    });
  });

  it('F16 T006 US3.3, AC-7: «Ваши идеи» — в вишлисте ребёнка; в своём вишлисте GN-7 не запрашивается', async () => {
    const path = `/api/gift-notes/for-wishlist/${WISHLIST_ID}`;
    const idea = {
      id: '00000000-0000-4000-8000-0000000000c1',
      title: 'Кукла для ребёнка',
      description: null,
      url: null,
      imageUrl: null,
      recipients: [],
      createdAt: '2026-12-26T10:00:00.000Z',
    };
    await renderChild([shows()], { [`GET ${path}`]: () => jsonResponse(200, { notes: [idea] }) });
    const block = await screen.findByRole('region', { name: 'Ваши идеи' });
    expect(block.textContent).toContain('Кукла для ребёнка');
    cleanup();

    const own = renderWithProviders(
      <Routes>
        <Route path="/wishlists/:wishlistId" element={<WishlistPage />} />
      </Routes>,
      { route: `/wishlists/${WISHLIST_ID}`, me: MANAGER, handlers: childHandlers() },
    );
    await screen.findByRole('link', { name: HEADPHONES });
    await settle();
    expect(requestsTo(own.fetchMock, 'GET', path)).toEqual([]);
  });

  it('F6 T070 FR-012, «Страницы web»: адрес /profiles/<свой id>/… — свой вишлист: L-16 нет, элементов брони нет', async () => {
    const { fetchMock } = renderWithProviders(
      <Routes>
        <Route path="/wishlists/:wishlistId" element={<WishlistPage />} />
        <Route path="/profiles/:profileId" element={<ProfileRoute />}>
          <Route path="wishlists/:wishlistId" element={<WishlistPage />} />
        </Route>
      </Routes>,
      {
        route: `/profiles/${MANAGER.profile.id}/wishlists/${WISHLIST_ID}`,
        me: MANAGER,
        handlers: childHandlers(),
      },
    );
    await screen.findByRole('link', { name: HEADPHONES });
    refocusWindow();
    await settle(50);

    expectButtons(HEADPHONES);
    expectButtons(TEA);
    expect(screen.queryByText(t('reservations.loadError'))).toBeNull();
    expect(
      allRequests(fetchMock).filter(({ url }) => url.pathname.includes('reservation')),
    ).toEqual([]);
  });

  it.each(['ru', 'en'] as const)(
    'F6 T077 US6.7, AC-21, FR-035, S-8: управляющий отменяет гостевую бронь — в теле диалога имя, метка и confirm.guestText; один RS-3 без X-Profile-Id, желание свободно (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = await renderChild([shows(takenByGuest(CONCRETE_ID, NAME)), shows()], {
        [cancelRoute(GUEST_RESERVATION_ID)]: noContentResponse,
      });
      expectButtons(HEADPHONES, label('cancelLabel', HEADPHONES));

      press(HEADPHONES, 'cancelLabel');
      const dialog = await findDialog(t('reservations.confirm.title'));
      expectBidiIsolated(HEADPHONES, dialog);
      expectBidiIsolated(NAME, dialog);
      expect(within(dialog).getByText(t('reservations.guestLabel'))).toBeDefined();
      expect(within(dialog).getByText(t('reservations.confirm.guestText'))).toBeDefined();
      expect(within(dialog).getByRole('heading').textContent).toBe(t('reservations.confirm.title'));
      expect(writeRequests(fetchMock)).toEqual([]);
      fireEvent.click(
        within(dialog).getByRole('button', { name: t('reservations.confirm.submit') }),
      );

      await expectFocusOn(() =>
        within(itemOf(HEADPHONES)).getByRole('button', {
          name: label('reserveLabel', HEADPHONES),
        }),
      );
      expectButtons(HEADPHONES, label('reserveLabel', HEADPHONES));
      expect(document.body.textContent).not.toContain(NAME);
      expect(pageStatus()).toBe(t('reservations.cancelled'));
      const route = cancelRoute(GUEST_RESERVATION_ID);
      expect(writeRequests(fetchMock)).toEqual([route]);
      expect(
        profileHeaderOf(requestsTo(fetchMock, 'DELETE', route.replace('DELETE ', ''))[0]),
      ).toBeNull();
    },
  );
});

// F9 T029 · день архива и архивный вишлист владельца (specs/011-gift-history/spec.md US1.1, US1.6,
// US1.7, US1.10, US3.3, FR-006, FR-009, FR-028, FR-029; contracts/api.md, «Страницы web»;
// research.md, R-14). Реализует T031. Данные вымышленные (C14).
describe('F9 T029 WishlistPage: архив', () => {
  const WISHLIST_PATH = `/api/wishlists/${WISHLIST_ID}`;
  const ACCESS_PATH = `${WISHLIST_PATH}/access`;
  const RECIPIENT_ID = '00000000-0000-4000-8000-000000000f21';
  const CANDIDATE_ID = '00000000-0000-4000-8000-000000000f22';
  const ARCHIVED = archivedWishlist(WISHLIST_ID);
  const LANGUAGES = ['ru', 'en'] as const;

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  function t(key: string): string {
    return text(i18n.language as 'ru' | 'en', key);
  }

  function baseHandlers(wishlist: () => Wishlist): FetchHandlers {
    return {
      [CHILDREN_ROUTE]: childrenHandler(CHILD),
      [`GET ${WISHLIST_PATH}`]: () => jsonResponse(200, wishlist()),
      [`GET ${WISHES_PATH}`]: () => jsonResponse(200, WISHES),
      [`GET ${ACCESS_PATH}`]: () =>
        jsonResponse(200, {
          recipients: [{ profileId: RECIPIENT_ID, displayName: 'Борис' }],
          link: { active: false },
        }),
      'GET /api/family/members': () =>
        jsonResponse(200, {
          members: [
            { profileId: RECIPIENT_ID, displayName: 'Борис', role: 'member' },
            { profileId: CANDIDATE_ID, displayName: 'Вера', role: 'admin' },
          ],
        }),
    };
  }

  function renderPage(
    wishlist: () => Wishlist,
    handlers: FetchHandlers = {},
    route = `/wishlists/${WISHLIST_ID}`,
  ) {
    return renderWithProviders(
      <Routes>
        <Route path="/wishlists" element={<p>{LIST_PAGE}</p>} />
        <Route path="/wishlists/archive" element={<p>{LIST_PAGE}</p>} />
        <Route path="/wishlists/:wishlistId" element={<WishlistPage />} />
        <Route path="/profiles/:profileId" element={<ProfileRoute />}>
          <Route path="wishlists/:wishlistId" element={<WishlistPage />} />
        </Route>
      </Routes>,
      { route, me: MANAGER, handlers: { ...baseHandlers(wishlist), ...handlers } },
    );
  }

  // Действий изменения нет: состав, название, открытие доступа, ссылка (FR-028).
  function expectReadOnly(): void {
    for (const key of ['wishlists.view.addWishes', 'wishlists.view.edit']) {
      expect(screen.queryByRole('link', { name: t(key) }), key).toBeNull();
    }
    for (const key of [
      'wishlists.view.removeWish',
      'wishlists.access.open',
      'wishlists.access.link.issue',
    ]) {
      expect(screen.queryAllByRole('button', { name: t(key) }), key).toEqual([]);
    }
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
  }

  it.each([
    ['свой', `/wishlists/${WISHLIST_ID}`, '/wishlists/archive'],
    [
      'ребёнка',
      `/profiles/${CHILD.id}/wishlists/${WISHLIST_ID}`,
      `/profiles/${CHILD.id}/wishlists/archive`,
    ],
  ])('F11 T006 US4.2, R-PWA-08: архивный (%s) — ссылка в «Архив»', async (_n, route, href) => {
    renderPage(() => ARCHIVED, {}, route);
    const back = await screen.findByRole('link', { name: t('wishlists.view.backToArchive') });
    expect(back.getAttribute('href')).toBe(href);
    expect(screen.queryByRole('link', { name: t('wishlists.view.backToList') })).toBeNull();
  });

  it.each(LANGUAGES)(
    'F9 T029 US1.1, FR-006, N-UX-05: активный с archivesOn — «Уйдёт в архив <дата>», действия на месте, метки архива нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderPage(() => ({ ...WISHLIST, archivesOn: '2027-03-22' }));
      await screen.findByRole('link', { name: 'Наушники' });

      expect(visibleText(screen.getByRole('main').textContent)).toContain(
        archivesOnText(language, '2027-03-22'),
      );
      expect(screen.queryByText(t('history.archive.mark'))).toBeNull();
      expect(screen.getByRole('link', { name: t('wishlists.view.edit') })).toBeDefined();
    },
  );

  it.each(LANGUAGES)(
    'F9 T029 US1.6, US1.10, FR-009, FR-028: архивный — метка, событие и дата наступления, желания читаются; действий изменения нет, «Удалить» и «Отозвать» есть (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderPage(() => ARCHIVED);

      expect(await screen.findByText(t('history.archive.mark'))).toBeDefined();
      await screen.findByRole('link', { name: 'Наушники' });
      await screen.findByText('Борис');
      await settle();

      expect(titlesOfList()).toEqual(['Наушники', 'Что-нибудь к чаю']);
      const shown = visibleText(screen.getByRole('main').textContent);
      expect(shown).toContain(ARCHIVE_EVENT.eventTitle);
      expect(shown).toContain(eventDateText(language, ARCHIVE_EVENT.eventDate, false));
      expect(shown).not.toContain(archivesOnPrefix(language));
      expectReadOnly();
      expect(screen.getByRole('button', { name: t('wishlists.view.delete') })).toBeDefined();
      expect(screen.getByRole('button', { name: t('wishlists.access.revoke') })).toBeDefined();
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  function titlesOfList(): (string | undefined)[] {
    return ['Наушники', 'Что-нибудь к чаю'].map(
      (title) => within(itemOf(title)).getAllByRole('link')[0]?.textContent,
    );
  }

  it('F9 T029 US1.7, US3.3, FR-029: архивный удаляется — прежний текст подтверждения, один L-5, уход со страницы', async () => {
    const { fetchMock } = renderPage(() => ARCHIVED, {
      [`DELETE ${WISHLIST_PATH}`]: noContentResponse,
    });
    await screen.findByText(t('history.archive.mark'));

    fireEvent.click(await findButton(t('wishlists.view.delete')));
    const dialog = await findDialog(t('wishlists.delete.confirmTitle'));
    expect(
      Array.from(dialog.querySelectorAll('p')).map((paragraph) => paragraph.textContent),
    ).toEqual([t('wishlists.delete.confirmText')]);
    fireEvent.click(within(dialog).getByRole('button', { name: t('wishlists.delete.confirm') }));

    expect(await screen.findByText(LIST_PAGE)).toBeDefined();
    expect(writeRequests(fetchMock)).toEqual([`DELETE ${WISHLIST_PATH}`]);
  });

  // Открытая вкладка: вишлист ушёл в архив, пока страница показывала его активным (R-14).
  it.each<[string, string, () => void | Promise<void>]>([
    [
      'L-8 «Исключить»',
      `DELETE ${WISHES_PATH}/${CONCRETE_ID}`,
      () => {
        fireEvent.click(
          within(itemOf('Наушники')).getByRole('button', {
            name: text('ru', 'wishlists.view.removeWish'),
          }),
        );
      },
    ],
    [
      'L-12 «Открыть»',
      `POST ${WISHLIST_PATH}/shares`,
      async () => {
        fireEvent.click(await screen.findByRole('checkbox', { name: 'Вера' }));
        fireEvent.click(await findButton(text('ru', 'wishlists.access.open')));
      },
    ],
    [
      'L-14 «Выпустить ссылку»',
      `POST ${WISHLIST_PATH}/link`,
      async () => {
        fireEvent.click(await findButton(text('ru', 'wishlists.access.link.issue')));
      },
    ],
  ])(
    'F9 T029 US1.6, FR-028, R-14: %s — 409 WISHLIST_ARCHIVED: одно сообщение в role="alert", вишлист перечитан и показан архивным, списки устарели',
    async (_title, route, act) => {
      let archived = false;
      const { fetchMock, queryClient } = renderPage(() => (archived ? ARCHIVED : WISHLIST), {
        [route]: () => {
          archived = true;
          return errorResponse(409, 'WISHLIST_ARCHIVED');
        },
      });
      queryClient.setQueryData(wishlistsQueryKey(undefined), { wishlists: [WISHLIST] });
      await screen.findByRole('link', { name: 'Наушники' });
      await screen.findByText('Борис');

      await act();

      expect(await screen.findByText(t('history.archive.mark'))).toBeDefined();
      await settle();
      // Сообщение переживает исчезновение кнопок изменения.
      expect(screen.getAllByText(t('errors.wishlistArchived'))).toHaveLength(1);
      await findAlert(t('errors.wishlistArchived'));
      expectReadOnly();
      expect(queryClient.getQueryState(wishlistsQueryKey(undefined))?.isInvalidated).toBe(true);
      expect(writeRequests(fetchMock)).toEqual([route]);
    },
  );

  it('F9 T029 US1.6, FR-028: архивный вишлист ребёнка — метка, действий изменения нет; L-3, L-6, L-11 с X-Profile-Id', async () => {
    const { fetchMock } = renderPage(
      () => ARCHIVED,
      { [wishlistReservationsRoute(WISHLIST_ID)]: reservationsHandler() },
      `/profiles/${CHILD.id}/wishlists/${WISHLIST_ID}`,
    );

    expect(await screen.findByText(t('history.archive.mark'))).toBeDefined();
    await screen.findByRole('link', { name: 'Наушники' });
    await screen.findByText('Борис');
    await settle();
    expectReadOnly();
    expect(screen.getByRole('button', { name: t('wishlists.view.delete') })).toBeDefined();
    expect(screen.getByRole('button', { name: t('wishlists.access.revoke') })).toBeDefined();
    expectProfileHeader(fetchMock, CHILD.id);
  });
});

// F9 T030 · «Подарено» в строках своего вишлиста (specs/011-gift-history/spec.md US2.1, US3.3,
// FR-016, FR-023; research.md, «Сверка с `main`»: текст, не кнопка и не ссылка). Реализует T032.
describe('F9 T030 WishlistPage: «Подарено»', () => {
  const GIFTED: WishlistWishesResponse = {
    ...WISHES,
    wishes: WISHES.wishes.map((wish) => ({ ...wish, gifted: wish.id === ABSTRACT_ID })),
  };

  it.each([
    ['ru', 'активный', WISHLIST],
    ['en', 'активный', WISHLIST],
    ['ru', 'архивный', archivedWishlist(WISHLIST_ID)],
  ] as const)(
    'F9 T030 US2.1, US3.3, FR-016, FR-023: «Подарено» текстом только у подаренного, без имени; порядок и подтверждение удаления прежние (%s, %s)',
    async (language, _state, wishlist) => {
      await i18n.changeLanguage(language);
      renderWithProviders(<TestRoutes />, {
        route: `/wishlists/${WISHLIST_ID}`,
        handlers: {
          [`GET /api/wishlists/${WISHLIST_ID}`]: () => jsonResponse(200, wishlist),
          [`GET ${WISHES_PATH}`]: () => jsonResponse(200, GIFTED),
        },
      });
      await screen.findByRole('link', { name: 'Наушники' });

      const mark = within(itemOf('Что-нибудь к чаю')).getByText(text(language, 'history.gifted'));
      expect(mark.closest('a, button')).toBeNull();
      expect(itemOf('Наушники').textContent).not.toContain(text(language, 'history.gifted'));
      for (const key of ['history.giftedBy', 'history.giftedByYou']) {
        expect(document.body.textContent, key).not.toContain(text(language, key));
      }
      expect(
        screen
          .getAllByRole('listitem')
          .map((item) => within(item).getAllByRole('link')[0]?.textContent),
      ).toEqual(['Наушники', 'Что-нибудь к чаю']);

      fireEvent.click(await findButton(text(language, 'wishlists.view.delete')));
      const dialog = await findDialog(text(language, 'wishlists.delete.confirmTitle'));
      expect(
        Array.from(dialog.querySelectorAll('p')).map((paragraph) => paragraph.textContent),
      ).toEqual([text(language, 'wishlists.delete.confirmText')]);
    },
  );
});

// F9 T044 · вишлист ребёнка у управляющего: L-16 с `gifted`, архив (specs/011-gift-history/spec.md
// US4.5, FR-016, FR-017, FR-030, FR-034; contracts/api.md, L-6, L-16, «Страницы web»). «Подарено» дают и
// L-6, и L-16 — на экране оно одно. Реализуют T046 и T047. Данные вымышленные (C14).
describe('F9 T044 WishlistPage: подаренное в вишлисте ребёнка', () => {
  const [HEADPHONES, TEA] = ['Наушники', 'Что-нибудь к чаю'];
  const NAME = '\u202EБорис-образец';
  const L16_ROUTE = wishlistReservationsRoute(WISHLIST_ID);
  const ARCHIVED = archivedWishlist(WISHLIST_ID);
  // Подарены «Наушники»; «Что-нибудь к чаю» свободно.
  const GIFTED: WishlistWishesResponse = {
    ...WISHES,
    wishes: WISHES.wishes.map((wish) => ({ ...wish, gifted: wish.id === CONCRETE_ID })),
  };

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  function t(key: string): string {
    return text(i18n.language as 'ru' | 'en', key);
  }

  async function renderChild(wishlist: Wishlist, l16: FetchHandler, handlers: FetchHandlers = {}) {
    const result = renderWithProviders(
      <Routes>
        <Route path="/profiles/:profileId" element={<ProfileRoute />}>
          <Route path="wishlists/:wishlistId" element={<WishlistPage />} />
        </Route>
      </Routes>,
      {
        route: `/profiles/${CHILD.id}/wishlists/${WISHLIST_ID}`,
        me: MANAGER,
        handlers: {
          [CHILDREN_ROUTE]: childrenHandler(CHILD),
          [`GET /api/wishlists/${WISHLIST_ID}`]: () => jsonResponse(200, wishlist),
          [`GET ${WISHES_PATH}`]: () => jsonResponse(200, GIFTED),
          [`GET /api/wishlists/${WISHLIST_ID}/access`]: () =>
            jsonResponse(200, { recipients: [], link: { active: false } }),
          'GET /api/family/members': () => jsonResponse(200, { members: [] }),
          [L16_ROUTE]: l16,
          ...handlers,
        },
      },
    );
    await screen.findByRole('link', { name: HEADPHONES });
    await settle();
    return result;
  }

  function buttonNames(title: string): string[] {
    return within(itemOf(title))
      .queryAllByRole('button')
      .map((button) => button.getAttribute('aria-label') ?? button.textContent)
      .sort();
  }

  // Сколько раз в строке сказано «Подарено», с именем или без.
  function giftedCount(title: string): number {
    // Предупреждение у свободного желания тоже содержит это слово.
    const shown = visibleText(itemOf(title).textContent).replace(t('history.ownerNotice'), '');
    return shown.split(t('history.gifted')).length - 1;
  }

  const label = (key: string, title: string) => t(key).replace('{{title}}', title);

  // [состояние, ключи и имя текста строки, раз «Подарено», есть ли «Не подарил(а)»]
  const STATES: [string, SharedReservation, string[], number, boolean][] = [
    ['mine', mine(CONCRETE_ID), ['history.giftedByYou'], 0, true],
    ['taken, обезличенная', taken(CONCRETE_ID), ['history.gifted'], 1, false],
    ['takenByMember', takenByMember(CONCRETE_ID, NAME), ['history.giftedBy', NAME], 1, false],
    [
      'takenByGuest',
      takenByGuest(CONCRETE_ID, NAME),
      ['history.giftedBy', NAME, 'reservations.guestLabel'],
      1,
      true,
    ],
  ];

  it.each(
    STATES.flatMap((state) => [
      ['ru', 'архивный', ...state, ARCHIVED] as const,
      ['en', 'активный', ...state, WISHLIST] as const,
    ]),
  )(
    'F9 T044 US4.5, FR-016, FR-017, FR-034 (%s, %s): %s — «Подарено» не дублируется; «Не подарил(а)» только при reservationId',
    async (language, _kind, _state, reservation, parts, times, removable, wishlist) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = await renderChild(wishlist, reservationsHandler(gifted(reservation)));
      const archived = wishlist.archive !== null;
      const expected = parts.map((part) => (part === NAME ? part : t(part))).join(' ');

      const shown = visibleText(itemOf(HEADPHONES).textContent).replace(/\s+/g, ' ');
      expect(shown).toContain(expected);
      expect(giftedCount(HEADPHONES)).toBe(times);
      for (const key of ['reservations.taken', 'reservations.mine']) {
        expect(shown, key).not.toContain(t(key));
      }
      expect(giftedCount(TEA)).toBe(0);
      if (parts.includes(NAME)) {
        expectBidiIsolated(NAME, itemOf(HEADPHONES));
        expectNotInAttributes(NAME);
      }

      const remove = archived ? [] : [t('wishlists.view.removeWish')];
      expect(buttonNames(HEADPHONES)).toEqual(
        [...(removable ? [label('history.notGifted.label', HEADPHONES)] : []), ...remove].sort(),
      );
      // Свободное: в архиве бронировать нельзя (FR-030).
      expect(buttonNames(TEA)).toEqual(
        [...(archived ? [] : [label('reservations.reserveLabel', TEA)]), ...remove].sort(),
      );
      expect(screen.queryAllByText(t('history.ownerNotice'))).toHaveLength(archived ? 0 : 1);
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it.each<[string, FetchHandler]>([
    ['без ответа', () => new Promise<Response>(() => {})],
    ['500', () => errorResponse(500, 'INTERNAL_ERROR')],
  ])('F9 T044 FR-016: L-16 %s — «Подарено» из L-6 показано один раз', async (_title, l16) => {
    await renderChild(ARCHIVED, l16);

    expect(giftedCount(HEADPHONES)).toBe(1);
    expect(giftedCount(TEA)).toBe(0);
    expect(buttonNames(HEADPHONES)).toEqual([]);
  });

  it('F9 T044 FR-031: активная бронь в архиве — «Вы забронировали» и отмена; «Подарено» нет', async () => {
    await renderChild(ARCHIVED, reservationsHandler(mine(ABSTRACT_ID)));

    expect(within(itemOf(TEA)).getByText(t('reservations.mine'))).toBeDefined();
    expect(giftedCount(TEA)).toBe(0);
    expect(buttonNames(TEA)).toEqual([label('reservations.cancelLabel', TEA)]);
  });

  it('F9 T045 US5.4, FR-034: архив, «Не подарил(а)» гостя — один RS-3 без X-Profile-Id, L-6 и L-16 перечитаны, отметки и действий нет, итог в role="status", фокус на h1', async () => {
    const { fetchMock } = await renderChild(
      ARCHIVED,
      respondInOrder(
        () => reservationsResponse(gifted(takenByGuest(CONCRETE_ID, NAME))),
        () => reservationsResponse(),
      ),
      {
        [`GET ${WISHES_PATH}`]: respondInOrder(
          () => jsonResponse(200, GIFTED),
          () => jsonResponse(200, WISHES),
        ),
        [cancelRoute(GUEST_RESERVATION_ID)]: noContentResponse,
      },
    );
    const action = within(itemOf(HEADPHONES)).getByRole('button', {
      name: label('history.notGifted.label', HEADPHONES),
    });
    action.focus();
    fireEvent.click(action);
    const dialog = await findDialog(t('history.notGifted.title'));
    fireEvent.click(within(dialog).getByRole('button', { name: t('history.notGifted.submit') }));

    await waitFor(() => {
      expect(buttonNames(HEADPHONES)).toEqual([]);
      expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    });
    await settle();
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
    expect(giftedCount(HEADPHONES)).toBe(0);
    expect(document.body.textContent).not.toContain(NAME);
    expect(
      screen
        .getAllByRole('status')
        .filter((element) => !element.closest('li') && !element.closest('section'))
        .map((element) => element.textContent),
    ).toEqual([t('history.notGifted.done')]);
    expect(writeRequests(fetchMock)).toEqual([cancelRoute(GUEST_RESERVATION_ID)]);
    expect(
      profileHeaderOf(allRequests(fetchMock).find(({ method }) => method === 'DELETE')),
    ).toBeNull();
  });
});
