import { healthResponseSchema } from '@family-wishlist/shared';
import { sql } from 'drizzle-orm';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';

import type { Db } from '../../db/client.js';
import { describeForLog } from '../../plugins/errors.js';

export const healthRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  app.get(
    '/api/health',
    {
      schema: { response: { 200: healthResponseSchema, 503: healthResponseSchema } },
      // Проверка состояния от сессии не зависит: хук сессии её пропускает (R-8, N-AVL-02).
      config: { session: 'skip' },
    },
    async (request, reply) => {
      try {
        await db.execute(sql`select 1`);
        return { status: 'ok' as const };
      } catch (error) {
        // Только тип, SQLSTATE и стек: текст ошибки БД может содержать параметры запроса (C14).
        request.log.error({ err: describeForLog(error) }, 'health: БД недоступна');
        return reply.code(503).send({ status: 'unavailable' as const });
      }
    },
  );
  done();
};
