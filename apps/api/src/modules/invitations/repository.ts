import {
  INVITATION_HISTORY_PAGE_SIZE,
  invitationStatusSchema,
  type InvitationHistoryItem,
  type InvitationHistoryResponse,
} from '@family-wishlist/shared';
import { and, desc, eq, gt, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type { Db } from '../../db/client.js';
import { familyInvitation, organization, profile } from '../../db/schema/index.js';
import { encodeCursor, type WishCursor } from '../wishes/cursor.js';

// Приглашения (data-model.md, «family_invitation»: состояния и переходы; I-4, I-5).
// Каждый метод, кроме поиска по хешу токена (`findActive`, `claim`), принимает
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

// Курсор истории — формат курсора пула F2 (specs/005-admin-panel/research.md, R-8).
export type HistoryCursor = WishCursor;

const creator = alias(profile, 'creator');
const joiner = alias(profile, 'joiner');

// Состояние — по часам БД (FR-021; R-8): использованное и отозванное — независимо от срока.
const historyStatus = sql<string>`CASE
  WHEN ${familyInvitation.usedAt} IS NOT NULL THEN 'used'
  WHEN ${familyInvitation.revokedAt} IS NOT NULL THEN 'revoked'
  WHEN ${familyInvitation.expiresAt} > now() THEN 'active'
  ELSE 'expired'
END`;

// Строго после курсора в порядке (created_at DESC, id DESC); значения — параметры запроса.
function before(cursor: HistoryCursor) {
  return or(
    lt(familyInvitation.createdAt, cursor.createdAt),
    and(eq(familyInvitation.createdAt, cursor.createdAt), lt(familyInvitation.id, cursor.id)),
  );
}

type HistoryRow = {
  id: string;
  status: string;
  createdAt: Date;
  expiresAt: Date;
  usedAt: Date | null;
  revokedAt: Date | null;
  createdByName: string | null;
  usedByName: string | null;
};

// Дата состояния `used`/`revoked` задана по определению состояния (CASE выше).
function isoOf(value: Date | null): string {
  if (value === null) throw new Error('invitation: нет даты состояния');
  return value.toISOString();
}

function toHistoryItem(row: HistoryRow): InvitationHistoryItem {
  const base = {
    id: row.id,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    createdByName: row.createdByName,
  };
  const status = invitationStatusSchema.parse(row.status);

  switch (status) {
    case 'used':
      return {
        ...base,
        status,
        usedAt: isoOf(row.usedAt),
        revokedAt: null,
        usedByName: row.usedByName,
      };
    case 'revoked':
      return {
        ...base,
        status,
        usedAt: null,
        revokedAt: isoOf(row.revokedAt),
        usedByName: null,
      };
    default:
      return { ...base, status, usedAt: null, revokedAt: null, usedByName: null };
  }
}

// E-6: история всех приглашений семьи страницами (FR-020…FR-024; R-8). Имена — профили только
// своей семьи (N-SEC-02): удалённый или чужой профиль — `null`. Хеш токена не выбирается (I-7).
// Одна строка сверх страницы — признак следующей.
export async function listHistory(
  db: Db,
  familyId: string,
  after?: HistoryCursor,
): Promise<InvitationHistoryResponse> {
  const rows = await db
    .select({
      id: familyInvitation.id,
      status: historyStatus,
      createdAt: familyInvitation.createdAt,
      expiresAt: familyInvitation.expiresAt,
      usedAt: familyInvitation.usedAt,
      revokedAt: familyInvitation.revokedAt,
      createdByName: creator.displayName,
      usedByName: joiner.displayName,
    })
    .from(familyInvitation)
    .leftJoin(
      creator,
      and(eq(creator.id, familyInvitation.createdByProfileId), eq(creator.familyId, familyId)),
    )
    .leftJoin(
      joiner,
      and(eq(joiner.id, familyInvitation.usedByProfileId), eq(joiner.familyId, familyId)),
    )
    .where(and(eq(familyInvitation.familyId, familyId), after ? before(after) : undefined))
    .orderBy(desc(familyInvitation.createdAt), desc(familyInvitation.id))
    .limit(INVITATION_HISTORY_PAGE_SIZE + 1);

  const page = rows.slice(0, INVITATION_HISTORY_PAGE_SIZE);
  const last = page.at(-1);
  const nextCursor =
    rows.length > INVITATION_HISTORY_PAGE_SIZE && last
      ? encodeCursor({ createdAt: last.createdAt, id: last.id })
      : null;

  return { invitations: page.map(toHistoryItem), nextCursor };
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

// E-9, FM-4: семья действующего приглашения. Ничего не меняет.
export async function findActive(
  db: Db,
  tokenHash: string,
): Promise<{ familyId: string; familyName: string } | null> {
  const [row] = await db
    .select({ familyId: organization.id, familyName: organization.name })
    .from(familyInvitation)
    .innerJoin(organization, eq(organization.id, familyInvitation.familyId))
    .where(and(eq(familyInvitation.tokenHash, tokenHash), isActive))
    .limit(1);

  return row ?? null;
}

// «Действует → Использовано» одним условным UPDATE: из двух одновременных принятий строку
// получает одно (FR-008). `null` — действующего приглашения с таким хешем нет.
export async function claim(
  db: Pick<Db, 'update'>,
  tokenHash: string,
): Promise<ClaimedInvitation | null> {
  const [row] = await db
    .update(familyInvitation)
    .set({ usedAt: sql`now()` })
    .where(and(eq(familyInvitation.tokenHash, tokenHash), isActive))
    .returning({ id: familyInvitation.id, familyId: familyInvitation.familyId });

  return row ?? null;
}

// Кто вступил: дополняет строку, занятую `claim`.
export async function markUsedBy(
  db: Pick<Db, 'update'>,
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
