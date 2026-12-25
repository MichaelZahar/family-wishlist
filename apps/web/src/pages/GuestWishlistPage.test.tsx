import {
  sharedWishlistPageSchema,
  type Me,
  type SharedWishlistPage,
} from '@family-wishlist/shared';
import { focusManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { createRef, useImperativeHandle, type Ref } from 'react';
import { useLocation, useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppRoutes } from '../App';
import i18n from '../i18n';
import {
  availableView,
  bearerOf,
  closedView,
  dateTimeText,
  expectNotInAttributes,
  GUEST_RESERVATION_PATH,
  GUEST_RESERVATION_ROUTE,
  GUEST_RESERVE_PATH,
  GUEST_RESERVE_ROUTE,
  guestReservationHandler,
  OWN_TOKEN,
  record,
  RESERVED_PATH,
  RESERVED_ROUTE,
  reservedResponse,
  SECOND_OWN_TOKEN,
  seedRecords,
  storedRecords,
  TOKEN_FORMAT,
  viewResponse,
  type StoredRecord,
} from '../test/guest-reservations';
import {
  allRequests,
  deferredResponse,
  expectBidiIsolated,
  expectNotInMarkup,
  expectNotPersisted,
  findAlert,
  jsonBody,
  removeClipboard,
  requestsTo,
  resetWindowLocation,
  respondInOrder,
  setWindowLocation,
  stubClipboard,
  text,
  visibleText,
  writeRequests,
  type Language,
  type SentRequest,
} from '../test/page';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  type FetchHandler,
  type FetchHandlers,
} from '../test/render';
import {
  makeReminder,
  refocusWindow,
  REMINDERS_PATH,
  REMINDERS_ROUTE,
  remindersHandler,
} from '../test/reminders';
import { noContentResponse } from '../test/reservations';

// F5 T045 · User Story 3, гостевая страница `/s#<token>` (specs/006-wishlist-access/contracts/api.md,
// «Страницы web» → `/s`, «Ключи i18n», G-1; research.md R-5, R-6, R-15, R-17, S-6, S-11, S-12, U2;
// FR-018, FR-024, FR-026, FR-031). Страница рендерится через `AppRoutes` (`apps/web/src/App.tsx`):
// тест проверяет и маршрут — `/s` вне `RequireAuth`, `RequireGuest`, `SessionLayout`, с
// `caseSensitive`. Модуль страницы — `apps/web/src/pages/GuestWishlistPage.tsx` (T049); до T049
// маршрута `/s` нет, `*` уводит на `/login` — тесты падают.
//
// Токен и данные — заведомо фиктивные (C14).

const TOKEN = 'fake-guest-token-AAAAAAAAAAAAAAAAAAAAAAAAAA';
const OTHER_TOKEN = 'fake-guest-token-BBBBBBBBBBBBBBBBBBBBBBBBBB';
const G1_PATH = '/api/public/wishlist';
const G1_ROUTE = `GET ${G1_PATH}`;
const PUBLIC_KEY = ['public-wishlist'] as const;

const PAGE: SharedWishlistPage = sharedWishlistPageSchema.parse({
  wishlist: {
    title: 'На день рождения',
    ownerDisplayName: 'Анна',
    event: { title: 'День рождения Анны', date: '2027-03-01', yearly: false },
  },
  wishes: [
    {
      id: '00000000-0000-4000-8000-000000000a11',
      title: 'Наушники',
      description: 'Беспроводные',
      url: 'https://shop.example.test/item/1',
      price: '12990.00',
      currency: 'RUB',
      imageUrl: null,
      store: 'Магазин',
    },
    {
      id: '00000000-0000-4000-8000-000000000a12',
      title: 'Книга',
      description: null,
      url: null,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
    },
  ],
  nextCursor: null,
});

const OTHER_PAGE: SharedWishlistPage = sharedWishlistPageSchema.parse({
  wishlist: { title: 'Новоселье', ownerDisplayName: 'Борис', event: null },
  wishes: [],
  nextCursor: null,
});

// Пути и ссылки приложения, которых на гостевой странице нет (навигация `Layout`, данные семьи).
const APP_PATHS = ['/', '/wishes', '/wishlists', '/events', '/invitations', '/settings', '/login'];

// Проба роутера рядом с `AppRoutes`: путь (без фрагмента — токен в разметку не попадает) и
// навигация внутри приложения без события `hashchange` (S-12).
const navigateInApp = createRef<NavigateFunction>();

function RouterProbe({ ref }: { ref: Ref<NavigateFunction> }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  useImperativeHandle(ref, () => navigate, [navigate]);
  return <output data-testid="pathname">{pathname}</output>;
}

interface RenderOptions {
  me?: Me | null;
  g1?: FetchHandler;
  handlers?: FetchHandlers;
}

function renderGuest(
  route: string,
  { me = null, g1 = () => jsonResponse(200, PAGE), handlers = {} }: RenderOptions = {},
) {
  // Предусловие: фиктивные токены — формат R-4, 43 символа base64url.
  expect(TOKEN).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(OTHER_TOKEN).toMatch(/^[A-Za-z0-9_-]{43}$/);
  // Фрагмент задан и роутеру, и окну: страница читает `hash` любым из двух способов.
  setWindowLocation(route);
  return renderWithProviders(
    <>
      <AppRoutes />
      <RouterProbe ref={navigateInApp} />
    </>,
    { route, me, handlers: { [G1_ROUTE]: g1, ...handlers } },
  );
}

function g1Requests(fetchMock: Parameters<typeof allRequests>[0]): SentRequest[] {
  return requestsTo(fetchMock, 'GET', G1_PATH);
}

function stubBrowserLanguages(languages: readonly string[]): void {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(languages);
}

// Очередь микрозадач, таймеров и эффектов React отработала.
async function settle(ms = 20): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function ownerText(language: Language, name: string): string {
  return text(language, 'shared.owner').replace('{{name}}', name);
}

function pathname(): string {
  return screen.getByTestId('pathname').textContent;
}

// Ссылки на пути приложения (начинаются с `/`), кроме разрешённых.
function internalLinks(allowed: readonly string[] = []): string[] {
  return Array.from(document.querySelectorAll('a[href]'))
    .map((link) => link.getAttribute('href') ?? '')
    .filter((href) => href.startsWith('/') && !allowed.includes(href));
}

async function findInvalidPage(language: Language = 'ru'): Promise<void> {
  expect(await screen.findByText(text(language, 'guest.invalid.title'))).toBeDefined();
  expect(screen.getByText(text(language, 'guest.invalid.text'))).toBeDefined();
}

