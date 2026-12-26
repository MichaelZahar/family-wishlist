import {
  wishlistsResponseSchema,
  wishSchema,
  type Wish,
  type WishlistsResponse,
} from '@family-wishlist/shared';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { wishesQueryKey, wishlistsQueryKey, wishQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import {
  allRequests,
  expectNoBody,
  findAlert,
  findButton,
  findDialog,
  queryDialog,
  requestsTo,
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
  expectNoProfileLabel,
  expectProfileHeader,
  findProfileLabel,
  MANAGER,
  profileHeaderOf,
} from '../test/profiles';
import { WishPage } from './WishPage';

// T032 · User Story 2, W-3 `GET /api/wishes/:wishId` (FR-015, FR-029, FR-030; contracts/api.md,
// «Страницы web»). Действие «Изменить» — T037 (US3), удаление — T042 (US4, FR-022).
// F4 T048: блок «Вишлисты» — L-1 и L-10 (R-14); после W-5 инвалидируется `['wishlists']` (R-19).
// Данные вымышленные (C14).

const POOL_PAGE = 'страница пула';
const EDIT_PAGE = 'страница изменения желания';

const CONCRETE_ID = '00000000-0000-4000-8000-000000000201';
const ABSTRACT_ID = '00000000-0000-4000-8000-000000000202';
// Желание другого профиля или семьи, удалённое или несуществующее: API отвечает одинаково (FR-029).
const FOREIGN_ID = '00000000-0000-4000-8000-000000000203';
const CONCRETE_URL = 'https://Example.test/A%20b/?q=1#x';

const CONCRETE: Wish = wishSchema.parse({
  id: CONCRETE_ID,
  title: 'Наушники',
  description: 'Закрытые, с проводом',
  url: CONCRETE_URL,
  price: '1500.50',
  currency: 'AED',
  imageUrl: null,
  store: null,
  parseStatus: 'not_parsed',
  createdAt: '2026-12-05T10:00:00.000Z',
  gifted: false,
});

const ABSTRACT: Wish = wishSchema.parse({
  id: ABSTRACT_ID,
  title: 'Что-нибудь к чаю',
  description: null,
  url: null,
  price: null,
  currency: null,
  imageUrl: null,
  store: null,
  parseStatus: 'not_parsed',
  createdAt: '2026-12-05T10:00:01.000Z',
  gifted: false,
});

// F4 T048: блок «Вишлисты» читает L-1 и L-10 (R-14).
const WISHLIST_ID = '00000000-0000-4000-8000-000000000211';
const WISHLISTS: WishlistsResponse = wishlistsResponseSchema.parse({
  wishlists: [
    {
      id: WISHLIST_ID,
      title: 'На день рождения',
      event: null,
      createdAt: '2026-12-05T10:00:00.000Z',
      isOpen: false,
      archivesOn: null,
      archive: null,
    },
  ],
});

function wishlistHandlers(wishId: string, wishlistIds: string[] = []) {
  return {
    'GET /api/wishlists': () => jsonResponse(200, WISHLISTS),
    [`GET /api/wishes/${wishId}/wishlists`]: () => jsonResponse(200, { wishlistIds }),
  };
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

function TestRoutes() {
  return (
    <Routes>
      <Route path="/wishes" element={<p>{POOL_PAGE}</p>} />
      <Route path="/wishes/:wishId" element={<WishPage />} />
      <Route path="/wishes/:wishId/edit" element={<p>{EDIT_PAGE}</p>} />
    </Routes>
  );
}

function renderWish(wishId: string, respond: () => Response) {
  return renderWithProviders(<TestRoutes />, {
    route: `/wishes/${wishId}`,
    handlers: { [`GET /api/wishes/${wishId}`]: respond, ...wishlistHandlers(wishId) },
  });
}

// Загруженный ранее пул: после W-5 он устарел (R-15).
const CACHED_POOL = { pages: [{ wishes: [CONCRETE], nextCursor: null }], pageParams: [undefined] };

function renderWithDelete(remove: FetchHandler) {
  const result = renderWithProviders(<TestRoutes />, {
    route: `/wishes/${CONCRETE_ID}`,
    handlers: {
      [`GET /api/wishes/${CONCRETE_ID}`]: () => jsonResponse(200, CONCRETE),
      [`DELETE /api/wishes/${CONCRETE_ID}`]: remove,
      ...wishlistHandlers(CONCRETE_ID, [WISHLIST_ID]),
    },
  });
  result.queryClient.setQueryData(wishesQueryKey(undefined), CACHED_POOL);
  return result;
}

function noContent(): Response {
  return new Response(null, { status: 204 });
}

async function openDeleteDialog(): Promise<{ trigger: HTMLButtonElement; dialog: HTMLElement }> {
  await findWishTitle(CONCRETE.title);
  const trigger = await findButton(text('ru', 'wishes.view.delete'));
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = await findDialog(text('ru', 'wishes.delete.confirmTitle'));
  return { trigger, dialog };
}

function visible(value: string | null | undefined): string {
  return (value ?? '').replace(/[\u00A0\u202F]/g, ' ');
}

// Ожидаемый вывод `Price` (R-7) для языка ru.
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

async function findWishTitle(title: string): Promise<HTMLElement> {
  return screen.findByRole('heading', { level: 1, name: title });
}

// Отказ без данных желания: ни заголовка желания, ни внешней ссылки, ни цены.
function expectNoWishData(): void {
  for (const wish of [CONCRETE, ABSTRACT]) {
    expect(document.body.textContent).not.toContain(wish.title);
  }
  expect(document.body.textContent).not.toContain(CONCRETE.description ?? '');
  expect(document.querySelectorAll('a[target="_blank"]')).toHaveLength(0);
  expect(visible(document.body.textContent)).not.toContain(formattedPrice('1500.50', 'AED'));
}

describe('WishPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  // F4 T048: кроме W-3 страница запрашивает L-1 и L-10 блока «Вишлисты» (R-14), по одному разу.
  // F8 R-11: метка профиля читает E-2 `GET /api/me` (управляет ли вошедший детьми) — он в списке явно.
  it('T032, FR-015, W-3, F4 T048 R-14, F8 R-11: запрос — GET /api/wishes/:wishId с wishId из пути, один; кроме него — только L-1, L-10 и E-2', async () => {
    const { fetchMock } = renderWish(CONCRETE_ID, () => jsonResponse(200, CONCRETE));

    await findWishTitle(CONCRETE.title);
    await waitFor(() => {
      expect(
        allRequests(fetchMock)
          .map((request) => `${request.method} ${request.url.pathname}`)
          .sort(),
      ).toEqual(
        [
          `GET /api/wishes/${CONCRETE_ID}`,
          'GET /api/wishlists',
          `GET /api/wishes/${CONCRETE_ID}/wishlists`,
          'GET /api/me',
        ].sort(),
      );
    });
  });

  it('T032, FR-015, R-15: ответ W-3 лежит в кэше под ключом wishQueryKey(wishId)', async () => {
    const { queryClient } = renderWish(CONCRETE_ID, () => jsonResponse(200, CONCRETE));

    await findWishTitle(CONCRETE.title);
    expect(queryClient.getQueryData(wishQueryKey(undefined, CONCRETE_ID))).toEqual(CONCRETE);
  });

  it('T032, FR-015: показаны название (заголовок h1) и описание', async () => {
    renderWish(CONCRETE_ID, () => jsonResponse(200, CONCRETE));

    await findWishTitle(CONCRETE.title);
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByText(CONCRETE.description ?? '')).toBeDefined();
  });

  it('T032, FR-015, R-7: цена показана компонентом Price в валюте желания по локали', async () => {
    renderWish(CONCRETE_ID, () => jsonResponse(200, CONCRETE));

    await findWishTitle(CONCRETE.title);
    expect(visible(document.body.textContent)).toContain(formattedPrice('1500.50', 'AED'));
  });

  it('T032, FR-015, R-8: ссылка — <a target="_blank" rel="noopener noreferrer"> с href без изменений', async () => {
    renderWish(CONCRETE_ID, () => jsonResponse(200, CONCRETE));

    await findWishTitle(CONCRETE.title);
    const anchors = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[target="_blank"]'));
    expect(anchors).toHaveLength(1);
    expect(anchors[0]?.getAttribute('href')).toBe(CONCRETE_URL);
    expect(anchors[0]?.getAttribute('rel')?.split(/\s+/).sort()).toEqual([
      'noopener',
      'noreferrer',
    ]);
  });

  it('T032, FR-015: абстрактное желание без описания, ссылки и цены — только название', async () => {
    renderWish(ABSTRACT_ID, () => jsonResponse(200, ABSTRACT));

    await findWishTitle(ABSTRACT.title);
    expect(document.querySelectorAll('a[target="_blank"]')).toHaveLength(0);
    expect(document.body.textContent).not.toContain('AED');
    expect(document.body.textContent).not.toContain('null');
  });

  it('T032, AC-7, AC-8, FR-029: 404 — текст errors.notFound и ссылка wishes.view.backToPool на /wishes, данных желания нет', async () => {
    renderWish(FOREIGN_ID, () => errorResponse(404, 'NOT_FOUND'));

    await findAlert(text('ru', 'errors.notFound'));
    const back = screen.getByRole('link', { name: text('ru', 'wishes.view.backToPool') });
    expect(back.getAttribute('href')).toBe('/wishes');
    expectNoWishData();

    fireEvent.click(back);
    expect(await screen.findByText(POOL_PAGE)).toBeDefined();
  });

  it('T032, FR-029: wishId не в формате UUID — запрос уходит как есть, 404 даёт тот же отказ', async () => {
    const { fetchMock } = renderWish('not-a-uuid', () => errorResponse(404, 'NOT_FOUND'));

    await findAlert(text('ru', 'errors.notFound'));
    expect(requestsTo(fetchMock, 'GET', '/api/wishes/not-a-uuid')).toHaveLength(1);
    expect(screen.getByRole('link', { name: text('ru', 'wishes.view.backToPool') })).toBeDefined();
    expectNoWishData();
  });

  it('T032, FR-030: 401 на W-3 — текст errors.unauthenticated, данных желания нет', async () => {
    renderWish(CONCRETE_ID, () => errorResponse(401, 'UNAUTHENTICATED'));

    await findAlert(text('ru', 'errors.unauthenticated'));
    expectNoWishData();
  });

  it('T037, SC-002, FR-015: действие wishes.view.edit — ссылка на /wishes/:wishId/edit, переход на страницу изменения', async () => {
    renderWish(CONCRETE_ID, () => jsonResponse(200, CONCRETE));
    await findWishTitle(CONCRETE.title);

    const edit = screen.getByRole('link', { name: text('ru', 'wishes.view.edit') });
    expect(edit.getAttribute('href')).toBe(`/wishes/${CONCRETE_ID}/edit`);
    fireEvent.click(edit);
    expect(await screen.findByText(EDIT_PAGE)).toBeDefined();
  });

  it('T042, FR-022, ✅ Q-27: «Удалить» открывает ConfirmDialog с заголовком wishes.delete.confirmTitle и текстом wishes.delete.confirmText; запроса DELETE нет', async () => {
    const { fetchMock } = renderWithDelete(noContent);
    const { dialog } = await openDeleteDialog();

    expect(within(dialog).getByText(text('ru', 'wishes.delete.confirmText'))).toBeDefined();
    expect(
      within(dialog).getByRole('button', { name: text('ru', 'wishes.delete.confirm') }),
    ).toBeDefined();
    expect(
      within(dialog).getByRole('button', { name: text('ru', 'wishes.delete.cancel') }),
    ).toBeDefined();
    expect(writeRequests(fetchMock)).toEqual([]);
  });

  it('T042, FR-022, SC-011: «Отмена» закрывает диалог без DELETE, фокус возвращается на «Удалить»', async () => {
    const { fetchMock, queryClient } = renderWithDelete(noContent);
    const { trigger, dialog } = await openDeleteDialog();

    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', 'wishes.delete.cancel') }),
    );

    await waitFor(() => {
      expect(queryDialog()).toBeNull();
    });
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE')).toHaveLength(0);
    expect(writeRequests(fetchMock)).toEqual([]);
    expect(document.activeElement).toBe(trigger);
    expect(screen.getByRole('heading', { level: 1, name: CONCRETE.title })).toBeDefined();
    expect(queryClient.getQueryState(wishesQueryKey(undefined))?.isInvalidated).toBe(false);
  });

  it("T042, AC-5, FR-023, R-15: подтверждение отправляет DELETE без тела, инвалидирует ['wishes'] и ведёт на /wishes", async () => {
    const { fetchMock, queryClient } = renderWithDelete(noContent);
    const { dialog } = await openDeleteDialog();
    expect(queryClient.getQueryState(wishesQueryKey(undefined))?.isInvalidated).toBe(false);

    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', 'wishes.delete.confirm') }),
    );

    expect(await screen.findByText(POOL_PAGE)).toBeDefined();
    const deletes = requestsTo(fetchMock, 'DELETE', `/api/wishes/${CONCRETE_ID}`);
    expect(deletes).toHaveLength(1);
    expectNoBody(deletes[0]);
    expect(writeRequests(fetchMock)).toEqual([`DELETE /api/wishes/${CONCRETE_ID}`]);
    expect(queryClient.getQueryState(wishesQueryKey(undefined))?.isInvalidated).toBe(true);
  });

  it('T042, FR-024: 404 при удалении — текст errors.notFound, перехода на /wishes нет', async () => {
    const { fetchMock } = renderWithDelete(() => errorResponse(404, 'NOT_FOUND'));
    const { dialog } = await openDeleteDialog();

    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', 'wishes.delete.confirm') }),
    );

    await findAlert(text('ru', 'errors.notFound'));
    expect(requestsTo(fetchMock, 'DELETE', `/api/wishes/${CONCRETE_ID}`)).toHaveLength(1);
    expect(screen.queryByText(POOL_PAGE)).toBeNull();
  });

  // F14 T050 (specs/009-updates-feed/spec.md FR-044; contracts/api.md, «Страницы web»).
  it.each(['ru', 'en'] as const)(
    'F14 T050 FR-044: 429 на W-5 — errors.rateLimited в role="alert", желание и действия на месте, перехода нет (%s)',
    async (language) => {
      const { fetchMock, queryClient } = renderWithDelete(() => errorResponse(429, 'RATE_LIMITED'));
      const { dialog } = await openDeleteDialog();
      await act(() => i18n.changeLanguage(language));

      fireEvent.click(
        within(dialog).getByRole('button', { name: text(language, 'wishes.delete.confirm') }),
      );

      await findAlert(text(language, 'errors.rateLimited'));
      expect(queryDialog()).toBeNull();
      expect(screen.getByRole('heading', { level: 1, name: CONCRETE.title })).toBeDefined();
      expect(screen.getByText(CONCRETE.description ?? '')).toBeDefined();
      const trigger = await findButton(text(language, 'wishes.view.delete'));
      expect(trigger.disabled).toBe(false);
      expect(screen.queryByText(POOL_PAGE)).toBeNull();
      expect(requestsTo(fetchMock, 'DELETE', `/api/wishes/${CONCRETE_ID}`)).toHaveLength(1);
      expect(queryClient.getQueryState(wishesQueryKey(undefined))?.isInvalidated).toBe(false);
    },
  );

  it.each(['ru', 'en'] as const)(
    'F4 T048 R-14, SC-002: на странице желания — блок wishlists.wishBlock.title с флажком на каждый вишлист L-1, отмечены вишлисты из L-10 (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderWithDelete(noContent);
      await findWishTitle(CONCRETE.title);

      expect(
        await screen.findByRole('heading', { name: text(language, 'wishlists.wishBlock.title') }),
      ).toBeDefined();
      await waitFor(() => {
        const box = screen.getByRole('checkbox', { name: 'На день рождения' });
        expect((box as HTMLInputElement).checked).toBe(true);
      });
    },
  );

  it("F4 T048 R-19, FR-018: подтверждённое удаление (W-5) инвалидирует ['wishlists']", async () => {
    const { queryClient } = renderWithDelete(noContent);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const { dialog } = await openDeleteDialog();
    expect(invalidates(invalidate, wishlistsQueryKey(undefined))).toBe(false);

    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', 'wishes.delete.confirm') }),
    );

    expect(await screen.findByText(POOL_PAGE)).toBeDefined();
    expect(invalidates(invalidate, wishlistsQueryKey(undefined))).toBe(true);
  });

  // R-5 (ревью T058). Источник: spec.md Edge Cases («удаляет желание в одной вкладке …»),
  // US4 сценарий 3, FR-024, FR-029; contracts/api.md «Страницы web» («Желание `404` на
  // `/wishes/:wishId` — текст `errors.notFound` и ссылка на пул»), R-15. Желание удалено в другой
  // вкладке: W-5 отвечает `404`, повторное чтение W-3 — тоже `404`. Страница не показывает данных
  // удалённого желания и действий над ним; кэш желания и пула устарел.
  it('R-5, FR-024, FR-029: 404 на W-5 (удалено в другой вкладке) — errors.notFound, данных и действий удалённого желания нет, кэш желания и пула устарел', async () => {
    let deleted = false;
    const { fetchMock, queryClient } = renderWithProviders(<TestRoutes />, {
      route: `/wishes/${CONCRETE_ID}`,
      handlers: {
        [`GET /api/wishes/${CONCRETE_ID}`]: () =>
          deleted ? errorResponse(404, 'NOT_FOUND') : jsonResponse(200, CONCRETE),
        [`DELETE /api/wishes/${CONCRETE_ID}`]: () => errorResponse(404, 'NOT_FOUND'),
        ...wishlistHandlers(CONCRETE_ID),
      },
    });
    queryClient.setQueryData(wishesQueryKey(undefined), CACHED_POOL);
    const { dialog } = await openDeleteDialog();
    // Другая вкладка удалила желание.
    deleted = true;

    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', 'wishes.delete.confirm') }),
    );

    await findAlert(text('ru', 'errors.notFound'));
    expect(requestsTo(fetchMock, 'DELETE', `/api/wishes/${CONCRETE_ID}`)).toHaveLength(1);
    await waitFor(() => {
      expect(queryDialog()).toBeNull();
      expectNoWishData();
      expect(screen.queryByRole('heading', { level: 1, name: CONCRETE.title })).toBeNull();
      expect(screen.queryByRole('link', { name: text('ru', 'wishes.view.edit') })).toBeNull();
      expect(screen.queryByRole('button', { name: text('ru', 'wishes.view.delete') })).toBeNull();
    });
    expect(screen.getByRole('link', { name: text('ru', 'wishes.view.backToPool') })).toBeDefined();

    // Кэш `['wishes', wishId]`: удалён, без данных или помечен устаревшим.
    const wishState = queryClient.getQueryState(wishQueryKey(undefined, CONCRETE_ID));
    expect(
      wishState === undefined || wishState.data === undefined || wishState.isInvalidated,
      'данные удалённого желания остались свежими в кэше',
    ).toBe(true);
    // Пул: удалён или помечен устаревшим.
    const poolState = queryClient.getQueryState(wishesQueryKey(undefined));
    expect(
      poolState === undefined || poolState.isInvalidated,
      'пул с удалённым желанием остался свежим в кэше',
    ).toBe(true);
  });
});

