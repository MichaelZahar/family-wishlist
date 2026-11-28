import Fastify, { type FastifyServerOptions } from 'fastify';
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';

import type { Auth } from './auth/auth.js';
import { registerAuthHandler } from './auth/handler.js';
import { registerSession } from './auth/session.js';
import type { Config } from './config.js';
import type { Db } from './db/client.js';
import { passwordResetRoutes } from './modules/family/password-reset.js';
import { familyRoutes } from './modules/family/routes.js';
import { healthRoutes } from './modules/health/routes.js';
import { invitationAdminRoutes } from './modules/invitations/admin-routes.js';
import { invitationPublicRoutes } from './modules/invitations/public-routes.js';
import { meRoutes } from './modules/me/routes.js';
import { registrationRoutes } from './modules/registration/routes.js';
import {
  buildLoggerOptions,
  frameworkErrors,
  registerErrorHandling,
  registerNoStore,
} from './plugins/errors.js';
import { registerOriginCheck } from './plugins/origin-check.js';
import { registerRateLimit } from './plugins/rate-limit.js';

export interface AppDeps {
  db: Db;
  auth: Auth;
  config: Config;
}

// `logger: true` заменяется настройкой с `redact` (N-PRV-03, C14).
function loggerOption(logger: FastifyServerOptions['logger']): FastifyServerOptions['logger'] {
  return logger === true ? buildLoggerOptions() : logger;
}

export async function buildApp({ db, auth, config }: AppDeps, options: FastifyServerOptions = {}) {
  const base = Fastify({
    ...options,
    logger: loggerOption(options.logger),
    // Адрес клиента для лимитов: `X-Forwarded-For` учитывается только от доверенного прокси.
    trustProxy: config.trustProxy,
    // Ошибки маршрутизатора до выбора роута — в том же конверте, что и остальные.
    frameworkErrors,
  });

  base.setValidatorCompiler(validatorCompiler);
  base.setSerializerCompiler(serializerCompiler);

  // Порядок: конверт ошибок → Origin → актор → лимиты → роуты.
  registerErrorHandling(base);
  registerNoStore(base);
  registerOriginCheck(base, { appUrl: config.appUrl });
  registerSession(base, { auth, db });
  await registerRateLimit(base);
  registerAuthHandler(base, { auth });

  const app = base.withTypeProvider<ZodTypeProvider>();

  app.register(healthRoutes, { db });
  app.register(registrationRoutes, { db, auth });
  app.register(meRoutes, { db });
  app.register(familyRoutes, { db });
  app.register(passwordResetRoutes, { db, auth, config });
  app.register(invitationAdminRoutes, { db, config });
  app.register(invitationPublicRoutes, { db, auth });

  return app;
}
