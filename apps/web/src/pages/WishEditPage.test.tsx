import { wishSchema, type Wish } from '@family-wishlist/shared';
import type { QueryClient, QueryKey } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { wishesQueryKey, wishlistsQueryKey, wishQueryKey } from '../api/query-keys';
import i18n from '../i18n';
import {
  fieldErrorText,
  findAlert,
  findStatus,
  jsonBody,
  requestsTo,
  text,
  writeRequests,
} from '../test/page';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
  type FetchMock,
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
import { WishEditPage } from './WishEditPage';

// T037 · User Story 3, W-3 `GET` и W-4 `PUT /api/wishes/:wishId` (FR-015, FR-020, FR-021,
// SC-002; contracts/api.md, «Страницы web»; research.md, R-15). После сохранения — переход на
// `/wishes/:wishId` (решение tasks). F4 T048: после W-4 инвалидируется `['wishlists']` (R-19, FR-010).
// Данные вымышленные (C14).

const WISH_ID = '00000000-0000-4000-8000-000000000301';
const FOREIGN_ID = '00000000-0000-4000-8000-000000000302';
const WISH_PATH = `/api/wishes/${WISH_ID}`;
const WISH_PAGE = 'страница желания';
const POOL = 'страница пула';

const WISH: Wish = wishSchema.parse({
  id: WISH_ID,
  title: 'Наушники',
  description: 'Закрытые, с проводом',
  url: 'https://example.test/headphones',
  price: '1500.50',
  currency: 'AED',
  imageUrl: null,
  store: null,
  parseStatus: 'not_parsed',
  createdAt: '2026-12-05T10:00:00.000Z',
  gifted: false,
});

const UPDATED: Wish = { ...WISH, title: 'Наушники беспроводные', url: null };

// Загруженный ранее пул: после W-4 он устарел (R-15).
const CACHED_POOL = { pages: [{ wishes: [WISH], nextCursor: null }], pageParams: [undefined] };

function TestRoutes() {
  return (
    <Routes>
      <Route path="/wishes" element={<p>{POOL}</p>} />
      <Route path="/wishes/:wishId" element={<p>{WISH_PAGE}</p>} />
      <Route path="/wishes/:wishId/edit" element={<WishEditPage />} />
    </Routes>
  );
}

function renderEdit(
  wishId: string,
  { get, put }: { get: FetchHandler; put?: FetchHandler },
): ReturnType<typeof renderWithProviders> {
  const result = renderWithProviders(<TestRoutes />, {
    route: `/wishes/${wishId}/edit`,
    handlers: {
      [`GET /api/wishes/${wishId}`]: get,
      ...(put ? { [`PUT /api/wishes/${wishId}`]: put } : {}),
    },
  });
  result.queryClient.setQueryData(wishesQueryKey(undefined), CACHED_POOL);
  return result;
}

async function findField(key: string): Promise<HTMLInputElement | HTMLTextAreaElement> {
  const field = await screen.findByLabelText(text('ru', key));
  return field as HTMLInputElement | HTMLTextAreaElement;
}

// Форма заполнена данными желания, а не пуста: ждём название.
async function findFilledForm(): Promise<void> {
  await waitFor(() => {
    const title = screen.getByLabelText(text('ru', 'wishes.form.title'));
    expect((title as HTMLInputElement).value).toBe(WISH.title);
  });
}

