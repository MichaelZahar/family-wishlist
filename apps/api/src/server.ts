import { APP_INFO } from '@family-wishlist/shared';
import * as Sentry from '@sentry/node';

import { buildApp } from './app.js';
import { createAuth } from './auth/auth.js';
import { createDeferredAuthLogger } from './auth/logger.js';
import { loadConfig } from './config.js';
import { createDb } from './db/client.js';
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
const app = await buildApp({ db, auth, config, reportError }, { logger: buildLoggerOptions() });
authLogger.bind(app.log);

app.addHook('onClose', async () => {
  await pool.end();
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
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
