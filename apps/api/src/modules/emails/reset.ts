import { randomUUID } from 'node:crypto';

import { and, count, eq, gt } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';

import { toInternalError } from '../../auth/account.js';
import { captureResetToken, type Auth } from '../../auth/auth.js';
import type { Db } from '../../db/client.js';
import { profile, user, verification } from '../../db/schema/index.js';
import type { Mailer } from '../../outbound/mailer.js';
import { reportUnhandled, type ReportError } from '../../plugins/errors.js';
import type { DailyBudget } from './budget.js';
import { resetLetter } from './letters.js';

// Письма сброса пароля, E-14 (specs/012-emails/plan.md, R-10; R-MAIL-08, R-MAIL-09).

const LINKS_MAX = 3;
// Запросов в очереди: сверх предела запрос отбрасывается, ответ прежний.
export const RESET_QUEUE_MAX = 50;

type Deps = {
  db: Db;
  auth: Auth;
  appUrl: string;
  mailer: Mailer;
  budget: DailyBudget;
  reportError: ReportError | undefined;
};

export interface ResetQueue {
  // Возвращается сразу, результат не сообщает (FR-010).
  add(email: string, log: FastifyBaseLogger): void;
  // Ждёт только письмо, которое отправляется; остальные запросы отбрасываются.
  stop(): Promise<void>;
}

export function createResetQueue({
  db,
  auth,
  appUrl,
  mailer,
  budget,
  reportError,
}: Deps): ResetQueue {
  // Прежние ссылки, в том числе от admin, не отзываются.
  async function send(email: string, log: FastifyBaseLogger): Promise<void> {
    const [account] = await db
      .select({ userId: user.id, email: user.email, language: profile.language })
      .from(user)
      .innerJoin(profile, eq(profile.userId, user.id))
      .where(eq(user.email, email))
      // F12: профилей может быть несколько, язык у них общий.
      .limit(1);
    if (!account?.language) return;

    const [links] = await db
      .select({ value: count() })
      .from(verification)
      .where(and(eq(verification.value, account.userId), gt(verification.expiresAt, new Date())));
    if (links!.value >= LINKS_MAX) return;
    if (!budget.take()) {
      log.warn('сброс пароля: суточный предел писем исчерпан');
      return;
    }

    let token: string | undefined;
    try {
      token = await captureResetToken(() =>
        auth.api.requestPasswordReset({ body: { email: account.email } }),
      );
    } catch (error) {
      throw toInternalError(log, error, 'passwordReset', 'requestPasswordReset');
    }
    if (token === undefined) throw new Error('passwordReset: Better Auth не выпустил токен');

    try {
      await mailer.send(
        account.email,
        resetLetter(account.language, `${appUrl}/reset-password#${token}`),
        randomUUID(),
      );
    } catch (error) {
      // Письма нет — ссылка не должна занимать место в пределе. Идентификатор — формат Better Auth.
      const { internalAdapter } = await auth.$context;
      await internalAdapter.deleteVerificationByIdentifier(`reset-password:${token}`);
      throw error;
    }
  }

  // Одна очередь: проверка предела и выпуск двух запросов не пересекаются.
  const waiting: (() => Promise<void>)[] = [];
  let current: Promise<void> | undefined;
  let stopped = false;

  async function drain(): Promise<void> {
    for (let next = waiting.shift(); next && !stopped; next = waiting.shift()) await next();
    current = undefined;
  }

  return {
    add(email, log) {
      if (stopped || waiting.length >= RESET_QUEUE_MAX) {
        log.warn('сброс пароля: запрос отброшен');
        return;
      }
      waiting.push(() =>
        send(email, log).catch((error: unknown) => {
          reportUnhandled(error, log, reportError);
        }),
      );
      current ??= drain();
    },
    async stop() {
      stopped = true;
      await current;
    },
  };
}
