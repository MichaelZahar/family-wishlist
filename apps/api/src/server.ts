import { APP_INFO } from '@family-wishlist/shared';
import * as Sentry from '@sentry/node';

import { buildApp } from './app.js';
import { createAuth } from './auth/auth.js';
import { createDeferredAuthLogger } from './auth/logger.js';
import { loadConfig } from './config.js';
import { createDb } from './db/client.js';
import { createDigest, DIGEST_INTERVAL_MS } from './modules/emails/digest.js';
import { createFeedMaintenance } from './modules/feed/maintenance.js';
import { createMailer } from './outbound/mailer.js';
import { createPageReader } from './outbound/page-reader.js';
import { buildLoggerOptions, describeForLog } from './plugins/errors.js';
import { registerShutdown } from './shutdown.js';

const config = loadConfig(process.env);

const { db, pool } = createDb(config.databaseUrl);
// Better Auth пишет в логгер приложения (R-21). Логгер создаёт Fastify внутри `buildApp`,
// которому уже нужен `auth`, поэтому `createAuth` получает посредника, а цель задаётся ниже.
const authLogger = createDeferredAuthLogger();
const auth = createAuth({ db, config, logger: authLogger.logger });
// Sentry инициализирует instrument.ts (`node --import`); без `SENTRY_DSN` ошибки только в лог (D5).
const reportError = Sentry.isInitialized()
  ? (error: unknown) => {
      Sentry.captureException(error);
    }
  : undefined;
// Журнал приложения берётся в момент записи: очистка нужна `buildApp` раньше, чем он создаёт журнал.
const feedMaintenance = createFeedMaintenance({
  db,
  log: {
    error: (details, message) => {
      app.log.error(details, message);
    },
  },
});
const mailer = config.mail && createMailer(config.mail);
const pageReader =
  config.anthropicApiKey === undefined
    ? undefined
    : createPageReader({ apiKey: config.anthropicApiKey });
const app = await buildApp(
  { db, auth, config, reportError, feedMaintenance, mailer, pageReader },
  { logger: buildLoggerOptions() },
);
authLogger.bind(app.log);

// Письмо дня (F10, ADR-014): таймер в процессе API — сервис один (ADR-002).
const digest =
  mailer && createDigest({ db, mailer, appUrl: config.appUrl, log: app.log, reportError });
const digestTimer = digest && setInterval(() => digest.run(), DIGEST_INTERVAL_MS);

// Один хук: текущая пачка очистки ленты завершается до закрытия пула (F14 N-4).
app.addHook('onClose', async () => {
  clearInterval(digestTimer);
  try {
    await Promise.all([feedMaintenance.stop(), digest?.stop()]);
  } finally {
    await pool.end();
  }
});

// SIGTERM (Railway) и SIGINT: закрытие приложения и пула соединений (R4).
registerShutdown(app, process, (error) => {
  app.log.error({ err: describeForLog(error) }, 'сбой остановки');
  process.exitCode = 1;
});

try {
  // Порт — `API_PORT`, иначе `PORT` (Railway, D3).
  await app.listen({ port: config.apiPort, host: config.apiHost });
  app.log.info(`${APP_INFO.name} API запущен`);
  // Просроченное за время простоя (F14 N-4); запуск сервера очистку не ждёт.
  feedMaintenance.run();
  digest?.run();
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
