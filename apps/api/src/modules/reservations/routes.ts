import {
  createReservationInputSchema,
  sharedReservationsResponseSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan, cancellableBy, recipientOf, reserverOf } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { createReservationRepository } from './repository.js';

// Брони: specs/010-reservations/contracts/api.md, SH-3, RS-1, RS-3. Порядок (C19): Origin (плагин) →
// схема тела → requireActor → assertCan → область authz → формат параметра пути (isUuid, иначе 404) →
// репозиторий. X-Profile-Id не читается: дарящий — вошедший взрослый (FR-002, ✅ Q-68).
const wishlistParamsSchema = z.object({ wishlistId: z.string() });
const reservationParamsSchema = z.object({ reservationId: z.string() });

export const reservationRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  const reservations = createReservationRepository(db);

  // SH-3. Только занятые желания, без страниц (R-5). Чужая бронь — taken без имени (FR-019); имена
  // для admin добавляет T071. Нет доступа, свой, несуществующий вишлист — один 404 (FR-010).
  app.get(
    '/api/shared-wishlists/:wishlistId/reservations',
    {
      schema: {
        params: wishlistParamsSchema,
        response: { 200: sharedReservationsResponseSchema },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'reservation.view');

      const scope = recipientOf(actor);
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      const taken = await reservations.listTaken(scope, wishlistId);
      if (!taken) throw new AppError('NOT_FOUND');

      return { reservations: taken };
    },
  );

  // RS-1. Повтор своей брони — 204 (FR-009). Желание не видно — один 404 (FR-010, FR-013). Занято —
  // 409 без имени и времени (FR-004).
  app.post(
    '/api/reservations',
    { schema: { body: createReservationInputSchema } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'reservation.create');

      const result = await reservations.reserve(reserverOf(actor), request.body.wishId);
      if (result === 'not_found') throw new AppError('NOT_FOUND');
      if (result === 'taken') throw new AppError('WISH_ALREADY_RESERVED');

      return reply.code(204).send();
    },
  );

  // RS-3. Любой отказ — один 404 (FR-036).
  app.delete(
    '/api/reservations/:reservationId',
    { schema: { params: reservationParamsSchema } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'reservation.cancel');

      const scope = cancellableBy(actor);
      const { reservationId } = request.params;
      if (!isUuid(reservationId)) throw new AppError('NOT_FOUND');

      if (!(await reservations.cancel(scope, reservationId))) throw new AppError('NOT_FOUND');

      return reply.code(204).send();
    },
  );

  done();
};
