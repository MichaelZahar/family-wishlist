import { AsyncLocalStorage } from 'node:async_hooks';

import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { betterAuth } from 'better-auth';
import { APIError } from 'better-auth/api';
import { organization } from 'better-auth/plugins';
import { and, asc, eq, sql } from 'drizzle-orm';

import type { Config } from '../config.js';
import type { Db } from '../db/client.js';
import { account, member, profile, verification } from '../db/schema/index.js';
import { type AuthLogger, formatAuthLog } from './logger.js';
import { getProfileInput } from './profile-context.js';

const DAY_SECONDS = 86_400;
const SESSION_TTL_DAYS = 30;
// R-8: срок сессии и наименьший интервал между продлениями. Читает и хук сессии (`session.ts`).
export const SESSION_EXPIRES_IN_SECONDS = SESSION_TTL_DAYS * DAY_SECONDS;
export const SESSION_UPDATE_AGE_SECONDS = DAY_SECONDS;
// Единственный роут, которому сессия нужна до появления участия: регистрация (E-1, E-10; R-4).
const SIGN_UP_PATH = '/sign-up/email';
const HTTP_INTERNAL_ERROR = 500;
export const GOOGLE_PROVIDER = 'google';

// R-6: токен сброса пароля из колбэка `sendResetPassword` доходит до вызывающего роута (E-5)
// через контекст вызова. Параллельные выпуски токены не смешивают: у каждого вызова свой объект.
const resetTokenStorage = new AsyncLocalStorage<{ token?: string }>();

// Выполняет `fn` и возвращает токен, который Better Auth передал в `sendResetPassword` за время
// вызова; `undefined` — колбэк не вызывался (аккаунта с таким email нет). Токен не логируется.
export async function captureResetToken(fn: () => Promise<unknown>): Promise<string | undefined> {
  const capture: { token?: string } = {};

  await resetTokenStorage.run(capture, fn);

  return capture.token;
}

// Хеширование пароля в формате Better Auth `emailAndPassword.password`.
export interface PasswordHasher {
  hash: (password: string) => Promise<string>;
  verify: (data: { hash: string; password: string }) => Promise<boolean>;
}

// Токены и области доступа Google не нужны: к данным Google приложение не обращается (F13 R-6).
const NO_OAUTH_TOKENS = {
  scope: null,
  accessToken: null,
  refreshToken: null,
  idToken: null,
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
};

export interface AuthDeps {
  db: Db;
  config: Config;
  // Только для тестов: быстрая замена scrypt (`src/test/fast-password-hash.ts`). Без опции —
  // scrypt Better Auth; рабочий код опцию не передаёт (`auth/password-hash.test.ts`).
  passwordHasher?: PasswordHasher;
  // Логгер приложения. Без него Better Auth не пишет ничего: свой вывод библиотека направляет
  // в `console` в обход `redact` приложения (R-21, C14).
  logger?: AuthLogger;
}

// R-21: в логгер приложения уходит одна очищенная строка; аргументы-объекты отбрасываются.
// Уровень — умолчание библиотеки (`warn`): штатные отказы уровня `info` не пишутся.
function loggerOptions(logger: AuthLogger | undefined) {
  if (!logger) return { disabled: true };

  return {
    log: (level: 'error' | 'warn' | 'info' | 'debug', message: unknown, ...args: unknown[]) => {
      logger[level](formatAuthLog(message, args));
    },
  };
}

