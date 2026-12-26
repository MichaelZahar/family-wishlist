import { meSchema, updateMeBodySchema } from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';

import { requireActor } from '../../auth/session.js';
import type { Db } from '../../db/client.js';
import { getMe, updateMe } from './service.js';

export const meRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  // E-2. Продление сессии и её `Set-Cookie` — в хуке сессии, как на любом роуте (R-8).
  app.get(
    '/api/me',
    { schema: { response: { 200: meSchema } }, config: { archive: 'optional' } },
    async (request) => {
      const actor = requireActor(request);

      return getMe(db, actor);
    },
  );

  // E-3. Вне матрицы прав, как E-2: пользователь меняет только свой профиль. Идентификаторы
  // из тела и query-строки не читаются.
  app.patch(
    '/api/me',
    {
      schema: { body: updateMeBodySchema, response: { 200: meSchema } },
      config: { archive: 'optional' },
    },
    async (request) => {
      const actor = requireActor(request);

      await updateMe(db, actor, request.body);

      return getMe(db, actor);
    },
  );
  done();
};
