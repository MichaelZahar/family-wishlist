import { membersResponseSchema, roleSchema } from '@family-wishlist/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';

import { requireActor } from '../../auth/session.js';
import { assertCan } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { member, profile } from '../../db/schema/index.js';

export const familyRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  // E-4. Семья — только из актора; параметры запроса на выборку не влияют (N-SEC-02, I-5).
  app.get(
    '/api/family/members',
    { schema: { response: { 200: membersResponseSchema } } },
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
  done();
};
