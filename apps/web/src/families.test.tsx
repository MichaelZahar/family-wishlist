import { type Family, type Me } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppRoutes } from './App';
import { meQueryKey } from './auth/use-me';
import i18n from './i18n';
import { FEED_COUNT_ROUTE, feedCountHandler } from './test/feed';
import { GOOGLE_STATUS_ROUTE, googleStatusHandler } from './test/google';
import { LocationProbe } from './test/location';
import { jsonBody, requestsTo, text } from './test/page';
import { CHILDREN_ROUTE, childrenHandler, currentPath } from './test/profiles';
import {
  errorResponse,
  jsonResponse,
  makeMe,
  renderWithProviders,
  type FetchHandlers,
} from './test/render';
import { REMINDERS_ROUTE, remindersHandler, settle } from './test/reminders';
import { expectNoSignal, expectOneSignal, openOtherTab } from './test/session-channel';

// F12 (specs/015-multiple-families/spec.md, US1…US3, US6): семьи аккаунта в web. Данные
// вымышленные, токен — заведомо фиктивная строка (C14).

const TOKEN = 'fake-invite-token-CCCCCCCCCCCCCCCCCCCCCCCCCC';
const HOME: Family = { id: '00000000-0000-4000-8000-000000000003', name: 'Дом' };
const OTHER: Family = { id: '00000000-0000-4000-8000-000000000103', name: 'Дача' };
const IN_HOME = makeMe({ family: HOME });
const IN_OTHER = makeMe({
  family: OTHER,
  profile: { id: '00000000-0000-4000-8000-000000000102', displayName: 'Аня', language: 'ru' },
  role: 'member',
});

function SearchProbe() {
  return (
    <span hidden data-testid="search">
      {useLocation().search}
    </span>
  );
}

// Сервер с открытой семьёй: `me`, участники и пул зависят от неё.
function renderApp(
  route: string,
  {
    me = IN_HOME,
    families = [HOME, OTHER],
    handlers = {},
  }: {
    me?: Me | null;
    families?: Family[];
    handlers?: FetchHandlers;
  } = {},
) {
  let current = me;
  const enter = (status: number) => () => {
    current = IN_OTHER;
    return jsonResponse(status, IN_OTHER);
  };
  return renderWithProviders(
    <>
      <AppRoutes />
      <LocationProbe />
      <SearchProbe />
    </>,
    {
      route,
      handlers: {
        'GET /api/me': () =>
          current ? jsonResponse(200, current) : errorResponse(401, 'UNAUTHENTICATED'),
        'GET /api/families': () => jsonResponse(200, { families }),
        'GET /api/family/members': () =>
          jsonResponse(200, {
            members: [
              {
                profileId: current!.profile.id,
                displayName: `Участник: ${current!.family.name}`,
                role: 'admin',
              },
            ],
          }),
        'GET /api/wishes': () => jsonResponse(200, { wishes: [], nextCursor: null }),
        'PUT /api/families/open': enter(200),
        'POST /api/families': enter(201),
        'POST /api/families/join': enter(201),
        'POST /api/invitations/lookup': () => jsonResponse(200, { familyName: OTHER.name }),
        'POST /api/auth/sign-in/email': () => {
          current = IN_HOME;
          return jsonResponse(200, { user: {} });
        },
        [CHILDREN_ROUTE]: childrenHandler(),
        [REMINDERS_ROUTE]: remindersHandler(),
        [FEED_COUNT_ROUTE]: feedCountHandler(),
        [GOOGLE_STATUS_ROUTE]: googleStatusHandler(),
        ...handlers,
      },
    },
  );
}

const ru = (key: string) => text('ru', key);
const findSwitcher = () => screen.findByRole('combobox', { name: ru('families.switcher') });

const findMember = (family: Family) =>
  screen.findByText(`Участник: ${family.name}`, { selector: '.member-name' });

const queryMember = (family: Family) =>
  screen.queryByText(`Участник: ${family.name}`, { selector: '.member-name' });

async function expectOtherFamily() {
  expect(await findMember(OTHER)).toBeDefined();
  expect(queryMember(HOME)).toBeNull();
  expect(currentPath()).toBe('/');
}

