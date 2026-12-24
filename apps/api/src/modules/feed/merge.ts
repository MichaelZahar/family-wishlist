import { WISH_FIELDS, type WishField } from '@family-wishlist/shared';

// Правила объединения записей ленты (specs/009-updates-feed/research.md, R-4; FR-031…FR-039).
// Чистые функции: время, строки и источник `entry_id` — аргументы; БД и часов нет.

// FR-031…FR-033: срок объединения, включительно.
export const MERGE_WINDOW_MS = 24 * 60 * 60 * 1000;

// Доступ получателя к вишлисту.
export type FeedShare = {
  wishlistId: string;
  recipientProfileId: string;
};

// Строка `feed_entry` без `family_id`: его добавляет запись в БД из области операции (C5).
export type FeedRow = {
  entryId: string;
  wishlistId: string;
  wishId: string;
  recipientProfileId: string;
  type: 'wish_added' | 'wish_updated' | 'wish_removed';
  createdAt: Date;
  occurredAt: Date;
  changedFields: WishField[] | null;
  position: number | null;
  liveWishId: string | null;
  wishTitle: string | null;
  titleFrozenAt: Date | null;
};

export type FeedRowKey = Pick<FeedRow, 'entryId' | 'wishlistId' | 'wishId'>;

type MergeContext = {
  shares: readonly FeedShare[];
  now: Date;
  newEntryId: () => string;
};

// Строки ленты этого желания у получателей из `shares`.
type WishContext = MergeContext & {
  wishId: string;
  rows: readonly FeedRow[];
};

function isFresh(since: Date, now: Date): boolean {
  return now.getTime() - since.getTime() <= MERGE_WINDOW_MS;
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(keyOf(item));
    if (group) group.push(item);
    else groups.set(keyOf(item), [item]);
  }
  return groups;
}

function sharesByRecipient(shares: readonly FeedShare[]): Map<string, FeedShare[]> {
  return groupBy(shares, ({ recipientProfileId }) => recipientProfileId);
}

// Один `entry_id` на получателя (FR-017, FR-035, FR-037); запрашивается при первой строке.
function lazyEntryId(newEntryId: () => string): () => string {
  let entryId: string | undefined;
  return () => (entryId ??= newEntryId());
}

// Пара «получатель + вишлист».
function shareKey({ recipientProfileId, wishlistId }: FeedShare): string {
  return `${recipientProfileId}|${wishlistId}`;
}

// Строки «добавлено» желания не старше 24 часов по парам «получатель + вишлист» (SR-5): один проход
// по строкам вместо прохода на каждый доступ.
function freshAddedByShare(rows: readonly FeedRow[], now: Date): Map<string, FeedRow[]> {
  return groupBy(
    rows.filter((row) => row.type === 'wish_added' && isFresh(row.createdAt, now)),
    shareKey,
  );
}

function newRow(
  share: FeedShare,
  now: Date,
  fields: Pick<FeedRow, 'entryId' | 'wishId' | 'type'> & Partial<FeedRow>,
): FeedRow {
  return {
    wishlistId: share.wishlistId,
    recipientProfileId: share.recipientProfileId,
    createdAt: now,
    occurredAt: now,
    changedFields: null,
    position: null,
    liveWishId: fields.wishId,
    wishTitle: null,
    titleFrozenAt: null,
    ...fields,
  };
}

// L-7: одно действие — одна запись у каждого получателя (FR-035).
export function mergeAdded({
  shares,
  items,
  now,
  newEntryId,
}: MergeContext & {
  items: readonly { wishId: string; position: number }[];
}): FeedRow[] {
  return [...sharesByRecipient(shares).values()].flatMap((recipientShares) => {
    const entryId = lazyEntryId(newEntryId);

    return recipientShares.flatMap((share) =>
      items.map(({ wishId, position }) =>
        newRow(share, now, { entryId: entryId(), wishId, type: 'wish_added', position }),
      ),
    );
  });
}

