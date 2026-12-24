import {
  eventInputSchema,
  eventSchema,
  eventsResponseSchema,
  SELECTED_PROFILE_HEADER,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan, profileScope } from '../../authz/policy.js';
import { resolveSelectedProfile } from '../../authz/selected-profile.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { isPastOneTime } from './dates.js';
import { createEventRepository, customFieldError } from './repository.js';

// События: specs/003-wishlists/contracts/api.md, EV-1…EV-5. Порядок в обработчике:
// requireActor → assertCan → resolveSelectedProfile (X-Profile-Id, иначе 404; F8 R-2, R-3) →
// формат параметра пути (isUuid, иначе 404) → репозиторий → проверка даты (400) → лимит (409)
// (C12, C19, R-2). Область — только profileScope выбранного профиля.
// Тело проверяет схема роута до обработчика: невалидное — 400 и без сессии; поля вне схемы,
// включая familyId и profileId, отбрасываются (I-1).
const eventParamsSchema = z.object({ eventId: z.string() });

export const eventRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  const events = createEventRepository(db);

  // EV-1. Все события профиля актора (R-4).
  app.get(
    '/api/events',
    { schema: { response: { 200: eventsResponseSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'event.view');

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );

      return { events: await events.listEvents(scope) };
    },
  );

  // EV-2. Разовое событие с датой раньше «сегодня» в UTC−12 — 400 (D-16, R-8); при 50 — 409.
  app.post(
    '/api/events',
    { schema: { body: eventInputSchema, response: { 201: eventSchema } } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'event.edit');

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      if (isPastOneTime(request.body, new Date())) throw customFieldError('date');

      return reply.code(201).send(await events.createEvent(scope, request.body));
    },
  );

  // EV-3. Чужое, несуществующее событие и не-UUID — один ответ 404 (R-2, FR-042).
  app.get(
    '/api/events/:eventId',
    { schema: { params: eventParamsSchema, response: { 200: eventSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'event.view');

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      const { eventId } = request.params;
      if (!isUuid(eventId)) throw new AppError('NOT_FOUND');

      const found = await events.findEvent(scope, eventId);
      if (!found) throw new AppError('NOT_FOUND');

      return found;
    },
  );

  // EV-4. Полная замена; id и createdAt прежние. Правило даты — rejectsEventDate (R-8).
  app.put(
    '/api/events/:eventId',
    {
      schema: { params: eventParamsSchema, body: eventInputSchema, response: { 200: eventSchema } },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'event.edit');

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      const { eventId } = request.params;
      if (!isUuid(eventId)) throw new AppError('NOT_FOUND');

      const updated = await events.updateEvent(scope, eventId, request.body, new Date());
      if (!updated) throw new AppError('NOT_FOUND');

      return updated;
    },
  );

  // EV-5. У привязанных вишлистов event становится null (ON DELETE SET NULL, R-11). Ответ 204.
  app.delete(
    '/api/events/:eventId',
    { schema: { params: eventParamsSchema } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'event.edit');

      const scope = profileScope(
        await resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER]),
      );
      const { eventId } = request.params;
      if (!isUuid(eventId)) throw new AppError('NOT_FOUND');

      if (!(await events.deleteEvent(scope, eventId))) throw new AppError('NOT_FOUND');

      return reply.code(204).send();
    },
  );

  done();
};
