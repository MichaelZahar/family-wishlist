import { CHILD_PROFILES_MAX, type ChildProfile } from '@family-wishlist/shared';
import { and, asc, count, eq, exists, inArray, isNotNull, isNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type { Actor, ChildScope } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { member, profile, wishlist, wishlistShare } from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';
import { lockFamily, reloadActor, type Tx } from '../family/lock-limits.js';

// Детские профили семьи (specs/007-child-profiles/research.md, R-6, R-8, R-10; contracts/api.md,
// CH-1…CH-5). Семья — только из актора (C5, D-01); права проверены `assertCan` в обработчике (C12).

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

// CH-4 (R-6, R-7): одна транзакция под блокировкой строки семьи F7 — актор перечитан, детский
// профиль (`404`), управляющий как шаг 1 CH-2 (`404`), тот же — ответ без записи. Иначе `UPDATE`
// отдельным запросом раньше `DELETE` доступов: `UPDATE` ждёт блокировку строки ребёнка у L-12
// (`lockOwnerProfile`, `FOR NO KEY UPDATE`; гонка D-25), а `DELETE` — новый запрос
// `READ COMMITTED` — видит вставленный L-12 доступ. `share_link` не трогается (FR-042).
export async function changeChildManager(
  db: Db,
  actor: Actor,
  childProfileId: string,
  managerProfileId: string,
): Promise<ChildProfile> {
  const { familyId } = actor;

  return db.transaction(async (tx) => {
    if (!(await lockFamily(tx, familyId))) throw new AppError('UNAUTHENTICATED');

    await reloadActor(tx, actor, 'childProfile.changeManager');

    const [child] = await tx
      .select({
        id: profile.id,
        displayName: profile.displayName,
        managedByProfileId: profile.managedByProfileId,
      })
      .from(profile)
      .where(
        and(eq(profile.id, childProfileId), eq(profile.familyId, familyId), isNull(profile.userId)),
      )
      .limit(1);
    if (!child) throw new AppError('NOT_FOUND');

    // Детский профиль, в том числе сам ребёнок, управляющим не находится: `404`, не CHECK `23514`.
    const found = await findManager(tx, familyId, managerProfileId);
    if (!found) throw new AppError('NOT_FOUND');

    const result: ChildProfile = { id: child.id, displayName: child.displayName, manager: found };

    // Тот же управляющий — без записи, доступы не меняются (Edge Cases).
    if (child.managedByProfileId === found.profileId) return result;

    await tx
      .update(profile)
      .set({ managedByProfileId: found.profileId })
      .where(and(eq(profile.id, child.id), eq(profile.familyId, familyId), isNull(profile.userId)));

    // FR-021, D-25: управляющий не бывает получателем вишлистов своего ребёнка.
    await tx.delete(wishlistShare).where(
      and(
        eq(wishlistShare.familyId, familyId),
        eq(wishlistShare.recipientProfileId, found.profileId),
        inArray(
          wishlistShare.wishlistId,
          tx
            .select({ id: wishlist.id })
            .from(wishlist)
            .where(and(eq(wishlist.familyId, familyId), eq(wishlist.ownerProfileId, child.id))),
        ),
      ),
    );

    return result;
  });
}

// CH-3 (R-8): один `UPDATE` в области `childProfilesOf` — без блокировки семьи. Детский профиль
// семьи области; у member — только под его управлением (FR-034). Пусто — `404`, имя не изменено.
// Ответ — с текущим именем управляющего (пара составного FK D-23).
export async function renameChildProfile(
  db: Db,
  scope: ChildScope,
  childProfileId: string,
  displayName: string,
): Promise<ChildProfile> {
  const [updated] = await db
    .update(profile)
    .set({ displayName })
    .where(
      and(
        eq(profile.id, childProfileId),
        eq(profile.familyId, scope.familyId),
        isNull(profile.userId),
        scope.managerProfileId === null
          ? undefined
          : eq(profile.managedByProfileId, scope.managerProfileId),
      ),
    )
    .returning({
      id: profile.id,
      displayName: profile.displayName,
      managedByProfileId: profile.managedByProfileId,
    });
  if (!updated) throw new AppError('NOT_FOUND');
  // CHECK D-06: у детского профиля управляющий есть всегда; проверка — сужение типа.
  if (!updated.managedByProfileId) throw new AppError('INTERNAL_ERROR');

  const [found] = await db
    .select({ profileId: manager.id, displayName: manager.displayName })
    .from(manager)
    .where(and(eq(manager.id, updated.managedByProfileId), eq(manager.familyId, scope.familyId)))
    .limit(1);
  // Управляющий не удаляется, пока управляет (R-CHD-06): проверка — сужение типа.
  if (!found) throw new AppError('INTERNAL_ERROR');

  return { id: updated.id, displayName: updated.displayName, manager: found };
}

// CH-5 (R-6; FR-031, D-24): одна транзакция под блокировкой строки семьи F7 — актор перечитан,
// `DELETE` детского профиля. Желания, вишлисты, состав, события, доступы и ссылки удаляет каскад
// FK в БД: перечня таблиц в коде нет. Пусто — `404`.
export async function deleteChildProfile(
  db: Db,
  actor: Actor,
  childProfileId: string,
): Promise<void> {
  const { familyId } = actor;

  await db.transaction(async (tx) => {
    if (!(await lockFamily(tx, familyId))) throw new AppError('UNAUTHENTICATED');

    await reloadActor(tx, actor, 'childProfile.delete');

    const deleted = await tx
      .delete(profile)
      .where(
        and(eq(profile.id, childProfileId), eq(profile.familyId, familyId), isNull(profile.userId)),
      )
      .returning({ id: profile.id });
    if (deleted.length === 0) throw new AppError('NOT_FOUND');
  });
}
