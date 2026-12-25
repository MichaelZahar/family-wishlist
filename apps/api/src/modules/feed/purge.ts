import { and, asc, count, eq, inArray, lt, max, sql, sum } from 'drizzle-orm';

import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/lock-limits.js';
import { feedEntry } from '../../db/schema/index.js';
import { retainedSince } from './clock.js';

// Очистка ленты (specs/009-updates-feed/research.md, R-11; ADR-010): срок 90 дней и предел строк
// получателя. Пачка — отдельная транзакция. Блокируются только строки `feed_entry` и только со
// SKIP LOCKED: очистка не ждёт чужих строк, поэтому в круговое ожидание не входит (R-3). Запуск
// заканчивается, когда пачка ничего не удалила (N-9). Возвращается только число удалённых строк.

export const FEED_ROW_LIMIT = 20_000;

// Пачка предела больше на строки последней записи: запись удаляется целиком, в ней ≤ 50 строк.
const BATCH_ROWS = 1_000;
const BATCH_TIMEOUT = '5s';

// Получатель, которому операция добавила строки.
export type FeedRecipient = { readonly familyId: string; readonly profileId: string };

type PurgeOptions = {
  // Остановка процесса (N-4): проверяется перед каждой пачкой.
  signal?: AbortSignal | undefined;
};

async function inBatches(
  db: Db,
  { signal }: PurgeOptions,
  deleteBatch: (tx: Tx) => Promise<number>,
): Promise<number> {
  let total = 0;
  while (!signal?.aborted) {
    const deleted = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('statement_timeout', ${BATCH_TIMEOUT}, true)`);
      return deleteBatch(tx);
    });
    if (deleted === 0) break;
    total += deleted;
  }

  return total;
}

// Строки записей, просроченных целиком, у всех семей. Единственный запрос продукта без условия по
// `family_id` (ADR-010): условие — только срок, содержимое строк не возвращается.
// ARRAY(…) вычисляется один раз: в `IN (… LIMIT)` планировщик может повторить выборку и удалить
// больше пачки. Время записи — подзапросом, а не NOT EXISTS: его планировщик превратил бы в соединение
// со всей таблицей, а так читаются только строки пачки по `feed_entry_occurred_idx`.
export function purgeExpiredFeed(
  db: Db,
  { now = new Date(), signal }: PurgeOptions & { now?: Date | undefined } = {},
): Promise<number> {
  const since = sql`${retainedSince(now).toISOString()}::timestamptz`;

  return inBatches(db, { signal }, async (tx) => {
    const { rowCount } = await tx.execute(sql`
      DELETE FROM feed_entry WHERE ctid = ANY (ARRAY(
        SELECT expired.ctid
        FROM feed_entry AS expired
        WHERE expired.occurred_at < ${since}
          AND ${since} > (
            SELECT max(entry.occurred_at) FROM feed_entry AS entry
            WHERE entry.entry_id = expired.entry_id
          )
        ORDER BY expired.occurred_at, expired.entry_id
        LIMIT ${BATCH_ROWS}
        FOR UPDATE OF expired SKIP LOCKED
      ))`);

    return rowCount ?? 0;
  });
}

function ofRecipient({ familyId, profileId }: FeedRecipient) {
  return and(eq(feedEntry.familyId, familyId), eq(feedEntry.recipientProfileId, profileId));
}

const entrySize = count();
const entryTime = max(feedEntry.occurredAt);

type EntryState = { entryId: string; size: number; time: Date | null };

// Пачка самых старых записей сверх предела. Порядок — FD-1: остаются записи, чья сумма строк от
// новых к старым не больше `limit`. Удаление начинается со старых: иначе после удаления первой не
// поместившейся записи более старые поместились бы.
async function surplusEntries(
  tx: Tx,
  recipient: FeedRecipient,
  limit: number,
): Promise<EntryState[]> {
  // Обычно предел не превышен: проверка только по индексу, без группировки.
  const over = await tx
    .select({ one: sql`1` })
    .from(feedEntry)
    .where(ofRecipient(recipient))
    .limit(1)
    .offset(limit);
  if (over.length === 0) return [];

  const entries = tx
    .select({
      entryId: feedEntry.entryId,
      size: entrySize.as('size'),
      time: entryTime.as('time'),
      newerAndOwn:
        sql<number>`sum(${entrySize}) OVER (ORDER BY ${entryTime} DESC, ${feedEntry.entryId} DESC)`.as(
          'newer_and_own',
        ),
    })
    .from(feedEntry)
    .where(ofRecipient(recipient))
    .groupBy(feedEntry.entryId)
    .as('entries');
  const surplus = tx
    .select({
      entryId: entries.entryId,
      size: entries.size,
      time: entries.time,
      older:
        sql<number>`${sum(entries.size)} OVER (ORDER BY ${entries.time}, ${entries.entryId}) - ${entries.size}`.as(
          'older',
        ),
    })
    .from(entries)
    .where(sql`${entries.newerAndOwn} > ${limit}`)
    .as('surplus');

  return tx
    .select({ entryId: surplus.entryId, size: surplus.size, time: surplus.time })
    .from(surplus)
    .where(lt(surplus.older, BATCH_ROWS));
}

// Самые старые записи получателя сверх `limit` строк, только целиком (FR-041, I-7, I-8).
export function trimRecipientFeed(
  db: Db,
  recipient: FeedRecipient,
  limit: number = FEED_ROW_LIMIT,
  { signal }: PurgeOptions = {},
): Promise<number> {
  return inBatches(db, { signal }, async (tx) => {
    const surplus = await surplusEntries(tx, recipient, limit);
    if (surplus.length === 0) return 0;

    const ofEntries = (entryIds: string[]) =>
      and(ofRecipient(recipient), inArray(feedEntry.entryId, entryIds));
    const surplusIds = surplus.map(({ entryId }) => entryId);

    const locked = Map.groupBy(
      await tx
        .select({ entryId: feedEntry.entryId })
        .from(feedEntry)
        .where(ofEntries(surplusIds))
        .orderBy(asc(feedEntry.entryId), asc(feedEntry.wishlistId), asc(feedEntry.wishId))
        .for('update', { skipLocked: true }),
      ({ entryId }) => entryId,
    );

    // Отдельный запрос видит всё, что зафиксировано до блокировки. Дополнение (W-4) сначала блокирует
    // все строки записи, поэтому после этой сверки новых строк у неё не появится.
    const current = await tx
      .select({ entryId: feedEntry.entryId, size: entrySize, time: entryTime })
      .from(feedEntry)
      .where(ofEntries(surplusIds))
      .groupBy(feedEntry.entryId);
    const chosen = new Map(surplus.map((entry) => [entry.entryId, entry]));
    const whole = current.filter(({ entryId, size, time }) => {
      const before = chosen.get(entryId);
      return (
        size === before?.size &&
        size === locked.get(entryId)?.length &&
        time?.getTime() === before.time?.getTime()
      );
    });
    if (whole.length === 0) return 0;

    const { rowCount } = await tx
      .delete(feedEntry)
      .where(ofEntries(whole.map(({ entryId }) => entryId)));

    return rowCount ?? 0;
  });
}
