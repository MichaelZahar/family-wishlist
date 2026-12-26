import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from './config.js';
import { createTestApp } from './test/app.js';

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
      // F3 T014, R-12: обход loopback по умолчанию выключен.
      linkParseAllowLoopback: false,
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
// D4 (фаза 3, деплой): в production задан CLIENT_IP_HEADER или TRUST_PROXY со списком подсетей;
// случаи «ни одной из двух» — в блоке «D4 loadConfig: CLIENT_IP_HEADER».
describe('S-5, S-6 loadConfig: ограничения production', () => {
  const productionEnv = {
    ...validEnv,
    NODE_ENV: 'production',
    APP_URL: 'https://app.example.test',
  };
  // Корректный набор production: адрес клиента из X-Real-IP (Railway, D4).
  const validProductionEnv = { ...productionEnv, CLIENT_IP_HEADER: 'x-real-ip' };

  it('S-5, S-6, D4: NODE_ENV=production → isProduction = true; корректный набор с CLIENT_IP_HEADER принимается', () => {
    expect(loadConfig(validProductionEnv)).toMatchObject({
      appUrl: 'https://app.example.test',
      trustProxy: false,
      clientIpHeader: 'x-real-ip',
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
  ])('S-5, R-7: production и TRUST_PROXY = "%s" (список подсетей) допустимо', (raw, expected) => {
    expect(loadConfig({ ...productionEnv, TRUST_PROXY: raw })).toMatchObject({
      trustProxy: expected,
      isProduction: true,
    });
  });

  it.each(['http://app.example.test', 'http://localhost:5173', 'HTTP://app.example.test/'])(
    'S-6, N-SEC-13: production и APP_URL = %s (схема http) — ошибка с именем переменной без значения',
    (appUrl) => {
      const message = errorMessage({ ...validProductionEnv, APP_URL: appUrl });

      expect(message).toContain('APP_URL');
      expect(message).not.toContain('TRUST_PROXY');
      expect(message).not.toContain('app.example.test');
      expect(message).not.toContain('localhost');
    },
  );

  it('S-6, N-SEC-13: production и APP_URL со схемой https допустим', () => {
    expect(
      loadConfig({ ...validProductionEnv, APP_URL: 'https://app.example.test:8443/path' }),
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

// D3 (фаза 3, деплой): Railway передаёт порт в `PORT`; `API_PORT` имеет приоритет.
describe('D3 loadConfig: PORT', () => {
  it('D3: PORT без API_PORT → порт из PORT; оба заданы → API_PORT', () => {
    expect(loadConfig({ ...validEnv, PORT: '8080' }).apiPort).toBe(8080);
    expect(loadConfig({ ...validEnv, PORT: '8080', API_PORT: '4100' }).apiPort).toBe(4100);
  });

  it('D3: пустой API_PORT и PORT → порт из PORT', () => {
    expect(loadConfig({ ...validEnv, PORT: '8080', API_PORT: '' }).apiPort).toBe(8080);
  });

  it('D3: PORT не число (без API_PORT) — ошибка с именем переменной', () => {
    expect(errorMessage({ ...validEnv, PORT: 'not-a-port' })).toContain('PORT');
  });
});

// D4 (фаза 3, деплой; дополнение R-7, S-22): адрес клиента за прокси Railway.
describe('D4 loadConfig: CLIENT_IP_HEADER', () => {
  const productionEnv = {
    ...validEnv,
    NODE_ENV: 'production',
    APP_URL: 'https://app.example.test',
  };

  it('D4: x-real-ip принимается; не задана или пустая → undefined', () => {
    expect(loadConfig({ ...validEnv, CLIENT_IP_HEADER: 'x-real-ip' }).clientIpHeader).toBe(
      'x-real-ip',
    );
    expect(loadConfig(validEnv).clientIpHeader).toBeUndefined();
    expect(loadConfig({ ...validEnv, CLIENT_IP_HEADER: '' }).clientIpHeader).toBeUndefined();
  });

  // Имена заголовков HTTP нечувствительны к регистру (решение оркестратора, R11); значение
  // приводится к нижнему регистру, пробелы по краям отбрасываются.
  it.each(['X-Real-IP', 'X-REAL-IP', 'x-Real-Ip', ' x-real-ip', 'x-real-ip ', '  X-Real-IP\t'])(
    'D4, R11: значение "%s" принимается → clientIpHeader: x-real-ip',
    (raw) => {
      expect(loadConfig({ ...validEnv, CLIENT_IP_HEADER: raw }).clientIpHeader).toBe('x-real-ip');
    },
  );

  it.each([
    'x-forwarded-for',
    'X-Forwarded-For',
    'cf-connecting-ip',
    'true',
    'x-real-ip,x-forwarded-for',
    'X-Real-IP,X-Forwarded-For',
    'x-real-ip x-forwarded-for',
    'x-real-ipx',
    'forwarded',
  ])('D4: значение "%s" — ошибка с именем переменной', (raw) => {
    expect(errorMessage({ ...validEnv, CLIENT_IP_HEADER: raw })).toContain('CLIENT_IP_HEADER');
  });

  it.each(['true', '10.0.0.0/8', 'loopback'])(
    'D4: CLIENT_IP_HEADER вместе с TRUST_PROXY = "%s" — ошибка с именами обеих переменных',
    (trustProxy) => {
      const message = errorMessage({
        ...validEnv,
        CLIENT_IP_HEADER: 'x-real-ip',
        TRUST_PROXY: trustProxy,
      });

      expect(message).toContain('CLIENT_IP_HEADER');
      expect(message).toContain('TRUST_PROXY');
    },
  );

  it.each(['false', ''])('D4: CLIENT_IP_HEADER и TRUST_PROXY = "%s" допустимо', (trustProxy) => {
    expect(
      loadConfig({ ...validEnv, CLIENT_IP_HEADER: 'x-real-ip', TRUST_PROXY: trustProxy }),
    ).toMatchObject({ clientIpHeader: 'x-real-ip', trustProxy: false });
  });

  it.each([
    ['без обеих переменных', {}],
    ['TRUST_PROXY=false', { TRUST_PROXY: 'false' }],
    ['пустые значения', { TRUST_PROXY: '', CLIENT_IP_HEADER: '' }],
  ])(
    'D4: production %s — ошибка с именами CLIENT_IP_HEADER и TRUST_PROXY',
    (_title, extra: Record<string, string>) => {
      const message = errorMessage({ ...productionEnv, ...extra });

      expect(message).toContain('CLIENT_IP_HEADER');
      expect(message).toContain('TRUST_PROXY');
    },
  );

  it('D4: production — достаточно одной из двух переменных', () => {
    expect(loadConfig({ ...productionEnv, CLIENT_IP_HEADER: 'x-real-ip' })).toMatchObject({
      clientIpHeader: 'x-real-ip',
      trustProxy: false,
      isProduction: true,
    });
    expect(loadConfig({ ...productionEnv, TRUST_PROXY: '10.0.0.0/8' })).toMatchObject({
      clientIpHeader: undefined,
      trustProxy: '10.0.0.0/8',
      isProduction: true,
    });
  });

  it('D4: вне production без обеих переменных допустимо', () => {
    expect(loadConfig(validEnv)).toMatchObject({ clientIpHeader: undefined, trustProxy: false });
    expect(loadConfig({ ...validEnv, CLIENT_IP_HEADER: 'x-real-ip' }).clientIpHeader).toBe(
      'x-real-ip',
    );
  });
});

// D1, D2 (фаза 3, деплой): каталог web и DSN Sentry web для CSP.
describe('D1, D2 loadConfig: WEB_DIST_DIR и SENTRY_WEB_DSN', () => {
  const FAKE_DSN = 'https://fakepublickey0000@o0.ingest.example.test/1';

  it('D1: WEB_DIST_DIR → webDistDir; не задана или пустая → undefined', () => {
    expect(loadConfig({ ...validEnv, WEB_DIST_DIR: '/srv/web' }).webDistDir).toBe('/srv/web');
    expect(loadConfig(validEnv).webDistDir).toBeUndefined();
    expect(loadConfig({ ...validEnv, WEB_DIST_DIR: '' }).webDistDir).toBeUndefined();
  });

  it('D2: SENTRY_WEB_DSN → sentryWebDsn; не задана или пустая → undefined', () => {
    expect(loadConfig({ ...validEnv, SENTRY_WEB_DSN: FAKE_DSN }).sentryWebDsn).toBe(FAKE_DSN);
    expect(loadConfig(validEnv).sentryWebDsn).toBeUndefined();
    expect(loadConfig({ ...validEnv, SENTRY_WEB_DSN: '' }).sentryWebDsn).toBeUndefined();
  });

  it.each(['not-a-dsn', 'ftp://key@o0.ingest.example.test/1'])(
    'D2: SENTRY_WEB_DSN = "%s" — ошибка с именем переменной без значения',
    (raw) => {
      const message = errorMessage({ ...validEnv, SENTRY_WEB_DSN: raw });

      expect(message).toContain('SENTRY_WEB_DSN');
      expect(message).not.toContain(raw);
    },
  );
});

// F3 T014: LINK_PARSE_ALLOW_LOOPBACK (specs/004-link-parsing/research.md, R-12, «Переменные
// окружения»; находка L-2; DoD P-4). По тесту на каждое правило.
describe('F3 T014 loadConfig: LINK_PARSE_ALLOW_LOOPBACK', () => {
  const NAME = 'LINK_PARSE_ALLOW_LOOPBACK';
  // Фиктивные значения (C14).
  const FAKE_RAILWAY_ENVIRONMENT_ID = 'fake-railway-env-0000-t014';
  const FAKE_WEB_DIST_DIR = '/srv/fake-web-dist-t014';

  it.each([
    ['нет переменной', undefined],
    ['пустая строка', ''],
    ['false', 'false'],
  ])('F3 T014 R-12: %s → linkParseAllowLoopback: false', (_title, raw) => {
    expect(loadConfig({ ...validEnv, [NAME]: raw }).linkParseAllowLoopback).toBe(false);
  });

  it('F3 T014 R-12: true → linkParseAllowLoopback: true', () => {
    expect(loadConfig({ ...validEnv, [NAME]: 'true' }).linkParseAllowLoopback).toBe(true);
  });

  it.each(['1', 'yes', 'TRUE', 'True', ' true', '0', 'no', 'FALSE'])(
    'F3 T014 R-12: значение "%s" — ошибка конфигурации с именем переменной',
    (raw) => {
      expect(errorMessage({ ...validEnv, [NAME]: raw })).toContain(NAME);
    },
  );

  it('F3 T014 R-12, P-4: true при NODE_ENV=production — ошибка с именем переменной', () => {
    // Остальной набор production корректен: ошибка — только из-за обхода.
    const productionEnv = {
      ...validEnv,
      NODE_ENV: 'production',
      APP_URL: 'https://app.example.test',
      CLIENT_IP_HEADER: 'x-real-ip',
    };
    expect(loadConfig(productionEnv).linkParseAllowLoopback).toBe(false);

    const message = errorMessage({ ...productionEnv, [NAME]: 'true' });

    expect(message).toContain(NAME);
    expect(message).not.toContain('TRUST_PROXY');
    expect(message).not.toContain('APP_URL');
  });

  it('F3 T014 R-12, L-2: true при заданной RAILWAY_ENVIRONMENT_ID — ошибка с именем переменной без значения', () => {
    const railwayEnv = { ...validEnv, RAILWAY_ENVIRONMENT_ID: FAKE_RAILWAY_ENVIRONMENT_ID };
    expect(loadConfig(railwayEnv).linkParseAllowLoopback).toBe(false);

    const message = errorMessage({ ...railwayEnv, [NAME]: 'true' });

    expect(message).toContain(NAME);
    expect(message).not.toContain(FAKE_RAILWAY_ENVIRONMENT_ID);
  });

  it('F3 T014 R-12, L-2: true при заданной WEB_DIST_DIR — ошибка с именем переменной без значения', () => {
    const imageEnv = { ...validEnv, WEB_DIST_DIR: FAKE_WEB_DIST_DIR };
    expect(loadConfig(imageEnv).linkParseAllowLoopback).toBe(false);

    const message = errorMessage({ ...imageEnv, [NAME]: 'true' });

    expect(message).toContain(NAME);
    expect(message).not.toContain(FAKE_WEB_DIST_DIR);
  });

  it('F3 T014 R-12, L-2: resolveHost из переменных окружения не читается', () => {
    const config = loadConfig({
      ...validEnv,
      [NAME]: 'true',
      RESOLVE_HOST: '127.0.0.1',
      LINK_PARSE_RESOLVE_HOST: '127.0.0.1',
      LINK_PARSE_DNS_SERVERS: '127.0.0.1',
    });

    expect(config).toEqual({
      databaseUrl: FAKE_DATABASE_URL,
      appUrl: 'http://app.example.test:5173',
      betterAuthSecret: FAKE_SECRET,
      apiPort: 3000,
      apiHost: '127.0.0.1',
      trustProxy: false,
      isProduction: false,
      linkParseAllowLoopback: true,
    });
    expect(Object.keys(config).filter((key) => /resolve|dns/i.test(key))).toEqual([]);
  });
});

describe('F3 T014 buildApp: запись warn при включённом обходе (R-12)', () => {
  type LogRecord = { level: number; msg?: string };
  const WARN = 40;

  async function startupLog(linkParseAllowLoopback: boolean): Promise<LogRecord[]> {
    const chunks: string[] = [];
    const ctx = await createTestApp(
      {
        logger: {
          level: 'trace',
          stream: {
            write(chunk: string) {
              chunks.push(chunk);
            },
          },
        },
      },
      { config: { linkParseAllowLoopback } },
    );

    try {
      await ctx.app.ready();
    } finally {
      await ctx.close();
    }

    return chunks.map((chunk) => JSON.parse(chunk) as LogRecord);
  }

  it('F3 T014 R-12: включённый обход — ровно одна запись warn при старте с именем переменной; выключенный — ни одной', async () => {
    const withoutBypass = await startupLog(false);
    expect(withoutBypass.filter((record) => record.level === WARN)).toEqual([]);

    const warnings = (await startupLog(true)).filter((record) => record.level === WARN);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]!.msg).toContain('LINK_PARSE_ALLOW_LOOPBACK');
  });
});

describe('F13 FR-010: вход через Google', () => {
  const GOOGLE_CLIENT_ID = 'fake-client-id';
  const GOOGLE_CLIENT_SECRET = 'fake-client-secret';

  it('обе заданы — вход включён; обе пустые — выключен', () => {
    expect(loadConfig({ ...validEnv, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET }).google).toEqual({
      clientId: GOOGLE_CLIENT_ID,
      clientSecret: GOOGLE_CLIENT_SECRET,
    });
    expect(
      loadConfig({ ...validEnv, GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' }).google,
    ).toBeUndefined();
  });

  it.each([{ GOOGLE_CLIENT_ID }, { GOOGLE_CLIENT_SECRET }])(
    'одна из двух — ошибка без значения',
    (part) => {
      const message = errorMessage({ ...validEnv, ...part });
      expect(message).toContain('GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET');
      expect(message).not.toContain(Object.values(part)[0]);
    },
  );
});

describe('F10 FR-013: отправка писем', () => {
  const RESEND_API_KEY = 're_fake_key';

  it.each(['no-reply@example.test', 'Family Wishlist <no-reply@example.test>'])(
    'ключ и отправитель «%s» включают отправку',
    (from) => {
      expect(loadConfig({ ...validEnv, RESEND_API_KEY, EMAIL_FROM: from }).mail).toEqual({
        apiKey: RESEND_API_KEY,
        from,
      });
    },
  );

  it('обе пустые — отправка выключена', () => {
    expect(loadConfig({ ...validEnv, RESEND_API_KEY: '', EMAIL_FROM: '' }).mail).toBeUndefined();
  });

  it.each([{ RESEND_API_KEY }, { EMAIL_FROM: 'no-reply@example.test' }])(
    'одна из двух — ошибка без значения',
    (part) => {
      const message = errorMessage({ ...validEnv, ...part });
      expect(message).toContain('RESEND_API_KEY, EMAIL_FROM');
      expect(message).not.toContain(Object.values(part)[0]);
    },
  );

  it.each([
    'не адрес',
    'A <b@example.test',
    'A\n<b@example.test>',
    'a@example.test, b@example.test',
  ])('неверный отправитель «%s» — ошибка', (from) => {
    expect(errorMessage({ ...validEnv, RESEND_API_KEY, EMAIL_FROM: from })).toContain('EMAIL_FROM');
  });
});

describe('F3 T110 loadConfig: ключ Claude (FR-050)', () => {
  it('задан — в конфигурации; пустой или не задан — выключен', () => {
    const ANTHROPIC_API_KEY = 'sk-ant-fake';
    expect(loadConfig({ ...validEnv, ANTHROPIC_API_KEY }).anthropicApiKey).toBe(ANTHROPIC_API_KEY);
    expect(loadConfig({ ...validEnv, ANTHROPIC_API_KEY: '' }).anthropicApiKey).toBeUndefined();
    expect(loadConfig(validEnv).anthropicApiKey).toBeUndefined();
  });
});
