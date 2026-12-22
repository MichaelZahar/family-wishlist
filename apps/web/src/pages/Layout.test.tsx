import type { Me, Member } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';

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
