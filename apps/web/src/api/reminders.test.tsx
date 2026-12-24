import { focusManager } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { meQueryKey } from '../auth/use-me';
import {
  deferredResponse,
  jsonBody,
  requestsTo,
  respondInOrder,
  writeRequests,
} from '../test/page';
import { profileHeaderOf } from '../test/profiles';
import {
  hiddenResponse,
  hidePath,
  hideRoute,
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
  makeMe,
  renderWithProviders,
  type FetchHandler,
  type FetchHandlers,
  type FetchMock,
} from '../test/render';
import { useChangeChildManager, useDeleteChildProfile, useRenameChildProfile } from './children';
import { ApiError } from './client';
import { useRemoveMember } from './family';
import { remindersQueryKey } from './query-keys';
import { useHideReminder, useReminders } from './reminders';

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

// F15 T048 · скрытие RM-2 из web (User Story 5; specs/008-event-reminders/research.md, R-5, R-6, R-9;
// contracts/api.md, RM-2; spec.md FR-019, FR-036).
//
// Интерфейс (реализует T053): `useHideReminder()` — результат `useMutation`,
// `mutate({ eventId, occurrenceDate })`; `today` хук берёт из данных `['reminders']`.
function HideProbe() {
  const { data } = useReminders();
  const hide = useHideReminder();
  const code = hide.error instanceof ApiError ? hide.error.code : '';
  return (
    <>
      <Probe />
      <output data-testid="hide">{`${hide.status}|${code}`}</output>
      {data?.reminders.map(({ eventId, eventTitle, occurrenceDate }) => (
        <button
          key={eventId}
          type="button"
          onClick={() => {
            hide.mutate({ eventId, occurrenceDate });
          }}
        >
          {eventTitle}
        </button>
      ))}
    </>
  );
}