// T056 · F3 User Story 3: картинка и магазин на странице желания (specs/004-link-parsing/
// research.md, R-22; spec.md FR-016, FR-019; AC-9; ADR-008, C24).
// Интерфейс, зафиксированный тестом:
//   - при `imageUrl` — `WishImage` с `loading="eager"`: `<img width≤240 height loading="eager"
//     referrerpolicy="no-referrer" alt="">`; ошибка загрузки — заглушка `aria-hidden="true"`
//     того же inline-размера;
//   - без картинки — ни `<img>`, ни заглушки;
//   - магазин — подпись `wishes.view.store` и текст магазина в одном элементе (строке);
//     без магазина подписи нет.
const IMAGE_WISH_ID = '00000000-0000-4000-8000-000000000211';
const STORE_ONLY_ID = '00000000-0000-4000-8000-000000000212';
const IMAGE_SRC = 'https://img.shop.test/page-a.jpg';
// Текст магазина не содержит подписи `wishes.view.store` ни в одной локали.
const STORE = 'Кофейная лавка';
const PARTIAL_STORE = 'shop.test';

const IMAGE_WISH: Wish = wishSchema.parse({
  id: IMAGE_WISH_ID,
  title: 'Кофемолка',
  description: null,
  url: 'https://www.shop.test/item/a',
  price: '12990.50',
  currency: 'EUR',
  imageUrl: IMAGE_SRC,
  store: STORE,
  parseStatus: 'success',
  createdAt: '2026-12-06T10:00:00.000Z',
  gifted: false,
});

