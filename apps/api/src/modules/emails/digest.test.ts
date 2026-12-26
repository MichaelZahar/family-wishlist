import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { emailedReminder, emailSubscription, event } from '../../db/schema/index.js';
import { MailError } from '../../outbound/mailer.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import { createDatedList, dayStart, LONG_AGO, setTime, statusOf } from '../../test/archive.js';
import {
  addMember,
  addMembership,
  addToWishlist,
  createFamily,
  createFeedEntry,
  createReservation,
  createWish,
  hideReminder,
  resetDb,
  sessionCookie,
  setFeedMark,
  type TestFamily,
  type TestUser,
  type TestWish,
  type TestWishlist,
} from '../../test/factories.js';
import { removeMember } from '../../test/family-requests.js';
import { closeTo } from '../../test/feed-requests.js';
import { expectNoContent } from '../../test/reservation-requests.js';
import { createMemoryMailer } from '../../test/mailer.js';
import { addDays } from '../events/occurrence.js';
import { createDigest, localTime } from './digest.js';

// F10 T006: письмо дня (specs/012-emails/spec.md, US2, SC-001…SC-003; plan.md, R-2…R-9).
// Время процесса подменено. Данные вымышленные (C14).

const DAY_MS = 24 * 60 * 60 * 1000;
const EVENT_DAY = '2027-03-15';
const ZONE = 'Asia/Nicosia'; // зимой UTC+2
const at = (day: string, time = '10:00') => new Date(`${day}T${time}:00.000Z`);

