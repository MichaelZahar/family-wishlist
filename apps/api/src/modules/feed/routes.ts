import {
  feedCountResponseSchema,
  feedQuerySchema,
  feedResponseSchema,
  feedViewedInputSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';

import { requireActor } from '../../auth/session.js';
import { assertCan, recipientOf } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { AppError } from '../../plugins/errors.js';
import { limitFeedRouteByUser } from '../../plugins/rate-limit.js';
import { decodeCursor } from '../wishes/cursor.js';
import type { FeedMaintenance } from './maintenance.js';
import { createFeedRepository } from './repository.js';

// Лента обновлений: specs/009-updates-feed/contracts/api.md, FD-1…FD-3. Порядок (R-13, C19):
// Origin (плагин) → схема query или тела → лимит (FD-1 и FD-3, preHandler, FR-044) → requireActor →
// assertCan → recipientOf → поиск в области. `X-Profile-Id` не читается: лента — всегда вошедшего
// взрослого (FR-016).

// Курсор — формат W-1 F2 (R-8); проверяет схема query до обработчика: невалидный — 400 и без сессии.
// Ошибка длины (too_big) — единственная: invalid_format к ней не добавляется. Значение курсора
// в issue не попадает.
const FEED_CURSOR_MAX = 128;
const cursorQuerySchema = feedQuerySchema.superRefine(({ cursor }, ctx) => {
  if (cursor === undefined || cursor.length === 0 || cursor.length > FEED_CURSOR_MAX) return;
  if (decodeCursor(cursor) === null) {
    ctx.addIssue({
      code: 'invalid_format',
      format: 'cursor',
      path: ['cursor'],
      message: 'Invalid cursor',
    });
  }
});

export const feedRoutes: FastifyPluginCallbackZod<{
  db: Db;
  feedMaintenance?: FeedMaintenance | undefined;
}> = (app, { db, feedMaintenance }, done) => {
  const feed = createFeedRepository(db);

  // FD-1. Без cursor — первая страница с asOf; с cursor — продолжение после записи курсора (FR-040).
  app.get(
    '/api/feed',
    {
      // SR-4: у роута HEAD был бы свой счётчик лимита.
      exposeHeadRoute: false,
      schema: { querystring: cursorQuerySchema, response: { 200: feedResponseSchema } },
      config: { rateLimit: limitFeedRouteByUser() },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'feed.view');

      // Схема уже отклонила невалидный курсор; повторный разбор даёт значение.
      const { cursor } = request.query;
      const after = cursor === undefined ? undefined : (decodeCursor(cursor) ?? undefined);

      return feed.feedPage(recipientOf(actor), after);
    },
  );

  // FD-2. Точное число новых записей; «99+» показывает web. Лимита нет (R-13).
  app.get(
    '/api/feed/count',
    { exposeHeadRoute: false, schema: { response: { 200: feedCountResponseSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'feed.view');

      return { count: await feed.countNew(recipientOf(actor)) };
    },
  );

  // FD-3. Отметка просмотра; повтор и меньшее значение — 204 без изменений (R-5). Профиль удалён
  // одновременно (E-12) — 401: участия в семье уже нет (R-13). Ответ без тела.
  app.put(
    '/api/feed/viewed',
    {
      schema: { body: feedViewedInputSchema },
      config: { rateLimit: limitFeedRouteByUser() },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'feed.view');

      const marked = await feed.markViewed(recipientOf(actor), new Date(request.body.asOf));
      if (!marked) throw new AppError('UNAUTHENTICATED');
      // Только срок (R-11); ответ очистку не ждёт.
      feedMaintenance?.run();

      return reply.code(204).send();
    },
  );

  done();
};
