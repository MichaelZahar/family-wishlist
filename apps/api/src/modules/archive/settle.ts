import { and, asc, eq, inArray } from 'drizzle-orm';

import type { Db } from '../../db/client.js';
import type { Tx } from '../../db/lock-limits.js';
import { event, organization, profile, wishlist } from '../../db/schema/index.js';
import { reportOnce } from '../../plugins/errors.js';
import { type LockBudget, lockBudget } from '../feed/lock-budget.js';
import { giftOnArchive, lockReservationMarkExclusive } from '../reservations/repository.js';
import { revokeActiveLinks } from '../wishlist-access/repository.js';
import { archiveDay, archivedOccurrence } from './day.js';
import { currentDay, needsTransition } from './state.js';

// Переход вишлистов в архив и броней в «подарено» (specs/011-gift-history/research.md, R-3…R-7;
// ADR-012). Единственное место, где меняется `wishlist.status` (I-1). `family_id` — в каждом условии
// (C5). Проверка броней не читает: её время от них не зависит (FR-005).

export interface Archive {
  // Выполняет переход семьи, если он нужен. `true` — переход был: прочитанное до него устарело.
  settle(familyId: string): Promise<boolean>;
}

// Один переход на семью в процессе (S-5): остальные запросы семьи ждут тот же Promise и соединений с БД
// не занимают. День — в ключе: запрос после полуночи не получает итог проверки за прошлый день.
export function createArchive(db: Db): Archive {
  const running = new Map<string, Promise<boolean>>();

  return {
    settle(familyId) {
      const today = currentDay();
      const key = `${familyId}|${today}`;
      const current = running.get(key);
      if (current) return current;

      const started = settleFamily(db, familyId, today)
        .catch((error: unknown) => {
          // Ошибку получат все ждущие запросы: в журнал и Sentry она уходит один раз (T038-5).
          reportOnce(error);
          throw error;
        })
        .finally(() => running.delete(key));
      running.set(key, started);

      return started;
    },
  };
}

async function settleFamily(db: Db, familyId: string, today: string): Promise<boolean> {
  const [due] = await db
    .select({ id: wishlist.id })
    .from(wishlist)
    .where(and(eq(wishlist.familyId, familyId), needsTransition(today)))
    .limit(1);
  if (!due) return false;

  await db.transaction((tx) => archiveFamily(tx, familyId));

  return true;
}

// R-4. Все выборки — после блокировок: второй ожидающий переход просроченных не находит.
async function archiveFamily(tx: Tx, familyId: string): Promise<void> {
  // Шаги 1–4: семья → метка броней → владельцы → их вишлисты, предел ожидания один.
  const budget = lockBudget(tx);
  await budget.beforeLock();
  await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, familyId))
    .for('no key update');
  await budget.beforeLock();
  await lockReservationMarkExclusive(tx, familyId);
  await budget.beforeLock();
  const owners = await lockOwners(tx, familyId);
  if (owners.length === 0) return;

  const lists = await recalculate(tx, budget, familyId, owners);
  // Ожидание могло перейти через полночь UTC−12 (R-6).
  const today = currentDay();

  // Шаг 5: по дням, а не разом — вишлист с более поздним днём на день D ещё удерживает бронь (FR-012).
  const due = lists.filter(({ archiveOn }) => archiveOn <= today);
  const days = [...new Set(due.map(({ archiveOn }) => archiveOn))].sort();
  for (const day of days) {
    await archiveLists(
      tx,
      familyId,
      day,
      due.filter(({ archiveOn }) => archiveOn === day),
    );
  }
}

// Профили владельцев, у которых есть просроченные или нерассчитанные вишлисты.
async function lockOwners(tx: Tx, familyId: string): Promise<string[]> {
  const rows = await tx
    .select({ id: profile.id })
    .from(profile)
    .where(
      and(
        eq(profile.familyId, familyId),
        inArray(
          profile.id,
          tx
            .select({ id: wishlist.ownerProfileId })
            .from(wishlist)
            .where(and(eq(wishlist.familyId, familyId), needsTransition(currentDay()))),
        ),
      ),
    )
    .orderBy(asc(profile.id))
    .for('no key update');

  return rows.map(({ id }) => id);
}

