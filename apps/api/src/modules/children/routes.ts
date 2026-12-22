import {
  childProfileCreateInputSchema,
  childProfileSchema,
  childProfilesResponseSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';

import { requireActor } from '../../auth/session.js';
import { assertCan } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { createChildProfile, listChildProfiles } from './repository.js';

// Детские профили (specs/007-child-profiles/contracts/api.md, CH-1, CH-2). Заголовок `X-Profile-Id`
// не читается (FR-010). Ответы — по схемам `packages/shared`: поля вне схемы сериализатор
// отбрасывает (FR-035). Проверка `Origin` изменяющих роутов — глобальный хук `registerOriginCheck`.
export const childProfileRoutes: FastifyPluginCallbackZod<{ db: Db }> = (app, { db }, done) => {
  // CH-1: все детские профили семьи актора, для member и admin одинаково (FR-028).
  app.get(
    '/api/family/children',
    { schema: { response: { 200: childProfilesResponseSchema } } },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'childProfile.list');

      return { children: await listChildProfiles(db, actor) };
    },
  );

  // CH-2. Порядок отказов: Origin (глобальный хук) → тело (схема роута, до сессии) → `401` →
  // `403` → блокировка семьи → актор перечитан → управляющий (`404`) → лимит (`409`). Поля тела вне
  // схемы, включая `familyId` и `userId`, отбрасываются (FR-002).
  app.post(
    '/api/family/children',
    { schema: { body: childProfileCreateInputSchema, response: { 201: childProfileSchema } } },
    async (request, reply) => {
      const actor = requireActor(request);
      assertCan(actor, 'childProfile.create');

      const created = await createChildProfile(db, actor, request.body);

      return reply.code(201).send(created);
    },
  );

  done();
};
