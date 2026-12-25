import { focusManager, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { meQueryKey, useMe } from '../auth/use-me';
import i18n from '../i18n';
import { FeedPage } from '../pages/FeedPage';
import {
  FEED_COUNT_PATH,
  FEED_COUNT_ROUTE,
  FEED_PATH,
  FEED_ROUTE,
  FEED_VIEWED_ROUTE,
  feedCountHandler,
  feedHandlers,
  feedResponse,
  FIRST_ME,
  makeAddedEntry,
  makeRemovedEntry,
  makeUpdatedEntry,
  SECOND_ME,
  viewedBodies,
  viewedResponse,
} from '../test/feed';
import { deferredResponse, requestsTo, respondInOrder } from '../test/page';
import { profileHeaderOf } from '../test/profiles';
import { refocusWindow, settle } from '../test/reminders';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
  type FetchHandlers,
  type FetchMock,
} from '../test/render';
import { useChangeChildManager, useDeleteChildProfile, useRenameChildProfile } from './children';
import { useRemoveMember } from './family';
import { invalidateFeedCount, useFeed, useFeedCount } from './feed';

// F14 T026 · запрос FD-1 из web (specs/009-updates-feed/research.md, R-14; contracts/api.md, FD-1;
// spec.md FR-016, FR-040). Данные вымышленные (C14).
//
// Интерфейс (реализует T038): apps/web/src/api/feed.ts — `useFeed()`: результат `useInfiniteQuery`,
// ключ `['feed', profileId, 'list']` (SR-3, T055-2), профиль — из `useMe`; `data.pages` — ответы FD-1 по
// порядку.
// T065: `useFeedCount()` — результат `useQuery`, ключ `['feed', profileId, 'count']`, `data` — `{ count }`;
// `invalidateFeedCount(queryClient)`.

const ADDED = makeAddedEntry();
const UPDATED = makeUpdatedEntry();
const REMOVED = makeRemovedEntry();
const LIST_KEY = ['feed', FIRST_ME.profile.id, 'list'];
const COUNT_KEY = ['feed', FIRST_ME.profile.id, 'count'];

function Probe() {
  const { status, data, hasNextPage, fetchNextPage } = useFeed();
  const pages = data?.pages.map((page) => page.entries.map((entry) => entry.type).join(','));
  return (
    <>
      <output data-testid="feed">{`${status}|${pages?.join(';') ?? ''}|${String(hasNextPage)}`}</output>
      <button
        type="button"
        onClick={() => {
          void fetchNextPage();
        }}
      >
        дальше
      </button>
    </>
  );
}

function ToggleProbe() {
  const [shown, setShown] = useState(true);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setShown((value) => !value);
        }}
      >
        переключить
      </button>
      {shown && <Probe />}
    </>
  );
}

function renderProbe(handler: FetchHandler, ui = <Probe />) {
  return renderWithProviders(ui, { me: FIRST_ME, handlers: feedHandlers(handler) });
}

async function expectProbe(value: string) {
  await waitFor(() => {
    expect(screen.getByTestId('feed').textContent).toBe(value);
  });
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }));
}

function queries(fetchMock: FetchMock): [string, string][][] {
  return requestsTo(fetchMock, 'GET', FEED_PATH).map((request) => [
    ...request.url.searchParams.entries(),
  ]);
}

function reconnect() {
  act(() => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
  });
}

