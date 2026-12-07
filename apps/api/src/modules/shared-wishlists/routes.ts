import { sharedWishlistPageSchema, sharedWishlistsResponseSchema } from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan, recipientOf } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { recipientWishlistPage } from './page.js';
import { createSharedWishlistRepository } from './repository.js';

// «Открытые мне»: specs/006-wishlist-access/contracts/api.md, SH-1, SH-2. Порядок (R-3, C19):
// requireActor → assertCan → recipientOf → формат параметра пути (isUuid, иначе 404) → поиск
// в области. Область — только recipientOf: владелец, член семьи без доступа и admin без доступа
// вишлист не находят — 404 (✅ Q-64). Фильтров доступа в обработчике нет (C12, R-2).
// Ответы — только схемы получателя (R-12).
const wishlistParamsSchema = z.object({ wishlistId: z.string() });

export const sharedWishlistRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  const shared = createSharedWishlistRepository(db);

  // SH-1. Пусто — { wishlists: [], nextCursor: null } (FR-009).
  app.get(
    '/api/shared-wishlists',
    { schema: { response: { 200: sharedWishlistsResponseSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.view');

      return shared.listShared(recipientOf(actor));
    },
  );

  // SH-2. Первая страница желаний открытого вишлиста (FR-010…FR-015).
  app.get(
    '/api/shared-wishlists/:wishlistId',
    { schema: { params: wishlistParamsSchema, response: { 200: sharedWishlistPageSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.view');

      const scope = recipientOf(actor);
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      const page = await recipientWishlistPage(db, scope, wishlistId);
      if (!page) throw new AppError('NOT_FOUND');

      return page;
    },
  );

  done();
};
