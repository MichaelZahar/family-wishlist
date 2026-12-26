import type { GoogleStatus } from '@family-wishlist/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useLocation } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { announceGoogleSignIn } from '../api/google';
import { leaveTo } from '../api/leave';
import i18n from '../i18n';
import { GOOGLE_STATUS_ROUTE } from '../test/google';
import { requestsTo } from '../test/page';
import {
  errorResponse,
  jsonResponse,
  renderWithProviders,
  type FetchHandlers,
} from '../test/render';
import { expectNoSignal, expectOneSignal, openOtherTab } from '../test/session-channel';
import { GoogleSettingsBlock } from './GoogleSettingsBlock';
import { GoogleSignIn } from './GoogleSignIn';

// F13, US1…US3: экраны входа через Google. Данные вымышленные (C14).

vi.mock('../api/leave', () => ({ leaveTo: vi.fn() }));

const EMAIL = 'anna@example.test';
const GOOGLE_URL = 'https://accounts.google.com/o/oauth2/v2/auth?state=test';
const READY: GoogleStatus = { available: true, linked: false };

function Location() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}

function renderPart(
  part: 'login' | 'settings',
  status: GoogleStatus,
  search = '',
  handlers: FetchHandlers = {},
) {
  const state = { status };
  return renderWithProviders(
    <>
      {part === 'login' ? <GoogleSignIn /> : <GoogleSettingsBlock email={EMAIL} />}
      <Location />
    </>,
    {
      route: `/${part}${search}`,
      handlers: {
        [GOOGLE_STATUS_ROUTE]: () => jsonResponse(200, state.status),
        'POST /api/google/sign-in': () => jsonResponse(200, { url: GOOGLE_URL }),
        'POST /api/google/link': () => jsonResponse(200, { url: GOOGLE_URL }),
        'DELETE /api/google/link': () => {
          state.status = { ...state.status, linked: false };
          return new Response(null, { status: 204 });
        },
        ...handlers,
      },
    },
  );
}

const loaded = (fetchMock: Parameters<typeof requestsTo>[0]) =>
  waitFor(() => {
    expect(requestsTo(fetchMock, 'GET', '/api/google')).toHaveLength(1);
  });

describe('F13 экраны', () => {
  beforeEach(async () => {
    vi.mocked(leaveTo).mockClear();
    await i18n.changeLanguage('ru');
  });

  describe('вход', () => {
    it('US2.1: кнопка уводит на адрес Google один раз', async () => {
      const { fetchMock } = renderPart('login', READY);
      const button = await screen.findByRole('button', { name: 'Войти через Google' });

      fireEvent.click(button);
      fireEvent.click(button);

      await waitFor(() => {
        expect(leaveTo).toHaveBeenCalledExactlyOnceWith(GOOGLE_URL);
      });
      fireEvent.click(button);
      expect(requestsTo(fetchMock, 'POST', '/api/google/sign-in')).toHaveLength(1);
    });

    it('US3.1: не настроен — кнопки нет', async () => {
      const { fetchMock } = renderPart('login', { available: false, linked: false });
      await loaded(fetchMock);

      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    });

    it.each([
      ['not_linked', 'Этот аккаунт Google не привязан.'],
      ['failed', 'Не удалось войти через Google.'],
      ['other_email', 'Не удалось войти через Google.'],
    ])('US2.2: отказ %s показан, параметр убран из адреса', async (code, message) => {
      renderPart('login', READY, `?google=${code}`);

      expect((await screen.findByRole('alert')).textContent).toContain(message);
      expect(screen.getByRole('status').textContent).toBe('/login');
    });

    it('неизвестный код отказа не показывается', async () => {
      const { fetchMock } = renderPart('login', READY, '?google=%3Cb%3E');
      await loaded(fetchMock);

      expect(screen.queryByRole('alert')).toBeNull();
    });

    it('сбой запроса — ошибка, перехода нет, кнопка снова действует', async () => {
      const { fetchMock } = renderPart('login', READY, '', {
        'POST /api/google/sign-in': () => errorResponse(429, 'RATE_LIMITED'),
      });
      fireEvent.click(await screen.findByRole('button'));

      expect((await screen.findByRole('alert')).textContent).toBe(i18n.t('errors.rateLimited'));
      expect(leaveTo).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button'));
      await waitFor(() => {
        expect(requestsTo(fetchMock, 'POST', '/api/google/sign-in')).toHaveLength(2);
      });
    });

    it('ответ с адресом не https — перехода нет', async () => {
      renderPart('login', READY, '', {
        'POST /api/google/sign-in': () => jsonResponse(200, { url: 'javascript:alert(1)' }),
      });
      fireEvent.click(await screen.findByRole('button'));

      await screen.findByRole('alert');
      expect(leaveTo).not.toHaveBeenCalled();
    });
  });

  describe('настройки', () => {
    it('US1.1: привязка уводит на адрес Google; адрес аккаунта назван', async () => {
      renderPart('settings', READY);
      await screen.findByText(EMAIL, { exact: false });

      fireEvent.click(screen.getByRole('button', { name: 'Привязать Google' }));

      await waitFor(() => {
        expect(leaveTo).toHaveBeenCalledExactlyOnceWith(GOOGLE_URL);
      });
    });

    it('US1.4: отвязка меняет состояние, фокус не потерян', async () => {
      renderPart('settings', { available: true, linked: true });
      const unlink = await screen.findByRole('button', { name: 'Отвязать Google' });
      unlink.focus();
      fireEvent.click(unlink);

      await screen.findByRole('button', { name: 'Привязать Google' });
      expect(document.activeElement).not.toBe(document.body);
    });

    it('US1.2: другой адрес Google — сказано, какой нужен', async () => {
      renderPart('settings', READY, '?google=other_email');

      expect((await screen.findByRole('alert')).textContent).toContain(EMAIL);
    });

    it('US3.1: не настроен — блока нет; прежнюю привязку можно снять, фокус — на заголовке', async () => {
      const { fetchMock, unmount } = renderPart('settings', { available: false, linked: false });
      await loaded(fetchMock);
      expect(screen.queryByRole('heading')).toBeNull();
      unmount();

      renderPart('settings', { available: false, linked: true });
      const unlink = await screen.findByRole('button', { name: 'Отвязать Google' });
      unlink.focus();
      fireEvent.click(unlink);
      await screen.findByText('Google отвязан. Входите по паролю.');
      expect(screen.queryByRole('button')).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole('heading'));
    });
  });

  it('F6 R-13: загрузка после входа через Google даёт один сигнал соседним вкладкам и чистит адрес', async () => {
    const tab = openOtherTab();
    window.history.replaceState(null, '', '/?google=signed_in');
    announceGoogleSignIn();

    expect(window.location.search).toBe('');
    await expectOneSignal(tab);
  });

  it('обычная загрузка и отказ сигнала не дают', async () => {
    const tab = openOtherTab();
    window.history.replaceState(null, '', '/login?google=failed');
    announceGoogleSignIn();

    expect(window.location.search).toBe('?google=failed');
    await expectNoSignal(tab);
    window.history.replaceState(null, '', '/');
  });
});
