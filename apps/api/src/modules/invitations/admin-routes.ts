import { invitationCreatedSchema, invitationsResponseSchema } from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan } from '../../authz/policy.js';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { limitByUser } from '../../plugins/rate-limit.js';
import { create, exists, listActive, revoke, type InvitationRow } from './repository.js';
import { generateToken, hashToken } from './token.js';

// E-6, E-7, E-8: приглашения глазами admin (contracts/api.md; docs/permissions.md, «Семья»).
// Семья — только из актора; тело и query-строка на выборку не влияют (N-SEC-02, I-5).

const CREATE_LIMIT = 30;
const CREATE_WINDOW = '1 hour';
const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Формат параметра проверяет обработчик после прав: member получает `403` на любой id.
const paramsSchema = z.object({ id: z.string() });

function toInvitation(row: InvitationRow) {
  return {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  };
}

export const invitationAdminRoutes: FastifyPluginCallbackZod<{ db: Db; config: Config }> = (
  app,
  { db, config },
  done,
) => {
  // E-6. Только действующие, новые первыми; без токена и ссылки (FR-036, FR-038).
  app.get(
    '/api/invitations',
    { schema: { response: { 200: invitationsResponseSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'invitation.list');

      const rows = await listActive(db, actor.familyId);

      return { invitations: rows.map(toInvitation) };
    },
  );

  // E-7. Лимит — пользователь (R-7, FR-020). Открытый токен уходит только в `url` этого ответа:
  // в БД — хеш, в логи не пишется (R-2, I-4).
  app.post(
    '/api/invitations',
    {
      schema: { response: { 201: invitationCreatedSchema } },
      config: { rateLimit: limitByUser(CREATE_LIMIT, CREATE_WINDOW) },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'invitation.create');

      const token = generateToken();
      // Оба значения — из одного момента: срок ровно 7 дней от создания (R-AUTH-02).
      const createdAt = new Date();
      const expiresAt = new Date(createdAt.getTime() + INVITATION_TTL_MS);

      const row = await create(db, {
        familyId: actor.familyId,
        createdByProfileId: actor.profileId,
        tokenHash: hashToken(token),
        createdAt,
        expiresAt,
      });

      return reply
        .code(201)
        .send({ ...toInvitation(row), url: `${config.appUrl}/invite#${token}` });
    },
  );

  // E-8. Права — до поиска ресурса. Чужое и несуществующее приглашение — один `404` (FR-031).
  app.delete(
    '/api/invitations/:id',
    { schema: { params: paramsSchema } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'invitation.revoke');

      const { id } = request.params;
      if (!isUuid(id)) throw new AppError('NOT_FOUND');

      if (await revoke(db, id, actor.familyId)) {
        return reply.code(204).send();
      }

      // Не отозвано: приглашения в семье нет либо оно уже не действует.
      throw new AppError(
        (await exists(db, id, actor.familyId)) ? 'INVITATION_NOT_ACTIVE' : 'NOT_FOUND',
      );
    },
  );

  done();
};
