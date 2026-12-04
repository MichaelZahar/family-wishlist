import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { Config } from './config.js';
import { createTestApp, type TestApp } from './test/app.js';
import type { TestResponse } from './test/http.js';

// D2 (фаза 3, деплой; N-SEC-12): заголовки безопасности на всех ответах — JSON `/api`, статика
// web, SPA-fallback, ошибки обработчика и маршрутизатора. CSP — строго по списку D2.

// DSN — фиктивный (C14): публичный ключ и хост не настоящие.
const SENTRY_WEB_DSN = 'https://fakepublickey0000@o0.ingest.example.test/1';
const SENTRY_WEB_ORIGIN = 'https://o0.ingest.example.test';
const SENTRY_PUBLIC_KEY = 'fakepublickey0000';
const HSTS = 'max-age=31536000; includeSubDomains';

const EXPECTED_CSP: Record<string, string[]> = {
  'default-src': ["'self'"],
  'script-src': ["'self'"],
  'style-src': ["'self'"],
  'img-src': ["'self'", 'data:'],
  'font-src': ["'self'"],
  'connect-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
  'frame-ancestors': ["'none'"],
};

let root: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'fw-headers-'));
  await mkdir(join(root, 'assets'), { recursive: true });
  await writeFile(join(root, 'index.html'), '<!doctype html><div id="root"></div>');
  await writeFile(join(root, 'assets', 'app-abc123.js'), 'console.log(1);');
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

// Директива → значения; повтор директивы — ошибка разбора.
function parseCsp(response: TestResponse): Record<string, string[]> {
  const header = response.headers['content-security-policy'];
  expect(typeof header, 'заголовок Content-Security-Policy').toBe('string');

  const directives: Record<string, string[]> = {};
  for (const part of String(header).split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (!name) continue;
    expect(directives[name], `директива ${name} повторяется`).toBeUndefined();
    directives[name] = values;
  }
  return directives;
}

type Case = { title: string; method: 'GET' | 'HEAD' | 'DELETE'; url: string };

const CASES: Case[] = [
  { title: 'JSON /api/health', method: 'GET', url: '/api/health' },
  { title: '401 /api/me', method: 'GET', url: '/api/me' },
  { title: '404 /api/unknown', method: 'GET', url: '/api/unknown' },
  {
    title: 'ошибка маршрутизатора',
    method: 'DELETE',
    url: `/api/invitations/${'a'.repeat(300)}`,
  },
  { title: 'статика /assets', method: 'GET', url: '/assets/app-abc123.js' },
  { title: 'index.html', method: 'GET', url: '/' },
  { title: 'SPA-fallback', method: 'GET', url: '/invitations' },
  { title: 'HEAD /', method: 'HEAD', url: '/' },
];

async function withApp(config: Partial<Config>, run: (ctx: TestApp) => Promise<void>) {
  const ctx = await createTestApp({}, { config: { webDistDir: root, ...config } });
  try {
    await run(ctx);
  } finally {
    await ctx.close();
  }
}

function send(ctx: TestApp, { method, url }: Case) {
  return ctx.app.inject({ method, url, headers: { origin: ctx.config.appUrl } });
}

describe('D2 Content-Security-Policy', () => {
  it.each(CASES)('D2: $title — CSP строго по D2, connect-src только self без DSN', async (item) => {
    await withApp({ sentryWebDsn: undefined }, async (ctx) => {
      const csp = parseCsp(await send(ctx, item));

      expect(csp).toEqual(EXPECTED_CSP);
    });
  });

  it('D2: в CSP нет unsafe-inline и unsafe-eval', async () => {
    await withApp({ sentryWebDsn: SENTRY_WEB_DSN }, async (ctx) => {
      const header = String((await send(ctx, CASES[0]!)).headers['content-security-policy']);

      expect(header).not.toBe('undefined');
      expect(header).not.toMatch(/unsafe-inline/);
      expect(header).not.toMatch(/unsafe-eval/);
    });
  });

  it.each(CASES)(
    'D2: $title — с SENTRY_WEB_DSN connect-src = self + origin Sentry, без ключа DSN',
    async (item) => {
      await withApp({ sentryWebDsn: SENTRY_WEB_DSN }, async (ctx) => {
        const response = await send(ctx, item);
        const csp = parseCsp(response);

        expect(csp).toEqual({ ...EXPECTED_CSP, 'connect-src': ["'self'", SENTRY_WEB_ORIGIN] });
        expect(String(response.headers['content-security-policy'])).not.toContain(
          SENTRY_PUBLIC_KEY,
        );
      });
    },
  );
});

describe('D2 Strict-Transport-Security', () => {
  it.each(CASES)('D2: $title — в production HSTS без preload', async (item) => {
    await withApp({ isProduction: true }, async (ctx) => {
      expect((await send(ctx, item)).headers['strict-transport-security']).toBe(HSTS);
    });
  });

  it.each(CASES)('D2: $title — вне production HSTS нет, CSP есть', async (item) => {
    await withApp({ isProduction: false }, async (ctx) => {
      const response = await send(ctx, item);

      expect(response.headers['content-security-policy']).toBeDefined();
      expect(response.headers['strict-transport-security']).toBeUndefined();
    });
  });
});

describe('D2 прочие заголовки', () => {
  it.each(CASES)(
    'D2, ADR-005: $title — Referrer-Policy: no-referrer, nosniff, без COEP',
    async (item) => {
      await withApp({}, async (ctx) => {
        const response = await send(ctx, item);

        expect(response.headers['referrer-policy']).toBe('no-referrer');
        expect(response.headers['x-content-type-options']).toBe('nosniff');
        expect(response.headers['cross-origin-embedder-policy']).toBeUndefined();
      });
    },
  );
});