describe('F14 T026 useFeed', () => {
  afterEach(() => {
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
  });

  it('F14 T026, T055-1 R-14, SR-3: ключ — ["feed", profileId, "list"]; в кэше — ответ FD-1', async () => {
    const response = feedResponse([ADDED, UPDATED]);
    const { queryClient } = renderProbe(() => jsonResponse(200, response));

    await expectProbe('success|wish_added,wish_updated|false');
    expect(queryClient.getQueryData(LIST_KEY)).toMatchObject({ pages: [response] });
  });

  it('F14 T026 R-14, FR-016: первая страница — один GET /api/feed без cursor и без X-Profile-Id', async () => {
    const { fetchMock } = renderProbe(() => jsonResponse(200, feedResponse([ADDED])));

    await expectProbe('success|wish_added|false');
    expect(queries(fetchMock)).toEqual([[]]);
    expect(profileHeaderOf(requestsTo(fetchMock, 'GET', FEED_PATH)[0])).toBeNull();
  });

  it('F14 T026 R-14, FR-040: следующая страница — по nextCursor последней; nextCursor: null — страниц больше нет', async () => {
    // Символы, которые без кодирования меняют значение параметра.
    const first = 'a+b/c=&d';
    const second = 'cursor-2';
    const { fetchMock } = renderProbe(
      respondInOrder(
        () => jsonResponse(200, feedResponse([ADDED], { nextCursor: first })),
        () => jsonResponse(200, feedResponse([UPDATED], { nextCursor: second, asOf: null })),
        () => jsonResponse(200, feedResponse([REMOVED], { asOf: null })),
      ),
    );
    await expectProbe('success|wish_added|true');

    click('дальше');
    await expectProbe('success|wish_added;wish_updated|true');
    click('дальше');
    await expectProbe('success|wish_added;wish_updated;wish_removed|false');

    expect(queries(fetchMock)).toEqual([[], [['cursor', first]], [['cursor', second]]]);
  });

  it.each([
    ['возврат фокуса', refocusWindow],
    ['восстановление сети', reconnect],
  ])('F14 T026 R-14, FR-027: %s ленту снова не запрашивает', async (_title, event) => {
    const { fetchMock } = renderProbe(
      respondInOrder(
        () => jsonResponse(200, feedResponse([ADDED])),
        () => jsonResponse(200, feedResponse([UPDATED, ADDED])),
      ),
    );
    await expectProbe('success|wish_added|false');

    event();
    await settle();

    await expectProbe('success|wish_added|false');
    expect(queries(fetchMock)).toHaveLength(1);
  });

  it('F14 T026 R-14: после ухода со страницы ленты в кэше нет; новое открытие — первая страница заново, прежних записей до ответа нет', async () => {
    const reopened = deferredResponse();
    const { fetchMock, queryClient } = renderProbe(
      respondInOrder(
        () => jsonResponse(200, feedResponse([ADDED], { nextCursor: 'cursor-1' })),
        () => jsonResponse(200, feedResponse([UPDATED], { asOf: null })),
        () => reopened.promise,
      ),
      <ToggleProbe />,
    );
    await expectProbe('success|wish_added|true');
    click('дальше');
    await expectProbe('success|wish_added;wish_updated|false');

    click('переключить');
    await settle();
    expect(queryClient.getQueriesData({ queryKey: ['feed'] })).toEqual([]);

    click('переключить');
    await expectProbe('pending||false');
    reopened.resolve(jsonResponse(200, feedResponse([REMOVED])));
    await expectProbe('success|wish_removed|false');
    expect(queries(fetchMock)).toEqual([[], [['cursor', 'cursor-1']], []]);
  });

  it.each<[string, FetchHandler]>([
    ['429 RATE_LIMITED', () => errorResponse(429, 'RATE_LIMITED')],
    [
      '200 с телом не по feedResponseSchema',
      () => jsonResponse(200, { ...feedResponse(), entries: [{ ...ADDED, wishlists: [] }] }),
    ],
  ])('F14 T026 R-14, contracts/api.md «Типы»: %s — ошибка запроса', async (_title, handler) => {
    renderProbe(handler);

    await expectProbe('error||false');
  });
});

// Сервер, где сессию сменили в другой вкладке: вкладка узнаёт о Б по фокусу (E-2).
function sharedBrowser() {
  let me = FIRST_ME;
  return {
    isFirst: () => me === FIRST_ME,
    meHandler: () => jsonResponse(200, me),
    switchUser: () => {
      me = SECOND_ME;
      refocusWindow();
    },
  };
}

