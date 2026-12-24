import {
  FEED_PAGE_SIZE,
  WISH_FIELDS,
  type FeedEntry,
  type FeedResponse,
  type FeedWishlist,
} from '@family-wishlist/shared';
import { and, desc, eq, inArray, max, ne, sql, type SQL } from 'drizzle-orm';

import type { RecipientScope } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/lock-limits.js';
import {
  feedEntry,
  feedMark,
  profile,
  wish,
  wishlist,
  wishlistShare,
} from '../../db/schema/index.js';
import { encodeCursor, type WishCursor } from '../wishes/cursor.js';
import { readAsOf } from './clock.js';

// Чтение ленты (specs/009-updates-feed/research.md, R-7, R-8). Метод принимает RecipientScope первым
// аргументом: только строки актора в его семье (C5, I-1). Доступ отдельно не проверяется — строки без
// него нет (FK на wishlist_share, D-28).

// Время записи — последнее изменение её строк.
const entryTime = max(feedEntry.occurredAt);

function ofRecipient(scope: RecipientScope) {
  return and(
    eq(feedEntry.familyId, scope.familyId),
    eq(feedEntry.recipientProfileId, scope.profileId),
  );
}

// Записи строго после курсора в порядке ленты (FR-040); значения — параметры запроса.
function afterCursor(cursor: WishCursor): SQL {
  return sql`(${entryTime}, ${feedEntry.entryId}) < (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id}::uuid)`;
}

type PageItem = { id: string; time: Date };

// На одну запись больше страницы — признак следующей.
async function pageOf(
  tx: Tx,
  scope: RecipientScope,
  after: WishCursor | undefined,
): Promise<PageItem[]> {
  const rows = await tx
    .select({ id: feedEntry.entryId, time: entryTime })
    .from(feedEntry)
    .where(ofRecipient(scope))
    .groupBy(feedEntry.entryId)
    .having(after === undefined ? undefined : afterCursor(after))
    .orderBy(desc(entryTime), desc(feedEntry.entryId))
    .limit(FEED_PAGE_SIZE + 1);

  // max() по непустой группе не бывает NULL: столбец NOT NULL.
  return rows.map(({ id, time }) => ({ id, time: time! }));
}

// Строки записей страницы с текущими названиями и именем владельца (FR-006). Порядок — вишлисты,
// открытые последними, первыми, как SH-1.
async function rowsOf(tx: Tx, scope: RecipientScope, entryIds: readonly string[]) {
  if (entryIds.length === 0) return [];

  return tx
    .select({
      entryId: feedEntry.entryId,
      type: feedEntry.type,
      changedFields: feedEntry.changedFields,
      position: feedEntry.position,
      frozenTitle: feedEntry.wishTitle,
      titleFrozenAt: feedEntry.titleFrozenAt,
      currentTitle: wish.title,
      wishlistId: wishlist.id,
      wishlistTitle: wishlist.title,
      ownerDisplayName: profile.displayName,
    })
    .from(feedEntry)
    .innerJoin(
      wishlistShare,
      and(
        eq(wishlistShare.wishlistId, feedEntry.wishlistId),
        eq(wishlistShare.recipientProfileId, feedEntry.recipientProfileId),
        eq(wishlistShare.familyId, feedEntry.familyId),
      ),
    )
    .innerJoin(
      wishlist,
      and(eq(wishlist.id, feedEntry.wishlistId), eq(wishlist.familyId, feedEntry.familyId)),
    )
    .innerJoin(
      profile,
      and(eq(profile.id, wishlist.ownerProfileId), eq(profile.familyId, wishlist.familyId)),
    )
    .innerJoin(wish, and(eq(wish.id, feedEntry.wishId), eq(wish.familyId, feedEntry.familyId)))
    .where(
      and(
        ofRecipient(scope),
        inArray(feedEntry.entryId, [...entryIds]),
        // Изменения своего вишлиста в ленту не входят (R-8), как SH-1.
        ne(wishlist.ownerProfileId, scope.profileId),
      ),
    )
    .orderBy(desc(wishlistShare.createdAt), desc(wishlistShare.wishlistId));
}

