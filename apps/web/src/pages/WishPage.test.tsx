import {
  wishlistsResponseSchema,
  wishSchema,
  type Wish,
  type WishlistsResponse,
} from '@family-wishlist/shared';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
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
  result.queryClient.setQueryData(wishesQueryKey, CACHED_POOL);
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
  it('T032, FR-015, W-3, F4 T048 R-14: запрос — GET /api/wishes/:wishId с wishId из пути, один; кроме него — только L-1 и L-10', async () => {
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
        ].sort(),
      );
    });
  });

  it('T032, FR-015, R-15: ответ W-3 лежит в кэше под ключом wishQueryKey(wishId)', async () => {
    const { queryClient } = renderWish(CONCRETE_ID, () => jsonResponse(200, CONCRETE));

    await findWishTitle(CONCRETE.title);
    expect(queryClient.getQueryData(wishQueryKey(CONCRETE_ID))).toEqual(CONCRETE);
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
    expect(queryClient.getQueryState(wishesQueryKey)?.isInvalidated).toBe(false);
  });

  it("T042, AC-5, FR-023, R-15: подтверждение отправляет DELETE без тела, инвалидирует ['wishes'] и ведёт на /wishes", async () => {
    const { fetchMock, queryClient } = renderWithDelete(noContent);
    const { dialog } = await openDeleteDialog();
    expect(queryClient.getQueryState(wishesQueryKey)?.isInvalidated).toBe(false);

    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', 'wishes.delete.confirm') }),
    );

    expect(await screen.findByText(POOL_PAGE)).toBeDefined();
    const deletes = requestsTo(fetchMock, 'DELETE', `/api/wishes/${CONCRETE_ID}`);
    expect(deletes).toHaveLength(1);
    expectNoBody(deletes[0]);
    expect(writeRequests(fetchMock)).toEqual([`DELETE /api/wishes/${CONCRETE_ID}`]);
    expect(queryClient.getQueryState(wishesQueryKey)?.isInvalidated).toBe(true);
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
    expect(invalidates(invalidate, wishlistsQueryKey)).toBe(false);

    fireEvent.click(
      within(dialog).getByRole('button', { name: text('ru', 'wishes.delete.confirm') }),
    );

    expect(await screen.findByText(POOL_PAGE)).toBeDefined();
    expect(invalidates(invalidate, wishlistsQueryKey)).toBe(true);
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
    queryClient.setQueryData(wishesQueryKey, CACHED_POOL);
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
    const wishState = queryClient.getQueryState(wishQueryKey(CONCRETE_ID));
    expect(
      wishState === undefined || wishState.data === undefined || wishState.isInvalidated,
      'данные удалённого желания остались свежими в кэше',
    ).toBe(true);
    // Пул: удалён или помечен устаревшим.
    const poolState = queryClient.getQueryState(wishesQueryKey);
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
