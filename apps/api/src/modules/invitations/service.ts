import type { InvitationAcceptBody, Me } from '@family-wishlist/shared';
import { and, eq } from 'drizzle-orm';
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
import { profile, user } from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';
import { getMe } from '../me/service.js';
import { claim, markUsedBy, release, type ClaimedInvitation } from './repository.js';
import { hashToken } from './token.js';

// E-10: вступление в семью по приглашению (research.md R-1, R-4, R-18; data-model.md I-1…I-3,
// переходы `family_invitation`).

export interface AcceptDeps {
  auth: Auth;
  db: Db;
  log: FastifyBaseLogger;
}

export interface AcceptResult {
  me: Me;
  // Строки `Set-Cookie` сессии, выданной `signUpEmail`.
  cookies: string[];
}

// Компенсация (I-3): приглашение возвращается в «Действует», созданный аккаунт удаляется —
// сессия, учётная запись, участие и профиль уходят каскадом. Сначала приглашение: его ссылка
// `used_by_profile_id` на профиль — без каскада и удалить аккаунт не дала бы.
// Одна транзакция (S-16): если аккаунт удалить не удалось, приглашение остаётся использованным —
// по одной ссылке второй участник не появится (FR-008).
async function compensate(
  { db, log }: AcceptDeps,
  claimed: ClaimedInvitation,
  createdUserId: string | undefined,
): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      await release(tx, claimed.id, claimed.familyId);

      if (createdUserId !== undefined) {
        await tx.delete(user).where(eq(user.id, createdUserId));
      }
    });
  } catch (error) {
    // Ошибка компенсации исходную не подменяет. В лог — только тип ошибки (C14).
    log.error({ err: describeAuthErrorForLog(error) }, 'invitation: компенсация не выполнена');
  }
}

export async function acceptInvitation(
  deps: AcceptDeps,
  body: InvitationAcceptBody,
): Promise<AcceptResult> {
  const { auth, db, log } = deps;

  // Приглашение занимается до создания аккаунта: из двух одновременных принятий дальше идёт одно.
  const claimed = await claim(db, hashToken(body.token));
  if (!claimed) throw new AppError('INVITATION_INVALID');

  let createdUserId: string | undefined;
  let step = 'deleteLeftoverAccount';

  try {
    // Остаток прежнего сбоя с этим email — как в E-1 (I-3, R-4).
    await deleteLeftoverAccount(db, body.email);

    step = 'signUpEmail';
    let signUp;
    try {
      signUp = await auth.api.signUpEmail({
        body: { email: body.email, password: body.password, name: body.displayName },
        returnHeaders: true,
      });
    } catch (error) {
      if (isEmailTaken(error)) throw new AppError('EMAIL_TAKEN');

      // Гонка с другой регистрацией того же email: аккаунт принадлежит победителю (FR-035).
      if (isCreateUserFailure(error) && (await accountExists(db, body.email))) {
        throw new AppError('EMAIL_TAKEN');
      }

      throw error;
    }

    const userId = signUp.response.user.id;
    const cookies = signUp.headers.getSetCookie();
    createdUserId = userId;

    // Серверный вызов без заголовков сессии; роль задаёт сервер, не тело запроса (N-SEC-01).
    // Профиль создаёт хук `afterAddMember` с именем и языком из контекста (FR-026).
    step = 'addMember';
    await runWithProfileInput({ displayName: body.displayName, language: body.language }, () =>
      auth.api.addMember({
        body: { userId, organizationId: claimed.familyId, role: 'member' },
      }),
    );

    step = 'markUsedBy';
    const [created] = await db
      .select({ id: profile.id })
      .from(profile)
      .where(and(eq(profile.userId, userId), eq(profile.familyId, claimed.familyId)))
      .limit(1);

    if (!created) {
      throw new Error('invitation: хук afterAddMember не создал профиль');
    }

    await markUsedBy(db, claimed.id, claimed.familyId, created.id);

    // R-18: в момент `signUpEmail` участия не было, активная семья сессии выставляется явно.
    step = 'setActiveOrganization';
    await auth.api.setActiveOrganization({
      body: { organizationId: claimed.familyId },
      headers: new Headers({ cookie: toCookieHeader(cookies) }),
    });

    step = 'getMe';
    const me = await getMe(db, { userId, familyId: claimed.familyId });

    return { me, cookies };
  } catch (error) {
    await compensate(deps, claimed, createdUserId);

    throw toInternalError(log, error, 'invitation', step);
  }
}
