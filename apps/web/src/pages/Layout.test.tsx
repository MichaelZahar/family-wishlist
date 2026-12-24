import { APP_INFO, type Me, type Member } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { AppRoutes } from '../App';
import { RequireAuth } from '../auth/RequireAuth';
import { RequireGuest } from '../auth/RequireGuest';
import { meQueryKey } from '../auth/use-me';
import i18n from '../i18n';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  translation,
  type FetchMock,
} from '../test/render';
import { LocationProbe } from '../test/location';
import {
  CHILD,
  CHILDREN_PATH,
  CHILDREN_ROUTE,
  childrenHandler,
  currentPath,
  expectNoProfileLabel,
  expectProfileHeader,
  findProfileLabel,
  FOREIGN_CHILD,
  MANAGER,
  requestCount,
  SECOND_CHILD,
} from '../test/profiles';
import { FamilyPage } from './FamilyPage';
import { Layout } from './Layout';

// T042 · User Story 2, B-2 `POST /api/auth/sign-out` (contracts/api.md, «Роуты Better Auth»,
// «Страницы web»). Запрос идёт через `authClient`; тест перехватывает `fetch`.
// Данные вымышленные (C14).

type Language = 'ru' | 'en';

const HOME = 'страница семьи';
const LOGIN = 'страница входа';
const SIGN_OUT_PATH = '/api/auth/sign-out';
const SIGN_OUT_ROUTE = `POST ${SIGN_OUT_PATH}`;
// Запись кэша другого запроса: данные семьи не должны пережить выход.
const OTHER_QUERY_KEY = ['family', 'members'] as const;
const OTHER_QUERY_DATA = { members: [{ displayName: 'Борис' }] };

const ME: Me = makeMe();

// Строка локали по ключу; отсутствие ключа — провал ожидания, а не `undefined` в запросе.
function text(language: Language, key: string): string {
  const value = translation(language, key);
  expect(value, `в ${language}.json нет ключа ${key}`).toBeTruthy();
  return value ?? '';
}

function TestRoutes() {
  return (
    <Routes>
      <Route element={<RequireGuest />}>
        <Route path="/login" element={<p>{LOGIN}</p>} />
      </Route>
      <Route element={<RequireAuth />}>
        <Route element={<Layout />}>
          <Route path="/" element={<p>{HOME}</p>} />
        </Route>
      </Route>
    </Routes>
  );
}

// Сессия завершается успешным B-2: после него `GET /api/me` отвечает 401.
function renderLayout(signOut: () => Response | Promise<Response>, me: Me = ME) {
  let signedOut = false;
  const result = renderWithProviders(<TestRoutes />, {
    route: '/',
    handlers: {
      'GET /api/me': () =>
        signedOut ? errorResponse(401, 'UNAUTHENTICATED') : jsonResponse(200, me),
      [SIGN_OUT_ROUTE]: async () => {
        const response = await signOut();
        signedOut = response.ok;
        return response;
      },
    },
  });
  result.queryClient.setQueryData(OTHER_QUERY_KEY, OTHER_QUERY_DATA);
  return result;
}

function signOutSuccess(): Response {
  return jsonResponse(200, { success: true });
}

async function findSignOut(language: Language): Promise<HTMLButtonElement> {
  const button = await screen.findByRole('button', { name: text(language, 'nav.signOut') });
  expect(button).toBeInstanceOf(HTMLButtonElement);
  return button as HTMLButtonElement;
}

function pathOf(input: RequestInfo | URL): string {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return new URL(url, 'http://localhost').pathname;
}

function signOutCalls(fetchMock: FetchMock): RequestInit[] {
  return fetchMock.mock.calls
    .filter(([input, init]) => init?.method === 'POST' && pathOf(input) === SIGN_OUT_PATH)
    .map(([, init]) => init ?? {});
}

// Сообщение объявлено: элемент с текстом лежит в `role="alert"`.
async function findAlert(message: string): Promise<HTMLElement> {
  const element = await screen.findByText(message);
  expect(element.closest('[role="alert"]')).not.toBeNull();
  return element;
}

