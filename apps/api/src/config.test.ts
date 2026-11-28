import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from './config.js';

// Значения очевидно фиктивные (C14): настоящих секретов и адресов в тестах нет.
const FAKE_SECRET = 'fake-secret-for-tests-only-0123456789'; // 37 символов
const FAKE_DATABASE_URL = 'postgres://fake-user:fake-password@db.example.test:5432/fake_db';

const validEnv = {
  DATABASE_URL: FAKE_DATABASE_URL,
  APP_URL: 'http://app.example.test:5173',
  BETTER_AUTH_SECRET: FAKE_SECRET,
};

function errorMessage(env: Record<string, string | undefined>): string {
  try {
    loadConfig(env);
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    return (error as Error).message;
  }
  throw new Error('loadConfig не бросил исключение');
}

describe('T003 loadConfig: обязательные переменные и значения по умолчанию', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('T003: минимальный набор переменных даёт Config со значениями по умолчанию', () => {
    expect(loadConfig(validEnv)).toEqual({
      databaseUrl: FAKE_DATABASE_URL,
      appUrl: 'http://app.example.test:5173',
      betterAuthSecret: FAKE_SECRET,
      apiPort: 3000,
      apiHost: '127.0.0.1',
      trustProxy: false,
      isProduction: false,
    });
  });

  it('T003: API_PORT и API_HOST читаются из env, порт — число', () => {
    const config = loadConfig({ ...validEnv, API_PORT: '4100', API_HOST: '0.0.0.0' });

    expect(config.apiPort).toBe(4100);
    expect(config.apiHost).toBe('0.0.0.0');
  });

  it('T003: API_PORT не число — ошибка с именем переменной', () => {
    expect(errorMessage({ ...validEnv, API_PORT: 'not-a-port' })).toContain('API_PORT');
  });

  it.each(['DATABASE_URL', 'APP_URL', 'BETTER_AUTH_SECRET'] as const)(
    'T003: без %s — ошибка с именем переменной',
    (name) => {
      const env: Record<string, string | undefined> = { ...validEnv };
      delete env[name];

      expect(errorMessage(env)).toContain(name);
    },
  );

  it('T003: читает переданный объект, а не process.env', () => {
    vi.stubEnv('DATABASE_URL', FAKE_DATABASE_URL);
    vi.stubEnv('APP_URL', 'http://app.example.test:5173');
    vi.stubEnv('BETTER_AUTH_SECRET', FAKE_SECRET);

    expect(() => loadConfig({})).toThrow(Error);
  });
});

describe('T003 loadConfig: APP_URL', () => {
  it('T003: завершающий слэш отбрасывается, в appUrl — origin', () => {
    expect(loadConfig({ ...validEnv, APP_URL: 'https://app.example.test/' }).appUrl).toBe(
      'https://app.example.test',
    );
  });

  it('T003: путь отбрасывается, в appUrl — origin', () => {
    expect(
      loadConfig({ ...validEnv, APP_URL: 'https://app.example.test:8443/some/path' }).appUrl,
    ).toBe('https://app.example.test:8443');
  });

  it('T003: невалидный URL — ошибка с именем переменной без значения', () => {
    const message = errorMessage({ ...validEnv, APP_URL: 'not-a-valid-url-value' });

    expect(message).toContain('APP_URL');
    expect(message).not.toContain('not-a-valid-url-value');
  });
});