const STORE_ONLY: Wish = wishSchema.parse({
  id: STORE_ONLY_ID,
  title: 'Только название',
  description: null,
  url: 'https://shop.test/item/b',
  price: null,
  currency: null,
  imageUrl: null,
  store: PARTIAL_STORE,
  parseStatus: 'partial',
  createdAt: '2026-12-06T10:00:01.000Z',
  gifted: false,
});

function placeholdersIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[aria-hidden="true"]')).filter(
    (element) => element.style.width !== '' && element.style.height !== '',
  );
}

function normalized(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim();
}

// Наименьший элемент, содержащий и подпись, и магазин: строка «<подпись> <магазин>»
// с разделителем не длиннее нескольких символов.
function storeLine(label: string, store: string): HTMLElement | undefined {
  const candidates = Array.from(document.body.querySelectorAll<HTMLElement>('*')).filter(
    (element) => {
      const content = normalized(element.textContent);
      return content.includes(label) && content.includes(store);
    },
  );
  const deepest = candidates.filter(
    (element) => !candidates.some((other) => other !== element && element.contains(other)),
  );
  return deepest[0];
}

function expectStoreLine(label: string, store: string) {
  const line = storeLine(label, store);
  expect(store.includes(label), 'магазин фикстуры содержит подпись').toBe(false);
  expect(line, `нет строки с подписью «${label}» и магазином «${store}»`).toBeDefined();
  expect(normalized(line?.textContent).length).toBeLessThanOrEqual(label.length + store.length + 3);
}

