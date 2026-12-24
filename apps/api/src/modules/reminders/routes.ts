import {
  hideReminderInputSchema,
  remindersQuerySchema,
  remindersResponseSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan, recipientOf } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { limitReminderHideByUser } from '../../plugins/rate-limit.js';
import { createReminderRepository } from './repository.js';

// Напоминания: specs/008-event-reminders/contracts/api.md, RM-1, RM-2. Порядок (R-6, C19):
// Origin (плагин) → схема query или тела → лимит (только RM-2, preHandler) → requireActor →
// assertCan → recipientOf → формат :eventId (isUuid, иначе 404) → репозиторий. X-Profile-Id не читается: напоминания —
// всегда вошедшего взрослого.
// Формат :eventId проверяет обработчик после assertCan (C19), не схема.
const reminderParamsSchema = z.object({ eventId: z.string() });

// RM-2: 60 скрытий в минуту на пользователя, без сессии — на адрес клиента (FR-036, R-8).
const HIDE_LIMIT = limitReminderHideByUser(60, '1 minute');

export const reminderRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  const reminders = createReminderRepository(db);

  // RM-1. `today` — дата устройства, с часами сервера не сравнивается (R-4). Страниц и лимита
  // частоты нет (R-7, R-8).
  app.get(
    '/api/reminders',
    {
      schema: {
        querystring: remindersQuerySchema,
        response: { 200: remindersResponseSchema },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'reminder.view');

      return { reminders: await reminders.listReminders(recipientOf(actor), request.query.today) };
    },
  );

  // RM-2. Срок вычисляет сервер по `today` показанного списка (R-5). Повтор — 204 (FR-022). Нет
  // основания, вне срока, другое наступление — один 404 (FR-027). Ответ без тела.
  app.post(
    '/api/reminders/:eventId/hide',
    {
      schema: { params: reminderParamsSchema, body: hideReminderInputSchema },
      config: { rateLimit: HIDE_LIMIT },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'reminder.hide');

      const scope = recipientOf(actor);
      const { eventId } = request.params;
      if (!isUuid(eventId)) throw new AppError('NOT_FOUND');

      if (!(await reminders.hideReminder(scope, eventId, request.body))) {
        throw new AppError('NOT_FOUND');
      }

      return reply.code(204).send();
    },
  );

  done();
};
