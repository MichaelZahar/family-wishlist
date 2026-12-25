import {
  SELECTED_PROFILE_HEADER,
  shareLinkCreatedSchema,
  shareWishlistInputSchema,
  wishlistAccessSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan, profileScope } from '../../authz/policy.js';
import { resolveSelectedProfile } from '../../authz/selected-profile.js';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { limitFeedRouteByUser, limitShareLinkByUser } from '../../plugins/rate-limit.js';
import type { ChangeQueue } from '../feed/change-queue.js';
import type { FeedLimits } from '../feed/record.js';
import { generateToken, hashToken } from '../invitations/token.js';
import { createWishlistAccessRepository } from './repository.js';

// Доступ к вишлисту: specs/006-wishlist-access/contracts/api.md, L-11…L-15. Порядок (R-3, C19):
// Origin (плагин) → схема тела → лимит (L-12…L-14, preHandler) → requireActor → assertCan →
// resolveSelectedProfile (X-Profile-Id, иначе 404; F8 R-2, R-3) → формат параметров пути (isUuid,
// иначе 404) → репозиторий. Область — только profileScope выбранного профиля: получатель, член семьи без
// доступа и admin без владения вишлист не находят — 404 (✅ Q-64, AC-8). Фильтров доступа
// в обработчике нет (C12, R-2). L-12 и L-13 после assertCan ждут очереди изменений пользователя,
// остальные шаги — внутри неё (F14 FR-045, R-20).
const wishlistParamsSchema = z.object({ wishlistId: z.string() });
const shareParamsSchema = z.object({ wishlistId: z.string(), profileId: z.string() });

// L-14: 30 выпусков в час на пользователя, без сессии — на адрес клиента (✅ S-8, R-13).
const LINK_ISSUE_LIMIT = limitShareLinkByUser(30, '1 hour');

export const wishlistAccessRoutes: FastifyPluginCallbackZod<{
  db: Db;
  config: Pick<Config, 'appUrl'>;
  changeQueue: ChangeQueue;
  feedLimits?: FeedLimits | undefined;
}> = (app, { db, config, changeQueue, feedLimits }, done) => {
  const access = createWishlistAccessRepository(db, feedLimits);

  // L-11. Получатели и признак активной ссылки; только владелец (FR-002).
  app.get(
    '/api/wishlists/:wishlistId/access',
    { schema: { params: wishlistParamsSchema, response: { 200: wishlistAccessSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlistAccess.view');

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      const found = await access.getAccess(scope, wishlistId);
      if (!found) throw new AppError('NOT_FOUND');

      return found;
    },
  );

  // L-12. Тело проверяет схема роута до обработчика: невалидное — 400 и без сессии (R-3).
  // Лимит L-12 и L-13 — 60 в минуту на пользователя у каждого роута (F14 FR-044).
  // Недопустимый получатель — 404, ни один доступ не создан (FR-005, R-8). Ответ 204 без тела.
  app.post(
    '/api/wishlists/:wishlistId/shares',
    {
      schema: { params: wishlistParamsSchema, body: shareWishlistInputSchema },
      config: { rateLimit: limitFeedRouteByUser() },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlistShare.edit');

      const shared = await changeQueue.run(actor.userId, async () => {
        const scope = profileScope(
          await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
        );
        const { wishlistId } = request.params;
        if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

        return access.shareWishlist(scope, wishlistId, request.body.profileIds);
      });
      if (!shared) throw new AppError('NOT_FOUND');

      return reply.code(204).send();
    },
  );

  // L-13. Профиль не получатель этого вишлиста, вишлист вне области, не-UUID — 404 (R-8).
  // Подтверждения нет (Clarifications). Ответ 204 без тела.
  app.delete(
    '/api/wishlists/:wishlistId/shares/:profileId',
    {
      schema: { params: shareParamsSchema },
      config: { rateLimit: limitFeedRouteByUser() },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'wishlistShare.edit');

      const unshared = await changeQueue.run(actor.userId, async () => {
        const scope = profileScope(
          await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
        );
        const { wishlistId, profileId } = request.params;
        if (!isUuid(wishlistId) || !isUuid(profileId)) throw new AppError('NOT_FOUND');

        return access.unshareWishlist(scope, wishlistId, profileId);
      });
      if (!unshared) throw new AppError('NOT_FOUND');

      return reply.code(204).send();
    },
  );

  // L-14. Активная ссылка отзывается, выпускается новая (R-4, R-9). Схемы тела нет: тело
  // игнорируется, 400 даёт только разбор JSON (N-2). Токен — только в ответе, один раз (FR-017);
  // в БД — хеш (I-4).
  app.post(
    '/api/wishlists/:wishlistId/link',
    {
      schema: { params: wishlistParamsSchema, response: { 201: shareLinkCreatedSchema } },
      config: { rateLimit: LINK_ISSUE_LIMIT },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'shareLink.edit');

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      const token = generateToken();
      if (!(await access.issueLink(scope, wishlistId, hashToken(token)))) {
        throw new AppError('NOT_FOUND');
      }

      return reply.code(201).send({ url: `${config.appUrl}/s#${token}` });
    },
  );

  // L-15. Отзыв активной ссылки; её нет — 204, состояние не меняется (Edge Cases). Ответ без тела.
  app.delete(
    '/api/wishlists/:wishlistId/link',
    { schema: { params: wishlistParamsSchema } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'shareLink.edit');

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      if (!(await access.revokeLink(scope, wishlistId))) throw new AppError('NOT_FOUND');

      return reply.code(204).send();
    },
  );

  done();
};