describe('GuestWishlistPage /s', () => {
  beforeEach(async () => {
    stubBrowserLanguages(['ru-RU', 'ru']);
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    resetWindowLocation();
    vi.restoreAllMocks();
    focusManager.setFocused(undefined);
  });

  it('F5 T045 AC-5, FR-010, FR-018, R-17: /s#<token> — один G-1 с Authorization: Bearer, credentials: omit, cache: no-store; название, имя владельца, событие и желания', async () => {
    const { fetchMock } = renderGuest(`/s#${TOKEN}`);

    expect(
      await screen.findByRole('heading', { level: 1, name: 'На день рождения' }),
    ).toBeDefined();
    const body = visibleText(document.body.textContent);
    expect(body).toContain(ownerText('ru', 'Анна'));
    expect(body).toContain('День рождения Анны');
    expect(screen.getByText('Наушники')).toBeDefined();
    expect(screen.getByText('Книга')).toBeDefined();

    const requests = g1Requests(fetchMock);
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request?.url.search).toBe('');
    expect(new Headers(request?.init.headers).get('Authorization')).toBe(`Bearer ${TOKEN}`);
    expect(request?.init.credentials).toBe('omit');
    expect(request?.init.cache).toBe('no-store');
    expect(writeRequests(fetchMock)).toEqual([]);
    expect(pathname()).toBe('/s');
  });

  it('F5 T045 FR-018, R-15, R-6: токена нет ни в одном адресе запроса; токен — только в заголовке G-1; GET /api/me без токена', async () => {
    const { fetchMock } = renderGuest(`/s#${TOKEN}`);
    await screen.findByText('Наушники');

    for (const request of allRequests(fetchMock)) {
      const key = `${request.method} ${request.url.pathname}`;
      expect(request.url.href, key).not.toContain(TOKEN);
      const body = typeof request.init.body === 'string' ? request.init.body : '';
      expect(body, key).not.toContain(TOKEN);
      if (key === G1_ROUTE) continue;
      expect(JSON.stringify([...new Headers(request.init.headers).entries()]), key).not.toContain(
        TOKEN,
      );
    }
    for (const request of requestsTo(fetchMock, 'GET', '/api/me')) {
      expect(new Headers(request.init.headers).has('Authorization')).toBe(false);
    }
  });

  it("F5 T045 R-15, R-17: ключ кэша G-1 — ['public-wishlist'] без токена; токена нет в localStorage, sessionStorage, cookie, кэше запросов и разметке", async () => {
    const { queryClient } = renderGuest(`/s#${TOKEN}`);
    await screen.findByText('Наушники');

    const keys = queryClient
      .getQueryCache()
      .getAll()
      .map((query) => JSON.stringify(query.queryKey));
    expect(keys).toContain(JSON.stringify(PUBLIC_KEY));
    expect(keys.join('\n')).not.toContain(TOKEN);
    expectNotPersisted(TOKEN, queryClient);
    expectNotInMarkup(TOKEN);
    expect(
      JSON.stringify(
        queryClient
          .getMutationCache()
          .getAll()
          .map((mutation) => mutation.state),
      ),
    ).not.toContain(TOKEN);
  });

  it('F5 T045 R-17: refetchOnWindowFocus: false — возврат во вкладку не повторяет G-1', async () => {
    const { fetchMock } = renderGuest(`/s#${TOKEN}`);
    await screen.findByText('Наушники');
    expect(g1Requests(fetchMock)).toHaveLength(1);

    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await settle();

    expect(g1Requests(fetchMock)).toHaveLength(1);
  });

  it('F5 T045 R-17: повторов G-1 при ошибке нет — 500 даёт один запрос и текст ошибки', async () => {
    const { fetchMock } = renderGuest(`/s#${TOKEN}`, {
      g1: () => errorResponse(500, 'INTERNAL_ERROR'),
    });

    expect(await screen.findByText(text('ru', 'errors.generic'))).toBeDefined();
    await settle(50);
    expect(g1Requests(fetchMock)).toHaveLength(1);
    expect(screen.queryByText('Наушники')).toBeNull();
    expectNotInMarkup(TOKEN);
  });

  it("F5 T045 S-12, R-17: смена useLocation().hash переходом внутри приложения (без hashchange) удаляет кэш ['public-wishlist']; новый G-1 — с новым токеном, прежние данные не показываются", async () => {
    const second = deferredResponse();
    let calls = 0;
    const { fetchMock, queryClient } = renderGuest(`/s#${TOKEN}`, {
      g1: () => {
        calls += 1;
        return calls === 1 ? jsonResponse(200, PAGE) : second.promise;
      },
    });
    await screen.findByText('Наушники');
    const hashchange = vi.fn();
    window.addEventListener('hashchange', hashchange);

    await act(async () => {
      await navigateInApp.current?.(`/s#${OTHER_TOKEN}`);
    });

    await waitFor(() => {
      expect(g1Requests(fetchMock)).toHaveLength(2);
    });
    expect(hashchange).not.toHaveBeenCalled();
    window.removeEventListener('hashchange', hashchange);
    const latest = g1Requests(fetchMock)[1];
    expect(new Headers(latest?.init.headers).get('Authorization')).toBe(`Bearer ${OTHER_TOKEN}`);
    // Кэш прежнего токена удалён: пока новый ответ не пришёл, данных прежнего вишлиста нет.
    expect(screen.queryByText('Наушники')).toBeNull();
    expect(screen.queryByRole('heading', { level: 1, name: 'На день рождения' })).toBeNull();
    expect(JSON.stringify(queryClient.getQueryData(PUBLIC_KEY) ?? null)).not.toContain('Наушники');

    second.resolve(jsonResponse(200, OTHER_PAGE));
    expect(await screen.findByRole('heading', { level: 1, name: 'Новоселье' })).toBeDefined();
    expect(screen.queryByText('Наушники')).toBeNull();
    expectNotPersisted(OTHER_TOKEN, queryClient);
  });

  it("F5 T045 S-12, U2: переход внутри приложения на /s#abc — страница guest.invalid.*, кэш ['public-wishlist'] удалён, нового G-1 нет", async () => {
    const { fetchMock, queryClient } = renderGuest(`/s#${TOKEN}`);
    await screen.findByText('Наушники');

    await act(async () => {
      await navigateInApp.current?.('/s#abc');
    });

    await findInvalidPage();
    expect(screen.queryByText('Наушники')).toBeNull();
    expect(queryClient.getQueryData(PUBLIC_KEY)).toBeUndefined();
    await settle();
    expect(g1Requests(fetchMock)).toHaveLength(1);
  });

  it.each(['ru', 'en'] as const)(
    'F5 T045 FR-024, R-17: 404 G-1 — guest.invalid.title и guest.invalid.text, данных вишлиста нет (%s)',
    async (language) => {
      stubBrowserLanguages(language === 'ru' ? ['ru-RU'] : ['en-US']);
      await i18n.changeLanguage(language);
      const { fetchMock } = renderGuest(`/s#${TOKEN}`, {
        g1: () => errorResponse(404, 'NOT_FOUND'),
      });

      await findInvalidPage(language);
      expect(screen.queryByRole('heading', { level: 1, name: 'На день рождения' })).toBeNull();
      expect(screen.queryByText(text(language, 'errors.notFound'))).toBeNull();
      expect(g1Requests(fetchMock)).toHaveLength(1);
      expectNotInMarkup(TOKEN);
      expect(pathname()).toBe('/s');
    },
  );

  it('F5 T045 FR-024, «Страницы web»: 404 следующей страницы — guest.invalid.*, загруженные желания скрываются; запрос следующей страницы — ?cursor=, токен в заголовке', async () => {
    let calls = 0;
    const { fetchMock } = renderGuest(`/s#${TOKEN}`, {
      g1: () => {
        calls += 1;
        return calls === 1
          ? jsonResponse(200, { ...PAGE, nextCursor: 'cursor-next-1' })
          : errorResponse(404, 'NOT_FOUND');
      },
    });
    await screen.findByText('Наушники');

    fireEvent.click(
      await screen.findByRole('button', { name: text('ru', 'shared.view.loadMore') }),
    );

    await findInvalidPage();
    expect(screen.queryByText('Наушники')).toBeNull();
    expect(screen.queryByText('Книга')).toBeNull();
    const requests = g1Requests(fetchMock);
    expect(requests).toHaveLength(2);
    expect([...(requests[1]?.url.searchParams.entries() ?? [])]).toEqual([
      ['cursor', 'cursor-next-1'],
    ]);
    expect(requests[1]?.url.href).not.toContain(TOKEN);
    expect(new Headers(requests[1]?.init.headers).get('Authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it.each([
    ['/s', 'без фрагмента'],
    ['/s#', 'пустой фрагмент'],
    ['/s#abc', 'короткий фрагмент'],
    [`/s#${TOKEN.slice(1)}`, '42 символа'],
    [`/s#${TOKEN}A`, '44 символа'],
    [`/s#${TOKEN.slice(0, 42)}=`, 'символ ='],
    [`/s#${TOKEN.slice(0, 42)}+`, 'символ +'],
    [`/s#${TOKEN.slice(0, 42)}.`, 'символ .'],
    [`/s#token=${TOKEN}`, 'формат token=…'],
  ])(
    'F5 T045 U2, S-12, R-17: %s (%s) — страница guest.invalid.*, G-1 не вызван, переадресации нет',
    async (route) => {
      const { fetchMock } = renderGuest(route);

      await findInvalidPage();
      await settle();
      expect(g1Requests(fetchMock)).toHaveLength(0);
      expect(pathname()).toBe('/s');
      expect(writeRequests(fetchMock)).toEqual([]);
    },
  );

  it('F5 T045 S-11: фрагмент, ломающий разбор (%-последовательность), — guest.invalid.*; токена нет в разметке и в console', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { fetchMock } = renderGuest(`/s#${TOKEN}%E0%A4%A`);

    await findInvalidPage();
    await settle();
    expect(g1Requests(fetchMock)).toHaveLength(0);
    expectNotInMarkup(TOKEN);
    const logged = [...consoleError.mock.calls, ...consoleWarn.mock.calls]
      .flat()
      .map((value) =>
        value instanceof Error ? `${value.message}\n${value.stack ?? ''}` : String(value),
      )
      .join('\n');
    expect(logged).not.toContain(TOKEN);
  });

  it.each([
    [404, 'NOT_FOUND'],
    [429, 'RATE_LIMITED'],
    [500, 'INTERNAL_ERROR'],
  ] as const)(
    'F5 T045 S-11, R-15: ответ G-1 %i — текст ошибки страницы /s без токена; токена нет в разметке',
    async (status, code) => {
      const { fetchMock } = renderGuest(`/s#${TOKEN}`, { g1: () => errorResponse(status, code) });
      const shown = {
        404: 'guest.invalid.title',
        429: 'errors.rateLimited',
        500: 'errors.generic',
      }[status];

      const message = await screen.findByText(text('ru', shown));
      expect(message.textContent).not.toContain(TOKEN);
      await settle();
      expect(g1Requests(fetchMock)).toHaveLength(1);
      expect(pathname()).toBe('/s');
      expectNotInMarkup(TOKEN);
    },
  );

  it.each(['ru', 'en'] as const)(
    'F5 T045 FR-029, R-17: 429 G-1 — errors.rateLimited; данных вишлиста и guest.invalid.* нет (%s)',
    async (language) => {
      stubBrowserLanguages(language === 'ru' ? ['ru-RU'] : ['en-US']);
      await i18n.changeLanguage(language);
      renderGuest(`/s#${TOKEN}`, { g1: () => errorResponse(429, 'RATE_LIMITED') });

      expect(await screen.findByText(text(language, 'errors.rateLimited'))).toBeDefined();
      expect(screen.queryByText(text(language, 'guest.invalid.title'))).toBeNull();
      expect(screen.queryByText('Наушники')).toBeNull();
    },
  );

  it('F5 T045 S-6: /S#<токен> — не гостевая страница, G-1 нет; /s#<токен> — гостевая (маршрут чувствителен к регистру)', async () => {
    // Контроль: строчная `/s` — гостевая страница с G-1.
    const lower = renderGuest(`/s#${TOKEN}`);
    await screen.findByText('Наушники');
    expect(g1Requests(lower.fetchMock)).toHaveLength(1);
    cleanup();
    resetWindowLocation();

    const upper = renderGuest(`/S#${TOKEN}`);
    await settle(50);

    expect(g1Requests(upper.fetchMock)).toHaveLength(0);
    expect(screen.queryByText('Наушники')).toBeNull();
    expect(screen.queryByText(text('ru', 'guest.invalid.title'))).toBeNull();
    expect(pathname()).not.toBe('/S');
  });

  it('F5 T045 AC-14, FR-026, R-6: GET /api/me вернул Me — подсказка guest.openInApp ссылкой на /shared; интерфейс тот же', async () => {
    renderGuest(`/s#${TOKEN}`, { me: makeMe() });
    await screen.findByText('Наушники');

    const hint = await screen.findByRole('link', { name: text('ru', 'guest.openInApp') });
    expect(hint.getAttribute('href')).toBe('/shared');
    expect(internalLinks(['/shared'])).toEqual([]);
    expect(document.querySelector('nav')).toBeNull();
    expect(pathname()).toBe('/s');
  });

  // F15 T031 (specs/008-event-reminders/spec.md FR-032; research.md, R-9): гостевая страница
  // напоминаний не запрашивает, в том числе у вошедшего. Контроль — переход в приложение.
  it.each<[string, Me | null]>([
    ['без сессии', null],
    ['с сессией', makeMe()],
  ])(
    'F15 T031 FR-032, US2.8: /s %s — запроса RM-1 нет, в том числе после возврата фокуса',
    async (_title, me) => {
      const { fetchMock } = renderGuest(`/s#${TOKEN}`, {
        me,
        handlers: {
          [REMINDERS_ROUTE]: remindersHandler(makeReminder()),
          'GET /api/shared-wishlists': () => jsonResponse(200, { wishlists: [], nextCursor: null }),
          'GET /api/family/children': () => jsonResponse(200, { children: [] }),
        },
      });
      await screen.findByText('Наушники');
      if (me) await screen.findByRole('link', { name: text('ru', 'guest.openInApp') });
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await settle(50);
      expect(requestsTo(fetchMock, 'GET', REMINDERS_PATH)).toEqual([]);

      if (!me) return;
      fireEvent.click(screen.getByRole('link', { name: text('ru', 'guest.openInApp') }));
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET', REMINDERS_PATH)).toHaveLength(1);
      });
    },
  );

  it('F5 T045 R-6: GET /api/me — 401 — подсказки guest.openInApp нет', async () => {
    const { fetchMock } = renderGuest(`/s#${TOKEN}`, { me: null });
    await screen.findByText('Наушники');
    await waitFor(() => {
      expect(requestsTo(fetchMock, 'GET', '/api/me').length).toBeGreaterThan(0);
    });
    await settle();

    expect(screen.queryByText(text('ru', 'guest.openInApp'))).toBeNull();
    expect(document.querySelector('a[href="/shared"]')).toBeNull();
  });

  it('F5 T045 AC-5, R-6, R-17: без сессии — навигации приложения и ссылок на данные семьи нет, переадресации на /login нет', async () => {
    renderGuest(`/s#${TOKEN}`, { me: null });
    await screen.findByText('Наушники');
    await settle(50);

    expect(pathname()).toBe('/s');
    expect(document.querySelector('nav')).toBeNull();
    expect(internalLinks()).toEqual([]);
    for (const path of APP_PATHS) {
      expect(document.querySelector(`a[href="${path}"]`)).toBeNull();
    }
    expect(screen.queryByLabelText(text('ru', 'login.email'))).toBeNull();
    expect(screen.queryByText(text('ru', 'nav.shared'))).toBeNull();
  });

  it('F5 T045 R-6, R-17: с сессией — тоже без навигации приложения и без переадресации', async () => {
    renderGuest(`/s#${TOKEN}`, { me: makeMe() });
    await screen.findByText('Наушники');
    await settle(50);

    expect(pathname()).toBe('/s');
    expect(document.querySelector('nav')).toBeNull();
    expect(screen.queryByText(text('ru', 'nav.wishlists'))).toBeNull();
  });

  it.each([
    [['de-DE', 'de'], 'ru', 'en'],
    [['ru-RU', 'ru'], 'en', 'ru'],
    [['en-US'], 'ru', 'en'],
  ] as const)(
    'F5 T045 FR-031, R-17: navigator.languages %j, язык до открытия %s — интерфейс %s',
    async (languages, before, expected) => {
      stubBrowserLanguages(languages);
      await i18n.changeLanguage(before);
      renderGuest('/s');

      await findInvalidPage(expected);
      await waitFor(() => {
        expect(i18n.language).toBe(expected);
      });
    },
  );

  it('F5 T045 FR-031, R-6: язык профиля вошедшего не применяется — navigator.languages de-DE, профиль ru — интерфейс en', async () => {
    stubBrowserLanguages(['de-DE']);
    await i18n.changeLanguage('ru');
    const me = makeMe();
    renderGuest(`/s#${TOKEN}`, { me: { ...me, profile: { ...me.profile, language: 'ru' } } });

    expect(await screen.findByRole('link', { name: text('en', 'guest.openInApp') })).toBeDefined();
    expect(visibleText(document.body.textContent)).toContain(ownerText('en', 'Анна'));
    expect(i18n.language).toBe('en');
  });

  it('F5 T045 FR-031, R-17: даты и цены — Intl по navigator.languages[0] (de-DE), интерфейс en', async () => {
    stubBrowserLanguages(['de-DE', 'de']);
    renderGuest(`/s#${TOKEN}`);
    await screen.findByText('Наушники');

    const body = visibleText(document.body.textContent);
    expect(body).toContain(ownerText('en', 'Анна'));
    // `Price` по de-DE: разделитель тысяч — точка, дробной части — запятая, код валюты после числа.
    expect(body).toContain('12.990,00 RUB');
    expect(body).not.toContain('RUB 12,990.00');
    // `EventDate` по de-DE.
    expect(body).toContain('1. März 2027');
    expect(body).not.toContain('March 1, 2027');
  });
});