function deferredResponse() {
  let resolve: (response: Response) => void = () => {};
  const promise = new Promise<Response>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('Layout: выход', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'T042, FR-014, N-UX-04: кнопка выхода подписана ключом nav.signOut в локали %s',
    async (language) => {
      await i18n.changeLanguage(language);
      const { fetchMock } = renderLayout(signOutSuccess, {
        ...ME,
        profile: { ...ME.profile, language },
      });

      const button = await findSignOut(language);
      expect(button.disabled).toBe(false);
      // Отрисовка каркаса сама сессию не завершает.
      expect(signOutCalls(fetchMock)).toHaveLength(0);
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it('T042, N-UX-04: подпись кнопки выхода различается между локалями ru и en', () => {
    expect(text('ru', 'nav.signOut')).not.toBe(text('en', 'nav.signOut'));
  });

  it('T042, AC-6, US2-2, FR-016: выход отправляет POST /api/auth/sign-out, сбрасывает Me и ведёт на /login', async () => {
    const { fetchMock, queryClient } = renderLayout(signOutSuccess);

    expect(await screen.findByText(HOME)).toBeDefined();
    fireEvent.click(await findSignOut('ru'));

    expect(await screen.findByText(LOGIN)).toBeDefined();
    expect(screen.queryByText(HOME)).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(signOutCalls(fetchMock)).toHaveLength(1);
    // В кэше нет участника: `null` («сессии нет») либо запись удалена.
    await waitFor(() => {
      expect(queryClient.getQueryData(meQueryKey) ?? null).toBeNull();
    });
  });

  it('T042, FR-016: выход очищает кэш остальных запросов — данные семьи не остаются гостю', async () => {
    const { queryClient } = renderLayout(signOutSuccess);

    expect(await screen.findByText(HOME)).toBeDefined();
    expect(queryClient.getQueryData(OTHER_QUERY_KEY)).toEqual(OTHER_QUERY_DATA);
    fireEvent.click(await findSignOut('ru'));

    expect(await screen.findByText(LOGIN)).toBeDefined();
    expect(queryClient.getQueryData(OTHER_QUERY_KEY)).toBeUndefined();
  });

  it('T042, B-2, R-16: запрос выхода — Content-Type application/json с непустым JSON-телом {}', async () => {
    const { fetchMock } = renderLayout(signOutSuccess);

    fireEvent.click(await findSignOut('ru'));

    await waitFor(() => {
      expect(signOutCalls(fetchMock)).toHaveLength(1);
    });
    const [request] = signOutCalls(fetchMock);
    // `Content-Type: application/json` с пустым телом Fastify отклоняет: `400 VALIDATION_ERROR`
    // (contracts/api.md, «Общие правила»). Фактический вид запроса `authClient.signOut()` — тело `{}`.
    expect(new Headers(request?.headers).get('Content-Type')).toContain('application/json');
    expect(request?.body).toBeTypeOf('string');
    expect(JSON.parse(request?.body as string)).toEqual({});
  });

  it.each([
    [
      '403 ORIGIN_NOT_ALLOWED в конверте',
      'errors.generic',
      () => errorResponse(403, 'ORIGIN_NOT_ALLOWED'),
    ],
    [
      '400 VALIDATION_ERROR в конверте',
      'errors.validation.generic',
      () => errorResponse(400, 'VALIDATION_ERROR', []),
    ],
    ['500 INTERNAL_ERROR в конверте', 'errors.generic', () => errorResponse(500, 'INTERNAL_ERROR')],
    ['ответ 500 без тела', 'errors.generic', () => new Response(null, { status: 500 })],
    [
      'сетевая ошибка',
      'errors.generic',
      (): Response => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])(
    'T042, FR-016, FR-033: ошибка выхода (%s) показана текстом %s в role="alert", участник остаётся в системе',
    async (_name, key, respond) => {
      const { fetchMock, queryClient } = renderLayout(respond);

      expect(await screen.findByText(HOME)).toBeDefined();
      const button = await findSignOut('ru');
      fireEvent.click(button);

      await findAlert(text('ru', key));
      expect(signOutCalls(fetchMock)).toHaveLength(1);
      // Сессия на сервере жива: интерфейс не изображает выход.
      expect(screen.getByText(HOME)).toBeDefined();
      expect(screen.queryByText(LOGIN)).toBeNull();
      expect(queryClient.getQueryData(meQueryKey)).toEqual(ME);
      expect(queryClient.getQueryData(OTHER_QUERY_KEY)).toEqual(OTHER_QUERY_DATA);
      await waitFor(() => {
        expect(button.disabled).toBe(false);
      });
    },
  );

  it('T042: после ошибки выхода повторное нажатие завершает сессию и ведёт на /login', async () => {
    let attempts = 0;
    const { fetchMock } = renderLayout(() => {
      attempts += 1;
      return attempts === 1 ? errorResponse(500, 'INTERNAL_ERROR') : signOutSuccess();
    });

    const button = await findSignOut('ru');
    fireEvent.click(button);
    await findAlert(text('ru', 'errors.generic'));
    await waitFor(() => {
      expect(button.disabled).toBe(false);
    });

    fireEvent.click(button);

    expect(await screen.findByText(LOGIN)).toBeDefined();
    expect(signOutCalls(fetchMock)).toHaveLength(2);
  });

  it('T042: кнопка выхода недоступна во время запроса — повторного запроса нет', async () => {
    const pending = deferredResponse();
    const { fetchMock } = renderLayout(() => pending.promise);

    const button = await findSignOut('ru');
    fireEvent.click(button);

    await waitFor(() => {
      expect(signOutCalls(fetchMock)).toHaveLength(1);
    });
    expect(button.disabled).toBe(true);
    // До ответа сервера участник остаётся на странице.
    expect(screen.getByText(HOME)).toBeDefined();

    fireEvent.click(button);
    expect(signOutCalls(fetchMock)).toHaveLength(1);

    pending.resolve(signOutSuccess());
    expect(await screen.findByText(LOGIN)).toBeDefined();
    expect(signOutCalls(fetchMock)).toHaveLength(1);
  });
});

// T021 · contracts/api.md, «Страницы web»: ссылка «Мои желания» — первая в навигации после бренда.
describe('Layout: навигация F2', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'T021, FR-013, N-UX-04: ссылка nav.wishes на /wishes — первая после бренда (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderLayout(signOutSuccess, { ...ME, profile: { ...ME.profile, language } });

      const nav = await screen.findByRole('navigation', { name: text(language, 'nav.label') });
      const links = within(nav).getAllByRole('link');
      expect(links[0]?.getAttribute('href')).toBe('/');
      const wishes = links[1];
      expect(wishes?.textContent.trim()).toBe(text(language, 'nav.wishes'));
      expect(wishes?.getAttribute('href')).toBe('/wishes');
    },
  );

  it('T021, FR-013: ссылка nav.wishes есть и у member', async () => {
    renderLayout(signOutSuccess, { ...ME, role: 'member' });

    const link = await screen.findByRole('link', { name: text('ru', 'nav.wishes') });
    expect(link.getAttribute('href')).toBe('/wishes');
  });
});

