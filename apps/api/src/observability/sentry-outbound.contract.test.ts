import { execFile } from 'node:child_process';
import diagnosticsChannel from 'node:diagnostics_channel';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';

import * as Sentry from '@sentry/node';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { buildSentryOptions } from './sentry-options.js';

// F3 T002, часть (5): контрактный тест `@sentry/node` 11.19.0 (конституция III, P-1;
// specs/004-link-parsing/research.md, R-20, R-23; находка M-1). С опциями R-20 исходящий запрос
// не получает заголовков трассировки и не попадает в breadcrumbs.
//
// Отдельный файл: `Sentry.init` глобален для процесса, а Vitest запускает каждый файл в своём
// процессе — другие тесты эта инициализация не затрагивает. Сети нет: DSN фиктивный, транспорт
// ничего не отправляет, сервер страниц — на 127.0.0.1 внутри теста.
//
// T028 L-6: `Sentry.init` получает опции рабочего кода — `buildSentryOptions` из
// `sentry-options.ts`; тест подменяет только транспорт (без сети) и добавляет сбор breadcrumbs
// поверх. Опции R-20, заданные вручную в тесте, не доказывали бы, что их задаёт рабочий код.

const FAKE_DSN = 'https://fakepublickey0000@o0.ingest.example.test/1';
const TRACE_HEADERS = ['sentry-trace', 'baggage', 'traceparent'] as const;
const API_DIR = fileURLToPath(new URL('../..', import.meta.url));

type PageServer = {
  origin: string;
  received: http.IncomingHttpHeaders[];
  close: () => Promise<void>;
};

async function startPageServer(): Promise<PageServer> {
  const received: http.IncomingHttpHeaders[] = [];
  const server = http.createServer((request, response) => {
    received.push(request.headers);
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end('<!doctype html><title>page</title>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  return {
    origin: `http://127.0.0.1:${port}`,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

// Канал, через который `httpIntegration` @sentry/node 11.x инструментирует исходящие запросы
// `node:http` в Node ≥ 24.
const HTTP_CLIENT_CHANNEL = 'http.client.request.created';

// Исходящий запрос тем же способом, что `safe-fetch` (R-8): `node:http`, собственный агент.
async function get(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { agent: new http.Agent({ keepAlive: false }) }, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode ?? 0));
    });
    request.on('error', reject);
  });
}

// Breadcrumbs обрабатываются синхронно, но обработчик ответа Sentry может сработать на тике
// позже `end` — короткая пауза перед проверкой.
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe('F3 T002 (5) M-1, R-20: @sentry/node с опциями R-20 не трогает исходящие запросы', () => {
  const breadcrumbs: Sentry.Breadcrumb[] = [];
  let subscribedBeforeInit = true;
  let pages: PageServer;

  beforeAll(async () => {
    const options = buildSentryOptions({ SENTRY_DSN: FAKE_DSN, NODE_ENV: 'test' });
    if (options === undefined)
      throw new Error('buildSentryOptions вернул undefined при SENTRY_DSN');
    const { beforeBreadcrumb } = options;

    subscribedBeforeInit = diagnosticsChannel.hasSubscribers(HTTP_CLIENT_CHANNEL);
    Sentry.init({
      ...options,
      // Транспорт без сети: события никуда не уходят.
      transport: () => ({ send: () => Promise.resolve({}), flush: () => Promise.resolve(true) }),
      // Сбор breadcrumbs поверх опций рабочего кода; его `beforeBreadcrumb`, если задан, действует.
      beforeBreadcrumb: (breadcrumb, hint) => {
        breadcrumbs.push(breadcrumb);
        return beforeBreadcrumb ? beforeBreadcrumb(breadcrumb, hint) : breadcrumb;
      },
    });
    pages = await startPageServer();
  });

  afterAll(async () => {
    await pages.close();
    await Sentry.close();
  });

  it('F3 T002 (5) M-1, T028 L-6: с опциями buildSentryOptions сервер страниц не получает sentry-trace, baggage, traceparent; breadcrumb исходящего запроса нет', async () => {
    await expect(get(`${pages.origin}/item/1?ref=t002`)).resolves.toBe(200);
    await settle();

    // Инструментирование `node:http` активно в этом процессе: `Sentry.init` подписался на канал
    // исходящих запросов. Без этого отсутствие заголовков ничего бы не доказывало.
    expect(subscribedBeforeInit).toBe(false);
    expect(diagnosticsChannel.hasSubscribers(HTTP_CLIENT_CHANNEL)).toBe(true);

    expect(pages.received).toHaveLength(1);
    for (const header of TRACE_HEADERS) {
      expect(pages.received[0]).not.toHaveProperty(header);
    }
    expect(breadcrumbs.filter((breadcrumb) => breadcrumb.category === 'http')).toEqual([]);
  });

  it('F3 T002 (5) M-1, контроль: без опций R-20 Sentry добавляет sentry-trace и baggage и пишет breadcrumb с адресом', async () => {
    // Опции по умолчанию — в отдельном процессе: второй `Sentry.init` в этом процессе
    // смешал бы конфигурации.
    const script = `
      import http from 'node:http';
      import * as Sentry from '@sentry/node';
      const breadcrumbs = [];
      Sentry.init({
        dsn: ${JSON.stringify(FAKE_DSN)},
        transport: () => ({ send: () => Promise.resolve({}), flush: () => Promise.resolve(true) }),
        tracesSampleRate: 0,
        beforeBreadcrumb: (b) => { breadcrumbs.push({ category: b.category, url: b.data?.url }); return b; },
      });
      const received = [];
      const server = http.createServer((q, s) => { received.push(Object.keys(q.headers)); s.end('ok'); });
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      const url = 'http://127.0.0.1:' + server.address().port + '/item/1';
      await new Promise((r) => http.get(url, { agent: new http.Agent({ keepAlive: false }) }, (res) => { res.resume(); res.on('end', r); }));
      await new Promise((r) => setTimeout(r, 50));
      server.close();
      await Sentry.close();
      console.log(JSON.stringify({ received, breadcrumbs }));
    `;
    const output = await new Promise<string>((resolve, reject) => {
      execFile(
        process.execPath,
        ['--input-type=module', '-e', script],
        { cwd: API_DIR, timeout: 20_000 },
        (error, stdout, stderr) =>
          error
            ? reject(
                new Error(`дочерний процесс завершился с ошибкой: ${stderr}`, { cause: error }),
              )
            : resolve(stdout),
      );
    });
    const { received, breadcrumbs: childBreadcrumbs } = JSON.parse(output.trim()) as {
      received: string[][];
      breadcrumbs: { category?: string; url?: string }[];
    };

    expect(received).toHaveLength(1);
    expect(received[0]).toEqual(expect.arrayContaining(['sentry-trace', 'baggage']));
    expect(childBreadcrumbs).toContainEqual({
      category: 'http',
      url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/item\/1$/) as unknown,
    });
  });
});
