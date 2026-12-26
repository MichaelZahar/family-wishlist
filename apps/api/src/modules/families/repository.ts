import { randomUUID } from 'node:crypto';

import { FAMILIES_MAX, type Family, type Language, type Role } from '@family-wishlist/shared';
import { and, asc, eq, ne } from 'drizzle-orm';

import type { Actor } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { applyLockLimits, restoreStatementTimeout, type Tx } from '../../db/lock-limits.js';
import {
  member,
  organization,
  profile,
  session,
  user,
  verification,
} from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';
import { lockFamily } from '../family/lock-limits.js';
import { claim, findActive, markUsedBy } from '../invitations/repository.js';

// Семьи аккаунта (F12, specs/015-multiple-families/plan.md). Запросы по `user_id` без `family_id` —
// исключение ADR-017 из ADR-004: только участие самого аккаунта, без данных семей, кроме названия.

// FM-1: по времени вступления.
export async function listFamilies(db: Db, userId: string): Promise<Family[]> {
  return db
    .select({ id: organization.id, name: organization.name })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .innerJoin(
      profile,
      and(eq(profile.userId, member.userId), eq(profile.familyId, member.organizationId)),
    )
    .where(eq(member.userId, userId))
    .orderBy(asc(member.createdAt), asc(organization.id));
}

// Состоит ли аккаунт в семье, кроме `familyId` (R-FAM-11, R-FAM-12).
export async function hasOtherFamily(
  db: Pick<Db, 'select'>,
  userId: string,
  familyId: string,
): Promise<boolean> {
  const [other] = await db
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.userId, userId), ne(member.organizationId, familyId)))
    .limit(1);

  return other !== undefined;
}

// R-4: последняя блокировка FM-2, FM-4 и E-12. `false` — аккаунта уже нет.
export async function lockAccount(tx: Tx, userId: string): Promise<boolean> {
  await applyLockLimits(tx);
  const [account] = await tx
    .select({ id: user.id })
    .from(user)
    .where(eq(user.id, userId))
    .for('update');
  await restoreStatementTimeout(tx);

  return account !== undefined;
}

// Участие и профиль — вместе, под блокировкой аккаунта (FR-002). Возвращает `profile.id`.
async function addAccount(
  tx: Tx,
  actor: Actor,
  { familyId, role, displayName }: { familyId: string; role: Role; displayName: string },
): Promise<string> {
  const now = new Date();

  await tx
    .insert(member)
    .values({ organizationId: familyId, userId: actor.userId, role, createdAt: now });
  const [created] = await tx
    .insert(profile)
    .values({
      familyId,
      userId: actor.userId,
      displayName,
      language: await accountLanguage(tx, actor),
      lastOpenedAt: now,
    })
    .returning({ id: profile.id });

  return created!.id;
}

// Q-146: язык один на аккаунт — берётся из профиля открытой семьи.
async function accountLanguage(tx: Tx, actor: Actor): Promise<Language> {
  const [current] = await tx
    .select({ language: profile.language })
    .from(profile)
    .where(and(eq(profile.id, actor.profileId), eq(profile.familyId, actor.familyId)));
  // Участника удалили, пока запрос ждал блокировку.
  if (!current?.language) throw new AppError('UNAUTHENTICATED');

  return current.language;
}

async function accountFamilyIds(tx: Tx, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ familyId: member.organizationId })
    .from(member)
    .where(eq(member.userId, userId));

  return rows.map(({ familyId }) => familyId);
}

// R-FAM-12, R-7: ссылку сброса, известную admin прежней семьи, вступление гасит. Дважды: в
// транзакции — сбой после `COMMIT` ссылку не оставит; после `COMMIT` — E-5, который не увидел новое
// участие, вставил свою строку раньше и попадает под удаление.
async function deleteResetLinks(db: Pick<Db, 'delete'>, userId: string): Promise<void> {
  await db.delete(verification).where(eq(verification.value, userId));
}

// R-FAM-12, R-12: прежняя ссылка уже могла дать admin вход. В новую семью ведёт только сессия, из
// которой в неё вступили.
async function closeOldAccess(tx: Tx, userId: string, sessionId: string): Promise<void> {
  await deleteResetLinks(tx, userId);
  await tx.delete(session).where(and(eq(session.userId, userId), ne(session.id, sessionId)));
}

// FM-2: возвращает id семьи.
export async function createFamily(
  db: Db,
  actor: Actor,
  { name, displayName, sessionId }: { name: string; displayName: string; sessionId: string },
): Promise<string> {
  const familyId = await db.transaction(async (tx) => {
    if (!(await lockAccount(tx, actor.userId))) throw new AppError('UNAUTHENTICATED');
    if ((await accountFamilyIds(tx, actor.userId)).length >= FAMILIES_MAX) {
      throw new AppError('FAMILY_LIMIT_REACHED');
    }

    const [family] = await tx
      .insert(organization)
      .values({ name, slug: randomUUID(), createdAt: new Date() })
      .returning({ id: organization.id });
    await addAccount(tx, actor, { familyId: family!.id, role: 'admin', displayName });
    await closeOldAccess(tx, actor.userId, sessionId);

    return family!.id;
  });
  await deleteResetLinks(db, actor.userId);

  return familyId;
}

// FM-4: возвращает id семьи. Отказ откатывает и `claim`: приглашение остаётся действующим.
export async function joinFamily(
  db: Db,
  actor: Actor,
  {
    tokenHash,
    displayName,
    sessionId,
  }: { tokenHash: string; displayName: string; sessionId: string },
): Promise<string> {
  const found = await findActive(db, tokenHash);
  if (!found) throw new AppError('INVITATION_INVALID');
  const { familyId } = found;

  await db.transaction(async (tx) => {
    // Семья — раньше приглашения: E-12 берёт их в том же порядке.
    if (!(await lockFamily(tx, familyId))) throw new AppError('INVITATION_INVALID');
    const claimed = await claim(tx, tokenHash);
    if (!claimed) throw new AppError('INVITATION_INVALID');

    if (!(await lockAccount(tx, actor.userId))) throw new AppError('UNAUTHENTICATED');
    const own = await accountFamilyIds(tx, actor.userId);
    if (own.includes(familyId)) throw new AppError('ALREADY_IN_FAMILY');
    if (own.length >= FAMILIES_MAX) throw new AppError('FAMILY_LIMIT_REACHED');

    const profileId = await addAccount(tx, actor, { familyId, role: 'member', displayName });
    await markUsedBy(tx, claimed.id, familyId, profileId);
    await closeOldAccess(tx, actor.userId, sessionId);
  });
  await deleteResetLinks(db, actor.userId);

  return familyId;
}

// FM-3 (R-8): отметка для следующего входа. `false` — аккаунт не состоит в семье.
export async function markOpened(db: Db, userId: string, familyId: string): Promise<boolean> {
  const rows = await db
    .update(profile)
    .set({ lastOpenedAt: new Date() })
    .where(and(eq(profile.userId, userId), eq(profile.familyId, familyId)))
    .returning({ id: profile.id });

  return rows.length > 0;
}
