import { and, eq, gt, isNotNull, isNull, lte, or } from 'drizzle-orm';

import { wishlist } from '../../db/schema/index.js';
import { AppError } from '../../plugins/errors.js';
import { todayUtcMinus12 } from '../events/dates.js';

// Состояние архива (specs/011-gift-history/research.md, R-6, R-10; data-model.md, «Просрочен»).
// «Просрочен» — день архива наступил, а перехода ещё не было: изменения и брони считают вишлист
// архивным. Условия — на строку `wishlist` запроса; `family_id` добавляет вызывающий (C5).

// Дата в UTC−12 на момент вызова (D-16). Изменения вызывают после блокировки владельца, брони — после
// метки броней: ожидание могло перейти через полночь (S-2).
export function currentDay(): string {
  return todayUtcMinus12(new Date());
}

export const archiveStateColumns = {
  status: wishlist.status,
  eventId: wishlist.eventId,
  archiveOn: wishlist.archiveOn,
};

type ArchiveState = {
  status: 'active' | 'archived';
  eventId: string | null;
  archiveOn: string | null;
};

// L-4, L-7, L-8, L-12, L-14: строка прочитана под блокировкой владельца, переход её не изменит.
export function assertNotArchived(row: ArchiveState, today: string): void {
  const overdue = row.eventId !== null && row.archiveOn !== null && row.archiveOn <= today;
  if (row.status === 'archived' || overdue) throw new AppError('WISHLIST_ARCHIVED');
}

export function isOverdue(today: string) {
  return and(
    eq(wishlist.status, 'active'),
    isNotNull(wishlist.eventId),
    lte(wishlist.archiveOn, today),
  );
}

// Проверка перехода (R-3): просроченные и нерассчитанные. Индекс — wishlist_archive_due_idx.
export function needsTransition(today: string) {
  return and(
    eq(wishlist.status, 'active'),
    isNotNull(wishlist.eventId),
    or(isNull(wishlist.archiveOn), lte(wishlist.archiveOn, today)),
  );
}

// RS-1, G-3 (FR-030): вишлист активен и не просрочен. Без события `archive_on` не действует.
export function isActiveOn(today: string) {
  return and(
    eq(wishlist.status, 'active'),
    or(isNull(wishlist.eventId), isNull(wishlist.archiveOn), gt(wishlist.archiveOn, today)),
  );
}
