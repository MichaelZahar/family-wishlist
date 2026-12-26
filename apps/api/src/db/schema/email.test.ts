import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  createEvent,
  createFamily,
  createTestContext,
  resetDb,
  type TestContext,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { emailedReminder, emailSubscription, event } from './index.js';

// F10 T002: ограничения и каскады `email_subscription` и `emailed_reminder`
// (specs/012-emails/plan.md, «Модель данных»). Данные вымышленные (C14).

async function constraintOf(query: PromiseLike<unknown>): Promise<string | undefined> {
  try {
    await query;
    return undefined;
  } catch (error) {
    const source = error instanceof Error && error.cause ? error.cause : error;
    return (source as { constraint?: string }).constraint;
  }
}

describe('F10 T002 таблицы писем', () => {
  let ctx: TestContext;
  let family: TestFamily;
  let user: TestUser;
  let foreign: { family: TestFamily; admin: TestUser };
  let eventId: string;

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    ({ family, admin: user } = await createFamily(ctx));
    foreign = await createFamily(ctx);
    eventId = (await createEvent(ctx, { family, profileId: user.profileId })).id;
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  const subscribe = (patch: Partial<typeof emailSubscription.$inferInsert> = {}) =>
    ctx.db.insert(emailSubscription).values({
      recipientProfileId: user.profileId,
      familyId: family.id,
      timeZone: 'UTC',
      ...patch,
    });
  const mark = (patch: Partial<typeof emailedReminder.$inferInsert> = {}) =>
    ctx.db.insert(emailedReminder).values({
      recipientProfileId: user.profileId,
      familyId: family.id,
      eventId,
      occurrenceDate: '2027-03-15',
      offsetDays: 14,
      ...patch,
    });

  it('согласие: одна строка на профиль; токен и срок — вместе; хеш уникален', async () => {
    const token = { tokenHash: 'a'.repeat(64), tokenExpiresAt: new Date() };

    expect(await constraintOf(subscribe({ tokenHash: token.tokenHash }))).toBe(
      'email_subscription_token_check',
    );
    expect(await constraintOf(subscribe({ tokenExpiresAt: token.tokenExpiresAt }))).toBe(
      'email_subscription_token_check',
    );
    expect(await constraintOf(subscribe(token))).toBeUndefined();
    expect(await constraintOf(subscribe())).toBe('email_subscription_pkey');
    expect(
      await constraintOf(
        subscribe({
          recipientProfileId: foreign.admin.profileId,
          familyId: foreign.family.id,
          ...token,
        }),
      ),
    ).toBe('email_subscription_token_hash_uidx');
  });

  it('C5: профиль и событие — только своей семьи', async () => {
    expect(await constraintOf(subscribe({ familyId: foreign.family.id }))).toBe(
      'email_subscription_recipient_family_fk',
    );
    expect(await constraintOf(mark({ recipientProfileId: foreign.admin.profileId }))).toBe(
      'emailed_reminder_recipient_family_fk',
    );
    expect(
      await constraintOf(
        mark({ recipientProfileId: foreign.admin.profileId, familyId: foreign.family.id }),
      ),
    ).toBe('emailed_reminder_event_family_fk');
  });

  it('отметка: срок — 14 или 3, ключ без повторов, каскад от события', async () => {
    expect(await constraintOf(mark({ offsetDays: 7 }))).toBe('emailed_reminder_offset_days_check');
    expect(await constraintOf(mark())).toBeUndefined();
    expect(await constraintOf(mark())).toBe('emailed_reminder_pkey');
    expect(await constraintOf(mark({ offsetDays: 3 }))).toBeUndefined();

    await ctx.db.delete(event);
    expect(await ctx.db.select().from(emailedReminder)).toEqual([]);
  });
});
