import {
  addWishesInputSchema,
  archivedWishlistsQuerySchema,
  archivedWishlistsResponseSchema,
  SELECTED_PROFILE_HEADER,
  wishlistInputSchema,
  wishlistPoolResponseSchema,
  wishlistSchema,
  wishlistsResponseSchema,
  wishlistWishesQuerySchema,
  wishlistWishesResponseSchema,
  wishWishlistsResponseSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan, profileScope } from '../../authz/policy.js';
import { resolveSelectedProfile } from '../../authz/selected-profile.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { limitFeedRouteByUser } from '../../plugins/rate-limit.js';
import type { ChangeQueue } from '../feed/change-queue.js';
import type { FeedMaintenance } from '../feed/maintenance.js';
import type { FeedLimits } from '../feed/record.js';
import { decodeCursor } from '../wishes/cursor.js';
import { poolQuerySchema } from '../wishes/routes.js';
import { decodePositionCursor } from './cursor.js';
import { createWishlistRepository, type WishlistInputValues } from './repository.js';

// Вишлисты: specs/003-wishlists/contracts/api.md, L-1…L-10; L-17 — specs/011-gift-history. Порядок в обработчике:
// requireActor → assertCan → resolveSelectedProfile (X-Profile-Id, иначе 404; F8 R-2, R-3) →
// формат параметра пути (isUuid, иначе 404) → репозиторий (C12, C19, R-2). Область — только
// profileScope выбранного профиля; фильтров доступа в обработчике нет. L-5, L-7 и L-8 после assertCan
// ждут очереди изменений пользователя, остальные шаги — внутри неё (F14 FR-045, R-20).
const wishlistParamsSchema = z.object({ wishlistId: z.string() });
const wishlistWishParamsSchema = z.object({ wishlistId: z.string(), wishId: z.string() });
const wishParamsSchema = z.object({ wishId: z.string() });

// L-6 и G-1 F5. Курсор проверяет схема query до обработчика: невалидный — 400 и без сессии
// (R-2, R-5).
// Ошибка длины (too_big) — единственная: invalid_format к ней не добавляется. Значение курсора
// в issue не попадает.
const WISHES_CURSOR_MAX = 32;
export const wishesQuerySchema = wishlistWishesQuerySchema.superRefine(({ cursor }, ctx) => {
  if (cursor === undefined || cursor.length === 0 || cursor.length > WISHES_CURSOR_MAX) return;
  if (decodePositionCursor(cursor) === null) {
    ctx.addIssue({
      code: 'invalid_format',
      format: 'cursor',
      path: ['cursor'],
      message: 'Invalid cursor',
    });
  }
});

// L-17. Курсор — формат W-1 F2, как у SH-1: невалидный — 400 и без сессии, ошибка длины — единственная.
const ARCHIVE_CURSOR_MAX = 128;
const archiveQuerySchema = archivedWishlistsQuerySchema.superRefine(({ cursor }, ctx) => {
  if (cursor === undefined || cursor.length === 0 || cursor.length > ARCHIVE_CURSOR_MAX) return;
  if (decodeCursor(cursor) === null) {
    ctx.addIssue({
      code: 'invalid_format',
      format: 'cursor',
      path: ['cursor'],
      message: 'Invalid cursor',
    });
  }
});

// Тело L-2, L-4 → значения репозитория; лишние поля схема уже отбросила.
function wishlistValues(body: z.output<typeof wishlistInputSchema>): WishlistInputValues {
  return { title: body.title, eventId: body.eventId, newEvent: body.newEvent };
}

