import { and, eq, isNull } from 'drizzle-orm';

import type { Db } from '../db/client.js';
import type { Tx } from '../db/lock-limits.js';
import { profile } from '../db/schema/index.js';
import { isUuid } from '../db/uuid.js';
import { AppError } from '../plugins/errors.js';
import {
  ownerProfileIdOf,
  type Actor,
  type ProfileScope,
  type SelectedProfile,
  type WishScope,
} from './policy.js';

// Выбранный профиль (specs/007-child-profiles/research.md, R-2, R-3, R-9; contracts/api.md,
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

// Сила блокировки строки владельца (specs/009-updates-feed/research.md, R-3): `share` — W-4, W-5,
// L-5, L-7, L-8; `no key update` — L-12 (S-8); `key share` — L-13, ждёт только удаление профиля
// (Q-101). F9 (specs/011-gift-history/research.md, R-5): `no key update` — L-2, L-4, EV-2, EV-4, EV-5;
// `share` — L-14, L-15.
export type OwnerLockStrength = 'share' | 'no key update' | 'key share';

// Первая блокировка операций F14 и F9: строка `profile` владельца области, свой профиль или детский.
// Управляющий сверяется после ожидания (P-24); у своего профиля `NULL` с обеих сторон. Профиль
// удалён или управляющий сменился — `404`. Предел ожидания ставит вызывающий код через
// `lockBudget` (S-7): без него запрос ждёт без ограничения.
export async function lockOwnerProfile(
  tx: Tx,
  scope: ProfileScope | WishScope,
  strength: OwnerLockStrength,
): Promise<void> {
  const [row] = await tx
    .select({ managedByProfileId: profile.managedByProfileId })
    .from(profile)
    .where(and(eq(profile.id, ownerProfileIdOf(scope)), eq(profile.familyId, scope.familyId)))
    .for(strength);

  // Отдельно от сравнения: отсутствие строки — не «управляющего нет».
  if (!row) throw new AppError('NOT_FOUND');
  if (row.managedByProfileId !== scope.managerProfileId) throw new AppError('NOT_FOUND');
}
