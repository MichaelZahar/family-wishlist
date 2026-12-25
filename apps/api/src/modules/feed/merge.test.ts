import type { WishField } from '@family-wishlist/shared';
import { describe, expect, it } from 'vitest';

import {
  type FeedRow,
  type FeedShare,
  MERGE_WINDOW_MS,
  mergeAdded,
  mergeRemoved,
  mergeUpdated,
} from './merge.js';

// F14 T006: правила объединения (specs/009-updates-feed/research.md, R-4; FR-031…FR-039, SC-007).
// Чистые функции: время `now` и источник `entry_id` — аргументы, БД и часов нет.
// `rows` — строки ленты этого желания у получателей из `shares`; `shares` правки — доступы ко всем
// вишлистам, где желание есть, `shares` исчезновения — к вишлистам, откуда оно исчезает.

const HOUR = 3_600_000;
const START = Date.parse('2027-02-14T09:00:00.000Z');

const WISH = 'wish-1';
const L1 = 'wishlist-1';
const L2 = 'wishlist-2';
const L3 = 'wishlist-3';
const B = 'recipient-b';
const C = 'recipient-c';

// Момент через `hours` часов и `ms` миллисекунд после начала сценария.
function at(hours: number, ms = 0): Date {
  return new Date(START + hours * HOUR + ms);
}

function share(wishlistId: string, recipientProfileId = B): FeedShare {
  return { wishlistId, recipientProfileId };
}

function entryIds(): () => string {
  let next = 0;
  return () => {
    next += 1;
    return `new-${next}`;
  };
}

function row(
  fields: Pick<FeedRow, 'type' | 'entryId' | 'wishlistId' | 'createdAt'> & Partial<FeedRow>,
): FeedRow {
  const wishId = fields.wishId ?? WISH;

  return {
    wishId,
    recipientProfileId: B,
    occurredAt: fields.createdAt,
    changedFields: null,
    position: null,
    liveWishId: wishId,
    wishTitle: null,
    titleFrozenAt: null,
    ...fields,
  };
}

function addedRow(wishlistId: string, createdAt: Date, fields: Partial<FeedRow> = {}): FeedRow {
  return row({
    type: 'wish_added',
    entryId: `added-${wishlistId}`,
    wishlistId,
    createdAt,
    position: 1,
    ...fields,
  });
}

function updatedRow(
  wishlistId: string,
  createdAt: Date,
  changedFields: WishField[],
  fields: Partial<FeedRow> = {},
): FeedRow {
  return row({
    type: 'wish_updated',
    entryId: 'updated-1',
    wishlistId,
    createdAt,
    changedFields,
    ...fields,
  });
}

function frozen(title: string, frozenAt: Date): Partial<FeedRow> {
  return { liveWishId: null, wishTitle: title, titleFrozenAt: frozenAt };
}

type UpdateInput = {
  shares: FeedShare[];
  rows?: FeedRow[];
  changedFields?: WishField[];
  now: Date;
};

function update({ shares, rows = [], changedFields = ['price'], now }: UpdateInput): FeedRow[] {
  return mergeUpdated({
    shares,
    wishId: WISH,
    rows,
    changedFields,
    now,
    newEntryId: entryIds(),
  });
}

function remove({ shares, rows = [], now }: { shares: FeedShare[]; rows?: FeedRow[]; now: Date }) {
  return mergeRemoved({
    shares,
    wishId: WISH,
    wishTitle: 'Атлас мира',
    rows,
    now,
    newEntryId: entryIds(),
  });
}

function keyOf({ entryId, wishlistId, wishId }: FeedRow) {
  return { entryId, wishlistId, wishId };
}

// Порядок хранения полей R-4 не задаёт: порядок `WishField` держит ответ FD-1.
function fieldsOf(found: FeedRow | undefined): string[] {
  return [...(found?.changedFields ?? [])].sort();
}