// Держит `me` в кэше и там, где `useFeed` его не запрашивает.
function MeProbe() {
  useMe();
  return <Probe />;
}

// F14 T055-1 · находка SR-3 (research.md, R-14, «Профиль в ключе»; FR-015, N-SEC-02).
describe('F14 T055-1 useFeed: лента вошедшего пользователя', () => {
  afterEach(() => {
    focusManager.setFocused(undefined);
  });

  it('F14 T055-1 R-14, FR-015: пока me не загружен, FD-1 не уходит; после загрузки — один запрос', async () => {
    const me = deferredResponse();
    const { fetchMock } = renderWithProviders(<Probe />, {
      handlers: {
        ...feedHandlers(() => jsonResponse(200, feedResponse([ADDED]))),
        'GET /api/me': () => me.promise,
      },
    });
    await settle();
    expect(queries(fetchMock)).toEqual([]);

    me.resolve(jsonResponse(200, FIRST_ME));
    await expectProbe('success|wish_added|false');
    expect(queries(fetchMock)).toEqual([[]]);
  });

  it('F14 T055-1 R-14, FR-015: без сессии (me = null) FD-1 не уходит', async () => {
    const { fetchMock, queryClient } = renderWithProviders(<MeProbe />, {
      me: null,
      handlers: feedHandlers(() => jsonResponse(200, feedResponse([ADDED]))),
    });
    await waitFor(() => {
      expect(queryClient.getQueryState(meQueryKey)?.status).toBe('success');
    });
    await settle();
    expect(queries(fetchMock)).toEqual([]);
  });

  it('F14 T055-1 SR-3, N-SEC-02: me сменился с А на Б — ни в одном рендере Б нет записей А; FD-1 запрошен снова без cursor', async () => {
    const browser = sharedBrowser();
    const second = deferredResponse();
    const renders: string[] = [];
    function Recorder() {
      const { data: me } = useMe();
      const { data } = useFeed();
      const types = data?.pages.flatMap((page) => page.entries.map((entry) => entry.type));
      renders.push(`${me?.profile.displayName ?? ''}|${types?.join(',') ?? ''}`);
      return null;
    }
    const { fetchMock } = renderWithProviders(
      <>
        <Recorder />
        <Probe />
      </>,
      {
        handlers: {
          ...feedHandlers(() =>
            browser.isFirst()
              ? jsonResponse(200, feedResponse([ADDED], { nextCursor: 'cursor-first' }))
              : second.promise,
          ),
          'GET /api/me': browser.meHandler,
        },
      },
    );
    await expectProbe('success|wish_added|true');

    browser.switchUser();
    await expectProbe('pending||false');
    second.resolve(jsonResponse(200, feedResponse([REMOVED])));
    await expectProbe('success|wish_removed|false');

    expect(renders).toContain('Анна|wish_added');
    expect([...new Set(renders.filter((value) => value.startsWith('Борис')))]).toEqual([
      'Борис|',
      'Борис|wish_removed',
    ]);
    expect(queries(fetchMock)).toEqual([[], []]);
  });
});

function CountProbe() {
  const { status, data } = useFeedCount();
  return <output data-testid="count">{`${status}|${String(data?.count ?? '')}`}</output>;
}

async function expectCount(value: string) {
  await waitFor(() => {
    expect(screen.getByTestId('count').textContent).toBe(value);
  });
}

function countRequests(fetchMock: FetchMock) {
  return requestsTo(fetchMock, 'GET', FEED_COUNT_PATH);
}

