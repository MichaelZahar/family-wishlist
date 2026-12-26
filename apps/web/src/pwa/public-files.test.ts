import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

import { afterEach, describe, expect, it, vi } from 'vitest';

import en from '../i18n/locales/en.json';
import ru from '../i18n/locales/ru.json';

// F11 · файлы `apps/web/public` без сборки: манифест, `offline.*`, `sw.js`
// Типы — `tsconfig.node.json`: тест читает файлы.
// (specs/013-pwa/spec.md, FR-001, FR-003, FR-004, FR-007; ADR-015; R-PWA-05).

const WEB_ROOT = join(import.meta.dirname, '../..');

function publicFile(name: string): Buffer {
  return readFileSync(join(WEB_ROOT, 'public', name));
}

const OFFLINE_FILES = ['/offline.html', '/offline.css', '/offline.js'];
const ORIGIN = 'https://wishlist.example.test';

describe('F11 T001: манифест и значки', () => {
  it('FR-001: окно без панелей, начало и область — корень, значки 192, 512 и маскируемый', () => {
    const manifest = JSON.parse(publicFile('manifest.webmanifest').toString()) as {
      icons: { src: string; sizes: string; type: string; purpose?: string }[];
    };

    expect(manifest).toMatchObject({
      name: 'Family Wishlist',
      display: 'standalone',
      start_url: '/',
      scope: '/',
    });
    expect(manifest.icons.map(({ sizes, purpose }) => [sizes, purpose])).toEqual([
      ['192x192', undefined],
      ['512x512', undefined],
      ['512x512', 'maskable'],
    ]);
    for (const { src, sizes } of manifest.icons) {
      expect(pngSize(publicFile(src.slice(1))), src).toBe(sizes);
    }
  });

  it('FR-001: index.html ссылается на манифест и значок iOS 180 × 180', () => {
    const page = new DOMParser().parseFromString(
      readFileSync(join(WEB_ROOT, 'index.html'), 'utf8'),
      'text/html',
    );
    const href = (rel: string) => page.querySelector(`link[rel="${rel}"]`)?.getAttribute('href');

    expect(href('manifest')).toBe('/manifest.webmanifest');
    expect(href('apple-touch-icon')).toBe('/icons/apple-touch-icon.png');
    expect(pngSize(publicFile('icons/apple-touch-icon.png'))).toBe('180x180');
    expect(publicFile('icons/icon.svg').toString()).toContain('<svg');
  });

  // Ширина и высота — в заголовке IHDR.
  function pngSize(file: Buffer): string {
    expect(file.subarray(1, 4).toString()).toBe('PNG');
    return `${String(file.readUInt32BE(16))}x${String(file.readUInt32BE(20))}`;
  }
});

describe('F11 T002: страница «Нет подключения»', () => {
  it.each([
    ['ru', ru],
    ['en', en],
  ])('FR-007: тексты совпадают с локалью %s', (language, { offline }) => {
    const page = new DOMParser().parseFromString(
      publicFile('offline.html').toString(),
      'text/html',
    );
    const block = page.querySelector(`main[lang="${language}"]`);
    const texts = ['h1', 'p', 'button'].map((tag) => block?.querySelector(tag)?.textContent);

    expect(texts).toEqual([offline.title, offline.text, offline.retry]);
  });

  it('FR-006: встроенных сценариев и стилей нет — CSP их запрещает', () => {
    const page = new DOMParser().parseFromString(
      publicFile('offline.html').toString(),
      'text/html',
    );

    expect(page.querySelectorAll('style, [style], script:not([src])')).toHaveLength(0);
  });

  it('FR-004: имя хранилища в sw.js — хеш файлов offline.*', () => {
    const hash = createHash('sha256');
    for (const file of OFFLINE_FILES) hash.update(publicFile(file.slice(1)));
    const expected = `offline-${hash.digest('hex').slice(0, 12)}`;

    expect(publicFile('sw.js').toString()).toContain(`const CACHE = '${expected}';`);
  });
});

