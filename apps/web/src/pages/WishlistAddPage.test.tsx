import {
  wishlistPoolResponseSchema,
  wishlistSchema,
  type Wishlist,
  type WishlistPoolResponse,
} from '@family-wishlist/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { wishlistPoolQueryKey, wishlistsQueryKey, wishlistWishesQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import { deferredResponse, findAlert, jsonBody, requestsTo, text, urlOf } from '../test/page';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
  type FetchMock,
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
import { WishlistAddPage } from './WishlistAddPage';

// F4 T032 · User Story 1, L-9 `GET /api/wishlists/:wishlistId/pool`, L-7
// `POST /api/wishlists/:wishlistId/wishes` (FR-008, FR-020; R-19; contracts/api.md, «Страницы web»:
// «Пул для выбора»). Данные вымышленные (C14).

const WISHLIST_ID = '00000000-0000-4000-8000-000000000601';
const POOL_PATH = `/api/wishlists/${WISHLIST_ID}/pool`;
const ADD_PATH = `/api/wishlists/${WISHLIST_ID}/wishes`;
const WISHLIST_PAGE = 'страница вишлиста';
const SELECTION_LIMIT = 50;
const CURSOR = 'b3BhcXVlLWN1cnNvci0x';

const WISHLIST = wishlistSchema.parse({
  id: WISHLIST_ID,
  title: 'На день рождения',
  event: null,
  createdAt: '2026-12-05T10:00:00.000Z',
  isOpen: false,
  archivesOn: null,
  archive: null,
});

function idOf(index: number): string {
  return `00000000-0000-4000-8000-${String(700 + index).padStart(12, '0')}`;
}

function poolWish(index: number, title: string, inWishlist: boolean) {
  return {
    id: idOf(index),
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
    inWishlist,
  };
}

const POOL: WishlistPoolResponse = wishlistPoolResponseSchema.parse({
  wishes: [
    poolWish(1, 'Наушники', false),
    poolWish(2, 'Книга', true),
    poolWish(3, 'Кружка', false),
  ],
  nextCursor: null,
});

// Две страницы пула: 50 + 2 желания, ни одно не в вишлисте.
const MANY_TITLES = Array.from(
  { length: SELECTION_LIMIT + 2 },
  (_, index) => `Желание ${index + 1}`,
);
const PAGE_1: WishlistPoolResponse = wishlistPoolResponseSchema.parse({
  wishes: MANY_TITLES.slice(0, SELECTION_LIMIT).map((title, index) =>
    poolWish(index + 10, title, false),
  ),
  nextCursor: CURSOR,
});
const PAGE_2: WishlistPoolResponse = wishlistPoolResponseSchema.parse({
  wishes: MANY_TITLES.slice(SELECTION_LIMIT).map((title, index) =>
    poolWish(index + 10 + SELECTION_LIMIT, title, false),
  ),
  nextCursor: null,
});

// Загруженные ранее состав и пул: после L-7 они устарели (R-19).
const CACHED_PAGES = { pages: [{ wishes: [], nextCursor: null }], pageParams: [undefined] };

function TestRoutes() {
  return (
    <Routes>
      <Route path="/wishlists/:wishlistId/add" element={<WishlistAddPage />} />
      <Route path="/wishlists/:wishlistId" element={<p>{WISHLIST_PAGE}</p>} />
    </Routes>
  );
}

