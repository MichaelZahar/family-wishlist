import type { EmailSettings, Language, Reminder } from '@family-wishlist/shared';
import { and, eq, gt, gte, isNull, sql } from 'drizzle-orm';

import { type RecipientScope, recipientOf, type Role } from '../../authz/policy.js';
import type { Db } from '../../db/client.js';
import { applyLockLimits } from '../../db/lock-limits.js';
import {
  emailedReminder,
  emailSubscription,
  event,
  member,
  organization,
  profile,
  user,
} from '../../db/schema/index.js';
import { type ReminderOffset } from '../events/occurrence.js';
import { hashToken } from '../invitations/token.js';

// Согласие на письма и отметки об отправке (specs/012-emails/plan.md, «Модель данных»).

const CONFIRM_TTL_MS = 24 * 60 * 60 * 1000;

function ofRecipient(scope: RecipientScope) {
  return and(
    eq(emailSubscription.recipientProfileId, scope.profileId),
    eq(emailSubscription.familyId, scope.familyId),
  );
}

export async function subscriptionStatus(
  db: Db,
  scope: RecipientScope,
): Promise<EmailSettings['status']> {
  const [row] = await db
    .select({ tokenHash: emailSubscription.tokenHash })
    .from(emailSubscription)
    .where(ofRecipient(scope));
  if (!row) return 'off';

  return row.tokenHash === null ? 'active' : 'pending';
}

// FR-001: `active` остаётся активной и меняет только пояс — `false`, письма не нужно. Иначе строка
// ждёт подтверждения с новым токеном, прежний не действует.
export async function requestSubscription(
  db: Db,
  scope: RecipientScope,
  { timeZone, token }: { timeZone: string; token: string },
): Promise<boolean> {
  const values = {
    timeZone,
    tokenHash: hashToken(token),
    tokenExpiresAt: new Date(Date.now() + CONFIRM_TTL_MS),
  };
  const activated = isNull(emailSubscription.tokenHash);
  const [row] = await db
    .insert(emailSubscription)
    .values({ recipientProfileId: scope.profileId, familyId: scope.familyId, ...values })
    .onConflictDoUpdate({
      target: emailSubscription.recipientProfileId,
      set: {
        timeZone,
        tokenHash: sql`CASE WHEN ${activated} THEN NULL ELSE excluded.token_hash END`,
        tokenExpiresAt: sql`CASE WHEN ${activated} THEN NULL ELSE excluded.token_expires_at END`,
      },
    })
    .returning({ tokenHash: emailSubscription.tokenHash });

  return row!.tokenHash !== null;
}

export async function deleteSubscription(db: Db, scope: RecipientScope): Promise<void> {
  await db.delete(emailSubscription).where(ofRecipient(scope));
}

// Поиск только по хешу действующего токена: семью определяет он, а не ввод (как E-9).
export async function confirmSubscription(db: Db, token: string): Promise<boolean> {
  const rows = await db
    .update(emailSubscription)
    .set({ tokenHash: null, tokenExpiresAt: null, updatesFrom: new Date() })
    .where(
      and(
        eq(emailSubscription.tokenHash, hashToken(token)),
        gt(emailSubscription.tokenExpiresAt, new Date()),
      ),
    )
    .returning({ id: emailSubscription.recipientProfileId });

  return rows.length > 0;
}

export type Subscriber = {
  scope: RecipientScope;
  email: string;
  // F12 (R-9): название семьи, если у получателя их больше одной; иначе `null`.
  familyName: string | null;
  language: Language;
  timeZone: string;
  updatesFrom: Date;
  checkedOn: string | null;
};

// Служебный запрос по всем семьям — исключение ADR-014 из ADR-004: результат не уходит клиенту и не
// зависит от ввода. Дальше каждый запрос идёт в области `scope`.
export async function listSubscribers(db: Db): Promise<Subscriber[]> {
  const rows = await db
    .select({
      profileId: emailSubscription.recipientProfileId,
      familyId: emailSubscription.familyId,
      userId: user.id,
      role: member.role,
      email: user.email,
      familyName: sql<string | null>`CASE WHEN (
        SELECT count(*) FROM ${member} AS own WHERE own.user_id = ${user.id}
      ) > 1 THEN ${organization.name} END`,
      language: profile.language,
      timeZone: emailSubscription.timeZone,
      updatesFrom: emailSubscription.updatesFrom,
      checkedOn: emailSubscription.checkedOn,
    })
    .from(emailSubscription)
    .innerJoin(
      profile,
      and(
        eq(profile.id, emailSubscription.recipientProfileId),
        eq(profile.familyId, emailSubscription.familyId),
      ),
    )
    .innerJoin(user, eq(user.id, profile.userId))
    .innerJoin(
      member,
      and(eq(member.userId, user.id), eq(member.organizationId, emailSubscription.familyId)),
    )
    .innerJoin(organization, eq(organization.id, emailSubscription.familyId))
    .where(isNull(emailSubscription.tokenHash))
    .orderBy(emailSubscription.recipientProfileId);

  return rows.map(({ profileId, familyId, userId, role, language, ...row }) => ({
    ...row,
    // D-11: у взрослого профиля язык задан.
    language: language!,
    scope: recipientOf({ profileId, familyId, userId, role: role as Role }),
  }));
}

export type DueReminderKey = Pick<Reminder, 'eventId' | 'occurrenceDate'> & {
  offsetDays: ReminderOffset;
};

export function reminderKey({ eventId, occurrenceDate, offsetDays }: DueReminderKey): string {
  return `${eventId}|${occurrenceDate}|${offsetDays}`;
}

export async function emailedReminderKeys(
  db: Db,
  scope: RecipientScope,
  today: string,
): Promise<Set<string>> {
  const rows = await db
    .select({
      eventId: emailedReminder.eventId,
      occurrenceDate: emailedReminder.occurrenceDate,
      offsetDays: emailedReminder.offsetDays,
    })
    .from(emailedReminder)
    .where(
      and(
        eq(emailedReminder.recipientProfileId, scope.profileId),
        eq(emailedReminder.familyId, scope.familyId),
        gte(emailedReminder.occurrenceDate, today),
      ),
    );

  return new Set(
    rows.map((row) => reminderKey({ ...row, offsetDays: row.offsetDays as ReminderOffset })),
  );
}

// R-7, R-8: отметки — после отправки, одной транзакцией. Подписку удалили — отмечать нечего.
// Событие, удалённое во время отправки, пропускается: иначе ошибка FK отменила бы отметку дня.
export async function markChecked(
  db: Db,
  scope: RecipientScope,
  mark: { today: string; updatesFrom: Date; reminders: readonly DueReminderKey[] },
): Promise<void> {
  await db.transaction(async (tx) => {
    await applyLockLimits(tx);
    const updated = await tx
      .update(emailSubscription)
      .set({ checkedOn: mark.today, updatesFrom: mark.updatesFrom })
      .where(and(ofRecipient(scope), isNull(emailSubscription.tokenHash)))
      .returning({ id: emailSubscription.recipientProfileId });
    if (updated.length === 0) return;

    for (const { eventId, occurrenceDate, offsetDays } of mark.reminders) {
      const [found] = await tx
        .select({ id: event.id })
        .from(event)
        .where(and(eq(event.id, eventId), eq(event.familyId, scope.familyId)))
        .for('key share');
      if (!found) continue;

      await tx
        .insert(emailedReminder)
        .values({
          recipientProfileId: scope.profileId,
          familyId: scope.familyId,
          eventId,
          occurrenceDate,
          offsetDays,
        })
        .onConflictDoNothing();
    }
  });
}