describe('F12 семьи аккаунта', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(async () => {
    await i18n.changeLanguage('ru');
  });

  describe('US3: переключатель', () => {
    it('US3.1: одна семья — переключателя нет', async () => {
      const { fetchMock } = renderApp('/', { families: [HOME] });

      await findMember(HOME);
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET', '/api/families')).toHaveLength(1);
      });
      expect(screen.queryByRole('combobox', { name: ru('families.switcher') })).toBeNull();
    });

    it('AC-4: выбор открывает «Семью» новой семьи, кэш прежней удалён, вкладкам — сигнал, фокус — на заголовке', async () => {
      const tab = openOtherTab();
      const { fetchMock, queryClient } = renderApp('/wishes');
      const select = await findSwitcher();
      expect(
        within(select)
          .getAllByRole('option')
          .map((option) => option.textContent),
      ).toEqual([HOME.name, OTHER.name]);
      queryClient.setQueryData(['family', 'members'], { members: [] });

      fireEvent.change(select, { target: { value: OTHER.id } });

      await expectOtherFamily();
      const [request] = requestsTo(fetchMock, 'PUT', '/api/families/open');
      expect(jsonBody(request)).toEqual({ familyId: OTHER.id });
      expect(((await findSwitcher()) as HTMLSelectElement).value).toBe(OTHER.id);
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }));
      });
      await expectOneSignal(tab);
    });

    it('FR-003: данные прежней семьи не видны, пока грузятся данные новой', async () => {
      const members = vi.fn<() => Promise<Response>>();
      const answer = (family: Family) =>
        jsonResponse(200, {
          members: [
            {
              profileId: IN_HOME.profile.id,
              displayName: `Участник: ${family.name}`,
              role: 'admin',
            },
          ],
        });
      let finish: (response: Response) => void = () => undefined;
      members.mockImplementation(() => Promise.resolve(answer(HOME)));
      renderApp('/', { handlers: { 'GET /api/family/members': () => members() } });
      await findMember(HOME);
      const select = await findSwitcher();

      members.mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      fireEvent.change(select, { target: { value: OTHER.id } });

      await waitFor(() => {
        expect(queryMember(HOME)).toBeNull();
      });
      finish(answer(OTHER));
      await expectOtherFamily();
    });

    it('FR-003: ответ `me`, начатый до переключения, прежнюю семью не возвращает', async () => {
      let late: ((response: Response) => void) | undefined;
      let hold = false;
      let current = IN_HOME;
      const { queryClient } = renderApp('/', {
        handlers: {
          'GET /api/me': () => {
            if (!hold) return jsonResponse(200, current);
            hold = false;
            return new Promise<Response>((resolve) => {
              late = resolve;
            });
          },
          'PUT /api/families/open': () => {
            current = IN_OTHER;
            return jsonResponse(200, IN_OTHER);
          },
        },
      });
      const select = await findSwitcher();
      hold = true;
      void queryClient.invalidateQueries({ queryKey: meQueryKey });
      await waitFor(() => {
        expect(late).toBeDefined();
      });

      fireEvent.change(select, { target: { value: OTHER.id } });
      await waitFor(async () => {
        expect(((await findSwitcher()) as HTMLSelectElement).value).toBe(OTHER.id);
      });
      // Вся история, не только итог: следующий перезапрос исправил бы подмену.
      const seen = new Set<string | undefined>();
      const stop = queryClient.getQueryCache().subscribe(() => {
        seen.add(queryClient.getQueryData<Me>(meQueryKey)?.family.id);
      });
      late?.(jsonResponse(200, IN_HOME));
      await settle(20);
      stop();

      expect(seen).not.toContain(HOME.id);
      expect(queryClient.getQueryData(meQueryKey)).toEqual(IN_OTHER);
    });

    it('Edge: сигнала между вкладками нет — перезапрос `me` пересоздаёт страницы новой семьи', async () => {
      let current = IN_HOME;
      const { queryClient } = renderApp('/wishes', {
        handlers: { 'GET /api/me': () => jsonResponse(200, current) },
      });
      await findSwitcher();
      queryClient.setQueryData(['family', 'members'], { members: [] });

      current = IN_OTHER;
      await queryClient.invalidateQueries({ queryKey: meQueryKey });

      await waitFor(async () => {
        expect(((await findSwitcher()) as HTMLSelectElement).value).toBe(OTHER.id);
      });
      expect(queryClient.getQueryData(['family', 'members'])).toBeUndefined();
    });

    it('отказ: открыта прежняя семья, причина названа, сигнала нет', async () => {
      const tab = openOtherTab();
      const { fetchMock } = renderApp('/', {
        handlers: { 'PUT /api/families/open': () => errorResponse(404, 'NOT_FOUND') },
      });

      fireEvent.change(await findSwitcher(), { target: { value: OTHER.id } });

      expect(await screen.findByText(ru('errors.notFound'))).toBeDefined();
      expect(((await findSwitcher()) as HTMLSelectElement).value).toBe(HOME.id);
      expect(await findMember(HOME)).toBeDefined();
      // Из семьи могли удалить: список семей запрошен снова.
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'GET', '/api/families')).toHaveLength(2);
      });
      await expectNoSignal(tab);
    });
  });

  it('R-FAM-06: новое название семьи — и в переключателе', async () => {
    let name = HOME.name;
    renderApp('/', {
      handlers: {
        'GET /api/me': () => jsonResponse(200, makeMe({ family: { ...HOME, name } })),
        'GET /api/families': () => jsonResponse(200, { families: [{ ...HOME, name }, OTHER] }),
        'PATCH /api/family': () => {
          name = 'Новый дом';
          return jsonResponse(200, { ...HOME, name });
        },
      },
    });
    const select = await findSwitcher();

    fireEvent.change(await screen.findByLabelText(ru('family.rename.label')), {
      target: { value: 'Новый дом' },
    });
    fireEvent.click(screen.getByRole('button', { name: ru('family.rename.save') }));

    expect(await within(select).findByRole('option', { name: 'Новый дом' })).toBeDefined();
  });

  describe('US2: ещё одна семья', () => {
    it('AC-3: со страницы семьи — форма, после создания открыта новая семья', async () => {
      const { fetchMock } = renderApp('/', { families: [HOME] });
      fireEvent.click(await screen.findByRole('link', { name: ru('families.create.link') }));

      const name = await screen.findByLabelText(ru('families.create.name'));
      fireEvent.click(screen.getByRole('button', { name: ru('families.create.submit') }));
      expect((await screen.findByRole('alert')).textContent).toBe(
        ru('errors.validation.too_small'),
      );
      expect(document.activeElement).toBe(name);

      fireEvent.change(name, { target: { value: '  Дача ' } });
      fireEvent.click(screen.getByRole('button', { name: ru('families.create.submit') }));

      await expectOtherFamily();
      const requests = requestsTo(fetchMock, 'POST', '/api/families');
      expect(requests).toHaveLength(1);
      expect(jsonBody(requests[0])).toEqual({ name: 'Дача', displayName: 'Анна' });
    });

    it('предел семей: отказ с причиной', async () => {
      renderApp('/families/new', {
        handlers: { 'POST /api/families': () => errorResponse(409, 'FAMILY_LIMIT_REACHED') },
      });
      fireEvent.change(await screen.findByLabelText(ru('families.create.name')), {
        target: { value: 'Дача' },
      });
      fireEvent.click(screen.getByRole('button', { name: ru('families.create.submit') }));

      expect((await screen.findByRole('alert')).textContent).toBe(ru('errors.familyLimitReached'));
    });
  });

  describe('US1: приглашение', () => {
    it('AC-1: вошедший видит свой email и вступает без пароля', async () => {
      const { fetchMock } = renderApp(`/invite#${TOKEN}`);

      const submit = await screen.findByRole('button', { name: ru('invite.join.submit') });
      expect(screen.getByRole('main').textContent).toContain(IN_HOME.user.email);
      expect(screen.getByRole('main').textContent).toContain(OTHER.name);
      expect(screen.queryByLabelText(ru('invite.password'))).toBeNull();
      expect(requestsTo(fetchMock, 'POST', '/api/families/join')).toHaveLength(0);
      fireEvent.change(screen.getByLabelText(ru('families.displayName')), {
        target: { value: 'Аня' },
      });
      fireEvent.click(submit);

      await expectOtherFamily();
      const [request] = requestsTo(fetchMock, 'POST', '/api/families/join');
      expect(jsonBody(request)).toEqual({ token: TOKEN, displayName: 'Аня' });
    });

    it('US1.5: приглашение перестало действовать → отказ, форма остаётся', async () => {
      renderApp(`/invite#${TOKEN}`, {
        handlers: { 'POST /api/families/join': () => errorResponse(410, 'INVITATION_INVALID') },
      });
      fireEvent.click(await screen.findByRole('button', { name: ru('invite.join.submit') }));

      expect((await screen.findByRole('alert')).textContent).toBe(ru('errors.invitationInvalid'));
    });

    it('AC-2: без сессии — вход и возврат к приглашению; токена в адресе входа нет', async () => {
      renderApp(`/invite#${TOKEN}`, { me: null });

      fireEvent.click(await screen.findByRole('link', { name: ru('invite.signIn') }));
      const email = await screen.findByLabelText(ru('login.email'));
      expect(currentPath()).toBe('/login');
      expect(document.body.innerHTML).not.toContain(TOKEN);
      fireEvent.change(email, { target: { value: IN_HOME.user.email } });
      fireEvent.change(screen.getByLabelText(ru('login.password')), {
        target: { value: 'fake-password-01' },
      });
      fireEvent.click(screen.getByRole('button', { name: ru('login.submit') }));

      expect(await screen.findByRole('button', { name: ru('invite.join.submit') })).toBeDefined();
    });
  });

  describe('US6: ссылка письма', () => {
    it('AC-9: открывает семью письма до запросов страницы и убирает параметр', async () => {
      const opened: string[] = [];
      const { fetchMock } = renderApp(`/wishes?family=${OTHER.id}`, {
        handlers: {
          'GET /api/wishes': () => {
            opened.push(
              requestsTo(fetchMock, 'PUT', '/api/families/open').length === 1 ? 'after' : 'before',
            );
            return jsonResponse(200, { wishes: [], nextCursor: null });
          },
        },
      });

      expect(((await findSwitcher()) as HTMLSelectElement).value).toBe(OTHER.id);
      await waitFor(() => {
        expect(screen.getByTestId('search').textContent).toBe('');
      });
      await waitFor(() => {
        expect(opened.length).toBeGreaterThan(0);
      });
      expect(currentPath()).toBe('/wishes');
      expect(new Set(opened)).toEqual(new Set(['after']));
      expect(requestsTo(fetchMock, 'PUT', '/api/families/open')).toHaveLength(1);
    });

    it('сбой: страница прежней семьи не показана, параметр остаётся', async () => {
      const { fetchMock } = renderApp(`/wishes?family=${OTHER.id}`, {
        handlers: { 'PUT /api/families/open': () => errorResponse(500, 'INTERNAL_ERROR') },
      });

      expect((await screen.findByRole('alert')).textContent).toBe(ru('errors.generic'));
      expect(screen.getByTestId('search').textContent).toBe(`?family=${OTHER.id}`);
      expect(requestsTo(fetchMock, 'GET', '/api/wishes')).toEqual([]);
    });

    it.each([
      ['чужая семья', OTHER.id, 1],
      ['уже открытая семья', HOME.id, 0],
    ])('%s: параметр убран, открыта прежняя', async (_title, familyId, requests) => {
      const { fetchMock } = renderApp(`/?family=${familyId}`, {
        handlers: { 'PUT /api/families/open': () => errorResponse(404, 'NOT_FOUND') },
      });

      await findMember(HOME);
      await waitFor(() => {
        expect(screen.getByTestId('search').textContent).toBe('');
      });
      expect(requestsTo(fetchMock, 'PUT', '/api/families/open')).toHaveLength(requests);
    });
  });
});