// F5 T065 · User Story 7, «Показать ещё» на гостевой странице `/s` (FR-036; contracts/api.md,
// «Страницы web» → `/s`: как `/shared/:wishlistId`; склейка страниц без повторов по `id`,
// последнее вхождение; F4 R-5; R-5, R-17). Следующая страница G-1 — `?cursor=<nextCursor>`, токен —
// только в заголовке. `404` следующей страницы — тест T045 выше. Токен и данные фиктивные (C14).
describe('GuestWishlistPage /s F5 T065: следующие страницы (FR-036)', () => {
  const CURSOR_1 = 'g1-cursor-1';
  const CURSOR_2 = 'g1-cursor-2';
  const HEADER = { title: 'Большой вишлист', ownerDisplayName: 'Анна', event: null };

  function wish(n: number, title: string) {
    return {
      id: `00000000-0000-4000-8000-000000000b${String(n).padStart(2, '0')}`,
      title,
      description: null,
      url: null,
      price: null,
      currency: null,
      imageUrl: null,
      store: null,
    };
  }

  const HEADPHONES = wish(11, 'Наушники');
  const BOOK = wish(12, 'Книга');
  const KETTLE = wish(13, 'Чайник');
  const LAMP = wish(14, 'Лампа');
  const ALL = [HEADPHONES, BOOK, KETTLE, LAMP];

  function page(wishes: ReturnType<typeof wish>[], nextCursor: string | null): SharedWishlistPage {
    return sharedWishlistPageSchema.parse({ wishlist: HEADER, wishes, nextCursor });
  }

  function titles(): string[] {
    return screen
      .getAllByRole('listitem')
      .map((item) => ALL.find((one) => item.textContent.includes(one.title))?.title ?? '');
  }

  function queryLoadMore(language: Language = 'ru'): HTMLElement | null {
    return screen.queryByRole('button', { name: text(language, 'shared.view.loadMore') });
  }

  function cursorRequest(request: SentRequest | undefined, cursor: string): void {
    expect([...(request?.url.searchParams.entries() ?? [])]).toEqual([['cursor', cursor]]);
    expect(request?.url.href).not.toContain(TOKEN);
    expect(new Headers(request?.init.headers).get('Authorization')).toBe(`Bearer ${TOKEN}`);
    expect(request?.init.credentials).toBe('omit');
  }

  beforeEach(async () => {
    stubBrowserLanguages(['ru-RU', 'ru']);
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    resetWindowLocation();
    vi.restoreAllMocks();
  });

  it.each(['ru', 'en'] as const)(
    'F5 T065 FR-036: при nextCursor — кнопка shared.view.loadMore; нажатие — G-1 с cursor и токеном в заголовке, желания добавлены под загруженными; при nextCursor: null кнопки нет (%s)',
    async (language) => {
      stubBrowserLanguages(language === 'ru' ? ['ru-RU'] : ['en-US']);
      await i18n.changeLanguage(language);
      const { fetchMock } = renderGuest(`/s#${TOKEN}`, {
        g1: respondInOrder(
          () => jsonResponse(200, page([HEADPHONES, BOOK], CURSOR_1)),
          () => jsonResponse(200, page([KETTLE, LAMP], null)),
        ),
      });
      await screen.findByText(HEADPHONES.title);

      fireEvent.click(
        await screen.findByRole('button', { name: text(language, 'shared.view.loadMore') }),
      );

      await screen.findByText(LAMP.title);
      expect(titles()).toEqual([HEADPHONES.title, BOOK.title, KETTLE.title, LAMP.title]);
      const requests = g1Requests(fetchMock);
      expect(requests).toHaveLength(2);
      expect(requests[0]?.url.search).toBe('');
      cursorRequest(requests[1], CURSOR_1);
      await waitFor(() => {
        expect(queryLoadMore(language)).toBeNull();
      });
      expect(writeRequests(fetchMock)).toEqual([]);
      expectNotInMarkup(TOKEN);
    },
  );

  it('F5 T065 FR-036: во время загрузки кнопка shared.view.loadMore недоступна, повторного G-1 нет; после ответа с nextCursor — доступна и запрашивает его', async () => {
    const second = deferredResponse();
    const { fetchMock } = renderGuest(`/s#${TOKEN}`, {
      g1: respondInOrder(
        () => jsonResponse(200, page([HEADPHONES], CURSOR_1)),
        () => second.promise,
        () => jsonResponse(200, page([KETTLE], null)),
      ),
    });
    await screen.findByText(HEADPHONES.title);

    const button = await screen.findByRole('button', {
      name: text('ru', 'shared.view.loadMore'),
    });
    expect(button).toBeInstanceOf(HTMLButtonElement);
    fireEvent.click(button);

    await waitFor(() => {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    });
    fireEvent.click(button);
    await settle();
    expect(g1Requests(fetchMock)).toHaveLength(2);

    second.resolve(jsonResponse(200, page([BOOK], CURSOR_2)));
    await screen.findByText(BOOK.title);
    await waitFor(() => {
      expect((button as HTMLButtonElement).disabled).toBe(false);
    });

    fireEvent.click(button);
    await screen.findByText(KETTLE.title);
    const requests = g1Requests(fetchMock);
    expect(requests).toHaveLength(3);
    cursorRequest(requests[2], CURSOR_2);
    expect(titles()).toEqual([HEADPHONES.title, BOOK.title, KETTLE.title]);
  });

  it('F5 T065 FR-036, F4 R-5: желание, пришедшее повторно на следующей странице, показано один раз — на последнем месте', async () => {
    renderGuest(`/s#${TOKEN}`, {
      g1: respondInOrder(
        () => jsonResponse(200, page([HEADPHONES, BOOK, KETTLE], CURSOR_1)),
        () => jsonResponse(200, page([LAMP, BOOK], null)),
      ),
    });
    await screen.findByText(HEADPHONES.title);

    fireEvent.click(
      await screen.findByRole('button', { name: text('ru', 'shared.view.loadMore') }),
    );

    await screen.findByText(LAMP.title);
    await waitFor(() => {
      expect(titles()).toEqual([HEADPHONES.title, KETTLE.title, LAMP.title, BOOK.title]);
    });
    expect(screen.getAllByText(BOOK.title)).toHaveLength(1);
  });
});