// F4 T029 · contracts/api.md, «Страницы web»: навигация — «Мои желания», «Мои вишлисты»,
// затем «События» (US5) и пункты F1.
describe('Layout: навигация F4', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F4 T029, N-UX-04: ссылка nav.wishlists на /wishlists — сразу после nav.wishes (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderLayout(signOutSuccess, { ...ME, profile: { ...ME.profile, language } });

      const nav = await screen.findByRole('navigation', { name: text(language, 'nav.label') });
      const links = within(nav).getAllByRole('link');
      expect(links[1]?.getAttribute('href')).toBe('/wishes');
      const wishlists = links[2];
      expect(wishlists?.textContent.trim()).toBe(text(language, 'nav.wishlists'));
      expect(wishlists?.getAttribute('href')).toBe('/wishlists');
    },
  );

  it('F4 T029: ссылка nav.wishlists есть и у member', async () => {
    renderLayout(signOutSuccess, { ...ME, role: 'member' });

    const link = await screen.findByRole('link', { name: text('ru', 'nav.wishlists') });
    expect(link.getAttribute('href')).toBe('/wishlists');
  });
});

// F4 T064, T065 · contracts/api.md, «Страницы web»: навигация по порядку — «Мои желания»,
// «Мои вишлисты», «События», затем пункты F1.
describe('Layout: навигация F4, события', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F4 T064, T065, F5 T022, N-UX-04: порядок — nav.wishes, nav.wishlists, nav.shared, nav.events на /events (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderLayout(signOutSuccess, { ...ME, profile: { ...ME.profile, language } });

      const nav = await screen.findByRole('navigation', { name: text(language, 'nav.label') });
      const links = within(nav).getAllByRole('link');
      // F5 T022: «Открытые мне» (`/shared`) — между «Мои вишлисты» и «События»
      // (specs/006-wishlist-access/contracts/api.md, «Страницы web»; ✅ Q-58).
      expect(links.slice(1, 5).map((link) => link.getAttribute('href'))).toEqual([
        '/wishes',
        '/wishlists',
        '/shared',
        '/events',
      ]);
      expect(links[4]?.textContent.trim()).toBe(text(language, 'nav.events'));
    },
  );

  it('F4 T064: ссылка nav.events есть и у member', async () => {
    renderLayout(signOutSuccess, { ...ME, role: 'member' });

    const link = await screen.findByRole('link', { name: text('ru', 'nav.events') });
    expect(link.getAttribute('href')).toBe('/events');
  });

  it('F4 T064 N-UX-04: подпись nav.events различается между ru и en', () => {
    expect(text('ru', 'nav.events')).not.toBe(text('en', 'nav.events'));
  });
});