function save(): void {
  fireEvent.click(screen.getByRole('button', { name: text('ru', 'wishes.form.save') }));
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

function spyInvalidate(queryClient: QueryClient) {
  return vi.spyOn(queryClient, 'invalidateQueries');
}

describe('WishEditPage', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T037, N-UX-04: заголовок страницы — wishes.edit.title; желание запрошено через GET /api/wishes/:wishId', async () => {
    const { fetchMock } = renderEdit(WISH_ID, { get: () => jsonResponse(200, WISH) });

    expect(
      await screen.findByRole('heading', { level: 1, name: text('ru', 'wishes.edit.title') }),
    ).toBeDefined();
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', WISH_PATH)).toHaveLength(1);
    });
  });

  it('T037, FR-015: форма заполнена всеми полями желания', async () => {
    renderEdit(WISH_ID, { get: () => jsonResponse(200, WISH) });
    await findFilledForm();

    expect((await findField('wishes.form.description')).value).toBe(WISH.description);
    expect((await findField('wishes.form.url')).value).toBe(WISH.url);
    expect((await findField('wishes.form.price')).value.replace(',', '.')).toBe('1500.50');
    expect((await findField('wishes.form.currency')).value).toBe('AED');
  });

  it('T037, AC-4, R-10, ✅ Q-23: сохранение отправляет PUT со всеми полями; убранная ссылка — url: null', async () => {
    const { fetchMock } = renderEdit(WISH_ID, {
      get: () => jsonResponse(200, WISH),
      put: () => jsonResponse(200, UPDATED),
    });
    await findFilledForm();

    fireEvent.change(await findField('wishes.form.title'), {
      target: { value: ' Наушники беспроводные ' },
    });
    fireEvent.change(await findField('wishes.form.url'), { target: { value: '' } });
    save();

    await waitFor(() => {
      expect(requestsTo(fetchMock, 'PUT', WISH_PATH)).toHaveLength(1);
    });
    expect(jsonBody(requestsTo(fetchMock, 'PUT', WISH_PATH)[0])).toEqual({
      title: 'Наушники беспроводные',
      description: WISH.description,
      url: null,
      price: '1500.50',
      currency: 'AED',
      // F3 FR-015, AC-14; specs/004-link-parsing/contracts/api.md, W-4: полная замена —
      // без ссылки картинка и магазин очищены, parseStatus — not_parsed.
      imageUrl: null,
      store: null,
      parseStatus: 'not_parsed',
    });
    expect(writeRequests(fetchMock)).toEqual([`PUT ${WISH_PATH}`]);
  });

  it("T037, FR-020, FR-021, R-15: успешное сохранение инвалидирует ['wishes'] и ['wishes', wishId], ведёт на /wishes/:wishId", async () => {
    const { queryClient } = renderEdit(WISH_ID, {
      get: () => jsonResponse(200, WISH),
      put: () => jsonResponse(200, UPDATED),
    });
    const invalidate = spyInvalidate(queryClient);
    await findFilledForm();
    expect(queryClient.getQueryState(wishesQueryKey(undefined))?.isInvalidated).toBe(false);

    fireEvent.change(await findField('wishes.form.title'), {
      target: { value: UPDATED.title },
    });
    save();

    expect(await screen.findByText(WISH_PAGE)).toBeDefined();
    expect(invalidates(invalidate, wishesQueryKey(undefined))).toBe(true);
    expect(invalidates(invalidate, wishQueryKey(undefined, WISH_ID))).toBe(true);
    // Пул не открыт: инвалидированные страницы ждут перезапроса (R-15).
    expect(queryClient.getQueryState(wishesQueryKey(undefined))?.isInvalidated).toBe(true);
  });

  it("F4 T048 R-19, FR-010: успешное сохранение (W-4) инвалидирует ['wishlists'] — вишлисты покажут новое название", async () => {
    const { queryClient } = renderEdit(WISH_ID, {
      get: () => jsonResponse(200, WISH),
      put: () => jsonResponse(200, UPDATED),
    });
    const invalidate = spyInvalidate(queryClient);
    await findFilledForm();

    fireEvent.change(await findField('wishes.form.title'), {
      target: { value: UPDATED.title },
    });
    save();

    expect(await screen.findByText(WISH_PAGE)).toBeDefined();
    expect(invalidates(invalidate, wishlistsQueryKey(undefined))).toBe(true);
  });

  it('T037, AC-6, FR-012: 400 VALIDATION_ERROR с fields — ошибка под полем, переход и инвалидация не выполняются', async () => {
    const { fetchMock, queryClient } = renderEdit(WISH_ID, {
      get: () => jsonResponse(200, WISH),
      put: () => errorResponse(400, 'VALIDATION_ERROR', [{ path: 'url', code: 'invalid_format' }]),
    });
    await findFilledForm();
    save();

    const url = await findField('wishes.form.url');
    await waitFor(() => {
      expect(fieldErrorText(url)).toBe(text('ru', 'wishes.form.errors.urlInvalid'));
    });
    expect(requestsTo(fetchMock, 'PUT', WISH_PATH)).toHaveLength(1);
    expect(screen.queryByText(WISH_PAGE)).toBeNull();
    expect(queryClient.getQueryState(wishesQueryKey(undefined))?.isInvalidated).toBe(false);
  });

  // F14 T050 (specs/009-updates-feed/spec.md FR-044; contracts/api.md, «Страницы web»).
  it.each(['ru', 'en'] as const)(
    'F14 T050 FR-044: 429 на W-4 — errors.rateLimited в role="alert", введённое в форме, перехода нет; повтор сохраняет (%s)',
    async (language) => {
      let limited = true;
      const { fetchMock, queryClient } = renderEdit(WISH_ID, {
        get: () => jsonResponse(200, WISH),
        put: () => (limited ? errorResponse(429, 'RATE_LIMITED') : jsonResponse(200, UPDATED)),
      });
      await findFilledForm();
      await act(() => i18n.changeLanguage(language));
      const field = (key: string) =>
        screen.getByLabelText<HTMLInputElement>(text(language, `wishes.form.${key}`));
      const submit = () => {
        fireEvent.click(screen.getByRole('button', { name: text(language, 'wishes.form.save') }));
      };

      fireEvent.change(field('title'), { target: { value: 'Наушники беспроводные' } });
      fireEvent.change(field('description'), { target: { value: 'С чехлом' } });
      submit();

      await findAlert(text(language, 'errors.rateLimited'));
      expect(field('title').value).toBe('Наушники беспроводные');
      expect(field('description').value).toBe('С чехлом');
      expect(field('url').value).toBe(WISH.url);
      expect(screen.queryByText(WISH_PAGE)).toBeNull();
      expect(requestsTo(fetchMock, 'PUT', WISH_PATH)).toHaveLength(1);
      expect(queryClient.getQueryState(wishesQueryKey(undefined))?.isInvalidated).toBe(false);

      limited = false;
      submit();
      expect(await screen.findByText(WISH_PAGE)).toBeDefined();
      expect(jsonBody(requestsTo(fetchMock, 'PUT', WISH_PATH)[1])).toMatchObject({
        title: 'Наушники беспроводные',
        description: 'С чехлом',
      });
    },
  );

  it('T037, AC-7, AC-8, FR-029: 404 на W-3 — текст errors.notFound и ссылка на пул, формы нет', async () => {
    const { fetchMock } = renderEdit(FOREIGN_ID, {
      get: () => errorResponse(404, 'NOT_FOUND'),
    });

    await findAlert(text('ru', 'errors.notFound'));
    expect(screen.queryByLabelText(text('ru', 'wishes.form.title'))).toBeNull();
    expect(screen.queryByRole('button', { name: text('ru', 'wishes.form.save') })).toBeNull();
    expect(writeRequests(fetchMock)).toEqual([]);

    const back = screen.getByRole('link', { name: text('ru', 'wishes.view.backToPool') });
    expect(back.getAttribute('href')).toBe('/wishes');
    fireEvent.click(back);
    expect(await screen.findByText(POOL)).toBeDefined();
  });
});