// F6 T052 · гостевая бронь на `/s` (specs/010-reservations/spec.md US2.6, US3.1–US3.3, US3.7, US3.9,
// US3.12, US6.1, FR-016, FR-023, FR-024, FR-028…FR-030, SC-005; contracts/api.md, «Страницы web»,
// «Итог действия и фокус»; research.md, R-3, R-12, S-2, S-4, S-5; plan.md, РК-6). Реализует T059.
// Страница `/s/reservation` и отмена G-5 — US6. `localStorage` недоступен —
// `GuestWishlistPage.fallback.test.tsx`. Токены и данные фиктивные (C14).
//
// Разметка, которую ищут тесты: блок броней — ближайший общий предок кнопки раскрытия
// (`aria-expanded`) и её предупреждения; бронь блока — `<li>`.
describe('GuestWishlistPage /s F6 T052: гостевая бронь', () => {
  const KETTLE = '00000000-0000-4000-8000-000000000f21';
  const BLANKET = '00000000-0000-4000-8000-000000000f22';
  // Желание другого вишлиста: в списке страницы его нет.
  const ELSEWHERE = '00000000-0000-4000-8000-000000000f29';
  const GUEST_NAME = 'Гость-образец';

  function wish(id: string, title: string) {
    return {
      id,
      title,
      description: null,
      url: null,
      price: null,
      currency: null,
      imageUrl: `https://img.example.test/${id.slice(-2)}.jpg`,
      store: null,
    };
  }
  function wishlistPage(...wishes: ReturnType<typeof wish>[]): Response {
    return jsonResponse(
      200,
      sharedWishlistPageSchema.parse({
        wishlist: { title: 'Для дома', ownerDisplayName: 'Анна', event: null },
        wishes,
        nextCursor: null,
      }),
    );
  }
  const TWO = () => wishlistPage(wish(KETTLE, 'Чайник'), wish(BLANKET, 'Плед'));

  beforeEach(async () => {
    window.localStorage.clear();
    stubBrowserLanguages(['ru-RU', 'ru']);
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    window.localStorage.clear();
    removeClipboard();
    resetWindowLocation();
    vi.restoreAllMocks();
    focusManager.setFocused(undefined);
  });

  type FetchMock = Parameters<typeof allRequests>[0];

  const sent = (fetchMock: FetchMock, path: string) =>
    allRequests(fetchMock).filter(({ url }) => url.pathname === path);
  const counts = (fetchMock: FetchMock) => ({
    g1: sent(fetchMock, G1_PATH).length,
    g2: sent(fetchMock, RESERVED_PATH).length,
    g3: sent(fetchMock, GUEST_RESERVE_PATH).length,
    g4: sent(fetchMock, GUEST_RESERVATION_PATH).length,
  });

  function t(key: string): string {
    return text(i18n.language as Language, key);
  }

  function reserveLabel(title: string): string {
    return t('reservations.reserveLabel').replace('{{title}}', title);
  }

  // Строка желания вишлиста — `<li>` с картинкой: у броней блока картинки нет.
  function row(title: string): HTMLElement {
    const found = Array.from(document.querySelectorAll<HTMLElement>('li.shared-wish-row')).find(
      (item) => item.querySelector('.wish-title')?.textContent === title,
    );
    if (!found) throw new Error(`Нет строки желания «${title}»`);
    return found;
  }

  function buttonNames(container: HTMLElement): string[] {
    return within(container)
      .queryAllByRole('button')
      .map((button) => button.getAttribute('aria-label') ?? button.textContent);
  }

  function rowState(title: string): string[] {
    return ['reservations.mine', 'reservations.taken'].filter(
      (key) => within(row(title)).queryByText(t(key)) !== null,
    );
  }

  // Итог действия — в `role="status"` страницы вне строк желаний; `<output>` пробы — вне `main`.
  function pageStatus(): string {
    return screen
      .getAllByRole('status')
      .filter((element) => element.closest('main') && !element.closest('li'))
      .map((element) => element.textContent)
      .join('');
  }

  function blockToggle(): HTMLElement {
    return screen.getByRole('button', { name: t('reservations.guest.browserList') });
  }

  function block(): HTMLElement {
    let node = blockToggle().parentElement;
    while (node && !node.textContent.includes(t('reservations.guest.ownerWarning'))) {
      node = node.parentElement;
    }
    if (!node) throw new Error('У блока броней нет предупреждения');
    return node;
  }

  function showTaken(): void {
    fireEvent.click(screen.getByRole('button', { name: t('reservations.guest.showTaken') }));
  }

  // Разметка без значений `useId`: счётчик React общий для всех рендеров файла.
  function markup(element: Element = screen.getByRole('main')): string {
    return element.outerHTML.replace(/_r_[0-9a-z]+_/g, 'id');
  }

  async function renderTwo(options: RenderOptions = {}) {
    const result = renderGuest(`/s#${TOKEN}`, { g1: TWO, ...options });
    await screen.findByText('Чайник');
    await settle();
    return result;
  }

  // Форма открыта, имя введено, отправлено; фокус — на кнопке отправки.
  async function submitReservation(title: string, name = GUEST_NAME): Promise<void> {
    fireEvent.click(await within(row(title)).findByRole('button', { name: reserveLabel(title) }));
    const input = within(row(title)).getByLabelText(t('reservations.guest.name'));
    fireEvent.change(input, { target: { value: name } });
    const submit = input.closest('form')?.querySelector<HTMLButtonElement>('[type="submit"]');
    if (!submit) throw new Error('В форме нет кнопки отправки');
    submit.focus();
    fireEvent.click(submit);
  }

  function linkField(container: HTMLElement): HTMLInputElement {
    return within(container).getByLabelText<HTMLInputElement>(t('reservations.guest.linkLabel'));
  }

  function personalLink(token: string): string {
    return `${window.location.origin}/s/reservation#${token}`;
  }

  async function expectFocusOn(find: () => HTMLElement): Promise<void> {
    await waitFor(() => {
      expect(document.activeElement).toBe(find());
    });
    await settle();
    expect(document.activeElement).toBe(find());
  }

  const signedOut: [string, FetchHandler] = ['401', () => errorResponse(401, 'UNAUTHENTICATED')];
  // Вход определён как «вошёл» или не определён (S-2).
  const NOT_GUEST: [string, FetchHandler][] = [
    ['пользователь', () => jsonResponse(200, makeMe())],
    ['загрузка', () => new Promise<Response>(() => {})],
    ['500', () => errorResponse(500, 'INTERNAL_ERROR')],
  ];
  const ANY_VISITOR = [signedOut, ...NOT_GUEST];

  describe('до «Показать занятые»', () => {
    it.each(ANY_VISITOR)(
      'F6 T052 US3.1, FR-023, FR-024, SC-005: me — %s: G-2 нет ни при открытии, ни по фокусу; кнопки — точно, предупреждение у обоих действий',
      async (_title, me) => {
        const { fetchMock } = await renderTwo({ handlers: { 'GET /api/me': me } });
        refocusWindow();
        await settle(50);

        expect(counts(fetchMock)).toEqual({ g1: 1, g2: 0, g3: 0, g4: 0 });
        expect(buttonNames(document.body).sort()).toEqual(
          [
            t('reservations.guest.showTaken'),
            t('reservations.guest.browserList'),
            reserveLabel('Чайник'),
            reserveLabel('Плед'),
          ].sort(),
        );
        expect(screen.getAllByText(t('reservations.guest.ownerWarning'))).toHaveLength(2);
        expect(rowState('Чайник')).toEqual([]);
        expect(rowState('Плед')).toEqual([]);
        expect(pageStatus()).toBe('');
      },
    );

    it('F6 T052 FR-024: желаний нет — «Показать занятые» нет, блок броней есть', async () => {
      const { fetchMock } = renderGuest(`/s#${TOKEN}`, { g1: () => wishlistPage() });
      await screen.findByText(t('shared.view.empty'));
      await settle();

      expect(buttonNames(document.body)).toEqual([t('reservations.guest.browserList')]);
      expect(screen.getAllByText(t('reservations.guest.ownerWarning'))).toHaveLength(1);
      expect(counts(fetchMock).g2).toBe(0);
    });
  });

  describe('«Показать занятые»', () => {
    it.each(['ru', 'en'] as const)(
      'F6 T052 AC-9, US3.2, FR-023: одно нажатие — один G-2 с токеном ссылки; «Занято» без действия, takenShown в role="status" (%s)',
      async (language) => {
        stubBrowserLanguages(language === 'ru' ? ['ru-RU'] : ['en-US']);
        await i18n.changeLanguage(language);
        const { fetchMock } = await renderTwo({
          handlers: { [RESERVED_ROUTE]: () => reservedResponse(KETTLE) },
        });

        showTaken();

        await waitFor(() => {
          expect(rowState('Чайник')).toEqual(['reservations.taken']);
        });
        expect(buttonNames(row('Чайник'))).toEqual([]);
        expect(rowState('Плед')).toEqual([]);
        expect(buttonNames(row('Плед'))).toEqual([reserveLabel('Плед')]);
        expect(pageStatus()).toBe(t('reservations.guest.takenShown'));
        expect(counts(fetchMock)).toEqual({ g1: 1, g2: 1, g3: 0, g4: 0 });
        const [request] = sent(fetchMock, RESERVED_PATH);
        expect(bearerOf(request)).toBe(`Bearer ${TOKEN}`);
        expect(request?.init.credentials).toBe('omit');
        expect(screen.queryByRole('alertdialog')).toBeNull();
      },
    );

    it('F6 T052 FR-023: занятых нет — takenShown всё равно объявлен, строки прежние', async () => {
      await renderTwo({ handlers: { [RESERVED_ROUTE]: () => reservedResponse() } });

      showTaken();

      await waitFor(() => {
        expect(pageStatus()).toBe(t('reservations.guest.takenShown'));
      });
      expect(rowState('Чайник')).toEqual([]);
      expect(buttonNames(row('Чайник'))).toEqual([reserveLabel('Чайник')]);
    });

    it('F6 T052 US3.2: ошибка G-2 — сообщение, takenShown нет, желания остаются, повтора нет', async () => {
      const { fetchMock } = await renderTwo({
        handlers: { [RESERVED_ROUTE]: () => errorResponse(500, 'INTERNAL_ERROR') },
      });

      showTaken();

      expect(await screen.findByRole('alert')).toBeDefined();
      await settle(50);
      expect(pageStatus()).toBe('');
      expect(rowState('Чайник')).toEqual([]);
      expect(rowState('Плед')).toEqual([]);
      expect(counts(fetchMock).g2).toBe(1);
    });
  });

  describe('свои брони браузера (S-2)', () => {
    const OWN: Record<string, StoredRecord> = {
      [KETTLE]: record(),
      [ELSEWHERE]: record({ token: SECOND_OWN_TOKEN }),
    };
    const OWN_VIEWS = {
      [GUEST_RESERVATION_ROUTE]: guestReservationHandler({
        [OWN_TOKEN]: () => viewResponse(),
        [SECOND_OWN_TOKEN]: () => viewResponse(availableView({ title: 'Лампа' })),
      }),
    };

    it('F6 T052 US6.1, FR-029, РК-6: me — 401: «Вы забронировали» без действия; G-4 — только для желания страницы с записью', async () => {
      seedRecords(OWN);
      const { fetchMock } = await renderTwo({ handlers: OWN_VIEWS });

      await waitFor(() => {
        expect(rowState('Чайник')).toEqual(['reservations.mine']);
      });
      expect(buttonNames(row('Чайник'))).toEqual([t('reservations.guest.showLink')]);
      expect(buttonNames(row('Плед'))).toEqual([reserveLabel('Плед')]);
      expect(counts(fetchMock)).toEqual({ g1: 1, g2: 0, g3: 0, g4: 1 });
      const [request] = sent(fetchMock, GUEST_RESERVATION_PATH);
      expect(bearerOf(request)).toBe(`Bearer ${OWN_TOKEN}`);
      expect(request?.init.credentials).toBe('omit');
    });

    it('F6 T052 Edge Cases: новая ссылка на тот же вишлист, G-4 unavailable — «Вы забронировали»', async () => {
      seedRecords({ [KETTLE]: record() });
      await renderTwo({
        handlers: { [GUEST_RESERVATION_ROUTE]: () => viewResponse(closedView('unavailable')) },
      });

      await waitFor(() => {
        expect(rowState('Чайник')).toEqual(['reservations.mine']);
      });
    });

    it('F6 T052 R-12, FR-034: G-4 404 — отметки и ошибки нет, запись удалена, желание можно забронировать', async () => {
      seedRecords({ [KETTLE]: record() });
      await renderTwo({
        handlers: { [GUEST_RESERVATION_ROUTE]: () => errorResponse(404, 'NOT_FOUND') },
      });

      await waitFor(() => {
        expect(storedRecords()).toEqual({});
      });
      await settle();
      expect(rowState('Чайник')).toEqual([]);
      expect(buttonNames(row('Чайник'))).toEqual([reserveLabel('Чайник')]);
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it.each(NOT_GUEST)(
      'F6 T052 US3.12, S-2, SC-005: me — %s: страница с записями побайтно та же, что без них; G-4 нет и после возврата фокуса',
      async (_title, me) => {
        const handlers = { 'GET /api/me': me, ...OWN_VIEWS };
        const clean = await renderTwo({ handlers });
        refocusWindow();
        await settle(50);
        const expected = markup();
        // Сравнивается страница с действиями гостя, а не пустая от них.
        expect(blockToggle().getAttribute('aria-expanded')).toBe('false');
        clean.unmount();

        seedRecords(OWN);
        const { fetchMock } = await renderTwo({ handlers });
        refocusWindow();
        await settle(50);

        expect(markup()).toBe(expected);
        expect(counts(fetchMock)).toEqual({ g1: 1, g2: 0, g3: 0, g4: 0 });
      },
    );

    it.each(NOT_GUEST)(
      'F6 T052 US3.12, FR-029: me — %s, после «Показать занятые» — «Вы забронировали» вместо «Занято»',
      async (_title, me) => {
        seedRecords(OWN);
        const { fetchMock } = await renderTwo({
          handlers: {
            'GET /api/me': me,
            ...OWN_VIEWS,
            [RESERVED_ROUTE]: () => reservedResponse(KETTLE, BLANKET),
          },
        });

        showTaken();

        await waitFor(() => {
          expect(rowState('Чайник')).toEqual(['reservations.mine']);
          expect(rowState('Плед')).toEqual(['reservations.taken']);
        });
        expect(buttonNames(row('Чайник'))).toEqual([t('reservations.guest.showLink')]);
        expect(counts(fetchMock)).toEqual({ g1: 1, g2: 1, g3: 0, g4: 1 });
      },
    );

    it('F6 T052 S-2: me отвечает позже G-1 — до ответа G-4 нет; пришёл 401 — отметка появляется', async () => {
      seedRecords({ [KETTLE]: record() });
      const me = deferredResponse();
      const { fetchMock } = await renderTwo({
        handlers: { 'GET /api/me': () => me.promise, ...OWN_VIEWS },
      });
      await settle(50);
      expect(counts(fetchMock).g4).toBe(0);
      expect(rowState('Чайник')).toEqual([]);

      me.resolve(errorResponse(401, 'UNAUTHENTICATED'));

      await waitFor(() => {
        expect(rowState('Чайник')).toEqual(['reservations.mine']);
      });
      expect(counts(fetchMock).g4).toBe(1);
    });

    it('F6 T052 S-2: первый ответ me — не смена пользователя: «Показать занятые» остаётся', async () => {
      const me = deferredResponse();
      const { fetchMock } = await renderTwo({
        handlers: {
          'GET /api/me': () => me.promise,
          [RESERVED_ROUTE]: () => reservedResponse(KETTLE),
        },
      });
      showTaken();
      await waitFor(() => {
        expect(rowState('Чайник')).toEqual(['reservations.taken']);
      });

      me.resolve(jsonResponse(200, makeMe()));
      await screen.findByRole('link', { name: t('guest.openInApp') });
      await settle();

      expect(rowState('Чайник')).toEqual(['reservations.taken']);
      expect(counts(fetchMock).g2).toBe(1);
    });

    it('F6 T052 S-2, S-5: сменился пользователь — показ, раскрытие и итог брони сброшены, запросов G-2 и G-4 без действия нет', async () => {
      let user = makeMe();
      const { fetchMock, queryClient } = await renderTwo({
        handlers: {
          'GET /api/me': () => jsonResponse(200, user),
          [RESERVED_ROUTE]: () => reservedResponse(BLANKET),
          [GUEST_RESERVE_ROUTE]: noContentResponse,
          [GUEST_RESERVATION_ROUTE]: () => viewResponse(),
        },
      });
      showTaken();
      await waitFor(() => {
        expect(rowState('Плед')).toEqual(['reservations.taken']);
      });
      await submitReservation('Чайник');
      await waitFor(() => {
        expect(rowState('Чайник')).toEqual(['reservations.mine']);
      });
      fireEvent.click(blockToggle());
      await within(block()).findByRole('listitem');
      const before = counts(fetchMock);

      user = makeMe({
        user: { id: '00000000-0000-4000-8000-0000000000b1', email: 'b@example.test' },
      });
      refocusWindow();

      await waitFor(() => {
        expect(rowState('Чайник')).toEqual([]);
      });
      await settle(50);
      expect(rowState('Плед')).toEqual([]);
      expect(blockToggle().getAttribute('aria-expanded')).toBe('false');
      expect(within(block()).queryByRole('listitem')).toBeNull();
      expect(pageStatus()).toBe('');
      expect({ ...counts(fetchMock), g1: before.g1 }).toEqual(before);
      expect(queryClient.getQueryData(['guest-reservations', 'reserved'])).toBeUndefined();
    });

    it('F6 T052 S-5: сменился фрагмент — показ, итог и гостевой кэш сброшены; G-2 — после нажатия, с новым токеном', async () => {
      const { fetchMock, queryClient } = await renderTwo({
        me: makeMe(),
        handlers: {
          [RESERVED_ROUTE]: () => reservedResponse(BLANKET),
          [GUEST_RESERVE_ROUTE]: noContentResponse,
          [GUEST_RESERVATION_ROUTE]: () => viewResponse(),
        },
      });
      showTaken();
      await waitFor(() => {
        expect(rowState('Плед')).toEqual(['reservations.taken']);
      });
      await submitReservation('Чайник');
      await waitFor(() => {
        expect(rowState('Чайник')).toEqual(['reservations.mine']);
      });

      await act(async () => {
        await navigateInApp.current?.(`/s#${OTHER_TOKEN}`);
      });

      await waitFor(() => {
        expect(counts(fetchMock).g1).toBe(2);
      });
      await screen.findByText('Чайник');
      await settle(50);
      expect(rowState('Плед')).toEqual([]);
      expect(rowState('Чайник')).toEqual([]);
      expect(pageStatus()).toBe('');
      const cached = queryClient
        .getQueryCache()
        .findAll({ queryKey: ['guest-reservations'] })
        .filter(({ state }) => state.data !== undefined);
      expect(cached).toEqual([]);
      expect(counts(fetchMock)).toMatchObject({ g2: 1, g4: 0 });

      showTaken();
      await waitFor(() => {
        expect(rowState('Плед')).toEqual(['reservations.taken']);
      });
      expect(sent(fetchMock, RESERVED_PATH).map(bearerOf)).toEqual([
        `Bearer ${TOKEN}`,
        `Bearer ${OTHER_TOKEN}`,
      ]);
    });
  });

  describe('бронь (G-3)', () => {
    it.each(ANY_VISITOR)(
      'F6 T052 AC-10, US3.3, US3.9, FR-028, FR-029: me — %s: гостевая бронь; «Вы забронировали» и личная ссылка сразу, фокус в её поле; G-4 и G-2 нет',
      async (_title, me) => {
        const { fetchMock } = await renderTwo({
          handlers: { 'GET /api/me': me, [GUEST_RESERVE_ROUTE]: noContentResponse },
        });

        await submitReservation('Чайник');

        await expectFocusOn(() => linkField(row('Чайник')));
        const [request] = sent(fetchMock, GUEST_RESERVE_PATH);
        const body = jsonBody(request);
        expect(body).toEqual({
          wishId: KETTLE,
          guestName: GUEST_NAME,
          reservationToken: expect.stringMatching(TOKEN_FORMAT) as unknown,
        });
        expect(bearerOf(request)).toBe(`Bearer ${TOKEN}`);
        expect(request?.init.credentials).toBe('omit');
        expect(linkField(row('Чайник')).value).toBe(personalLink(body.reservationToken as string));
        expect(within(row('Чайник')).getByText(t('reservations.guest.linkHint'))).toBeDefined();
        expect(rowState('Чайник')).toEqual(['reservations.mine']);
        expect(buttonNames(row('Чайник'))).toEqual([
          t('reservations.guest.copyLink'),
          t('reservations.guest.hideLink'),
        ]);
        expect(pageStatus()).toBe(t('reservations.mine'));
        await settle(50);
        expect(counts(fetchMock)).toEqual({ g1: 1, g2: 0, g3: 1, g4: 0 });
        expect(rowState('Плед')).toEqual([]);
        expect(storedRecords()[KETTLE]).toMatchObject({
          token: body.reservationToken,
          confirmed: true,
        });
      },
    );

    it('F6 T052 US3.9: подсказка «Открыть в приложении» остаётся после брони; RS-1 нет', async () => {
      const { fetchMock } = await renderTwo({
        me: makeMe(),
        handlers: { [GUEST_RESERVE_ROUTE]: noContentResponse },
      });

      await submitReservation('Чайник');
      await waitFor(() => {
        expect(rowState('Чайник')).toEqual(['reservations.mine']);
      });

      expect(screen.getByRole('link', { name: t('guest.openInApp') }).getAttribute('href')).toBe(
        '/shared',
      );
      expect(writeRequests(fetchMock)).toEqual([GUEST_RESERVE_ROUTE]);
    });

    it('F6 T052 A-5, FR-030: «Скопировать ссылку» — linkCopied в role="status" панели; «Скрыть ссылку» — фокус на «Показать личную ссылку», она открывает ту же ссылку', async () => {
      const writeText = stubClipboard();
      await renderTwo({ handlers: { [GUEST_RESERVE_ROUTE]: noContentResponse } });
      await submitReservation('Чайник');
      await expectFocusOn(() => linkField(row('Чайник')));
      const url = linkField(row('Чайник')).value;
      const button = (key: string) => within(row('Чайник')).getByRole('button', { name: t(key) });

      fireEvent.click(button('reservations.guest.copyLink'));
      await waitFor(() => {
        expect(within(row('Чайник')).getByRole('status').textContent).toBe(
          t('reservations.guest.linkCopied'),
        );
      });
      expect(writeText.mock.calls).toEqual([[url]]);

      const hide = button('reservations.guest.hideLink');
      hide.focus();
      fireEvent.click(hide);
      await expectFocusOn(() => button('reservations.guest.showLink'));
      expect(buttonNames(row('Чайник'))).toEqual([t('reservations.guest.showLink')]);
      expect(within(row('Чайник')).queryByRole('textbox')).toBeNull();

      fireEvent.click(button('reservations.guest.showLink'));
      await expectFocusOn(() => linkField(row('Чайник')));
      expect(linkField(row('Чайник')).value).toBe(url);
    });

    it('F6 T052 FR-029, FR-030: страница открыта снова — один G-4, «Вы забронировали», ссылка та же', async () => {
      const handlers = {
        [GUEST_RESERVE_ROUTE]: noContentResponse,
        [GUEST_RESERVATION_ROUTE]: () => viewResponse(),
      };
      const first = await renderTwo({ handlers });
      await submitReservation('Чайник');
      await expectFocusOn(() => linkField(row('Чайник')));
      const url = linkField(row('Чайник')).value;
      first.unmount();

      const { fetchMock } = await renderTwo({ handlers });

      await waitFor(() => {
        expect(rowState('Чайник')).toEqual(['reservations.mine']);
      });
      // Ссылка показывается по действию, фокус при открытии не переводится.
      expect(document.activeElement).toBe(document.body);
      expect(counts(fetchMock)).toEqual({ g1: 1, g2: 0, g3: 0, g4: 1 });
      expect(sent(fetchMock, GUEST_RESERVATION_PATH).map(bearerOf)).toEqual([
        `Bearer ${url.split('#')[1] ?? ''}`,
      ]);
      fireEvent.click(
        within(row('Чайник')).getByRole('button', { name: t('reservations.guest.showLink') }),
      );
      expect(linkField(row('Чайник')).value).toBe(url);
    });

    it('F6 T052 R-3: 500 — форма с сообщением; повтор — прежний токен, бронь одна', async () => {
      const { fetchMock } = await renderTwo({
        handlers: {
          [GUEST_RESERVE_ROUTE]: respondInOrder(
            () => errorResponse(500, 'INTERNAL_ERROR'),
            noContentResponse,
          ),
        },
      });
      await submitReservation('Чайник');
      const alert = await findAlert(t('errors.generic'));
      expect(row('Чайник').contains(alert)).toBe(true);
      expect(rowState('Чайник')).toEqual([]);
      expect(pageStatus()).toBe('');

      const input = within(row('Чайник')).getByLabelText<HTMLInputElement>(
        t('reservations.guest.name'),
      );
      expect(input.value).toBe(GUEST_NAME);
      fireEvent.submit(input.closest('form') as HTMLFormElement);

      await waitFor(() => {
        expect(rowState('Чайник')).toEqual(['reservations.mine']);
      });
      const tokens = sent(fetchMock, GUEST_RESERVE_PATH).map(
        (request) => jsonBody(request).reservationToken,
      );
      expect(tokens).toHaveLength(2);
      expect(tokens[0]).toBe(tokens[1]);
      expect(screen.queryByText(t('errors.generic'))).toBeNull();
    });

    it('F6 T052 US3.7, ✅ Q-100: 409 до «Показать занятые» — «Желание уже занято.» в строке, фокус на «Забронировать»; G-2 нет, запись удалена', async () => {
      const { fetchMock } = await renderTwo({
        handlers: { [GUEST_RESERVE_ROUTE]: () => errorResponse(409, 'WISH_ALREADY_RESERVED') },
      });

      await submitReservation('Чайник');

      const alert = await findAlert(t('errors.wishAlreadyReserved'));
      expect(row('Чайник').contains(alert)).toBe(true);
      await expectFocusOn(() =>
        within(row('Чайник')).getByRole('button', { name: reserveLabel('Чайник') }),
      );
      await settle(50);
      expect(rowState('Чайник')).toEqual([]);
      expect(within(row('Чайник')).queryByRole('textbox')).toBeNull();
      expect(counts(fetchMock)).toMatchObject({ g2: 0, g3: 1, g4: 0 });
      expect(storedRecords()).toEqual({});
      expect(pageStatus()).toBe('');
    });

    it('F6 T052 US3.7, FR-052: 409 после «Показать занятые» — G-2 перечитан, «Занято» и сообщение, фокус на тексте состояния', async () => {
      const { fetchMock } = await renderTwo({
        handlers: {
          [RESERVED_ROUTE]: respondInOrder(
            () => reservedResponse(),
            () => reservedResponse(KETTLE),
          ),
          [GUEST_RESERVE_ROUTE]: () => errorResponse(409, 'WISH_ALREADY_RESERVED'),
        },
      });
      showTaken();
      await waitFor(() => {
        expect(pageStatus()).toBe(t('reservations.guest.takenShown'));
      });

      await submitReservation('Чайник');

      await expectFocusOn(() => within(row('Чайник')).getByText(t('reservations.taken')));
      expect(document.activeElement?.getAttribute('tabindex')).toBe('-1');
      const alert = await findAlert(t('errors.wishAlreadyReserved'));
      expect(row('Чайник').contains(alert)).toBe(true);
      expect(buttonNames(row('Чайник'))).toEqual([]);
      expect(counts(fetchMock)).toMatchObject({ g2: 2, g3: 1 });
    });

    it('F6 T052 FR-026, «Страницы web»: 404, желание исчезло — G-1 перечитан, «Желание недоступно.» в role="status", фокус на h1, запись остаётся', async () => {
      const { fetchMock } = await renderTwo({
        g1: respondInOrder(TWO, () => wishlistPage(wish(BLANKET, 'Плед'))),
        handlers: { [GUEST_RESERVE_ROUTE]: () => errorResponse(404, 'NOT_FOUND') },
      });

      await submitReservation('Чайник');

      await waitFor(() => {
        expect(screen.queryByText('Чайник')).toBeNull();
      });
      await expectFocusOn(() => screen.getByRole('heading', { level: 1 }));
      await waitFor(() => {
        expect(pageStatus()).toBe(t('reservations.wishUnavailable'));
      });
      expect(counts(fetchMock).g1).toBe(2);
      expect(storedRecords()[KETTLE]).toMatchObject({ confirmed: false });
    });

    it('F6 T052 «Страницы web»: 404, желание в списке — «Желание недоступно.» в строке, не errors.notFound; фокус на «Забронировать»', async () => {
      const { fetchMock } = await renderTwo({
        handlers: { [GUEST_RESERVE_ROUTE]: () => errorResponse(404, 'NOT_FOUND') },
      });

      await submitReservation('Чайник');

      const alert = await findAlert(t('reservations.wishUnavailable'));
      expect(row('Чайник').contains(alert)).toBe(true);
      expect(screen.queryByText(t('errors.notFound'))).toBeNull();
      await expectFocusOn(() =>
        within(row('Чайник')).getByRole('button', { name: reserveLabel('Чайник') }),
      );
      expect(counts(fetchMock).g1).toBe(2);
    });

    it('F6 T052 FR-024: 404, ссылка отозвана — экран недействительной ссылки, блок броней остаётся', async () => {
      await renderTwo({
        g1: respondInOrder(TWO, () => errorResponse(404, 'NOT_FOUND')),
        handlers: { [GUEST_RESERVE_ROUTE]: () => errorResponse(404, 'NOT_FOUND') },
      });

      await submitReservation('Чайник');

      await findInvalidPage();
      expect(blockToggle()).toBeDefined();
    });

    it('F6 T052 S-4: устаревший экран вошедшего, запись подтверждена — сначала G-4; 200 — «Вы забронировали» с прежней ссылкой, G-3 нет', async () => {
      seedRecords({ [KETTLE]: record() });
      const { fetchMock } = await renderTwo({
        me: makeMe(),
        handlers: {
          [GUEST_RESERVATION_ROUTE]: guestReservationHandler({ [OWN_TOKEN]: () => viewResponse() }),
        },
      });

      await submitReservation('Чайник');

      await expectFocusOn(() => linkField(row('Чайник')));
      expect(linkField(row('Чайник')).value).toBe(personalLink(OWN_TOKEN));
      expect(rowState('Чайник')).toEqual(['reservations.mine']);
      expect(counts(fetchMock)).toMatchObject({ g3: 0, g4: 1 });
    });

    it('F6 T052 S-4, R-3: запись подтверждена, G-4 404 — G-3 с новым токеном; ссылка — новая', async () => {
      seedRecords({ [KETTLE]: record() });
      const { fetchMock } = await renderTwo({
        me: makeMe(),
        handlers: {
          [GUEST_RESERVATION_ROUTE]: () => errorResponse(404, 'NOT_FOUND'),
          [GUEST_RESERVE_ROUTE]: noContentResponse,
        },
      });

      await submitReservation('Чайник');

      await expectFocusOn(() => linkField(row('Чайник')));
      const { reservationToken } = jsonBody(sent(fetchMock, GUEST_RESERVE_PATH)[0]);
      expect(reservationToken).not.toBe(OWN_TOKEN);
      expect(linkField(row('Чайник')).value).toBe(personalLink(reservationToken as string));
      expect(counts(fetchMock)).toMatchObject({ g3: 1, g4: 1 });
    });

    it('F6 T052 S-4: запись подтверждена, G-4 500 — ошибка в форме без G-3, запись прежняя', async () => {
      const own = record();
      seedRecords({ [KETTLE]: own });
      const { fetchMock } = await renderTwo({
        me: makeMe(),
        handlers: { [GUEST_RESERVATION_ROUTE]: () => errorResponse(500, 'INTERNAL_ERROR') },
      });

      await submitReservation('Чайник');

      await findAlert(t('errors.generic'));
      expect(counts(fetchMock)).toMatchObject({ g3: 0, g4: 1 });
      expect(storedRecords()).toEqual({ [KETTLE]: own });
      expect(rowState('Чайник')).toEqual([]);
    });

    it.each<[string, () => Response, string[]]>([
      ['204', noContentResponse, ['reservations.mine']],
      ['409', () => errorResponse(409, 'WISH_ALREADY_RESERVED'), []],
    ])(
      'F6 T052 «Итог действия и фокус»: G-3 %s — фокус, уведённый за время запроса, не перехватывается',
      async (_title, answer, state) => {
        const reserved = deferredResponse();
        await renderTwo({ handlers: { [GUEST_RESERVE_ROUTE]: () => reserved.promise } });
        await submitReservation('Чайник');
        const other = within(row('Плед')).getByRole('button', { name: reserveLabel('Плед') });
        other.focus();

        reserved.resolve(answer());

        await waitFor(() => {
          expect(within(row('Чайник')).queryByLabelText(t('reservations.guest.name'))).toBeNull();
        });
        await settle(50);
        expect(rowState('Чайник')).toEqual(state);
        expect(document.activeElement).toBe(other);
        // Ссылка доступна: панель открыта или есть кнопка.
        if (state.length > 0) {
          expect(
            within(row('Чайник')).queryByLabelText(t('reservations.guest.linkLabel')) ??
              within(row('Чайник')).queryByRole('button', {
                name: t('reservations.guest.showLink'),
              }),
          ).not.toBeNull();
        }
      },
    );

    it('F6 T052 US2.6, FR-016, ADR-008: «Показать занятые» и бронь не перемонтируют картинки и не добавляют новых', async () => {
      await renderTwo({
        handlers: {
          [RESERVED_ROUTE]: () => reservedResponse(BLANKET),
          [GUEST_RESERVE_ROUTE]: noContentResponse,
        },
      });
      const images = Array.from(document.querySelectorAll('img'));
      const sources = images.map((image) => image.src);
      expect(images).toHaveLength(2);
      // Повторная запись того же `src` в браузере — новый запрос.
      const changed: string[] = [];
      const observer = new MutationObserver((mutations) => {
        for (const { attributeName } of mutations) changed.push(attributeName ?? 'узел');
      });
      for (const image of images) observer.observe(image, { attributes: true });

      showTaken();
      await waitFor(() => {
        expect(rowState('Плед')).toEqual(['reservations.taken']);
      });
      await submitReservation('Чайник');
      await waitFor(() => {
        expect(rowState('Чайник')).toEqual(['reservations.mine']);
      });
      await settle();

      const after = Array.from(document.querySelectorAll('img'));
      expect(after).toHaveLength(2);
      after.forEach((image, index) => {
        expect(image).toBe(images[index]);
      });
      expect(after.map((image) => image.src)).toEqual(sources);
      observer.disconnect();
      expect(changed).toEqual([]);
    });

    it('F6 T052 FR-031, R-14, C14: имени нет в хранилищах, кэше и атрибутах; токенов — в адресах, ключах и кэше; в localStorage названия нет', async () => {
      const { fetchMock, queryClient } = await renderTwo({
        handlers: {
          [GUEST_RESERVE_ROUTE]: noContentResponse,
          [GUEST_RESERVATION_ROUTE]: () => viewResponse(),
          [RESERVED_ROUTE]: () => reservedResponse(KETTLE),
        },
      });
      await submitReservation('Чайник');
      await expectFocusOn(() => linkField(row('Чайник')));
      showTaken();
      fireEvent.click(blockToggle());
      await within(block()).findByRole('listitem');

      expectNotPersisted(GUEST_NAME, queryClient);
      expectNotInAttributes(GUEST_NAME);
      const stored = JSON.stringify(Object.entries({ ...window.localStorage }));
      expect(stored).not.toContain('Чайник');
      const token = storedRecords()[KETTLE]?.token ?? '';
      expect(token).toMatch(TOKEN_FORMAT);
      const cache = JSON.stringify([
        queryClient
          .getQueryCache()
          .getAll()
          .map(({ queryKey, state }) => [queryKey, state]),
        queryClient
          .getMutationCache()
          .getAll()
          .map(({ state }) => state),
      ]);
      for (const secret of [TOKEN, token]) {
        expect(cache).not.toContain(secret);
        for (const { url } of allRequests(fetchMock)) expect(url.href).not.toContain(secret);
      }
      expect(cache).not.toContain(GUEST_NAME);
    });
  });

  describe('«Мои брони в этом браузере»', () => {
    it.each<[string, RenderOptions, string]>([
      ['вишлист', { g1: TWO }, `/s#${TOKEN}`],
      ['404 G-1', { g1: () => errorResponse(404, 'NOT_FOUND') }, `/s#${TOKEN}`],
      ['неверный фрагмент', {}, '/s#abc'],
      ['вошедший, неверный фрагмент', { me: makeMe() }, '/s#abc'],
    ])(
      'F6 T052 FR-030, S-2: %s — блок закрыт и одинаков при записях и без них; G-4 для него нет',
      async (_title, options, route) => {
        // G-4 строки отвечает `404`: сравнивается только блок.
        const handlers = {
          [GUEST_RESERVATION_ROUTE]: () => errorResponse(404, 'NOT_FOUND'),
        };
        const clean = renderGuest(route, { ...options, handlers });
        await settle(50);
        const expected = markup(block());
        expect(blockToggle().getAttribute('aria-expanded')).toBe('false');
        expect(buttonNames(block())).toEqual([t('reservations.guest.browserList')]);
        clean.unmount();

        seedRecords({ [ELSEWHERE]: record() });
        const { fetchMock } = renderGuest(route, { ...options, handlers });
        await settle(50);

        expect(markup(block())).toBe(expected);
        expect(counts(fetchMock).g4).toBe(0);
      },
    );

    it.each(['ru', 'en'] as const)(
      'F6 T052 FR-030: записей нет — после раскрытия browserListEmpty, запросов нет; повторное нажатие закрывает (%s)',
      async (language) => {
        stubBrowserLanguages(language === 'ru' ? ['ru-RU'] : ['en-US']);
        await i18n.changeLanguage(language);
        const { fetchMock } = await renderTwo();
        const empty = t('reservations.guest.browserListEmpty');
        expect(screen.queryByText(empty)).toBeNull();

        fireEvent.click(blockToggle());
        expect(await within(block()).findByText(empty)).toBeDefined();
        expect(blockToggle().getAttribute('aria-expanded')).toBe('true');
        expect(counts(fetchMock).g4).toBe(0);

        fireEvent.click(blockToggle());
        expect(screen.queryByText(empty)).toBeNull();
        expect(blockToggle().getAttribute('aria-expanded')).toBe('false');
      },
    );

    it('F6 T052 US3.12, FR-030, S-2: вошедший раскрыл — G-4 каждой записи, брони без картинок; отметок в строках нет', async () => {
      seedRecords({
        [KETTLE]: record(),
        [ELSEWHERE]: record({ token: SECOND_OWN_TOKEN, confirmed: false }),
      });
      const { fetchMock } = await renderTwo({
        me: makeMe(),
        handlers: {
          [GUEST_RESERVATION_ROUTE]: guestReservationHandler({
            [OWN_TOKEN]: () => viewResponse(),
            [SECOND_OWN_TOKEN]: () => viewResponse(closedView('unavailable', '\u202EЛампа')),
          }),
        },
      });

      fireEvent.click(blockToggle());

      await waitFor(() => {
        expect(within(block()).getAllByRole('listitem')).toHaveLength(2);
      });
      expect(within(block()).getByText('Чайник')).toBeDefined();
      expectBidiIsolated('\u202EЛампа', block());
      expect(within(block()).getByText(t('reservations.mark.unavailable'))).toBeDefined();
      expect(within(block()).queryByText(t('reservations.guest.browserListEmpty'))).toBeNull();
      expect(block().querySelector('img')).toBeNull();
      expect(sent(fetchMock, GUEST_RESERVATION_PATH).map(bearerOf).sort()).toEqual([
        `Bearer ${OWN_TOKEN}`,
        `Bearer ${SECOND_OWN_TOKEN}`,
      ]);
      // Ответ G-4 уже в кэше, но условие таблицы S-2 не выполнено.
      await settle(50);
      expect(rowState('Чайник')).toEqual([]);
      expect(buttonNames(row('Чайник'))).toEqual([reserveLabel('Чайник')]);
      expect(counts(fetchMock).g2).toBe(0);
    });

    it('F6 T052 FR-030, FR-032: недействительная ссылка — в блоке бронь и её личная ссылка; «Скрыть» возвращает фокус', async () => {
      seedRecords({ [KETTLE]: record() });
      renderGuest('/s#abc', {
        handlers: { [GUEST_RESERVATION_ROUTE]: () => viewResponse(closedView('unavailable')) },
      });
      await findInvalidPage();

      fireEvent.click(blockToggle());
      const item = await within(block()).findByRole('listitem');
      expect(buttonNames(item)).toEqual([t('reservations.guest.showLink')]);
      fireEvent.click(within(item).getByRole('button'));
      await expectFocusOn(() => linkField(item));
      expect(linkField(item).value).toBe(personalLink(OWN_TOKEN));

      fireEvent.click(within(item).getByRole('button', { name: t('reservations.guest.hideLink') }));
      await expectFocusOn(() =>
        within(item).getByRole('button', { name: t('reservations.guest.showLink') }),
      );
    });

    it('F6 T052 R-12, FR-034: G-4 404 — брони в блоке нет, запись удалена; осталось ноль — browserListEmpty', async () => {
      seedRecords({ [ELSEWHERE]: record() });
      await renderTwo({
        handlers: { [GUEST_RESERVATION_ROUTE]: () => errorResponse(404, 'NOT_FOUND') },
      });

      fireEvent.click(blockToggle());

      expect(
        await within(block()).findByText(t('reservations.guest.browserListEmpty')),
      ).toBeDefined();
      expect(within(block()).queryByRole('listitem')).toBeNull();
      expect(within(block()).queryByRole('alert')).toBeNull();
      expect(storedRecords()).toEqual({});
    });

    it('F6 T052 FR-030: G-4 500 — сообщение об ошибке, не «броней нет»; запись остаётся', async () => {
      const own = record();
      seedRecords({ [ELSEWHERE]: own });
      await renderTwo({
        handlers: { [GUEST_RESERVATION_ROUTE]: () => errorResponse(500, 'INTERNAL_ERROR') },
      });

      fireEvent.click(blockToggle());

      expect(await within(block()).findByRole('alert')).toBeDefined();
      expect(within(block()).queryByText(t('reservations.guest.browserListEmpty'))).toBeNull();
      expect(storedRecords()).toEqual({ [ELSEWHERE]: own });
    });

    it('F6 T052 FR-029, FR-030: бронь, созданная на этой странице, есть в раскрытом после неё блоке', async () => {
      await renderTwo({
        me: makeMe(),
        handlers: {
          [GUEST_RESERVE_ROUTE]: noContentResponse,
          [GUEST_RESERVATION_ROUTE]: () => viewResponse(),
        },
      });
      await submitReservation('Чайник');
      await expectFocusOn(() => linkField(row('Чайник')));

      fireEvent.click(blockToggle());

      const item = await within(block()).findByRole('listitem');
      expect(within(item).getByText('Чайник')).toBeDefined();
    });

    it('F6 T052 US3.11, N-UX-05, A-4: navigator.languages de-DE — дата и цена брони по de-DE, интерфейс en', async () => {
      stubBrowserLanguages(['de-DE', 'de']);
      const view = availableView();
      seedRecords({ [KETTLE]: record() });
      await renderTwo({ handlers: { [GUEST_RESERVATION_ROUTE]: () => viewResponse(view) } });
      expect(i18n.language).toBe('en');

      fireEvent.click(blockToggle());

      const item = visibleText((await within(block()).findByRole('listitem')).textContent);
      expect(item).toContain(
        t('reservations.reservedAt').replace('{{date}}', dateTimeText('de-DE', view.reservedAt)),
      );
      expect(item).not.toContain(dateTimeText('en', view.reservedAt));
      expect(item).toContain('1.234,50 RUB');
    });
  });
});
