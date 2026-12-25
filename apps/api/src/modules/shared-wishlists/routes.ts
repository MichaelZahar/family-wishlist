import {
  recipientWishlistPageSchema,
  sharedWishlistsQuerySchema,
  sharedWishlistsResponseSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan, recipientOf } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { decodeCursor } from '../wishes/cursor.js';
import { decodePositionCursor } from '../wishlists/cursor.js';
import { wishesQuerySchema } from '../wishlists/routes.js';
import { recipientWishlistPage } from './page.js';
import { createSharedWishlistRepository } from './repository.js';

// «Открытые мне»: specs/006-wishlist-access/contracts/api.md, SH-1, SH-2;
// SH-4 — specs/011-gift-history/contracts/api.md. Порядок (R-3, C19):
// requireActor → assertCan → recipientOf → формат параметра пути (isUuid, иначе 404) → поиск
// в области. Область — только recipientOf: владелец, член семьи без доступа и admin без доступа
// вишлист не находят — 404 (✅ Q-64). Фильтров доступа в обработчике нет (C12, R-2).
// Ответы — только схемы получателя (R-12).
const wishlistParamsSchema = z.object({ wishlistId: z.string() });

// SH-1, SH-4. Курсор — формат W-1 F2 (R-11); проверяет схема query до обработчика: невалидный — 400
// и без сессии (R-3). Ошибка длины (too_big) — единственная: invalid_format к ней не добавляется.
// Значение курсора в issue не попадает. SH-2 — схема query L-6 F4 (wishesQuerySchema).
const SHARED_CURSOR_MAX = 128;
const sharedQuerySchema = sharedWishlistsQuerySchema.superRefine(({ cursor }, ctx) => {
  if (cursor === undefined || cursor.length === 0 || cursor.length > SHARED_CURSOR_MAX) return;
  if (decodeCursor(cursor) === null) {
    ctx.addIssue({
      code: 'invalid_format',
      format: 'cursor',
      path: ['cursor'],
      message: 'Invalid cursor',
    });
  }
});

export const sharedWishlistRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  const shared = createSharedWishlistRepository(db);

  // SH-1. Без cursor — первая страница; с cursor — продолжение после вишлиста курсора (FR-036).
  // Пусто — { wishlists: [], nextCursor: null } (FR-009).
  app.get(
    '/api/shared-wishlists',
    {
      schema: {
        querystring: sharedQuerySchema,
        response: { 200: sharedWishlistsResponseSchema },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.view');

      // Схема уже отклонила невалидный курсор; повторный разбор даёт значение.
      const { cursor } = request.query;
      const after = cursor === undefined ? undefined : (decodeCursor(cursor) ?? undefined);

      return shared.listShared(recipientOf(actor), after);
    },
  );

  // SH-4. Архив «Открытые мне» (F9 FR-026): порядок отказов — как у SH-1.
  app.get(
    '/api/shared-wishlists/archive',
    {
      schema: {
        querystring: sharedQuerySchema,
        response: { 200: sharedWishlistsResponseSchema },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.view');

      // Схема уже отклонила невалидный курсор; повторный разбор даёт значение.
      const { cursor } = request.query;
      const after = cursor === undefined ? undefined : (decodeCursor(cursor) ?? undefined);

      return shared.listSharedArchived(recipientOf(actor), after);
    },
  );

  // SH-2. Страница желаний открытого вишлиста (FR-010…FR-015, FR-036).
  app.get(
    '/api/shared-wishlists/:wishlistId',
    {
      schema: {
        params: wishlistParamsSchema,
        querystring: wishesQuerySchema,
        response: { 200: recipientWishlistPageSchema },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.view');

      const scope = recipientOf(actor);
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      // Схема уже отклонила невалидный курсор; повторный разбор даёт значение.
      const { cursor } = request.query;
      const after = cursor === undefined ? undefined : (decodePositionCursor(cursor) ?? undefined);

      const page = await recipientWishlistPage(db, scope, wishlistId, after);
      if (!page) throw new AppError('NOT_FOUND');

      return page;
    },
  );

  done();
};
