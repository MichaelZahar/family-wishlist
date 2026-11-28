import { APP_INFO } from '@family-wishlist/shared';

import { buildApp } from './app.js';
import { createAuth } from './auth/auth.js';
import { createDeferredAuthLogger } from './auth/logger.js';
import { loadConfig } from './config.js';
import { createDb } from './db/client.js';
import { buildLoggerOptions } from './plugins/errors.js';

const config = loadConfig(process.env);

const { db, pool } = createDb(config.databaseUrl);
// Better Auth пишет в логгер приложения (R-21). Логгер создаёт Fastify внутри `buildApp`,
// которому уже нужен `auth`, поэтому `createAuth` получает посредника, а цель задаётся ниже.
const authLogger = createDeferredAuthLogger();
const auth = createAuth({ db, config, logger: authLogger.logger });
const app = await buildApp({ db, auth, config }, { logger: buildLoggerOptions() });
authLogger.bind(app.log);

app.addHook('onClose', async () => {
  await pool.end();
});

try {
  await app.listen({ port: config.apiPort, host: config.apiHost });
  app.log.info(`${APP_INFO.name} API запущен`);
} catch (error) {
  app.log.error(error);
  process.exit(1);
}