interface FakeEvent {
  request?: { url: string; method: string; mode: string };
  respondWith?: (response: Promise<unknown>) => void;
  waitUntil?: (work: Promise<unknown>) => void;
}

// Ответ сервера с файлом.
function file(path: string) {
  const type = path.endsWith('.html') ? 'text/html; charset=utf-8' : 'text/plain';
  return { path, ok: true, headers: new Headers({ 'content-type': type }) };
}

// `sw.js` в отдельном контексте с хранилищем в памяти.
function runWorker(existingCaches: string[] = []) {
  const stores = new Map(existingCaches.map((name) => [name, new Map<string, unknown>()]));
  const listeners = new Map<string, (event: FakeEvent) => void>();
  const network = vi.fn<(request: unknown, init?: unknown) => Promise<unknown>>((url) =>
    Promise.resolve(file(String(url))),
  );
  const enablePreload = vi.fn(() => Promise.resolve());
  const caches = {
    keys: () => Promise.resolve([...stores.keys()]),
    delete: (name: string) => Promise.resolve(stores.delete(name)),
    open: (name: string) => {
      const store = stores.get(name) ?? new Map<string, unknown>();
      stores.set(name, store);
      return Promise.resolve({
        match: (path: string) => Promise.resolve(store.get(path)),
        put: (path: string, response: unknown) => {
          store.set(path, response);
          return Promise.resolve();
        },
      });
    },
  };
  runInNewContext(publicFile('sw.js').toString(), {
    self: {
      addEventListener: (type: string, listener: (event: FakeEvent) => void) => {
        listeners.set(type, listener);
      },
      skipWaiting: () => Promise.resolve(),
      clients: { claim: () => Promise.resolve() },
      registration: { navigationPreload: { enable: enablePreload } },
      location: { origin: ORIGIN },
    },
    caches,
    fetch: network,
    URL,
    Response: { error: () => 'сбой сети' },
  });

  async function lifecycle(type: 'install' | 'activate') {
    let work: Promise<unknown> = Promise.resolve();
    listeners.get(type)?.({
      waitUntil: (value) => {
        work = value;
      },
    });
    await work;
  }

  // `undefined` — service worker запрос не обрабатывает, его выполняет браузер.
  function request(
    url: string,
    { mode = 'navigate', method = 'GET' } = {},
  ): Promise<unknown> | undefined {
    let response: Promise<unknown> | undefined;
    listeners.get('fetch')?.({
      request: { url: new URL(url, ORIGIN).href, method, mode },
      respondWith: (value) => {
        response = value;
      },
    });
    return response;
  }

  const stored = () => [...stores.values()].flatMap((store) => [...store.keys()]);
  return { lifecycle, request, network, stored, stores, enablePreload };
}

