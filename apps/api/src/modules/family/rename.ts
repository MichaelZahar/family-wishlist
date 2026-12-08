import type { Family } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';

import type { Db } from '../../db/client.js';
import { organization } from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';
import { lockFamily } from './lock-limits.js';

// E-13 (specs/005-admin-panel/research.md, R-7). Блокировка строки семьи — явно, как у E-11 и
// E-12: `UPDATE` выполняется уже без предела запроса (ревью T035, I-1). Тот же `name` — запись
// выполняется, значение прежнее; одновременные запросы — действует последний. `slug` не меняется.
export async function renameFamily(db: Db, familyId: string, name: string): Promise<Family> {
  return db.transaction(async (tx) => {
    // Строки семьи нет — нет и участия актора в ней: `401`, как у E-11, E-12.
    if (!(await lockFamily(tx, familyId))) throw new AppError('UNAUTHENTICATED');

    const [family] = await tx
      .update(organization)
      .set({ name })
      .where(eq(organization.id, familyId))
      .returning({ id: organization.id, name: organization.name });

    if (!family) throw new AppError('UNAUTHENTICATED');

    return family;
  });
}
