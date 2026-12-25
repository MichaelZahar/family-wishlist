import {
  FEED_PAGE_SIZE,
  WISH_FIELDS,
  type FeedEntry,
  type FeedResponse,
  type FeedWishlist,
} from '@family-wishlist/shared';
import {
  and,
  count,
  countDistinct,
  desc,
  eq,
  gt,
  gte,
  inArray,
  lt,
  max,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { unionAll } from 'drizzle-orm/pg-core';

import type { RecipientScope } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { applyLockLimits, type Tx } from '../../db/lock-limits.js';
import {
  feedEntry,
  feedMark,
  profile,
  wish,
  wishlist,
  wishlistShare,
} from '../../db/schema/index.js';
import { encodeCursor, type WishCursor } from '../wishes/cursor.js';
import { readAsOf, retainedSince } from './clock.js';

// Чтение ленты, счётчик и отметка просмотра (specs/009-updates-feed/research.md, R-2, R-5, R-7…R-9).
// Запись — строки `feed_entry` с одним `entry_id` либо доступ `wishlist_share` («вам открыли
// вишлист»): время — `created_at`, id — `wishlist_id` (R-2). Метод принимает RecipientScope первым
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

// Строки получателя не старше 90 дней (FR-041). Запись видна, если такая строка у неё есть: самая
// поздняя строка задаёт время записи и под условие попадает, поэтому `max()` не меняется. Состав
// записи (`rowsOf`) — все её строки.
function retainedOf(scope: RecipientScope, now: Date) {
  return and(ofRecipient(scope), gte(feedEntry.occurredAt, retainedSince(now)));
}

// Доступы получателя, открытые не раньше 90 дней назад: открытия в ленте и счётчике.
function openedTo(scope: RecipientScope, now: Date) {
  return and(
    eq(wishlistShare.familyId, scope.familyId),
    eq(wishlistShare.recipientProfileId, scope.profileId),
    gte(wishlistShare.createdAt, retainedSince(now)),
  );
}

// Записи строго после курсора в порядке ленты (FR-040); значения — параметры запроса.
function afterCursor(cursor: WishCursor): SQL {
  return sql`(${entryTime}, ${feedEntry.entryId}) < (${cursor.createdAt.toISOString()}::timestamptz, ${cursor.id}::uuid)`;
}

// То же для открытий.
function openedAfterCursor(cursor: WishCursor): SQL | undefined {
  return or(
    lt(wishlistShare.createdAt, cursor.createdAt),
    and(eq(wishlistShare.createdAt, cursor.createdAt), lt(wishlistShare.wishlistId, cursor.id)),
  );
}

type PageItem = { kind: 'wish' | 'opened'; id: string; time: Date };

// Место страницы: записи о желаниях и открытия в общем порядке `(время, id)` по убыванию.
// На одну запись больше страницы — признак следующей.
async function pageOf(
  tx: Tx,
  scope: RecipientScope,
  after: WishCursor | undefined,
  now: Date,
): Promise<PageItem[]> {
  // Имена столбцов результата задаёт первая часть.
  const wishEntries = tx
    .select({
      kind: sql<PageItem['kind']>`'wish'`.as('kind'),
      id: sql<string>`${feedEntry.entryId}`.as('id'),
      time: entryTime.as('time'),
    })
    .from(feedEntry)
    .where(retainedOf(scope, now))
    .groupBy(feedEntry.entryId)
    .having(after === undefined ? undefined : afterCursor(after));
  const openings = tx
    .select({
      kind: sql<PageItem['kind']>`'opened'`.as('kind'),
      id: sql<string>`${wishlistShare.wishlistId}`.as('id'),
      time: sql<Date | null>`${wishlistShare.createdAt}`.as('time'),
    })
    .from(wishlistShare)
    .where(and(openedTo(scope, now), after === undefined ? undefined : openedAfterCursor(after)));

  const rows = await unionAll(wishEntries, openings)
    .orderBy(sql`"time" DESC, "id" DESC`)
    .limit(FEED_PAGE_SIZE + 1);

  // max() по непустой группе не бывает NULL: столбец NOT NULL.
  return rows.map(({ kind, id, time }) => ({ kind, id, time: time! }));
}

function idsOf(page: readonly PageItem[], kind: PageItem['kind']): string[] {
  return page.filter((item) => item.kind === kind).map(({ id }) => id);
}

// Открытые вишлисты страницы с текущими названием и именем владельца (FR-006, FR-022).
async function openedOf(tx: Tx, scope: RecipientScope, wishlistIds: readonly string[]) {
  if (wishlistIds.length === 0) return [];

  return tx
    .select({
      id: wishlist.id,
      title: wishlist.title,
      ownerDisplayName: profile.displayName,
    })
    .from(wishlistShare)
    .innerJoin(
      wishlist,
      and(eq(wishlist.id, wishlistShare.wishlistId), eq(wishlist.familyId, wishlistShare.familyId)),
    )
    .innerJoin(
      profile,
      and(eq(profile.id, wishlist.ownerProfileId), eq(profile.familyId, wishlist.familyId)),
    )
    .where(
      and(
        eq(wishlistShare.familyId, scope.familyId),
        eq(wishlistShare.recipientProfileId, scope.profileId),
        inArray(wishlistShare.wishlistId, [...wishlistIds]),
        ne(wishlist.ownerProfileId, scope.profileId),
      ),
    );
}

type OpenedRow = Awaited<ReturnType<typeof openedOf>>[number];

function toOpened({ id, time }: PageItem, row: OpenedRow | undefined): FeedEntry | undefined {
  return (
    row && {
      id,
      type: 'wishlist_opened',
      time: time.toISOString(),
      ownerDisplayName: row.ownerDisplayName,
      wishlists: [{ id: row.id, title: row.title }],
    }
  );
}

// Строки записей страницы с текущими названиями и именем владельца (FR-006). Порядок — вишлисты,
// открытые последними, первыми, как SH-1.
//
// Сначала строки ленты, затем по каждой — доступ, вишлист, владелец и желание по ключам. Обычное
// соединение планировщик начинает с семьи, если статистика таблиц неполна: он обходит все её
// вишлисты и для каждого ищет все `entry_id` страницы (SC-009). Строке ленты отвечает не больше
// одной строки `details`, поэтому LIMIT 1 результат не меняет, но не даёт планировщику раскрыть
// подзапрос и сменить порядок.
async function rowsOf(tx: Tx, scope: RecipientScope, entryIds: readonly string[]) {
  if (entryIds.length === 0) return [];

  const details = tx
    .select({
      sharedAt: wishlistShare.createdAt,
      currentTitle: sql<string>`${wish.title}`.as('current_title'),
      wishlistTitle: sql<string>`${wishlist.title}`.as('wishlist_title'),
      ownerDisplayName: profile.displayName,
    })
    .from(wishlistShare)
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
        eq(wishlistShare.wishlistId, feedEntry.wishlistId),
        eq(wishlistShare.recipientProfileId, feedEntry.recipientProfileId),
        eq(wishlistShare.familyId, feedEntry.familyId),
        // Изменения своего вишлиста в ленту не входят (R-8), как SH-1.
        ne(wishlist.ownerProfileId, scope.profileId),
      ),
    )
    .limit(1)
    .as('details');

  return tx
    .select({
      entryId: feedEntry.entryId,
      type: feedEntry.type,
      changedFields: feedEntry.changedFields,
      position: feedEntry.position,
      frozenTitle: feedEntry.wishTitle,
      titleFrozenAt: feedEntry.titleFrozenAt,
      currentTitle: details.currentTitle,
      wishlistId: feedEntry.wishlistId,
      wishlistTitle: details.wishlistTitle,
      ownerDisplayName: details.ownerDisplayName,
    })
    .from(feedEntry)
    .innerJoinLateral(details, sql`true`)
    .where(and(ofRecipient(scope), inArray(feedEntry.entryId, [...entryIds])))
    .orderBy(desc(details.sharedAt), desc(feedEntry.wishlistId));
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
  now: Date,
): Promise<FeedResponse> {
  const asOf = after === undefined ? await readAsOf(db, scope.familyId) : null;

  return db.transaction(
    async (tx) => {
      const found = await pageOf(tx, scope, after, now);
      const page = found.slice(0, FEED_PAGE_SIZE);
      const last = page.at(-1);
      const rows = Map.groupBy(
        await rowsOf(tx, scope, idsOf(page, 'wish')),
        ({ entryId }) => entryId,
      );
      const opened = new Map(
        (await openedOf(tx, scope, idsOf(page, 'opened'))).map((row) => [row.id, row]),
      );

      return {
        entries: page.flatMap(
          (item) =>
            (item.kind === 'opened'
              ? toOpened(item, opened.get(item.id))
              : toEntry(item, rows.get(item.id) ?? [])) ?? [],
        ),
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

// FD-2 (R-9): новые записи — строго позже отметки; отметки нет — все. Равно числу записей FD-1 с
// `time > viewedAt`: у записи есть строка позже отметки тогда и только тогда, когда позже неё
// `max(occurred_at)`. Один запрос — один снимок для отметки и обеих частей.
async function countNew(db: Db, scope: RecipientScope, now: Date): Promise<number> {
  const mark = db
    .select({ viewedAt: feedMark.viewedAt })
    .from(feedMark)
    .where(
      and(eq(feedMark.recipientProfileId, scope.profileId), eq(feedMark.familyId, scope.familyId)),
    );
  const viewedAt = sql`COALESCE((${mark.getSQL()}), '-infinity'::timestamptz)`;
  const wishEntries = db
    .select({ value: countDistinct(feedEntry.entryId) })
    .from(feedEntry)
    .where(and(retainedOf(scope, now), gt(feedEntry.occurredAt, viewedAt)));
  const openings = db
    .select({ value: count() })
    .from(wishlistShare)
    .where(and(openedTo(scope, now), gt(wishlistShare.createdAt, viewedAt)));

  const { rows } = await db.execute<{ count: number }>(
    sql`SELECT ((${wishEntries.getSQL()}) + (${openings.getSQL()}))::int AS count`,
  );

  return rows[0]!.count;
}

// FD-3 (R-5, R-13): `viewed_at` = GREATEST(прежнее, LEAST(asOf, время БД)). Время БД — до
// миллисекунды вниз: приведение к timestamptz(3) округлило бы его вверх, и запись, сделанная сразу
// после, стала бы просмотренной. Строка — из своего профиля под FOR KEY SHARE с пределом ожидания
// (P-23): незавершённую E-12 запрос ждёт, профиля после неё нет — вставлять нечего, false.
async function markViewed(db: Db, scope: RecipientScope, asOf: Date): Promise<boolean> {
  return db.transaction(async (tx) => {
    await applyLockLimits(tx);
    const { rows } = await tx.execute(sql`
      INSERT INTO ${feedMark} (recipient_profile_id, family_id, viewed_at)
      SELECT ${profile.id}, ${profile.familyId},
        LEAST(${asOf.toISOString()}::timestamptz, date_trunc('milliseconds', statement_timestamp()))
      FROM ${profile}
      WHERE ${and(eq(profile.id, scope.profileId), eq(profile.familyId, scope.familyId))}
      FOR KEY SHARE
      ON CONFLICT (recipient_profile_id) DO UPDATE
        SET viewed_at = GREATEST(${feedMark.viewedAt}, excluded.viewed_at)
      RETURNING recipient_profile_id`);

    return rows.length > 0;
  });
}

export interface FeedRepository {
  feedPage(scope: RecipientScope, after?: WishCursor, now?: Date): Promise<FeedResponse>;
  countNew(scope: RecipientScope, now?: Date): Promise<number>;
  markViewed(scope: RecipientScope, asOf: Date): Promise<boolean>;
}

// Методы принимают RecipientScope первым аргументом; соединение с БД связано заранее.
export function createFeedRepository(db: Db): FeedRepository {
  return {
    feedPage: (scope, after, now = new Date()) => feedPage(db, scope, after, now),
    countNew: (scope, now = new Date()) => countNew(db, scope, now),
    markViewed: (scope, asOf) => markViewed(db, scope, asOf),
  };
}