function wishlistsOf(rows: readonly { wishlistId: string }[]): string[] {
  return rows.map(({ wishlistId }) => wishlistId).sort();
}

function only(rows: FeedRow[]): FeedRow {
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

describe('F14 T006 R-4 срок объединения', () => {
  it('F14 T006 FR-031…FR-033: срок — 24 часа', () => {
    expect(MERGE_WINDOW_MS).toBe(24 * HOUR);
  });
});

describe('F14 T006 добавление: mergeAdded (FR-035)', () => {
  function add(shares: FeedShare[], wishIds: string[]): FeedRow[] {
    return mergeAdded({
      shares,
      items: wishIds.map((wishId, index) => ({ wishId, position: index + 4 })),
      now: at(0),
      newEntryId: entryIds(),
    });
  }

  it('F14 T006 FR-035: одно желание — строка wish_added со временем now, местом и живым желанием', () => {
    expect(add([share(L1)], [WISH])).toEqual([
      {
        entryId: 'new-1',
        wishlistId: L1,
        wishId: WISH,
        recipientProfileId: B,
        type: 'wish_added',
        createdAt: at(0),
        occurredAt: at(0),
        changedFields: null,
        position: 4,
        liveWishId: WISH,
        wishTitle: null,
        titleFrozenAt: null,
      },
    ]);
  });

  it('F14 T006 FR-035 SC-007: 12 желаний одного действия — 12 строк с общим entry_id и своими местами', () => {
    const wishIds = Array.from({ length: 12 }, (_, index) => `wish-${index}`);

    const rows = add([share(L1)], wishIds);

    expect(rows).toHaveLength(12);
    expect(new Set(rows.map(({ entryId }) => entryId)).size).toBe(1);
    expect(new Map(rows.map(({ wishId, position }) => [wishId, position]))).toEqual(
      new Map(wishIds.map((wishId, index) => [wishId, index + 4])),
    );
  });

  it('F14 T006 FR-035: отдельные действия — отдельные записи', () => {
    const newEntryId = entryIds();
    const input = { shares: [share(L1)], now: at(0), newEntryId };

    const first = mergeAdded({ ...input, items: [{ wishId: 'wish-1', position: 1 }] });
    const second = mergeAdded({ ...input, items: [{ wishId: 'wish-2', position: 2 }] });

    expect(only(first).entryId).not.toBe(only(second).entryId);
  });

  it('F14 T006 R-4 FR-017: у каждого получателя свой entry_id и все желания', () => {
    const rows = add([share(L1, B), share(L1, C)], ['wish-1', 'wish-2']);
    const forB = rows.filter((found) => found.recipientProfileId === B);
    const forC = rows.filter((found) => found.recipientProfileId === C);

    expect(forB.map(({ wishId }) => wishId).sort()).toEqual(['wish-1', 'wish-2']);
    expect(forC.map(({ wishId }) => wishId).sort()).toEqual(['wish-1', 'wish-2']);
    expect(new Set(forB.map(({ entryId }) => entryId)).size).toBe(1);
    expect(new Set(forC.map(({ entryId }) => entryId)).size).toBe(1);
    expect(forB[0]!.entryId).not.toBe(forC[0]!.entryId);
  });

  it('F14 T006 R-1: доступов нет — строк нет', () => {
    expect(add([], [WISH])).toEqual([]);
  });
});

describe('F14 T006 правка: mergeUpdated (FR-031, FR-032, FR-034, FR-037, FR-038)', () => {
  it('F14 T006 FR-034 AC-24: строк ленты нет — новая запись wish_updated', () => {
    expect(update({ shares: [share(L1)], changedFields: ['title', 'price'], now: at(1) })).toEqual([
      {
        entryId: 'new-1',
        wishlistId: L1,
        wishId: WISH,
        recipientProfileId: B,
        type: 'wish_updated',
        createdAt: at(1),
        occurredAt: at(1),
        changedFields: ['title', 'price'],
        position: null,
        liveWishId: WISH,
        wishTitle: null,
        titleFrozenAt: null,
      },
    ]);
  });

  it('F14 T006 R-1: доступов нет — строк нет', () => {
    expect(update({ shares: [], now: at(1) })).toEqual([]);
  });

  describe('окно 24 часа от первой правки (FR-031, AC-17)', () => {
    it('F14 T006 FR-031 SC-007: правка через 10 часов дополняет запись: поля объединены, время — последней правки, начало прежнее', () => {
      const previous = updatedRow(L1, at(0), ['price']);

      const merged = only(
        update({ shares: [share(L1)], rows: [previous], changedFields: ['url'], now: at(10) }),
      );

      expect(merged).toMatchObject({
        ...keyOf(previous),
        recipientProfileId: B,
        type: 'wish_updated',
        createdAt: at(0),
        occurredAt: at(10),
        liveWishId: WISH,
        wishTitle: null,
      });
      expect(fieldsOf(merged)).toEqual(['price', 'url']);
    });

    it('F14 T006 FR-031: повторно изменённое поле названо один раз', () => {
      const merged = only(
        update({
          shares: [share(L1)],
          rows: [updatedRow(L1, at(0), ['price', 'url'])],
          changedFields: ['price'],
          now: at(1),
        }),
      );

      expect(fieldsOf(merged)).toEqual(['price', 'url']);
    });

    it('F14 T006 FR-031: ровно 24 часа — запись дополняется', () => {
      const merged = only(
        update({
          shares: [share(L1)],
          rows: [updatedRow(L1, at(0), ['price'])],
          changedFields: ['url'],
          now: at(24),
        }),
      );

      expect(merged).toMatchObject({ entryId: 'updated-1', createdAt: at(0), occurredAt: at(24) });
    });

    it('F14 T006 FR-031: 24 часа и 1 мс — новая запись только с новым полем', () => {
      const created = only(
        update({
          shares: [share(L1)],
          rows: [updatedRow(L1, at(0), ['price'])],
          changedFields: ['url'],
          now: at(24, 1),
        }),
      );

      expect(created).toMatchObject({
        entryId: 'new-1',
        createdAt: at(24, 1),
        occurredAt: at(24, 1),
        changedFields: ['url'],
      });
    });

    it('F14 T006 FR-031 AC-17: окно — от первой правки, а не от последней: 0, 10 и 25 часов — новая запись', () => {
      const created = only(
        update({
          shares: [share(L1)],
          rows: [updatedRow(L1, at(0), ['price', 'url'], { occurredAt: at(10) })],
          changedFields: ['title'],
          now: at(25),
        }),
      );

      expect(created).toMatchObject({ entryId: 'new-1', changedFields: ['title'] });
    });

    it('F14 T006 FR-031: старая и свежая записи — дополняется свежая', () => {
      const merged = only(
        update({
          shares: [share(L1)],
          rows: [
            updatedRow(L1, at(0), ['price'], { entryId: 'old' }),
            updatedRow(L1, at(25), ['url'], { entryId: 'fresh' }),
          ],
          changedFields: ['title'],
          now: at(30),
        }),
      );

      expect(merged).toMatchObject({ entryId: 'fresh', createdAt: at(25), occurredAt: at(30) });
      expect(fieldsOf(merged)).toEqual(['title', 'url']);
    });

    it('F14 T006 FR-031: запись об исчезновении не дополняется', () => {
      const removed = row({
        type: 'wish_removed',
        entryId: 'removed-1',
        wishlistId: L1,
        createdAt: at(0),
        ...frozen('Атлас', at(0)),
      });

      expect(only(update({ shares: [share(L1)], rows: [removed], now: at(1) })).entryId).toBe(
        'new-1',
      );
    });
  });

  describe('«добавлено» моложе 24 часов (FR-032, AC-18)', () => {
    it('F14 T006 FR-032 AC-18: правка через час после добавления — строк для записи нет', () => {
      expect(update({ shares: [share(L1)], rows: [addedRow(L1, at(0))], now: at(1) })).toEqual([]);
    });

    it('F14 T006 FR-032: ровно 24 часа после добавления — правка пропускается', () => {
      expect(update({ shares: [share(L1)], rows: [addedRow(L1, at(0))], now: at(24) })).toEqual([]);
    });

    it('F14 T006 FR-032: 24 часа и 1 мс после добавления — новая запись wish_updated', () => {
      const created = only(
        update({ shares: [share(L1)], rows: [addedRow(L1, at(0))], now: at(24, 1) }),
      );

      expect(created).toMatchObject({
        type: 'wish_updated',
        entryId: 'new-1',
        createdAt: at(24, 1),
      });
    });
  });

  describe('несколько вишлистов (FR-037, FR-038)', () => {
    it('F14 T006 FR-037 AC-20: правка желания из двух вишлистов — две строки с общим entry_id', () => {
      const rows = update({ shares: [share(L1), share(L2)], now: at(1) });

      expect(wishlistsOf(rows)).toEqual([L1, L2]);
      expect(rows.map(({ entryId }) => entryId)).toEqual(['new-1', 'new-1']);
    });

    it('F14 T006 FR-038 AC-21: «добавлено» в вишлисте 2 моложе 24 часов — запись только о вишлисте 1', () => {
      const rows = update({
        shares: [share(L1), share(L2)],
        rows: [addedRow(L2, at(0))],
        now: at(1),
      });

      expect(wishlistsOf(rows)).toEqual([L1]);
    });

    it('F14 T006 FR-038: срок «добавлено» вишлиста 2 истёк внутри окна записи — строка вишлиста 2 в той же записи, только со своими полями', () => {
      const rows = update({
        shares: [share(L1), share(L2)],
        rows: [addedRow(L2, at(0)), updatedRow(L1, at(1), ['price'])],
        changedFields: ['url'],
        now: at(24.5),
      });
      const first = rows.find(({ wishlistId }) => wishlistId === L1);
      const second = rows.find(({ wishlistId }) => wishlistId === L2);

      expect(rows).toHaveLength(2);
      expect(first).toMatchObject({ entryId: 'updated-1', createdAt: at(1), occurredAt: at(24.5) });
      expect(fieldsOf(first)).toEqual(['price', 'url']);
      expect(second).toMatchObject({
        entryId: 'updated-1',
        type: 'wish_updated',
        createdAt: at(24.5),
        occurredAt: at(24.5),
        changedFields: ['url'],
      });
    });

    it('F14 T006 FR-031 R-4: начало окна — min(created_at) строк записи: 0 и 20 часов, правка в 30 — новая запись', () => {
      const rows = update({
        shares: [share(L1), share(L2)],
        rows: [updatedRow(L1, at(0), ['price']), updatedRow(L2, at(20), ['url'])],
        changedFields: ['title'],
        now: at(30),
      });

      expect(wishlistsOf(rows)).toEqual([L1, L2]);
      expect(rows.map(({ entryId }) => entryId)).toEqual(['new-1', 'new-1']);
      expect(rows.map(({ changedFields }) => changedFields)).toEqual([['title'], ['title']]);
    });

    it('F14 T006 FR-038 Q-98: вишлист 1 отозван до правки в 30 часов — окно считается по оставшейся строке, запись одна', () => {
      const merged = only(
        update({
          shares: [share(L2)],
          rows: [updatedRow(L2, at(20), ['url'])],
          changedFields: ['title'],
          now: at(30),
        }),
      );

      expect(merged).toMatchObject({
        entryId: 'updated-1',
        wishlistId: L2,
        createdAt: at(20),
        occurredAt: at(30),
      });
      expect(fieldsOf(merged)).toEqual(['title', 'url']);
    });

    it('F14 T006 FR-038 Q-98: после отзыва две записи моложе 24 часов — дополняется более поздняя, записи не сливаются', () => {
      const merged = only(
        update({
          shares: [share(L2)],
          rows: [
            // Порядок строк и порядок `entry_id` — против порядка по времени.
            updatedRow(L2, at(30), ['title'], { entryId: 'a-later' }),
            updatedRow(L2, at(20), ['url'], { entryId: 'b-earlier' }),
          ],
          changedFields: ['price'],
          now: at(40),
        }),
      );

      expect(merged).toMatchObject({
        entryId: 'a-later',
        createdAt: at(30),
        occurredAt: at(40),
      });
      expect(fieldsOf(merged)).toEqual(['price', 'title']);
    });

    it('F14 T006 FR-007 R-7: желание возвращено в вишлист, в открытой записи есть его зафиксированная строка — новая запись, зафиксированная строка не меняется', () => {
      // Строки «добавлено» о возврате нет: желание вернула версия без F14 (RK-4).
      const rows = [updatedRow(L1, at(0), ['price'], frozen('Прежнее название', at(2)))];
      const before = structuredClone(rows);

      const created = only(
        update({ shares: [share(L1)], rows, changedFields: ['title'], now: at(5) }),
      );

      expect(created).toEqual({
        entryId: 'new-1',
        wishlistId: L1,
        wishId: WISH,
        recipientProfileId: B,
        type: 'wish_updated',
        createdAt: at(5),
        occurredAt: at(5),
        changedFields: ['title'],
        position: null,
        liveWishId: WISH,
        wishTitle: null,
        titleFrozenAt: null,
      });
      expect(rows).toEqual(before);
    });

    it('F14 T006 FR-007 FR-037 R-7: то же при живой строке вишлиста 2 в записи — новая запись об обоих вишлистах', () => {
      const rows = update({
        shares: [share(L1), share(L2)],
        rows: [
          updatedRow(L1, at(0), ['price'], frozen('Прежнее название', at(2))),
          updatedRow(L2, at(0), ['price']),
        ],
        changedFields: ['title'],
        now: at(5),
      });

      expect(wishlistsOf(rows)).toEqual([L1, L2]);
      expect(rows.map(({ entryId }) => entryId)).toEqual(['new-1', 'new-1']);
      expect(rows.map(({ changedFields }) => changedFields)).toEqual([['title'], ['title']]);
      expect(rows.map(({ liveWishId }) => liveWishId)).toEqual([WISH, WISH]);
    });

    it('F14 T006 FR-007 N-7: желание исключено из вишлиста 1 — зафиксированная строка не меняется, запись дополняется вишлистом 2', () => {
      const merged = only(
        update({
          shares: [share(L2)],
          rows: [
            updatedRow(L1, at(0), ['price'], frozen('Прежнее название', at(2))),
            updatedRow(L2, at(0), ['price']),
          ],
          changedFields: ['title'],
          now: at(3),
        }),
      );

      expect(merged).toMatchObject({ entryId: 'updated-1', wishlistId: L2, occurredAt: at(3) });
      expect(fieldsOf(merged)).toEqual(['price', 'title']);
    });

    it('F14 T006 R-4: зафиксированная строка входит в min(created_at) записи', () => {
      const rows = update({
        shares: [share(L2)],
        rows: [
          updatedRow(L1, at(0), ['price'], frozen('Прежнее название', at(2))),
          updatedRow(L2, at(20), ['url']),
        ],
        now: at(25),
      });

      expect(only(rows)).toMatchObject({ entryId: 'new-1', wishlistId: L2 });
    });
  });

  describe('получатели независимы (FR-038, SC-007)', () => {
    it('F14 T006 R-4 FR-017: одна правка — у получателей разные entry_id', () => {
      const rows = update({ shares: [share(L1, B), share(L1, C)], now: at(1) });

      expect(rows.map((found) => found.recipientProfileId).sort()).toEqual([B, C]);
      expect(new Set(rows.map(({ entryId }) => entryId)).size).toBe(2);
    });

    it('F14 T006 FR-038 AC-20: разные доступы — разные записи: у Б вишлисты 1 и 2, у В — 2 и 3', () => {
      const rows = update({
        shares: [share(L1, B), share(L2, B), share(L2, C), share(L3, C)],
        now: at(1),
      });
      const forB = rows.filter((found) => found.recipientProfileId === B);
      const forC = rows.filter((found) => found.recipientProfileId === C);

      expect(wishlistsOf(forB)).toEqual([L1, L2]);
      expect(wishlistsOf(forC)).toEqual([L2, L3]);
      expect(new Set(forB.map(({ entryId }) => entryId)).size).toBe(1);
      expect(new Set(forC.map(({ entryId }) => entryId)).size).toBe(1);
      expect(forB[0]!.entryId).not.toBe(forC[0]!.entryId);
    });

    it('F14 T006 FR-038 AC-22: запись Б дополняется, у В без прежней записи — только новое поле', () => {
      const rows = update({
        shares: [share(L1, B), share(L1, C)],
        rows: [updatedRow(L1, at(0), ['price'])],
        changedFields: ['url'],
        now: at(2),
      });
      const forB = rows.find((found) => found.recipientProfileId === B);
      const forC = rows.find((found) => found.recipientProfileId === C);

      expect(forB).toMatchObject({ entryId: 'updated-1', createdAt: at(0) });
      expect(fieldsOf(forB)).toEqual(['price', 'url']);
      expect(forC).toMatchObject({ entryId: 'new-1', createdAt: at(2), changedFields: ['url'] });
    });

    it('F14 T006 FR-032 FR-038: «добавлено» показано только Б — у В запись об изменении', () => {
      const created = only(
        update({
          shares: [share(L1, B), share(L1, C)],
          rows: [addedRow(L1, at(0))],
          now: at(1),
        }),
      );

      expect(created).toMatchObject({ recipientProfileId: C, type: 'wish_updated' });
    });
  });

  it('F14 T006 R-4: входные строки не изменяются', () => {
    const rows = [updatedRow(L1, at(0), ['price'])];
    const before = structuredClone(rows);

    update({ shares: [share(L1)], rows, changedFields: ['url'], now: at(1) });

    expect(rows).toEqual(before);
  });
});

describe('F14 T006 исчезновение: mergeRemoved (FR-033, FR-034, FR-036, FR-037, FR-039)', () => {
  it('F14 T006 FR-034 AC-24: «добавлено» нет — запись wish_removed с названием на момент исчезновения', () => {
    expect(remove({ shares: [share(L1)], now: at(1) })).toEqual({
      insert: [
        {
          entryId: 'new-1',
          wishlistId: L1,
          wishId: WISH,
          recipientProfileId: B,
          type: 'wish_removed',
          createdAt: at(1),
          occurredAt: at(1),
          changedFields: null,
          position: null,
          liveWishId: null,
          wishTitle: 'Атлас мира',
          titleFrozenAt: at(1),
        },
      ],
      delete: [],
    });
  });

  it('F14 T006 R-1: доступов нет — ничего', () => {
    expect(remove({ shares: [], now: at(1) })).toEqual({ insert: [], delete: [] });
  });

  it('F14 T006 FR-033 FR-036 AC-18: через 2 часа после добавления — удаляется строка «добавлено», wish_removed нет', () => {
    const added = addedRow(L1, at(0));

    expect(remove({ shares: [share(L1)], rows: [added], now: at(2) })).toEqual({
      insert: [],
      delete: [added.entryId],
    });
  });

  it('F14 T006 FR-033: ровно 24 часа — «добавлено» удаляется', () => {
    const added = addedRow(L1, at(0));

    expect(remove({ shares: [share(L1)], rows: [added], now: at(24) })).toEqual({
      insert: [],
      delete: [added.entryId],
    });
  });

  it('F14 T006 FR-036 AC-19: 24 часа и 1 мс — «добавлено» остаётся, пишется wish_removed', () => {
    const result = remove({ shares: [share(L1)], rows: [addedRow(L1, at(0))], now: at(24, 1) });

    expect(result.delete).toEqual([]);
    expect(only(result.insert)).toMatchObject({ type: 'wish_removed', wishlistId: L1 });
  });

  it('F14 T006 FR-034: есть только запись об изменении — она остаётся, wish_removed — отдельная запись', () => {
    const result = remove({
      shares: [share(L1)],
      rows: [updatedRow(L1, at(0), ['price'])],
      now: at(1),
    });

    expect(result.delete).toEqual([]);
    expect(only(result.insert)).toMatchObject({ type: 'wish_removed', entryId: 'new-1' });
  });

  it('F14 T006 FR-039: исчезло, добавлено снова и исчезло за 24 часа — удаляется только новое «добавлено»', () => {
    const oldAdded = addedRow(L1, at(0), { entryId: 'added-old', ...frozen('Атлас', at(25)) });
    const oldRemoved = row({
      type: 'wish_removed',
      entryId: 'removed-old',
      wishlistId: L1,
      createdAt: at(25),
      ...frozen('Атлас', at(25)),
    });
    const newAdded = addedRow(L1, at(26), { entryId: 'added-new' });

    expect(
      remove({ shares: [share(L1)], rows: [oldAdded, oldRemoved, newAdded], now: at(27) }),
    ).toEqual({ insert: [], delete: [newAdded.entryId] });
  });

  it('F14 T006 FR-039: повторное исчезновение позже 24 часов — новая запись, прежняя не дополняется', () => {
    const result = remove({
      shares: [share(L1)],
      rows: [
        row({
          type: 'wish_removed',
          entryId: 'removed-old',
          wishlistId: L1,
          createdAt: at(0),
          ...frozen('Атлас', at(0)),
        }),
        addedRow(L1, at(1), { entryId: 'added-new' }),
      ],
      now: at(26),
    });

    expect(result.delete).toEqual([]);
    expect(only(result.insert).entryId).toBe('new-1');
  });

  it('F14 T006 FR-037 AC-20: удаление желания из двух вишлистов — две строки с общим entry_id', () => {
    const { insert } = remove({ shares: [share(L1), share(L2)], now: at(1) });

    expect(wishlistsOf(insert)).toEqual([L1, L2]);
    expect(insert.map(({ entryId }) => entryId)).toEqual(['new-1', 'new-1']);
  });

  it('F14 T006 FR-038 US5.9: «добавлено» в вишлисте 2 моложе 24 часов — wish_removed только о вишлисте 1', () => {
    const added = addedRow(L2, at(0));

    const result = remove({ shares: [share(L1), share(L2)], rows: [added], now: at(1) });

    expect(wishlistsOf(result.insert)).toEqual([L1]);
    expect(result.delete).toEqual([added.entryId]);
  });

  it('F14 T006 FR-004: исключение из вишлиста 1 не трогает «добавлено» вишлиста 2', () => {
    const result = remove({ shares: [share(L1)], rows: [addedRow(L2, at(0))], now: at(1) });

    expect(result.delete).toEqual([]);
    expect(wishlistsOf(result.insert)).toEqual([L1]);
  });

  it('F14 T006 R-4 FR-017 FR-038: у получателей разные entry_id; «добавлено» показано только Б — wish_removed только у В', () => {
    const both = remove({ shares: [share(L1, B), share(L1, C)], now: at(1) });
    const added = addedRow(L1, at(0));
    const onlyC = remove({
      shares: [share(L1, B), share(L1, C)],
      rows: [added],
      now: at(1),
    });

    expect(new Set(both.insert.map(({ entryId }) => entryId)).size).toBe(2);
    expect(only(onlyC.insert).recipientProfileId).toBe(C);
    expect(onlyC.delete).toEqual([added.entryId]);
  });
});