describe('T003 loadConfig: BETTER_AUTH_SECRET', () => {
  it('T003: секрет из 32 символов принимается', () => {
    const secret = 'x'.repeat(32);

    expect(loadConfig({ ...validEnv, BETTER_AUTH_SECRET: secret }).betterAuthSecret).toBe(secret);
  });

  it('T003: секрет из 31 символа — ошибка с именем переменной', () => {
    expect(errorMessage({ ...validEnv, BETTER_AUTH_SECRET: 'x'.repeat(31) })).toContain(
      'BETTER_AUTH_SECRET',
    );
  });

  it('T003, C14: значение короткого секрета не попадает в сообщение об ошибке', () => {
    const shortSecret = 'fake-short-secret-zzz';
    const message = errorMessage({ ...validEnv, BETTER_AUTH_SECRET: shortSecret });

    expect(message).toContain('BETTER_AUTH_SECRET');
    expect(message).not.toContain(shortSecret);
  });

  it('T003, C14: значения корректных переменных не попадают в сообщение о чужой ошибке', () => {
    const message = errorMessage({ ...validEnv, APP_URL: undefined });

    expect(message).not.toContain(FAKE_SECRET);
    expect(message).not.toContain(FAKE_DATABASE_URL);
    expect(message).not.toContain('fake-password');
  });
});

describe('T003 loadConfig: TRUST_PROXY', () => {
  it('T003: не задана — false', () => {
    expect(loadConfig(validEnv).trustProxy).toBe(false);
  });

  it('T003: пустая строка — false', () => {
    expect(loadConfig({ ...validEnv, TRUST_PROXY: '' }).trustProxy).toBe(false);
  });

  it('T003: false — false', () => {
    expect(loadConfig({ ...validEnv, TRUST_PROXY: 'false' }).trustProxy).toBe(false);
  });

  it('T003: true — доверие любому прокси', () => {
    expect(loadConfig({ ...validEnv, TRUST_PROXY: 'true' }).trustProxy).toBe(true);
  });

  it.each([
    ['10.0.0.1', '10.0.0.1'],
    ['10.0.0.0/8', '10.0.0.0/8'],
    ['10.0.0.0/8,192.168.0.0/16', '10.0.0.0/8,192.168.0.0/16'],
    ['  10.0.0.0/8 , fd00::/8  ', '10.0.0.0/8,fd00::/8'],
    ['loopback', 'loopback'],
  ])('T003: список адресов и подсетей "%s" — строка для Fastify', (raw, expected) => {
    expect(loadConfig({ ...validEnv, TRUST_PROXY: raw }).trustProxy).toBe(expected);
  });

  // Fastify 5.12 при числовом trustProxy не доверяет X-Forwarded-For (lib/request.js, getTrustProxyFn).
  it.each(['1', '2', '0', '-1'])(
    'T003: число "%s" отклоняется — ошибка с именем переменной',
    (raw) => {
      const message = errorMessage({ ...validEnv, TRUST_PROXY: raw });

      expect(message).toContain('TRUST_PROXY');
      expect(message).toContain('число доверенных прокси не поддерживается');
    },
  );

  it.each(['1.5', 'abc', '10.0.0.0/33', '10.0.0.0/8,', ',', '10.0.0.0/8,abc'])(
    'T003: значение "%s" — ошибка с именем переменной',
    (raw) => {
      expect(errorMessage({ ...validEnv, TRUST_PROXY: raw })).toContain('TRUST_PROXY');
    },
  );

  it('T003: значение TRUST_PROXY, принятое Fastify, включает доверие X-Forwarded-For', async () => {
    const { trustProxy } = loadConfig({ ...validEnv, TRUST_PROXY: '10.0.0.0/8' });
    const app = Fastify({ trustProxy });
    app.get('/ip', (request) => ({ ip: request.ip }));

    const response = await app.inject({
      method: 'GET',
      url: '/ip',
      remoteAddress: '10.0.0.1',
      headers: { 'x-forwarded-for': '203.0.113.10' },
    });
    await app.close();

    expect(response.json()).toEqual({ ip: '203.0.113.10' });
  });
});

