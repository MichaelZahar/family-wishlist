import { roleSchema } from '@family-wishlist/shared';
import { and, eq } from 'drizzle-orm';

import { type Action, type Actor, assertCan } from '../../authz/policy.js';

import { applyLockLimits, restoreStatementTimeout, type Tx } from '../../db/lock-limits.js';
import { member, organization, profile } from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';

// Пределы ожидания блокировки и `Tx` — `db/lock-limits.ts` (общие с authz/selected-profile.ts).
export type { Tx } from '../../db/lock-limits.js';

// Первые запросы транзакции E-11, E-12, E-13 (R-4, R-7): пределы, блокировка строки семьи, снятие
// предела запроса. `FOR NO KEY UPDATE`, а не `FOR UPDATE`: вставки с FK на `organization`
// (`FOR KEY SHARE`) её не ждут; `UPDATE organization` без изменения ключа берёт ту же блокировку.
// `false` — строки семьи нет.
export async function lockFamily(tx: Tx, familyId: string): Promise<boolean> {
  await applyLockLimits(tx);

  const [family] = await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, familyId))
    .for('no key update');

  await restoreStatementTimeout(tx);

  return family !== undefined;
}

// Шаг после `lockFamily` у E-11, E-12, E-13 (R-4, шаг 1; R-7, шаг 4): актор перечитывается из
// `member` ⋈ `profile` семьи. Удалён или вне семьи — `401`; роль изменилась — права по актуальной
// роли (`403`).
export async function reloadActor(tx: Tx, actor: Actor, action: Action): Promise<Actor> {
  const [row] = await tx
    .select({ profileId: profile.id, role: member.role })
    .from(member)
    .innerJoin(
      profile,
      and(eq(profile.userId, member.userId), eq(profile.familyId, member.organizationId)),
    )
    .where(and(eq(member.userId, actor.userId), eq(member.organizationId, actor.familyId)))
    .limit(1);

  const role = roleSchema.safeParse(row?.role);
  if (!row || !role.success) throw new AppError('UNAUTHENTICATED');

  const current: Actor = { ...actor, profileId: row.profileId, role: role.data };
  assertCan(current, action);

  return current;
}
