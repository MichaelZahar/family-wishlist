import { roleSchema, type Member, type Role } from '@family-wishlist/shared';
import { and, count, eq, inArray, isNull, ne, sql } from 'drizzle-orm';

import { type Action, type Actor, assertCan } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import {
  familyInvitation,
  member,
  organization,
  profile,
  user,
  verification,
} from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';

// E-11 (смена роли) и E-12 (удаление участника): прямая запись Drizzle в одной транзакции под
// блокировкой строки семьи (specs/005-admin-panel/research.md, R-1, R-2, R-4). Better Auth здесь
// не вызывается: права — только `assertCan` (C12), инвариант «в семье ≥ 1 admin» (D-19) — здесь.

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

// Предел ожидания блокировки семьи (R-4, S-6). Истечение — `55P03`, ответ `500 INTERNAL_ERROR`
// штатного обработчика; транзакция откатывается, ничего не изменено.
export const LOCK_TIMEOUT = '5s';

const ADMIN: Role = 'admin';

type Target = {
  memberId: string;
  userId: string;
  profileId: string;
  displayName: string;
  role: string;
};

// Соединение «участник семьи»: строка `member` и профиль той же семьи — как у E-4 и хука сессии.
// Детский профиль без `member` не находится (FR-033).
const memberOfProfile = and(
  eq(member.userId, profile.userId),
  eq(member.organizationId, profile.familyId),
);

// `lock_timeout` действует на каждую попытку взять блокировку отдельно. Второй ожидающий сначала
// ждёт блокировку кортежа у первого ожидающего, а получив её после его `55P03`, заново ждёт
// удерживающую транзакцию: без предела на сам запрос блокировки ожидание доходит до 2 × 5 с.
// Предел запроса чуть больше `lock_timeout`, чтобы одиночное ожидание кончалось `55P03`; после
// блокировки он снимается — долгий каскад E-12 не обрывается (R-4, «Alternatives»).
const LOCK_STATEMENT_TIMEOUT = '5500ms';

// Первые запросы транзакции (R-4): предел ожидания, затем блокировка строки семьи. `FOR NO KEY
// UPDATE`, а не `FOR UPDATE`: вставки с FK на `organization` (`FOR KEY SHARE`) её не ждут.
// Значения — константы модуля: `SET` не принимает параметров запроса.
async function lockFamily(tx: Tx, familyId: string): Promise<boolean> {
  await tx.execute(
    sql.raw(
      `SELECT set_config('lock_timeout', '${LOCK_TIMEOUT}', true), ` +
        `set_config('statement_timeout', '${LOCK_STATEMENT_TIMEOUT}', true)`,
    ),
  );

  const [family] = await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, familyId))
    .for('no key update');

  await tx.execute(sql.raw('SET LOCAL statement_timeout = DEFAULT'));

  return family !== undefined;
}

// R-4, шаг 1: актор под блокировкой. Удалён или вне семьи — `401`; роль изменилась — права
// по актуальной роли (`403`).
async function reloadActor(tx: Tx, actor: Actor, action: Action): Promise<Actor> {
  const [row] = await tx
    .select({ profileId: profile.id, role: member.role })
    .from(member)
    .innerJoin(profile, memberOfProfile)
    .where(and(eq(member.userId, actor.userId), eq(member.organizationId, actor.familyId)))
    .limit(1);

  const role = roleSchema.safeParse(row?.role);
  if (!row || !role.success) throw new AppError('UNAUTHENTICATED');

  const current: Actor = { ...actor, profileId: row.profileId, role: role.data };
  assertCan(current, action);

  return current;
}

// R-4, шаг 2: цель — участник семьи актора. Чужой, детский, несуществующий и удалённый — `404`.
async function findTarget(tx: Tx, familyId: string, profileId: string): Promise<Target> {
  const [target] = await tx
    .select({
      memberId: member.id,
      userId: member.userId,
      profileId: profile.id,
      displayName: profile.displayName,
      role: member.role,
    })
    .from(profile)
    .innerJoin(member, memberOfProfile)
    .where(
      and(
        eq(profile.id, profileId),
        eq(profile.familyId, familyId),
        eq(member.organizationId, familyId),
      ),
    )
    .limit(1);

  if (!target) throw new AppError('NOT_FOUND');

  return target;
}

