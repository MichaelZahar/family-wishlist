import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../i18n';
import { findButton, text } from '../test/page';
import { renderWithProviders } from '../test/render';
import { listenForInstallPrompt } from './install';
import { InstallBlock } from './InstallBlock';
import { OfflineNotice } from './OfflineNotice';
import { registerServiceWorker } from './register';

// F11 · установка, сообщение о потере связи, регистрация service worker (specs/013-pwa/spec.md).

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) Version/26.0 Safari/604.1';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/26.0 Safari/605.1.15';

function stubNavigator(values: Record<string, unknown>) {
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(navigator, name, { value, configurable: true });
  }
}

afterEach(() => {
  for (const name of ['userAgent', 'maxTouchPoints', 'standalone', 'onLine', 'serviceWorker']) {
    Reflect.deleteProperty(navigator, name);
  }
});

beforeEach(async () => {
  await i18n.changeLanguage('ru');
});

function offerInstall(
  prompt: () => Promise<unknown> = () => Promise.resolve({ outcome: 'dismissed' }),
) {
  const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
    prompt: vi.fn(prompt),
  });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

describe('F11 T004: блок «Приложение»', () => {
  beforeAll(() => {
    listenForInstallPrompt();
  });

  it.each([
    ['прочий браузер', { userAgent: 'Mozilla/5.0 (X11; Linux) Firefox/150.0' }, 'manual'],
    ['Mac', { userAgent: MAC, maxTouchPoints: 0 }, 'manual'],
    ['iPhone', { userAgent: IPHONE }, 'ios'],
    ['iPad', { userAgent: MAC, maxTouchPoints: 5 }, 'ios'],
  ])('US1.3, US1.4 (%s): инструкция, кнопки нет', (_name, device, way) => {
    stubNavigator(device);
    renderWithProviders(<InstallBlock />);

    expect(screen.getByText(text('ru', `settings.install.${way}`))).toBeDefined();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('US1.6: в установленном приложении блока нет', () => {
    stubNavigator({ standalone: true });
    renderWithProviders(<InstallBlock />);
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it('US1.6: окно без панелей браузера (display-mode) — блока нет', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(display-mode: standalone)',
    }));
    renderWithProviders(<InstallBlock />);
    expect(screen.queryByRole('heading')).toBeNull();
  });

  it.each([
    ['dismissed', 'manual'],
    ['accepted', 'done'],
  ])(
    'US1.1, US1.2, FR-002: окно браузера — только по кнопке; после %s — %s, фокус на заголовке',
    async (outcome, way) => {
      renderWithProviders(<InstallBlock />);
      const event = offerInstall(() => Promise.resolve({ outcome }));
      expect(event.defaultPrevented, 'предложение браузера убрано').toBe(true);
      expect(event.prompt).not.toHaveBeenCalled();

      const button = await findButton(text('ru', 'settings.install.button'));
      button.focus();
      fireEvent.click(button);

      expect(await screen.findByText(text('ru', `settings.install.${way}`))).toBeDefined();
      expect(event.prompt).toHaveBeenCalledOnce();
      await waitFor(() => {
        expect(document.activeElement).toBe(
          screen.getByRole('heading', { name: text('ru', 'settings.install.title') }),
        );
      });
    },
  );

  it('US1.2: браузер отказал открыть окно — инструкция', async () => {
    renderWithProviders(<InstallBlock />);
    offerInstall(() => Promise.reject(new Error('NotAllowedError')));
    fireEvent.click(await findButton(text('ru', 'settings.install.button')));
    expect(await screen.findByText(text('ru', 'settings.install.manual'))).toBeDefined();
  });

  it('US1.2: после установки — «добавляется»; новое предложение браузера возвращает кнопку', async () => {
    renderWithProviders(<InstallBlock />);
    offerInstall();
    await findButton(text('ru', 'settings.install.button'));
    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    expect(screen.getByText(text('ru', 'settings.install.done'))).toBeDefined();

    // Приложение удалили: браузер предлагает установку снова.
    offerInstall();
    await findButton(text('ru', 'settings.install.button'));
  });
});

describe('F11 T003: сообщение о потере связи', () => {
  function setOnline(online: boolean) {
    stubNavigator({ onLine: online });
    act(() => {
      window.dispatchEvent(new Event(online ? 'online' : 'offline'));
    });
  }

  it.each(['ru', 'en'] as const)('US2.3 (%s): есть, пока связи нет', async (language) => {
    await i18n.changeLanguage(language);
    renderWithProviders(<OfflineNotice />);
    expect(screen.queryByRole('alert')).toBeNull();

    setOnline(false);
    expect(screen.getByRole('alert').textContent).toBe(text(language, 'offline.notice'));

    setOnline(true);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('F11 T002: регистрация service worker', () => {
  it('FR-005: только в собранном приложении', () => {
    const register = vi.fn(() => Promise.resolve());
    stubNavigator({ serviceWorker: { register } });

    registerServiceWorker(false);
    expect(register).not.toHaveBeenCalled();
    registerServiceWorker(true);
    expect(register).toHaveBeenCalledExactlyOnceWith('/sw.js');
  });

  it('FR-005: без поддержки и при отказе браузера ошибки нет', async () => {
    expect(() => {
      registerServiceWorker(true);
    }).not.toThrow();

    // Необработанный отказ промиса провалил бы прогон Vitest.
    stubNavigator({ serviceWorker: { register: () => Promise.reject(new Error('denied')) } });
    registerServiceWorker(true);
    await Promise.resolve();
  });
});