describe('F15 T048 useHideReminder', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2027, 1, 14, 23, 55));
  });

  afterEach(() => {
    vi.useRealTimers();
    focusManager.setFocused(undefined);
  });

  function renderHide(reminders: FetchHandler, hide: FetchHandler, more: FetchHandlers = {}) {
    return renderWithProviders(<HideProbe />, {
      handlers: { [REMINDERS_ROUTE]: reminders, [hideRoute(REMINDER.eventId)]: hide, ...more },
    });
  }

  function clickHide(title = 'День рождения') {
    fireEvent.click(screen.getByRole('button', { name: title }));
  }

  function hideRequests(fetchMock: FetchMock) {
    return requestsTo(fetchMock, 'POST', hidePath(REMINDER.eventId));
  }

  const BOTH_SHOWN = 'success|2027-02-14|День рождения,Новоселье';
  const LATER_SHOWN = 'success|2027-02-14|Новоселье';

  it('F15 T048 FR-019, R-6: один POST /api/reminders/:eventId/hide, тело — ровно { today, occurrenceDate }, без X-Profile-Id', async () => {
    const { fetchMock } = renderHide(
      respondInOrder(remindersHandlerOnce(REMINDER, LATER), remindersHandlerOnce(LATER)),
      hiddenResponse,
    );
    await expectProbe(BOTH_SHOWN);

    clickHide();

    await expectProbe('success|', 'hide');
    expect(writeRequests(fetchMock)).toEqual([`POST ${hidePath(REMINDER.eventId)}`]);
    const [request] = hideRequests(fetchMock);
    expect(jsonBody(request)).toEqual({ today: '2027-02-14', occurrenceDate: '2027-02-28' });
    expect(profileHeaderOf(request)).toBeNull();
  });

  it('F15 T048 R-5: после полуночи без обновления списка — today показанного списка; следующий RM-1 — с новой датой', async () => {
    const { fetchMock } = renderHide(
      respondInOrder(remindersHandlerOnce(REMINDER, LATER), remindersHandlerOnce(LATER)),
      hiddenResponse,
    );
    await expectProbe(BOTH_SHOWN);

    vi.setSystemTime(new Date(2027, 1, 15, 0, 5));
    clickHide();

    await expectProbe('success|2027-02-15|Новоселье');
    expect(jsonBody(hideRequests(fetchMock)[0])).toEqual({
      today: '2027-02-14',
      occurrenceDate: '2027-02-28',
    });
    expect(queries(fetchMock)).toEqual(['?today=2027-02-14', '?today=2027-02-15']);
  });

  it('F15 T048 R-5: список обновлён после полуночи — today обновлённого списка, не первого', async () => {
    const { fetchMock } = renderHide(
      respondInOrder(
        remindersHandlerOnce(REMINDER, LATER),
        remindersHandlerOnce(REMINDER, LATER),
        remindersHandlerOnce(LATER),
      ),
      hiddenResponse,
    );
    await expectProbe(BOTH_SHOWN);
    vi.setSystemTime(new Date(2027, 1, 15, 0, 5));
    refocusWindow();
    await expectProbe('success|2027-02-15|День рождения,Новоселье');

    clickHide();

    await expectProbe('success|2027-02-15|Новоселье');
    expect(jsonBody(hideRequests(fetchMock)[0])).toEqual({
      today: '2027-02-15',
      occurrenceDate: '2027-02-28',
    });
  });

  it('F15 T048 FR-019, R-9: 204 — строка удалена до ответа RM-1; RM-1 запрошен снова один раз', async () => {
    const refreshed = deferredResponse();
    const { fetchMock } = renderHide(
      respondInOrder(remindersHandlerOnce(REMINDER, LATER), () => refreshed.promise),
      hiddenResponse,
    );
    await expectProbe(BOTH_SHOWN);

    clickHide();

    await expectProbe(LATER_SHOWN);
    await waitFor(() => {
      expect(queries(fetchMock)).toHaveLength(2);
    });

    refreshed.resolve(await remindersHandler(LATER)(undefined));
    await settle();
    await expectProbe(LATER_SHOWN);
    expect(queries(fetchMock)).toHaveLength(2);
  });

  // RM-1 ушёл после полуночи и до скрытия: показан ещё прежний список, его `today` и уходит в RM-2.
  it('F15 T048 R-9, R-5: RM-1 в полёте в момент скрытия строку не возвращает; today — показанного списка', async () => {
    const stale = deferredResponse();
    const refreshed = deferredResponse();
    const { fetchMock } = renderHide(
      respondInOrder(
        remindersHandlerOnce(REMINDER, LATER),
        () => stale.promise,
        () => refreshed.promise,
      ),
      hiddenResponse,
    );
    await expectProbe(BOTH_SHOWN);
    vi.setSystemTime(new Date(2027, 1, 15, 0, 5));
    refocusWindow();
    await waitFor(() => {
      expect(queries(fetchMock)).toHaveLength(2);
    });

    clickHide();

    await expectProbe(LATER_SHOWN);
    await waitFor(() => {
      expect(queries(fetchMock)).toHaveLength(3);
    });
    expect(jsonBody(hideRequests(fetchMock)[0])).toMatchObject({ today: '2027-02-14' });

    stale.resolve(await remindersHandler(REMINDER, LATER)(undefined));
    await settle();
    await expectProbe(LATER_SHOWN);

    refreshed.resolve(await remindersHandler(LATER)(undefined));
    await expectProbe('success|2027-02-15|Новоселье');
  });

  it('F15 T048 R-9: 404 — RM-1 запрошен снова; строка остаётся до его ответа и меняется по нему', async () => {
    const refreshed = deferredResponse();
    const { fetchMock } = renderHide(
      respondInOrder(remindersHandlerOnce(REMINDER, LATER), () => refreshed.promise),
      () => errorResponse(404, 'NOT_FOUND'),
    );
    await expectProbe(BOTH_SHOWN);

    clickHide();

    await waitFor(() => {
      expect(queries(fetchMock)).toHaveLength(2);
    });
    await settle();
    await expectProbe(BOTH_SHOWN);

    refreshed.resolve(await remindersHandler(LATER)(undefined));
    await expectProbe(LATER_SHOWN);
    expect(hideRequests(fetchMock)).toHaveLength(1);
  });

  it.each<[string, FetchHandler, string]>([
    ['429', () => errorResponse(429, 'RATE_LIMITED'), 'RATE_LIMITED'],
    ['500', () => errorResponse(500, 'INTERNAL_ERROR'), 'INTERNAL_ERROR'],
    [
      'сетевая ошибка',
      () => {
        throw new TypeError('Failed to fetch');
      },
      'UNKNOWN',
    ],
  ])(
    'F15 T048 FR-036, R-9: %s — ошибка мутации с кодом, строка остаётся',
    async (_title, handler, code) => {
      const { fetchMock } = renderHide(remindersHandler(REMINDER, LATER), handler);
      await expectProbe(BOTH_SHOWN);

      clickHide();

      await expectProbe(`error|${code}`, 'hide');
      await settle();
      await expectProbe(BOTH_SHOWN);
      expect(hideRequests(fetchMock)).toHaveLength(1);
    },
  );
});