describe('F10 T006 письмо дня', () => {
  const memory = createMemoryMailer();
  const errors: unknown[] = [];
  let ctx: TestApp;
  let digest: ReturnType<typeof createDigest>;
  let family: TestFamily;
  let owner: TestUser;
  let recipient: TestUser;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await ctx.close();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    memory.sent.length = 0;
    memory.attempts.length = 0;
    memory.state.failWith = undefined;
    errors.length = 0;
    digest = createDigest({
      db: ctx.db,
      mailer: memory.mailer,
      appUrl: ctx.config.appUrl,
      log: { error: (details) => errors.push(details) },
    });
    ({ family, admin: owner } = await createFamily(ctx, { admin: { displayName: 'Анна' } }));
    recipient = await addMember(ctx, family);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function subscribe(
    user: TestUser,
    patch: Partial<typeof emailSubscription.$inferInsert> = {},
    of = family,
  ) {
    await ctx.db.insert(emailSubscription).values({
      recipientProfileId: user.profileId,
      familyId: of.id,
      timeZone: ZONE,
      updatesFrom: dayStart(LONG_AGO),
      ...patch,
    });
  }

  async function run(time: Date): Promise<void> {
    setTime(time);
    digest.run();
    await digest.idle();
  }

  // Письма дня по событию: только напоминания, записей ленты об открытии доступа нет.
  async function openedEvent(opts: { title?: string; date?: string; wishes?: TestWish[] } = {}) {
    const opened = await createDatedList(ctx, {
      family,
      profileId: owner.profileId,
      eventTitle: opts.title ?? 'Новоселье',
      eventDate: opts.date ?? EVENT_DAY,
      recipients: [recipient],
      wishes: opts.wishes ?? [],
      openedAt: dayStart(LONG_AGO),
    });
    await setFeedMark(ctx, {
      family,
      profileId: recipient.profileId,
      viewedAt: at(LONG_AGO, '23:00'),
    });
    return opened;
  }

  async function update(list: TestWishlist, title: string, occurredAt: Date) {
    const wish = await createWish(ctx, { family, profileId: owner.profileId, title });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    await createFeedEntry(ctx, {
      family,
      wishlistId: list.id,
      wishId: wish.id,
      profileId: recipient.profileId,
      occurredAt,
    });
    return wish;
  }

  const texts = () => memory.sent.map(({ letter }) => letter.text);

  // Граница записей ленты — часы БД, их подмена `Date` не сдвигает. Эти сценарии идут от настоящего
  // времени; пояс — тот, где сейчас полдень.
  async function realTimeSetup(daysToEvent: number) {
    const start = new Date();
    const shift = 12 - start.getUTCHours();
    const timeZone = shift === 0 ? 'UTC' : `Etc/GMT${shift > 0 ? '-' : '+'}${Math.abs(shift)}`;
    const day = (days: number) => new Date(start.getTime() + days * DAY_MS);
    const date = addDays(localTime(start, timeZone).date, daysToEvent);
    const opened = await createDatedList(ctx, {
      family,
      profileId: owner.profileId,
      eventTitle: 'Новоселье',
      eventDate: date,
      countFrom: localTime(day(-10), timeZone).date,
      recipients: [recipient],
      openedAt: day(-10),
    });
    await update(opened.list, 'Атлас', day(-1));
    await subscribe(recipient, { timeZone, updatesFrom: day(-2) });

    return { list: opened.list, event: opened.event!, date, day };
  }

  it('US2.1, US2.2: напоминание и запись ленты — одно письмо; дальше тишина до второго срока', async () => {
    const { day } = await realTimeSetup(14);

    await run(day(0));
    expect(memory.sent).toHaveLength(1);
    expect(memory.sent[0]!.to).toBe(recipient.email);
    expect(texts()[0]).toContain('Анна: «Новоселье»');
    expect(texts()[0]).toContain('(через 14 дней)');
    expect(texts()[0]).toContain('изменено «Атлас»');

    // Тот же день и дни до срока «3 дня» — писем нет.
    for (const days of [0, 1, 4, 10]) await run(day(days));
    expect(memory.sent).toHaveLength(1);

    await run(day(11));
    expect(memory.sent).toHaveLength(2);
    expect(texts()[1]).toContain('через 3 дня');
    expect(texts()[1]).not.toContain('Атлас');

    for (const days of [12, 13, 14, 15]) await run(day(days));
    expect(memory.sent).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  it('R-MAIL-05: новая запись после письма приходит на следующий день, прежние — нет', async () => {
    const { list, day } = await realTimeSetup(60);
    await run(day(0));
    expect(texts()).toHaveLength(1);
    expect(texts()[0]).toContain('Атлас');

    vi.useRealTimers();
    await update(list, 'Лупа', new Date());
    await run(day(0));
    expect(memory.sent).toHaveLength(1);
    await run(day(1));

    expect(memory.sent).toHaveLength(2);
    expect(texts()[1]).toContain('Лупа');
    expect(texts()[1]).not.toContain('Атлас');
  });

  it('R-MAIL-03: только с 9:00 до 21:00 по поясу получателя', async () => {
    await openedEvent();
    await subscribe(recipient);

    await run(at('2027-03-01', '06:59'));
    await run(at('2027-03-01', '19:00'));
    expect(memory.sent).toHaveLength(0);

    await run(at('2027-03-02', '07:00'));
    expect(memory.sent).toHaveLength(1);
  });

  it('дата и час — по поясу, в том числе с летним временем', () => {
    expect(localTime(at('2027-03-01', '22:30'), ZONE)).toEqual({ date: '2027-03-02', hour: 0 });
    expect(localTime(at('2027-07-01', '06:00'), ZONE)).toEqual({ date: '2027-07-01', hour: 9 });
    expect(localTime(at('2027-03-01', '03:00'), 'America/New_York')).toEqual({
      date: '2027-02-28',
      hour: 22,
    });
  });

  it('SC-003: без согласия и до подтверждения писем нет', async () => {
    await openedEvent();
    await run(at('2027-03-01'));
    await subscribe(recipient, { tokenHash: 'a'.repeat(64), tokenExpiresAt: at('2027-03-02') });
    await run(at('2027-03-01', '11:00'));

    expect(memory.attempts).toEqual([]);
  });

  it('US2.3: скрытое напоминание и просмотренная запись в письмо не попадают', async () => {
    const { event: opened, date, day } = await realTimeSetup(14);
    await hideReminder(ctx, { event: opened, recipient, occurrenceDate: date, offsetDays: 14 });
    await setFeedMark(ctx, { family, profileId: recipient.profileId, viewedAt: new Date() });

    await run(day(0));
    expect(memory.attempts).toEqual([]);
  });

  it('US2.3, AC-5: доступ отозван до проверки — ни события, ни записей', async () => {
    const { list, day } = await realTimeSetup(14);
    const cookie = await sessionCookie(ctx, owner);
    expectNoContent(await closeTo(ctx, cookie, list.id, recipient.profileId));

    await run(day(0));
    expect(memory.attempts).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('R-6: запись позже `asOf` не попадает в письмо и приходит в следующем', async () => {
    const { list, day } = await realTimeSetup(60);
    const late = new Date(Date.now() + 60 * 60 * 1000);
    await update(list, 'Поздняя', late);

    await run(day(0));
    expect(texts()[0]).toContain('Атлас');
    expect(texts()[0]).not.toContain('Поздняя');
    expect((await ctx.db.select().from(emailSubscription))[0]!.updatesFrom < late).toBe(true);
  });

  it('R-MAIL-02: письма выключены во время прохода — письмо не уходит', async () => {
    const second = await addMember(ctx, family);
    await createDatedList(ctx, {
      family,
      profileId: owner.profileId,
      eventDate: EVENT_DAY,
      recipients: [recipient, second],
    });
    await subscribe(recipient);
    await subscribe(second);
    const sent: string[] = [];
    digest = createDigest({
      db: ctx.db,
      appUrl: ctx.config.appUrl,
      log: { error: (details) => errors.push(details) },
      mailer: {
        send: async (to) => {
          sent.push(to);
          await ctx.db.delete(emailSubscription);
        },
      },
    });

    await run(at('2027-03-01'));
    expect(sent).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('смена пояса в день письма второго письма не даёт', async () => {
    await openedEvent();
    await subscribe(recipient);
    await run(at('2027-03-01', '19:00'));
    await run(at('2027-03-01', '18:00'));
    expect(memory.sent).toHaveLength(1);

    await ctx.db.delete(emailedReminder);
    // На западе ещё 1 марта, 13:00.
    await ctx.db.update(emailSubscription).set({ timeZone: 'America/New_York' });
    await run(at('2027-03-01', '18:10'));
    expect(memory.sent).toHaveLength(1);
  });

  it('сбой до конца дня: письмо уходит на следующий день', async () => {
    await openedEvent();
    await subscribe(recipient);
    memory.state.failWith = new MailError(500, 'x');
    await run(at('2027-03-01', '18:50'));
    memory.state.failWith = undefined;
    await run(at('2027-03-01', '19:10'));
    expect(memory.sent).toHaveLength(0);

    await run(at('2027-03-02'));
    expect(texts()[0]).toContain('Новоселье');
  });

  it('R-MAIL-07, C5: вишлист, не открытый получателю, и чужая семья в письмо не попадают', async () => {
    await createDatedList(ctx, {
      family,
      profileId: owner.profileId,
      eventTitle: 'Закрытое',
      eventDate: EVENT_DAY,
    });
    const other = await createFamily(ctx);
    const otherRecipient = await addMember(ctx, other.family);
    await createDatedList(ctx, {
      family: other.family,
      profileId: other.admin.profileId,
      eventTitle: 'Чужое',
      eventDate: EVENT_DAY,
      recipients: [otherRecipient],
    });
    await subscribe(recipient);
    await subscribe(otherRecipient, {}, other.family);

    await run(at('2027-03-01'));

    expect(memory.sent.map(({ to }) => to)).toEqual([otherRecipient.email]);
    expect(texts()[0]).toContain('Чужое');
  });

  it('US2.4: сбой — отметок нет, следующая попытка шлёт то же письмо с тем же ключом', async () => {
    await openedEvent();
    await subscribe(recipient);
    memory.state.failWith = new MailError(500, 'application_error');

    await run(at('2027-03-01'));
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors)).not.toContain(recipient.email);
    expect(await ctx.db.select().from(emailedReminder)).toEqual([]);

    memory.state.failWith = undefined;
    await run(at('2027-03-01', '10:10'));
    expect(memory.attempts).toHaveLength(2);
    expect(memory.attempts[1]).toEqual(memory.attempts[0]);
    expect(memory.sent[0]!.key.length).toBeLessThanOrEqual(256);
    await run(at('2027-03-01', '10:20'));
    expect(memory.attempts).toHaveLength(2);
  });

  it.each([
    [500, 2],
    [undefined, 2],
    [401, 1],
    [403, 1],
    [429, 1],
  ])('R-9: статус %s — попыток за проход при двух получателях: %s', async (status, attempts) => {
    const second = await addMember(ctx, family);
    await createDatedList(ctx, {
      family,
      profileId: owner.profileId,
      eventDate: EVENT_DAY,
      recipients: [recipient, second],
    });
    await subscribe(recipient);
    await subscribe(second);
    memory.state.failWith = new MailError(status, 'x');

    await run(at('2027-03-01'));
    expect(memory.attempts).toHaveLength(attempts);
  });

  it('ADR-012: вишлист, которому пора в архив, уходит в архив до письма', async () => {
    const { list } = await openedEvent();
    await subscribe(recipient);

    await run(at('2027-03-25', '13:00'));

    expect(await statusOf(ctx, list.id)).toBe('archived');
    expect(memory.attempts).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('US2.5, SC-001: письма с бронью и без неё одинаковы', async () => {
    const { list, day } = await realTimeSetup(14);
    const wish = await createWish(ctx, { family, profileId: owner.profileId, title: 'Глобус' });
    await addToWishlist(ctx, { wishlistId: list.id, wishId: wish.id, familyId: family.id });
    const [before] = await ctx.db.select().from(emailSubscription);
    await subscribe(owner);
    const reserver = await addMember(ctx, family);

    await run(day(0));
    const without = structuredClone(memory.attempts);
    expect(without).toHaveLength(1);
    expect(without[0]!.letter.text).toContain('Атлас');
    expect(without[0]!.letter.text).toContain('Новоселье');

    await ctx.db.delete(emailedReminder);
    await ctx.db
      .update(emailSubscription)
      .set({ checkedOn: null, updatesFrom: before!.updatesFrom });
    await createReservation(ctx, { wish, reserver, createdAt: day(-1) });
    memory.attempts.length = 0;
    await run(day(0));

    expect(memory.attempts).toEqual(without);
  });

  it('событие удалено во время отправки: день отмечен, ошибки нет', async () => {
    const { event: opened } = await openedEvent();
    await subscribe(recipient);
    const mailer = {
      send: async () => {
        await ctx.db.delete(event).where(eq(event.id, opened!.id));
      },
    };
    digest = createDigest({
      db: ctx.db,
      mailer,
      appUrl: ctx.config.appUrl,
      log: { error: (details) => errors.push(details) },
    });

    await run(at('2027-03-01'));

    expect(errors).toEqual([]);
    const [row] = await ctx.db.select().from(emailSubscription);
    expect(row!.checkedOn).toBe('2027-03-01');
  });

  it('F12 US6.1: участник двух семей получает письмо от каждой, семья названа', async () => {
    const { family: other, admin } = await createFamily(ctx, { familyName: 'Дача' });
    const inOther = await addMembership(ctx, other, recipient);
    await openedEvent();
    await createDatedList(ctx, {
      family: other,
      profileId: admin.profileId,
      eventTitle: 'Урожай',
      eventDate: EVENT_DAY,
      recipients: [inOther],
      openedAt: dayStart(LONG_AGO),
    });
    await subscribe(recipient);
    await subscribe(inOther, {}, other);

    await run(at('2027-03-01'));

    expect(errors).toEqual([]);
    expect(memory.sent).toHaveLength(2);
    const byFamily = (id: string) => texts().find((text) => text.includes(`?family=${id}`))!;
    expect(byFamily(other.id)).toMatch(/Урожай/);
    expect(byFamily(other.id)).toMatch(/Дача/);
    expect(byFamily(other.id)).not.toMatch(/Новоселье/);
    expect(byFamily(family.id)).toContain('Новоселье');
    expect(byFamily(family.id)).toContain(family.name);

    // Одна семья — письмо прежнее.
    memory.sent.length = 0;
    vi.useRealTimers();
    const cookie = await sessionCookie(ctx, admin);
    expect((await removeMember(ctx, inOther.profileId, { cookie })).statusCode).toBe(204);
    await run(at('2027-03-12'));
    expect(memory.sent).toHaveLength(1);
    expect(texts()[0]).not.toContain('?family=');
  });

  it('удаление участника стирает согласие и отметки', async () => {
    await openedEvent();
    await subscribe(recipient);
    await run(at('2027-03-01'));
    expect(await ctx.db.select().from(emailedReminder)).toHaveLength(1);
    vi.useRealTimers();

    const cookie = await sessionCookie(ctx, owner);
    expect((await removeMember(ctx, recipient.profileId, { cookie })).statusCode).toBe(204);

    expect(await ctx.db.select().from(emailSubscription)).toEqual([]);
    expect(await ctx.db.select().from(emailedReminder)).toEqual([]);
  });

  it('stop: проход заканчивается после текущего письма, новые не начинаются', async () => {
    const second = await addMember(ctx, family);
    await createDatedList(ctx, {
      family,
      profileId: owner.profileId,
      eventDate: EVENT_DAY,
      recipients: [recipient, second],
    });
    await subscribe(recipient);
    await subscribe(second);
    let sends = 0;
    let stopping: Promise<void> | undefined;
    const stopped = createDigest({
      db: ctx.db,
      appUrl: ctx.config.appUrl,
      log: { error: (details) => errors.push(details) },
      mailer: {
        send: () => {
          sends += 1;
          stopping = stopped.stop();
          return Promise.resolve();
        },
      },
    });
    setTime(at('2027-03-01'));
    stopped.run();
    await stopped.idle();
    await stopping;
    stopped.run();
    await stopped.idle();

    expect(sends).toBe(1);
    expect(await ctx.db.select().from(emailedReminder)).toHaveLength(1);
  });
});
