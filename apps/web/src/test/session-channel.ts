import { waitFor } from '@testing-library/react';
import { afterEach, expect } from 'vitest';

import { settle } from './reminders';

// F6 · сигнал смены сессии между вкладками (specs/010-reservations/research.md, R-13). Соседняя
// вкладка в тесте — другой экземпляр того же канала. Имя и сообщение — литералы контракта, не
// импорт из продукта: расхождение с R-13 роняет тест.

export const SESSION_CHANNEL = 'family-wishlist.session';
export const SESSION_CHANGED = 'changed';

export interface OtherTab {
  // Сообщения, полученные соседней вкладкой, по порядку.
  received: unknown[];
  // Соседняя вкладка сменила сессию.
  sendChanged: () => void;
}

const openChannels: BroadcastChannel[] = [];

afterEach(() => {
  for (const channel of openChannels.splice(0)) channel.close();
});

export function openOtherTab(): OtherTab {
  const channel = new BroadcastChannel(SESSION_CHANNEL);
  openChannels.push(channel);
  const received: unknown[] = [];
  channel.onmessage = (event: MessageEvent<unknown>) => {
    received.push(event.data);
  };
  return {
    received,
    sendChanged: () => {
      channel.postMessage(SESSION_CHANGED);
    },
  };
}

// Доставка асинхронная: отсутствие сигнала проверяется после паузы.
export async function expectNoSignal(tab: OtherTab): Promise<void> {
  await settle(50);
  expect(tab.received).toEqual([]);
}

// Ровно один сигнал; сообщение — константа, без данных пользователя (C14).
export async function expectOneSignal(tab: OtherTab): Promise<void> {
  await waitFor(() => {
    expect(tab.received).not.toEqual([]);
  });
  await settle(50);
  expect(tab.received).toEqual([SESSION_CHANGED]);
}
