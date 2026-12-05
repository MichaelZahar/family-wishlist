import {
  wishInputSchema,
  wishPoolQuerySchema,
  wishPoolResponseSchema,
  wishSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan, ownPool } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { createWishRepository } from './repository.js';

// Пул желаний: specs/002-wish-pool/contracts/api.md, W-1…W-5. Порядок в обработчике:
// requireActor → assertCan → ownPool → репозиторий (C12, C19, R-2). Область — только ownPool.
// Формат wishId проверяется в обработчике после assertCan (C19): не-UUID — 404, как чужое желание.
const wishParamsSchema = z.object({ wishId: z.string() });

export const wishRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  const wishes = createWishRepository(db);

  // W-1. Первая страница; продолжение по cursor — US5 (T048).
  app.get(
    '/api/wishes',
    { schema: { querystring: wishPoolQuerySchema, response: { 200: wishPoolResponseSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishPool.view');

      return wishes.listPage(ownPool(actor));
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

      const created = await wishes.createWish(ownPool(actor), request.body);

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

      const scope = ownPool(actor);
      const { wishId } = request.params;
      if (!isUuid(wishId)) throw new AppError('NOT_FOUND');

      const found = await wishes.findWish(scope, wishId);
      if (!found) throw new AppError('NOT_FOUND');

      return found;
    },
  );
  done();
};
