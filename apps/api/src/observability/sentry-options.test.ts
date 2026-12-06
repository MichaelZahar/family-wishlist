import * as Sentry from '@sentry/node';
import { describe, expect, it, vi } from 'vitest';

import { buildSentryOptions } from './sentry-options.js';

// F3 T023: `httpIntegration` подменяется, чтобы прочитать её опции; остальное `@sentry/node` —
// настоящее. Поведение `@sentry/node` с этими опциями — контрактный тест T002
// (`sentry-outbound.contract.test.ts`).
vi.mock('@sentry/node', async (importOriginal) => ({
  ...(await importOriginal<typeof Sentry>()),
  httpIntegration: vi.fn((options: unknown) => ({
    name: 'Http',
    setupOnce: () => undefined,
    options,
  })),
}));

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
  tracePropagationTargets?: unknown;
  integrations?: unknown;
};

type Integration = { name: string; options?: unknown };
type HttpOptions = { breadcrumbs?: unknown; ignoreOutgoingRequests?: unknown };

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

  it('F3 T023 M-1, R-20: tracePropagationTargets: [] — заголовки трассировки не уходят исходящим запросам', () => {
    expect(options({ SENTRY_DSN: DSN }).tracePropagationTargets).toStrictEqual([]);
  });

  it('F3 T023 M-1, R-20: httpIntegration({ breadcrumbs: false, ignoreOutgoingRequests: () => true }) — единственная интеграция Http', () => {
    const httpIntegration = vi.mocked(Sentry.httpIntegration);
    httpIntegration.mockClear();

    const { integrations } = options({ SENTRY_DSN: DSN });

    // `integrations` — массив или функция от интеграций по умолчанию.
    const defaults: Integration[] = [{ name: 'Http' }, { name: 'Console' }];
    const list = (
      typeof integrations === 'function'
        ? (integrations as (defaults: Integration[]) => Integration[])(defaults)
        : integrations
    ) as Integration[] | undefined;

    expect(httpIntegration).toHaveBeenCalledTimes(1);
    expect(list?.filter((integration) => integration.name === 'Http')).toHaveLength(1);
    const http = list?.find((integration) => integration.name === 'Http');
    const httpOptions = http?.options as HttpOptions | undefined;
    expect(httpOptions?.breadcrumbs).toBe(false);
    expect(httpOptions?.ignoreOutgoingRequests).toEqual(expect.any(Function));

    // Любой исходящий запрос игнорируется: ни span, ни breadcrumb, ни заголовков трассировки.
    const ignore = httpOptions?.ignoreOutgoingRequests as (
      url: string,
      request: unknown,
    ) => boolean;
    for (const url of [
      'https://www.shop.test/item/1?ref=fake',
      'http://127.0.0.1:43123/full',
      'https://o0.ingest.example.test/api/1/envelope/',
    ]) {
      expect(ignore(url, { method: 'GET', hostname: new URL(url).hostname }), url).toBe(true);
    }
  });
});
