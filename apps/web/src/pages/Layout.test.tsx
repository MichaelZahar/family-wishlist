import { APP_INFO, type Me, type Member } from '@family-wishlist/shared';
import { focusManager, onlineManager, type QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { Route, Routes, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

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
  type FetchHandler,
  type FetchHandlers,
  type FetchMock,
} from '../test/render';
import {
  FEED_COUNT_PATH,
  FEED_COUNT_ROUTE,
  FEED_PATH,
  FEED_VIEWED_ROUTE,
  feedCountHandler,
  feedHandlers,
  feedResponse,
  makeAddedEntry,
  makeUpdatedEntry,
  SECOND_ME,
  viewedBodies,
  viewedResponse,
} from '../test/feed';
import { LocationProbe } from '../test/location';
import {
  CHILD,
  CHILDREN_PATH,
  CHILDREN_ROUTE,
  childrenHandler,
  currentPath,
  expectNoProfileHeaderOutsideScope,
  expectNoProfileLabel,
  expectProfileHeader,
  findProfileLabel,
  FOREIGN_CHILD,
  MANAGER,
  requestCount,
  SECOND_CHILD,
} from '../test/profiles';
import {
  hiddenResponse,
  hideRoute,
  makeReminder,
  makeReminders,
  refocusWindow,
  REMINDERS_PATH,
  REMINDERS_ROUTE,
  remindersHandler,
  settle,
} from '../test/reminders';
import { reservationsHandler, sharedReservationsRoute } from '../test/reservations';
import { expectNoSignal, expectOneSignal, openOtherTab } from '../test/session-channel';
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
  return renderWithProviders(<TestRoutes />, {
    route: '/',
    handlers: {
      // F15 T018 (R-12): каркас запрашивает RM-1.
      [REMINDERS_ROUTE]: remindersHandler(),
      [FEED_COUNT_ROUTE]: feedCountHandler(),
      'GET /api/me': () =>
        signedOut ? errorResponse(401, 'UNAUTHENTICATED') : jsonResponse(200, me),
      [SIGN_OUT_ROUTE]: async () => {
        const response = await signOut();
        signedOut = response.ok;
        return response;
      },
    },
  });
}