describe('WishPage F3 T056: картинка и магазин', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T056, R-22, FR-016, FR-018, AC-9, C24: картинка — <img> шириной до 240 px, loading="eager", referrerpolicy="no-referrer", alt=""', async () => {
    renderWish(IMAGE_WISH_ID, () => jsonResponse(200, IMAGE_WISH));
    await findWishTitle(IMAGE_WISH.title);

    const images = Array.from(document.querySelectorAll('img'));
    expect(images).toHaveLength(1);
    const img = images[0];
    expect(img?.getAttribute('src')).toBe(IMAGE_SRC);
    const width = Number(img?.getAttribute('width'));
    expect(width).toBeGreaterThan(0);
    expect(width).toBeLessThanOrEqual(240);
    expect(Number(img?.getAttribute('height'))).toBeGreaterThan(0);
    expect(img?.getAttribute('loading')).toBe('eager');
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(img?.getAttribute('alt')).toBe('');
    expect(placeholdersIn(document.body)).toHaveLength(0);
  });

  it('T056, FR-019, N-UX-06, AC-9: ошибка загрузки картинки — заглушка того же размера, магазин виден', async () => {
    renderWish(IMAGE_WISH_ID, () => jsonResponse(200, IMAGE_WISH));
    await findWishTitle(IMAGE_WISH.title);
    const img = document.querySelector('img');
    expect(img).not.toBeNull();
    const width = img?.getAttribute('width') ?? '';
    const height = img?.getAttribute('height') ?? '';

    fireEvent.error(img as HTMLImageElement);

    await waitFor(() => {
      expect(document.querySelector('img')).toBeNull();
    });
    const placeholders = placeholdersIn(document.body);
    expect(placeholders).toHaveLength(1);
    expect(placeholders[0]?.style.width).toBe(`${width}px`);
    expect(placeholders[0]?.style.height).toBe(`${height}px`);
    expectStoreLine(text('ru', 'wishes.view.store'), STORE);
  });

  it.each(['ru', 'en'] as const)(
    'T056, R-22, FR-016, C15: магазин — с подписью wishes.view.store (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderWish(IMAGE_WISH_ID, () => jsonResponse(200, IMAGE_WISH));
      await findWishTitle(IMAGE_WISH.title);

      expectStoreLine(text(language, 'wishes.view.store'), STORE);
    },
  );

  it('T056, R-22, FR-016: желание без картинки, с магазином — ни картинки, ни заглушки; магазин с подписью', async () => {
    renderWish(STORE_ONLY_ID, () => jsonResponse(200, STORE_ONLY));
    await findWishTitle(STORE_ONLY.title);

    expectStoreLine(text('ru', 'wishes.view.store'), PARTIAL_STORE);
    expect(document.querySelectorAll('img')).toHaveLength(0);
    expect(placeholdersIn(document.body)).toHaveLength(0);
  });

  it('T056, FR-020: желание F2 (imageUrl: null, store: null) — ни картинки, ни заглушки, ни подписи магазина', async () => {
    renderWish(CONCRETE_ID, () => jsonResponse(200, CONCRETE));
    await findWishTitle(CONCRETE.title);

    expect(document.querySelectorAll('img')).toHaveLength(0);
    expect(placeholdersIn(document.body)).toHaveLength(0);
    expect(document.body.textContent).not.toContain(text('ru', 'wishes.view.store'));
  });
});

