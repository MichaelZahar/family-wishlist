import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestApp, type TestApp, type TestAppOverrides } from './test/app.js';
import { resetDb } from './test/factories.js';
import { expectEnvelope } from './test/http.js';

// D4 (фаза 3, деплой; дополнение R-7, S-22): при `CLIENT_IP_HEADER=x-real-ip` адрес клиента для
// лимитов — значение `X-Real-IP`, если это корректный IPv4/IPv6; иначе — адрес соединения.
// Без `CLIENT_IP_HEADER` заголовок игнорируется. Проверка — на лимите E-10 (10 в час на адрес):
// попытки с неизвестным токеном дают 410 и расходуют счётчик (как в T049).

const ACCEPT_LIMIT = 10;
// Адрес соединения — прокси Railway: один на всех клиентов.
const PROXY_IP = '10.0.0.7';
const CLIENT_A = '203.0.113.10';
const CLIENT_B = '203.0.113.20';
const CLIENT_V6 = '2001:db8::10';
const UNKNOWN_TOKEN = 'unknown-client-ip-token-00000000000000000000';
// Фиктивный пароль только для тестов (C14).
const PASSWORD = 'client-ip-password-01';

let sequence = 0;

function acceptBody() {
  sequence += 1;
  return {
    token: `${UNKNOWN_TOKEN}-${sequence}`,
    email: `client-ip-${sequence}@example.test`,
    password: PASSWORD,
    displayName: 'Борис',
    language: 'en',
  };
}

describe('D4 адрес клиента для лимитов', () => {
  let ctx: TestApp | undefined;

  async function start(overrides: TestAppOverrides) {
    ctx = await createTestApp({}, overrides);
    await resetDb(ctx.db);
    return ctx;
  }

  beforeEach(() => {
    ctx = undefined;
  });

  afterEach(async () => {
    if (!ctx) return;
    await resetDb(ctx.db);
    await ctx.close();
  });

  function accept(app: TestApp, realIp: string | undefined, remoteAddress = PROXY_IP) {
    return app.app.inject({
      method: 'POST',
      url: '/api/invitations/accept',
      headers: {
        origin: app.config.appUrl,
        ...(realIp === undefined ? {} : { 'x-real-ip': realIp }),
      },
      remoteAddress,
      payload: acceptBody(),
    });
  }

  async function spend(app: TestApp, realIp: string | undefined, remoteAddress = PROXY_IP) {
    for (let attempt = 1; attempt <= ACCEPT_LIMIT; attempt += 1) {
      const response = await accept(app, realIp, remoteAddress);
      expect(response.statusCode, `попытка № ${attempt}`).toBe(410);
    }
  }

  it('D4: CLIENT_IP_HEADER=x-real-ip — 11-я попытка с одного X-Real-IP → 429, с другого X-Real-IP через то же соединение → не 429', async () => {
    const app = await start({ config: { clientIpHeader: 'x-real-ip' } });

    await spend(app, CLIENT_A);

    expectEnvelope(await accept(app, CLIENT_A), 429, 'RATE_LIMITED');
    expect((await accept(app, CLIENT_B)).statusCode).toBe(410);
    expect((await accept(app, CLIENT_V6)).statusCode).toBe(410);
    // Сам адрес соединения счётчик не израсходовал.
    expect((await accept(app, undefined)).statusCode).toBe(410);
  });

  it('D4: CLIENT_IP_HEADER=x-real-ip — IPv6 в X-Real-IP считается отдельным клиентом', async () => {
    const app = await start({ config: { clientIpHeader: 'x-real-ip' } });

    await spend(app, CLIENT_V6);

    expectEnvelope(await accept(app, CLIENT_V6), 429, 'RATE_LIMITED');
    expect((await accept(app, CLIENT_A)).statusCode).toBe(410);
  });

  it('D4: CLIENT_IP_HEADER=x-real-ip — некорректный X-Real-IP (нет, пусто, мусор, список) считается по адресу соединения', async () => {
    const app = await start({ config: { clientIpHeader: 'x-real-ip' } });
    const invalid = [
      undefined,
      '',
      'abc',
      '1.2.3.4, 5.6.7.8',
      '999.1.1.1',
      ' ',
      '203.0.113.10:8080',
      'unknown',
      '1.2.3.4,5.6.7.8',
      '[2001:db8::1]',
    ];
    expect(invalid).toHaveLength(ACCEPT_LIMIT);

    // Корректный X-Real-IP с того же соединения не расходует счётчик соединения.
    expect((await accept(app, CLIENT_B)).statusCode).toBe(410);

    for (const [index, value] of invalid.entries()) {
      const response = await accept(app, value);
      expect(response.statusCode, `X-Real-IP № ${index + 1}`).toBe(410);
    }

    expectEnvelope(await accept(app, undefined), 429, 'RATE_LIMITED');
    expectEnvelope(await accept(app, 'abc'), 429, 'RATE_LIMITED');
    // Другие клиенты за тем же прокси не заблокированы.
    expect((await accept(app, CLIENT_A)).statusCode).toBe(410);
  });

  // Регрессия R-7: без CLIENT_IP_HEADER заголовок не влияет на адрес клиента.
  it('D4, R-7: без CLIENT_IP_HEADER X-Real-IP игнорируется — разные значения с одного соединения делят счётчик', async () => {
    const app = await start({});
    expect(app.config.clientIpHeader).toBeUndefined();

    for (let attempt = 1; attempt <= ACCEPT_LIMIT; attempt += 1) {
      const response = await accept(app, `203.0.113.${attempt}`);
      expect(response.statusCode, `попытка № ${attempt}`).toBe(410);
    }

    expectEnvelope(await accept(app, CLIENT_B), 429, 'RATE_LIMITED');
    expect((await accept(app, CLIENT_B, '198.51.100.99')).statusCode).toBe(410);
  });
});
