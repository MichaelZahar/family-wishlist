import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMailer, MailError } from './mailer.js';

// F10 T004, FR-006, FR-011. Сеть подменена; данные вымышленные (C14).

const TO = 'anna@example.test';
const LETTER = { subject: 'Тема', text: 'Текст с token-secret', html: '<p>Текст</p>' };
const API_KEY = 're_fake_key';
const mailer = createMailer({ apiKey: API_KEY, from: 'Wishlist <no-reply@example.test>' });

function stub(respond: () => Promise<Response>) {
  const mock = vi.fn<typeof fetch>(respond);
  vi.stubGlobal('fetch', mock);
  return mock;
}

async function failure(): Promise<MailError> {
  const error: unknown = await mailer.send(TO, LETTER, 'key-1').then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(MailError);
  for (const secret of [TO, API_KEY, 'token-secret']) {
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toContain(secret);
  }
  return error as MailError;
}

describe('F10 T004 createMailer', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('один POST в Resend: ключ, ключ идемпотентности, письмо; редиректы запрещены', async () => {
    const mock = stub(() => Promise.resolve(Response.json({ id: 'x' })));

    await mailer.send(TO, LETTER, 'key-1');

    expect(mock).toHaveBeenCalledTimes(1);
    const [url, init] = mock.mock.calls[0]!;
    expect(url).toBe('https://api.resend.com/emails');
    expect(init).toMatchObject({
      method: 'POST',
      redirect: 'error',
      headers: { authorization: `Bearer ${API_KEY}`, 'idempotency-key': 'key-1' },
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(init?.body as string)).toEqual({
      from: 'Wishlist <no-reply@example.test>',
      to: [TO],
      ...LETTER,
    });
  });

  it('отказ сервиса: статус и код, без адреса и ответа сервиса', async () => {
    stub(() =>
      Promise.resolve(
        Response.json(
          { name: 'validation_error', message: `bad ${TO} ${API_KEY}` },
          { status: 403 },
        ),
      ),
    );

    const error = await failure();
    expect(error.status).toBe(403);
    expect(error.message).toContain('validation_error');
  });

  it.each([{ name: `Произвольный ${TO}` }, 'строка', null])(
    'неожиданное тело отказа %j в ошибку не попадает',
    async (body) => {
      stub(() => Promise.resolve(Response.json(body, { status: 500 })));

      expect((await failure()).message).toContain('unknown');
    },
  );

  it('нет сети — ошибка без статуса и без исходного текста', async () => {
    stub(() => Promise.reject(new TypeError(`fetch failed ${TO}`)));

    expect((await failure()).status).toBeUndefined();
  });
});