// R-4, шаг 4 (D-19): действие снимает роль admin или удаляет admin, а других admin нет — `409`.
async function assertOtherAdmin(tx: Tx, familyId: string, target: Target): Promise<void> {
  if (target.role !== ADMIN) return;

  const [row] = await tx
    .select({ admins: count() })
    .from(member)
    .innerJoin(profile, memberOfProfile)
    .where(
      and(
        eq(member.organizationId, familyId),
        eq(profile.familyId, familyId),
        eq(member.role, ADMIN),
        ne(member.id, target.memberId),
      ),
    );

  if ((row?.admins ?? 0) === 0) throw new AppError('LAST_ADMIN');
}

// Ссылки сброса пароля всех участников семьи (FR-042, S-1): автор ссылки не хранится (F1 R-6),
// строка `verification` — `value` = `user.id` текстом (R-2, NV-12).
async function deleteFamilyResetLinks(tx: Tx, familyId: string): Promise<void> {
  await tx.delete(verification).where(
    inArray(
      verification.value,
      tx
        .select({ userId: sql<string>`${member.userId}::text` })
        .from(member)
        .where(eq(member.organizationId, familyId)),
    ),
  );
}

// Транзакция `READ COMMITTED` (умолчание Postgres) под блокировкой семьи; шаги 1, 2 R-4.
async function underFamilyLock<T>(
  db: Db,
  actor: Actor,
  action: Action,
  profileId: string,
  run: (tx: Tx, target: Target) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    // Семьи нет — нет и участия актора в ней: `401`, как на шаге 1.
    if (!(await lockFamily(tx, actor.familyId))) throw new AppError('UNAUTHENTICATED');

    const current = await reloadActor(tx, actor, action);
    const target = await findTarget(tx, current.familyId, profileId);

    return run(tx, target);
  });
}

function toMember(target: Target, role: Role): Member {
  return { profileId: target.profileId, displayName: target.displayName, role };
}

// E-11. Повтор роли — ответ без записи и без проверки D-19 (Edge Cases). admin → member удаляет
// ссылки сброса семьи (FR-042); member → admin их не трогает.
export async function changeRole(
  db: Db,
  actor: Actor,
  profileId: string,
  role: Role,
): Promise<Member> {
  return underFamilyLock(db, actor, 'member.changeRole', profileId, async (tx, target) => {
    if (target.role === role) return toMember(target, role);

    if (role !== ADMIN) await assertOtherAdmin(tx, actor.familyId, target);

    await tx
      .update(member)
      .set({ role })
      .where(and(eq(member.id, target.memberId), eq(member.organizationId, actor.familyId)));

    if (target.role === ADMIN) await deleteFamilyResetLinks(tx, actor.familyId);

    return toMember(target, role);
  });
}

// E-12 (R-2): ссылки сброса → отзыв действующих приглашений цели → `DELETE "user"`. Остальное
// (сессии, участие, профиль, желания, вишлисты, события) удаляет каскад БД; ссылки приглашений на
// профиль обнуляет `ON DELETE SET NULL`.
export async function removeMember(db: Db, actor: Actor, profileId: string): Promise<void> {
  await underFamilyLock(db, actor, 'member.remove', profileId, async (tx, target) => {
    await assertOtherAdmin(tx, actor.familyId, target);

    if (target.role === ADMIN) {
      await deleteFamilyResetLinks(tx, actor.familyId);
    } else {
      await tx.delete(verification).where(eq(verification.value, target.userId));
    }

    // До удаления: каскад обнулит `created_by_profile_id` (FR-017; пересмотр ✅ Q-51).
    await tx
      .update(familyInvitation)
      .set({ revokedAt: sql`now()` })
      .where(
        and(
          eq(familyInvitation.familyId, actor.familyId),
          eq(familyInvitation.createdByProfileId, target.profileId),
          isNull(familyInvitation.usedAt),
          isNull(familyInvitation.revokedAt),
          sql`${familyInvitation.expiresAt} > now()`,
        ),
      );

    await tx.delete(user).where(eq(user.id, target.userId));
  });
}
