import { describe, expect, it } from 'vitest';

import { buildSentryOptions } from './sentry-options.js';

// D5 (фаза 3, деплой; N-OBS-02): опции `Sentry.init` API (`apps/api/src/instrument.ts`).
// Без `SENTRY_DSN` Sentry выключен. Значения фиктивные (C14).

const DSN = 'https://fakepublickey0000@o0.ingest.example.test/1';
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
const COOKIE_SECRET = 'cookie-secret-value-0001';

type Options = {
  dsn?: unknown;
  release?: unknown;
  environment?: unknown;
  dataCollection?: unknown;
  tracesSampleRate?: unknown;
  profilesSampleRate?: unknown;
  beforeSend?: unknown;
};

function options(env: Record<string, string | undefined>): Options {
  const result = buildSentryOptions(env) as Options | undefined;
  expect(result, 'опции при заданном SENTRY_DSN').toBeDefined();
  return result ?? {};
}

describe('D5 API buildSentryOptions', () => {
  it.each([
    ['не задан', {}],
    ['пустой', { SENTRY_DSN: '' }],
  ])('D5: SENTRY_DSN %s → undefined (Sentry выключен)', (_title, env) => {
    expect(buildSentryOptions(env)).toBeUndefined();
  });

  it('D5: SENTRY_DSN задан → dsn, dataCollection без PII, без sendDefaultPii, tracesSampleRate: 0, без профилирования', () => {
    const result = options({ SENTRY_DSN: DSN, NODE_ENV: 'production' });

    expect(result.dsn).toBe(DSN);
    expect(result.dataCollection).toStrictEqual(DATA_COLLECTION);
    expect(result).not.toHaveProperty('sendDefaultPii');
    expect(result.tracesSampleRate).toBe(0);
    expect(result.profilesSampleRate ?? 0).toBe(0);
  });

  it('D5: release = SENTRY_RELEASE, иначе RAILWAY_GIT_COMMIT_SHA, иначе undefined', () => {
    expect(
      options({ SENTRY_DSN: DSN, SENTRY_RELEASE: 'rel-1', RAILWAY_GIT_COMMIT_SHA: 'sha-1' })
        .release,
    ).toBe('rel-1');
    expect(options({ SENTRY_DSN: DSN, RAILWAY_GIT_COMMIT_SHA: 'sha-1' }).release).toBe('sha-1');
    expect(
      options({ SENTRY_DSN: DSN, SENTRY_RELEASE: '', RAILWAY_GIT_COMMIT_SHA: 'sha-1' }).release,
    ).toBe('sha-1');
    expect(options({ SENTRY_DSN: DSN }).release).toBeUndefined();
  });

  it('D5: environment = NODE_ENV, иначе development', () => {
    expect(options({ SENTRY_DSN: DSN, NODE_ENV: 'production' }).environment).toBe('production');
    expect(options({ SENTRY_DSN: DSN }).environment).toBe('development');
  });

  it('D5, C14: beforeSend очищает событие (scrubEvent): cookie удалены', () => {
    const { beforeSend } = options({ SENTRY_DSN: DSN });
    expect(beforeSend).toEqual(expect.any(Function));

    const event = {
      request: {
        url: 'https://app.example.test/api/me',
        cookies: { 'better-auth.session_token': COOKIE_SECRET },
        headers: { cookie: `better-auth.session_token=${COOKIE_SECRET}` },
      },
    };
    const result: unknown = (beforeSend as (event: unknown, hint: unknown) => unknown)(event, {});

    expect(result).toEqual(expect.any(Object));
    expect((result as { request?: { cookies?: unknown } }).request?.cookies).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain(COOKIE_SECRET);
  });
});
