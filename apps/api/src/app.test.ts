import type { AddressInfo } from 'node:net';
import { connect } from 'node:net';

import { APP_INFO } from '@family-wishlist/shared';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { wish } from './db/schema/index.js';
import { createTestApp, type TestApp } from './test/app.js';
import { createFamily, resetDb, sessionCookie } from './test/factories.js';

describe('buildApp', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('отвечает 404 на неизвестный путь', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/unknown' });

    expect(response.statusCode).toBe(404);
  });

  it('видит пакет shared', () => {
    expect(APP_INFO.name).toBe('Family Wishlist');
  });
});

// F9 T009: приём запроса ограничен 30 с (specs/011-gift-history/research.md, R-6; находка S-2;
// contracts/api.md, «Общие правила»): хук `onRequest` идёт до приёма тела, и придержанное тело
// отложило бы изменение на дни после проверки архива.
describe('F9 T009 requestTimeout (S-2, FR-015)', () => {
  // Во столько раз тест ускоряет предел продукта: ждать настоящие 30–60 с незачем.
  const SPEEDUP = 20;
  const CHECK_INTERVAL_MS = 50;
  // 30 с приёма / SPEEDUP = 1,5 с; 60 с `headersTimeout` по умолчанию — 3 с, это уже опоздание.
  const CLOSE_LIMIT_MS = 2_500;
  let ctx: TestApp | undefined;

  afterEach(async () => {
    if (!ctx) return;
    await resetDb(ctx.db);
    await ctx.close();
    ctx = undefined;
  });

  it('F9 T009 R-6, S-2: app.server.requestTimeout — 30 000 мс', async () => {
    ctx = await createTestApp();

    expect(ctx.app.server.requestTimeout).toBe(30_000);
  });

  it('F9 T009 R-6, S-2: незавершённое тело на сокете обрывается — 408 без конверта, желания нет', async () => {
    ctx = await createTestApp();
    const { admin } = await createFamily(ctx);
    const cookie = await sessionCookie(ctx, admin);
    // Пределы берутся из продукта: 0 — «без предела» — остаётся нулём, и тест падает. Node.js
    // обрывает тело по большему из `requestTimeout` и `headersTimeout`, поэтому ускоряются оба.
    // Период проверки Node.js читает при `listen`.
    const server = ctx.app.server as typeof ctx.app.server & {
      connectionsCheckingInterval: number;
    };
    server.requestTimeout /= SPEEDUP;
    server.headersTimeout /= SPEEDUP;
    server.connectionsCheckingInterval = CHECK_INTERVAL_MS;
    await ctx.app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = server.address() as AddressInfo;

    const received = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1');
      let data = '';
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`Сокет не закрыт за ${String(CLOSE_LIMIT_MS)} мс`));
      }, CLOSE_LIMIT_MS);
      socket.setEncoding('utf8');
      socket.on('data', (chunk) => {
        data += String(chunk);
      });
      // Сброс соединения после ответа допустим.
      socket.on('error', () => undefined);
      socket.on('close', () => {
        clearTimeout(timer);
        resolve(data);
      });
      // Заголовки приняты целиком, от тела — только начало.
      socket.write(
        [
          'POST /api/wishes HTTP/1.1',
          `Host: 127.0.0.1:${String(port)}`,
          `Origin: ${ctx!.config.appUrl}`,
          `Cookie: ${cookie}`,
          'Content-Type: application/json',
          'Content-Length: 1000',
          '',
          '{"title": "Придержанное',
        ].join('\r\n'),
      );
    });

    expect(received).toMatch(/^HTTP\/1\.1 408 /);
    expect(received).not.toContain('"code"');
    expect(await ctx.db.select().from(wish)).toEqual([]);
  });
});
