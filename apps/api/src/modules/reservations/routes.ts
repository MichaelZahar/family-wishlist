import {
  createReservationInputSchema,
  myReservationsQuerySchema,
  myReservationsResponseSchema,
  SELECTED_PROFILE_HEADER,
  sharedReservationsResponseSchema,
  wishlistReservationsResponseSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import {
  assertCan,
  cancellableBy,
  childReservations,
  namedReservationsOf,
  recipientOf,
  reserverOf,
} from '../../authz/policy.js';
import { resolveSelectedProfile } from '../../authz/selected-profile.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { decodeCursor } from '../wishes/cursor.js';
import { createReservationRepository } from './repository.js';

// Брони: specs/010-reservations/contracts/api.md, SH-3, L-16, RS-1…RS-3;
// RS-4 — specs/011-gift-history/contracts/api.md. Порядок (C19): Origin (плагин) →
// схема тела или query → requireActor → assertCan → область authz → формат параметра пути (isUuid, иначе 404) →
// репозиторий. X-Profile-Id читает только L-16: дарящий — вошедший взрослый (FR-002, ✅ Q-68).
const wishlistParamsSchema = z.object({ wishlistId: z.string() });
const reservationParamsSchema = z.object({ reservationId: z.string() });

// RS-2, RS-4. Курсор — формат W-1 F2 (R-11); проверяет схема query до обработчика: невалидный — 400 и без
// сессии. Ошибка длины — единственная: invalid_format к ней не добавляется. Значение курсора в issue
// не попадает.
const MY_CURSOR_MAX = 128;
const myReservationsCursorSchema = myReservationsQuerySchema.superRefine(({ cursor }, ctx) => {
  if (cursor === undefined || cursor.length === 0 || cursor.length > MY_CURSOR_MAX) return;
  if (decodeCursor(cursor) === null) {
    ctx.addIssue({
      code: 'invalid_format',
      format: 'cursor',
      path: ['cursor'],
      message: 'Invalid cursor',
    });
  }
});

export const reservationRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  const reservations = createReservationRepository(db);

  // SH-3. Только занятые желания, без страниц (R-5). Имена дарящих — только в области
  // namedReservationsOf (admin, FR-017); иначе чужая бронь — taken без имени (FR-019). Нет доступа,
  // свой, несуществующий вишлист — один 404 (FR-010).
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

      const named = namedReservationsOf(actor);
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      const taken = named
        ? await reservations.listNamed(named, wishlistId)
        : await reservations.listTaken(recipientOf(actor), wishlistId);
      if (!taken) throw new AppError('NOT_FOUND');

      return { reservations: taken };
    },
  );

  // L-16. Занятые желания вишлиста выбранного ребёнка с именами (FR-018). Свой профиль — 404 до
  // поиска вишлиста: владелец броней не видит (C13, FR-012).
  app.get(
    '/api/wishlists/:wishlistId/reservations',
    {
      schema: {
        params: wishlistParamsSchema,
        response: { 200: wishlistReservationsResponseSchema },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'reservation.view');

      const scope = childReservations(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      if (!scope) throw new AppError('NOT_FOUND');
      const { wishlistId } = request.params;
      if (!isUuid(wishlistId)) throw new AppError('NOT_FOUND');

      const taken = await reservations.listNamedOfChild(scope, wishlistId);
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

  // RS-2. «Мои брони» (FR-038…FR-044): только активные брони актора, в любом состоянии желания.
  app.get(
    '/api/reservations',
    {
      schema: {
        querystring: myReservationsCursorSchema,
        response: { 200: myReservationsResponseSchema },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'reservation.viewOwn');

      // Схема уже отклонила невалидный курсор; повторный разбор даёт значение.
      const { cursor } = request.query;
      const after = cursor === undefined ? undefined : (decodeCursor(cursor) ?? undefined);

      return reservations.listOwn(reserverOf(actor), after);
    },
  );

  // RS-4. «Подаренные» (F9 FR-036, FR-037): порядок, страницы и отказы — как у RS-2.
  app.get(
    '/api/reservations/gifted',
    {
      schema: {
        querystring: myReservationsCursorSchema,
        response: { 200: myReservationsResponseSchema },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'reservation.viewOwn');

      // Схема уже отклонила невалидный курсор; повторный разбор даёт значение.
      const { cursor } = request.query;
      const after = cursor === undefined ? undefined : (decodeCursor(cursor) ?? undefined);

      return reservations.listOwnGifted(reserverOf(actor), after);
    },
  );

  // RS-3. Своя бронь или чужая гостевая в области cancellableBy (FR-007, FR-035). Любой отказ — один
  // 404 (FR-036).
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
