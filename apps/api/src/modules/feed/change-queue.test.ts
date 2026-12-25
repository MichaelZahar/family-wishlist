import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CHANGE_QUEUE_WAIT_MS, CHANGES_PER_USER, createChangeQueue } from './change-queue.js';

// F14 T103-9 · очередь изменений пользователя без БД. Источник: specs/009-updates-feed/tasks.md T103-9;
// spec.md FR-045; research.md R-20. Время — часы `vi`, задача заканчивается, когда её отпускает тест.
// Роуты — `change-queue-routes.test.ts`.

const WAIT_MS = 1_000;
const USER = 'user-a';
const OTHER = 'user-b';

type Queue = ReturnType<typeof createChangeQueue>;

describe('F14 T103-9 createChangeQueue (FR-045, R-20)', () => {
  // Порядок начала задач.
  let started: string[];

  beforeEach(() => {
    started = [];
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // Обещания очереди выполнены; часы стоят.
  const settle = () => vi.advanceTimersByTimeAsync(0);

  // Задача, которая идёт до `finish` или `fail`; `outcome` — итог вызова `run`.
  function change(queue: Queue, name: string, user = USER) {
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const result: { state: 'pending' | 'done' | 'failed'; value?: unknown } = { state: 'pending' };
    const outcome = queue
      .run(user, () => {
        started.push(name);
        return promise;
      })
      .then(
        (value) => Object.assign(result, { state: 'done', value }),
        (error: unknown) => Object.assign(result, { state: 'failed', value: error }),
      );

    return {
      result,
      outcome,
      finish: () => {
        resolve(`итог ${name}`);
        return settle();
      },
      fail: (error: Error) => {
        reject(error);
        return settle();
      },
    };
  }

  function expectRefused({ result }: ReturnType<typeof change>, name: string): void {
    expect(result.state, name).toBe('failed');
    expect(result.value, name).toBeInstanceOf(Error);
    expect(started, `задача ${name} не вызвана`).not.toContain(name);
  }

  // Две задачи заняли места.
  async function busy(queue: Queue) {
    const first = change(queue, '1');
    const second = change(queue, '2');
    await settle();
    expect(started).toEqual(['1', '2']);

    return [first, second] as const;
  }

  it('F14 T103-9 FR-045: одновременно идут две задачи пользователя, третья начинается после окончания одной из них; `run` возвращает итог задачи', async () => {
    const queue = createChangeQueue({ waitMs: WAIT_MS });
    const [first, second] = await busy(queue);
    const third = change(queue, '3');
    await settle();
    expect(started).toEqual(['1', '2']);

    await second.finish();

    expect(started).toEqual(['1', '2', '3']);
    expect(first.result.state).toBe('pending');
    expect(second.result).toEqual({ state: 'done', value: 'итог 2' });
    await third.finish();
    expect(third.result).toEqual({ state: 'done', value: 'итог 3' });
  });

  it('F14 T103-9 R-20: порядок ожидающих — FIFO, освободившееся место получает один', async () => {
    const queue = createChangeQueue({ waitMs: WAIT_MS });
    const [first, second] = await busy(queue);
    const third = change(queue, '3');
    change(queue, '4');
    change(queue, '5');
    await settle();

    await second.finish();
    expect(started).toEqual(['1', '2', '3']);
    await third.finish();
    expect(started).toEqual(['1', '2', '3', '4']);
    // Новый вызов ожидающего не обгоняет.
    change(queue, '6');
    await first.finish();
    expect(started).toEqual(['1', '2', '3', '4', '5']);
  });

  it('F14 T103-9 FR-045: очередь одного пользователя не задерживает другого', async () => {
    const queue = createChangeQueue({ waitMs: WAIT_MS });
    await busy(queue);
    change(queue, '3');

    change(queue, 'Б1', OTHER);
    change(queue, 'Б2', OTHER);
    change(queue, 'Б3', OTHER);
    await settle();

    expect(started).toEqual(['1', '2', 'Б1', 'Б2']);
  });

  it.each([
    ['отклонённое обещание', (error: Error) => Promise.reject(error)],
    [
      'исключение до обещания',
      (error: Error): Promise<never> => {
        throw error;
      },
    ],
  ])(
    'F14 T103-9 R-20: ошибка задачи (%s) возвращается как есть и освобождает место',
    async (_name, task) => {
      const queue = createChangeQueue({ waitMs: WAIT_MS });
      const error = new Error('сбой задачи');
      // Больше двух: неосвобождённые места закрыли бы очередь.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const refused = queue.run(USER, () => task(error));
        await expect(refused).rejects.toBe(error);
      }

      const [first] = await busy(queue);
      change(queue, '3');
      await first.fail(error);

      expect(first.result).toEqual({ state: 'failed', value: error });
      expect(started).toEqual(['1', '2', '3']);
    },
  );

  it('F14 T103-9 FR-045: срок отсчитывается у каждого ожидающего отдельно — отклонён только просроченный, его задача не вызвана, место получает следующий', async () => {
    const queue = createChangeQueue({ waitMs: WAIT_MS });
    const [first] = await busy(queue);
    const third = change(queue, '3');
    await vi.advanceTimersByTimeAsync(WAIT_MS / 2);
    const fourth = change(queue, '4');

    await vi.advanceTimersByTimeAsync(WAIT_MS / 2 - 1);
    expect(third.result.state).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);

    expectRefused(third, '3');
    expect(fourth.result.state).toBe('pending');
    await first.finish();
    expect(started).toEqual(['1', '2', '4']);
  });

  it('F14 T103-9 R-20: срок действует только в очереди — начатые задачи идут дольше него, в том числе после ожидания', async () => {
    const queue = createChangeQueue({ waitMs: WAIT_MS });
    const [first, second] = await busy(queue);
    const third = change(queue, '3');
    await vi.advanceTimersByTimeAsync(WAIT_MS / 2);
    await first.finish();

    await vi.advanceTimersByTimeAsync(WAIT_MS * 3);

    expect(second.result.state).toBe('pending');
    expect(third.result.state).toBe('pending');
    await second.finish();
    await third.finish();
    expect(second.result.state).toBe('done');
    expect(third.result.state).toBe('done');
  });

  it('F14 T103-9 R-20: после истечения срока одновременно идут по-прежнему не больше двух', async () => {
    const queue = createChangeQueue({ waitMs: WAIT_MS });
    const [first] = await busy(queue);
    change(queue, '3');
    await vi.advanceTimersByTimeAsync(WAIT_MS);

    change(queue, '4');
    change(queue, '5');
    await settle();
    expect(started).toEqual(['1', '2']);

    await first.finish();
    expect(started).toEqual(['1', '2', '4']);
  });

  it('F14 T103-9 R-20: close() отклоняет ожидающих всех пользователей сразу и все новые вызовы; начатые задачи завершаются', async () => {
    const queue = createChangeQueue({ waitMs: WAIT_MS });
    const [first, second] = await busy(queue);
    const waiting = [change(queue, '3'), change(queue, '4')];
    const others = [change(queue, 'Б1', OTHER), change(queue, 'Б2', OTHER)];
    waiting.push(change(queue, 'Б3', OTHER));
    await settle();

    queue.close();
    await settle();

    for (const [index, item] of waiting.entries()) expectRefused(item, ['3', '4', 'Б3'][index]!);
    const late = change(queue, 'поздняя');
    const newcomer = change(queue, 'В1', 'user-c');
    await settle();
    expectRefused(late, 'поздняя');
    expectRefused(newcomer, 'В1');

    // Повторная остановка начатым не мешает.
    queue.close();
    for (const item of [first, second, ...others]) {
      expect(item.result.state).toBe('pending');
      await item.finish();
      expect(item.result.state).toBe('done');
    }
    expect(started).toEqual(['1', '2', 'Б1', 'Б2']);
  });

  it('F14 T103-9 R-20: таймер ожидающего снимается, когда он получает место; у задачи без ожидания таймера нет', async () => {
    const queue = createChangeQueue({ waitMs: WAIT_MS });
    const [first] = await busy(queue);
    expect(vi.getTimerCount()).toBe(0);
    change(queue, '3');
    await settle();
    expect(vi.getTimerCount()).toBe(1);

    await first.finish();

    expect(vi.getTimerCount()).toBe(0);
  });

  it('F14 T103-9 R-20: после окончания всех задач — успех, ошибка, истечение, остановка — записей о пользователе и таймеров нет', async () => {
    const set = vi.spyOn(Map.prototype, 'set');
    const queue = createChangeQueue({ waitMs: WAIT_MS });
    // Таблицы, в которые очередь записала пользователя.
    const tables = () => [
      ...new Set(
        set.mock.contexts.filter(
          (_table, call) => set.mock.calls[call]?.[0] === USER,
        ) as unknown as Map<unknown, unknown>[],
      ),
    ];
    const records = () => tables().filter((table) => table.has(USER)).length;

    const [first, second] = await busy(queue);
    const third = change(queue, '3');
    change(queue, '4');
    await settle();
    expect(records(), 'запись о пользователе, пока задачи идут').toBe(1);
    await first.finish();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(records()).toBe(1);
    await second.fail(new Error('сбой задачи'));
    await third.finish();
    expect(records(), 'после успеха, истечения и ошибки').toBe(0);
    expect(vi.getTimerCount()).toBe(0);

    const last = [change(queue, '5'), change(queue, '6'), change(queue, '7')];
    await settle();
    queue.close();
    await settle();
    expect(vi.getTimerCount(), 'таймер ожидающего снят остановкой').toBe(0);
    for (const item of last) await item.finish();
    change(queue, '8');
    await settle();
    expect(records(), 'после остановки').toBe(0);
  });

  it('F14 T103-9 C14: текст ошибок истечения и остановки не содержит пользователя', async () => {
    const queue = createChangeQueue({ waitMs: WAIT_MS });
    await busy(queue);
    const expired = change(queue, '3');
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    const closed = change(queue, '4');
    queue.close();
    await settle();

    for (const { result } of [expired, closed]) {
      expect(result.value).toBeInstanceOf(Error);
      const { message, name } = result.value as Error;
      expect(message).not.toBe('');
      expect(`${name} ${message}`).not.toContain(USER);
      // Своих полей с пользователем тоже нет.
      expect(JSON.stringify(result.value)).not.toContain(USER);
    }
  });

  it('F14 T103-9 FR-045: по умолчанию — две задачи и 10 с ожидания', async () => {
    expect(CHANGES_PER_USER).toBe(2);
    expect(CHANGE_QUEUE_WAIT_MS).toBe(10_000);
    // Так очередь создаёт `buildApp` без `feedLimits`.
    const queue = createChangeQueue({ waitMs: undefined });
    await busy(queue);
    const third = change(queue, '3');

    await vi.advanceTimersByTimeAsync(9_999);
    expect(third.result.state).toBe('pending');
    await vi.advanceTimersByTimeAsync(1);

    expectRefused(third, '3');
  });
});