// T063 · F3 User Story 4: смена и удаление ссылки в форме изменения (specs/004-link-parsing/
// research.md, R-5, R-21; spec.md FR-002, FR-006, FR-014, FR-015; AC-13, AC-14; ✅ Q-32, ✅ Q-38).
// Форма изменения получает `imageUrl`, `store`, `parseStatus` желания, `sourceUrl` — ссылка
// желания; `PUT` (W-4, полная замена) отправляет текущие `imageUrl`, `store`, `parseStatus`.

const PARSE_ROUTE = 'POST /api/wishes/parse';
const LINK_OLD = 'https://www.shop.test/item/old';
const LINK_NEW = 'https://new.shop.test/item/new';
const OLD_IMAGE = 'https://img.shop.test/old.jpg';
const NEW_IMAGE = 'https://img.shop.test/new.jpg';

const PARSED_WISH: Wish = wishSchema.parse({
  id: WISH_ID,
  title: 'Кофемолка',
  description: null,
  url: LINK_OLD,
  price: '12990.50',
  currency: 'EUR',
  imageUrl: OLD_IMAGE,
  store: 'Магазин старый',
  parseStatus: 'success',
  createdAt: '2026-12-06T10:00:00.000Z',
  gifted: false,
});

// Желание F2 со ссылкой, без цены, картинки и магазина.
const LEGACY_WISH: Wish = wishSchema.parse({
  id: WISH_ID,
  title: 'Наушники',
  description: null,
  url: 'https://example.test/headphones',
  price: null,
  currency: null,
  imageUrl: null,
  store: null,
  parseStatus: 'not_parsed',
  createdAt: '2026-12-05T10:00:00.000Z',
  gifted: false,
});

