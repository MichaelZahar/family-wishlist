// Остановка процесса (R4): Railway останавливает контейнер сигналом SIGTERM, локально процесс
// прерывают SIGINT. На первый сигнал приложение закрывается: новые соединения не принимаются,
// выполняются хуки `onClose` (в том числе `pool.end()`). Повторный сигнал `close` не повторяет.

export type ShutdownSignal = 'SIGINT' | 'SIGTERM';

const SIGNALS: readonly ShutdownSignal[] = ['SIGTERM', 'SIGINT'];

interface Closable {
  close(): Promise<unknown>;
}

interface SignalSource {
  once(signal: ShutdownSignal, listener: () => void): unknown;
}

export function registerShutdown(
  app: Closable,
  proc: SignalSource,
  onError: (error: unknown) => void = () => {},
): void {
  let closing = false;

  const shutdown = () => {
    if (closing) return;
    closing = true;
    app.close().catch(onError);
  };

  for (const signal of SIGNALS) proc.once(signal, shutdown);
}