type DatedList = {
  id: string;
  eventId: string;
  eventTitle: string;
  occurrence: string;
  archiveOn: string;
};

// Шаг 4 (S-1, S-6): день архива всех активных вишлистов владельцев — по текущему событию и `count_from`.
// Прежний процесс в окне деплоя меняет событие, не трогая `archive_on`. Событие вне области владельца —
// вишлист без события. Строки вишлистов блокируются по id под тем же пределом: изменения ниже их не ждут
// (T038-1).
async function recalculate(
  tx: Tx,
  budget: LockBudget,
  familyId: string,
  owners: readonly string[],
): Promise<DatedList[]> {
  await budget.beforeLock();
  const rows = await tx
    .select({
      id: wishlist.id,
      eventId: wishlist.eventId,
      countFrom: wishlist.countFrom,
      archiveOn: wishlist.archiveOn,
      event: { id: event.id, title: event.title, date: event.date, yearly: event.yearly },
    })
    .from(wishlist)
    .leftJoin(
      event,
      and(
        eq(event.id, wishlist.eventId),
        eq(event.familyId, wishlist.familyId),
        eq(event.profileId, wishlist.ownerProfileId),
      ),
    )
    .where(
      and(
        eq(wishlist.familyId, familyId),
        eq(wishlist.status, 'active'),
        inArray(wishlist.ownerProfileId, [...owners]),
      ),
    )
    .orderBy(asc(wishlist.id))
    .for('no key update', { of: wishlist });
  await budget.restore();

  const lists: DatedList[] = [];
  const detached: string[] = [];
  const corrected = new Map<string, string[]>();
  for (const row of rows) {
    if (row.eventId === null) continue;
    if (row.event === null) {
      detached.push(row.id);
      continue;
    }

    const archiveOn = archiveDay(row.event, row.countFrom);
    if (archiveOn !== row.archiveOn) {
      corrected.set(archiveOn, [...(corrected.get(archiveOn) ?? []), row.id]);
    }
    lists.push({
      id: row.id,
      eventId: row.event.id,
      eventTitle: row.event.title,
      occurrence: archivedOccurrence(row.event, row.countFrom),
      archiveOn,
    });
  }

  if (detached.length > 0) {
    await tx
      .update(wishlist)
      .set({ eventId: null, archiveOn: null })
      .where(inFamily(familyId, detached));
  }
  for (const [archiveOn, ids] of corrected) {
    await tx.update(wishlist).set({ archiveOn }).where(inFamily(familyId, ids));
  }

  return lists;
}

function inFamily(familyId: string, ids: readonly string[]) {
  return and(eq(wishlist.familyId, familyId), inArray(wishlist.id, [...ids]));
}

// Один день архива: брони, пока вишлисты активны, → ссылки (I-4) → вишлисты со снимком события (D-44).
async function archiveLists(
  tx: Tx,
  familyId: string,
  day: string,
  lists: readonly DatedList[],
): Promise<void> {
  const ids = lists.map(({ id }) => id);
  await giftOnArchive(tx, familyId, day, ids);
  await revokeActiveLinks(tx, familyId, ids);

  // Снимок одинаков у вишлистов с одним событием и наступлением.
  const snapshots = new Map<string, DatedList[]>();
  for (const list of lists) {
    const key = `${list.eventId}|${list.occurrence}`;
    snapshots.set(key, [...(snapshots.get(key) ?? []), list]);
  }
  for (const group of snapshots.values()) {
    const [{ eventTitle, occurrence }] = group as [DatedList];
    await tx
      .update(wishlist)
      .set({
        status: 'archived',
        eventId: null,
        archivedEventTitle: eventTitle,
        archivedEventDate: occurrence,
      })
      .where(
        inFamily(
          familyId,
          group.map(({ id }) => id),
        ),
      );
  }
}
