import {
  familyRenameInputSchema,
  familySchema,
  memberSchema,
  membersResponseSchema,
  roleInputSchema,
  roleSchema,
} from '@family-wishlist/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { member, profile } from '../../db/schema/index.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { changeRole, removeMember } from './membership.js';
import { renameFamily } from './rename.js';

// Формат параметра проверяет обработчик после прав (C19): member получает `403` на любой id.
const memberParamsSchema = z.object({ profileId: z.string() });

export const familyRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  // E-4. Семья — только из актора; параметры запроса на выборку не влияют (N-SEC-02, I-5).
  app.get(
    '/api/family/members',
    { schema: { response: { 200: membersResponseSchema } }, config: { archive: 'optional' } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'member.list');

      const rows = await db
        .select({ profileId: profile.id, displayName: profile.displayName, role: member.role })
        .from(profile)
        .innerJoin(
          member,
          and(eq(member.userId, profile.userId), eq(member.organizationId, profile.familyId)),
        )
        .where(and(eq(profile.familyId, actor.familyId), eq(member.organizationId, actor.familyId)))
        .orderBy(asc(profile.createdAt), asc(profile.id));

      return {
        members: rows.map((row) => ({
          profileId: row.profileId,
          displayName: row.displayName,
          role: roleSchema.parse(row.role),
        })),
      };
    },
  );

  // E-11 (specs/005-admin-panel/contracts/api.md). Порядок отказов — «Общие правила»: Origin
  // (глобальный хук) → тело → сессия → права → формат → актор и цель под блокировкой → D-19.
  app.put(
    '/api/family/members/:profileId/role',
    {
      schema: {
        params: memberParamsSchema,
        body: roleInputSchema,
        response: { 200: memberSchema },
      },
      config: { archive: 'optional' },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'member.changeRole');

      const { profileId } = request.params;
      if (!isUuid(profileId)) throw new AppError('NOT_FOUND');

      return changeRole(db, actor, profileId, request.body.role);
    },
  );

  // E-12. Ответ одинаков при наличии и отсутствии данных участника (FR-037); cookie ответом
  // не очищается (FR-012, RK-4).
  app.delete(
    '/api/family/members/:profileId',
    { schema: { params: memberParamsSchema } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'member.remove');

      const { profileId } = request.params;
      if (!isUuid(profileId)) throw new AppError('NOT_FOUND');

      await removeMember(db, actor, profileId);

      return reply.code(204).send();
    },
  );

  // E-13 (R-7). Семья — только из актора: `familyId` и прочие поля тела вне схемы отбрасываются
  // (I-6, AC-19). Тело проверяет схема до обработчика: невалидное — `400` и без сессии.
  app.patch(
    '/api/family',
    {
      schema: { body: familyRenameInputSchema, response: { 200: familySchema } },
      config: { archive: 'optional' },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'family.rename');

      return renameFamily(db, actor, request.body.name);
    },
  );

  done();
};
