import { randomUUID } from 'node:crypto';

import type { WishField } from '@family-wishlist/shared';
import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  ne,
  sql,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { ownerProfileIdOf, type ProfileScope, type WishScope } from '../../authz/policy.js';
import type { Tx } from '../../db/lock-limits.js';
import {
  feedEntry,
  profile,
  wishlist,
  wishlistItem,
  wishlistShare,
} from '../../db/schema/index.js';
import { assertRecordAge, stampRecordTime } from './clock.js';
import type { LockBudget } from './lock-budget.js';
import {
  type FeedRow,
  type FeedShare,
  MERGE_WINDOW_MS,
  mergeAdded,
  mergeRemoved,
  mergeUpdated,
} from './merge.js';
import type { FeedRecipient } from './purge.js';

// Запись ленты в транзакции изменения (specs/009-updates-feed/research.md, R-1, R-3, R-4, R-7;
// ADR-010: единственный путь записи feed_entry). Вызывающий код уже держит строку владельца
// (lockOwnerProfile) и строку желания или вишлиста. Порядок блокировок здесь — вишлисты, профили
// получателей, доступы, строки ленты; перед каждой — `budget.beforeLock()`, после последней —
// `budget.restore()` (S-7, N-5). `family_id` — в каждом условии (C5).

// Пределы операции; не заданы — LOCK_BUDGET_MS, RECORD_MAX_AGE_MS и CHANGE_QUEUE_WAIT_MS.
// Необязательная зависимость buildApp: значения меньше обычных задают только тесты (R-3).
export type FeedLimits = {
  lockBudgetMs?: number | undefined;
  recordMaxAgeMs?: number | undefined;
  // Срок ожидания в очереди изменений (R-20); читает buildApp.
  queueWaitMs?: number | undefined;
};

type RecordContext = {
  tx: Tx;
  budget: LockBudget;
  scope: ProfileScope | WishScope;
  limits: FeedLimits;
};

// Предел параметров запроса — 65 535 (R-10).
const INSERT_BATCH = 1_000;

// Получатели, которым операция добавила строки: им проверяется предел R-11. Дополненная строка
// (FR-031) не добавлена — её начало раньше `now`.
function recipientsOf(
  { scope: { familyId } }: Pick<RecordContext, 'scope'>,
  rows: readonly FeedRow[],
  now: Date,
): FeedRecipient[] {
  const added = rows.filter(({ createdAt }) => createdAt.getTime() === now.getTime());

  return [...new Set(added.map(({ recipientProfileId }) => recipientProfileId))].map(
    (profileId) => ({ familyId, profileId }),
  );
}

function rowOrder(): SQL[] {
  return [asc(feedEntry.entryId), asc(feedEntry.wishlistId), asc(feedEntry.wishId)];
}

const rowColumns = {
  entryId: feedEntry.entryId,
  wishlistId: feedEntry.wishlistId,
  wishId: feedEntry.wishId,
  recipientProfileId: feedEntry.recipientProfileId,
  type: feedEntry.type,
  createdAt: feedEntry.createdAt,
  occurredAt: feedEntry.occurredAt,
  changedFields: feedEntry.changedFields,
  position: feedEntry.position,
  liveWishId: feedEntry.liveWishId,
  wishTitle: feedEntry.wishTitle,
  titleFrozenAt: feedEntry.titleFrozenAt,
};

export type LockedShares = {
  // Активные вишлисты области, которые существуют после ожидания.
  wishlistIds: string[];
  shares: FeedShare[];
};

// Вишлисты, в которых есть желание. Читается под блокировкой строки желания: новых не появится.
export async function wishlistIdsWith(
  tx: Tx,
  scope: ProfileScope | WishScope,
  wishId: string,
): Promise<string[]> {
  const rows = await tx
    .select({ id: wishlistItem.wishlistId })
    .from(wishlistItem)
    .where(and(eq(wishlistItem.wishId, wishId), eq(wishlistItem.familyId, scope.familyId)));

  return rows.map(({ id }) => id);
}

