import {
  addWishesInputSchema,
  wishlistInputSchema,
  wishlistPoolResponseSchema,
  wishlistSchema,
  wishlistsResponseSchema,
  wishlistWishesResponseSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan, ownProfile } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { createWishlistRepository } from './repository.js';

// Вишлисты: specs/003-wishlists/contracts/api.md, L-1…L-10. Порядок в обработчике:
// requireActor → assertCan → ownProfile → формат параметра пути (isUuid, иначе 404) → репозиторий
// (C12, C19, R-2). Область — только ownProfile; фильтров доступа в обработчике нет.
const wishlistParamsSchema = z.object({ wishlistId: z.string() });

export const wishlistRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  const wishlists = createWishlistRepository(db);

  // L-1. Все вишлисты профиля актора (R-4).
  app.get(
    '/api/wishlists',
    { schema: { response: { 200: wishlistsResponseSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.view');

      return { wishlists: await wishlists.listWishlists(ownProfile(actor)) };
    },
  );

  // L-2. Тело проверяет схема роута до обработчика: невалидное — 400 и без сессии (R-2).
  // Поля вне схемы, включая familyId и ownerProfileId, отбрасываются (I-1).
  // eventId и newEvent — T067.
  app.post(
    '/api/wishlists',
    { schema: { body: wishlistInputSchema, response: { 201: wishlistSchema } } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.edit');

      const created = await wishlists.createWishlist(ownProfile(actor), {
        title: request.body.title,
      });

      return reply.code(201).send(created);
    },
  );

  // L-3. Чужой, несуществующий вишлист и не-UUID — один ответ 404 (R-2, FR-042).
  app.get(
    '/api/wishlists/:wishlistId',
    { schema: { params: wishlistParamsSchema, response: { 200: wishlistSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.view');

      const scope = ownProfile(actor);
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      const found = await wishlists.findWishlist(scope, wishlistId);
      if (!found) throw new AppError('NOT_FOUND');

      return found;
    },
  );

  // L-6. Первая страница желаний вишлиста по position (R-5); курсор — T073.
  app.get(
    '/api/wishlists/:wishlistId/wishes',
    { schema: { params: wishlistParamsSchema, response: { 200: wishlistWishesResponseSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.view');

      const scope = ownProfile(actor);
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      const page = await wishlists.listWishes(scope, wishlistId);
      if (!page) throw new AppError('NOT_FOUND');

      return page;
    },
  );

  // L-7. Тело проверяет схема роута: невалидное — 400 и без сессии. Желание вне области или
  // удалённое — 404, вишлист не меняется (AC-12). Ответ 204 без тела.
  app.post(
    '/api/wishlists/:wishlistId/wishes',
    { schema: { params: wishlistParamsSchema, body: addWishesInputSchema } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.edit');

      const scope = ownProfile(actor);
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      const added = await wishlists.addWishes(scope, wishlistId, request.body.wishIds);
      if (!added) throw new AppError('NOT_FOUND');

      return reply.code(204).send();
    },
  );

  // L-9. Пул для выбора с отметкой «уже в вишлисте»: читает пул — нужен и wishPool.view (R-1).
  // Первая страница W-1 F2; курсор — T073.
  app.get(
    '/api/wishlists/:wishlistId/pool',
    { schema: { params: wishlistParamsSchema, response: { 200: wishlistPoolResponseSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.view');
      assertCan(actor, 'wishPool.view');

      const scope = ownProfile(actor);
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      const page = await wishlists.poolPage(scope, wishlistId);
      if (!page) throw new AppError('NOT_FOUND');

      return page;
    },
  );

  done();
};
