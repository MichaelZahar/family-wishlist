import { remindersQuerySchema, remindersResponseSchema } from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';

import { requireActor } from '../../auth/session.js';
import { assertCan, recipientOf } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { createReminderRepository } from './repository.js';

// Напоминания: specs/008-event-reminders/contracts/api.md, RM-1. Порядок (R-6, C19): схема query →
// requireActor → assertCan → recipientOf → выборка в области. X-Profile-Id не читается: напоминания —
// всегда вошедшего взрослого.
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

  done();
};