// F15 T074 · действие пользователя, которое убирает или меняет напоминание, обновляет `['reminders']`
// (specs/008-event-reminders/research.md, R-9): счётчик в `Layout` не размонтируется, и без перезапроса
// остаётся прежним до возврата фокуса.
describe('F15 T074 RM-1 после действий в семье', () => {
  const CHILD_ID = '00000000-0000-4000-8000-000000000f21';
  const MEMBER_ID = '00000000-0000-4000-8000-000000000f22';
  const ME = makeMe();
  const CHILD_PATH = `/api/family/children/${CHILD_ID}`;
  const memberPath = (id: string) => `/api/family/members/${id}`;
  const noContent = () => new Response(null, { status: 204 });

  function ActionsProbe() {
    const { data } = useReminders();
    const removeChild = useDeleteChildProfile();
    const renameChild = useRenameChildProfile();
    const changeManager = useChangeChildManager();
    const removeMember = useRemoveMember();
    const actions: [string, string, () => void][] = [
      [
        'CH-5',
        removeChild.status,
        () => {
          removeChild.mutate(CHILD_ID);
        },
      ],
      [
        'CH-3',
        renameChild.status,
        () => {
          renameChild.mutate({ childId: CHILD_ID, body: { displayName: 'Мира' } });
        },
      ],
      [
        'CH-4',
        changeManager.status,
        () => {
          changeManager.mutate({ childId: CHILD_ID, body: { managerProfileId: ME.profile.id } });
        },
      ],
      [
        'E-12',
        removeMember.status,
        () => {
          removeMember.mutate(MEMBER_ID);
        },
      ],
      [
        'E-12 себя',
        removeMember.status,
        () => {
          removeMember.mutate(ME.profile.id);
        },
      ],
    ];
    const owners = data?.reminders.map((reminder) => reminder.ownerDisplayName).join(',');
    return (
      <>
        <output data-testid="owners">{owners === undefined ? 'нет данных' : `[${owners}]`}</output>
        {actions.map(([name, status, run]) => (
          <div key={name}>
            <button type="button" onClick={run}>
              {name}
            </button>
            <output data-testid={name}>{status}</output>
          </div>
        ))}
      </>
    );
  }

  // До действия — напоминания Галины и Мирославы, после — `after`.
  async function runAction(
    name: string,
    route: string,
    respond: FetchHandler,
    after: Parameters<typeof remindersHandler>,
  ): Promise<FetchMock> {
    const { fetchMock, queryClient } = renderWithProviders(<ActionsProbe />, {
      handlers: {
        [REMINDERS_ROUTE]: respondInOrder(
          remindersHandlerOnce(REMINDER, { ...LATER, ownerDisplayName: 'Мирослава' }),
          remindersHandlerOnce(...after),
        ),
        [route]: respond,
      },
    });
    queryClient.setQueryData(meQueryKey, ME);
    await expectProbe('[Галина,Мирослава]', 'owners');
    expect(queries(fetchMock)).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name }));
    await expectProbe('success', name);
    return fetchMock;
  }

  it.each<[string, string, string, FetchHandler, Parameters<typeof remindersHandler>, string]>([
    [
      'CH-5, удаление детского профиля',
      'CH-5',
      `DELETE ${CHILD_PATH}`,
      noContent,
      [REMINDER],
      '[Галина]',
    ],
    [
      'CH-3, переименование ребёнка',
      'CH-3',
      `PATCH ${CHILD_PATH}`,
      () =>
        jsonResponse(200, {
          id: CHILD_ID,
          displayName: 'Мира',
          manager: { profileId: ME.profile.id, displayName: ME.profile.displayName },
        }),
      [REMINDER, { ...LATER, ownerDisplayName: 'Мира' }],
      '[Галина,Мира]',
    ],
    // D-25: доступ нового управляющего к вишлистам ребёнка удалён — его напоминание пропадает.
    [
      'CH-4, назначение себя управляющим',
      'CH-4',
      `PUT ${CHILD_PATH}/manager`,
      () =>
        jsonResponse(200, {
          id: CHILD_ID,
          displayName: 'Мирослава',
          manager: { profileId: ME.profile.id, displayName: ME.profile.displayName },
        }),
      [REMINDER],
      '[Галина]',
    ],
    [
      'E-12, удаление другого участника',
      'E-12',
      `DELETE ${memberPath(MEMBER_ID)}`,
      noContent,
      [REMINDER],
      '[Галина]',
    ],
  ])(
    'F15 T074 R-9: успех %s — RM-1 запрошен снова один раз, данные новые',
    async (_title, name, route, respond, after, expected) => {
      const fetchMock = await runAction(name, route, respond, after);

      await expectProbe(expected, 'owners');
      await settle();
      expect(queries(fetchMock)).toHaveLength(2);
    },
  );

  // Сессии больше нет: кэш очищает вызывающий (`endSession`), RM-1 вернул бы `401`.
  it('F15 T074 R-9, F7 AC-9: успех E-12, удаление себя — мутация RM-1 не запрашивает', async () => {
    const fetchMock = await runAction(
      'E-12 себя',
      `DELETE ${memberPath(ME.profile.id)}`,
      noContent,
      [],
    );

    await settle();
    expect(queries(fetchMock)).toHaveLength(1);
  });
});
