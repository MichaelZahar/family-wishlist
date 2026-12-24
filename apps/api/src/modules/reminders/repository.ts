import type { Reminder } from '@family-wishlist/shared';
import { and, desc, eq, ne } from 'drizzle-orm';

import type { RecipientScope } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { event, profile, wishlist, wishlistShare } from '../../db/schema/index.js';
import { reminderFor } from '../events/occurrence.js';

// Напоминания (specs/008-event-reminders/research.md, R-1, R-6, R-7): вычисляются при каждом чтении,
// в БД не хранятся. Метод принимает RecipientScope первым аргументом.

// Основание напоминания — условия SH-1 F5 (R-6, D-27): вишлист с событием его владельца открыт
// профилю актора; все строки — одной семьи (C5). Порядок — открытые последними первыми (R-7).
// Предела и страниц нет: число напоминаний — значение счётчика (FR-017, RK-4).
function selectGrounds(db: Db, scope: RecipientScope) {
  return db
    .select({
      eventId: event.id,
      eventTitle: event.title,
      date: event.date,
      yearly: event.yearly,
      ownerDisplayName: profile.displayName,
      wishlistId: wishlist.id,
      wishlistTitle: wishlist.title,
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
    .innerJoin(
      event,
      and(
        eq(event.id, wishlist.eventId),
        eq(event.familyId, wishlist.familyId),
        eq(event.profileId, wishlist.ownerProfileId),
      ),
    )
    .where(
      and(
        eq(wishlistShare.familyId, scope.familyId),
        eq(wishlistShare.recipientProfileId, scope.profileId),
        ne(wishlist.ownerProfileId, scope.profileId),
      ),
    )
    .orderBy(desc(wishlistShare.createdAt), desc(wishlistShare.wishlistId));
}

// Наступление по возрастанию, затем eventId (FR-016).
function compareReminders(a: Reminder, b: Reminder): number {
  if (a.occurrenceDate !== b.occurrenceDate) return a.occurrenceDate < b.occurrenceDate ? -1 : 1;
  if (a.eventId === b.eventId) return 0;

  return a.eventId < b.eventId ? -1 : 1;
}

// RM-1: одно напоминание на событие; его вишлисты — в порядке строк выборки (FR-012).
async function listReminders(db: Db, scope: RecipientScope, today: string): Promise<Reminder[]> {
  const reminders = new Map<string, Reminder>();

  for (const row of await selectGrounds(db, scope)) {
    const openedWishlist = { id: row.wishlistId, title: row.wishlistTitle };
    const existing = reminders.get(row.eventId);
    if (existing) {
      existing.wishlists.push(openedWishlist);
      continue;
    }

    const due = reminderFor(row, today);
    if (due === null) continue;

    reminders.set(row.eventId, {
      eventId: row.eventId,
      eventTitle: row.eventTitle,
      yearly: row.yearly,
      occurrenceDate: due.occurrenceDate,
      daysLeft: due.daysLeft,
      ownerDisplayName: row.ownerDisplayName,
      wishlists: [openedWishlist],
    });
  }

  return [...reminders.values()].sort(compareReminders);
}

export interface ReminderRepository {
  listReminders(scope: RecipientScope, today: string): Promise<Reminder[]>;
}

// Методы принимают RecipientScope первым аргументом; соединение с БД связано заранее.
export function createReminderRepository(db: Db): ReminderRepository {
  return {
    listReminders: (scope, today) => listReminders(db, scope, today),
  };
}