// F8 T033 · желание выбранного профиля (specs/007-child-profiles/research.md, R-11; contracts/api.md,
// «Страницы web»; spec.md FR-009, FR-012, FR-041; US2 сценарии 1, 7). Под `/profiles/:profileId`
// (`ProfileRoute`) W-3, W-5, L-1, L-10 несут `X-Profile-Id`; ссылки и переход после удаления
// сохраняют префикс; удаление инвалидирует пул ребёнка, не свой. Данные вымышленные (C14).
describe('F8 T033 WishPage: выбранный профиль', () => {
  function ProfileRoutes() {
    return (
      <>
        <Routes>
          <Route path="/wishes" element={<p>{POOL_PAGE}</p>} />
          <Route path="/wishes/:wishId" element={<WishPage />} />
          <Route path="/profiles/:profileId" element={<ProfileRoute />}>
            <Route path="wishes" element={<p>{POOL_PAGE}</p>} />
            <Route path="wishes/:wishId" element={<WishPage />} />
            <Route path="wishes/:wishId/edit" element={<p>{EDIT_PAGE}</p>} />
          </Route>
        </Routes>
        <LocationProbe />
      </>
    );
  }

  function renderProfileWish(route: string, children = [CHILD]) {
    const result = renderWithProviders(<ProfileRoutes />, {
      route,
      me: MANAGER,
      handlers: {
        [CHILDREN_ROUTE]: childrenHandler(...children),
        [`GET /api/wishes/${CONCRETE_ID}`]: () => jsonResponse(200, CONCRETE),
        [`DELETE /api/wishes/${CONCRETE_ID}`]: noContent,
        ...wishlistHandlers(CONCRETE_ID, [WISHLIST_ID]),
      },
    });
    result.queryClient.setQueryData(wishesQueryKey(undefined), CACHED_POOL);
    result.queryClient.setQueryData(wishesQueryKey(CHILD.id), CACHED_POOL);
    return result;
  }

  const CHILD_WISH = `/profiles/${CHILD.id}/wishes/${CONCRETE_ID}`;

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T033 US2 сценарий 7, FR-041: желание ребёнка по адресу с префиксом — W-3, L-1, L-10 с X-Profile-Id; ответ в кэше под ключом ребёнка', async () => {
    const { fetchMock, queryClient } = renderProfileWish(CHILD_WISH);

    expect(await screen.findByRole('heading', { level: 1, name: CONCRETE.title })).toBeDefined();
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', `/api/wishes/${CONCRETE_ID}/wishlists`)).toHaveLength(1);
    });
    expectProfileHeader(fetchMock, CHILD.id);
    expect(queryClient.getQueryData(wishQueryKey(CHILD.id, CONCRETE_ID))).toEqual(CONCRETE);
    expect(queryClient.getQueryData(wishQueryKey(undefined, CONCRETE_ID))).toBeUndefined();
  });

  it('F8 T033 FR-041: ссылки «Изменить» и «К пулу» — с префиксом ребёнка', async () => {
    renderProfileWish(CHILD_WISH);

    await screen.findByRole('heading', { level: 1, name: CONCRETE.title });
    expect(
      screen.getByRole('link', { name: text('ru', 'wishes.view.edit') }).getAttribute('href'),
    ).toBe(`/profiles/${CHILD.id}/wishes/${CONCRETE_ID}/edit`);
    expect(
      screen.getByRole('link', { name: text('ru', 'wishes.view.backToPool') }).getAttribute('href'),
    ).toBe(`/profiles/${CHILD.id}/wishes`);
  });

  it('F8 T033 FR-012, US2 сценарий 1: удаление — W-5 с X-Profile-Id; переход в пул ребёнка; инвалидирован пул ребёнка, свой — нет', async () => {
    const { fetchMock, queryClient } = renderProfileWish(CHILD_WISH);
    const { dialog } = await openDeleteDialog();

    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', 'wishes.delete.confirm') }),
    );

    expect(await screen.findByText(POOL_PAGE)).toBeDefined();
    expect(currentPath()).toBe(`/profiles/${CHILD.id}/wishes`);
    expect(profileHeaderOf(requestsTo(fetchMock, 'DELETE', `/api/wishes/${CONCRETE_ID}`)[0])).toBe(
      CHILD.id,
    );
    expect(queryClient.getQueryState(wishesQueryKey(CHILD.id))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(wishesQueryKey(undefined))?.isInvalidated).toBe(false);
  });

  it('F8 T033 FR-009: на странице желания ребёнка — метка с его именем', async () => {
    renderProfileWish(CHILD_WISH);

    await findProfileLabel(text('ru', 'profiles.label'), CHILD.displayName);
  });

  it('F8 T033 FR-011: своё желание — запросы без X-Profile-Id, ссылки без префикса', async () => {
    const { fetchMock } = renderProfileWish(`/wishes/${CONCRETE_ID}`);

    await screen.findByRole('heading', { level: 1, name: CONCRETE.title });
    expectProfileHeader(fetchMock, null);
    expect(
      screen.getByRole('link', { name: text('ru', 'wishes.view.edit') }).getAttribute('href'),
    ).toBe(`/wishes/${CONCRETE_ID}/edit`);
    await findProfileLabel(text('ru', 'profiles.label'), MANAGER.profile.displayName);
  });

  it('F8 T033 FR-009, I1: без управляемых детей метки на странице желания нет', async () => {
    renderProfileWish(`/wishes/${CONCRETE_ID}`, []);

    await screen.findByRole('heading', { level: 1, name: CONCRETE.title });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expectNoProfileLabel(text('ru', 'profiles.label'));
  });
});

