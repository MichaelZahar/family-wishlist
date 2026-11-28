import { and, desc, eq, gt, isNotNull, isNull, sql } from 'drizzle-orm';

import type { Db } from '../../db/client.js';
import { familyInvitation, organization } from '../../db/schema/index.js';

// Приглашения (data-model.md, «family_invitation»: состояния и переходы; I-4, I-5).
// Каждый метод, кроме поиска по хешу токена (`findActiveFamilyName`, `claim`), принимает
// `familyId` и фильтрует по нему (C5, N-SEC-02): чужое приглашение неотличимо от несуществующего.
// Открытый токен сюда не попадает — только его хеш.

export interface InvitationRow {
  id: string;
  createdAt: Date;
  expiresAt: Date;
}

export interface ClaimedInvitation {
  id: string;
  familyId: string;
}

// «Действует»: не использовано, не отозвано, не истекло. Время — часы БД.
const isActive = and(
  isNull(familyInvitation.usedAt),
  isNull(familyInvitation.revokedAt),
  gt(familyInvitation.expiresAt, sql`now()`),
);

export async function create(
  db: Db,
  input: {
    familyId: string;
    createdByProfileId: string;
    tokenHash: string;
    createdAt: Date;
    expiresAt: Date;
  },
): Promise<InvitationRow> {
  const [row] = await db.insert(familyInvitation).values(input).returning({
    id: familyInvitation.id,
    createdAt: familyInvitation.createdAt,
    expiresAt: familyInvitation.expiresAt,
  });

  if (!row) {
    throw new Error('invitation: строка не создана');
  }

  return row;
}

// FR-036: только действующие, новые первыми.
export function listActive(db: Db, familyId: string): Promise<InvitationRow[]> {
  return db
    .select({
      id: familyInvitation.id,
      createdAt: familyInvitation.createdAt,
      expiresAt: familyInvitation.expiresAt,
    })
    .from(familyInvitation)
    .where(and(eq(familyInvitation.familyId, familyId), isActive))
    .orderBy(desc(familyInvitation.createdAt), desc(familyInvitation.id));
}

// Есть ли приглашение с таким id в семье — в любом состоянии.
export async function exists(db: Db, id: string, familyId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: familyInvitation.id })
    .from(familyInvitation)
    .where(and(eq(familyInvitation.id, id), eq(familyInvitation.familyId, familyId)))
    .limit(1);

  return row !== undefined;
}

// «Действует → Отозвано» одним условным UPDATE. `false` — действующего приглашения с таким id
// в семье нет.
export async function revoke(db: Db, id: string, familyId: string): Promise<boolean> {
  const rows = await db
    .update(familyInvitation)
    .set({ revokedAt: sql`now()` })
    .where(and(eq(familyInvitation.id, id), eq(familyInvitation.familyId, familyId), isActive))
    .returning({ id: familyInvitation.id });

  return rows.length > 0;
}

// E-9: название семьи действующего приглашения. Ничего не меняет.
export async function findActiveFamilyName(db: Db, tokenHash: string): Promise<string | null> {
  const [row] = await db
    .select({ familyName: organization.name })
    .from(familyInvitation)
    .innerJoin(organization, eq(organization.id, familyInvitation.familyId))
    .where(and(eq(familyInvitation.tokenHash, tokenHash), isActive))
    .limit(1);

  return row?.familyName ?? null;
}

// «Действует → Использовано» одним условным UPDATE: из двух одновременных принятий строку
// получает одно (FR-008). `null` — действующего приглашения с таким хешем нет.
export async function claim(db: Db, tokenHash: string): Promise<ClaimedInvitation | null> {
  const [row] = await db
    .update(familyInvitation)
    .set({ usedAt: sql`now()` })
    .where(and(eq(familyInvitation.tokenHash, tokenHash), isActive))
    .returning({ id: familyInvitation.id, familyId: familyInvitation.familyId });

  return row ?? null;
}

// Кто вступил: дополняет строку, занятую `claim`.
export async function markUsedBy(
  db: Db,
  id: string,
  familyId: string,
  profileId: string,
): Promise<void> {
  const rows = await db
    .update(familyInvitation)
    .set({ usedByProfileId: profileId })
    .where(
      and(
        eq(familyInvitation.id, id),
        eq(familyInvitation.familyId, familyId),
        isNotNull(familyInvitation.usedAt),
      ),
    )
    .returning({ id: familyInvitation.id });

  if (rows.length === 0) {
    throw new Error('invitation: занятая строка не найдена');
  }
}

// «Использовано → Действует»: откат `claim` при сбое создания аккаунта (FR-035, I-3).
// Отозванную строку не трогает.
// Принимает и транзакцию: компенсация E-10 выполняет откат вместе с удалением аккаунта.
export async function release(db: Pick<Db, 'update'>, id: string, familyId: string): Promise<void> {
  await db
    .update(familyInvitation)
    .set({ usedAt: null, usedByProfileId: null })
    .where(
      and(
        eq(familyInvitation.id, id),
        eq(familyInvitation.familyId, familyId),
        isNotNull(familyInvitation.usedAt),
        isNull(familyInvitation.revokedAt),
      ),
    );
}
