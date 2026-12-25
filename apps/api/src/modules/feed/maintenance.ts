import type { Db } from '../../db/client.js';
import { describeForLog } from '../../plugins/errors.js';
import { type FeedRecipient, purgeExpiredFeed, trimRecipientFeed } from './purge.js';

// Запуск очистки ленты в процессе API (specs/009-updates-feed/research.md, R-11, N-4). Одновременно
// идёт не больше одной: она занимает одно соединение пула. Запуски во время работы складывают
// получателей в очередь и ставят одну повторную очистку по сроку. Ошибка — только в журнал (C20):
// изменение пользователя уже сохранено, остаток удалит следующий запуск.

export type FeedMaintenance = {
  // Срок для всех, предел — для `recipients`. Не ждёт и не бросает исключений.
  run(recipients?: readonly FeedRecipient[]): void;
  // Окончание текущей очистки и всего, что стоит в очереди.
  idle(): Promise<void>;
  // Новых пачек нет, очередь отменена; ждёт текущую пачку. Последующие `run` ничего не делают.
  stop(): Promise<void>;
};

type FeedMaintenanceDeps = {
  db: Db;
  log: { error(details: object, message: string): void };
};

export function createFeedMaintenance({ db, log }: FeedMaintenanceDeps): FeedMaintenance {
  const stopping = new AbortController();
  const { signal } = stopping;
  const queue = new Map<string, FeedRecipient>();
  let expiryPending = false;
  let current: Promise<void> | undefined;

  // Сбой одной части не отменяет другую.
  async function attempt(message: string, clean: () => Promise<number>): Promise<void> {
    try {
      await clean();
    } catch (error) {
      log.error({ err: describeForLog(error) }, message);
    }
  }

  async function drain(): Promise<void> {
    while (expiryPending && !signal.aborted) {
      expiryPending = false;
      await attempt('сбой очистки ленты по сроку', () => purgeExpiredFeed(db, { signal }));

      const recipients = [...queue.values()];
      queue.clear();
      for (const recipient of recipients) {
        if (signal.aborted) break;
        await attempt('сбой очистки ленты по пределу', () =>
          trimRecipientFeed(db, recipient, undefined, { signal }),
        );
      }
    }
    // Синхронно с последней проверкой очереди: запуск после неё начнёт новую очистку.
    current = undefined;
  }

  async function idle(): Promise<void> {
    while (current) await current;
  }

  return {
    run(recipients = []) {
      if (signal.aborted) return;

      expiryPending = true;
      for (const { familyId, profileId } of recipients) {
        queue.set(profileId, { familyId, profileId });
      }
      current ??= drain();
    },
    idle,
    async stop() {
      stopping.abort();
      queue.clear();
      await idle();
    },
  };
}