// Страницы пула по `cursor` запроса: `''` — первая страница. Функция — отложенный ответ (T072).
function renderAdd(
  pages: Record<string, WishlistPoolResponse | (() => Promise<Response>)>,
  add: FetchHandler = () => new Response(null, { status: 204 }),
) {
  const result = renderWithProviders(<TestRoutes />, {
    route: `/wishlists/${WISHLIST_ID}/add`,
    handlers: {
      [`GET /api/wishlists/${WISHLIST_ID}`]: () => jsonResponse(200, WISHLIST),
      [`GET ${POOL_PATH}`]: () => {
        const input = (globalThis.fetch as FetchMock).mock.calls.at(-1)?.[0];
        const cursor = input === undefined ? null : urlOf(input).searchParams.get('cursor');
        const response = pages[cursor ?? ''];
        if (typeof response === 'function') return response();
        return response ? jsonResponse(200, response) : errorResponse(404, 'NOT_FOUND');
      },
      [`POST ${ADD_PATH}`]: add,
    },
  });
  result.queryClient.setQueryData(wishlistWishesQueryKey(undefined, WISHLIST_ID), CACHED_PAGES);
  result.queryClient.setQueryData(wishlistPoolQueryKey(undefined, WISHLIST_ID), CACHED_PAGES);
  return result;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Флажок желания: доступное имя содержит название (подпись — label).
function checkboxOf(title: string): HTMLInputElement {
  const box = screen.getByRole('checkbox', { name: new RegExp(`^${escapeRegExp(title)}(\\s|$)`) });
  expect(box).toBeInstanceOf(HTMLInputElement);
  return box as HTMLInputElement;
}

async function findSubmit(): Promise<HTMLButtonElement> {
  return screen.findByRole<HTMLButtonElement>('button', {
    name: text('ru', 'wishlists.add.submit'),
  });
}

function unavailable(button: HTMLButtonElement): boolean {
  return button.disabled || button.getAttribute('aria-disabled') === 'true';
}

describe('WishlistAddPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F4 T032 FR-020, L-9: первая страница пула — без cursor; у каждого желания флажок с подписью-названием', async () => {
    const { fetchMock } = renderAdd({ '': POOL });

    await screen.findByText('Наушники');
    for (const wish of POOL.wishes) {
      expect(checkboxOf(wish.title).type).toBe('checkbox');
    }
    const requests = requestsTo(fetchMock, 'GET', POOL_PATH);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url.searchParams.has('cursor')).toBe(false);
  });

  it.each(['ru', 'en'] as const)(
    'F4 T032 FR-020: inWishlist: true — отметка wishlists.add.inWishlist, флажок неактивен (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderAdd({ '': POOL });
      await screen.findByText('Книга');

      const present = checkboxOf('Книга');
      expect(present.disabled).toBe(true);
      const item = present.closest('li');
      expect(item).not.toBeNull();
      expect(
        within(item as HTMLElement).getByText(text(language, 'wishlists.add.inWishlist')),
      ).toBeDefined();

      const free = checkboxOf('Наушники');
      expect(free.disabled).toBe(false);
      expect(
        within(free.closest('li') as HTMLElement).queryByText(
          text(language, 'wishlists.add.inWishlist'),
        ),
      ).toBeNull();
    },
  );

  it('F4 T032 FR-008: без выбора кнопка «Добавить» недоступна и запроса нет', async () => {
    const { fetchMock } = renderAdd({ '': POOL });
    await screen.findByText('Наушники');

    const submit = await findSubmit();
    expect(unavailable(submit)).toBe(true);
    fireEvent.click(submit);
    expect(requestsTo(fetchMock, 'POST', ADD_PATH)).toHaveLength(0);
  });

  it("F4 T032 FR-008, AC-2, R-19: «Добавить» — один POST с выбранными wishIds, инвалидация ['wishlists', id, 'wishes'] и ['wishlists', id, 'pool'], переход на вишлист", async () => {
    const { fetchMock, queryClient } = renderAdd({ '': POOL });
    await screen.findByText('Наушники');

    fireEvent.click(checkboxOf('Наушники'));
    fireEvent.click(checkboxOf('Кружка'));
    const submit = await findSubmit();
    expect(unavailable(submit)).toBe(false);
    fireEvent.click(submit);

    expect(await screen.findByText(WISHLIST_PAGE)).toBeDefined();
    const posts = requestsTo(fetchMock, 'POST', ADD_PATH);
    expect(posts).toHaveLength(1);
    const body = jsonBody(posts[0]);
    expect(Object.keys(body)).toEqual(['wishIds']);
    expect([...(body.wishIds as string[])].sort()).toEqual([idOf(1), idOf(3)].sort());
    expect(
      queryClient.getQueryState(wishlistWishesQueryKey(undefined, WISHLIST_ID))?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(wishlistPoolQueryKey(undefined, WISHLIST_ID))?.isInvalidated,
    ).toBe(true);
  });

  it('F4 T032 FR-008: снятая отметка в запрос не попадает', async () => {
    const { fetchMock } = renderAdd({ '': POOL });
    await screen.findByText('Наушники');

    fireEvent.click(checkboxOf('Наушники'));
    fireEvent.click(checkboxOf('Кружка'));
    fireEvent.click(checkboxOf('Наушники'));
    fireEvent.click(await findSubmit());

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'POST', ADD_PATH)).toHaveLength(1);
    });
    expect(jsonBody(requestsTo(fetchMock, 'POST', ADD_PATH)[0]).wishIds).toEqual([idOf(3)]);
  });

  // F14 T050 (specs/009-updates-feed/spec.md FR-044; contracts/api.md, «Страницы web»).
  it.each(['ru', 'en'] as const)(
    'F14 T050 FR-044: 429 на L-7 — errors.rateLimited в role="alert", список и отметки на месте, перехода нет; повтор отправляет тот же выбор (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      let limited = true;
      const { fetchMock } = renderAdd({ '': POOL }, () =>
        limited ? errorResponse(429, 'RATE_LIMITED') : new Response(null, { status: 204 }),
      );
      await screen.findByText('Наушники');
      fireEvent.click(checkboxOf('Наушники'));
      const submit = screen.getByRole<HTMLButtonElement>('button', {
        name: text(language, 'wishlists.add.submit'),
      });
      fireEvent.click(submit);

      await findAlert(text(language, 'errors.rateLimited'));
      expect(checkboxOf('Наушники').checked).toBe(true);
      expect(checkboxOf('Кружка').checked).toBe(false);
      expect(checkboxOf('Кружка').disabled).toBe(false);
      expect(screen.getAllByRole('checkbox')).toHaveLength(POOL.wishes.length);
      expect(screen.queryByText(WISHLIST_PAGE)).toBeNull();
      expect(requestsTo(fetchMock, 'POST', ADD_PATH)).toHaveLength(1);

      limited = false;
      await waitFor(() => {
        expect(unavailable(submit)).toBe(false);
      });
      fireEvent.click(submit);
      expect(await screen.findByText(WISHLIST_PAGE)).toBeDefined();
      expect(jsonBody(requestsTo(fetchMock, 'POST', ADD_PATH)[1])).toEqual({ wishIds: [idOf(1)] });
    },
  );

  it.each(['ru', 'en'] as const)(
    'F4 T032 «Страницы web»: выбрано 50 — остальные флажки неактивны, сообщение wishlists.add.selectionLimit, в L-7 ≤ 50 wishIds (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderAdd({ '': PAGE_1, [CURSOR]: PAGE_2 });
      await screen.findByText(MANY_TITLES[0]!);
      expect(screen.queryByText(text(language, 'wishlists.add.selectionLimit'))).toBeNull();

      // «Показать ещё» — тот же текст, что у пула F2.
      fireEvent.click(
        await screen.findByRole('button', { name: text(language, 'wishes.pool.loadMore') }),
      );
      await screen.findByText(MANY_TITLES[SELECTION_LIMIT]!);

      for (const title of MANY_TITLES.slice(0, SELECTION_LIMIT)) {
        fireEvent.click(checkboxOf(title));
      }

      expect(await screen.findByText(text(language, 'wishlists.add.selectionLimit'))).toBeDefined();
      for (const title of MANY_TITLES.slice(SELECTION_LIMIT)) {
        const rest = checkboxOf(title);
        expect(rest.disabled, title).toBe(true);
        expect(rest.checked, title).toBe(false);
      }
      // Попытка отметить неактивный флажок выбор не меняет.
      fireEvent.click(checkboxOf(MANY_TITLES[SELECTION_LIMIT]!));

      fireEvent.click(
        await screen.findByRole('button', { name: text(language, 'wishlists.add.submit') }),
      );
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'POST', ADD_PATH)).toHaveLength(1);
      });
      const wishIds = jsonBody(requestsTo(fetchMock, 'POST', ADD_PATH)[0]).wishIds as string[];
      expect(wishIds.length).toBeLessThanOrEqual(SELECTION_LIMIT);
      expect([...wishIds].sort()).toEqual(PAGE_1.wishes.map((wish) => wish.id).sort());
    },
  );

  it('F4 T032 «Страницы web»: снятие отметки при 50 выбранных снова делает флажки активными', async () => {
    renderAdd({ '': PAGE_1, [CURSOR]: PAGE_2 });
    await screen.findByText(MANY_TITLES[0]!);
    fireEvent.click(
      await screen.findByRole('button', { name: text('ru', 'wishes.pool.loadMore') }),
    );
    await screen.findByText(MANY_TITLES[SELECTION_LIMIT]!);
    for (const title of MANY_TITLES.slice(0, SELECTION_LIMIT)) {
      fireEvent.click(checkboxOf(title));
    }
    expect(checkboxOf(MANY_TITLES[SELECTION_LIMIT]!).disabled).toBe(true);

    fireEvent.click(checkboxOf(MANY_TITLES[0]!));

    await waitFor(() => {
      expect(checkboxOf(MANY_TITLES[SELECTION_LIMIT]!).disabled).toBe(false);
    });
    expect(screen.queryByText(text('ru', 'wishlists.add.selectionLimit'))).toBeNull();
  });

  // --- F4 T072 · User Story 6, «Показать ещё» в пуле для выбора (L-9 с `cursor`; FR-019, FR-020;
  // R-5, R-15; contracts/api.md, «Страницы web»: склейка страниц без повторов, лимит 50 отметок
  // по всем загруженным страницам) ---

  describe('F4 T072 «Показать ещё»', () => {
    // Названия желаний по порядку флажков: подпись флажка — название.
    function checkboxTitles(): (string | undefined)[] {
      return screen
        .getAllByRole('checkbox')
        .map((box) => (box as HTMLInputElement).labels?.[0]?.textContent.trim());
    }

    function loadMore(language: 'ru' | 'en' = 'ru') {
      return screen.findByRole<HTMLButtonElement>('button', {
        name: text(language, 'wishlists.view.loadMore'),
      });
    }

    it.each(['ru', 'en'] as const)(
      'F4 T072 R-15: при nextCursor есть кнопка wishlists.view.loadMore; нажатие запрашивает страницу с cursor и добавляет желания под загруженными; при nextCursor: null кнопки нет (%s)',
      async (language) => {
        await i18n.changeLanguage(language);
        const { fetchMock } = renderAdd({ '': PAGE_1, [CURSOR]: PAGE_2 });
        await screen.findByText(MANY_TITLES[0]!);

        fireEvent.click(await loadMore(language));

        await screen.findByText(MANY_TITLES[SELECTION_LIMIT]!);
        expect(checkboxTitles()).toEqual(MANY_TITLES);
        const requests = requestsTo(fetchMock, 'GET', POOL_PATH);
        expect(requests).toHaveLength(2);
        expect(requests[1]?.url.searchParams.get('cursor')).toBe(CURSOR);
        expect(
          screen.queryByRole('button', { name: text(language, 'wishlists.view.loadMore') }),
        ).toBeNull();
      },
    );

    it('F4 T072 R-15: при nextCursor: null кнопки wishlists.view.loadMore нет', async () => {
      const { fetchMock } = renderAdd({ '': POOL });
      await screen.findByText('Наушники');

      expect(
        screen.queryByRole('button', { name: text('ru', 'wishlists.view.loadMore') }),
      ).toBeNull();
      expect(requestsTo(fetchMock, 'GET', POOL_PATH)).toHaveLength(1);
    });

    it('F4 T072 R-15: во время загрузки следующей страницы кнопка недоступна; повторное нажатие запроса не шлёт', async () => {
      const next = deferredResponse();
      const { fetchMock } = renderAdd({ '': PAGE_1, [CURSOR]: () => next.promise });
      await screen.findByText(MANY_TITLES[0]!);
      const button = await loadMore();

      fireEvent.click(button);

      await waitFor(() => {
        expect(unavailable(button)).toBe(true);
      });
      fireEvent.click(button);
      expect(requestsTo(fetchMock, 'GET', POOL_PATH)).toHaveLength(2);

      next.resolve(jsonResponse(200, PAGE_2));
      await screen.findByText(MANY_TITLES[SELECTION_LIMIT]!);
      expect(requestsTo(fetchMock, 'GET', POOL_PATH)).toHaveLength(2);
    });

    it('F4 T072 FR-020: отмеченные флажки сохраняются после загрузки следующей страницы; в L-7 — отметки обеих страниц', async () => {
      const { fetchMock } = renderAdd({ '': PAGE_1, [CURSOR]: PAGE_2 });
      await screen.findByText(MANY_TITLES[0]!);
      fireEvent.click(checkboxOf(MANY_TITLES[0]!));
      fireEvent.click(checkboxOf(MANY_TITLES[1]!));

      fireEvent.click(await loadMore());
      await screen.findByText(MANY_TITLES[SELECTION_LIMIT]!);

      expect(checkboxOf(MANY_TITLES[0]!).checked).toBe(true);
      expect(checkboxOf(MANY_TITLES[1]!).checked).toBe(true);
      expect(checkboxOf(MANY_TITLES[2]!).checked).toBe(false);
      fireEvent.click(checkboxOf(MANY_TITLES[SELECTION_LIMIT]!));
      fireEvent.click(await findSubmit());

      await waitFor(() => {
        expect(requestsTo(fetchMock, 'POST', ADD_PATH)).toHaveLength(1);
      });
      const wishIds = jsonBody(requestsTo(fetchMock, 'POST', ADD_PATH)[0]).wishIds as string[];
      expect([...wishIds].sort()).toEqual(
        [PAGE_1.wishes[0]!.id, PAGE_1.wishes[1]!.id, PAGE_2.wishes[0]!.id].sort(),
      );
    });

    it('F4 T072 FR-019, R-5: желание, пришедшее повторно со следующей страницей, показано один раз — на последнем месте; отметка сохраняется', async () => {
      const first = wishlistPoolResponseSchema.parse({
        wishes: [poolWish(1, 'Наушники', false), poolWish(3, 'Кружка', false)],
        nextCursor: CURSOR,
      });
      const second = wishlistPoolResponseSchema.parse({
        wishes: [poolWish(4, 'Плед', false), poolWish(1, 'Наушники', false)],
        nextCursor: null,
      });
      renderAdd({ '': first, [CURSOR]: second });
      await screen.findByText('Наушники');
      fireEvent.click(checkboxOf('Наушники'));

      fireEvent.click(await loadMore());
      await screen.findByText('Плед');

      expect(checkboxTitles()).toEqual(['Кружка', 'Плед', 'Наушники']);
      expect(screen.getAllByText('Наушники')).toHaveLength(1);
      expect(checkboxOf('Наушники').checked).toBe(true);
    });

    it('F4 T072 «Страницы web»: лимит 50 отметок — по всем загруженным страницам (30 на первой + 20 на второй)', async () => {
      const titles = Array.from({ length: 80 }, (_, index) => `Подарок ${index + 1}`);
      const first = wishlistPoolResponseSchema.parse({
        wishes: titles.slice(0, 50).map((title, index) => poolWish(index + 200, title, false)),
        nextCursor: CURSOR,
      });
      const second = wishlistPoolResponseSchema.parse({
        wishes: titles.slice(50).map((title, index) => poolWish(index + 250, title, false)),
        nextCursor: null,
      });
      const { fetchMock } = renderAdd({ '': first, [CURSOR]: second });
      await screen.findByText(titles[0]!);
      for (const title of titles.slice(0, 30)) fireEvent.click(checkboxOf(title));

      fireEvent.click(await loadMore());
      await screen.findByText(titles[50]!);
      expect(screen.queryByText(text('ru', 'wishlists.add.selectionLimit'))).toBeNull();
      for (const title of titles.slice(50, 70)) fireEvent.click(checkboxOf(title));

      expect(await screen.findByText(text('ru', 'wishlists.add.selectionLimit'))).toBeDefined();
      for (const title of [...titles.slice(30, 50), ...titles.slice(70)]) {
        const rest = checkboxOf(title);
        expect(rest.disabled, title).toBe(true);
        expect(rest.checked, title).toBe(false);
      }
      fireEvent.click(checkboxOf(titles[79]!));
      fireEvent.click(await findSubmit());

      await waitFor(() => {
        expect(requestsTo(fetchMock, 'POST', ADD_PATH)).toHaveLength(1);
      });
      const wishIds = jsonBody(requestsTo(fetchMock, 'POST', ADD_PATH)[0]).wishIds as string[];
      expect(wishIds).toHaveLength(SELECTION_LIMIT);
      expect([...wishIds].sort()).toEqual(
        [...first.wishes.slice(0, 30), ...second.wishes.slice(0, 20)].map((wish) => wish.id).sort(),
      );
    });
  });
});

