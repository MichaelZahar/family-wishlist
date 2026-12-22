import { CHILD_PROFILES_MAX, type ChildProfile } from '@family-wishlist/shared';
import { and, asc, count, eq, exists, isNotNull, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type { Actor } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { member, profile } from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';
import { lockFamily, reloadActor, type Tx } from '../family/lock-limits.js';

// Детские профили семьи (specs/007-child-profiles/research.md, R-6, R-10; contracts/api.md, CH-1,
// CH-2). Семья — только из актора (C5, D-01); права проверены `assertCan` в обработчике (C12).

const manager = alias(profile, 'manager');

// CH-1 (R-10): детский профиль ⋈ профиль управляющего по `(managed_by_profile_id, family_id)` —
// пара составного FK D-23. Порядок — `created_at`, при равенстве `id`.
export async function listChildProfiles(db: Db, actor: Actor): Promise<ChildProfile[]> {
  const rows = await db
    .select({
      id: profile.id,
      displayName: profile.displayName,
      managerProfileId: manager.id,
      managerDisplayName: manager.displayName,
    })
    .from(profile)
    .innerJoin(
      manager,
      and(eq(manager.id, profile.managedByProfileId), eq(manager.familyId, profile.familyId)),
    )
    .where(and(eq(profile.familyId, actor.familyId), isNull(profile.userId)))
    .orderBy(asc(profile.createdAt), asc(profile.id));

  return rows.map((row) => ({
    id: row.id,
    displayName: row.displayName,
    manager: { profileId: row.managerProfileId, displayName: row.managerDisplayName },
  }));
}

// R-6, шаг 1 CH-2 (и CH-4): управляющий — взрослый участник семьи со строкой `member` (условие F5
// R-8). Детский профиль, профиль другой семьи, несуществующий — `undefined`.
async function findManager(
  tx: Tx,
  familyId: string,
  managerProfileId: string,
): Promise<{ profileId: string; displayName: string } | undefined> {
  const [row] = await tx
    .select({ profileId: profile.id, displayName: profile.displayName })
    .from(profile)
    .where(
      and(
        eq(profile.id, managerProfileId),
        eq(profile.familyId, familyId),
        isNotNull(profile.userId),
        exists(
          tx
            .select({ id: member.id })
            .from(member)
            .where(
              and(eq(member.userId, profile.userId), eq(member.organizationId, profile.familyId)),
            ),
        ),
      ),
    )
    .limit(1);

  return row;
}

// CH-2 (R-6): одна транзакция под блокировкой строки семьи F7 — актор перечитан, управляющий
// (`404`), лимит (`409`), вставка. Блокировка упорядочивает одновременные CH-2 и E-12 одной семьи.
export async function createChildProfile(
  db: Db,
  actor: Actor,
  input: { displayName: string; managerProfileId: string },
): Promise<ChildProfile> {
  const { familyId } = actor;

  return db.transaction(async (tx) => {
    // Строки семьи нет — нет и участия актора в ней: `401`, как у E-11…E-13.
    if (!(await lockFamily(tx, familyId))) throw new AppError('UNAUTHENTICATED');

    // F7 R-4 шаг 1: admin, снятый с роли или удалённый за время ожидания, ребёнка не создаст.
    await reloadActor(tx, actor, 'childProfile.create');

    const found = await findManager(tx, familyId, input.managerProfileId);
    if (!found) throw new AppError('NOT_FOUND');

    const [total] = await tx
      .select({ value: count() })
      .from(profile)
      .where(and(eq(profile.familyId, familyId), isNull(profile.userId)));
    if ((total?.value ?? 0) >= CHILD_PROFILES_MAX) {
      throw new AppError('CHILD_PROFILE_LIMIT_REACHED');
    }

    // `user_id`, `language`, `avatar_url` — NULL (FR-002, D-06, D-11).
    const [created] = await tx
      .insert(profile)
      .values({
        familyId,
        managedByProfileId: found.profileId,
        displayName: input.displayName,
      })
      .returning({ id: profile.id, displayName: profile.displayName });

    // Вставка без конфликта всегда возвращает строку: проверка — сужение типа.
    if (!created) throw new AppError('INTERNAL_ERROR');

    return { id: created.id, displayName: created.displayName, manager: found };
  });
}
