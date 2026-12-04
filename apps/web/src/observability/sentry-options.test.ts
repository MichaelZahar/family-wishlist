import { describe, expect, it } from 'vitest';

import { buildSentryOptions } from './sentry-options';

// D5 (фаза 3, деплой; N-OBS-02): опции `Sentry.init` web (`main.tsx`). Без `VITE_SENTRY_DSN`
// Sentry выключен; без Replay и без tracing. Значения фиктивные (C14).

const DSN = 'https://fakepublickey0000@o0.ingest.example.test/2';
const INVITE_TOKEN = 'invite-token-secret-000000000000000000001';
// Sentry 11: `dataCollection` вместо `sendDefaultPii`; по умолчанию собирается всё.
const DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  stackFrameVariables: false,
  databaseQueryData: false,
};
const ORIGIN = 'https://app.example.test';

type Options = {
  dsn?: unknown;
  release?: unknown;
  environment?: unknown;
  dataCollection?: unknown;
  tracesSampleRate?: unknown;
  integrations?: unknown;
  beforeSend?: unknown;
  beforeBreadcrumb?: unknown;
};

type Hook = (value: unknown, hint: unknown) => unknown;

function options(env: { VITE_SENTRY_DSN?: string; VITE_SENTRY_RELEASE?: string; MODE?: string }) {
  const result = buildSentryOptions(env) as Options | undefined;
  expect(result, 'опции при заданном VITE_SENTRY_DSN').toBeDefined();
  return result ?? {};
}

function integrationNames(integrations: unknown): string[] {
  if (integrations === undefined) return [];
  expect(Array.isArray(integrations), 'integrations — массив').toBe(true);
  return (integrations as { name?: unknown }[]).map((item) => String(item.name));
}

describe('D5 web buildSentryOptions', () => {
  it.each([
    ['не задан', {}],
    ['пустой', { VITE_SENTRY_DSN: '' }],
  ])('D5: VITE_SENTRY_DSN %s → undefined (Sentry выключен)', (_title, env) => {
    expect(buildSentryOptions(env)).toBeUndefined();
  });

  it('D5: dsn, release = VITE_SENTRY_RELEASE, environment = MODE, dataCollection без PII, без sendDefaultPii', () => {
    const result = options({
      VITE_SENTRY_DSN: DSN,
      VITE_SENTRY_RELEASE: 'sha-1',
      MODE: 'production',
    });

    expect(result).toMatchObject({
      dsn: DSN,
      release: 'sha-1',
      environment: 'production',
    });
    expect(result.dataCollection).toStrictEqual(DATA_COLLECTION);
    expect(result).not.toHaveProperty('sendDefaultPii');
  });

  it('D5: без Replay и без tracing', () => {
    const result = options({ VITE_SENTRY_DSN: DSN, MODE: 'production' });

    expect(result.tracesSampleRate ?? 0).toBe(0);
    for (const name of integrationNames(result.integrations)) {
      expect(name).not.toMatch(/replay|tracing/i);
    }
  });

  it('D5, R-3, C14: beforeSend удаляет фрагмент с токеном из адреса страницы', () => {
    const { beforeSend } = options({ VITE_SENTRY_DSN: DSN, MODE: 'production' });
    expect(beforeSend).toEqual(expect.any(Function));

    const result = (beforeSend as Hook)(
      { request: { url: `${ORIGIN}/invite#token=${INVITE_TOKEN}` } },
      {},
    );

    expect((result as { request?: { url?: unknown } }).request?.url).toBe(`${ORIGIN}/invite`);
    expect(JSON.stringify(result)).not.toContain(INVITE_TOKEN);
  });

  it('D5, R-3, C14: beforeBreadcrumb удаляет фрагмент с токеном из навигации', () => {
    const { beforeBreadcrumb } = options({ VITE_SENTRY_DSN: DSN, MODE: 'production' });
    expect(beforeBreadcrumb).toEqual(expect.any(Function));

    const result = (beforeBreadcrumb as Hook)(
      { category: 'navigation', data: { from: '/', to: `/invite#token=${INVITE_TOKEN}` } },
      {},
    );

    expect((result as { data?: unknown }).data).toEqual({ from: '/', to: '/invite' });
    expect(JSON.stringify(result)).not.toContain(INVITE_TOKEN);
  });
});