// F3 T095 · User Story 3, сценарий 6: страница выбора желаний для вишлиста — без картинки и
// магазина (specs/004-link-parsing/spec.md FR-049; research.md R-29; contracts/api.md,
// «Страницы web»: `WishlistAddPage` без изменений — флажок и название). L-9 отдаёт поля F3, страница
// их не показывает.
describe('WishlistAddPage F3 T095: без картинки и магазина (FR-049)', () => {
  const F3_IMAGE_SRC = 'https://img.shop.test/wishlist-add-a.jpg';
  const F3_STORE = 'Магазин выбора';
  const F3_POOL: WishlistPoolResponse = wishlistPoolResponseSchema.parse({
    wishes: [
      {
        ...poolWish(91, 'Кофемолка', false),
        url: 'https://www.shop.test/item/a',
        imageUrl: F3_IMAGE_SRC,
        store: F3_STORE,
        parseStatus: 'success',
      },
      {
        ...poolWish(92, 'Плед', true),
        url: 'https://shop.test/item/b',
        imageUrl: F3_IMAGE_SRC,
        store: F3_STORE,
        parseStatus: 'success',
      },
      poolWish(93, 'Желание до F3', false),
    ],
    nextCursor: null,
  });

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F3 T095 FR-049, R-29: ответ L-9 с imageUrl и store — на странице нет <img>, заглушки и текста магазина; флажки на месте', async () => {
    renderAdd({ '': F3_POOL });
    await screen.findByText('Кофемолка');

    for (const wish of F3_POOL.wishes) {
      expect(checkboxOf(wish.title).type).toBe('checkbox');
    }
    expect(document.querySelectorAll('img')).toHaveLength(0);
    expect(document.querySelectorAll('.wish-image-placeholder')).toHaveLength(0);
    expect(
      Array.from(document.querySelectorAll<HTMLElement>('[aria-hidden="true"]')).filter(
        (element) => element.style.width !== '' && element.style.height !== '',
      ),
    ).toHaveLength(0);
    expect(screen.queryByText(F3_STORE)).toBeNull();
    expect(document.body.textContent).not.toContain(F3_STORE);
    expect(document.body.innerHTML).not.toContain(F3_IMAGE_SRC);
  });
});