// F6 R-15, «Кэш до первого монтирования»: `RequireAuth` удаляет кэш при первом монтировании, поэтому
// данные семьи кладутся после появления страницы.
function seedFamilyCache(queryClient: QueryClient): void {
  queryClient.setQueryData(OTHER_QUERY_KEY, OTHER_QUERY_DATA);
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
    seedFamilyCache(queryClient);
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
      seedFamilyCache(queryClient);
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
    'F4 T064, T065, F5 T022, F14 T029, N-UX-04: порядок — nav.wishes, nav.wishlists, nav.shared, nav.feed, nav.giftNotes (F16), nav.events на /events (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      renderLayout(signOutSuccess, { ...ME, profile: { ...ME.profile, language } });

      const nav = await screen.findByRole('navigation', { name: text(language, 'nav.label') });
      const links = within(nav).getAllByRole('link');
      // F5 T022: «Открытые мне» (`/shared`) — между «Мои вишлисты» и «События»
      // (specs/006-wishlist-access/contracts/api.md, «Страницы web»; ✅ Q-58).
      // F14 T029: «Обновления» (`/feed`) — сразу после «Открытые мне» (FR-001;
      // specs/009-updates-feed/contracts/api.md, «Страницы web»).
      expect(links.slice(1, 7).map((link) => link.getAttribute('href'))).toEqual([
        '/wishes',
        '/wishlists',
        '/shared',
        '/feed',
        '/gift-notes',
        '/events',
      ]);
      expect(links[6]?.textContent.trim()).toBe(text(language, 'nav.events'));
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

// F14 T029 · пункт навигации «Обновления» (specs/009-updates-feed/spec.md FR-001, FR-016;
// contracts/api.md, «Страницы web»). Счётчик — T061.
describe('Layout: навигация F14', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it.each([
    ['ru', 'member', 'Обновления'],
    ['ru', 'admin', 'Обновления'],
    ['en', 'member', 'Updates'],
  ] as const)(
    'F14 T029 FR-001: ссылка nav.feed на /feed — сразу после nav.shared (%s, %s)',
    async (language, role, label) => {
      await i18n.changeLanguage(language);
      renderLayout(signOutSuccess, { ...ME, role, profile: { ...ME.profile, language } });

      const nav = await screen.findByRole('navigation', { name: text(language, 'nav.label') });
      const links = within(nav).getAllByRole('link');
      const shared = links.findIndex((link) => link.getAttribute('href') === '/shared');
      expect(shared).toBeGreaterThan(0);
      const feed = links[shared + 1];
      expect(feed?.getAttribute('href')).toBe('/feed');
      expect(feed?.textContent.trim()).toBe(label);
    },
  );

  it('F14 T029 FR-016: на странице ребёнка ссылка nav.feed — без префикса профиля', async () => {
    renderWithProviders(<AppRoutes />, {
      route: `/profiles/${CHILD.id}/wishes`,
      me: MANAGER,
      handlers: {
        [CHILDREN_ROUTE]: childrenHandler(CHILD),
        [REMINDERS_ROUTE]: remindersHandler(),
        [FEED_COUNT_ROUTE]: feedCountHandler(),
        'GET /api/wishes': () => jsonResponse(200, { wishes: [], nextCursor: null }),
      },
    });

    await findProfileLabel(text('ru', 'profiles.label'), CHILD.displayName);
    const nav = screen.getByRole('navigation', { name: text('ru', 'nav.label') });
    expect(within(nav).getByRole('link', { name: 'Обновления' }).getAttribute('href')).toBe(
      '/feed',
    );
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
        [REMINDERS_ROUTE]: remindersHandler(),
        [FEED_COUNT_ROUTE]: feedCountHandler(),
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
    [REMINDERS_ROUTE]: remindersHandler(),
    [FEED_COUNT_ROUTE]: feedCountHandler(),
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

// F15 T018 · счётчик напоминаний у «Открытые мне» (specs/008-event-reminders/contracts/api.md,
// «Страницы web»; research.md, R-9, R-11, R-12; spec.md US1.1, US1.5, FR-017, FR-035, SC-006).
// Разметка: внутри ссылки число — `aria-hidden`, рядом скрытый визуально текст; доступное имя —
// «Открытые мне, 2 напоминания». Данные вымышленные (C14).
describe('F15 T018 Layout: счётчик напоминаний', () => {
  const NAMES: Record<Language, string> = { ru: 'Открытые мне', en: text('en', 'nav.shared') };
  const PAGE_HANDLERS: FetchHandlers = {
    [CHILDREN_ROUTE]: childrenHandler(CHILD),
    [FEED_COUNT_ROUTE]: feedCountHandler(),
    'GET /api/wishes': () => jsonResponse(200, { wishes: [], nextCursor: null }),
    'GET /api/wishlists': () => jsonResponse(200, { wishlists: [] }),
    'GET /api/events': () => jsonResponse(200, { events: [] }),
    'GET /api/shared-wishlists': () => jsonResponse(200, { wishlists: [], nextCursor: null }),
    [sharedReservationsRoute('00000000-0000-4000-8000-0000000000f1')]: reservationsHandler(),
    'GET /api/family/members': () => jsonResponse(200, { members: [] }),
  };

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  function renderApp(
    route: string,
    reminders: FetchHandler,
    me: Me = MANAGER,
    extra: FetchHandlers = {},
  ) {
    return renderWithProviders(
      <>
        <AppRoutes />
        <LocationProbe />
      </>,
      { route, me, handlers: { ...PAGE_HANDLERS, [REMINDERS_ROUTE]: reminders, ...extra } },
    );
  }

  function reminderRequests(fetchMock: FetchMock): number {
    return requestCount(fetchMock, 'GET', REMINDERS_PATH);
  }

  // Ссылка по точному доступному имени; видимое число — отдельный элемент `aria-hidden`.
  async function expectCounter(name: string, count: number) {
    const link = await screen.findByRole('link', { name });
    expect(link.getAttribute('href')).toBe('/shared');
    const hidden = [...link.querySelectorAll('span[aria-hidden="true"]')];
    expect(hidden.map((element) => element.textContent.trim())).toEqual([String(count)]);
  }

  // Счётчика нет: доступное имя и весь текст ссылки — только `nav.shared`.
  function expectNoCounter() {
    const link = screen.getByRole('link', { name: NAMES.ru });
    expect(link.textContent.trim()).toBe(NAMES.ru);
  }

  it.each<[Language, number, string]>([
    ['ru', 1, '1 напоминание'],
    ['ru', 2, '2 напоминания'],
    ['ru', 5, '5 напоминаний'],
    ['en', 1, '1 reminder'],
    ['en', 2, '2 reminders'],
  ])(
    'F15 T018 US1.1, FR-017, FR-035: доступное имя ссылки (%s, %i) — «…, %s»',
    async (language, count, counter) => {
      await i18n.changeLanguage(language);
      renderApp('/wishes', remindersHandler(...makeReminders(count)), {
        ...MANAGER,
        profile: { ...MANAGER.profile, language },
      });

      await expectCounter(`${NAMES[language]}, ${counter}`, count);
    },
  );

  it('F15 T018 SC-006: три вишлиста одного события — счётчик 1', async () => {
    const wishlists = makeReminders(3).flatMap((reminder) => reminder.wishlists);
    renderApp('/wishes', remindersHandler(makeReminder({ wishlists })));

    await expectCounter('Открытые мне, 1 напоминание', 1);
  });

  // Ответ обработан — счётчика нет; следующий ответ с напоминаниями — счётчик есть.
  it.each<[string, 'success' | 'error', FetchHandler]>([
    ['0 напоминаний', 'success', remindersHandler()],
    ['ошибка RM-1', 'error', () => errorResponse(500, 'INTERNAL_ERROR')],
  ])(
    'F15 T018 US1.5, FR-017, R-9: %s — имя ссылки прежнее, счётчика и сообщения нет',
    async (_title, status, first) => {
      let handler = first;
      const { queryClient } = renderApp('/wishes', (init) => handler(init));

      await waitFor(() => {
        expect(queryClient.getQueryState(['reminders'])?.status).toBe(status);
      });
      await settle();
      expectNoCounter();
      expect(screen.queryByRole('alert')).toBeNull();

      handler = remindersHandler(...makeReminders(2));
      refocusWindow();
      await expectCounter('Открытые мне, 2 напоминания', 2);
    },
  );

  it('F15 T018 R-9: первый RM-1 успешен, повторный — ошибка при данных в кэше: счётчика и сообщения нет; следующий успешный возвращает счётчик', async () => {
    let handler: FetchHandler = remindersHandler(...makeReminders(2));
    const { queryClient } = renderApp('/wishes', (init) => handler(init));
    await expectCounter('Открытые мне, 2 напоминания', 2);

    handler = () => errorResponse(500, 'INTERNAL_ERROR');
    refocusWindow();
    await waitFor(() => {
      expect(queryClient.getQueryState(['reminders'])?.status).toBe('error');
    });
    await settle();
    expect(queryClient.getQueryData(['reminders'])).toBeDefined();
    expectNoCounter();
    expect(screen.queryByRole('alert')).toBeNull();

    handler = remindersHandler(...makeReminders(2));
    refocusWindow();
    await expectCounter('Открытые мне, 2 напоминания', 2);
  });

  it('F15 T018 FR-017: напоминаний не стало — счётчик исчезает', async () => {
    let handler = remindersHandler(...makeReminders(2));
    renderApp('/wishes', (init) => handler(init));
    await expectCounter('Открытые мне, 2 напоминания', 2);

    handler = remindersHandler();
    refocusWindow();

    await waitFor(expectNoCounter);
  });

  it.each([
    '/',
    '/wishes',
    '/wishlists',
    '/events',
    '/settings',
    '/invitations',
    '/shared',
    '/shared/00000000-0000-4000-8000-0000000000f1',
    `/profiles/${CHILD.id}/wishes`,
  ])('F15 T018 US1.1, FR-017: счётчик на %s; один запрос RM-1 без X-Profile-Id', async (route) => {
    const { fetchMock } = renderApp(route, remindersHandler(...makeReminders(2)));

    await expectCounter('Открытые мне, 2 напоминания', 2);
    await settle();
    expect(currentPath()).toBe(route);
    expect(reminderRequests(fetchMock)).toBe(1);
    expectNoProfileHeaderOutsideScope(fetchMock);
  });

  it('F15 T018 R-9, SC-006, FR-005: переход между страницами RM-1 не повторяет, открытие /shared — повторяет; счётчик равен числу напоминаний блока', async () => {
    let handler = remindersHandler(...makeReminders(1));
    const { fetchMock } = renderApp('/wishes', (init) => handler(init));
    await expectCounter('Открытые мне, 1 напоминание', 1);

    handler = remindersHandler(...makeReminders(3));
    fireEvent.click(screen.getByRole('link', { name: text('ru', 'nav.events') }));
    await screen.findByRole('heading', { level: 1, name: text('ru', 'events.list.title') });
    await settle();
    expect(reminderRequests(fetchMock)).toBe(1);
    await expectCounter('Открытые мне, 1 напоминание', 1);

    fireEvent.click(screen.getByRole('link', { name: 'Открытые мне, 1 напоминание' }));

    await expectCounter('Открытые мне, 3 напоминания', 3);
    expect(reminderRequests(fetchMock)).toBe(2);
    const block = (await screen.findByRole('heading', { level: 2, name: 'Напоминания' })).closest(
      'section',
    );
    expect(block?.querySelectorAll('a[href^="/shared/"]')).toHaveLength(3);
  });

  it('F15 T049 US5.1, SC-006: «Скрыть» на /shared — счётчик уменьшается вместе с блоком; скрыто последнее — счётчика нет', async () => {
    const reminders = makeReminders(2);
    let shown = reminders;
    const hideHandlers = Object.fromEntries(
      reminders.map(({ eventId }) => [
        hideRoute(eventId),
        () => {
          shown = shown.filter((reminder) => reminder.eventId !== eventId);
          return hiddenResponse();
        },
      ]),
    );
    renderApp('/shared', () => remindersHandler(...shown)(undefined), MANAGER, hideHandlers);
    const hideButtons = () => screen.queryAllByRole('button', { name: /^Скрыть: / });
    await expectCounter('Открытые мне, 2 напоминания', 2);
    expect(hideButtons()).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Скрыть: Событие 01' }));

    await expectCounter('Открытые мне, 1 напоминание', 1);
    expect(hideButtons()).toHaveLength(1);
    await settle();
    await expectCounter('Открытые мне, 1 напоминание', 1);

    fireEvent.click(screen.getByRole('button', { name: 'Скрыть: Событие 02' }));

    await waitFor(expectNoCounter);
    expect(hideButtons()).toHaveLength(0);
    await settle();
    expectNoCounter();
  });

  // `Layout` без `RequireAuth`: каркас виден и до ответа E-2.
  function renderBareLayout(meHandler: FetchHandler) {
    return renderWithProviders(
      <Routes>
        <Route element={<Layout />}>
          <Route path="/" element={<p>{HOME}</p>} />
        </Route>
      </Routes>,
      {
        handlers: {
          ...PAGE_HANDLERS,
          'GET /api/me': meHandler,
          [REMINDERS_ROUTE]: remindersHandler(...makeReminders(2)),
        },
      },
    );
  }

  it('F15 T018 R-9: пока me не загружен, RM-1 не уходит; после загрузки — один запрос', async () => {
    const pending = deferredResponse();
    const { fetchMock } = renderBareLayout(() => pending.promise);

    await settle();
    expectNoCounter();
    expect(reminderRequests(fetchMock)).toBe(0);

    pending.resolve(jsonResponse(200, MANAGER));
    await expectCounter('Открытые мне, 2 напоминания', 2);
    expect(reminderRequests(fetchMock)).toBe(1);
  });

  it('F15 T018 R-9, FR-032: без сессии (me = null) RM-1 не уходит; с появлением сессии — уходит', async () => {
    let me: Me | null = null;
    const { fetchMock, queryClient } = renderBareLayout(() =>
      me ? jsonResponse(200, me) : errorResponse(401, 'UNAUTHENTICATED'),
    );

    await waitFor(() => {
      expect(queryClient.getQueryData(meQueryKey)).toBeNull();
    });
    await settle();
    expectNoCounter();
    expect(reminderRequests(fetchMock)).toBe(0);

    me = MANAGER;
    refocusWindow();
    await expectCounter('Открытые мне, 2 напоминания', 2);
  });
});

// F14 T061 · счётчик новых записей у «Обновления» (US3.1, US3.2, US3.5, US3.8;
// specs/009-updates-feed/spec.md FR-025, FR-027, FR-030; research.md, R-14, R-15; SR-3). Разметка — как
// у счётчика F15: внутри ссылки число — `aria-hidden`, рядом скрытый визуально текст. Данные
// вымышленные (C14).
describe('F14 T061 Layout: счётчик новых записей', () => {
  const PAGE_HANDLERS: FetchHandlers = {
    ...feedHandlers(),
    [REMINDERS_ROUTE]: remindersHandler(),
    [CHILDREN_ROUTE]: childrenHandler(CHILD),
    'GET /api/wishes': () => jsonResponse(200, { wishes: [], nextCursor: null }),
    'GET /api/wishlists': () => jsonResponse(200, { wishlists: [] }),
    'GET /api/events': () => jsonResponse(200, { events: [] }),
    'GET /api/shared-wishlists': () => jsonResponse(200, { wishlists: [], nextCursor: null }),
    'GET /api/family/members': () => jsonResponse(200, { members: [] }),
  };

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
  });

  function renderApp(
    route: string,
    count: FetchHandler,
    { me = MANAGER, ...extra }: { me?: Me; handlers?: FetchHandlers } = {},
  ) {
    return renderWithProviders(
      <>
        <AppRoutes />
        <LocationProbe />
      </>,
      { route, me, handlers: { ...PAGE_HANDLERS, [FEED_COUNT_ROUTE]: count, ...extra.handlers } },
    );
  }

  function countRequests(fetchMock: FetchMock): number {
    return requestCount(fetchMock, 'GET', FEED_COUNT_PATH);
  }

  async function expectCounter(name: string, visible: string) {
    const link = await screen.findByRole('link', { name });
    expect(link.getAttribute('href')).toBe('/feed');
    const hidden = [...link.querySelectorAll('span[aria-hidden="true"]')];
    expect(hidden.map((element) => element.textContent.trim())).toEqual([visible]);
  }

  function expectNoCounter() {
    const link = screen.getByRole('link', { name: 'Обновления' });
    expect(link.textContent.trim()).toBe('Обновления');
  }

  function reconnect() {
    act(() => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
  }

  // Больше 99 видимое число — «99+», текст для скринридера — точное число.
  it.each<[Language, number, string, string]>([
    ['ru', 1, 'Обновления, 1 новая запись', '1'],
    ['ru', 2, 'Обновления, 2 новые записи', '2'],
    ['ru', 5, 'Обновления, 5 новых записей', '5'],
    ['ru', 99, 'Обновления, 99 новых записей', '99'],
    ['ru', 100, 'Обновления, 100 новых записей', '99+'],
    ['en', 1, 'Updates, 1 new update', '1'],
    ['en', 2, 'Updates, 2 new updates', '2'],
    ['en', 100, 'Updates, 100 new updates', '99+'],
  ])(
    'F14 T061 US3.1, FR-025, R-15: %s, %i — доступное имя «%s», видимое число %s',
    async (language, count, name, visible) => {
      await i18n.changeLanguage(language);
      renderApp('/wishes', feedCountHandler(count), {
        me: { ...MANAGER, profile: { ...MANAGER.profile, language } },
      });

      await expectCounter(name, visible);
    },
  );

  it.each<[string, FetchHandler]>([
    ['0 новых записей', feedCountHandler(0)],
    ['ошибка FD-2', () => errorResponse(500, 'INTERNAL_ERROR')],
  ])(
    'F14 T061 US3.5, FR-025, R-14: %s — счётчика и сообщения нет; следующий ответ 2 — счётчик есть',
    async (_title, first) => {
      let handler = first;
      const { fetchMock } = renderApp('/wishes', (init) => handler(init));

      await waitFor(() => {
        expect(countRequests(fetchMock)).toBe(1);
      });
      await settle();
      expectNoCounter();
      expect(screen.queryByRole('alert')).toBeNull();

      handler = feedCountHandler(2);
      refocusWindow();
      await expectCounter('Обновления, 2 новые записи', '2');
    },
  );

  it.each<[string, FetchHandler]>([
    ['0 новых записей', feedCountHandler(0)],
    ['ошибка', () => errorResponse(500, 'INTERNAL_ERROR')],
  ])(
    'F14 T061 FR-025, R-14: повторный FD-2 — %s при числе в кэше: счётчик исчезает, сообщения нет',
    async (_title, next) => {
      let handler = feedCountHandler(2);
      renderApp('/wishes', (init) => handler(init));
      await expectCounter('Обновления, 2 новые записи', '2');

      handler = next;
      refocusWindow();

      await waitFor(expectNoCounter);
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it.each([
    ['возврат фокуса', refocusWindow],
    ['восстановление сети', reconnect],
  ])('F14 T061 R-14: %s — FD-2 запрошен снова, число новое', async (_title, event) => {
    let handler = feedCountHandler(1);
    const { fetchMock } = renderApp('/wishes', (init) => handler(init));
    await expectCounter('Обновления, 1 новая запись', '1');

    handler = feedCountHandler(5);
    event();

    await expectCounter('Обновления, 5 новых записей', '5');
    expect(countRequests(fetchMock)).toBe(2);
  });

  it.each([
    '/',
    '/wishes',
    '/wishlists',
    '/events',
    '/settings',
    '/invitations',
    '/shared',
    '/shared/00000000-0000-4000-8000-0000000000f1',
    `/profiles/${CHILD.id}/wishes`,
  ])('F14 T061 FR-016, FR-025: счётчик на %s; один FD-2 без X-Profile-Id', async (route) => {
    const { fetchMock } = renderApp(route, feedCountHandler(2));

    await expectCounter('Обновления, 2 новые записи', '2');
    await settle();
    expect(currentPath()).toBe(route);
    expect(countRequests(fetchMock)).toBe(1);
    expectNoProfileHeaderOutsideScope(fetchMock);
  });

  it('F14 T061 US3.1, FR-030: счётчики F14 и F15 — рядом, каждый со своим числом; меняются независимо', async () => {
    let count = feedCountHandler(2);
    let reminders = remindersHandler(makeReminder());
    renderApp('/wishes', (init) => count(init), {
      handlers: { [REMINDERS_ROUTE]: (init) => reminders(init) },
    });
    await expectCounter('Обновления, 2 новые записи', '2');
    const shared = await screen.findByRole('link', { name: 'Открытые мне, 1 напоминание' });
    const links = within(screen.getByRole('navigation')).getAllByRole('link');
    expect(links[links.indexOf(shared) + 1]?.getAttribute('href')).toBe('/feed');

    count = () => errorResponse(500, 'INTERNAL_ERROR');
    reminders = remindersHandler(...makeReminders(2));
    refocusWindow();
    await screen.findByRole('link', { name: 'Открытые мне, 2 напоминания' });
    await waitFor(expectNoCounter);

    count = feedCountHandler(5);
    reminders = () => errorResponse(500, 'INTERNAL_ERROR');
    refocusWindow();
    await expectCounter('Обновления, 5 новых записей', '5');
    await screen.findByRole('link', { name: 'Открытые мне' });
  });

  // Сервер: FD-3 обнуляет число.
  function renderFeedServer(feed: FetchHandler) {
    const server = { count: 2 };
    const result = renderApp('/wishes', () => feedCountHandler(server.count)(undefined), {
      handlers: {
        [`GET ${FEED_PATH}`]: feed,
        [FEED_VIEWED_ROUTE]: () => {
          server.count = 0;
          return viewedResponse();
        },
      },
    });
    return { ...result, server };
  }

  async function openFeed() {
    await expectCounter('Обновления, 2 новые записи', '2');
    fireEvent.click(screen.getByRole('link', { name: 'Обновления, 2 новые записи' }));
    await screen.findByRole('heading', { level: 1, name: 'Обновления' });
  }

  it('F14 T061 US3.2, FR-027: открытие ленты — FD-3 с asOf, счётчика нет; новая запись — счётчик 1', async () => {
    const response = feedResponse([makeAddedEntry(), makeUpdatedEntry()]);
    const { fetchMock, server } = renderFeedServer(() => jsonResponse(200, response));
    await openFeed();

    await waitFor(expectNoCounter);
    expect(viewedBodies(fetchMock)).toEqual([{ asOf: response.asOf }]);

    server.count = 1;
    refocusWindow();
    await expectCounter('Обновления, 1 новая запись', '1');
    expect(requestCount(fetchMock, 'GET', FEED_PATH)).toBe(1);
  });

  it('F14 T061 US3.8, FR-028: лента не загрузилась — сообщение об ошибке, счётчик прежний', async () => {
    const { fetchMock } = renderFeedServer(() => errorResponse(500, 'INTERNAL_ERROR'));
    await openFeed();

    await findAlert(text('ru', 'errors.generic'));
    await settle();
    await expectCounter('Обновления, 2 новые записи', '2');
    expect(viewedBodies(fetchMock)).toEqual([]);
  });

  // `Layout` без `RequireAuth`: каркас виден и без сессии.
  function renderBareLayout(meHandler: FetchHandler) {
    return renderWithProviders(
      <Routes>
        <Route element={<Layout />}>
          <Route path="/" element={<p>{HOME}</p>} />
        </Route>
      </Routes>,
      {
        handlers: {
          ...PAGE_HANDLERS,
          'GET /api/me': meHandler,
          [FEED_COUNT_ROUTE]: feedCountHandler(2),
        },
      },
    );
  }

  it('F14 T061 R-14: пока me не загружен, FD-2 не уходит; после загрузки — один запрос', async () => {
    const pending = deferredResponse();
    const { fetchMock } = renderBareLayout(() => pending.promise);

    await settle();
    expectNoCounter();
    expect(countRequests(fetchMock)).toBe(0);

    pending.resolve(jsonResponse(200, MANAGER));
    await expectCounter('Обновления, 2 новые записи', '2');
    expect(countRequests(fetchMock)).toBe(1);
  });

  it('F14 T061 R-14, FR-015: без сессии (me = null) FD-2 не уходит; с появлением сессии — уходит', async () => {
    let me: Me | null = null;
    const { fetchMock, queryClient } = renderBareLayout(() =>
      me ? jsonResponse(200, me) : errorResponse(401, 'UNAUTHENTICATED'),
    );
    await waitFor(() => {
      expect(queryClient.getQueryData(meQueryKey)).toBeNull();
    });
    await settle();
    expectNoCounter();
    expect(countRequests(fetchMock)).toBe(0);

    me = MANAGER;
    refocusWindow();
    await expectCounter('Обновления, 2 новые записи', '2');
  });

  it('F14 T061 SR-3, FR-015, N-SEC-02: в другой вкладке вошёл Б — после обновления me числа А нет и до ответа FD-2, затем число Б', async () => {
    const second = deferredResponse();
    let me = MANAGER;
    const { queryClient } = renderApp(
      '/wishes',
      // Копия: по фокусу FD-2 может уйти и под прежним ключом.
      async (init) => (me === MANAGER ? feedCountHandler(2)(init) : (await second.promise).clone()),
      { handlers: { 'GET /api/me': () => jsonResponse(200, me) } },
    );
    await expectCounter('Обновления, 2 новые записи', '2');

    me = SECOND_ME;
    refocusWindow();
    await waitFor(() => {
      expect(queryClient.getQueryData(meQueryKey)).toEqual(SECOND_ME);
    });
    await settle();
    expectNoCounter();

    second.resolve(await feedCountHandler(1)(undefined));
    await expectCounter('Обновления, 1 новая запись', '1');
  });
});

// F6 T016 · сигнал смены сессии соседним вкладкам (specs/010-reservations/research.md, R-13; F-1).
describe('F6 T016 Layout: сигнал смены сессии', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  it('F6 T016 R-13, FR-012: ошибка выхода — сигнала нет; успешный выход — один сигнал changed', async () => {
    let attempts = 0;
    const tab = openOtherTab();
    renderLayout(() => {
      attempts += 1;
      return attempts === 1 ? errorResponse(500, 'INTERNAL_ERROR') : signOutSuccess();
    });

    const button = await findSignOut('ru');
    fireEvent.click(button);
    await findAlert(text('ru', 'errors.generic'));
    await expectNoSignal(tab);

    fireEvent.click(button);
    expect(await screen.findByText(LOGIN)).toBeDefined();
    await expectOneSignal(tab);
  });
});

// F11 T005 (specs/013-pwa/spec.md, US3). Что видно при какой ширине, решает CSS: `e2e/pwa.spec.ts`.
describe('F11 T005 Layout: меню и текущий раздел', () => {
  const menuButton = () => screen.getByRole('button', { name: text('ru', 'nav.menu') });

  async function renderApp(route: string, extra?: ReactNode) {
    const app = (
      <>
        <AppRoutes />
        {extra}
      </>
    );
    renderWithProviders(app, {
      route,
      me: ME,
      handlers: {
        [REMINDERS_ROUTE]: remindersHandler(),
        [FEED_COUNT_ROUTE]: feedCountHandler(),
        [CHILDREN_ROUTE]: childrenHandler(),
      },
    });
    return screen.findByRole('navigation', { name: text('ru', 'nav.label') });
  }

  function expectMenu(open: boolean) {
    const button = menuButton();
    const menu = document.getElementById(button.getAttribute('aria-controls') ?? '');
    expect(button.getAttribute('aria-expanded')).toBe(String(open));
    expect(menu?.classList.contains('nav-menu-open')).toBe(open);
    return menu as HTMLElement;
  }

  it('US3.2: «Меню» открывает и закрывает Идеи подарков (F16), События, Приглашения, Настройки, Выйти', async () => {
    await renderApp('/wishes');
    const menu = expectMenu(false);
    fireEvent.click(menuButton());
    expectMenu(true);
    expect(
      within(menu)
        .getAllByRole('link')
        .map((link) => link.getAttribute('href')),
    ).toEqual(['/gift-notes', '/events', '/invitations', '/settings']);
    expect(within(menu).getByRole('button', { name: text('ru', 'nav.signOut') })).toBeDefined();
    fireEvent.click(menuButton());
    expectMenu(false);
  });

  it('US3.2: переход из меню закрывает его, фокус — на «Меню»', async () => {
    await renderApp('/wishes');
    fireEvent.click(menuButton());
    const link = screen.getByRole('link', { name: text('ru', 'nav.events') });
    link.focus();
    fireEvent.click(link);
    await waitFor(() => {
      expectMenu(false);
    });
    expect(document.activeElement).toBe(menuButton());
  });

  it('US3.2: переход на вкладку внизу тоже закрывает меню', async () => {
    await renderApp('/wishes');
    fireEvent.click(menuButton());
    fireEvent.click(screen.getByRole('link', { name: text('ru', 'nav.feed') }));
    await waitFor(() => {
      expectMenu(false);
    });
  });

  it('US3.2: возврат по истории меню не открывает', async () => {
    function Back() {
      const navigate = useNavigate();
      return (
        <button type="button" onClick={() => void navigate(-1)}>
          назад
        </button>
      );
    }
    await renderApp('/wishes', <Back />);
    fireEvent.click(menuButton());
    fireEvent.click(screen.getByRole('link', { name: text('ru', 'nav.events') }));
    await screen.findByRole('heading', { level: 1, name: text('ru', 'events.list.title') });
    fireEvent.click(screen.getByRole('button', { name: 'назад' }));
    await screen.findByRole('heading', { level: 1, name: text('ru', 'wishes.pool.title') });
    expectMenu(false);
  });

  it('US3.1: переход открывает страницу с начала, а не с прежней прокрутки', async () => {
    await renderApp('/wishes');
    document.documentElement.scrollTop = 500;
    fireEvent.click(screen.getByRole('link', { name: text('ru', 'nav.wishlists') }));
    await waitFor(() => {
      expect(document.documentElement.scrollTop).toBe(0);
    });
  });

  it('US3.2: Esc закрывает меню, фокус — на «Меню»', async () => {
    await renderApp('/wishes');
    fireEvent.click(menuButton());
    const link = screen.getByRole('link', { name: text('ru', 'nav.settings') });
    link.focus();
    fireEvent.keyDown(link, { key: 'Escape' });
    expectMenu(false);
    expect(document.activeElement).toBe(menuButton());
  });

  it.each([
    ['/', '/'],
    ['/wishes/new', '/wishes'],
    ['/wishlists/archive', '/wishlists'],
    ['/shared/archive', '/shared'],
    ['/feed', '/feed'],
    ['/events/new', '/events'],
    [`/profiles/${CHILD.id}/wishlists`, `/profiles/${CHILD.id}/wishlists`],
  ])('US3.4, R-PWA-07: %s — текущий раздел %s, один', async (route, href) => {
    const nav = await renderApp(route);
    await waitFor(() => {
      const current = within(nav)
        .getAllByRole('link')
        .filter((link) => link.getAttribute('aria-current') === 'page');
      expect(current.map((link) => link.getAttribute('href'))).toEqual([href]);
    });
  });
});
