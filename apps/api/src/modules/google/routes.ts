import {
  GOOGLE_RESULT_PARAM,
  GOOGLE_SIGNED_IN,
  googleRedirectSchema,
  googleStatusSchema,
} from '@family-wishlist/shared';
import { and, eq } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';
import type { FastifyPluginCallbackZod } from 'fastify-type-provider-zod';

import { toInternalError } from '../../auth/account.js';
import { type Auth, GOOGLE_PROVIDER } from '../../auth/auth.js';
import { requireActor } from '../../auth/session.js';
import type { Config } from '../../config.js';
import type { Db } from '../../db/client.js';
import { account } from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';
import { limitByIp, limitGoogleLinkByUser } from '../../plugins/rate-limit.js';

// GO-1…GO-4 (specs/014-google-sign-in/contracts/api.md; ADR-016). Возврат из Google — B-5,
// `auth/handler.ts`. Тела запросов нет: адреса возврата и области доступа задаёт только сервер.
// Вне матрицы прав: запрос без актора и действие над собственным аккаунтом (docs/permissions.md,
// раздел 3).

type Deps = { db: Db; auth: Auth; config: Config };

export const googleRoutes: FastifyPluginCallbackZod<Deps> = (app, { db, auth, config }, done) => {
  const archive = 'optional' as const;
  const available = config.google !== undefined;
  const ownGoogle = (userId: string) =>
    and(eq(account.userId, userId), eq(account.providerId, GOOGLE_PROVIDER));

  function requireGoogle(): void {
    if (!available) throw new AppError('NOT_FOUND');
  }

  // Cookie состояния OAuth уходит в браузер: без неё возврат из Google не принимается.
  function redirectTo(
    reply: FastifyReply,
    { headers, response }: { headers: Headers; response: { url?: string | undefined } },
  ): { url: string } {
    if (!response.url) throw new AppError('INTERNAL_ERROR');
    reply.header('set-cookie', headers.getSetCookie());

    return { url: response.url };
  }

  // GO-1.
  app.get(
    '/api/google',
    { schema: { response: { 200: googleStatusSchema } }, config: { archive } },
    async ({ actor }) => {
      if (!actor) return { available, linked: false };
      const rows = await db.select({ id: account.id }).from(account).where(ownGoogle(actor.userId));

      return { available, linked: rows.length > 0 };
    },
  );

  // GO-2.
  app.post(
    '/api/google/sign-in',
    {
      schema: { response: { 200: googleRedirectSchema } },
      config: { archive, rateLimit: limitByIp(30, '1 minute') },
    },
    async (request, reply) => {
      requireGoogle();
      try {
        const result = await auth.api.signInSocial({
          body: {
            provider: GOOGLE_PROVIDER,
            callbackURL: `${config.appUrl}/?${GOOGLE_RESULT_PARAM}=${GOOGLE_SIGNED_IN}`,
            disableRedirect: true,
          },
          returnHeaders: true,
        });

        return redirectTo(reply, result);
      } catch (error) {
        throw toInternalError(request.log, error, 'google', 'signInSocial');
      }
    },
  );

  // GO-3.
  app.post(
    '/api/google/link',
    {
      schema: { response: { 200: googleRedirectSchema } },
      config: { archive, rateLimit: limitGoogleLinkByUser(10, '1 minute') },
    },
    async (request, reply) => {
      requireActor(request);
      requireGoogle();
      try {
        const result = await auth.api.linkSocialAccount({
          body: {
            provider: GOOGLE_PROVIDER,
            callbackURL: `${config.appUrl}/settings`,
            disableRedirect: true,
          },
          headers: new Headers({ cookie: request.headers.cookie ?? '' }),
          returnHeaders: true,
        });

        return redirectTo(reply, result);
      } catch (error) {
        throw toInternalError(request.log, error, 'google', 'linkSocialAccount');
      }
    },
  );

  // GO-4. Пароль есть у каждого аккаунта (D-60): отвязка не лишает входа. Работает и без настройки.
  app.delete('/api/google/link', { config: { archive } }, async (request, reply) => {
    await db.delete(account).where(ownGoogle(requireActor(request).userId));

    return reply.code(204).send();
  });

  done();
};
