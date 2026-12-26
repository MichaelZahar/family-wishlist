// Service worker (ADR-015, specs/013-pwa/plan.md): хранит только страницу «Нет подключения».
// Хранить ответы API, страницы приложения и картинки ЗАПРЕЩЕНО (R-PWA-05).
// Файл нельзя удалить: отказ от service worker — версия, которая снимает регистрацию (ADR-015).

const OFFLINE_PAGE = '/offline.html';
const OFFLINE_FILES = [OFFLINE_PAGE, '/offline.css', '/offline.js'];
// Хеш содержимого файлов; сверяет `src/pwa/public-files.test.ts`.
const CACHE = 'offline-bfd5a5ad1b49';

// Без cookie: ответ с новой cookie сессии в хранилище не попадает. Во время деплоя прежний сервер
// вместо нового файла отвечает `index.html` с кодом 200 — установка отменяется до следующего раза.
async function download(url) {
  const response = await fetch(url, { cache: 'reload', credentials: 'omit' });
  const isHtml = (response.headers.get('content-type') ?? '').startsWith('text/html');
  if (!response.ok || isHtml !== (url === OFFLINE_PAGE)) throw new Error(`Нет файла ${url}`);
  return response;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const responses = await Promise.all(OFFLINE_FILES.map(download));
      const cache = await caches.open(CACHE);
      await Promise.all(responses.map((response, i) => cache.put(OFFLINE_FILES[i], response)));
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name)));
      await self.clients.claim();
    })(),
  );
});

async function fromCache(path) {
  const cache = await caches.open(CACHE);
  return (await cache.match(path)) ?? Response.error();
}

// `navigationPreload` включать ЗАПРЕЩЕНО (ADR-015): браузер отправил бы переход на /api/ дважды,
// а код возврата входа через Google одноразовый.
async function openPage(request) {
  try {
    return await fetch(request);
  } catch {
    return fromCache(OFFLINE_PAGE);
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    if (!url.pathname.startsWith('/api/')) event.respondWith(openPage(request));
    return;
  }

  // Стиль и сценарий самой страницы «Нет подключения».
  if (OFFLINE_FILES.includes(url.pathname)) {
    event.respondWith(fetch(request).catch(() => fromCache(url.pathname)));
  }
});
