import {
  familiesResponseSchema,
  familyCreateInputSchema,
  familyJoinInputSchema,
  familyOpenInputSchema,
  type Me,
  meSchema,
} from '@family-wishlist/shared';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';

import { toInternalError } from '../../auth/account.js';
import type { Auth } from '../../auth/auth.js';
import { requireActor } from '../../auth/session.js';
import type { Db } from '../../db/client.js';
import { AppError } from '../../plugins/errors.js';
import { limitByUser } from '../../plugins/rate-limit.js';
import { hashToken } from '../invitations/token.js';
import { getMe } from '../me/service.js';
import { createFamily, joinFamily, listFamilies, markOpened } from './repository.js';

// FM-1…FM-4 (F12, specs/015-multiple-families/contracts/api.md). Вне матрицы прав: действия только
// над участием самого аккаунта (docs/permissions.md, раздел 3). Токен приглашения в журнал не идёт.

export const familiesRoutes: FastifyPluginCallbackZod<{ db: Db; auth: Auth }> = (
  app,
  { db, auth },
  done,
) => {
  // R-2: открытая семья — поле сессии. Участие проверено вызывающим.
  async function open(request: FastifyRequest, userId: string, familyId: string): Promise<Me> {
    try {
      await auth.api.setActiveOrganization({
        body: { organizationId: familyId },
        headers: new Headers({ cookie: request.headers.cookie ?? '' }),
      });
    } catch (error) {
      throw toInternalError(request.log, error, 'families', 'setActiveOrganization');
    }

    return getMe(db, { userId, familyId });
  }

  app.get(
    '/api/families',
    { schema: { response: { 200: familiesResponseSchema } }, config: { archive: 'optional' } },
    async (request) => ({ families: await listFamilies(db, requireActor(request).userId) }),
  );

  app.post(
    '/api/families',
    {
      schema: { body: familyCreateInputSchema, response: { 201: meSchema } },
      config: { archive: 'optional', rateLimit: limitByUser(10, '1 hour') },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const familyId = await createFamily(db, actor, request.body);

      return reply.code(201).send(await open(request, actor.userId, familyId));
    },
  );

  app.put(
    '/api/families/open',
    {
      schema: { body: familyOpenInputSchema, response: { 200: meSchema } },
      config: { archive: 'optional', rateLimit: limitByUser(60, '1 minute') },
    },
    async (request) => {
      const { userId } = requireActor(request);
      const { familyId } = request.body;
      if (!(await markOpened(db, userId, familyId))) throw new AppError('NOT_FOUND');

      return open(request, userId, familyId);
    },
  );

  app.post(
    '/api/families/join',
    {
      schema: { body: familyJoinInputSchema, response: { 201: meSchema } },
      config: { archive: 'optional', rateLimit: limitByUser(10, '1 hour') },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      const { token, displayName } = request.body;
      const familyId = await joinFamily(db, actor, { tokenHash: hashToken(token), displayName });

      return reply.code(201).send(await open(request, actor.userId, familyId));
    },
  );

  done();
};
