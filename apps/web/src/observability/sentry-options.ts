import type { BrowserOptions } from '@sentry/react';

import { scrubBreadcrumb, scrubEvent } from './scrub';

// D5 (фаза 3, деплой; N-OBS-02): настройки Sentry web. Без DSN Sentry выключен — `undefined`.
// Без Replay и без tracing: интеграции сверх стандартных не подключаются.

export interface SentryEnv {
  VITE_SENTRY_DSN?: string;
  VITE_SENTRY_RELEASE?: string;
  MODE?: string;
}

export function buildSentryOptions(env: SentryEnv): BrowserOptions | undefined {
  const dsn = env.VITE_SENTRY_DSN?.trim();
  if (!dsn) return undefined;

  return {
    dsn,
    release: env.VITE_SENTRY_RELEASE || undefined,
    environment: env.MODE,
    // Sentry 11: по умолчанию собирается всё; PII, cookies, заголовки, тела и query — выключены.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      stackFrameVariables: false,
      databaseQueryData: false,
    },
    beforeSend: scrubEvent,
    beforeBreadcrumb: scrubBreadcrumb,
  };
}