// F9 T030 · «Подарено» на странице желания (specs/011-gift-history/spec.md US2.1, US3.3, FR-016;
// contracts/api.md, «Страницы web»). Реализует T032. Данные вымышленные (C14).
describe('F9 T030 WishPage: «Подарено»', () => {
  it.each(['ru', 'en'] as const)(
    'F9 T030 US2.1, US3.3, FR-016: «Подарено» текстом, без имени; подтверждение удаления прежнее; у неподаренного отметки нет (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const gifted = text(language, 'history.gifted');
      const { unmount } = renderWish(CONCRETE_ID, () =>
        jsonResponse(200, { ...CONCRETE, gifted: true }),
      );
      await findWishTitle(CONCRETE.title);

      expect(screen.getAllByText(gifted)).toHaveLength(1);
      expect(screen.getByText(gifted).closest('a, button')).toBeNull();
      for (const key of ['history.giftedBy', 'history.giftedByYou']) {
        expect(document.body.textContent, key).not.toContain(text(language, key));
      }
      fireEvent.click(await findButton(text(language, 'wishes.view.delete')));
      const dialog = await findDialog(text(language, 'wishes.delete.confirmTitle'));
      expect(
        Array.from(dialog.querySelectorAll('p')).map((paragraph) => paragraph.textContent),
      ).toEqual([text(language, 'wishes.delete.confirmText')]);
      unmount();

      renderWish(CONCRETE_ID, () => jsonResponse(200, CONCRETE));
      await findWishTitle(CONCRETE.title);
      expect(document.body.textContent).not.toContain(gifted);
    },
  );
});

