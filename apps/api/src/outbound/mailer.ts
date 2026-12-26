// Отправка писем через Resend (docs/adr.md, ADR-014; specs/012-emails/plan.md, R-1). Адрес сервиса
// постоянный: SSRF-проверки safe-fetch.ts не нужны, редиректы запрещены.

const RESEND_URL = 'https://api.resend.com/emails';
const SEND_TIMEOUT_MS = 10_000;

export type Letter = { subject: string; text: string; html: string };

export interface Mailer {
  // Повтор с тем же ключом и содержанием за 24 ч второго письма не даёт (FR-006).
  send(to: string, letter: Letter, idempotencyKey: string): Promise<void>;
}

// В тексте — только статус и код Resend: адреса, содержания и ответа сервиса нет (FR-011, C14).
export class MailError extends Error {
  // `undefined` — ответа нет: сеть или таймаут.
  readonly status: number | undefined;

  constructor(status: number | undefined, reason: string) {
    super(`Resend: ${status ?? 'нет ответа'}, ${reason}`);
    this.name = 'MailError';
    this.status = status;
  }
}

async function errorName(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    const name = typeof body === 'object' && body !== null && 'name' in body ? body.name : '';
    return typeof name === 'string' && /^[a-z_]{1,64}$/.test(name) ? name : 'unknown';
  } catch {
    return 'unknown';
  }
}

export function createMailer({ apiKey, from }: { apiKey: string; from: string }): Mailer {
  return {
    async send(to, { subject, text, html }, idempotencyKey) {
      let response: Response;
      try {
        response = await fetch(RESEND_URL, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
          headers: {
            authorization: `Bearer ${apiKey}`,
            'content-type': 'application/json',
            'idempotency-key': idempotencyKey,
          },
          body: JSON.stringify({ from, to: [to], subject, text, html }),
        });
      } catch (error) {
        throw new MailError(undefined, error instanceof Error ? error.name : 'unknown');
      }

      if (!response.ok) throw new MailError(response.status, await errorName(response));
      await response.body?.cancel();
    },
  };
}
