import { meSchema, registerBodySchema } from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';

import type { Auth } from '../../auth/auth.js';
import type { Db } from '../../db/client.js';
import { AppError } from '../../plugins/errors.js';
import { limitByIp } from '../../plugins/rate-limit.js';
import { registerFamily } from './service.js';

const REGISTER_LIMIT = 10;
const REGISTER_WINDOW = '1 hour';

export const registrationRoutes: FastifyPluginCallbackZod<{ db: Db; auth: Auth }> = (
  app,
  { db, auth },
  done,
) => {
  // E-1. Лимит — адрес клиента (R-7, FR-020). Тело проверяет схема до обработчика.
  app.post(
    '/api/register',
    {
      schema: { body: registerBodySchema, response: { 201: meSchema } },
      config: { archive: 'optional', rateLimit: limitByIp(REGISTER_LIMIT, REGISTER_WINDOW) },
    },
    async (request, reply) => {
      // Действующая сессия участника семьи. Сессия аккаунта без участия актора не даёт.
      if (request.actor !== null) {
        throw new AppError('ALREADY_IN_FAMILY');
      }

      const { me, cookies } = await registerFamily({ auth, db, log: request.log }, request.body);

      // Массив: каждая cookie — отдельным заголовком.
      if (cookies.length > 0) reply.header('set-cookie', cookies);

      return reply.code(201).send(me);
    },
  );
  done();
};
