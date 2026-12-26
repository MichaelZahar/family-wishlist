import { passwordResetLinkSchema } from '@family-wishlist/shared';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

import { toInternalError } from '../../auth/account.js';
import { captureResetToken, type Auth } from '../../auth/auth.js';
import { requireActor } from '../../auth/session.js';
import { assertCan } from '../../authz/policy.js';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { profile, user, verification } from '../../db/schema/index.js';
import { isUuid } from '../../db/uuid.js';
import { AppError } from '../../plugins/errors.js';
import { limitByUser } from '../../plugins/rate-limit.js';
import { hasOtherFamily } from '../families/repository.js';

// E-5: ссылка сброса пароля от admin (research.md R-6; FR-021, FR-023, FR-024). Хеширование
// токена, его срок и смена пароля остаются в Better Auth (N-SEC-04); письмо не отправляется.

const ISSUE_LIMIT = 30;
const ISSUE_WINDOW = '1 hour';

// Формат параметра проверяет обработчик после прав: member получает `403` на любой id.
const paramsSchema = z.object({ profileId: z.string() });

// Очередь выпусков по участнику (S-17, FR-024). Отзыв прежних ссылок и выпуск новой — два шага,
// второй выполняет Better Auth на своём соединении; два одновременных выпуска оставляли две
// действующие ссылки. Очередь — в памяти процесса: сервис в проде один (ADR-002), как и хранилище
// лимитов (R-7). Блокировка в БД держала бы соединение пула на время вложенных запросов.
function createIssueQueue() {
  const tails = new Map<string, Promise<void>>();

  return async function inOrder<T>(key: string, run: () => Promise<T>): Promise<T> {
    const result = (tails.get(key) ?? Promise.resolve()).then(run);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );

    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });

    return result;
  };
}

export const passwordResetRoutes: FastifyPluginCallbackZod<{
  db: Db;
  auth: Auth;
  config: Config;
}> = (app, { db, auth, config }, done) => {
  const inOrder = createIssueQueue();

  // Лимит — пользователь (R-7, FR-020); считается до обработчика, отклонённый запрос прежнюю
  // ссылку не отзывает. Открытый токен уходит только в `url` ответа и в логи не пишется.
  app.post(
    '/api/family/members/:profileId/password-reset',
    {
      schema: { params: paramsSchema, response: { 201: passwordResetLinkSchema } },
      config: { archive: 'optional', rateLimit: limitByUser(ISSUE_LIMIT, ISSUE_WINDOW) },
    },
    async (request, reply) => {
      const actor = requireActor(request);
      // Права — до поиска ресурса.
      assertCan(actor, 'passwordReset.issue');

      const { profileId } = request.params;
      if (!isUuid(profileId)) throw new AppError('NOT_FOUND');

      // Взрослый профиль семьи актора: у детского профиля аккаунта нет, соединение его отсекает.
      // Профиль чужой семьи неотличим от несуществующего (FR-031, I-5).
      const [target] = await db
        .select({ userId: user.id, email: user.email })
        .from(profile)
        .innerJoin(user, eq(user.id, profile.userId))
        .where(and(eq(profile.id, profileId), eq(profile.familyId, actor.familyId)))
        .limit(1);

      if (!target) throw new AppError('NOT_FOUND');

      // F12 (R-FAM-12): ссылка открыла бы admin и другую семью участника.
      const assertOnlyThisFamily = async () => {
        if (await hasOtherFamily(db, target.userId, actor.familyId)) {
          throw new AppError('MEMBER_IN_OTHER_FAMILY');
        }
      };
      await assertOnlyThisFamily();

      // Выпуски для одного участника идут по очереди: действует ссылка последнего (S-17).
      const { token, expiresAt } = await inOrder(target.userId, async () => {
        // FR-024: прежние ссылки участника перестают действовать. В F1 других строк
        // `verification` со значением `user.id` нет (R-6).
        await db.delete(verification).where(eq(verification.value, target.userId));

        let issuedToken;
        try {
          issuedToken = await captureResetToken(() =>
            auth.api.requestPasswordReset({ body: { email: target.email } }),
          );
        } catch (error) {
          throw toInternalError(request.log, error, 'passwordReset', 'requestPasswordReset');
        }

        const [issued] = await db
          .select({ expiresAt: verification.expiresAt })
          .from(verification)
          .where(eq(verification.value, target.userId))
          .orderBy(desc(verification.expiresAt))
          .limit(1);

        if (issuedToken === undefined || !issued) {
          throw new Error('passwordReset: Better Auth не выпустил токен');
        }

        // Участник вступил в другую семью во время выпуска (F12 R-7).
        try {
          await assertOnlyThisFamily();
        } catch (error) {
          // Только своя ссылка: у участника могут быть ссылки из писем.
          const { internalAdapter } = await auth.$context;
          await internalAdapter.deleteVerificationByIdentifier(`reset-password:${issuedToken}`);
          throw error;
        }

        return { token: issuedToken, expiresAt: issued.expiresAt };
      });

      return reply.code(201).send({
        url: `${config.appUrl}/reset-password#${token}`,
        expiresAt: expiresAt.toISOString(),
      });
    },
  );

  done();
};
