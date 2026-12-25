// Очередь изменений пользователя (specs/009-updates-feed/research.md, R-20; FR-045): W-4, W-5, L-5,
// L-7, L-8, L-12, L-13 одного пользователя вместе — не больше двух одновременно. L-5, L-12 и L-13 ждут
// строк, которые держат остальные (QR-1). Ожидающий не держит соединения с БД:
// иначе пачка запросов одного пользователя занимала бы весь пул.

export const CHANGES_PER_USER = 2;
export const CHANGE_QUEUE_WAIT_MS = 10_000;

// Ответ — 500 INTERNAL_ERROR (plugins/errors.ts). Изменение не начиналось, повтор безопасен. Данных
// пользователя в тексте нет: он попадает в журнал (C14).
class ChangeQueueError extends Error {
  override name = 'ChangeQueueError';
}

type Waiter = { start: () => void; refuse: (error: ChangeQueueError) => void };
// `waiting` — в порядке прихода. Ожидающие есть, только пока заняты все места.
type UserChanges = { running: number; waiting: Set<Waiter> };

export type ChangeQueue = {
  // Ключ — вошедший пользователь, а не выбранный профиль F8. Вызывается после assertCan (C19);
  // обращения к БД — внутри `task`.
  run<T>(userId: string, task: () => Promise<T>): Promise<T>;
  // Остановка: ожидающие и новые вызовы отклоняются, начатые задачи завершаются.
  close(): void;
};

export function createChangeQueue({ waitMs }: { waitMs: number | undefined }): ChangeQueue {
  const limitMs = waitMs ?? CHANGE_QUEUE_WAIT_MS;
  // Только пользователи с начатыми изменениями.
  const users = new Map<string, UserChanges>();
  let closed = false;

  const closedError = () => new ChangeQueueError('Очередь изменений остановлена');

  function waitForPlace({ waiting }: UserChanges): Promise<void> {
    return new Promise((resolve, reject) => {
      const leave = () => {
        clearTimeout(timer);
        waiting.delete(waiter);
      };
      const waiter: Waiter = {
        start: () => {
          leave();
          resolve();
        },
        refuse: (error) => {
          leave();
          reject(error);
        },
      };
      const timer = setTimeout(() => {
        waiter.refuse(new ChangeQueueError('Истёк срок ожидания в очереди изменений'));
      }, limitMs);
      waiting.add(waiter);
    });
  }

  async function takePlace(userId: string): Promise<void> {
    if (closed) throw closedError();

    const changes = users.get(userId);
    if (!changes) {
      users.set(userId, { running: 1, waiting: new Set() });
    } else if (changes.running < CHANGES_PER_USER) {
      changes.running += 1;
    } else {
      await waitForPlace(changes);
    }
  }

  function releasePlace(userId: string): void {
    const changes = users.get(userId);
    if (!changes) return;

    // Место переходит первому ожидающему сразу: новый вызов его не обгонит.
    const [next] = changes.waiting;
    if (next) {
      next.start();
      return;
    }
    changes.running -= 1;
    if (changes.running === 0) users.delete(userId);
  }

  return {
    async run(userId, task) {
      await takePlace(userId);
      try {
        return await task();
      } finally {
        releasePlace(userId);
      }
    },
    close() {
      closed = true;
      for (const { waiting } of users.values()) {
        for (const waiter of waiting) waiter.refuse(closedError());
      }
    },
  };
}
