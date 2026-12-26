import { randomUUID } from 'node:crypto';

import {
  confirmEmailsBodySchema,
  emailSettingsSchema,
  enableEmailsBodySchema,
  type Language,
  requestPasswordResetBodySchema,
} from '@family-wishlist/shared';
import { and, count, eq, gt } from 'drizzle-orm';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';

import { captureResetToken, type Auth } from '../../auth/auth.js';
import { requireActor } from '../../auth/session.js';
import { type Actor, recipientOf } from '../../authz/policy.js';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { profile, user, verification } from '../../db/schema/index.js';
import type { Mailer } from '../../outbound/mailer.js';
import { AppError, reportUnhandled, type ReportError } from '../../plugins/errors.js';
import { limitByIp, limitByUser } from '../../plugins/rate-limit.js';
import { generateToken } from '../invitations/token.js';
import { confirmLetter, resetLetter } from './letters.js';
import {
  confirmSubscription,
  deleteSubscription,
  requestSubscription,
  subscriptionStatus,
} from './repository.js';

// EM-1…EM-4, E-14 (specs/012-emails/contracts/api.md). Вне матрицы прав: собственный `Me`, токен
// подтверждения и запрос без актора (docs/permissions.md, раздел 3).

const RESET_LINKS_MAX = 3;

type Deps = {
  db: Db;
  auth: Auth;
  config: Config;
  mailer: Mailer | undefined;
  reportError: ReportError | undefined;
};

export const emailRoutes: FastifyPluginCallbackZod<Deps> = (
  app,
  { db, auth, config, mailer, reportError },
  done,
) => {
  const archive = 'optional' as const;

  function requireMailer(): Mailer {
    if (!mailer) throw new AppError('EMAIL_UNAVAILABLE');
    return mailer;
  }

  async function addressOf(actor: Actor): Promise<{ email: string; language: Language }> {
    const [row] = await db
      .select({ email: user.email, language: profile.language })
      .from(profile)
      .innerJoin(user, eq(user.id, profile.userId))
      .where(and(eq(profile.id, actor.profileId), eq(profile.familyId, actor.familyId)));
    if (!row?.language) throw new AppError('UNAUTHENTICATED');

    return { email: row.email, language: row.language };
  }

  app.get(
    '/api/email-settings',
    { schema: { response: { 200: emailSettingsSchema } }, config: { archive } },
    async (request) => ({
      available: mailer !== undefined,
      status: await subscriptionStatus(db, recipientOf(requireActor(request))),
    }),
  );

  app.put(
    '/api/email-settings',
    {
      schema: { body: enableEmailsBodySchema, response: { 200: emailSettingsSchema } },
      config: { archive, rateLimit: limitByUser(5, '1 hour') },
    },
    async (request) => {
      const actor = requireActor(request);
      const sender = requireMailer();
      const { email, language } = await addressOf(actor);
      const token = generateToken();
      const pending = await requestSubscription(db, recipientOf(actor), {
        timeZone: request.body.timeZone,
        token,
      });
      if (!pending) return { available: true, status: 'active' as const };

      try {
        await sender.send(
          email,
          confirmLetter(language, `${config.appUrl}/email-confirm#${token}`),
          randomUUID(),
        );
      } catch (error) {
        reportUnhandled(error, request.log, reportError);
        throw new AppError('EMAIL_UNAVAILABLE');
      }

      return { available: true, status: 'pending' as const };
    },
  );

  app.delete('/api/email-settings', { config: { archive } }, async (request, reply) => {
    await deleteSubscription(db, recipientOf(requireActor(request)));
    return reply.code(204).send();
  });

  app.post(
    '/api/email-settings/confirm',
    {
      schema: { body: confirmEmailsBodySchema },
      config: { archive, rateLimit: limitByIp(30, '1 hour') },
    },
    async (request, reply) => {
      if (!(await confirmSubscription(db, request.body.token))) throw new AppError('INVALID_TOKEN');
      return reply.code(204).send();
    },
  );

  // Выпуск ссылки сброса (R-10). Прежние ссылки, в том числе от admin, не отзываются (R-MAIL-09).
  async function sendReset(sender: Mailer, email: string): Promise<void> {
    const [account] = await db
      .select({ userId: user.id, email: user.email, language: profile.language })
      .from(user)
      .innerJoin(profile, eq(profile.userId, user.id))
      .where(eq(user.email, email));
    if (!account?.language) return;

    const [links] = await db
      .select({ value: count() })
      .from(verification)
      .where(and(eq(verification.value, account.userId), gt(verification.expiresAt, new Date())));
    if (links!.value >= RESET_LINKS_MAX) return;

    const token = await captureResetToken(() =>
      auth.api.requestPasswordReset({ body: { email: account.email } }),
    );
    if (token === undefined) throw new Error('passwordReset: Better Auth не выпустил токен');

    await sender.send(
      account.email,
      resetLetter(account.language, `${config.appUrl}/reset-password#${token}`),
      randomUUID(),
    );
  }

  // Одна очередь: проверка предела и выпуск двух запросов не пересекаются.
  let queue: Promise<void> = Promise.resolve();
  app.addHook('preClose', () => queue);

  // E-14. Ответ — до поиска аккаунта (FR-010).
  app.post(
    '/api/password-reset',
    {
      schema: { body: requestPasswordResetBodySchema },
      config: { archive, rateLimit: limitByIp(10, '1 hour') },
    },
    (request, reply) => {
      const sender = requireMailer();
      const { email } = request.body;
      queue = queue
        .then(() => sendReset(sender, email))
        .catch((error: unknown) => {
          reportUnhandled(error, request.log, reportError);
        });

      return reply.code(204).send();
    },
  );

  done();
};
