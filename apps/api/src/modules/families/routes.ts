import {
  familiesResponseSchema,
  familyCreateInputSchema,
  familyJoinInputSchema,
  familyOpenInputSchema,
  type Me,
  meSchema,
} from '@family-wishlist/shared';
import { APIError } from 'better-auth/api';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';

import { toInternalError } from '../../auth/account.js';
import type { Auth } from '../../auth/auth.js';
import { requireActor } from '../../auth/session.js';
import type { Actor } from '../../authz/policy.js';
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
  const headersOf = (request: FastifyRequest) =>
    new Headers({ cookie: request.headers.cookie ?? '' });

  async function sessionIdOf(request: FastifyRequest): Promise<string> {
    const current = await auth.api.getSession({
      headers: headersOf(request),
      query: { disableRefresh: true },
    });
    if (!current) throw new AppError('UNAUTHENTICATED');

    return current.session.id;
  }

  // R-2: открытая семья — поле сессии. Участие проверено вызывающим.
  async function open(request: FastifyRequest, actor: Actor, familyId: string): Promise<Me> {
    const { userId } = actor;
    const activate = (organizationId: string) =>
      auth.api.setActiveOrganization({ body: { organizationId }, headers: headersOf(request) });

    try {
      await activate(familyId);
    } catch (error) {
      // Участника удалили после проверки: Better Auth закрывает открытую семью сессии.
      if (error instanceof APIError && error.status === 'FORBIDDEN') {
        await activate(actor.familyId).catch(() => undefined);
        throw new AppError('NOT_FOUND');
      }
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
      const familyId = await createFamily(db, actor, {
        ...request.body,
        sessionId: await sessionIdOf(request),
      });

      return reply.code(201).send(await open(request, actor, familyId));
    },
  );

  app.put(
    '/api/families/open',
    {
      schema: { body: familyOpenInputSchema, response: { 200: meSchema } },
      config: { archive: 'optional', rateLimit: limitByUser(60, '1 minute') },
    },
    async (request) => {
      const actor = requireActor(request);
      const { familyId } = request.body;
      if (!(await markOpened(db, actor.userId, familyId))) throw new AppError('NOT_FOUND');

      return open(request, actor, familyId);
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
      const familyId = await joinFamily(db, actor, {
        tokenHash: hashToken(token),
        displayName,
        sessionId: await sessionIdOf(request),
      });

      return reply.code(201).send(await open(request, actor, familyId));
    },
  );

  done();
};