// Запись «изменено», которую дополняет правка (FR-031), или `undefined`. Начало окна —
// `min(created_at)` оставшихся строк, в том числе зафиксированных. После отзыва вишлиста открытых
// записей бывает две: берётся более поздняя по началу, при равенстве — с большим `entry_id`.
function openEntry(
  rows: readonly FeedRow[],
  targets: readonly FeedShare[],
  now: Date,
): FeedRow[] | undefined {
  const targetWishlists = new Set(targets.map(({ wishlistId }) => wishlistId));
  const updated = rows.filter(({ type }) => type === 'wish_updated');

  const open = [...groupBy(updated, ({ entryId }) => entryId)]
    .map(([entryId, entryRows]) => ({
      entryId,
      entryRows,
      startedAt: new Date(Math.min(...entryRows.map(({ createdAt }) => createdAt.getTime()))),
    }))
    .filter(
      ({ startedAt, entryRows }) =>
        isFresh(startedAt, now) &&
        // Желание вернулось в вишлист: зафиксированную строку правка не размораживает (R-7), а
        // вторая строка с тем же ключом невозможна — нужна новая запись.
        !entryRows.some((row) => row.liveWishId === null && targetWishlists.has(row.wishlistId)),
    )
    .sort(
      (a, b) => b.startedAt.getTime() - a.startedAt.getTime() || (a.entryId < b.entryId ? 1 : -1),
    );

  return open[0]?.entryRows;
}

// W-4: `shares` — доступы ко всем вишлистам, где желание есть. Результат — строки для вставки или
// замены по ключу `(entry_id, wishlist_id, wish_id)`.
export function mergeUpdated({
  shares,
  wishId,
  rows,
  changedFields,
  now,
  newEntryId,
}: WishContext & { changedFields: readonly WishField[] }): FeedRow[] {
  const freshAdded = freshAddedByShare(rows, now);

  return [...sharesByRecipient(shares)].flatMap(([recipientProfileId, recipientShares]) => {
    // FR-032: «добавлено» моложе 24 часов — правка в этом вишлисте не показывается.
    const targets = recipientShares.filter((share) => !freshAdded.has(shareKey(share)));
    const entry = openEntry(
      rows.filter((row) => row.recipientProfileId === recipientProfileId),
      targets,
      now,
    );
    const entryId = lazyEntryId(() => entry?.[0]?.entryId ?? newEntryId());

    return targets.map((share) => {
      const previous = entry?.find(({ wishlistId }) => wishlistId === share.wishlistId);
      // FR-038: у строки только поля, изменённые, пока получатель видел желание в этом вишлисте.
      const known = new Set([...(previous?.changedFields ?? []), ...changedFields]);
      const merged = WISH_FIELDS.filter((field) => known.has(field));

      return previous
        ? { ...previous, changedFields: merged, occurredAt: now }
        : newRow(share, now, {
            entryId: entryId(),
            wishId,
            type: 'wish_updated',
            changedFields: merged,
          });
    });
  });
}

// W-5, L-8: `shares` — доступы к вишлистам, откуда желание исчезает. Из `rows` нужны только
// «добавлено» не старше 24 часов, прочие не влияют на результат (SR-5). Фиксацию названия прочих строк
// выполняет запись в БД (R-7).
export function mergeRemoved({
  shares,
  wishId,
  wishTitle,
  rows,
  now,
  newEntryId,
}: WishContext & { wishTitle: string }): { insert: FeedRow[]; delete: FeedRowKey[] } {
  const result: { insert: FeedRow[]; delete: FeedRowKey[] } = { insert: [], delete: [] };
  const freshAdded = freshAddedByShare(rows, now);

  for (const recipientShares of sharesByRecipient(shares).values()) {
    const entryId = lazyEntryId(newEntryId);

    for (const share of recipientShares) {
      const added = freshAdded.get(shareKey(share));

      if (added) {
        // FR-033: добавлено и исчезло за 24 часа — в ленте не остаётся ничего.
        result.delete.push(
          ...added.map((row) => ({
            entryId: row.entryId,
            wishlistId: row.wishlistId,
            wishId: row.wishId,
          })),
        );
      } else {
        result.insert.push(
          newRow(share, now, {
            entryId: entryId(),
            wishId,
            type: 'wish_removed',
            liveWishId: null,
            wishTitle,
            titleFrozenAt: now,
          }),
        );
      }
    }
  }

  return result;
}