export const wishlistRoutes: FastifyPluginCallbackZod<{
  db: Db;
  changeQueue: ChangeQueue;
  feedLimits?: FeedLimits | undefined;
  feedMaintenance?: FeedMaintenance | undefined;
}> = (app, { db, changeQueue, feedLimits, feedMaintenance }, done) => {
  // Очистка ленты (F14 R-11) — после COMMIT каждой L-7 и L-8: срок всегда, предел — для получателей, которым
  // добавлены строки (список может быть пуст). Ответ её не ждёт.
  const wishlists = createWishlistRepository(db, feedLimits);

  // L-1. Активные вишлисты профиля актора (R-4; F9 FR-026).
  app.get(
    '/api/wishlists',
    { schema: { response: { 200: wishlistsResponseSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.view');

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );

      return { wishlists: await wishlists.listWishlists(scope) };
    },
  );

  // L-17 (F9 FR-026). Архив выбранного профиля, новые дни архива первыми. Без cursor — первая страница.
  app.get(
    '/api/wishlists/archive',
    {
      schema: {
        querystring: archiveQuerySchema,
        response: { 200: archivedWishlistsResponseSchema },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.view');

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      // Схема уже отклонила невалидный курсор; повторный разбор даёт значение.
      const { cursor } = request.query;
      const after = cursor === undefined ? undefined : (decodeCursor(cursor) ?? undefined);

      return wishlists.listArchived(scope, after);
    },
  );

  // L-2. Тело проверяет схема роута до обработчика: невалидное — 400 и без сессии (R-2).
  // Поля вне схемы, включая familyId и ownerProfileId, отбрасываются (I-1).
  // newEvent создаёт событие — нужно и event.edit (R-1, R-10).
  app.post(
    '/api/wishlists',
    { schema: { body: wishlistInputSchema, response: { 201: wishlistSchema } } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.edit');
      if (request.body.newEvent !== undefined) assertCan(actor, 'event.edit');

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      const created = await wishlists.createWishlist(scope, wishlistValues(request.body));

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

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      const found = await wishlists.findWishlist(scope, wishlistId);
      if (!found) throw new AppError('NOT_FOUND');

      return found;
    },
  );

  // L-4. Тело проверяет схема роута до обработчика: невалидное — 400 и без сессии (R-2).
  // Полная замена: без eventId и newEvent вишлист отвязывается от события (FR-036).
  // createdAt и место в списке не меняются (FR-023). В архиве — 409 WISHLIST_ARCHIVED, как у L-7 и L-8 (F9). newEvent — нужно и event.edit (R-1, R-10).
  app.put(
    '/api/wishlists/:wishlistId',
    {
      schema: {
        params: wishlistParamsSchema,
        body: wishlistInputSchema,
        response: { 200: wishlistSchema },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.edit');
      if (request.body.newEvent !== undefined) assertCan(actor, 'event.edit');

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      const updated = await wishlists.updateWishlist(
        scope,
        wishlistId,
        wishlistValues(request.body),
      );
      if (!updated) throw new AppError('NOT_FOUND');

      return updated;
    },
  );

  // L-5. Вишлист и состав удаляются, желания остаются (R-11). Ответ 204 без тела.
  // Лимит L-5, L-7 и L-8 — 60 в минуту на пользователя у каждого роута (F14 FR-044).
  app.delete(
    '/api/wishlists/:wishlistId',
    {
      schema: { params: wishlistParamsSchema },
      config: { rateLimit: limitFeedRouteByUser() },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.edit');

      const deleted = await changeQueue.run(actor.userId, async () => {
        const scope = profileScope(
          await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
        );
        const { wishlistId } = request.params;
        if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

        return wishlists.deleteWishlist(scope, wishlistId);
      });
      if (!deleted) throw new AppError('NOT_FOUND');

      return reply.code(204).send();
    },
  );

  // L-6. Страница желаний вишлиста по position (R-5): без cursor — первая, с cursor — после него.
  app.get(
    '/api/wishlists/:wishlistId/wishes',
    {
      schema: {
        params: wishlistParamsSchema,
        querystring: wishesQuerySchema,
        response: { 200: wishlistWishesResponseSchema },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.view');

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      // Схема уже отклонила невалидный курсор; повторный разбор даёт значение.
      const { cursor } = request.query;
      const after = cursor === undefined ? undefined : (decodePositionCursor(cursor) ?? undefined);

      const page = await wishlists.listWishes(scope, wishlistId, after);
      if (!page) throw new AppError('NOT_FOUND');

      return page;
    },
  );

  // L-7. Тело проверяет схема роута: невалидное — 400 и без сессии. Желание вне области или
  // удалённое — 404, вишлист не меняется (AC-12). Ответ 204 без тела.
  app.post(
    '/api/wishlists/:wishlistId/wishes',
    {
      schema: { params: wishlistParamsSchema, body: addWishesInputSchema },
      config: { rateLimit: limitFeedRouteByUser() },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.edit');

      const recipients = await changeQueue.run(actor.userId, async () => {
        const scope = profileScope(
          await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
        );
        const { wishlistId } = request.params;
        if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

        return wishlists.addWishes(scope, wishlistId, request.body.wishIds);
      });
      if (!recipients) throw new AppError('NOT_FOUND');
      feedMaintenance?.run(recipients);

      return reply.code(204).send();
    },
  );

  // L-8. Строка состава удаляется, желание остаётся в пуле и других вишлистах (FR-016).
  // Желание не в вишлисте, удалённое или чужое — 404 (R-12). Ответ 204 без тела.
  app.delete(
    '/api/wishlists/:wishlistId/wishes/:wishId',
    {
      schema: { params: wishlistWishParamsSchema },
      config: { rateLimit: limitFeedRouteByUser() },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.edit');

      const recipients = await changeQueue.run(actor.userId, async () => {
        const scope = profileScope(
          await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
        );
        const { wishlistId, wishId } = request.params;
        if (!isUuid(wishlistId) || !isUuid(wishId)) throw new AppError('NOT_FOUND');

        return wishlists.removeWish(scope, wishlistId, wishId);
      });
      if (!recipients) throw new AppError('NOT_FOUND');
      feedMaintenance?.run(recipients);

      return reply.code(204).send();
    },
  );

  // L-9. Пул для выбора с отметкой «уже в вишлисте»: читает пул — нужен и wishPool.view (R-1).
  // Курсор, порядок и ошибки курсора — W-1 F2 (R-15).
  app.get(
    '/api/wishlists/:wishlistId/pool',
    {
      schema: {
        params: wishlistParamsSchema,
        querystring: poolQuerySchema,
        response: { 200: wishlistPoolResponseSchema },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.view');
      assertCan(actor, 'wishPool.view');

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      // Схема уже отклонила невалидный курсор; повторный разбор даёт значение.
      const { cursor } = request.query;
      const after = cursor === undefined ? undefined : (decodeCursor(cursor) ?? undefined);

      const page = await wishlists.poolPage(scope, wishlistId, after);
      if (!page) throw new AppError('NOT_FOUND');

      return page;
    },
  );

  // L-10. Вишлисты актора, в которые входит желание (R-14): читает пул — нужен и wishPool.view.
  // Удалённое, чужое желание и не-UUID — 404.
  app.get(
    '/api/wishes/:wishId/wishlists',
    { schema: { params: wishParamsSchema, response: { 200: wishWishlistsResponseSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlist.view');
      assertCan(actor, 'wishPool.view');

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      const { wishId } = request.params;
      if (!isUuid(wishId)) throw new AppError('NOT_FOUND');

      const wishlistIds = await wishlists.wishlistIdsOfWish(scope, wishId);
      if (!wishlistIds) throw new AppError('NOT_FOUND');

      return { wishlistIds };
    },
  );

  done();
};
