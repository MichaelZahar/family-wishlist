import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp } from './test/app.js';
import { expectEnvelope, type TestResponse } from './test/http.js';

// D1 (фаза 3, деплой; ADR-002, «Последствия: деплой»): API отдаёт собранный web из каталога
// `Config.webDistDir` (env `WEB_DIST_DIR`). `GET`/`HEAD` вне `/api` — файл или `index.html`
// (SPA-fallback); `/api/*` без роута и прочие методы — `404 NOT_FOUND` в конверте.
// Кэш: `/assets/*` — immutable на год, `index.html` и fallback — `no-cache`; `no-store` (S-21) —
// на всех остальных ответах, в том числе на `404` в конверте вне `/api` (ревью фазы 3: S-1, R8).

const INDEX_HTML = '<!doctype html><html><head></head><body><div id="root"></div></body></html>';
const INDEX_MARKER = '<div id="root"></div>';
const ASSET_PATH = '/assets/app-abc123.js';
const ASSET_BODY = 'console.log("app-abc123");';
// F11: файлы `apps/web/public` в корне web (ADR-015).
const PWA_FILES = { 'sw.js': 'self.sw = 1;', 'manifest.webmanifest': '{}', 'icon.png': 'png' };
// Файл рядом с каталогом web: не должен отдаваться ни по какому пути.
const SECRET_MARKER = 'outside-web-dist-marker-0001';
const ASSETS_CACHE = 'public, max-age=31536000, immutable';

let root: string;
let distDir: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'fw-static-'));
  distDir = join(root, 'dist');
  await mkdir(join(distDir, 'assets'), { recursive: true });
  await writeFile(join(distDir, 'index.html'), INDEX_HTML);
  await writeFile(join(distDir, 'assets', 'app-abc123.js'), ASSET_BODY);
  for (const [name, body] of Object.entries(PWA_FILES)) await writeFile(join(distDir, name), body);
  await writeFile(join(root, 'secret.txt'), SECRET_MARKER);
  await writeFile(join(root, 'dist-secret.txt'), SECRET_MARKER);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

function expectIndexHtml(response: TestResponse) {
  expect(response.statusCode).toBe(200);
  expect(response.headers['content-type']).toMatch(/^text\/html/);
  expect(response.body).toContain(INDEX_MARKER);
  expect(response.headers['cache-control']).toBe('no-cache');
}

