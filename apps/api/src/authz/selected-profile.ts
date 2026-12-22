import { and, eq, isNull } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import { profile } from '../db/schema/index.js';
import { isUuid } from '../db/uuid.js';
import {
  applyLockLimits,
  restoreStatementTimeout,
  type Tx,
} from '../modules/family/lock-limits.js';
import { AppError } from '../plugins/errors.js';
import type { Actor, ProfileScope, SelectedProfile } from './policy.js';

// Выбранный профиль (specs/007-child-profiles/research.md, R-2, R-3, R-7, R-9; contracts/api.md,
// «Выбранный профиль»). Проверка управления — право, поэтому живёт в authz (C12). Единственные
// функции authz, которые читают БД. Вызов — после assertCan (C19).

// Значение заголовка `SELECTED_PROFILE_HEADER` (`@family-wishlist/shared`) из `request.headers`.
// Нет заголовка или свой profileId — свой профиль без запроса к БД. Иначе один запрос по PK:
// детский профиль семьи актора под его управлением. Всё прочее — не UUID, пусто, несколько значений,
// взрослый, ребёнок без управления, другая семья, несуществующий — `404` (FR-033). Без кэша (FR-016).
export async function resolveSelectedProfile(
  db: Db,
  actor: Actor,
  header: string | string[] | undefined,
): Promise<SelectedProfile> {
  if (header === undefined || header === actor.profileId) {
    return {
      familyId: actor.familyId,
      profileId: actor.profileId,
      managerProfileId: null,
    } as SelectedProfile;
  }

  if (typeof header !== 'string' || !isUuid(header)) throw new AppError('NOT_FOUND');

  const [row] = await db
    .select({ id: profile.id })
    .from(profile)
    .where(
      and(
        eq(profile.id, header),
        eq(profile.familyId, actor.familyId),
        isNull(profile.userId),
        eq(profile.managedByProfileId, actor.profileId),
      ),
    )
    .limit(1);

  if (!row) throw new AppError('NOT_FOUND');

  return {
    familyId: actor.familyId,
    profileId: row.id,
    managerProfileId: actor.profileId,
  } as SelectedProfile;
}

// Повторная сверка управления в транзакции L-12 (R-7; /speckit-analyze, D1), по образцу
// reloadActor F7: строка ребёнка под `FOR SHARE` до фиксации — CH-4 ждёт её. Своя область — без
// запроса. Запрос ограничен `lock_timeout` 5 с и `statement_timeout` 5,5 с, как lockFamily
// (P-23); после блокировки `statement_timeout` возвращается к значению соединения. Истечение —
// `55P03` или `57014`, `500 INTERNAL_ERROR` штатного обработчика.
export async function lockSelectedProfile(tx: Tx, scope: ProfileScope): Promise<void> {
  if (scope.managerProfileId === null) return;

  await applyLockLimits(tx);

  const [row] = await tx
    .select({ managedByProfileId: profile.managedByProfileId })
    .from(profile)
    .where(and(eq(profile.id, scope.profileId), eq(profile.familyId, scope.familyId)))
    .for('share');

  await restoreStatementTimeout(tx);

  if (row?.managedByProfileId !== scope.managerProfileId) throw new AppError('NOT_FOUND');
}
