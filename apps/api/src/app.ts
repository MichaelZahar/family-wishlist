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
import { registerArchive } from './modules/archive/hook.js';
import { createArchive } from './modules/archive/settle.js';
import { childProfileRoutes } from './modules/children/routes.js';
import { passwordResetRoutes } from './modules/family/password-reset.js';
import { emailRoutes } from './modules/emails/routes.js';
import { giftNoteRoutes } from './modules/gift-notes/routes.js';
import { googleRoutes } from './modules/google/routes.js';
import { eventRoutes } from './modules/events/routes.js';
import { createChangeQueue } from './modules/feed/change-queue.js';
import type { FeedMaintenance } from './modules/feed/maintenance.js';
import type { FeedLimits } from './modules/feed/record.js';
import { feedRoutes } from './modules/feed/routes.js';
import { familiesRoutes } from './modules/families/routes.js';
import { familyRoutes } from './modules/family/routes.js';
import { healthRoutes } from './modules/health/routes.js';
import { invitationAdminRoutes } from './modules/invitations/admin-routes.js';
import { invitationPublicRoutes } from './modules/invitations/public-routes.js';
import { linkParseRoutes } from './modules/link-parse/routes.js';
import { meRoutes } from './modules/me/routes.js';
import { publicRoutes } from './modules/public/routes.js';
import { registrationRoutes } from './modules/registration/routes.js';
import { reminderRoutes } from './modules/reminders/routes.js';
import { reservationRoutes } from './modules/reservations/routes.js';
import { sharedWishlistRoutes } from './modules/shared-wishlists/routes.js';
import { wishRoutes } from './modules/wishes/routes.js';
import { wishlistAccessRoutes } from './modules/wishlist-access/routes.js';
import { wishlistRoutes } from './modules/wishlists/routes.js';
import type { Mailer } from './outbound/mailer.js';
import type { PageReader } from './outbound/page-reader.js';
import { createResolveHost, type ResolveHost } from './outbound/safe-fetch.js';
import {
  buildLoggerOptions,
  createFrameworkErrors,
  registerErrorHandling,
  registerNoStore,
  type ReportError,
} from './plugins/errors.js';
import { registerOriginCheck } from './plugins/origin-check.js';
import { registerRateLimit } from './plugins/rate-limit.js';
import {
  buildHelmetOptions,
  captureSecurityHeaders,
  registerSecurityHeaders,
} from './plugins/security-headers.js';
import { registerStatic, spaFallback } from './plugins/static.js';

export interface AppDeps {
  db: Db;
  auth: Auth;
  config: Config;
  // Отправка ошибок с ответом 5xx (Sentry, D5). Не задана — ошибки только в лог.
  reportError?: ReportError | undefined;
  // DNS разбора ссылок (F3 R-12, L-2): только для тестов API, из env не читается. Не задана —
  // c-ares `createResolveHost()`.
  resolveHost?: ResolveHost | undefined;
  // Пределы записи ленты и очереди изменений (F14 R-3, R-20): только для тестов API, из env не
  // читаются. Не заданы — LOCK_BUDGET_MS, RECORD_MAX_AGE_MS и CHANGE_QUEUE_WAIT_MS.
  feedLimits?: FeedLimits | undefined;
  // Очистка ленты (F14 R-11). Создаёт и останавливает server.ts: остановка — до закрытия пула. Не
  // задана — очистка не запускается (тесты).
  feedMaintenance?: FeedMaintenance | undefined;
  // Отправка писем (F10, ADR-014). Не задана — `503 EMAIL_UNAVAILABLE`.
  mailer?: Mailer | undefined;
  // Запасной разбор ссылок через Claude (F3, ADR-020). Не задан — только обычный разбор.
  pageReader?: PageReader | undefined;
}

// Приём запроса — не дольше 30 с (specs/011-gift-history/research.md, R-6; S-2): придержанное тело
// откладывало бы изменение после проверки архива. Обработку пределы не ограничивают.
const RECEIVE_TIMEOUT_MS = 30_000;

// `logger: true` заменяется настройкой с `redact` (N-PRV-03, C14).
function loggerOption(logger: FastifyServerOptions['logger']): FastifyServerOptions['logger'] {
  return logger === true ? buildLoggerOptions() : logger;
}