// S-5, S-6 (ревью US1). Источник: N-SEC-13 (cookie сессии — Secure в production), research.md R-7
// (адрес клиента для лимитов берётся из X-Forwarded-For только от доверенного прокси).
describe('S-5, S-6 loadConfig: ограничения production', () => {
  const productionEnv = {
    ...validEnv,
    NODE_ENV: 'production',
    APP_URL: 'https://app.example.test',
  };

  it('S-5, S-6: NODE_ENV=production → isProduction = true; корректный набор принимается', () => {
    expect(loadConfig(productionEnv)).toMatchObject({
      appUrl: 'https://app.example.test',
      trustProxy: false,
      isProduction: true,
    });
  });

  it.each([undefined, '', 'development', 'test'])(
    'S-5, S-6: NODE_ENV = %s → isProduction = false',
    (nodeEnv) => {
      expect(loadConfig({ ...validEnv, NODE_ENV: nodeEnv }).isProduction).toBe(false);
    },
  );

  it.each(['true', 'TRUE', ' true '])(
    'S-5, R-7: production и TRUST_PROXY = "%s" (доверие любому прокси) — ошибка с именем переменной',
    (raw) => {
      const message = errorMessage({ ...productionEnv, TRUST_PROXY: raw });

      expect(message).toContain('TRUST_PROXY');
      expect(message).not.toContain('APP_URL');
    },
  );

  it.each([
    ['10.0.0.0/8', '10.0.0.0/8'],
    ['10.0.0.0/8,fd00::/8', '10.0.0.0/8,fd00::/8'],
    ['loopback', 'loopback'],
    ['false', false],
    ['', false],
  ])('S-5, R-7: production и TRUST_PROXY = "%s" допустимо', (raw, expected) => {
    expect(loadConfig({ ...productionEnv, TRUST_PROXY: raw })).toMatchObject({
      trustProxy: expected,
      isProduction: true,
    });
  });

  it('S-5, R-7: production без TRUST_PROXY допустимо — прокси не доверяем', () => {
    expect(loadConfig(productionEnv)).toMatchObject({ trustProxy: false, isProduction: true });
  });

  it.each(['http://app.example.test', 'http://localhost:5173', 'HTTP://app.example.test/'])(
    'S-6, N-SEC-13: production и APP_URL = %s (схема http) — ошибка с именем переменной без значения',
    (appUrl) => {
      const message = errorMessage({ ...productionEnv, APP_URL: appUrl });

      expect(message).toContain('APP_URL');
      expect(message).not.toContain('TRUST_PROXY');
      expect(message).not.toContain('app.example.test');
      expect(message).not.toContain('localhost');
    },
  );

  it('S-6, N-SEC-13: production и APP_URL со схемой https допустим', () => {
    expect(
      loadConfig({ ...productionEnv, APP_URL: 'https://app.example.test:8443/path' }),
    ).toMatchObject({ appUrl: 'https://app.example.test:8443', isProduction: true });
  });

  it('S-5, S-6: production с TRUST_PROXY=true и APP_URL http — в ошибке обе переменные', () => {
    const message = errorMessage({
      ...productionEnv,
      APP_URL: 'http://app.example.test',
      TRUST_PROXY: 'true',
    });

    expect(message).toContain('TRUST_PROXY');
    expect(message).toContain('APP_URL');
  });

  it.each([undefined, 'development', 'test'])(
    'S-5, S-6: вне production (NODE_ENV = %s) TRUST_PROXY=true и APP_URL http://localhost допустимы',
    (nodeEnv) => {
      expect(
        loadConfig({
          ...validEnv,
          NODE_ENV: nodeEnv,
          APP_URL: 'http://localhost:5173',
          TRUST_PROXY: 'true',
        }),
      ).toMatchObject({
        appUrl: 'http://localhost:5173',
        trustProxy: true,
        isProduction: false,
      });
    },
  );

  it('S-5, S-6: режим определяет переданный объект, а не process.env', () => {
    vi.stubEnv('NODE_ENV', 'production');

    try {
      expect(
        loadConfig({ ...validEnv, APP_URL: 'http://localhost:5173', TRUST_PROXY: 'true' }),
      ).toMatchObject({ trustProxy: true, isProduction: false });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