// F14 T060 · счётчик FD-2 и отметка FD-3 (US3.8; spec.md FR-016, FR-027, FR-028; research.md, R-14).
// Отметку вызывает страница ленты, поэтому сценарии FD-3 идут через `FeedPage` (T066).
describe('F14 T060 useFeedCount и отметка просмотра', () => {
  const FIRST_PAGE = feedResponse([ADDED, UPDATED], { nextCursor: 'cursor-1' });

  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(() => {
    focusManager.setFocused(undefined);
    onlineManager.setOnline(true);
  });

  function OpenedFeed() {
    const [shown, setShown] = useState(true);
    return (
      <>
        <CountProbe />
        <button
          type="button"
          onClick={() => {
            setShown((value) => !value);
          }}
        >
          переключить
        </button>
        {shown && <FeedPage />}
      </>
    );
  }

  // По умолчанию: 2 новые записи, FD-3 обнуляет число.
  function renderOpened(overrides: FetchHandlers = {}) {
    const server = { count: 2 };
    const result = renderWithProviders(<OpenedFeed />, {
      me: FIRST_ME,
      handlers: {
        [FEED_ROUTE]: () => jsonResponse(200, FIRST_PAGE),
        [FEED_COUNT_ROUTE]: () => feedCountHandler(server.count)(undefined),
        [FEED_VIEWED_ROUTE]: () => {
          server.count = 0;
          return viewedResponse();
        },
        ...overrides,
      },
    });
    return { ...result, server };
  }

  function entryShown(title: string) {
    return screen.findByRole('link', { name: title });
  }

  it('F14 T060 R-14, FR-016: ключ — ["feed", profileId, "count"]; один GET /api/feed/count без параметров и X-Profile-Id', async () => {
    const { fetchMock, queryClient } = renderWithProviders(<CountProbe />, {
      me: FIRST_ME,
      handlers: { [FEED_COUNT_ROUTE]: feedCountHandler(2) },
    });

    await expectCount('success|2');
    expect(queryClient.getQueryData(COUNT_KEY)).toEqual({ count: 2 });
    expect(countRequests(fetchMock).map((request) => request.url.search)).toEqual(['']);
    expect(profileHeaderOf(countRequests(fetchMock)[0])).toBeNull();
  });

  it.each<[string, FetchHandler]>([
    ['500 INTERNAL_ERROR', () => errorResponse(500, 'INTERNAL_ERROR')],
    ['200 с телом не по feedCountResponseSchema', () => jsonResponse(200, { count: -1 })],
  ])('F14 T060 R-14, contracts/api.md «Типы»: FD-2 %s — ошибка запроса', async (_title, count) => {
    renderWithProviders(<CountProbe />, {
      me: FIRST_ME,
      handlers: { [FEED_COUNT_ROUTE]: count },
    });

    await expectCount('error|');
  });

  it('F14 T060 R-14, FR-027: FD-3 — после загрузки первой страницы, один, тело — ровно { asOf }; затем FD-2 запрошен снова, FD-1 — нет', async () => {
    const first = deferredResponse();
    const { fetchMock } = renderOpened({ [FEED_ROUTE]: () => first.promise });
    await expectCount('success|2');
    await settle();
    expect(viewedBodies(fetchMock)).toEqual([]);

    first.resolve(jsonResponse(200, FIRST_PAGE));

    await expectCount('success|0');
    await settle();
    expect(viewedBodies(fetchMock)).toEqual([{ asOf: FIRST_PAGE.asOf }]);
    expect(profileHeaderOf(requestsTo(fetchMock, 'PUT', '/api/feed/viewed')[0])).toBeNull();
    expect(countRequests(fetchMock)).toHaveLength(2);
    expect(queries(fetchMock)).toEqual([[]]);
    expect(await entryShown('Книги')).toBeDefined();
  });

  it('F14 T060 R-14: пустая лента загружена — FD-3 уходит', async () => {
    const empty = feedResponse();
    const { fetchMock } = renderOpened({ [FEED_ROUTE]: () => jsonResponse(200, empty) });

    await waitFor(() => {
      expect(viewedBodies(fetchMock)).toEqual([{ asOf: empty.asOf }]);
    });
  });

  it('F14 T060 R-14, FR-028: после «Показать ещё» FD-3 с другим asOf не уходит', async () => {
    const { fetchMock } = renderOpened({
      [FEED_ROUTE]: respondInOrder(
        () => jsonResponse(200, FIRST_PAGE),
        () => jsonResponse(200, feedResponse([REMOVED], { asOf: null })),
      ),
    });
    await expectCount('success|0');

    click('Показать ещё');
    await entryShown('Для дачи');
    await settle();

    const sent = viewedBodies(fetchMock).map((body) => body.asOf);
    expect([...new Set(sent)]).toEqual([FIRST_PAGE.asOf]);
  });

  it.each<[string, FetchHandler]>([
    ['500', () => errorResponse(500, 'INTERNAL_ERROR')],
    ['429', () => errorResponse(429, 'RATE_LIMITED')],
  ])('F14 T060 US3.8, FR-028: FD-1 — %s: FD-3 не уходит, счётчик прежний', async (_title, feed) => {
    const { fetchMock } = renderOpened({ [FEED_ROUTE]: feed });

    await screen.findByRole('alert');
    await expectCount('success|2');
    await settle();
    expect(viewedBodies(fetchMock)).toEqual([]);
    expect(countRequests(fetchMock)).toHaveLength(1);
  });

  it('F14 T060 R-14: FD-2, начатый до FD-3, прежнего числа не возвращает', async () => {
    const stale = deferredResponse();
    const { fetchMock } = renderOpened({
      [FEED_COUNT_ROUTE]: respondInOrder(
        () => stale.promise,
        () => feedCountHandler(0)(undefined),
      ),
    });

    await expectCount('success|0');
    expect(viewedBodies(fetchMock)).toHaveLength(1);
    stale.resolve(await feedCountHandler(2)(undefined));
    await settle();

    await expectCount('success|0');
    expect(countRequests(fetchMock)).toHaveLength(2);
  });

  it.each<[string, FetchHandler]>([
    ['500', () => errorResponse(500, 'INTERNAL_ERROR')],
    ['429', () => errorResponse(429, 'RATE_LIMITED')],
    [
      'сетевая ошибка',
      () => {
        throw new TypeError('Failed to fetch');
      },
    ],
  ])(
    'F14 T060 R-14: FD-3 — %s: сообщения нет, счётчик прежний, «Показать ещё» работает; новое открытие отправляет FD-3 снова',
    async (_title, failure) => {
      let attempts = 0;
      const server = { count: 2 };
      const { fetchMock } = renderOpened({
        [FEED_ROUTE]: (_init, url) =>
          jsonResponse(
            200,
            url?.searchParams.has('cursor') ? feedResponse([REMOVED], { asOf: null }) : FIRST_PAGE,
          ),
        [FEED_COUNT_ROUTE]: () => feedCountHandler(server.count)(undefined),
        [FEED_VIEWED_ROUTE]: (init) => {
          attempts += 1;
          if (attempts === 1) return failure(init);
          server.count = 0;
          return viewedResponse();
        },
      });
      await waitFor(() => {
        expect(attempts).toBe(1);
      });
      await settle();
      await expectCount('success|2');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(await entryShown('Книги')).toBeDefined();
      expect(queries(fetchMock)).toEqual([[]]);
      click('Показать ещё');
      await entryShown('Для дачи');
      expect(viewedBodies(fetchMock)).toHaveLength(1);

      click('переключить');
      await settle();
      click('переключить');

      await expectCount('success|0');
      expect(viewedBodies(fetchMock)).toHaveLength(2);
    },
  );

  it('F14 T060 R-14: сброс ключей ["profile", …] F8 ленту и счётчик не трогает', async () => {
    const { fetchMock, queryClient } = renderOpened();
    await expectCount('success|0');

    await act(async () => {
      queryClient.removeQueries({ queryKey: ['profile'] });
      await queryClient.invalidateQueries({ queryKey: ['profile'] });
    });
    await settle();

    await expectCount('success|0');
    expect(await entryShown('Книги')).toBeDefined();
    expect(queries(fetchMock)).toHaveLength(1);
    expect(countRequests(fetchMock)).toHaveLength(2);
  });

  it('F14 T060 R-14, FR-027: invalidateFeedCount запрашивает FD-2, открытую ленту не перезапрашивает', async () => {
    const { fetchMock, queryClient, server } = renderOpened();
    await expectCount('success|0');

    server.count = 5;
    act(() => {
      void invalidateFeedCount(queryClient);
    });

    await expectCount('success|5');
    await settle();
    expect(queries(fetchMock)).toHaveLength(1);
    expect(countRequests(fetchMock)).toHaveLength(3);
  });

  it.each(['до ответа FD-1', 'после ответа FD-1'] as const)(
    'F14 T060 SR-3, FR-028: me сменился с А на Б %s А — в сессии Б FD-3 уходит только с asOf ленты Б',
    async (moment) => {
      const browser = sharedBrowser();
      const first = deferredResponse();
      const second = deferredResponse();
      const secondFeed = feedResponse([REMOVED], { asOf: '2027-02-14T11:00:00.000Z' });
      const inSecondSession: unknown[] = [];
      const { queryClient } = renderOpened({
        'GET /api/me': browser.meHandler,
        [FEED_ROUTE]: () => (browser.isFirst() ? first.promise : second.promise),
        [FEED_VIEWED_ROUTE]: (init) => {
          if (!browser.isFirst()) inSecondSession.push(JSON.parse(init?.body as string));
          return viewedResponse();
        },
      });
      await expectCount('success|2');
      if (moment === 'после ответа FD-1') {
        first.resolve(jsonResponse(200, FIRST_PAGE));
        await entryShown('Книги');
        await settle();
      }

      browser.switchUser();
      await waitFor(() => {
        expect(queryClient.getQueryData(meQueryKey)).toEqual(SECOND_ME);
      });
      first.resolve(jsonResponse(200, FIRST_PAGE));
      await settle();
      expect(inSecondSession).toEqual([]);

      second.resolve(jsonResponse(200, secondFeed));
      await entryShown('Для дачи');
      await waitFor(() => {
        expect(inSecondSession).toEqual([{ asOf: secondFeed.asOf }]);
      });
    },
  );

  // Сеть пропала, пока FD-1 был в пути: ответ пришёл, FD-3 отправляется уже без сети.
  async function renderOffline() {
    const browser = sharedBrowser();
    const first = deferredResponse();
    const secondFeed = feedResponse([REMOVED], { asOf: '2027-02-14T11:00:00.000Z' });
    // Попытки FD-3: сессия сервера в момент отправки и тело.
    const attempts: [string, unknown][] = [];
    const result = renderOpened({
      'GET /api/me': browser.meHandler,
      [FEED_ROUTE]: () => (browser.isFirst() ? first.promise : jsonResponse(200, secondFeed)),
      [FEED_VIEWED_ROUTE]: (init) => {
        attempts.push([browser.isFirst() ? 'А' : 'Б', JSON.parse(init?.body as string)]);
        if (!onlineManager.isOnline()) throw new TypeError('Failed to fetch');
        return viewedResponse();
      },
    });
    await expectCount('success|2');
    expect(queries(result.fetchMock)).toHaveLength(1);
    act(() => {
      onlineManager.setOnline(false);
    });
    first.resolve(jsonResponse(200, FIRST_PAGE));
    await entryShown('Книги');
    await settle();
    return { ...result, attempts, browser, secondFeed };
  }

  it('F14 T060 R-14: FD-3 без сети не откладывается — отправлен сразу, после возврата сети не повторяется; сообщения нет', async () => {
    const { attempts } = await renderOffline();
    expect(attempts).toEqual([['А', { asOf: FIRST_PAGE.asOf }]]);

    reconnect();
    await settle();

    expect(attempts).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await entryShown('Книги')).toBeDefined();
  });

  it('F14 T060 SR-3, FR-028: сеть вернулась, когда в браузере уже вошёл Б, — отметка А в сессии Б не уходит, только asOf ленты Б', async () => {
    const { attempts, browser, secondFeed } = await renderOffline();

    browser.switchUser();
    reconnect();
    await entryShown('Для дачи');
    await settle();

    expect(attempts.filter(([session]) => session === 'Б')).toEqual([
      ['Б', { asOf: secondFeed.asOf }],
    ]);
  });
});

