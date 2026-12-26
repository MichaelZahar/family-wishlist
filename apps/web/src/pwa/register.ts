// Регистрация service worker (F11, specs/013-pwa/spec.md, FR-005; ADR-015). В dev его нет. Сбой —
// например, запрет хранения в приватном окне — не ошибка: нет только страницы «Нет подключения».
export function registerServiceWorker(isProduction: boolean = import.meta.env.PROD): void {
  if (!isProduction || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('/sw.js').catch(() => undefined);
}
