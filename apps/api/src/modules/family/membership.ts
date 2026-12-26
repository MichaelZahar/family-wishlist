import { type Member, type Role } from '@family-wishlist/shared';
import { and, count, eq, inArray, isNull, ne, notExists, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type { Action, Actor } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { applyLockLimits, restoreStatementTimeout } from '../../db/lock-limits.js';
import {
  familyInvitation,
  member,
  profile,
  session,
  user,
  verification,
} from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';
import { hasOtherFamily, lockAccount } from '../families/repository.js';
import { anonymizeGifted } from '../reservations/repository.js';
import { lockFamily, reloadActor, type Tx } from './lock-limits.js';

// E-11 (смена роли) и E-12 (удаление участника): прямая запись Drizzle в одной транзакции под
// блокировкой строки семьи (specs/005-admin-panel/research.md, R-1, R-2, R-4). Better Auth здесь
// не вызывается: права — только `assertCan` (C12), инвариант «в семье ≥ 1 admin» (D-19) — здесь.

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

// F8 R-CHD-06 (specs/007-child-profiles/research.md, R-6; FR-025): цель управляет хотя бы одним
// детским профилем семьи — `409`, ничего не изменено. Без шага `DELETE "user"` упал бы на FK
// `profile_managed_by_family_fk` (`23503`). Под блокировкой семьи: CH-4 и CH-2 упорядочены с E-12.
async function assertManagesNoChild(tx: Tx, familyId: string, target: Target): Promise<void> {
  const [managed] = await tx
    .select({ id: profile.id })
    .from(profile)
    .where(and(eq(profile.familyId, familyId), eq(profile.managedByProfileId, target.profileId)))
    .limit(1);

  if (managed) throw new AppError('MANAGES_CHILD_PROFILE');
}

// F9 R-5 (specs/011-gift-history/research.md, T062-1): профиль цели — раньше её броней. RS-1 цели держит
// профиль `KEY SHARE` и ждёт бронь; без этой блокировки каскад E-12 ждал бы профиль — `40P01`.
// `FOR UPDATE` — та же сила, что у каскадного удаления профиля. Пределы ожидания — P-23.
async function lockTargetProfile(tx: Tx, familyId: string, profileId: string): Promise<void> {
  await applyLockLimits(tx);

  await tx
    .select({ id: profile.id })
    .from(profile)
    .where(and(eq(profile.id, profileId), eq(profile.familyId, familyId)))
    .for('update');

  await restoreStatementTimeout(tx);
}

// Ссылки сброса пароля всех участников семьи (FR-042, S-1): автор ссылки не хранится (F1 R-6),
// строка `verification` — `value` = `user.id` текстом (R-2, NV-12). Участнику и другой семьи admin
// ссылку выпустить не мог (F12, R-FAM-12): его ссылки — из писем и остаются.
async function deleteFamilyResetLinks(tx: Tx, familyId: string): Promise<void> {
  const other = alias(member, 'other_member');
  await tx.delete(verification).where(
    inArray(
      verification.value,
      tx
        .select({ userId: sql<string>`${member.userId}::text` })
        .from(member)
        .where(
          and(
            eq(member.organizationId, familyId),
            notExists(
              tx
                .select({ id: other.id })
                .from(other)
                .where(and(eq(other.userId, member.userId), ne(other.organizationId, familyId))),
            ),
          ),
        ),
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
// профиль обнуляет `ON DELETE SET NULL`. F5 (D-22): `wishlist_share` — доступы к вишлистам цели и
// доступы, где цель — получатель (составной FK на `profile(id, family_id)`), `share_link` — ссылки
// вишлистов цели, в том числе отозванные, — тоже удаляет каскад. F9 R-9: подаренные брони цели остаются
// без дарящего, активные стирает каскад.
export async function removeMember(db: Db, actor: Actor, profileId: string): Promise<void> {
  await underFamilyLock(db, actor, 'member.remove', profileId, async (tx, target) => {
    await assertOtherAdmin(tx, actor.familyId, target);
    // Порядок отказов: `LAST_ADMIN` → `MANAGES_CHILD_PROFILE` (FR-026).
    await assertManagesNoChild(tx, actor.familyId, target);

    if (target.role === ADMIN) await deleteFamilyResetLinks(tx, actor.familyId);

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

    await lockTargetProfile(tx, actor.familyId, target.profileId);
    // До удаления: каскад `profile` стёр бы и подаренные (F9 FR-041).
    await anonymizeGifted(tx, actor.familyId, target.profileId);

    // F12 (R-FAM-11): есть другая семья — стираются только данные этой. Каскад идёт от профиля в
    // обоих случаях. Аккаунт под блокировкой: одновременное вступление или удаление из другой семьи
    // ответа не меняет.
    await lockAccount(tx, target.userId);
    if (!(await hasOtherFamily(tx, target.userId, actor.familyId))) {
      await tx.delete(verification).where(eq(verification.value, target.userId));
      await tx.delete(user).where(eq(user.id, target.userId));
      return;
    }

    await tx
      .delete(profile)
      .where(and(eq(profile.id, target.profileId), eq(profile.familyId, actor.familyId)));
    await tx
      .delete(member)
      .where(and(eq(member.id, target.memberId), eq(member.organizationId, actor.familyId)));
    await tx
      .delete(session)
      .where(
        and(eq(session.userId, target.userId), eq(session.activeOrganizationId, actor.familyId)),
      );
  });
}
