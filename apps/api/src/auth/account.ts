import { APIError } from 'better-auth/api';
import { and, eq, lt, ne, notExists, or } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';

import type { Db } from '../db/client.js';
import { member, organization, profile, user } from '../db/schema/index.js';
import { AppError } from '../plugins/errors.js';

// Общее для роутов, создающих аккаунт через `signUpEmail`: E-1 и E-10 (research.md R-4, R-10;
// data-model.md I-3).

const EMAIL_TAKEN_STATUS = 422;
const EMAIL_TAKEN_CODE = 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL';
// Вставка аккаунта не удалась: так `signUpEmail` отвечает и на сбой уникального индекса
// `user.email`, когда параллельная регистрация заняла email после проверки (R-4).
const CREATE_USER_FAILED_CODE = 'FAILED_TO_CREATE_USER';
// Аккаунт моложе порога может принадлежать регистрации, которая ещё выполняется (R-4).
const LEFTOVER_MIN_AGE_MS = 10 * 60 * 1000;

// В лог идут только тип, статус и код: текст ошибки Better Auth и БД может содержать email (C14).
export function describeAuthErrorForLog(error: unknown): Record<string, unknown> {
  if (error instanceof APIError) {
    return { type: error.name, status: error.statusCode, code: error.body?.code };
  }

  if (error instanceof Error) {
    return { type: error.name === 'Error' ? error.constructor.name : error.name };
  }

  return { type: typeof error };
}

export function isEmailTaken(error: unknown): boolean {
  return (
    error instanceof APIError &&
    error.statusCode === EMAIL_TAKEN_STATUS &&
    error.body?.code === EMAIL_TAKEN_CODE
  );
}

export function isCreateUserFailure(error: unknown): boolean {
  return (
    error instanceof APIError &&
    error.statusCode === EMAIL_TAKEN_STATUS &&
    error.body?.code === CREATE_USER_FAILED_CODE
  );
}

export async function accountExists(db: Db, email: string): Promise<boolean> {
  const [row] = await db.select({ id: user.id }).from(user).where(eq(user.email, email)).limit(1);

  return row !== undefined;
}

// Значение заголовка `Cookie` из строк `Set-Cookie`.
export function toCookieHeader(cookies: string[]): string {
  return cookies.map((line) => line.split(';')[0] ?? '').join('; ');
}

// Остаток сбоя (I-3; research.md R-4): аккаунт с этим email старше порога без участия либо без
// профиля. Удаляется вместе со своей семьёй, если в ней нет других участников; иначе семья
// остаётся, а участие уходит каскадом от аккаунта. Аккаунт моложе порога и аккаунт с участием
// и профилем не трогаются — `signUpEmail` ответит `EMAIL_TAKEN`.
// Одна транзакция со строкой аккаунта под блокировкой: два запроса один остаток дважды не удалят.
// От параллельной регистрации с тем же email защищает не она, а порог возраста и уникальный
// индекс `user.email`.
export async function deleteLeftoverAccount(db: Db, email: string): Promise<void> {
  const createdBefore = new Date(Date.now() - LEFTOVER_MIN_AGE_MS);

  await db.transaction(async (tx) => {
    const [leftover] = await tx
      .select({ id: user.id })
      .from(user)
      .where(
        and(
          eq(user.email, email),
          lt(user.createdAt, createdBefore),
          or(
            notExists(tx.select({ id: member.id }).from(member).where(eq(member.userId, user.id))),
            notExists(
              tx.select({ id: profile.id }).from(profile).where(eq(profile.userId, user.id)),
            ),
          ),
        ),
      )
      .for('update');

    if (!leftover) return;

    const memberships = await tx
      .select({ familyId: member.organizationId })
      .from(member)
      .where(eq(member.userId, leftover.id));

    for (const { familyId } of memberships) {
      await tx.delete(organization).where(
        and(
          eq(organization.id, familyId),
          notExists(
            tx
              .select({ id: member.id })
              .from(member)
              .where(
                and(eq(member.organizationId, organization.id), ne(member.userId, leftover.id)),
              ),
          ),
        ),
      );
    }

    await tx.delete(user).where(eq(user.id, leftover.id));
  });
}

// Ошибка Better Auth наружу не пробрасывается: общий обработчик записал бы её текст в лог.
// `scope` — имя роута для записи лога: `registration`, `invitation`, `passwordReset`.
export function toInternalError(
  log: FastifyBaseLogger,
  error: unknown,
  scope: string,
  step: string,
): unknown {
  if (!(error instanceof APIError)) return error;

  log.error({ err: describeAuthErrorForLog(error), step }, `${scope}: отказ Better Auth`);

  return new AppError('INTERNAL_ERROR');
}
