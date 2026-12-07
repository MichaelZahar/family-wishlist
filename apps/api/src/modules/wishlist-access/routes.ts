import { shareWishlistInputSchema, wishlistAccessSchema } from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan, ownProfile } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { createWishlistAccessRepository } from './repository.js';

// Доступ к вишлисту: specs/006-wishlist-access/contracts/api.md, L-11…L-13. Порядок (R-3, C19):
// Origin (плагин) → схема тела → requireActor → assertCan → ownProfile → формат параметров пути
// (isUuid, иначе 404) → репозиторий. Область — только ownProfile: получатель, член семьи без
// доступа и admin без владения вишлист не находят — 404 (✅ Q-64, AC-8). Фильтров доступа
// в обработчике нет (C12, R-2).
const wishlistParamsSchema = z.object({ wishlistId: z.string() });
const shareParamsSchema = z.object({ wishlistId: z.string(), profileId: z.string() });

export const wishlistAccessRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  const access = createWishlistAccessRepository(db);

  // L-11. Получатели и признак активной ссылки; только владелец (FR-002).
  app.get(
    '/api/wishlists/:wishlistId/access',
    { schema: { params: wishlistParamsSchema, response: { 200: wishlistAccessSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlistAccess.view');

      const scope = ownProfile(actor);
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      const found = await access.getAccess(scope, wishlistId);
      if (!found) throw new AppError('NOT_FOUND');

      return found;
    },
  );

  // L-12. Тело проверяет схема роута до обработчика: невалидное — 400 и без сессии (R-3).
  // Недопустимый получатель — 404, ни один доступ не создан (FR-005, R-8). Ответ 204 без тела.
  app.post(
    '/api/wishlists/:wishlistId/shares',
    { schema: { params: wishlistParamsSchema, body: shareWishlistInputSchema } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlistShare.edit');

      const scope = ownProfile(actor);
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      if (!(await access.shareWishlist(scope, wishlistId, request.body.profileIds))) {
        throw new AppError('NOT_FOUND');
      }

      return reply.code(204).send();
    },
  );

  // L-13. Профиль не получатель этого вишлиста, вишлист вне области, не-UUID — 404 (R-8).
  // Подтверждения нет (Clarifications). Ответ 204 без тела.
  app.delete(
    '/api/wishlists/:wishlistId/shares/:profileId',
    { schema: { params: shareParamsSchema } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlistShare.edit');

      const scope = ownProfile(actor);
      const { wishlistId, profileId } = request.params;
      if (!isUuid(wishlistId) || !isUuid(profileId)) throw new AppError('NOT_FOUND');

      if (!(await access.unshareWishlist(scope, wishlistId, profileId))) {
        throw new AppError('NOT_FOUND');
      }

      return reply.code(204).send();
    },
  );

  done();
};