// Границы Better Auth — docs/adr.md, ADR-007; решения — specs/001-auth-family/research.md.
export function createAuth({ db, config, logger, passwordHasher }: AuthDeps) {
  // Замена хеша — только для тестов; в production — ошибка при старте, а не слабый хеш паролей.
  if (passwordHasher && config.isProduction) {
    throw new Error('createAuth: passwordHasher запрещён в production');
  }

  const auth = betterAuth({
    logger: loggerOptions(logger),
    // Необработанную ошибку роута библиотека иначе пишет в `console` целиком, с SQL и параметрами
    // запроса (better-call, `# SERVER_ERROR`). С `throw` она доходит до обёртки `handler` ниже.
    onAPIError: { throw: true },
    secret: config.betterAuthSecret,
    baseURL: config.appUrl,
    basePath: '/api/auth',
    trustedOrigins: [config.appUrl],
    database: drizzleAdapter(db, { provider: 'pg' }),
    // R-13: идентификаторы — uuid.
    advanced: { database: { generateId: 'uuid' } },
    // R-6: срок токена сброса — 24 ч, сброс завершает все сессии.
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      resetPasswordTokenExpiresIn: DAY_SECONDS,
      revokeSessionsOnPasswordReset: true,
      ...(passwordHasher ? { password: passwordHasher } : {}),
      // F10 R-11: после смены пароля остальные ссылки сброса аккаунта не действуют (R-MAIL-09).
      onPasswordReset: async ({ user }) => {
        await db.delete(verification).where(eq(verification.value, user.id));
        // F13 (R-GOO-05): привязанный Google снимается, иначе он пережил бы возврат аккаунта
        // владельцу. Сессии уже завершены: начатая привязка не завершится.
        await db
          .delete(account)
          .where(and(eq(account.userId, user.id), eq(account.providerId, GOOGLE_PROVIDER)));
      },
      // Письмо отсюда не отправляется: ссылку участнику передаёт admin (R-6) или письмо F10
      // (modules/emails). Колбэк только отдаёт токен в контекст `captureResetToken`; вне контекста токен отбрасывается. В лог ничего не идёт.
      sendResetPassword: ({ token }) => {
        const capture = resetTokenStorage.getStore();
        if (capture) capture.token = token;

        return Promise.resolve();
      },
    },
    // R-8: 30 дней со скользящим продлением; cookieCache выключен, чтобы отзыв сессии был немедленным.
    session: { expiresIn: SESSION_EXPIRES_IN_SECONDS, updateAge: SESSION_UPDATE_AGE_SECONDS },
    // R-7: лимиты — @fastify/rate-limit.
    rateLimit: { enabled: false },
    verification: { storeIdentifier: 'hashed' },
    // F13 (ADR-016): Google входит только в аккаунт, к которому привязан из настроек. Регистрации и
    // привязки по совпадению email нет: адрес при регистрации не проверяется, и чужой пароль открыл
    // бы аккаунт настоящего владельца адреса.
    ...(config.google
      ? {
          socialProviders: {
            google: {
              ...config.google,
              disableSignUp: true,
              disableDefaultScope: true,
              scope: ['openid', 'email'],
              includeGrantedScopes: false,
              prompt: 'select_account' as const,
            },
          },
        }
      : {}),
    account: {
      updateAccountOnSignIn: false,
      accountLinking: { disableImplicitLinking: true, allowDifferentEmails: false },
    },
    databaseHooks: {
      account: {
        create: { before: () => Promise.resolve({ data: NO_OAUTH_TOKENS }) },
        update: { before: () => Promise.resolve({ data: NO_OAUTH_TOKENS }) },
      },
      session: {
        create: {
          // R-18: активная семья новой сессии — последняя открытая, иначе самое раннее участие
          // (F12 R-8, R-FAM-10).
          // Участия нет: сессию без активной семьи получает только регистрация (R-4), участие
          // появляется следом. Любой другой путь, в первую очередь вход B-1, получает отказ
          // до вставки строки: сессия не создаётся, cookie не выставляется. Отказ — тот же
          // `401 INVALID_EMAIL_OR_PASSWORD`, что и при неверном пароле (FR-018); поиск участия
          // идёт после проверки пароля, раннего выхода нет. `APIError` из хука роут отдаёт
          // клиенту как свой штатный отказ, в лог библиотека его не пишет.
          before: async (newSession, context) => {
            const [membership] = await db
              .select({ familyId: member.organizationId })
              .from(member)
              .leftJoin(
                profile,
                and(eq(profile.userId, member.userId), eq(profile.familyId, member.organizationId)),
              )
              .where(eq(member.userId, newSession.userId))
              .orderBy(sql`${profile.lastOpenedAt} DESC NULLS LAST`, asc(member.createdAt))
              .limit(1);

            if (!membership && context?.path !== SIGN_UP_PATH) {
              // Без email и идентификатора аккаунта (C14).
              logger?.warn(formatAuthLog('session.create: аккаунт без участия, отказ', []));

              throw APIError.from('UNAUTHORIZED', {
                code: 'INVALID_EMAIL_OR_PASSWORD',
                message: 'Invalid email or password',
              });
            }

            return {
              data: { ...newSession, activeOrganizationId: membership?.familyId ?? null },
            };
          },
        },
      },
    },
    plugins: [
      // R-12: права проверяет только модуль authz; R-4: семью создаёт только сервер.
      organization({
        creatorRole: 'admin',
        allowUserToCreateOrganization: false,
        organizationHooks: {
          // FR-026: профиль создаётся вместе с участием — и для создателя семьи
          // (createOrganization), и для вступившего (addMember). Имя и язык — только из контекста
          // `runWithProfileInput`: умолчаний нет, вызов без контекста — ошибка.
          afterAddMember: async ({ user, organization: family }) => {
            const input = getProfileInput();

            if (!input) {
              throw new Error('afterAddMember: вызов вне runWithProfileInput, профиль не создан');
            }

            await db.insert(profile).values({
              familyId: family.id,
              userId: user.id,
              displayName: input.displayName,
              language: input.language,
            });
          },
        },
      }),
    ],
  });

  const handle = auth.handler;

  // Сбой роута Better Auth: в лог — очищенная строка, клиенту — `500` без тела, как отвечает
  // сама библиотека. Ответ `5xx`, собранный библиотекой из своей ошибки, тоже отмечается в логе.
  const handler: typeof handle = async (request) => {
    try {
      const response = await handle(request);

      if (response.status >= HTTP_INTERNAL_ERROR) {
        logger?.error(formatAuthLog(`handler: ответ ${response.status}`, []));
      }

      return response;
    } catch (error) {
      logger?.error(formatAuthLog('handler: необработанная ошибка', [error]));

      return new Response(null, { status: HTTP_INTERNAL_ERROR });
    }
  };

  auth.handler = handler;
  auth.fetch = handler;

  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