describe('D1 статика web из API (WEB_DIST_DIR задана)', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp({}, { config: { webDistDir: distDir } });
  });

  afterAll(async () => {
    await ctx.close();
  });

  function request(method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'DELETE', url: string) {
    return ctx.app.inject({ method, url, headers: { origin: ctx.config.appUrl } });
  }

  async function expectAssetServed() {
    const response = await request('GET', ASSET_PATH);
    expect(response.statusCode, 'статика включена').toBe(200);
  }

  it('D1: файл из /assets отдаётся с содержимым и типом JavaScript', async () => {
    const response = await request('GET', ASSET_PATH);

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/javascript/);
    expect(response.body).toBe(ASSET_BODY);
  });

  it('D1: /assets/* → Cache-Control: public, max-age=31536000, immutable (не no-store)', async () => {
    const response = await request('GET', ASSET_PATH);

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe(ASSETS_CACHE);
  });

  // F11 FR-006, ADR-015: новая версия `sw.js` должна дойти до устройства сразу. CSP `default-src
  // 'self'` и `script-src 'self'` разрешают манифест и service worker без новых директив.
  it.each([
    ['/sw.js', /javascript/],
    ['/icon.png', /^image\/png/],
    ['/manifest.webmanifest', /^application\/manifest\+json/],
  ])('F11 FR-006: %s → Cache-Control: no-cache и свой тип', async (url, type) => {
    const response = await request('GET', url);

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(type);
    expect(response.headers['cache-control']).toBe('no-cache');
    expect(response.headers['content-security-policy']).not.toMatch(/worker-src|manifest-src/);
  });

  it.each(['/', '/index.html'])('D1: GET %s → index.html, Cache-Control: no-cache', async (url) => {
    expectIndexHtml(await request('GET', url));
  });

  it.each(['/invitations', '/invite', '/settings', '/reset-password', '/some/deep/path'])(
    'D1: SPA-fallback GET %s → 200 index.html, Cache-Control: no-cache',
    async (url) => {
      expectIndexHtml(await request('GET', url));
    },
  );

  // F5 T044 (R-14, S-6; FR-028, AC-15): гостевая страница `/s` — `index.html` с заголовками
  // защиты токена; путь сравнивается раскодированным и с учётом регистра; прочие пути SPA — как
  // ADR-002. Проверка `/s` и негативных путей — в одном тесте: до T048 он падает на `/s`.
  it('F5 T044 R-14, S-6, FR-028: /s, /s/x, /%73 → index.html, Cache-Control: no-store, X-Robots-Tag: noindex, Referrer-Policy: no-referrer; /S, /sx, /shared и прочие пути SPA — no-cache без X-Robots-Tag', async () => {
    for (const url of ['/s', '/s/x', '/%73', '/s?x=1']) {
      const response = await request('GET', url);

      expect(response.statusCode, url).toBe(200);
      expect(response.headers['content-type'], url).toMatch(/^text\/html/);
      expect(response.body, url).toContain(INDEX_MARKER);
      expect(response.headers['cache-control'], url).toBe('no-store');
      expect(response.headers['x-robots-tag'], url).toBe('noindex');
      expect(response.headers['referrer-policy'], url).toBe('no-referrer');
    }

    for (const url of ['/S', '/S/x', '/sx', '/shared', '/shared/x', '/', '/invite', '/wishlists']) {
      const response = await request('GET', url);

      expectIndexHtml(response);
      expect(response.headers['x-robots-tag'], url).toBeUndefined();
    }
  });

  it('D1: SPA-fallback с query → index.html', async () => {
    expectIndexHtml(await request('GET', '/invite?x=1'));
  });

  it('D1: HEAD / → 200 text/html без тела', async () => {
    const response = await request('HEAD', '/');

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/^text\/html/);
    expect(response.body).toBe('');
  });

  it.each(['/api/unknown', '/api/', '/api/assets/app-abc123.js', '/api/invitations/x/y/z'])(
    'D1: GET %s без роута → 404 NOT_FOUND в конверте, не index.html; Cache-Control: no-store',
    async (url) => {
      await expectAssetServed();
      const response = await request('GET', url);

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(response.headers['content-type']).toMatch(/^application\/json/);
      expect(response.body).not.toContain(INDEX_MARKER);
      expect(response.headers['cache-control']).toBe('no-store');
    },
  );

  it.each([
    ['POST', '/something'],
    ['POST', '/'],
    ['PUT', '/invitations'],
    ['DELETE', ASSET_PATH],
  ] as const)('D1: %s %s вне /api → 404 NOT_FOUND в конверте', async (method, url) => {
    await expectAssetServed();
    const response = await request(method, url);

    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.body).not.toContain(INDEX_MARKER);
  });

  // S-1: `no-store` — по умолчанию на всех ответах, кроме файлов статики и index.html.
  it.each([
    ['POST', '/x'],
    ['POST', '/'],
    ['PUT', '/invitations'],
    ['DELETE', ASSET_PATH],
  ] as const)(
    'S-1: %s %s вне /api → 404 в конверте и Cache-Control: no-store',
    async (method, url) => {
      await expectAssetServed();
      const response = await request(method, url);

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(response.headers['cache-control']).toBe('no-store');
    },
  );

  // S-1: маршрутизатор раскодирует `%61` → `a`; путь — под `/api`, SPA-fallback не применяется.
  it.each(['/%61pi/unknown', '/%61pi/', '/%61%70%69/unknown'])(
    'S-1: GET %s → 404 NOT_FOUND в конверте, не index.html; Cache-Control: no-store',
    async (url) => {
      await expectAssetServed();
      const response = await request('GET', url);

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(response.headers['content-type']).toMatch(/^application\/json/);
      expect(response.body).not.toContain(INDEX_MARKER);
      expect(response.headers['cache-control']).toBe('no-store');
    },
  );

  it('S-1, S-21: GET /%61pi/health при включённой статике → 200 и Cache-Control: no-store', async () => {
    await expectAssetServed();
    const response = await request('GET', '/%61pi/health');

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
  });

  // R8: старый бандл после деплоя ссылается на удалённые файлы с хешем. index.html вместо
  // JavaScript браузер не исполнит, а `no-cache` закрепил бы ошибку; ответ — `404` в конверте.
  it.each([
    '/assets/old-hash.js',
    '/assets/old-hash.css',
    '/assets/nested/old-hash.js',
    '/%61ssets/old-hash.js',
  ])(
    'R8: GET %s (файла нет) → 404 NOT_FOUND в конверте, не SPA-fallback; Cache-Control: no-store',
    async (url) => {
      await expectAssetServed();
      const response = await request('GET', url);

      expectEnvelope(response, 404, 'NOT_FOUND');
      expect(response.body).not.toContain(INDEX_MARKER);
      expect(response.headers['cache-control']).toBe('no-store');
    },
  );

  it('R8: HEAD /assets/old-hash.js (файла нет) → 404, Cache-Control: no-store', async () => {
    await expectAssetServed();
    const response = await request('HEAD', '/assets/old-hash.js');

    expect(response.statusCode).toBe(404);
    expect(response.headers['cache-control']).toBe('no-store');
  });

  // R8: каталог `assets` без имени файла — тоже не SPA-fallback.
  it('R8: GET /assets/ → 404 NOT_FOUND в конверте, Cache-Control: no-store', async () => {
    await expectAssetServed();
    const response = await request('GET', '/assets/');

    expectEnvelope(response, 404, 'NOT_FOUND');
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('D1, S-21: /api/health при включённой статике → Cache-Control: no-store', async () => {
    await expectAssetServed();
    const response = await request('GET', '/api/health');

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('D1, S-21: ошибка маршрутизатора (параметр пути 300 символов) → no-store, конверт', async () => {
    await expectAssetServed();
    const response = await request('DELETE', `/api/invitations/${'a'.repeat(300)}`);

    expectEnvelope(response, 400, 'VALIDATION_ERROR');
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it.each([
    '/../secret.txt',
    '/assets/../../secret.txt',
    '/%2e%2e/secret.txt',
    '/%2E%2E/secret.txt',
    '/..%2fsecret.txt',
    '/..%2Fsecret.txt',
    '/assets/..%2f..%2fsecret.txt',
    '/assets/%2e%2e%2f%2e%2e%2fsecret.txt',
    '/..%5csecret.txt',
    '/%2e%2e%5csecret.txt',
    '/../dist-secret.txt',
    '/%2e%2e/dist-secret.txt',
  ])('D1: обход каталога %s не отдаёт файл вне WEB_DIST_DIR', async (url) => {
    await expectAssetServed();
    const response = await request('GET', url);

    expect(response.body).not.toContain(SECRET_MARKER);
    // Допустимо: index.html (fallback) либо отказ в конверте.
    if (response.statusCode === 200) {
      expect(response.body).toContain(INDEX_MARKER);
    } else {
      expect(response.statusCode).toBeGreaterThanOrEqual(400);
      expect(response.statusCode).toBeLessThan(500);
      expect(Object.keys(response.json<object>())).toEqual(['error']);
    }
  });
});

// Регрессия (поведение до D1): без WEB_DIST_DIR пути вне /api по-прежнему 404 в конверте.
describe('D1 статика выключена (WEB_DIST_DIR не задана)', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  it.each(['/', '/index.html', ASSET_PATH, '/invitations'])(
    'D1: GET %s → 404 NOT_FOUND в конверте',
    async (url) => {
      expect(ctx.config.webDistDir).toBeUndefined();
      expectEnvelope(await ctx.app.inject({ method: 'GET', url }), 404, 'NOT_FOUND');
    },
  );
});