// F5 T022 · User Story 1, сценарий 5: пункт навигации «Открытые мне» (FR-008; contracts/api.md,
// «Страницы web»: «Навигация `Layout`: «Открытые мне» (`/shared`) — после «Мои вишлисты»»; ✅ Q-58).
describe('Layout: навигация F5', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each(['ru', 'en'] as const)(
    'F5 T022 FR-008, ✅ Q-58: ссылка nav.shared на /shared — сразу после nav.wishlists (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderLayout(signOutSuccess, { ...ME, profile: { ...ME.profile, language } });

      const nav = await screen.findByRole('navigation', { name: text(language, 'nav.label') });
      const links = within(nav).getAllByRole('link');
      const wishlists = links.findIndex((link) => link.getAttribute('href') === '/wishlists');
      expect(wishlists).toBeGreaterThan(0);
      const shared = links[wishlists + 1];
      expect(shared?.getAttribute('href')).toBe('/shared');
      expect(shared?.textContent.trim()).toBe(text(language, 'nav.shared'));
    },
  );

  it.each(['member', 'admin'] as const)(
    'F5 T022 FR-008: ссылка nav.shared есть у %s',
    async (role) => {
      renderLayout(signOutSuccess, { ...ME, role });

      const link = await screen.findByRole('link', { name: text('ru', 'nav.shared') });
      expect(link.getAttribute('href')).toBe('/shared');
    },
  );

  it('F5 T022 N-UX-04: подпись nav.shared различается между ru и en', () => {
    expect(text('ru', 'nav.shared')).not.toBe(text('en', 'nav.shared'));
  });
});

