import { focusManager, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';

import {
  FEED_PATH,
  feedHandlers,
  feedResponse,
  makeAddedEntry,
  makeRemovedEntry,
  makeUpdatedEntry,
} from '../test/feed';
import { deferredResponse, requestsTo, respondInOrder } from '../test/page';
import { profileHeaderOf } from '../test/profiles';
import { refocusWindow, settle } from '../test/reminders';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
  type FetchMock,
} from '../test/render';
import { useFeed } from './feed';

// F14 T026 · запрос FD-1 из web (specs/009-updates-feed/research.md, R-14; contracts/api.md, FD-1;
// spec.md FR-016, FR-040). Данные вымышленные (C14).
//
// Интерфейс (реализует T038): apps/web/src/api/feed.ts — `useFeed()`: результат `useInfiniteQuery`,
// ключ `['feed', 'list']`, `data.pages` — ответы FD-1 по порядку.

const ADDED = makeAddedEntry();
const UPDATED = makeUpdatedEntry();
const REMOVED = makeRemovedEntry();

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
  return renderWithProviders(ui, { handlers: feedHandlers(handler) });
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

  it('F14 T026 R-14: ключ — ["feed", "list"]; в кэше — ответ FD-1', async () => {
    const response = feedResponse([ADDED, UPDATED]);
    const { queryClient } = renderProbe(() => jsonResponse(200, response));

    await expectProbe('success|wish_added,wish_updated|false');
    expect(queryClient.getQueryData(['feed', 'list'])).toMatchObject({ pages: [response] });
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
    expect(queryClient.getQueryData(['feed', 'list'])).toBeUndefined();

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
