import { createHash } from 'node:crypto';

import type { Db } from '../../db/client.js';
import { type Mailer, MailError } from '../../outbound/mailer.js';
import { describeForLog, type ReportError } from '../../plugins/errors.js';
import { createArchive } from '../archive/settle.js';
import { createFeedRepository } from '../feed/repository.js';
import { createReminderRepository } from '../reminders/repository.js';
import { digestLetter } from './letters.js';
import {
  type DueReminderKey,
  emailedReminderKeys,
  listSubscribers,
  markChecked,
  reminderKey,
  type Subscriber,
  subscriptionStatus,
} from './repository.js';

// Письмо дня (specs/012-emails/plan.md, R-2…R-9; R-MAIL-03…07).

// FR-005.
export const DIGEST_INTERVAL_MS = 10 * 60 * 1000;
const FIRST_HOUR = 9;
const END_HOUR = 21;
// R-9: ключ или квота Resend — причина общая для всех получателей.
const SHARED_FAILURES: ReadonlySet<number | undefined> = new Set([401, 403, 429]);

export interface Digest {
  // Один проход по подпискам; во время прохода повторный запуск ничего не делает. Не бросает.
  run(): void;
  idle(): Promise<void>;
  // Ждёт письмо, которое отправляется; следующие не начинает.
  stop(): Promise<void>;
}

type DigestDeps = {
  db: Db;
  mailer: Mailer;
  appUrl: string;
  log: { error(details: object, message: string): void };
  reportError?: ReportError | undefined;
};

export function localTime(now: Date, timeZone: string): { date: string; hour: number } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)!.value;

  return { date: `${part('year')}-${part('month')}-${part('day')}`, hour: Number(part('hour')) };
}

export function createDigest({ db, mailer, appUrl, log, reportError }: DigestDeps): Digest {
  const archive = createArchive(db);
  const reminders = createReminderRepository(db);
  const feed = createFeedRepository(db);
  let stopped = false;
  let current: Promise<void> | undefined;

  function fail(error: unknown): void {
    log.error({ err: describeForLog(error) }, 'сбой письма дня');
    try {
      reportError?.(error);
    } catch (failure) {
      log.error({ err: describeForLog(failure) }, 'сбой отчёта об ошибке');
    }
  }

  async function check(subscriber: Subscriber): Promise<void> {
    const { scope } = subscriber;
    const now = new Date();
    const { date: today, hour } = localTime(now, subscriber.timeZone);
    if (hour < FIRST_HOUR || hour >= END_HOUR) return;
    // Сравнение строгое: после смены пояса на западный дата может стать меньше отмеченной.
    if (subscriber.checkedOn !== null && subscriber.checkedOn >= today) return;

    await archive.settle(scope.familyId);
    const emailed = await emailedReminderKeys(db, scope, today);
    const due = (await reminders.listReminders(scope, today))
      .map((reminder) => ({
        reminder,
        key: {
          eventId: reminder.eventId,
          occurrenceDate: reminder.occurrenceDate,
          offsetDays: reminder.daysLeft > 3 ? 14 : 3,
        } satisfies DueReminderKey,
      }))
      .filter(({ key }) => !emailed.has(reminderKey(key)));
    const page = await feed.feedPage(scope, undefined, now);
    const seen = Math.max(
      subscriber.updatesFrom.getTime(),
      page.viewedAt === null ? 0 : Date.parse(page.viewedAt),
    );
    // Первая страница всегда содержит `asOf` (F14 R-5). Записи позже него уйдут завтра: иначе они
    // пришли бы дважды.
    const asOf = new Date(page.asOf!);
    const updates = page.entries.filter(({ time }) => {
      const at = Date.parse(time);
      return at > seen && at <= asOf.getTime();
    });

    if (due.length > 0 || updates.length > 0) {
      const letter = digestLetter(subscriber.language, appUrl, {
        reminders: due.map(({ reminder }) => reminder),
        updates,
        family:
          subscriber.familyName === null
            ? null
            : { id: scope.familyId, name: subscriber.familyName },
      });
      // R-7: другое содержание с прежним ключом Resend отклоняет, поэтому хеш — часть ключа.
      const hash = createHash('sha256').update(letter.text).digest('hex');
      // Подписки прочитаны в начале прохода: за это время письма могли выключить (R-MAIL-02).
      if ((await subscriptionStatus(db, scope)) !== 'active') return;
      await mailer.send(subscriber.email, letter, `digest/${scope.profileId}/${today}/${hash}`);
    }

    await markChecked(db, scope, {
      today,
      updatesFrom: asOf,
      reminders: due.map(({ key }) => key),
    });
  }

  async function pass(): Promise<void> {
    try {
      for (const subscriber of await listSubscribers(db)) {
        if (stopped) return;
        try {
          await check(subscriber);
        } catch (error) {
          fail(error);
          if (error instanceof MailError && SHARED_FAILURES.has(error.status)) return;
        }
      }
    } catch (error) {
      fail(error);
    }
  }

  return {
    run() {
      if (stopped || current) return;
      current = pass().finally(() => {
        current = undefined;
      });
    },
    async idle() {
      await current;
    },
    async stop() {
      stopped = true;
      await current;
    },
  };
}
