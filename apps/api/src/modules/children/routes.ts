import {
  childProfileCreateInputSchema,
  childProfileManagerInputSchema,
  childProfileSchema,
  childProfilesResponseSchema,
} from '@family-wishlist/shared';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { requireActor } from '../../auth/session.js';
import { assertCan } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { changeChildManager, createChildProfile, listChildProfiles } from './repository.js';

// Формат параметра проверяет обработчик после прав (C19): member получает `403` на любой id.
const childParamsSchema = z.object({ profileId: z.string() });

// Детские профили (specs/007-child-profiles/contracts/api.md, CH-1, CH-2, CH-4). Заголовок `X-Profile-Id`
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

  // CH-4. Порядок отказов: Origin (глобальный хук) → тело (схема роута, до сессии) → `401` →
  // `403` → формат `:profileId` (`404`) → блокировка семьи → актор перечитан → детский профиль
  // (`404`) → управляющий (`404`).
  app.put(
    '/api/family/children/:profileId/manager',
    {
      schema: {
        params: childParamsSchema,
        body: childProfileManagerInputSchema,
        response: { 200: childProfileSchema },
      },
    },
    async (request) => {
      const actor = requireActor(request);
      assertCan(actor, 'childProfile.changeManager');

      const { profileId } = request.params;
      if (!isUuid(profileId)) throw new AppError('NOT_FOUND');

      return changeChildManager(db, actor, profileId, request.body.managerProfileId);
    },
  );

  done();
};