// Получатели (R-3): вишлисты, затем профили получателей, затем доступы, каждые по id, FOR KEY SHARE.
// Удаление (L-5, L-13, E-12) ждёт на строке, которую удаляет первой, а не посреди каскада; строк,
// удалённых за время ожидания, в результате нет. Профили нужны отдельно от доступов: E-12
// получателя удаляет его доступы в произвольном порядке, и при двух вишлистах с желанием встречное
// ожидание возникло бы на самих доступах. Архивных вишлистов в результате нет: лента их не касается (F9
// FR-039). Строку владельца держит вызывающий — `status` до COMMIT не изменится.
export async function lockShares(
  { tx, budget, scope }: Pick<RecordContext, 'tx' | 'budget' | 'scope'>,
  wishlistIds: readonly string[],
): Promise<LockedShares> {
  if (wishlistIds.length === 0) return { wishlistIds: [], shares: [] };

  await budget.beforeLock();
  const lists = await tx
    .select({ id: wishlist.id })
    .from(wishlist)
    .where(
      and(
        eq(wishlist.familyId, scope.familyId),
        eq(wishlist.ownerProfileId, ownerProfileIdOf(scope)),
        inArray(wishlist.id, [...wishlistIds]),
        eq(wishlist.status, 'active'),
      ),
    )
    .orderBy(asc(wishlist.id))
    .for('key share');
  const listIds = lists.map(({ id }) => id);
  if (listIds.length === 0) return { wishlistIds: [], shares: [] };

  const inLists = and(
    eq(wishlistShare.familyId, scope.familyId),
    inArray(wishlistShare.wishlistId, listIds),
  );

  await budget.beforeLock();
  const recipients = await tx
    .select({ id: profile.id })
    .from(profile)
    .where(
      and(
        eq(profile.familyId, scope.familyId),
        inArray(
          profile.id,
          tx.select({ id: wishlistShare.recipientProfileId }).from(wishlistShare).where(inLists),
        ),
      ),
    )
    .orderBy(asc(profile.id))
    .for('key share');
  if (recipients.length === 0) return { wishlistIds: listIds, shares: [] };

  await budget.beforeLock();
  const shares = await tx
    .select({
      wishlistId: wishlistShare.wishlistId,
      recipientProfileId: wishlistShare.recipientProfileId,
    })
    .from(wishlistShare)
    .where(
      and(
        inLists,
        inArray(
          wishlistShare.recipientProfileId,
          recipients.map(({ id }) => id),
        ),
      ),
    )
    .orderBy(asc(wishlistShare.wishlistId), asc(wishlistShare.recipientProfileId))
    .for('key share');

  return { wishlistIds: listIds, shares };
}

// Вставка или замена по первичному ключу. Заменяются только поля, которые меняет дополнение
// записи (FR-031).
async function writeRows({ tx, scope }: RecordContext, rows: readonly FeedRow[]): Promise<void> {
  for (let start = 0; start < rows.length; start += INSERT_BATCH) {
    await tx
      .insert(feedEntry)
      .values(
        rows
          .slice(start, start + INSERT_BATCH)
          .map((row) => ({ ...row, familyId: scope.familyId })),
      )
      .onConflictDoUpdate({
        target: [feedEntry.entryId, feedEntry.wishlistId, feedEntry.wishId],
        set: {
          changedFields: sql`excluded.changed_fields`,
          occurredAt: sql`excluded.occurred_at`,
        },
      });
  }
}

// L-7: после вставки строк состава. `items` — только добавленные этой операцией.
export async function recordAdded(
  context: RecordContext,
  wishlistId: string,
  items: readonly { wishId: string; position: number }[],
): Promise<FeedRecipient[]> {
  if (items.length === 0) return [];

  const { tx, budget, scope, limits } = context;
  const { shares } = await lockShares(context, [wishlistId]);
  await budget.restore();
  if (shares.length === 0) return [];

  const now = await stampRecordTime(tx, scope.familyId);
  const rows = mergeAdded({ shares, items, now, newEntryId: randomUUID });
  await writeRows(context, rows);
  await assertRecordAge(tx, now, limits.recordMaxAgeMs);

  return recipientsOf(context, rows, now);
}

// Записи «добавлено» и «изменено» о желании, у которых есть строка не старше `since`. Запись — со
// всеми строками о желании: начало её окна — min(created_at), в том числе зафиксированных (R-4).
function openEntriesOf(
  { tx, scope }: RecordContext,
  wishId: string,
  since: Date | SQLWrapper,
): SQL | undefined {
  const fresh = alias(feedEntry, 'fresh');

  return and(
    eq(feedEntry.familyId, scope.familyId),
    eq(feedEntry.wishId, wishId),
    inArray(
      feedEntry.entryId,
      tx
        .select({ entryId: fresh.entryId })
        .from(fresh)
        .where(
          and(
            eq(fresh.familyId, scope.familyId),
            eq(fresh.wishId, wishId),
            ne(fresh.type, 'wish_removed'),
            gte(fresh.createdAt, since),
          ),
        ),
    ),
  );
}

// Строки записей, все вишлисты которых — в `activeIds`. Запись со строкой архивного вишлиста правка не
// дополняет: прежняя запись получила бы новое поле и время (F9 FR-039, R-12).
function withoutArchived(rows: readonly FeedRow[], activeIds: readonly string[]): FeedRow[] {
  const active = new Set(activeIds);
  const archived = new Set(
    rows.filter(({ wishlistId }) => !active.has(wishlistId)).map(({ entryId }) => entryId),
  );

  return rows.filter(({ entryId }) => !archived.has(entryId));
}