// F8 T041 · пул для выбора в вишлисте выбранного профиля (specs/007-child-profiles/research.md,
// R-11; contracts/api.md, «Страницы web»; spec.md FR-013, FR-041; US4 сценарий 1). Под
// `/profiles/:profileId` (`ProfileRoute`) L-3, L-9, L-7 несут `X-Profile-Id`; после L-7 и по
// ссылке «К вишлисту» — вишлист того же профиля. Данные вымышленные (C14).
describe('F8 T041 WishlistAddPage: выбранный профиль', () => {
  const CHILD_BASE = `/profiles/${CHILD.id}`;

  function ProfileRoutes() {
    return (
      <>
        <Routes>
          <Route path="/wishlists/:wishlistId/add" element={<WishlistAddPage />} />
          <Route path="/wishlists/:wishlistId" element={<p>{WISHLIST_PAGE}</p>} />
          <Route path="/profiles/:profileId" element={<ProfileRoute />}>
            <Route path="wishlists/:wishlistId/add" element={<WishlistAddPage />} />
            <Route path="wishlists/:wishlistId" element={<p>{WISHLIST_PAGE}</p>} />
          </Route>
        </Routes>
        <LocationProbe />
      </>
    );
  }

  function renderProfileAdd(route: string) {
    return renderWithProviders(<ProfileRoutes />, {
      route,
      me: MANAGER,
      handlers: {
        [CHILDREN_ROUTE]: childrenHandler(CHILD),
        [`GET /api/wishlists/${WISHLIST_ID}`]: () => jsonResponse(200, WISHLIST),
        [`GET ${POOL_PATH}`]: () => jsonResponse(200, POOL),
        [`POST ${ADD_PATH}`]: () => new Response(null, { status: 204 }),
      },
    });
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T041 FR-013, R-11: пул ребёнка для выбора — L-3 и L-9 с X-Profile-Id ребёнка', async () => {
    const { fetchMock } = renderProfileAdd(`${CHILD_BASE}/wishlists/${WISHLIST_ID}/add`);

    await screen.findByRole('checkbox', { name: /^Наушники/ });
    expect(requestsTo(fetchMock, 'GET', POOL_PATH).length).toBeGreaterThan(0);
    expectProfileHeader(fetchMock, CHILD.id);
  });

  it('F8 T041 FR-013, FR-041, US4-1, R-11: добавление — L-7 с X-Profile-Id; переход на /profiles/<ребёнок>/wishlists/:id; инвалидированы вишлисты ребёнка, свои — нет', async () => {
    const { fetchMock, queryClient } = renderProfileAdd(
      `${CHILD_BASE}/wishlists/${WISHLIST_ID}/add`,
    );
    queryClient.setQueryData(wishlistsQueryKey(CHILD.id), { wishlists: [WISHLIST] });
    queryClient.setQueryData(wishlistsQueryKey(undefined), { wishlists: [WISHLIST] });
    await screen.findByRole('checkbox', { name: /^Наушники/ });

    fireEvent.click(checkboxOf('Наушники'));
    fireEvent.click(checkboxOf('Кружка'));
    fireEvent.click(await findSubmit());

    expect(await screen.findByText(WISHLIST_PAGE)).toBeDefined();
    expect(currentPath()).toBe(`${CHILD_BASE}/wishlists/${WISHLIST_ID}`);
    const adds = requestsTo(fetchMock, 'POST', ADD_PATH);
    expect(adds).toHaveLength(1);
    expect(profileHeaderOf(adds[0])).toBe(CHILD.id);
    expect(jsonBody(adds[0])).toEqual({ wishIds: [idOf(1), idOf(3)] });
    expect(queryClient.getQueryState(wishlistsQueryKey(CHILD.id))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(wishlistsQueryKey(undefined))?.isInvalidated).toBe(false);
  });

  it('F8 T041 FR-041: «К вишлисту» на странице ребёнка — ссылка с префиксом /profiles/<ребёнок>', async () => {
    renderProfileAdd(`${CHILD_BASE}/wishlists/${WISHLIST_ID}/add`);

    const back = await screen.findByRole('link', {
      name: text('ru', 'wishlists.add.backToWishlist'),
    });
    expect(back.getAttribute('href')).toBe(`${CHILD_BASE}/wishlists/${WISHLIST_ID}`);
  });

  it('F8 T041 FR-011: своя страница — без X-Profile-Id, переход на /wishlists/:id', async () => {
    const { fetchMock } = renderProfileAdd(`/wishlists/${WISHLIST_ID}/add`);
    await screen.findByRole('checkbox', { name: /^Наушники/ });

    fireEvent.click(checkboxOf('Наушники'));
    fireEvent.click(await findSubmit());

    expect(await screen.findByText(WISHLIST_PAGE)).toBeDefined();
    expect(currentPath()).toBe(`/wishlists/${WISHLIST_ID}`);
    expectProfileHeader(fetchMock, null);
  });
});

