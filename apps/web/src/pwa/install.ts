import { useSyncExternalStore } from 'react';

// Установка приложения (F11, specs/013-pwa/plan.md, R-7; R-PWA-02).

// Событие Chrome, Edge и Samsung Internet; в стандарте и типах DOM его нет.
interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
}

// `prompt` — окно браузера по кнопке; `ios`, `manual` — инструкция; `installed` — блока нет.
export type InstallWay = 'installed' | 'prompt' | 'ios' | 'manual';

let promptEvent: InstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

// Вызывается до рендера: событие приходит один раз. `preventDefault` убирает предложение
// браузера: установку предлагает только кнопка в настройках (✅ Q-123).
export function listenForInstallPrompt(): void {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    promptEvent = event as InstallPromptEvent;
    installed = false;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    promptEvent = null;
    installed = true;
    notify();
  });
}

function isStandalone(): boolean {
  // Safari на iOS до поддержки `display-mode` сообщает об этом свойством `navigator.standalone`.
  if ('standalone' in navigator && navigator.standalone === true) return true;
  // В jsdom функции нет.
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches
  );
}

// iPad представляется как Mac; отличие — сенсорный экран.
function isIos(): boolean {
  return (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.userAgent.includes('Macintosh') && navigator.maxTouchPoints > 1)
  );
}

function currentWay(): InstallWay {
  if (installed || isStandalone()) return 'installed';
  if (promptEvent) return 'prompt';
  return isIos() ? 'ios' : 'manual';
}

export function useInstallWay(): InstallWay {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, currentWay);
}

// Окно открывается по событию один раз: после ответа пользователя остаётся инструкция.
export async function openInstallPrompt(): Promise<void> {
  const event = promptEvent;
  if (!event) return;
  try {
    await event.prompt();
  } finally {
    if (promptEvent === event) promptEvent = null;
    notify();
  }
}