// F14 T060 · действия, после которых записей становится меньше (research.md, R-14; образец — F15 T074).
describe('F14 T060 FD-2 после действий в семье', () => {
  const CHILD_ID = '00000000-0000-4000-8000-000000001441';
  const MEMBER_ID = '00000000-0000-4000-8000-000000001442';
  const CHILD_PATH = `/api/family/children/${CHILD_ID}`;
  const memberPath = (id: string) => `/api/family/members/${id}`;
  const noContent = () => new Response(null, { status: 204 });
  const childResponse = () =>
    jsonResponse(200, {
      id: CHILD_ID,
      displayName: 'Мира',
      manager: { profileId: FIRST_ME.profile.id, displayName: FIRST_ME.profile.displayName },
    });

  function ActionsProbe() {
    const removeChild = useDeleteChildProfile();
    const renameChild = useRenameChildProfile();
    const changeManager = useChangeChildManager();
    const removeMember = useRemoveMember();
    const statuses = [removeChild, renameChild, changeManager, removeMember].map((m) => m.status);
    const actions: Record<string, () => void> = {
      'CH-5': () => {
        removeChild.mutate(CHILD_ID);
      },
      'CH-3': () => {
        renameChild.mutate({ childId: CHILD_ID, body: { displayName: 'Мира' } });
      },
      'CH-4': () => {
        changeManager.mutate({
          childId: CHILD_ID,
          body: { managerProfileId: FIRST_ME.profile.id },
        });
      },
      'E-12 другого': () => {
        removeMember.mutate(MEMBER_ID);
      },
      'E-12 себя': () => {
        removeMember.mutate(FIRST_ME.profile.id);
      },
    };
    return (
      <>
        <CountProbe />
        <output data-testid="action">{statuses.find((status) => status !== 'idle')}</output>
        {Object.entries(actions).map(([name, run]) => (
          <button key={name} type="button" onClick={run}>
            {name}
          </button>
        ))}
      </>
    );
  }

  async function runAction(name: string, route: string, respond: FetchHandler) {
    const server = { count: 2 };
    const { fetchMock } = renderWithProviders(<ActionsProbe />, {
      me: FIRST_ME,
      handlers: {
        [FEED_COUNT_ROUTE]: () => feedCountHandler(server.count)(undefined),
        [route]: (init) => {
          server.count = 1;
          return respond(init);
        },
      },
    });
    await expectCount('success|2');

    click(name);
    await waitFor(() => {
      expect(screen.getByTestId('action').textContent).toBe('success');
    });
    return fetchMock;
  }

  it.each<[string, string, FetchHandler]>([
    ['CH-4', `PUT ${CHILD_PATH}/manager`, childResponse],
    ['CH-5', `DELETE ${CHILD_PATH}`, noContent],
    ['E-12 другого', `DELETE ${memberPath(MEMBER_ID)}`, noContent],
  ])(
    'F14 T060 R-14, FR-029: успех %s — FD-2 запрошен снова один раз, число новое',
    async (name, route, respond) => {
      const fetchMock = await runAction(name, route, respond);

      await expectCount('success|1');
      await settle();
      expect(countRequests(fetchMock)).toHaveLength(2);
    },
  );

  it.each<[string, string, FetchHandler]>([
    ['CH-3', `PATCH ${CHILD_PATH}`, childResponse],
    ['E-12 себя', `DELETE ${memberPath(FIRST_ME.profile.id)}`, noContent],
  ])('F14 T060 R-14: успех %s — FD-2 не запрашивается', async (name, route, respond) => {
    const fetchMock = await runAction(name, route, respond);

    await settle();
    expect(countRequests(fetchMock)).toHaveLength(1);
  });
});