// F-1 (ревью гейта 3 F9) · блок «Вишлисты» подаренного желания (specs/011-gift-history/spec.md, US2.7,
// FR-020, FR-047; research.md, R-14): добавить нельзя, исключить можно. Данные вымышленные (C14).
describe('F9 T063 F-1 WishPage: вишлисты подаренного желания', () => {
  const OTHER_ID = '00000000-0000-4000-8000-000000000213';
  const INCLUDED = 'На день рождения';
  const OTHER = 'На Новый год';
  const TWO_WISHLISTS: WishlistsResponse = wishlistsResponseSchema.parse({
    wishlists: [...WISHLISTS.wishlists, { ...WISHLISTS.wishlists[0], id: OTHER_ID, title: OTHER }],
  });

  // Желание входит в INCLUDED; `gifted` меняет сервер, L-8 исключает желание.
  function renderGifted(state: { gifted: boolean }, add?: FetchHandler) {
    const membership = new Set([WISHLIST_ID]);
    return renderWithProviders(<TestRoutes />, {
      route: `/wishes/${CONCRETE_ID}`,
      handlers: {
        [`GET /api/wishes/${CONCRETE_ID}`]: () =>
          jsonResponse(200, { ...CONCRETE, gifted: state.gifted }),
        'GET /api/wishlists': () => jsonResponse(200, TWO_WISHLISTS),
        [`GET /api/wishes/${CONCRETE_ID}/wishlists`]: () =>
          jsonResponse(200, { wishlistIds: [...membership] }),
        [`DELETE /api/wishlists/${WISHLIST_ID}/wishes/${CONCRETE_ID}`]: () => {
          membership.delete(WISHLIST_ID);
          return noContent();
        },
        ...(add ? { [`POST /api/wishlists/${OTHER_ID}/wishes`]: add } : {}),
      },
    });
  }

  function box(name: string): HTMLInputElement {
    return screen.getByRole<HTMLInputElement>('checkbox', { name });
  }

  // Флажок недоступен, `aria-describedby` указывает на существующий текст «Подарено».
  function expectBlockedAsGifted(name: string, gifted: string): void {
    expect(box(name).checked, name).toBe(false);
    expect(box(name).disabled, name).toBe(true);
    const ids = (box(name).getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    expect(
      ids.map((id) => document.getElementById(id)?.textContent),
      `описание «${name}»`,
    ).toContain(gifted);
  }

  it.each(['ru', 'en'] as const)(
    'F9 T063 F-1, FR-020, FR-047: вишлист без подаренного желания — флажок недоступен и описан «Подарено»; из своего вишлиста желание исключается, после этого и он недоступен (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const gifted = text(language, 'history.gifted');
      const { fetchMock } = renderGifted({ gifted: true });
      await waitFor(() => {
        expect(box(INCLUDED).checked).toBe(true);
      });

      expectBlockedAsGifted(OTHER, gifted);
      expect(box(INCLUDED).disabled).toBe(false);

      fireEvent.click(box(INCLUDED));

      await waitFor(() => {
        expect(writeRequests(fetchMock)).toEqual([
          `DELETE /api/wishlists/${WISHLIST_ID}/wishes/${CONCRETE_ID}`,
        ]);
        expectBlockedAsGifted(INCLUDED, gifted);
      });
    },
  );

  it('F9 T063 F-1, US2.7, FR-020: 409 WISH_GIFTED — errors.wishGifted, желание перечитано: появляется «Подарено», флажок недоступен', async () => {
    await i18n.changeLanguage('ru');
    const gifted = text('ru', 'history.gifted');
    const state = { gifted: false };
    const { fetchMock } = renderGifted(state, () => {
      state.gifted = true;
      return errorResponse(409, 'WISH_GIFTED');
    });
    await waitFor(() => {
      expect(box(INCLUDED).checked).toBe(true);
    });
    expect(box(OTHER).disabled).toBe(false);
    expect(screen.queryByText(gifted)).toBeNull();

    fireEvent.click(box(OTHER));

    await findAlert(text('ru', 'errors.wishGifted'));
    expect(await screen.findByText(gifted)).toBeDefined();
    expect(requestsTo(fetchMock, 'GET', `/api/wishes/${CONCRETE_ID}`)).toHaveLength(2);
    await waitFor(() => {
      expectBlockedAsGifted(OTHER, gifted);
      expect(box(INCLUDED).disabled).toBe(false);
    });
  });
});
