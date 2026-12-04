import { describe, expect, it, vi } from 'vitest';

import { registerShutdown } from './shutdown.js';

// R4 (ревью фазы 3, деплой): Railway останавливает контейнер сигналом SIGTERM; локально
// процесс прерывают SIGINT. На первый сигнал приложение закрывается (`app.close()` — хуки
// `onClose`, в том числе `pool.end()`); повторный сигнал второй раз `close` не вызывает.

type Listener = () => void;

function fakeProcess() {
  const listeners = new Map<string, Listener[]>();

  return {
    once: vi.fn((signal: string, fn: Listener) => {
      listeners.set(signal, [...(listeners.get(signal) ?? []), fn]);
    }),
    // Поведение `once`: обработчик снимается после первого вызова.
    emit(signal: string) {
      const fns = listeners.get(signal) ?? [];
      listeners.delete(signal);
      for (const fn of fns) fn();
    },
    signals: () => [...listeners.keys()],
  };
}

function fakeApp() {
  return { close: vi.fn(() => Promise.resolve()) };
}

describe('R4 registerShutdown', () => {
  it('R4: подписывается на SIGTERM и SIGINT', () => {
    const proc = fakeProcess();

    registerShutdown(fakeApp(), proc);

    expect(proc.signals().sort()).toEqual(['SIGINT', 'SIGTERM']);
  });

  it.each(['SIGTERM', 'SIGINT'])('R4: %s → app.close() один раз', (signal) => {
    const app = fakeApp();
    const proc = fakeProcess();
    registerShutdown(app, proc);

    proc.emit(signal);

    expect(app.close).toHaveBeenCalledTimes(1);
  });

  it('R4: SIGTERM, затем SIGINT → app.close() не вызывается второй раз', () => {
    const app = fakeApp();
    const proc = fakeProcess();
    registerShutdown(app, proc);

    proc.emit('SIGTERM');
    proc.emit('SIGINT');

    expect(app.close).toHaveBeenCalledTimes(1);
  });

  it('R4: до сигнала app.close() не вызывается', () => {
    const app = fakeApp();

    registerShutdown(app, fakeProcess());

    expect(app.close).not.toHaveBeenCalled();
  });
});