type ParseCall = { url: string; respond: (response: Response) => void };

function renderParsedEdit(wish: Wish) {
  const calls: ParseCall[] = [];
  const result = renderWithProviders(<TestRoutes />, {
    route: `/wishes/${wish.id}/edit`,
    handlers: {
      [`GET /api/wishes/${wish.id}`]: () => jsonResponse(200, wish),
      [`PUT /api/wishes/${wish.id}`]: (init) =>
        jsonResponse(200, {
          ...wish,
          ...(JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as object),
        }),
      [PARSE_ROUTE]: (init) =>
        new Promise<Response>((resolve) => {
          const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
            url: string;
          };
          calls.push({ url: body.url, respond: resolve });
        }),
    },
  });
  return { ...result, calls };
}

async function findFormOf(wish: Wish): Promise<void> {
  await waitFor(() => {
    const title = screen.getByLabelText(text('ru', 'wishes.form.title'));
    expect((title as HTMLInputElement).value).toBe(wish.title);
  });
}

async function storeField(): Promise<HTMLInputElement> {
  return (await findField('wishes.form.store')) as HTMLInputElement;
}

function thumbnail(): HTMLImageElement | null {
  return document.querySelector('img');
}

async function pasteUrl(value: string) {
  const input = await findField('wishes.form.url');
  fireEvent.paste(input, { clipboardData: { getData: () => value, types: ['text/plain'] } });
  fireEvent.change(input, { target: { value } });
}

async function waitForParseCalls(calls: ParseCall[], count: number) {
  await waitFor(() => {
    expect(calls).toHaveLength(count);
  });
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
}

async function savedBody(fetchMock: FetchMock): Promise<Record<string, unknown>> {
  await waitFor(() => {
    expect(requestsTo(fetchMock, 'PUT', WISH_PATH)).toHaveLength(1);
  });
  return jsonBody(requestsTo(fetchMock, 'PUT', WISH_PATH)[0]);
}

function parseRequests(fetchMock: FetchMock) {
  return requestsTo(fetchMock, 'POST', '/api/wishes/parse');
}

