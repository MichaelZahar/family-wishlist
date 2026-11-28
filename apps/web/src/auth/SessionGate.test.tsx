import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useEffect, useState } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';

import i18n from '../i18n';
import { text } from '../test/page';
import { errorResponse, jsonResponse, makeMe, renderWithProviders } from '../test/render';
import { SessionGate } from './SessionGate';
import { meQueryKey } from './use-me';

// F-27 (ревью T080). `SessionGate` — общая часть `RequireAuth` и `RequireGuest`. Неудачное
// фоновое обновление `me` при уже загруженных данных страницу не размонтирует: её локальное
// состояние — например, ссылка с токеном, показанная один раз (FR-006, FR-021; R-3), — второй раз
// не получить. Ошибка показывается только когда данных нет. Данные вымышленные (C14).

const LINK_SHOWN_ONCE = 'ссылка, показанная один раз';

let mounts = 0;

// Страница с локальным состоянием: после нажатия показывает значение, которого нет вне компонента.
function StatefulPage({ who }: { who: string }) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    mounts += 1;
  }, []);

  return (
    <section>
      <p>{who}</p>
      <button
        type="button"
        onClick={() => {
          setShown(true);
        }}
      >
        показать
      </button>
      {shown && <output>{LINK_SHOWN_ONCE}</output>}
    </section>
  );
}

function Gate() {
  return (
    <SessionGate>
      {(me) => <StatefulPage who={me ? `участник ${me.profile.displayName}` : 'гость'} />}
    </SessionGate>
  );
}

const FAILURES = [
  ['500 INTERNAL_ERROR', () => errorResponse(500, 'INTERNAL_ERROR')],
  ['500 не по контракту', () => jsonResponse(500, { message: 'Internal Server Error' })],
  [
    'сбой сети',
    () => {
      throw new TypeError('Failed to fetch');
    },
  ],
] as const;

const SESSIONS = [
  ['с сессией', makeMe(), 'участник Анна'],
  ['без сессии (данные — «гость»)', null, 'гость'],
] as const;

const CASES = SESSIONS.flatMap(([sessionTitle, me, who]) =>
  FAILURES.map(
    ([failureTitle, failure]) => [sessionTitle, failureTitle, me, who, failure] as const,
  ),
);

describe('SessionGate', () => {
  beforeEach(async () => {
    mounts = 0;
    await i18n.changeLanguage('ru');
  });

  it.each(CASES)(
    'F-27: данные me загружены (%s), фоновое обновление → %s — страница не размонтирована, локальное состояние сохранено, role="alert" нет',
    async (_sessionTitle, _failureTitle, me, who, failure) => {
      let failing = false;
      const { queryClient, fetchMock } = renderWithProviders(<Gate />, {
        handlers: {
          'GET /api/me': () => {
            if (failing) return failure();
            return me ? jsonResponse(200, me) : errorResponse(401, 'UNAUTHENTICATED');
          },
        },
      });

      fireEvent.click(await screen.findByRole('button', { name: 'показать' }));
      expect(screen.getByText(LINK_SHOWN_ONCE)).toBeDefined();
      expect(mounts).toBe(1);

      failing = true;
      await act(async () => {
        await queryClient.refetchQueries({ queryKey: meQueryKey });
      });
      await waitFor(() => {
        expect(queryClient.getQueryState(meQueryKey)?.status).toBe('error');
      });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      // Прежние данные остались в кэше — страница строится по ним.
      expect(queryClient.getQueryData(meQueryKey)).toEqual(me);
      expect(screen.queryByText(LINK_SHOWN_ONCE)).not.toBeNull();
      expect(screen.queryByText(who)).not.toBeNull();
      expect(mounts).toBe(1);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText(text('ru', 'errors.generic'))).toBeNull();
    },
  );

  it('F-27: после неудачного обновления следующее удачное страницу тоже не размонтирует', async () => {
    let failing = false;
    const me = makeMe();
    const { queryClient } = renderWithProviders(<Gate />, {
      handlers: {
        'GET /api/me': () =>
          failing ? errorResponse(500, 'INTERNAL_ERROR') : jsonResponse(200, me),
      },
    });

    fireEvent.click(await screen.findByRole('button', { name: 'показать' }));
    failing = true;
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: meQueryKey });
    });
    // Неудачное обновление дошло до подписчиков запроса раньше, чем начато следующее.
    await waitFor(() => {
      expect(queryClient.getQueryState(meQueryKey)?.status).toBe('error');
    });
    failing = false;
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: meQueryKey });
    });
    await waitFor(() => {
      expect(queryClient.getQueryState(meQueryKey)?.status).toBe('success');
    });

    expect(screen.queryByText(LINK_SHOWN_ONCE)).not.toBeNull();
    expect(mounts).toBe(1);
  });

  // Страховка прежнего поведения: без данных показывается ошибка, страницы нет.
  it.each(FAILURES)(
    'F-27: данных me нет, первый запрос → %s — errors.generic в role="alert", страница не показана',
    async (_title, failure) => {
      renderWithProviders(<Gate />, { handlers: { 'GET /api/me': failure } });

      const alert = await screen.findByRole('alert');

      expect(alert.textContent).toBe(text('ru', 'errors.generic'));
      expect(screen.queryByRole('button', { name: 'показать' })).toBeNull();
      expect(mounts).toBe(0);
    },
  );
});
