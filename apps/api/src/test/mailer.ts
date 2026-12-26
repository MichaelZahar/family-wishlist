import { type Letter, type Mailer } from '../outbound/mailer.js';

// Отправка писем в память (F10). `failWith` — ошибка следующих отправок. Данные вымышленные (C14).

export type SentLetter = { to: string; letter: Letter; key: string };

export function createMemoryMailer() {
  const sent: SentLetter[] = [];
  const state: { failWith: Error | undefined } = { failWith: undefined };
  const attempts: SentLetter[] = [];
  const mailer: Mailer = {
    send(to, letter, key) {
      attempts.push({ to, letter, key });
      if (state.failWith) return Promise.reject(state.failWith);
      sent.push({ to, letter, key });
      return Promise.resolve();
    },
  };

  return { mailer, sent, attempts, state };
}

// Токен из ссылки `<путь>#<token>` в тексте письма.
export function tokenIn(letter: Letter, path: string): string {
  const token = new RegExp(`${path}#([A-Za-z0-9_-]+)`).exec(letter.text)?.[1];
  if (token === undefined) throw new Error(`В письме нет ссылки ${path}`);

  return token;
}
