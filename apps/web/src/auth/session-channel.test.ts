import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { settle } from '../test/reminders';
import {
  expectNoSignal,
  expectOneSignal,
  openOtherTab,
  SESSION_CHANNEL,
} from '../test/session-channel';

// F6 T016 · сигнал смены сессии соседним вкладкам (specs/010-reservations/research.md, R-13; S-1,
// F-1; spec.md FR-012).

// Интерфейс модуля `apps/web/src/auth/session-channel.ts` (T017).
interface SessionChannelModule {
  // Отправляет `changed` соседним вкладкам.
  notifySessionChanged: () => void;
  // Подписка на сигнал соседней вкладки; возвращает отписку.
  subscribeSessionChanged: (listener: () => void) => () => void;
}

// Модуль создаётся в T017: путь не литерал, чтобы до реализации падали тесты, а не typecheck.
const MODULE_PATH = './session-channel';

async function loadModule(): Promise<SessionChannelModule> {
  const loaded = (await import(/* @vite-ignore */ MODULE_PATH)) as Partial<SessionChannelModule>;
  expect(loaded.notifySessionChanged).toBeTypeOf('function');
  expect(loaded.subscribeSessionChanged).toBeTypeOf('function');
  return loaded as SessionChannelModule;
}

describe('F6 T016 session-channel', () => {
  // Каждый тест — новая вкладка: канал создаётся модулем заново.
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('F6 T016 R-13, C14: сигнал уходит в канал family-wishlist.session константой changed, без личных данных', async () => {
    const { notifySessionChanged } = await loadModule();
    const tab = openOtherTab();

    await expectNoSignal(tab);
    notifySessionChanged();

    await expectOneSignal(tab);
  });

  it('F6 T016 R-13: сигнал соседней вкладки вызывает подписчика; после отписки — нет', async () => {
    const { subscribeSessionChanged } = await loadModule();
    const tab = openOtherTab();
    const listener = vi.fn();
    const unsubscribe = subscribeSessionChanged(listener);

    tab.sendChanged();
    await vi.waitFor(() => {
      expect(listener).toHaveBeenCalledTimes(1);
    });

    unsubscribe();
    tab.sendChanged();
    await settle(50);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('F6 T016 R-13: один экземпляр канала на вкладку — собственный сигнал подписчика не вызывает', async () => {
    const opened: string[] = [];
    class CountingChannel extends BroadcastChannel {
      constructor(name: string) {
        super(name);
        opened.push(name);
      }
    }
    vi.stubGlobal('BroadcastChannel', CountingChannel);
    const { notifySessionChanged, subscribeSessionChanged } = await loadModule();
    const listener = vi.fn();
    const unsubscribe = subscribeSessionChanged(listener);

    notifySessionChanged();
    notifySessionChanged();
    await settle(50);

    expect(listener).not.toHaveBeenCalled();
    expect(opened).toEqual([SESSION_CHANNEL]);
    unsubscribe();
  });

  it('F6 T016 R-13: без BroadcastChannel подписка, отправка и отписка не бросают ошибку', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const { notifySessionChanged, subscribeSessionChanged } = await loadModule();
    const listener = vi.fn();

    const unsubscribe = subscribeSessionChanged(listener);
    expect(() => {
      notifySessionChanged();
      unsubscribe();
    }).not.toThrow();
    expect(listener).not.toHaveBeenCalled();
  });
});