describe('WishEditPage F3 T063: смена и удаление ссылки', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T063, R-21, FR-002, ✅ Q-32: форма получает картинку и магазин желания; sourceUrl — ссылка желания: потеря фокуса и вставка той же ссылки W-6 не вызывают', async () => {
    const { fetchMock } = renderParsedEdit(PARSED_WISH);
    await findFormOf(PARSED_WISH);

    expect(thumbnail()?.getAttribute('src')).toBe(OLD_IMAGE);
    expect(thumbnail()?.getAttribute('referrerpolicy')).toBe('no-referrer');
    const store = await storeField();
    expect(store.value).toBe(PARSED_WISH.store);
    expect(store.disabled).toBe(false);

    fireEvent.blur(await findField('wishes.form.url'));
    await pasteUrl(LINK_OLD);
    fireEvent.blur(await findField('wishes.form.url'));
    await settle();

    expect(parseRequests(fetchMock)).toHaveLength(0);
    expect(thumbnail()?.getAttribute('src')).toBe(OLD_IMAGE);
    expect((await storeField()).value).toBe(PARSED_WISH.store);
  });

  it('T063, US4-3, R-5, ✅ Q-32: сохранение без смены ссылки — W-6 не вызван, PUT с прежними imageUrl, store, parseStatus', async () => {
    const { fetchMock } = renderParsedEdit(PARSED_WISH);
    await findFormOf(PARSED_WISH);

    save();

    expect(await savedBody(fetchMock)).toEqual({
      title: PARSED_WISH.title,
      description: null,
      url: LINK_OLD,
      price: PARSED_WISH.price,
      currency: PARSED_WISH.currency,
      imageUrl: OLD_IMAGE,
      store: PARSED_WISH.store,
      parseStatus: 'success',
    });
    expect(parseRequests(fetchMock)).toHaveLength(0);
    expect(await screen.findByText(WISH_PAGE)).toBeDefined();
  });

  it('T063, US4-3, R-5, ✅ Q-32: желание F2 без смены ссылки — W-6 не вызван, PUT с imageUrl: null, store: null, parseStatus: not_parsed', async () => {
    const { fetchMock } = renderParsedEdit(LEGACY_WISH);
    await findFormOf(LEGACY_WISH);

    fireEvent.blur(await findField('wishes.form.url'));
    save();

    const body = await savedBody(fetchMock);
    expect(body.url).toBe(LEGACY_WISH.url);
    expect(body.imageUrl).toBeNull();
    expect(body.store).toBeNull();
    expect(body.parseStatus).toBe('not_parsed');
    expect(parseRequests(fetchMock)).toHaveLength(0);
  });

  it('T063, AC-13, US4-1, FR-014, ✅ Q-31, ✅ Q-38: замена ссылки — W-6 вызван, картинка и магазин очищены сразу; ответ partial — магазин из ответа, название и цена прежние', async () => {
    const { calls, fetchMock } = renderParsedEdit(PARSED_WISH);
    await findFormOf(PARSED_WISH);

    await pasteUrl(LINK_NEW);
    await waitForParseCalls(calls, 1);
    expect(calls[0]?.url).toBe(LINK_NEW);
    // До ответа: картинки и магазина прежней ссылки нет.
    await waitFor(() => {
      expect(thumbnail()).toBeNull();
    });
    expect((await storeField()).value).toBe('');

    calls[0]?.respond(
      jsonResponse(200, {
        status: 'partial',
        title: 'Другое название',
        price: null,
        currency: null,
        imageUrl: null,
        store: 'new.shop.test',
      }),
    );

    await waitFor(async () => {
      expect((await storeField()).value).toBe('new.shop.test');
    });
    expect(thumbnail()).toBeNull();
    expect((await findField('wishes.form.title')).value).toBe(PARSED_WISH.title);

    save();

    expect(await savedBody(fetchMock)).toEqual({
      title: PARSED_WISH.title,
      description: null,
      url: LINK_NEW,
      price: PARSED_WISH.price,
      currency: PARSED_WISH.currency,
      imageUrl: null,
      store: 'new.shop.test',
      parseStatus: 'partial',
    });
  });

  it.each<[string, () => Response, 'failed' | 'not_parsed']>([
    ['ответ failed', () => jsonResponse(200, { status: 'failed' }), 'failed'],
    ['отказ 429', () => errorResponse(429, 'RATE_LIMITED'), 'not_parsed'],
  ])(
    'T063, FR-014, Edge Cases: замена ссылки, %s — картинка и магазин очищены, parseStatus %s',
    async (_title, respond, parseStatus) => {
      const { calls, fetchMock } = renderParsedEdit(PARSED_WISH);
      await findFormOf(PARSED_WISH);

      await pasteUrl(LINK_NEW);
      await waitForParseCalls(calls, 1);
      calls[0]?.respond(respond());
      await findStatus(text('ru', 'wishes.form.parseFailed'));

      expect(thumbnail()).toBeNull();
      expect((await storeField()).value).toBe('');
      save();

      const body = await savedBody(fetchMock);
      expect(body.url).toBe(LINK_NEW);
      expect(body.imageUrl).toBeNull();
      expect(body.store).toBeNull();
      expect(body.parseStatus).toBe(parseStatus);
      expect(body.title).toBe(PARSED_WISH.title);
    },
  );

  it.each<[string, string, string | null]>([
    ['поле магазина не тронуто', '', null],
    ['магазин введён во время разбора', '  Мой магазин ', 'Мой магазин'],
  ])(
    'T063, FR-006, FR-014, Edge Cases: замена ссылки и сохранение до ответа (%s) — PUT без картинки прежней ссылки, магазин — значение поля, parseStatus not_parsed',
    async (_title, typed, expectedStore) => {
      const { calls, fetchMock } = renderParsedEdit(PARSED_WISH);
      await findFormOf(PARSED_WISH);

      await pasteUrl(LINK_NEW);
      await waitForParseCalls(calls, 1);
      if (typed !== '') fireEvent.change(await storeField(), { target: { value: typed } });
      save();

      const body = await savedBody(fetchMock);
      expect(body.url).toBe(LINK_NEW);
      expect(body.imageUrl).toBeNull();
      expect(body.store).toBe(expectedStore);
      expect(body.parseStatus).toBe('not_parsed');
      expect(JSON.stringify(body)).not.toContain(OLD_IMAGE);
      expect(JSON.stringify(body)).not.toContain(PARSED_WISH.store ?? '');
    },
  );

  it.each<[string, boolean]>([
    ['с потерей фокуса', true],
    ['сразу сохранение', false],
  ])(
    'T063, AC-14, US4-2, FR-015: очистка ссылки (%s) — картинка и магазин очищены, «Магазин» недоступен, PUT с url, imageUrl, store null и parseStatus not_parsed',
    async (_title, blur) => {
      const { fetchMock } = renderParsedEdit(PARSED_WISH);
      await findFormOf(PARSED_WISH);

      fireEvent.change(await findField('wishes.form.url'), { target: { value: '' } });
      await waitFor(async () => {
        expect((await storeField()).disabled).toBe(true);
      });
      if (blur) {
        fireEvent.blur(await findField('wishes.form.url'));
        await waitFor(() => {
          expect(thumbnail()).toBeNull();
        });
        expect((await storeField()).value).toBe('');
      }
      save();

      const body = await savedBody(fetchMock);
      expect(body.url).toBeNull();
      expect(body.imageUrl).toBeNull();
      expect(body.store).toBeNull();
      expect(body.parseStatus).toBe('not_parsed');
      expect(parseRequests(fetchMock)).toHaveLength(0);
    },
  );

  it('T063, US4-4, ✅ Q-32, FR-003: желание F2 — вставка другой ссылки заполняет пустые поля, картинку и магазин; заполненное название не меняется', async () => {
    const { calls, fetchMock } = renderParsedEdit(LEGACY_WISH);
    await findFormOf(LEGACY_WISH);
    expect(thumbnail()).toBeNull();

    await pasteUrl(LINK_NEW);
    await waitForParseCalls(calls, 1);
    expect(calls[0]?.url).toBe(LINK_NEW);
    calls[0]?.respond(
      jsonResponse(200, {
        status: 'success',
        title: 'Новое название',
        price: '34990',
        currency: 'RUB',
        imageUrl: NEW_IMAGE,
        store: 'Новый магазин',
      }),
    );

    await waitFor(() => {
      expect(thumbnail()?.getAttribute('src')).toBe(NEW_IMAGE);
    });
    expect((await storeField()).value).toBe('Новый магазин');
    expect((await findField('wishes.form.title')).value).toBe(LEGACY_WISH.title);
    expect((await findField('wishes.form.price')).value).toBe('34990');
    expect((await findField('wishes.form.currency')).value).toBe('RUB');

    save();

    expect(await savedBody(fetchMock)).toEqual({
      title: LEGACY_WISH.title,
      description: null,
      url: LINK_NEW,
      price: '34990',
      currency: 'RUB',
      imageUrl: NEW_IMAGE,
      store: 'Новый магазин',
      parseStatus: 'success',
    });
  });
});

