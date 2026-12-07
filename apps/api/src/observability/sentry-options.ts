import { httpIntegration, type NodeOptions } from '@sentry/node';

import { scrubEvent } from './scrub.js';

// Настройки Sentry API (D5; N-OBS-02; ADR-002, «Последствия: деплой»). Без `SENTRY_DSN` —
// `undefined`: Sentry выключен (локально, тесты, CI). Модуль не инициализирует Sentry.

type Env = Record<string, string | undefined>;

const nonEmpty = (value: string | undefined): string | undefined =>
  value === undefined || value === '' ? undefined : value;

export function buildSentryOptions(env: Env): NodeOptions | undefined {
  const dsn = nonEmpty(env.SENTRY_DSN);
  if (dsn === undefined) return undefined;

  return {
    dsn,
    release: nonEmpty(env.SENTRY_RELEASE) ?? nonEmpty(env.RAILWAY_GIT_COMMIT_SHA),
    environment: nonEmpty(env.NODE_ENV) ?? 'development',
    // В 11.x опции `sendDefaultPii` нет; сбор данных запроса выключен явно. `scrubEvent` —
    // второй рубеж (C14).
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
      databaseQueryData: false,
    },
    tracesSampleRate: 0,
    // F3 M-1 (R-20): исходящие запросы `safe-fetch` — без заголовков трассировки (`sentry-trace`,
    // `baggage`), span и breadcrumbs с адресом страницы.
    tracePropagationTargets: [],
    integrations: [httpIntegration({ breadcrumbs: false, ignoreOutgoingRequests: () => true })],
    beforeSend: scrubEvent,
  };
}