describe('F11 T002: service worker', () => {
  const PAGE_RESPONSE = { status: 200 };

  it('FR-003, FR-004: установка хранит только offline.*, активация удаляет прежние хранилища', async () => {
    const worker = runWorker(['offline-old']);
    await worker.lifecycle('install');
    await worker.lifecycle('activate');

    expect(worker.stores.size).toBe(1);
    expect(worker.stored()).toEqual(OFFLINE_FILES);
    expect(worker.enablePreload).not.toHaveBeenCalled(); // S-1: иначе переход на /api/ уходит дважды.
    for (const [, init] of worker.network.mock.calls) {
      expect(init).toEqual({ cache: 'reload', credentials: 'omit' });
    }
  });

  it('S-3: вместо файла пришёл index.html прежней версии — установка отменена, хранилище пусто', async () => {
    const worker = runWorker();
    worker.network.mockImplementation(() => Promise.resolve(file('/offline.html')));

    await expect(worker.lifecycle('install')).rejects.toThrow('Нет файла /offline.css');
    expect(worker.stored()).toEqual([]);
  });

  it('R-PWA-05, SC-001: со связью переход отвечает сеть, в хранилище ничего не добавлено', async () => {
    const worker = runWorker();
    await worker.lifecycle('install');
    worker.network.mockResolvedValue(PAGE_RESPONSE);

    expect(await worker.request('/shared/1')).toBe(PAGE_RESPONSE);
    expect(worker.stored()).toEqual(OFFLINE_FILES);
  });

  it('Edge Cases: ответ сервера с ошибкой показан как есть', async () => {
    const worker = runWorker();
    await worker.lifecycle('install');
    worker.network.mockResolvedValue({ status: 502 });

    expect(await worker.request('/')).toEqual({ status: 502 });
  });

  it('US2.1: без связи переход — страница «Нет подключения», её файлы — из хранилища', async () => {
    const worker = runWorker();
    await worker.lifecycle('install');
    worker.network.mockRejectedValue(new TypeError('Failed to fetch'));

    expect(await worker.request('/s')).toEqual(file('/offline.html'));
    expect(await worker.request('/offline.css', { mode: 'no-cors' })).toEqual(file('/offline.css'));
  });

  it.each([
    ['переход на /api/', '/api/auth/callback/x', { mode: 'navigate' }],
    ['запрос API', '/api/me', { mode: 'cors' }],
    ['файл сборки', '/assets/index-1.js', { mode: 'cors' }],
    ['картинка другого сайта', 'https://shop.example.test/1.png', { mode: 'no-cors' }],
    ['изменяющий запрос', '/api/wishes', { mode: 'cors', method: 'POST' }],
    ['отправка формы', '/wishes', { mode: 'navigate', method: 'POST' }],
  ])('FR-003: %s service worker не обрабатывает', (_name, url, options) => {
    const worker = runWorker();

    expect(worker.request(url, options)).toBeUndefined();
    expect(worker.network).not.toHaveBeenCalled();
  });
});

describe('F11 T002: сценарий страницы «Нет подключения»', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function runPage(language: string) {
    vi.useFakeTimers();
    const page = new DOMParser().parseFromString(
      publicFile('offline.html').toString(),
      'text/html',
    );
    const reload = vi.fn();
    const online: (() => void)[] = [];
    const health = vi.fn(() => Promise.reject<{ ok: boolean }>(new TypeError('Failed to fetch')));
    runInNewContext(publicFile('offline.js').toString(), {
      document: page,
      navigator: { language },
      window: {
        location: { reload },
        addEventListener: (_type: string, listener: () => void) => online.push(listener),
      },
      fetch: health,
      setTimeout,
    });
    return { page, reload, online, health };
  }

  it.each([
    ['ru-RU', 'ru'],
    ['en-GB', 'en'],
    ['el-GR', 'en'],
  ])('US2.1: язык браузера %s — блок %s', (browser, language) => {
    const { page } = runPage(browser);
    expect([...page.querySelectorAll('main')].map(({ lang }) => lang)).toEqual([language]);
    expect(page.documentElement.lang).toBe(language);
  });

  it('US2.2: «Повторить» и возврат связи перезагружают страницу', () => {
    const { page, reload, online } = runPage('ru');
    page.querySelector('button')?.click();
    expect(reload).toHaveBeenCalledTimes(1);
    for (const listener of online) listener();
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it('US2.2: события `online` не было — сервер ответил на проверку, страница открывается', async () => {
    const { reload, health } = runPage('ru');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(health).toHaveBeenCalledExactlyOnceWith('/api/health', { cache: 'no-store' });
    health.mockResolvedValueOnce({ ok: false });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reload).not.toHaveBeenCalled();
    health.mockResolvedValueOnce({ ok: true });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(health).toHaveBeenCalledTimes(3);
    expect(reload).toHaveBeenCalledOnce();
  });
});