export async function buildApp(
  {
    db,
    auth,
    config,
    reportError,
    resolveHost,
    feedLimits,
    feedMaintenance,
    mailer,
    pageReader,
  }: AppDeps,
  options: FastifyServerOptions = {},
) {
  const helmetOptions = buildHelmetOptions(config);

  const base = Fastify({
    ...options,
    logger: loggerOption(options.logger),
    requestTimeout: RECEIVE_TIMEOUT_MS,
    // Адрес клиента для лимитов: `X-Forwarded-For` учитывается только от доверенного прокси.
    trustProxy: config.trustProxy,
    // Ошибки маршрутизатора до выбора роута — в том же конверте и с теми же заголовками
    // безопасности, что и остальные.
    frameworkErrors: createFrameworkErrors({
      headers: await captureSecurityHeaders(helmetOptions),
      reportError,
    }),
  });

  // Незавершённое тело Node.js обрывает по большему из двух пределов (R-6): по умолчанию — 60 с.
  base.server.headersTimeout = RECEIVE_TIMEOUT_MS;

  // R-12: включённый обход loopback виден в журнале при старте — при сборке приложения,
  // до первого запроса, чтобы запись не попадала в журнал первого запроса.
  if (config.linkParseAllowLoopback) {
    base.log.warn(
      'LINK_PARSE_ALLOW_LOOPBACK=true: разбор ссылок разрешает адрес 127.0.0.1; только для локальных e2e',
    );
  }

  base.setValidatorCompiler(validatorCompiler);
  base.setSerializerCompiler(serializerCompiler);

  const { webDistDir } = config;

  // Порядок: заголовки безопасности → конверт ошибок → Origin → актор → переход в архив → лимиты → роуты → статика.
  await registerSecurityHeaders(base, helmetOptions);
  registerErrorHandling(base, {
    reportError,
    notFoundFallback: webDistDir === undefined ? undefined : spaFallback,
  });
  registerNoStore(base);
  registerOriginCheck(base, { appUrl: config.appUrl });
  registerSession(base, { auth, db });
  const archive = createArchive(db);
  registerArchive(base, { archive, reportError });
  await registerRateLimit(base, { clientIpHeader: config.clientIpHeader });
  registerAuthHandler(base, { auth, google: config.google && { appUrl: config.appUrl } });

  const app = base.withTypeProvider<ZodTypeProvider>();

  // Одна очередь на W-4, W-5, L-5, L-7, L-8, L-12, L-13 (F14 R-20). Хук — `preClose`: до `onClose` сервер
  // ждёт начатые запросы, в том числе стоящие в очереди.
  const changeQueue = createChangeQueue({ waitMs: feedLimits?.queueWaitMs });
  app.addHook('preClose', (done) => {
    changeQueue.close();
    done();
  });

  app.register(healthRoutes, { db });
  app.register(registrationRoutes, { db, auth });
  app.register(meRoutes, { db });
  app.register(familiesRoutes, { db, auth });
  app.register(familyRoutes, { db });
  app.register(childProfileRoutes, { db });
  app.register(passwordResetRoutes, { db, auth, config });
  app.register(invitationAdminRoutes, { db, config });
  app.register(invitationPublicRoutes, { db, auth });
  app.register(wishRoutes, { db, changeQueue, feedLimits, feedMaintenance });
  app.register(linkParseRoutes, {
    allowLoopback: config.linkParseAllowLoopback,
    resolveHost: resolveHost ?? createResolveHost(),
    pageReader,
  });
  app.register(wishlistRoutes, { db, changeQueue, feedLimits, feedMaintenance });
  app.register(eventRoutes, { db });
  app.register(wishlistAccessRoutes, { db, config, changeQueue, feedLimits });
  app.register(publicRoutes, { db, archive });
  app.register(sharedWishlistRoutes, { db });
  app.register(reminderRoutes, { db });
  app.register(feedRoutes, { db, feedMaintenance });
  app.register(reservationRoutes, { db });
  app.register(giftNoteRoutes, { db });
  app.register(emailRoutes, { db, auth, config, mailer, reportError });
  app.register(googleRoutes, { db, auth, config });

  // Web из API (ADR-002, «Последствия: деплой»): только при заданном `WEB_DIST_DIR`.
  if (webDistDir !== undefined) await registerStatic(base, webDistDir);

  return app;
}