// Начало окна 24 часов по часам БД, до миллисекунды вниз — как время записи.
const WINDOW_START = sql`date_trunc('milliseconds', statement_timestamp()) - ${sql.raw(
  `interval '${String(MERGE_WINDOW_MS)} milliseconds'`,
)}`;

// W-4: после UPDATE желания; `changedFields` не пуст (R-6).
export async function recordUpdated(
  context: RecordContext,
  wishId: string,
  changedFields: readonly WishField[],
): Promise<FeedRecipient[]> {
  const { tx, budget, scope, limits } = context;

  const current = await wishlistIdsWith(tx, scope, wishId);
  if (current.length === 0) return [];

  // N-7: запись, которую дополнит правка, может содержать вишлист, откуда желание уже исключено.
  const known = await tx
    .selectDistinct({ id: feedEntry.wishlistId })
    .from(feedEntry)
    .where(openEntriesOf(context, wishId, WINDOW_START));
  const locked = await lockShares(context, [
    ...new Set([...current, ...known.map(({ id }) => id)]),
  ]);
  const shares = locked.shares.filter(({ wishlistId }) => current.includes(wishlistId));
  if (shares.length === 0) return [];

  const now = await stampRecordTime(tx, scope.familyId);

  await budget.beforeLock();
  const rows = await tx
    .select(rowColumns)
    .from(feedEntry)
    .where(openEntriesOf(context, wishId, new Date(now.getTime() - MERGE_WINDOW_MS)))
    .orderBy(...rowOrder())
    .for('update');
  await budget.restore();

  const merged = mergeUpdated({
    shares,
    wishId,
    rows: withoutArchived(rows, locked.wishlistIds),
    changedFields,
    now,
    newEntryId: randomUUID,
  });
  await writeRows(context, merged);
  await assertRecordAge(tx, now, limits.recordMaxAgeMs);

  return recipientsOf(context, merged, now);
}

// W-5, L-8: желание исчезает из вишлистов `locked` (`lockShares`). `remove` — само изменение
// (`deleted_at` или DELETE строки состава): выполняется после фиксации названия, иначе каскад от
// wishlist_item удалил бы незафиксированные строки (R-7).
export async function recordRemoved(
  context: RecordContext,
  wish: { id: string; title: string },
  { wishlistIds, shares }: LockedShares,
  remove: () => Promise<void>,
): Promise<FeedRecipient[]> {
  const { tx, budget, scope, limits } = context;

  // Строка ленты есть, только пока есть доступ (I-1): нет доступов — фиксировать нечего.
  if (shares.length === 0) {
    await budget.restore();
    await remove();
    return [];
  }

  const now = await stampRecordTime(tx, scope.familyId);
  // S-2: у ранее исчезнувших строк live_wish_id уже NULL — их название не переписывается.
  const live = and(
    eq(feedEntry.familyId, scope.familyId),
    eq(feedEntry.wishId, wish.id),
    inArray(feedEntry.wishlistId, wishlistIds),
    isNotNull(feedEntry.liveWishId),
  );

  // SR-5: блокируются все живые строки по первичному ключу, в память возвращаются только «добавлено»
  // не старше 24 часов — их удаляет FR-033. CTE с FOR UPDATE PostgreSQL не встраивает во внешний
  // запрос: условие внешнего запроса набор блокируемых строк не сужает.
  const locked = tx.$with('locked').as(
    tx
      .select(rowColumns)
      .from(feedEntry)
      .where(live)
      .orderBy(...rowOrder())
      .for('update'),
  );
  await budget.beforeLock();
  const rows = await tx
    .with(locked)
    .select()
    .from(locked)
    .where(
      and(
        eq(locked.type, 'wish_added'),
        gte(locked.createdAt, new Date(now.getTime() - MERGE_WINDOW_MS)),
      ),
    );
  await budget.restore();

  const merged = mergeRemoved({
    shares,
    wishId: wish.id,
    wishTitle: wish.title,
    rows,
    now,
    newEntryId: randomUUID,
  });

  if (merged.delete.length > 0) {
    // Запись «добавлено» — об одном вишлисте и одном получателе: entry_id и желание задают строку.
    await tx.delete(feedEntry).where(and(live, inArray(feedEntry.entryId, merged.delete)));
  }
  // Всегда: сколько живых строк осталось, операция не знает (SR-5).
  await tx
    .update(feedEntry)
    .set({ liveWishId: null, wishTitle: wish.title, titleFrozenAt: now })
    .where(live);

  await remove();
  await writeRows(context, merged.insert);
  await assertRecordAge(tx, now, limits.recordMaxAgeMs);

  return recipientsOf(context, merged.insert, now);
}
