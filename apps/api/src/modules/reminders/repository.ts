import type { HideReminderInput, Reminder } from '@family-wishlist/shared';
import { and, desc, eq, gte, lte, ne } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import type { RecipientScope } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { applyLockLimits, restoreStatementTimeout, type Tx } from '../../db/lock-limits.js';
import { event, hiddenReminder, profile, wishlist, wishlistShare } from '../../db/schema/index.js';
import {
  addDays,
  REMINDER_DAYS_MAX,
  type ReminderOffset,
  reminderFor,
} from '../events/occurrence.js';

// Напоминания (specs/008-event-reminders/research.md, R-1, R-6, R-7): вычисляются при каждом чтении,
// в БД хранятся только скрытия (R-2). Метод принимает RecipientScope первым аргументом.

// Основание напоминания — условия SH-1 F5 (R-6, D-27): вишлист с событием его владельца открыт
// профилю актора; все строки — одной семьи (C5). Единственное место условий для RM-1 и RM-2;
// `eventId` сужает выборку до одного события (RM-2). Архивный вишлист — не основание, даже если `event_id`
// остался после отката (F9 FR-040, R-13).
function selectGrounds(db: Db | Tx, scope: RecipientScope, eventId?: string) {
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
        eq(event.familyId, scope.familyId),
        eventId === undefined ? undefined : eq(event.id, eventId),
        ne(wishlist.ownerProfileId, scope.profileId),
        eq(wishlist.status, 'active'),
      ),
    );
}

function hiddenKey(eventId: string, occurrenceDate: string, offsetDays: number): string {
  return `${eventId}|${occurrenceDate}|${offsetDays}`;
}

// Скрытия получателя с наступлением today…today + 14 по hidden_reminder_recipient_idx (R-7).
async function selectHiddenKeys(
  db: Db,
  scope: RecipientScope,
  today: string,
): Promise<Set<string>> {
  const rows = await db
    .select({
      eventId: hiddenReminder.eventId,
      occurrenceDate: hiddenReminder.occurrenceDate,
      offsetDays: hiddenReminder.offsetDays,
    })
    .from(hiddenReminder)
    .where(
      and(
        eq(hiddenReminder.familyId, scope.familyId),
        eq(hiddenReminder.recipientProfileId, scope.profileId),
        gte(hiddenReminder.occurrenceDate, today),
        lte(hiddenReminder.occurrenceDate, addDays(today, REMINDER_DAYS_MAX)),
      ),
    );

  return new Set(rows.map((row) => hiddenKey(row.eventId, row.occurrenceDate, row.offsetDays)));
}

// Наступление по возрастанию, затем eventId (FR-016).
function compareReminders(a: Reminder, b: Reminder): number {
  if (a.occurrenceDate !== b.occurrenceDate) return a.occurrenceDate < b.occurrenceDate ? -1 : 1;
  if (a.eventId === b.eventId) return 0;

  return a.eventId < b.eventId ? -1 : 1;
}

// RM-1: одно напоминание на событие; его вишлисты — открытые последними первыми (FR-012, R-7).
// Предела и страниц нет: число напоминаний — значение счётчика (FR-017, RK-4). Скрытые исключены
// по событию, наступлению и сроку (D-26, FR-020).
async function listReminders(db: Db, scope: RecipientScope, today: string): Promise<Reminder[]> {
  const grounds = await selectGrounds(db, scope).orderBy(
    desc(wishlistShare.createdAt),
    desc(wishlistShare.wishlistId),
  );
  const hidden = await selectHiddenKeys(db, scope, today);
  const due = new Map<string, { reminder: Reminder; offsetDays: ReminderOffset }>();

  for (const row of grounds) {
    const openedWishlist = { id: row.wishlistId, title: row.wishlistTitle };
    const existing = due.get(row.eventId);
    if (existing) {
      existing.reminder.wishlists.push(openedWishlist);
      continue;
    }

    const found = reminderFor(row, today);
    if (found === null) continue;

    due.set(row.eventId, {
      offsetDays: found.offsetDays,
      reminder: {
        eventId: row.eventId,
        eventTitle: row.eventTitle,
        yearly: row.yearly,
        occurrenceDate: found.occurrenceDate,
        daysLeft: found.daysLeft,
        ownerDisplayName: row.ownerDisplayName,
        wishlists: [openedWishlist],
      },
    });
  }

  return [...due.values()]
    .filter(
      ({ reminder, offsetDays }) =>
        !hidden.has(hiddenKey(reminder.eventId, reminder.occurrenceDate, offsetDays)),
    )
    .map(({ reminder }) => reminder)
    .sort(compareReminders);
}

const recipient = alias(profile, 'recipient');

// RM-2 (R-5), одна транзакция:
// 1. событие с основанием актора и профиль получателя — FOR KEY SHARE с пределом ожидания (P-23):
//    удаление события или профиля ждёт COMMIT, иначе вставка дала бы ошибку FK. Профиль владельца не
//    блокируется: его удаление каскадом удаляет событие;
// 2. срок вычисляет сервер; напоминания нет или наступление не показанное — false;
// 3. вставка ключа D-26; повтор строку не меняет (FR-022).
// false — обработчик отвечает 404, ничего не создано.
async function hideReminder(
  db: Db,
  scope: RecipientScope,
  eventId: string,
  { today, occurrenceDate }: HideReminderInput,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await applyLockLimits(tx);
    // Вишлистов с этим событием может быть несколько; строка события одна.
    const [locked] = await selectGrounds(tx, scope, eventId)
      .innerJoin(
        recipient,
        and(
          eq(recipient.id, wishlistShare.recipientProfileId),
          eq(recipient.familyId, wishlistShare.familyId),
        ),
      )
      .limit(1)
      .for('key share', { of: [event, recipient] });
    await restoreStatementTimeout(tx);
    if (!locked) return false;

    const due = reminderFor(locked, today);
    if (due?.occurrenceDate !== occurrenceDate) return false;

    await tx
      .insert(hiddenReminder)
      .values({
        eventId: locked.eventId,
        occurrenceDate: due.occurrenceDate,
        recipientProfileId: scope.profileId,
        offsetDays: due.offsetDays,
        familyId: scope.familyId,
      })
      .onConflictDoNothing({
        target: [
          hiddenReminder.eventId,
          hiddenReminder.occurrenceDate,
          hiddenReminder.recipientProfileId,
          hiddenReminder.offsetDays,
        ],
      });

    return true;
  });
}

export interface ReminderRepository {
  listReminders(scope: RecipientScope, today: string): Promise<Reminder[]>;
  hideReminder(scope: RecipientScope, eventId: string, input: HideReminderInput): Promise<boolean>;
}

// Методы принимают RecipientScope первым аргументом; соединение с БД связано заранее.
export function createReminderRepository(db: Db): ReminderRepository {
  return {
    listReminders: (scope, today) => listReminders(db, scope, today),
    hideReminder: (scope, eventId, input) => hideReminder(db, scope, eventId, input),
  };
}
