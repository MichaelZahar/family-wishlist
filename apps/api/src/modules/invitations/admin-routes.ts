import {
  invitationCreatedSchema,
  invitationHistoryQuerySchema,
  invitationHistoryResponseSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan } from '../../authz/policy.js';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { limitByUser } from '../../plugins/rate-limit.js';
import { decodeCursor } from '../wishes/cursor.js';
import { create, exists, listHistory, revoke, type InvitationRow } from './repository.js';
import { generateToken, hashToken } from './token.js';

// E-6, E-7, E-8: приглашения глазами admin (contracts/api.md; docs/permissions.md, «Семья»).
// Семья — только из актора; тело и query-строка на выборку не влияют (N-SEC-02, I-5).

const CREATE_LIMIT = 30;
const CREATE_WINDOW = '1 hour';
const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Формат параметра проверяет обработчик после прав: member получает `403` на любой id.
const paramsSchema = z.object({ id: z.string() });

// E-6: курсор проверяет схема query до обработчика, как W-1 F2: невалидный — `400` и без сессии
// (contracts/api.md, E-6 «Уточнения»). Длину проверяет схема контракта; `invalid_format` к ошибке
// длины не добавляется. Значение курсора в issue не попадает.
const HISTORY_CURSOR_MAX = 128;

const historyQuerySchema = invitationHistoryQuerySchema.superRefine(({ cursor }, ctx) => {
  if (cursor === undefined || cursor.length === 0 || cursor.length > HISTORY_CURSOR_MAX) return;
  if (decodeCursor(cursor) === null) {
    ctx.addIssue({
      code: 'invalid_format',
      format: 'cursor',
      path: ['cursor'],
      message: 'Invalid cursor',
    });
  }
});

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
  // E-6. История всех приглашений семьи страницами, новые первыми; без токена и ссылки
  // (F7 FR-020…FR-024, FR-041; research.md R-8). Заменяет список действующих F1 (R-10).
  app.get(
    '/api/invitations',
    {
      schema: {
        querystring: historyQuerySchema,
        response: { 200: invitationHistoryResponseSchema },
      },
      config: { archive: 'optional' },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'invitation.list');

      const { cursor } = request.query;
      // Схема уже отклонила невалидный курсор; повторный разбор даёт значение.
      const after = cursor === undefined ? undefined : (decodeCursor(cursor) ?? undefined);

      return listHistory(db, actor.familyId, after);
    },
  );

  // E-7. Лимит — пользователь (R-7, FR-020). Открытый токен уходит только в `url` этого ответа:
  // в БД — хеш, в логи не пишется (R-2, I-4).
  app.post(
    '/api/invitations',
    {
      schema: { response: { 201: invitationCreatedSchema } },
      config: { archive: 'optional', rateLimit: limitByUser(CREATE_LIMIT, CREATE_WINDOW) },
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
    { schema: { params: paramsSchema }, config: { archive: 'optional' } },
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
