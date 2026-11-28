import { randomUUID } from 'node:crypto';

import type { Me, RegisterBody } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';

import {
  accountExists,
  deleteLeftoverAccount,
  describeAuthErrorForLog,
  isCreateUserFailure,
  isEmailTaken,
  toCookieHeader,
  toInternalError,
} from '../../auth/account.js';
import type { Auth } from '../../auth/auth.js';
import { runWithProfileInput } from '../../auth/profile-context.js';
import type { Db } from '../../db/client.js';
import { organization, user } from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';
import { getMe } from '../me/service.js';

// E-1: регистрация с созданием семьи (research.md R-4, R-10, R-18; data-model.md I-1, I-3).

export interface RegistrationDeps {
  auth: Auth;
  db: Db;
  log: FastifyBaseLogger;
}

export interface RegistrationResult {
  me: Me;
  // Строки `Set-Cookie` сессии, выданной `signUpEmail`.
  cookies: string[];
}

// Компенсация (I-3). Семья ищется по slug этого запроса: при сбое `createOrganization` её id
// неизвестен, а каскад от `user` её не удаляет. Участие и профиль уходят каскадом от семьи,
// сессия и учётная запись — каскадом от аккаунта. Чужие строки условиям не соответствуют.
async function compensate(
  { db, log }: RegistrationDeps,
  created: { userId: string; slug: string },
): Promise<void> {
  const steps: [string, () => Promise<unknown>][] = [
    ['organization', () => db.delete(organization).where(eq(organization.slug, created.slug))],
    ['user', () => db.delete(user).where(eq(user.id, created.userId))],
  ];

  for (const [table, run] of steps) {
    try {
      await run();
    } catch (error) {
      // Ошибка компенсации исходную не подменяет.
      log.error(
        { err: describeAuthErrorForLog(error), table },
        'registration: компенсация не удалила строку',
      );
    }
  }
}

export async function registerFamily(
  deps: RegistrationDeps,
  body: RegisterBody,
): Promise<RegistrationResult> {
  const { auth, db } = deps;

  await deleteLeftoverAccount(db, body.email);

  let signUp;
  try {
    signUp = await auth.api.signUpEmail({
      body: { email: body.email, password: body.password, name: body.displayName },
      returnHeaders: true,
    });
  } catch (error) {
    if (isEmailTaken(error)) throw new AppError('EMAIL_TAKEN');

    // Гонка двух регистраций: проигравший упёрся в уникальный индекс `user.email`. Его аккаунт
    // не создан, компенсировать нечего; аккаунт с этим email принадлежит победителю (FR-035).
    if (isCreateUserFailure(error) && (await accountExists(db, body.email))) {
      throw new AppError('EMAIL_TAKEN');
    }

    throw toInternalError(deps.log, error, 'registration', 'signUpEmail');
  }

  const userId = signUp.response.user.id;
  const cookies = signUp.headers.getSetCookie();
  const slug = randomUUID();

  try {
    // Без заголовков сессии: системный вызов при `allowUserToCreateOrganization: false` (R-4).
    // Профиль создаёт хук `afterAddMember` с именем и языком из контекста (FR-026).
    const family = await runWithProfileInput(
      { displayName: body.displayName, language: body.language },
      () => auth.api.createOrganization({ body: { userId, name: body.familyName, slug } }),
    );

    // R-18: в момент `signUpEmail` участия не было, активная семья сессии выставляется явно.
    await auth.api.setActiveOrganization({
      body: { organizationId: family.id },
      headers: new Headers({ cookie: toCookieHeader(cookies) }),
    });

    const me = await getMe(db, { userId, familyId: family.id });

    return { me, cookies };
  } catch (error) {
    await compensate(deps, { userId, slug });

    throw toInternalError(deps.log, error, 'registration', 'afterSignUp');
  }
}
