import {
  sharedWishlistPageSchema,
  type Me,
  type SharedWishlistPage,
} from '@family-wishlist/shared';
import { focusManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { createRef, useImperativeHandle, type Ref } from 'react';
import { useLocation, useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppRoutes } from '../App';
import i18n from '../i18n';
import { FEED_COUNT_ROUTE, FEED_PATH, feedCountHandler, feedHandlers } from '../test/feed';
import {
  allRequests,
  deferredResponse,
  expectNotInMarkup,
  expectNotPersisted,
  requestsTo,
  resetWindowLocation,
  respondInOrder,
  setWindowLocation,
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
import { makeReminder, REMINDERS_PATH, REMINDERS_ROUTE, remindersHandler } from '../test/reminders';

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
          [FEED_COUNT_ROUTE]: feedCountHandler(),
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

  // F14 T049 (specs/009-updates-feed/spec.md FR-015; contracts/api.md, «Страницы web»): гостевая
  // страница роуты FD-1…FD-3 не вызывает, в том числе у вошедшего. Контроль — лента в приложении.
  it.each<[string, Me | null]>([
    ['без сессии', null],
    ['с сессией', makeMe()],
  ])(
    'F14 T049 US2.2, FR-015: /s %s — запросов FD- нет, в том числе после возврата фокуса',
    async (_title, me) => {
      const { fetchMock } = renderGuest(`/s#${TOKEN}`, {
        me,
        handlers: {
          ...feedHandlers(),
          [REMINDERS_ROUTE]: remindersHandler(),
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
      expect(
        allRequests(fetchMock).filter((request) => request.url.pathname.startsWith(FEED_PATH)),
      ).toEqual([]);

      if (!me) return;
      fireEvent.click(screen.getByRole('link', { name: text('ru', 'guest.openInApp') }));
      fireEvent.click(await screen.findByRole('link', { name: text('ru', 'nav.feed') }));
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET', FEED_PATH)).toHaveLength(1);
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