// F9 T029, T030 · архивный вишлист и подаренное в выборе (specs/011-gift-history/spec.md US1.6,
// US2.7, FR-020, FR-028, FR-047; contracts/api.md, L-7, «Страницы web»; research.md, R-14).
// Реализуют T031, T032. Данные вымышленные (C14).
describe('F9 WishlistAddPage: архив и «Подарено»', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  const LANGUAGES = ['ru', 'en'] as const;
  const ARCHIVED = archivedWishlist(WISHLIST_ID);

  function renderPage(
    wishlist: () => Wishlist,
    pool: () => WishlistPoolResponse = () => POOL,
    add?: FetchHandler,
  ) {
    return renderWithProviders(<TestRoutes />, {
      route: `/wishlists/${WISHLIST_ID}/add`,
      handlers: {
        [`GET /api/wishlists/${WISHLIST_ID}`]: () => jsonResponse(200, wishlist()),
        [`GET ${POOL_PATH}`]: () => jsonResponse(200, pool()),
        ...(add ? { [`POST ${ADD_PATH}`]: add } : {}),
      },
    });
  }

  // Вместо формы — сообщение и ссылка на вишлист.
  function expectArchivedInsteadOfForm(language: 'ru' | 'en'): void {
    expect(screen.getAllByText(text(language, 'errors.wishlistArchived'))).toHaveLength(1);
    expect(screen.queryAllByRole('checkbox')).toEqual([]);
    expect(
      screen.queryByRole('button', { name: text(language, 'wishlists.add.submit') }),
    ).toBeNull();
    expect(
      screen.getAllByRole('link').map((link) => link.getAttribute('href')),
      'ссылка на вишлист',
    ).toContain(`/wishlists/${WISHLIST_ID}`);
  }

  it.each(LANGUAGES)(
    'F9 T029 US1.6, FR-028: архивный вишлист — errors.wishlistArchived и ссылка на вишлист вместо выбора (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderPage(() => ARCHIVED);

      expect(await screen.findByText(text(language, 'errors.wishlistArchived'))).toBeDefined();
      await settle();
      expectArchivedInsteadOfForm(language);
    },
  );

  it('F9 T029 US1.6, FR-028, R-14: 409 WISHLIST_ARCHIVED на L-7 — сообщение в role="alert", вишлист перечитан, выбора больше нет', async () => {
    let archived = false;
    const { fetchMock } = renderPage(
      () => (archived ? ARCHIVED : WISHLIST),
      undefined,
      () => {
        archived = true;
        return errorResponse(409, 'WISHLIST_ARCHIVED');
      },
    );
    await screen.findByText('Наушники');
    fireEvent.click(checkboxOf('Наушники'));
    fireEvent.click(await findSubmit());

    await findAlert(text('ru', 'errors.wishlistArchived'));
    await waitFor(() => {
      expect(screen.queryAllByRole('checkbox')).toEqual([]);
    });
    await settle();
    expectArchivedInsteadOfForm('ru');
    await findAlert(text('ru', 'errors.wishlistArchived'));
    expect(screen.queryByText(WISHLIST_PAGE)).toBeNull();
    expect(requestsTo(fetchMock, 'POST', ADD_PATH)).toHaveLength(1);
  });

  // Тексты элементов, на которые ссылается `aria-describedby` флажка.
  function descriptionOf(box: HTMLInputElement): string {
    return (box.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent.trim() ?? '')
      .join(' ');
  }

  const GIFTED_POOL: WishlistPoolResponse = wishlistPoolResponseSchema.parse({
    wishes: [
      poolWish(1, 'Наушники', false),
      { ...poolWish(2, 'Книга', true), gifted: true },
      { ...poolWish(3, 'Кружка', false), gifted: true },
    ],
    nextCursor: null,
  });

  it.each(LANGUAGES)(
    'F9 T030 US2.7, FR-020, FR-047: у подаренного флажок недоступен и не отмечен, рядом «Подарено», связь aria-describedby; у остальных — как прежде (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderPage(
        () => WISHLIST,
        () => GIFTED_POOL,
      );
      await screen.findByText('Кружка');
      const gifted = text(language, 'history.gifted');

      for (const title of ['Кружка', 'Книга']) {
        const box = checkboxOf(title);
        expect(box.disabled, title).toBe(true);
        expect(box.checked, title).toBe(false);
        expect(within(box.closest('li')!).getByText(gifted), title).toBeDefined();
        expect(descriptionOf(box), title).toContain(gifted);
      }
      // Подаренное в составе сохраняет отметку «уже в вишлисте».
      const inWishlist = text(language, 'wishlists.add.inWishlist');
      expect(within(checkboxOf('Книга').closest('li')!).getByText(inWishlist)).toBeDefined();
      expect(within(checkboxOf('Кружка').closest('li')!).queryByText(inWishlist)).toBeNull();

      const free = checkboxOf('Наушники');
      expect(free.disabled).toBe(false);
      expect(free.closest('li')?.textContent).not.toContain(gifted);
      expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    },
  );

  it.each(LANGUAGES)(
    'F9 T030 US2.7, FR-020: 409 WISH_GIFTED — errors.wishGifted в role="alert", перехода нет, отметки на месте; после обновления пула подаренное недоступно и в следующий L-7 не попадает (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      let gifted = false;
      const { fetchMock, queryClient } = renderPage(
        () => WISHLIST,
        () => (gifted ? GIFTED_POOL : POOL),
        () => {
          if (gifted) return new Response(null, { status: 204 });
          gifted = true;
          return errorResponse(409, 'WISH_GIFTED');
        },
      );
      await screen.findByText('Наушники');
      fireEvent.click(checkboxOf('Наушники'));
      fireEvent.click(checkboxOf('Кружка'));
      const submit = await screen.findByRole('button', {
        name: text(language, 'wishlists.add.submit'),
      });
      fireEvent.click(submit);

      await findAlert(text(language, 'errors.wishGifted'));
      expect(screen.queryByText(WISHLIST_PAGE)).toBeNull();
      expect(checkboxOf('Наушники').checked).toBe(true);

      await act(() =>
        queryClient.invalidateQueries({ queryKey: wishlistPoolQueryKey(undefined, WISHLIST_ID) }),
      );
      await waitFor(() => {
        expect(checkboxOf('Кружка').disabled).toBe(true);
      });
      expect(checkboxOf('Кружка').checked).toBe(false);

      fireEvent.click(submit);
      expect(await screen.findByText(WISHLIST_PAGE)).toBeDefined();
      expect(
        requestsTo(fetchMock, 'POST', ADD_PATH).map((request) => jsonBody(request).wishIds),
      ).toEqual([[idOf(1), idOf(3)], [idOf(1)]]);
    },
  );
});
