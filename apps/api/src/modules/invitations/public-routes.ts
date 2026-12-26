import {
  invitationAcceptBodySchema,
  invitationLookupBodySchema,
  invitationLookupResponseSchema,
  meSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';

import type { Auth } from '../../auth/auth.js';
import type { Db } from '../../db/client.js';
import { AppError } from '../../plugins/errors.js';
import { limitByIp } from '../../plugins/rate-limit.js';
import { listFamilies } from '../families/repository.js';
import { findActive } from './repository.js';
import { acceptInvitation } from './service.js';
import { hashToken } from './token.js';

// E-9, E-10: приглашение глазами приглашённого (contracts/api.md). Вне матрицы прав: E-9 читает
// по токену, у E-10 предусловие «запрос без актора», как у E-1 (docs/permissions.md, раздел 3). Токен приходит в теле (R-3)
// и в логи не пишется; искать его можно только по хешу (R-2).

const LOOKUP_LIMIT = 30;
const ACCEPT_LIMIT = 10;
const LIMIT_WINDOW = '1 hour';

export const invitationPublicRoutes: FastifyPluginCallbackZod<{ db: Db; auth: Auth }> = (
  app,
  { db, auth },
  done,
) => {
  // E-9. Лимит — адрес клиента, счётчик свой (R-7). Ответ — только название семьи; отказ один
  // для истёкшего, использованного, отозванного и несуществующего токена (FR-009).
  app.post(
    '/api/invitations/lookup',
    {
      schema: {
        body: invitationLookupBodySchema,
        response: { 200: invitationLookupResponseSchema },
      },
      config: { archive: 'optional', rateLimit: limitByIp(LOOKUP_LIMIT, LIMIT_WINDOW) },
    },
    async (request) => {
      const found = await findActive(db, hashToken(request.body.token));
      if (!found) throw new AppError('INVITATION_INVALID');

      // F12 (R-FAM-08): вошедшему — приглашения в семьи, где он ещё не состоит.
      if (request.actor !== null) {
        const own = await listFamilies(db, request.actor.userId);
        if (own.some(({ id }) => id === found.familyId)) throw new AppError('ALREADY_IN_FAMILY');
      }

      return { familyName: found.familyName };
    },
  );

  // E-10. Лимит — адрес клиента (R-7, FR-020). Тело проверяет схема до обработчика: отказ
  // валидации приглашение не расходует.
  app.post(
    '/api/invitations/accept',
    {
      schema: { body: invitationAcceptBodySchema, response: { 201: meSchema } },
      config: { archive: 'optional', rateLimit: limitByIp(ACCEPT_LIMIT, LIMIT_WINDOW) },
    },
    async (request, reply) => {
      if (request.actor !== null) {
        throw new AppError('ALREADY_IN_FAMILY');
      }

      const { me, cookies } = await acceptInvitation({ auth, db, log: request.log }, request.body);

      // Массив: каждая cookie — отдельным заголовком.
      if (cookies.length > 0) reply.header('set-cookie', cookies);

      return reply.code(201).send(me);
    },
  );

  done();
};
