import * as Sentry from '@sentry/node';

import { buildSentryOptions } from './observability/sentry-options.js';

// Инициализация Sentry API (D5; N-OBS-02). Загружается до сервера: `node --import
// ./dist/instrument.js dist/server.js`. Без `SENTRY_DSN` Sentry не инициализируется.
const options = buildSentryOptions(process.env);

if (options !== undefined) Sentry.init(options);