// F7 T023 · contracts/api.md F7, «Страницы web»: после смены своей роли (E-11) и после отказа
// `403 FORBIDDEN` (актор снят с роли другим admin) — перезапрос E-2; ссылка «Приглашения»
// исчезает без перезагрузки страницы (FR-004; research.md R-11). Данные вымышленные (C14).
describe('Layout: смена своей роли (F7 US2)', () => {
  const SELF: Member = {
    profileId: ME.profile.id,
    displayName: ME.profile.displayName,
    role: 'admin',
  };
  const SECOND_ADMIN: Member = {
    profileId: '00000000-0000-4000-8000-000000000014',
    displayName: 'Галина',
    role: 'admin',
  };
  const MEMBERS: Member[] = [SELF, SECOND_ADMIN];

  function FamilyRoutes() {
    return (
      <Routes>
        <Route path="/login" element={<p>{LOGIN}</p>} />
        <Route element={<RequireAuth />}>
          <Route element={<Layout />}>
            <Route path="/" element={<FamilyPage />} />
          </Route>
        </Route>
      </Routes>
    );
  }

  // `respond` — ответ E-11; `me` на сервере после него — с ролью member в обоих случаях.
  function renderFamilyLayout(respond: (role: Member['role']) => Response) {
    let me: Me = ME;
    let members = MEMBERS;
    return renderWithProviders(<FamilyRoutes />, {
      route: '/',
      handlers: {
        'GET /api/me': () => jsonResponse(200, me),
        'GET /api/family/members': () => jsonResponse(200, { members }),
        // F8 T024 (P-21): блок «Детские профили» FamilyPage запрашивает CH-1.
        'GET /api/family/children': () => jsonResponse(200, { children: [] }),
        [`PUT /api/family/members/${SELF.profileId}/role`]: (init) => {
          const { role } = JSON.parse(init?.body as string) as { role: Member['role'] };
          me = { ...me, role: 'member' };
          members = members.map((row) =>
            row.profileId === SELF.profileId ? { ...row, role: 'member' } : row,
          );
          return respond(role);
        },
      },
    });
  }

  async function findOwnRemoveAdmin(): Promise<HTMLButtonElement> {
    const items = await screen.findAllByRole('listitem');
    const own = items.find((item) => item.textContent.includes(SELF.displayName));
    if (!own) throw new Error('Нет своей строки');
    return within(own).getByRole<HTMLButtonElement>('button', {
      name: text('ru', 'family.actions.removeAdmin'),
    });
  }

  function invitationsLink(): HTMLElement | null {
    return screen.queryByRole('link', { name: text('ru', 'nav.invitations') });
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('T023 AC-3, FR-004: admin снимает роль с себя — после ответа E-11 и перезапроса E-2 ссылка nav.invitations исчезает без перезагрузки', async () => {
    renderFamilyLayout((role) => jsonResponse(200, { ...SELF, role }));

    expect(await screen.findByRole('link', { name: text('ru', 'nav.invitations') })).toBeDefined();
    fireEvent.click(await findOwnRemoveAdmin());

    await waitFor(() => {
      expect(invitationsLink()).toBeNull();
    });
    expect(
      screen.queryByRole('button', { name: text('ru', 'family.actions.removeAdmin') }),
    ).toBeNull();
    expect(screen.queryByText(LOGIN)).toBeNull();
  });

  it('T023 contracts/api.md «Страницы web»: ответ 403 FORBIDDEN на E-11 — errors.forbidden, после перезапроса E-2 с role = "member" ссылка nav.invitations скрыта', async () => {
    renderFamilyLayout(() => errorResponse(403, 'FORBIDDEN'));

    expect(await screen.findByRole('link', { name: text('ru', 'nav.invitations') })).toBeDefined();
    fireEvent.click(await findOwnRemoveAdmin());

    await findAlert(text('ru', 'errors.forbidden'));
    await waitFor(() => {
      expect(invitationsLink()).toBeNull();
    });
    expect(
      screen.queryByRole('button', { name: text('ru', 'family.actions.removeAdmin') }),
    ).toBeNull();
  });
});

// F8 T032 · переключатель и метка профиля в каркасе (specs/007-child-profiles/research.md, R-11,
// R-17; contracts/api.md, «Страницы web»; spec.md FR-008…FR-010, FR-040, SC-002; US2 сценарии 2, 3,
// 5; решение владельца 2026-12-22 — страницы без выбранного профиля свои, «Семья» → «Пул» ведёт
// в свой пул). Приложение целиком: `AppRoutes` + адрес `MemoryRouter`. Данные вымышленные (C14).
describe('F8 T032 Layout: выбранный профиль', () => {
  const EMPTY_PAGE = { wishes: [], nextCursor: null };
  const handlers = {
    [CHILDREN_ROUTE]: childrenHandler(CHILD, SECOND_CHILD),
    'GET /api/wishes': () => jsonResponse(200, EMPTY_PAGE),
    'GET /api/wishlists': () => jsonResponse(200, { wishlists: [] }),
    'GET /api/events': () => jsonResponse(200, { events: [] }),
    'GET /api/shared-wishlists': () => jsonResponse(200, { wishlists: [], nextCursor: null }),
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
  };

  function renderApp(route: string, me: Me = MANAGER, extra = {}) {
    return renderWithProviders(
      <>
        <AppRoutes />
        <LocationProbe />
      </>,
      { route, me, handlers: { ...handlers, ...extra } },
    );
  }

  async function findSwitcher(language: Language = 'ru'): Promise<HTMLSelectElement> {
    const select = await screen.findByRole('combobox', {
      name: text(language, 'profiles.switcher.label'),
    });
    return select as HTMLSelectElement;
  }

  function navigation(language: Language = 'ru'): HTMLElement {
    return screen.getByRole('navigation', { name: text(language, 'nav.label') });
  }

  function navHref(key: string): string | null {
    return within(navigation())
      .getByRole('link', { name: text('ru', key) })
      .getAttribute('href');
  }

  async function waitForChildren(fetchMock: FetchMock) {
    await waitFor(() => {
      expect(requestCount(fetchMock, 'GET', CHILDREN_PATH)).toBeGreaterThan(0);
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F8 T032 FR-008, R-11: переключатель — в шапке, вне <nav>', async () => {
    renderApp('/wishes');

    const select = await findSwitcher();
    expect(select.closest('nav')).toBeNull();
    expect(select.closest('header')).not.toBeNull();
    expect(within(navigation()).queryByRole('combobox')).toBeNull();
  });

  it('F8 T032 FR-008, US2 сценарий 5: без управляемых детей — переключателя и метки нет, навигация как в F2', async () => {
    const { fetchMock } = renderApp('/wishes', MANAGER, {
      [CHILDREN_ROUTE]: childrenHandler(FOREIGN_CHILD),
    });

    await screen.findByRole('heading', { level: 1, name: text('ru', 'wishes.pool.title') });
    await waitForChildren(fetchMock);
    expect(screen.queryByRole('combobox')).toBeNull();
    expectNoProfileLabel(text('ru', 'profiles.label'));
    expect(navHref('nav.wishes')).toBe('/wishes');
    expectProfileHeader(fetchMock, null);
  });

  it('F8 T032 FR-010: на странице ребёнка «Пул», «Вишлисты», «События» — с префиксом; «Открытые мне», «Семья», «Настройки», «Приглашения» — без', async () => {
    const admin: Me = { ...MANAGER, role: 'admin' };
    renderApp(`/profiles/${CHILD.id}/wishes`, admin);

    await findSwitcher();
    await waitFor(() => {
      expect(navHref('nav.wishes')).toBe(`/profiles/${CHILD.id}/wishes`);
    });
    expect(navHref('nav.wishlists')).toBe(`/profiles/${CHILD.id}/wishlists`);
    expect(navHref('nav.events')).toBe(`/profiles/${CHILD.id}/events`);
    expect(navHref('nav.shared')).toBe('/shared');
    expect(navHref('nav.settings')).toBe('/settings');
    expect(navHref('nav.invitations')).toBe('/invitations');
    expect(
      within(navigation()).getByRole('link', { name: APP_INFO.name }).getAttribute('href'),
    ).toBe('/');
  });

  it('F8 T032 FR-011: на своей странице управляющего пункты навигации — без префикса', async () => {
    renderApp('/wishlists');

    await findSwitcher();
    expect(navHref('nav.wishes')).toBe('/wishes');
    expect(navHref('nav.wishlists')).toBe('/wishlists');
    expect(navHref('nav.events')).toBe('/events');
  });

  it('F8 T032 US2 сценарий 3, решение владельца 2026-12-22: со страницы ребёнка «Семья» → свои данные; затем «Пул» ведёт в свой пул', async () => {
    const { fetchMock } = renderApp(`/profiles/${CHILD.id}/wishes`);

    await findSwitcher();
    fireEvent.click(within(navigation()).getByRole('link', { name: APP_INFO.name }));
    await waitFor(() => {
      expect(currentPath()).toBe('/');
    });
    expect(navHref('nav.wishes')).toBe('/wishes');

    fetchMock.mockClear();
    fireEvent.click(within(navigation()).getByRole('link', { name: text('ru', 'nav.wishes') }));
    await waitFor(() => {
      expect(currentPath()).toBe('/wishes');
    });
    await screen.findByRole('heading', { level: 1, name: text('ru', 'wishes.pool.title') });
    await waitFor(() => {
      expect(requestCount(fetchMock, 'GET', '/api/wishes')).toBeGreaterThan(0);
    });
    expectProfileHeader(fetchMock, null);
  });

  it('F8 T032 US2 сценарий 3, FR-010: со страницы ребёнка «Открытые мне» — свой SH-1 без X-Profile-Id', async () => {
    const { fetchMock } = renderApp(`/profiles/${CHILD.id}/wishes`);

    await findSwitcher();
    fireEvent.click(within(navigation()).getByRole('link', { name: text('ru', 'nav.shared') }));

    await waitFor(() => {
      expect(currentPath()).toBe('/shared');
    });
    await waitFor(() => {
      expect(requestCount(fetchMock, 'GET', '/api/shared-wishlists')).toBeGreaterThan(0);
    });
    for (const call of fetchMock.mock.calls) {
      const url = new URL(
        typeof call[0] === 'string' ? call[0] : call[0] instanceof URL ? call[0].href : call[0].url,
        'http://localhost',
      );
      if (url.pathname !== '/api/shared-wishlists') continue;
      expect(new Headers(call[1]?.headers).has('x-profile-id')).toBe(false);
    }
  });

  it('F8 T032 US2 сценарий 2: выбор ребёнка в переключателе — пул ребёнка с меткой и заголовком X-Profile-Id', async () => {
    const { fetchMock } = renderApp('/wishes');

    fireEvent.change(await findSwitcher(), { target: { value: CHILD.id } });

    await waitFor(() => {
      expect(currentPath()).toBe(`/profiles/${CHILD.id}/wishes`);
    });
    await findProfileLabel(text('ru', 'profiles.label'), CHILD.displayName);
    await waitFor(() => {
      const scoped = fetchMock.mock.calls.filter(([, init]) =>
        new Headers(init?.headers).has('x-profile-id'),
      );
      expect(scoped.length).toBeGreaterThan(0);
    });
  });

  it.each([
    ['/wishes', `/profiles/${CHILD.id}/wishes`, 'wishes.pool.title'],
    ['/wishlists', `/profiles/${CHILD.id}/wishlists`, 'wishlists.list.title'],
    ['/events', `/profiles/${CHILD.id}/events`, 'events.list.title'],
  ])(
    'F8 T032 R-17: после выбора профиля на %s фокус — на заголовке h1 новой страницы',
    async (route, target, titleKey) => {
      renderApp(route);

      const select = await findSwitcher();
      select.focus();
      fireEvent.change(select, { target: { value: CHILD.id } });

      await waitFor(() => {
        expect(currentPath()).toBe(target);
      });
      const heading = await screen.findByRole('heading', { level: 1, name: text('ru', titleKey) });
      await waitFor(() => {
        expect(document.activeElement).toBe(heading);
      });
    },
  );

  it('F8 T032 R-17: после выбора своего профиля фокус — на заголовке h1', async () => {
    renderApp(`/profiles/${CHILD.id}/wishlists`);

    const select = await findSwitcher();
    const own = within(select).getAllByRole('option')[0] as HTMLOptionElement;
    select.focus();
    fireEvent.change(select, { target: { value: own.value } });

    await waitFor(() => {
      expect(currentPath()).toBe('/wishlists');
    });
    const heading = await screen.findByRole('heading', {
      level: 1,
      name: text('ru', 'wishlists.list.title'),
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
  });

  it.each([
    ['/wishes', 'wishes.pool.title'],
    ['/wishlists', 'wishlists.list.title'],
    ['/events', 'events.list.title'],
  ])(
    'F8 T032 FR-009, US2 сценарий 10: управляющий на своей странице %s — метка с его именем',
    async (route, titleKey) => {
      renderApp(route);

      await screen.findByRole('heading', { level: 1, name: text('ru', titleKey) });
      await findProfileLabel(text('ru', 'profiles.label'), MANAGER.profile.displayName);
    },
  );

  it('F8 T032 FR-040: при выбранном ребёнке язык интерфейса — язык Me вошедшего (en)', async () => {
    const english: Me = { ...MANAGER, profile: { ...MANAGER.profile, language: 'en' } };
    renderApp(`/profiles/${CHILD.id}/wishes`, english);

    expect(
      await screen.findByRole('heading', { level: 1, name: text('en', 'wishes.pool.title') }),
    ).toBeDefined();
    await findSwitcher('en');
    await findProfileLabel(text('en', 'profiles.label'), CHILD.displayName);
    expect(navigation('en')).toBeDefined();
  });
});
