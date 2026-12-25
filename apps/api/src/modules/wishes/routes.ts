import {
  SELECTED_PROFILE_HEADER,
  wishInputSchema,
  wishPoolQuerySchema,
  wishPoolResponseSchema,
  wishSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan, poolScope } from '../../authz/policy.js';
import { resolveSelectedProfile } from '../../authz/selected-profile.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { limitFeedRouteByUser } from '../../plugins/rate-limit.js';
import type { ChangeQueue } from '../feed/change-queue.js';
import type { FeedMaintenance } from '../feed/maintenance.js';
import type { FeedLimits } from '../feed/record.js';
import { decodeCursor } from './cursor.js';
import { createWishRepository } from './repository.js';

// Пул желаний: specs/002-wish-pool/contracts/api.md, W-1…W-5. Порядок в обработчике:
// requireActor → assertCan → resolveSelectedProfile (X-Profile-Id, иначе 404; F8 R-2, R-3) →
// репозиторий (C12, C19, R-2). Область — только poolScope выбранного профиля.
// W-4 и W-5 после assertCan ждут очереди изменений пользователя, resolveSelectedProfile и поиск — внутри
// неё (F14 FR-045, R-20).
// Формат wishId проверяется в обработчике после assertCan (C19): не-UUID — 404, как чужое желание.
const wishParamsSchema = z.object({ wishId: z.string() });

// W-1. Курсор проверяет схема query до обработчика: невалидный — 400 и без сессии (R-2, R-3).
// Ошибка длины (too_big) — единственная: invalid_format к ней не добавляется. Значение курсора
// в issue не попадает. Та же схема — query L-9 F4 (specs/003-wishlists/research.md, R-15).
const POOL_CURSOR_MAX = 128;
export const poolQuerySchema = wishPoolQuerySchema.superRefine(({ cursor }, ctx) => {
  if (cursor === undefined || cursor.length === 0 || cursor.length > POOL_CURSOR_MAX) return;
  if (decodeCursor(cursor) === null) {
    ctx.addIssue({
      code: 'invalid_format',
      format: 'cursor',
      path: ['cursor'],
      message: 'Invalid cursor',
    });
  }
});

export const wishRoutes: FastifyPluginCallbackZod<{
  db: Db;
  changeQueue: ChangeQueue;
  feedLimits?: FeedLimits | undefined;
  feedMaintenance?: FeedMaintenance | undefined;
}> = (app, { db, changeQueue, feedLimits, feedMaintenance }, done) => {
  // Очистка ленты (F14 R-11) — после COMMIT каждой W-4 и W-5: срок всегда, предел — для получателей, которым
  // добавлены строки (список может быть пуст). Ответ её не ждёт.
  const wishes = createWishRepository(db, feedLimits);

  // W-1. Без cursor — первая страница; с cursor — продолжение после желания курсора (FR-017).
  app.get(
    '/api/wishes',
    { schema: { querystring: poolQuerySchema, response: { 200: wishPoolResponseSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishPool.view');

      const scope = poolScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      const { cursor } = request.query;
      // Схема уже отклонила невалидный курсор; повторный разбор даёт значение.
      const after = cursor === undefined ? undefined : (decodeCursor(cursor) ?? undefined);

      return wishes.listPage(scope, after);
    },
  );

  // W-2. Тело проверяет схема роута до обработчика: невалидное тело — 400 и без сессии (R-2).
  // Поля вне схемы, включая familyId и ownerProfileId, отбрасываются.
  app.post(
    '/api/wishes',
    { schema: { body: wishInputSchema, response: { 201: wishSchema } } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishPool.edit');

      const scope = poolScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      const created = await wishes.createWish(scope, request.body);

      return reply.code(201).send(created);
    },
  );

  // W-3. Чужое, удалённое, несуществующее желание и не-UUID — один ответ 404 NOT_FOUND (R-2, R-18).
  app.get(
    '/api/wishes/:wishId',
    { schema: { params: wishParamsSchema, response: { 200: wishSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishPool.view');

      const scope = poolScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      const { wishId } = request.params;
      if (!isUuid(wishId)) throw new AppError('NOT_FOUND');

      const found = await wishes.findWish(scope, wishId);
      if (!found) throw new AppError('NOT_FOUND');

      return found;
    },
  );

  // W-4. Полная замена полей (R-10). Тело проверяет схема роута: невалидное — 400 и без сессии.
  // Лимит W-4 и W-5 — 60 в минуту на пользователя у каждого роута (F14 FR-044).
  // Чужое, удалённое, несуществующее желание и не-UUID — один ответ 404 (R-2, R-18).
  app.put(
    '/api/wishes/:wishId',
    {
      schema: { params: wishParamsSchema, body: wishInputSchema, response: { 200: wishSchema } },
      config: { rateLimit: limitFeedRouteByUser() },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishPool.edit');

      const updated = await changeQueue.run(actor.userId, async () => {
        const scope = poolScope(
          await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
        );
        const { wishId } = request.params;
        if (!isUuid(wishId)) throw new AppError('NOT_FOUND');

        return wishes.updateWish(scope, wishId, request.body);
      });
      if (!updated) throw new AppError('NOT_FOUND');
      feedMaintenance?.run(updated.recipients);

      return updated.wish;
    },
  );

  // W-5. Мягкое удаление (D-09); повторное — 404 (FR-024). Ответ 204 без тела.
  app.delete(
    '/api/wishes/:wishId',
    {
      schema: { params: wishParamsSchema },
      config: { rateLimit: limitFeedRouteByUser() },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishPool.edit');

      const recipients = await changeQueue.run(actor.userId, async () => {
        const scope = poolScope(
          await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
        );
        const { wishId } = request.params;
        if (!isUuid(wishId)) throw new AppError('NOT_FOUND');

        return wishes.deleteWish(scope, wishId);
      });
      if (!recipients) throw new AppError('NOT_FOUND');
      feedMaintenance?.run(recipients);

      return reply.code(204).send();
    },
  );
  done();
};
