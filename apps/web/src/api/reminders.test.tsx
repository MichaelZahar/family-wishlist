import { focusManager } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { requestsTo, respondInOrder, writeRequests } from '../test/page';
import { profileHeaderOf } from '../test/profiles';
import {
  makeReminder,
  refocusWindow,
  REMINDERS_PATH,
  REMINDERS_ROUTE,
  remindersHandler,
  settle,
} from '../test/reminders';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandler,
  type FetchMock,
} from '../test/render';
import { remindersQueryKey } from './query-keys';
import { useReminders } from './reminders';

// F15 T016 · запрос RM-1 из web (specs/008-event-reminders/research.md, R-9; contracts/api.md, RM-1;
// spec.md FR-005, FR-011). Данные вымышленные (C14).
//
// Интерфейс (реализует T023):
//   apps/web/src/api/query-keys.ts — `remindersQueryKey = ['reminders']`;
//   apps/web/src/api/reminders.ts — `useReminders({ enabled? } = {})`: результат `useQuery`, `data` —
//   `{ today, reminders }`; `today` — `localToday()` в момент запроса, та же дата ушла в RM-1.

const REMINDER = makeReminder();
const LATER = makeReminder({
  eventId: '00000000-0000-4000-8000-000000000f02',
  eventTitle: 'Новоселье',
});

function Probe({ id = 'probe', enabled }: { id?: string; enabled?: boolean }) {
  const { status, data } = useReminders(enabled === undefined ? undefined : { enabled });
  const titles = data?.reminders.map((reminder) => reminder.eventTitle).join(',') ?? '';
  return <output data-testid={id}>{`${status}|${data?.today ?? ''}|${titles}`}</output>;
}

function ToggleProbe() {
  const [enabled, setEnabled] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setEnabled(true);
        }}
      >
        включить
      </button>
      <Probe enabled={enabled} />
    </>
  );
}

function renderProbe(handler: FetchHandler, ui = <Probe />) {
  return renderWithProviders(ui, { handlers: { [REMINDERS_ROUTE]: handler } });
}

async function expectProbe(value: string, id = 'probe') {
  await waitFor(() => {
    expect(screen.getByTestId(id).textContent).toBe(value);
  });
}

// Query-строки запросов RM-1 по порядку: `today` — единственный параметр.
function queries(fetchMock: FetchMock): string[] {
  return requestsTo(fetchMock, 'GET', REMINDERS_PATH).map((request) => request.url.search);
}

describe('F15 T016 useReminders', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2027, 1, 14, 12, 0));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    focusManager.setFocused(undefined);
  });

  it('F15 T016 R-9: ключ — ["reminders"]; в кэше — { today, reminders }', async () => {
    const { queryClient } = renderProbe(remindersHandler(REMINDER));

    await expectProbe('success|2027-02-14|День рождения');
    expect(remindersQueryKey).toEqual(['reminders']);
    expect(queryClient.getQueryData(['reminders'])).toEqual({
      today: '2027-02-14',
      reminders: [REMINDER],
    });
  });

  it('F15 T016 FR-011, R-6: один GET /api/reminders?today=<дата устройства>, без X-Profile-Id', async () => {
    const { fetchMock } = renderProbe(remindersHandler(REMINDER));

    await expectProbe('success|2027-02-14|День рождения');
    expect(queries(fetchMock)).toEqual(['?today=2027-02-14']);
    expect(profileHeaderOf(requestsTo(fetchMock, 'GET', REMINDERS_PATH)[0])).toBeNull();
    expect(writeRequests(fetchMock)).toEqual([]);
  });

  // Дата в UTC в каждом случае отличается от календарной даты устройства.
  it.each([
    ['America/Los_Angeles', '2027-03-01T02:00:00.000Z', '2027-02-28'],
    ['Pacific/Auckland', '2027-02-28T20:00:00.000Z', '2027-03-01'],
  ])(
    'F15 T016 FR-011, US3.5: today — по календарю устройства, не по UTC (%s)',
    async (timeZone, instant, today) => {
      vi.stubEnv('TZ', timeZone);
      vi.setSystemTime(new Date(instant));
      // Предусловие: пояс процесса сменился.
      expect(new Date().getDate()).toBe(Number(today.slice(-2)));
      const { fetchMock } = renderProbe(remindersHandler(REMINDER));

      await expectProbe(`success|${today}|День рождения`);
      expect(queries(fetchMock)).toEqual([`?today=${today}`]);
    },
  );

  it('F15 T016 FR-011, FR-005: после смены даты и возврата фокуса — новая today, данные нового ответа', async () => {
    const { fetchMock } = renderProbe(
      respondInOrder(remindersHandlerOnce(REMINDER), remindersHandlerOnce(REMINDER, LATER)),
    );
    await expectProbe('success|2027-02-14|День рождения');

    vi.setSystemTime(new Date(2027, 1, 15, 0, 5));
    // Таймера полуночи нет (R-9): без события запрос не уходит.
    await settle();
    expect(queries(fetchMock)).toEqual(['?today=2027-02-14']);

    refocusWindow();

    await expectProbe('success|2027-02-15|День рождения,Новоселье');
    expect(queries(fetchMock)).toEqual(['?today=2027-02-14', '?today=2027-02-15']);
  });

  it('F15 T016 R-9: два потребителя — один запрос, данные у обоих', async () => {
    const { fetchMock } = renderProbe(
      remindersHandler(REMINDER),
      <>
        <Probe id="first" />
        <Probe id="second" />
      </>,
    );

    await expectProbe('success|2027-02-14|День рождения', 'first');
    await expectProbe('success|2027-02-14|День рождения', 'second');
    await settle();
    expect(queries(fetchMock)).toHaveLength(1);
  });

  it('F15 T016 R-9: enabled: false запроса не отправляет; enabled: true — отправляет', async () => {
    const { fetchMock } = renderProbe(remindersHandler(REMINDER), <ToggleProbe />);

    await settle();
    expect(queries(fetchMock)).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'включить' }));

    await expectProbe('success|2027-02-14|День рождения');
    expect(queries(fetchMock)).toEqual(['?today=2027-02-14']);
  });

  it.each<[string, FetchHandler]>([
    ['500 INTERNAL_ERROR', () => errorResponse(500, 'INTERNAL_ERROR')],
    [
      '200 с телом не по remindersResponseSchema',
      () => jsonResponse(200, { reminders: [{ ...REMINDER, wishlists: [] }] }),
    ],
  ])('F15 T016 R-9, contracts/api.md «Типы»: %s — ошибка запроса', async (_title, handler) => {
    renderProbe(handler);

    await expectProbe('error||');
  });
});

function remindersHandlerOnce(...reminders: Parameters<typeof remindersHandler>) {
  const handler = remindersHandler(...reminders);
  return () => handler(undefined);
}