// F8 T033 · изменение желания выбранного профиля (specs/007-child-profiles/research.md, R-11;
// contracts/api.md, «Страницы web»; spec.md FR-009, FR-012, FR-041; US2 сценарий 1). Под
// `/profiles/:profileId` (`ProfileRoute`) W-3 и W-4 несут `X-Profile-Id`; после сохранения —
// переход на желание с префиксом, инвалидирован пул ребёнка. Данные вымышленные (C14).
describe('F8 T033 WishEditPage: выбранный профиль', () => {
  function ProfileRoutes() {
    return (
      <>
        <Routes>
          <Route path="/wishes" element={<p>{POOL}</p>} />
          <Route path="/wishes/:wishId" element={<p>{WISH_PAGE}</p>} />
          <Route path="/wishes/:wishId/edit" element={<WishEditPage />} />
          <Route path="/profiles/:profileId" element={<ProfileRoute />}>
            <Route path="wishes" element={<p>{POOL}</p>} />
            <Route path="wishes/:wishId" element={<p>{WISH_PAGE}</p>} />
            <Route path="wishes/:wishId/edit" element={<WishEditPage />} />
          </Route>
        </Routes>
        <LocationProbe />
      </>
    );
  }

  function renderProfileEdit(route: string, children = [CHILD]) {
    const result = renderWithProviders(<ProfileRoutes />, {
      route,
      me: MANAGER,
      handlers: {
        [CHILDREN_ROUTE]: childrenHandler(...children),
        [`GET /api/wishes/${WISH_ID}`]: () => jsonResponse(200, WISH),
        [`PUT /api/wishes/${WISH_ID}`]: () => jsonResponse(200, UPDATED),
      },
    });
    result.queryClient.setQueryData(wishesQueryKey(undefined), CACHED_POOL);
    result.queryClient.setQueryData(wishesQueryKey(CHILD.id), CACHED_POOL);
    return result;
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T033 FR-012, US2 сценарий 1: W-3 и W-4 со страницы ребёнка — с X-Profile-Id; переход на /profiles/<ребёнок>/wishes/:wishId; инвалидирован пул ребёнка, свой — нет', async () => {
    const { fetchMock, queryClient } = renderProfileEdit(
      `/profiles/${CHILD.id}/wishes/${WISH_ID}/edit`,
    );
    await findFilledForm();

    save();

    expect(await screen.findByText(WISH_PAGE)).toBeDefined();
    expect(currentPath()).toBe(`/profiles/${CHILD.id}/wishes/${WISH_ID}`);
    expect(profileHeaderOf(requestsTo(fetchMock, 'PUT', `/api/wishes/${WISH_ID}`)[0])).toBe(
      CHILD.id,
    );
    expectProfileHeader(fetchMock, CHILD.id);
    expect(queryClient.getQueryState(wishesQueryKey(CHILD.id))?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(wishesQueryKey(undefined))?.isInvalidated).toBe(false);
  });

  it('F8 T033 FR-009: на странице изменения желания ребёнка — метка с его именем', async () => {
    renderProfileEdit(`/profiles/${CHILD.id}/wishes/${WISH_ID}/edit`);

    await findProfileLabel(text('ru', 'profiles.label'), CHILD.displayName);
  });

  it('F8 T033 FR-011: своё желание — W-3, W-4 без X-Profile-Id, переход на /wishes/:wishId', async () => {
    const { fetchMock } = renderProfileEdit(`/wishes/${WISH_ID}/edit`);
    await findFilledForm();

    save();

    expect(await screen.findByText(WISH_PAGE)).toBeDefined();
    expect(currentPath()).toBe(`/wishes/${WISH_ID}`);
    expectProfileHeader(fetchMock, null);
  });

  it('F8 T033 FR-009, I1: без управляемых детей метки нет', async () => {
    renderProfileEdit(`/wishes/${WISH_ID}/edit`, []);

    await findFilledForm();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expectNoProfileLabel(text('ru', 'profiles.label'));
  });
});