type EntryRow = Awaited<ReturnType<typeof rowsOf>>[number];

// R-7: желание в вишлисте хотя бы по одной строке — текущее название, иначе — зафиксированное
// последним.
function titleOf(rows: readonly EntryRow[]): string {
  let latest: EntryRow | undefined;
  for (const row of rows) {
    if (row.frozenTitle === null) return row.currentTitle;
    if (!latest || row.titleFrozenAt!.getTime() > latest.titleFrozenAt!.getTime()) latest = row;
  }

  return latest!.frozenTitle!;
}

function toEntry({ id, time }: PageItem, rows: readonly EntryRow[]): FeedEntry | undefined {
  const [first] = rows;
  if (!first) return undefined;

  const wishlists = new Map<string, FeedWishlist>(
    rows.map((row) => [row.wishlistId, { id: row.wishlistId, title: row.wishlistTitle }]),
  );
  const base = {
    id,
    time: time.toISOString(),
    ownerDisplayName: first.ownerDisplayName,
    wishlists: [...wishlists.values()],
  };

  switch (first.type) {
    case 'wish_added':
      return {
        ...base,
        type: first.type,
        wishCount: rows.length,
        // Первые три — по месту при добавлении: состав вишлиста мог измениться (R-8).
        wishTitles: rows
          .toSorted((a, b) => a.position! - b.position!)
          .slice(0, 3)
          .map((row) => titleOf([row])),
      };
    case 'wish_updated': {
      const changed = new Set(rows.flatMap((row) => row.changedFields ?? []));
      return {
        ...base,
        type: first.type,
        wishTitle: titleOf(rows),
        changedFields: WISH_FIELDS.filter((field) => changed.has(field)),
      };
    }
    case 'wish_removed':
      return { ...base, type: first.type, wishTitle: titleOf(rows) };
  }
}

async function viewedAtOf(tx: Tx, scope: RecipientScope): Promise<string | null> {
  const [mark] = await tx
    .select({ viewedAt: feedMark.viewedAt })
    .from(feedMark)
    .where(
      and(eq(feedMark.recipientProfileId, scope.profileId), eq(feedMark.familyId, scope.familyId)),
    );

  return mark?.viewedAt.toISOString() ?? null;
}

// FD-1 (R-8). Первая страница: `asOf` — отдельным запросом ДО транзакции (R-5, N-1), снимок
// `REPEATABLE READ` берётся после него. Отметку не меняет.
async function feedPage(
  db: Db,
  scope: RecipientScope,
  after: WishCursor | undefined,
): Promise<FeedResponse> {
  const asOf = after === undefined ? await readAsOf(db, scope.familyId) : null;

  return db.transaction(
    async (tx) => {
      const found = await pageOf(tx, scope, after);
      const page = found.slice(0, FEED_PAGE_SIZE);
      const last = page.at(-1);
      const rows = Map.groupBy(
        await rowsOf(
          tx,
          scope,
          page.map(({ id }) => id),
        ),
        ({ entryId }) => entryId,
      );

      return {
        entries: page.flatMap((item) => toEntry(item, rows.get(item.id) ?? []) ?? []),
        nextCursor:
          found.length > FEED_PAGE_SIZE && last
            ? encodeCursor({ createdAt: last.time, id: last.id })
            : null,
        asOf: asOf?.toISOString() ?? null,
        viewedAt: await viewedAtOf(tx, scope),
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export interface FeedRepository {
  feedPage(scope: RecipientScope, after?: WishCursor): Promise<FeedResponse>;
}

// Методы принимают RecipientScope первым аргументом; соединение с БД связано заранее.
export function createFeedRepository(db: Db): FeedRepository {
  return {
    feedPage: (scope, after) => feedPage(db, scope, after),
  };
}
