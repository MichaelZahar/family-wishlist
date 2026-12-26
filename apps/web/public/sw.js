// Service worker (ADR-015, specs/013-pwa/plan.md): хранит только страницу «Нет подключения».
// Хранить ответы API, страницы приложения и картинки ЗАПРЕЩЕНО (R-PWA-05).
// Файл нельзя удалить: отказ от service worker — версия, которая снимает регистрацию (ADR-015).

const OFFLINE_PAGE = '/offline.html';
const OFFLINE_FILES = [OFFLINE_PAGE, '/offline.css', '/offline.js'];
// Хеш содержимого файлов; сверяет `src/pwa/public-files.test.ts`.
const CACHE = 'offline-911c8cffc34b';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) =>
        cache.addAll(OFFLINE_FILES.map((url) => new Request(url, { cache: 'reload' }))),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name)));
      await self.registration.navigationPreload?.enable();
      await self.clients.claim();
    })(),
  );
});

async function fromCache(path) {
  const cache = await caches.open(CACHE);
  return (await cache.match(path)) ?? Response.error();
}

async function openPage(event) {
  try {
    return (await event.preloadResponse) ?? (await fetch(event.request));
  } catch {
    return fromCache(OFFLINE_PAGE);
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    if (!url.pathname.startsWith('/api/')) event.respondWith(openPage(event));
    return;
  }

  // Стиль и сценарий самой страницы «Нет подключения».
  if (OFFLINE_FILES.includes(url.pathname)) {
    event.respondWith(fetch(request).catch(() => fromCache(url.pathname)));
  }
});
