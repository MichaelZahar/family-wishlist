import type { EmailSettings } from '@family-wishlist/shared';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { emailSubscription, verification } from '../../db/schema/index.js';
import { MailError } from '../../outbound/mailer.js';
import { createTestApp, type TestApp } from '../../test/app.js';
import {
  addMember,
  addMembership,
  createFamily,
  resetDb,
  sessionCookie,
  type TestFamily,
  type TestUser,
} from '../../test/factories.js';
import { get, NEW_PASSWORD, resetPassword, send, signIn } from '../../test/family-requests.js';
import { memoryLog } from '../../test/feed-cleanup.js';
import { expectEnvelope } from '../../test/http.js';
import { createMemoryMailer, tokenIn } from '../../test/mailer.js';
import { CONFIRM_LETTERS_PER_DAY } from './budget.js';

// F10 T005, T007: EM-1…EM-4 и E-14 (specs/012-emails/contracts/api.md; spec.md, US1, US3).
// Данные вымышленные (C14).

const SETTINGS = '/api/email-settings';
const ZONE = 'Asia/Nicosia';
const DAY_MS = 24 * 60 * 60 * 1000;

describe('F10 письма: роуты', () => {
  const memory = createMemoryMailer();
  const log = memoryLog();
  const reported: unknown[] = [];
  let ctx: TestApp;
  let family: TestFamily;
  let admin: TestUser;
  let member: TestUser;
  let cookie: string;

  beforeAll(async () => {
    ctx = await createTestApp(
      { logger: { level: 'trace', stream: log.stream } },
      { mailer: memory.mailer, reportError: (error) => reported.push(error) },
    );
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    ({ family, admin } = await createFamily(ctx));
    member = await addMember(ctx, family);
    cookie = await sessionCookie(ctx, member);
    memory.sent.length = 0;
    memory.attempts.length = 0;
    memory.state.failWith = undefined;
    reported.length = 0;
    log.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  afterAll(async () => {
    await ctx.close();
  });

  const enable = (as = cookie, timeZone = ZONE) =>
    send(ctx, 'PUT', SETTINGS, { timeZone }, { cookie: as });
  const disable = () => send(ctx, 'DELETE', SETTINGS, undefined, { cookie });
  const confirm = (token: string) => send(ctx, 'POST', `${SETTINGS}/confirm`, { token });
  const settings = async (as = cookie) => (await get(ctx, SETTINGS, as)).json<EmailSettings>();
  const lastToken = () => tokenIn(memory.sent.at(-1)!.letter, '/email-confirm');
  const rows = () => ctx.db.select().from(emailSubscription);

  describe('T005 US1: согласие', () => {
    it('US1.1, US1.2: включение → письмо себе → подтверждение без сессии → письма включены; ссылка одноразовая', async () => {
      expect(await settings()).toEqual({ available: true, status: 'off' });

      const response = await enable();
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ available: true, status: 'pending' });
      expect(memory.sent.map(({ to }) => to)).toEqual([member.email]);
      expect(await settings()).toEqual({ available: true, status: 'pending' });
      // Соседний аккаунт согласия не получил.
      expect((await settings(await sessionCookie(ctx, admin))).status).toBe('off');

      const token = lastToken();
      expect(response.body).not.toContain(token);
      expect(JSON.stringify(await rows())).not.toContain(token);

      expect((await confirm(token)).statusCode).toBe(204);
      expect((await settings()).status).toBe('active');
      expectEnvelope(await confirm(token), 400, 'INVALID_TOKEN');
      expect((await settings()).status).toBe('active');
    });

    it('FR-003: в письме подтверждения нет имён и названия семьи', async () => {
      await enable();
      const { letter } = memory.sent[0]!;
      for (const value of [member.displayName, admin.displayName, family.name]) {
        expect(JSON.stringify(letter)).not.toContain(value);
      }
    });

    it('FR-001: повтор в «ждёт подтверждения» выпускает новую ссылку, прежняя не действует', async () => {
      await enable();
      const first = lastToken();
      await enable();
      const second = lastToken();

      expectEnvelope(await confirm(first), 400, 'INVALID_TOKEN');
      expect((await confirm(second)).statusCode).toBe(204);
    });

    it('у включённых писем EM-2 меняет только пояс: письма и нового подтверждения нет', async () => {
      await enable();
      await confirm(lastToken());

      const response = await enable(cookie, 'America/New_York');

      expect(response.json()).toEqual({ available: true, status: 'active' });
      expect(memory.sent).toHaveLength(1);
      expect(await rows()).toMatchObject([{ timeZone: 'America/New_York', tokenHash: null }]);
    });

    it('US1.3: выключение удаляет согласие, ссылка не действует, повтор — 204', async () => {
      await enable();
      expect((await disable()).statusCode).toBe(204);
      expect(await rows()).toEqual([]);
      expectEnvelope(await confirm(lastToken()), 400, 'INVALID_TOKEN');
      expect((await disable()).statusCode).toBe(204);
    });

    it('FR-002: через 24 часа ссылка не действует', async () => {
      await enable();
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + DAY_MS + 1000 });

      expectEnvelope(await confirm(lastToken()), 400, 'INVALID_TOKEN');
    });

    it('сбой сервиса писем: 503, согласие ждёт подтверждения, повтор отправляет письмо', async () => {
      memory.state.failWith = new MailError(500, 'application_error');
      expectEnvelope(await enable(), 503, 'EMAIL_UNAVAILABLE');
      expect(reported).toEqual([memory.state.failWith]);
      expect((await settings()).status).toBe('pending');

      memory.state.failWith = undefined;
      expect((await enable()).statusCode).toBe(200);
      expect(memory.sent).toHaveLength(1);
    });

    it('без сессии EM-1…EM-3 — 401; неверный пояс — 400', async () => {
      expectEnvelope(await get(ctx, SETTINGS, ''), 401, 'UNAUTHENTICATED');
      expectEnvelope(await send(ctx, 'PUT', SETTINGS, { timeZone: ZONE }), 401, 'UNAUTHENTICATED');
      expectEnvelope(await send(ctx, 'DELETE', SETTINGS), 401, 'UNAUTHENTICATED');
      expectEnvelope(await enable(cookie, 'Mars/Base'), 400, 'VALIDATION_ERROR');
      expect(memory.attempts).toEqual([]);
    });

    it('FR-004: четвёртое включение за сутки — 429, письма нет', async () => {
      for (let index = 0; index < 3; index += 1) {
        expect((await enable()).statusCode).toBe(200);
      }
      expectEnvelope(await enable(), 429, 'RATE_LIMITED');
      expect(memory.sent).toHaveLength(3);
    });

    it('FR-004: 31-е подтверждение с одного адреса за час — 429', async () => {
      const attempt = () =>
        send(ctx, 'POST', `${SETTINGS}/confirm`, { token: 'x' }, { ip: '203.0.113.8' });
      for (let index = 0; index < 30; index += 1) {
        expect((await attempt()).statusCode).toBe(400);
      }
      expectEnvelope(await attempt(), 429, 'RATE_LIMITED');
    });

    it('R-MAIL-05: подтверждение начинает отсчёт записей ленты', async () => {
      await enable();
      await ctx.db.update(emailSubscription).set({ updatesFrom: new Date(0) });
      const before = Date.now();
      await confirm(lastToken());

      expect((await rows())[0]!.updatesFrom.getTime()).toBeGreaterThanOrEqual(before);
    });

    it('FR-011: в журнале нет email и токенов', async () => {
      await enable();
      const token = lastToken();
      await confirm(token);
      memory.state.failWith = new MailError(403, 'validation_error');
      await disable();
      await enable();

      expect(log.text()).toContain('validation_error');
      expect(log.text()).not.toContain(token);
      expect(log.text()).not.toContain(member.email);
    });
  });

  describe('T007 US3: сброс пароля', () => {
    const request = (email: string, ip?: string) =>
      send(ctx, 'POST', '/api/password-reset', { email }, ip === undefined ? {} : { ip });
    const resetTokens = () => memory.sent.map(({ letter }) => tokenIn(letter, '/reset-password'));
    const settle = async (attempts: number) => {
      await vi.waitFor(() => {
        expect(memory.attempts).toHaveLength(attempts);
      });
    };
    // Очередь сброса — по порядку: письмо admin отправлено — запросы до него обработаны.
    const drain = async (before: number) => {
      await request(admin.email);
      await settle(before + 1);
      const last = memory.attempts.at(-1)!;
      expect(last.to).toBe(admin.email);
    };

    it('US3.1: письмо со ссылкой; новый пароль действует, прежний — нет', async () => {
      const response = await request(member.email.toUpperCase());
      expect(response.statusCode).toBe(204);
      expect(response.body).toBe('');
      await settle(1);
      expect(memory.sent[0]!.to).toBe(member.email);

      expect((await resetPassword(ctx, resetTokens()[0]!)).statusCode).toBe(200);
      expect((await signIn(ctx, member.email, NEW_PASSWORD)).statusCode).toBe(200);
      expect((await signIn(ctx, member.email, member.password)).statusCode).toBe(401);
    });

    it('F12 US5.3: участнику двух семей письмо одно, новый пароль действует', async () => {
      const { family: other } = await createFamily(ctx, { familyName: 'Дача' });
      await addMembership(ctx, other, member);

      await request(member.email);
      await drain(1);

      expect(memory.sent.map(({ to }) => to)).toEqual([member.email, admin.email]);
      expect((await resetPassword(ctx, resetTokens()[0]!)).statusCode).toBe(200);
      expect((await signIn(ctx, member.email, NEW_PASSWORD)).statusCode).toBe(200);
    });

    it('R-MAIL-08: неизвестный email — тот же ответ, письма нет', async () => {
      const known = await request(member.email);
      const unknown = await request('nobody@example.test');

      expect(unknown.statusCode).toBe(known.statusCode);
      expect(unknown.body).toBe(known.body);
      expect(Object.keys(unknown.headers).sort()).toEqual(Object.keys(known.headers).sort());
      await drain(1);
      expect(memory.sent.map(({ to }) => to)).toEqual([member.email, admin.email]);
    });

    it('US3.2, R-MAIL-09: ссылка admin переживает запрос по email; после смены пароля не действует ни одна', async () => {
      const issued = await send(
        ctx,
        'POST',
        `/api/family/members/${member.profileId}/password-reset`,
        undefined,
        { cookie: await sessionCookie(ctx, admin) },
      );
      const adminToken = issued.json<{ url: string }>().url.split('#')[1]!;
      await request(member.email);
      await settle(1);

      expect((await resetPassword(ctx, adminToken)).statusCode).toBe(200);
      expect((await resetPassword(ctx, resetTokens()[0]!)).statusCode).toBe(400);
      expect(
        await ctx.db.select().from(verification).where(eq(verification.value, member.userId)),
      ).toEqual([]);
    });

    it('смена пароля одного аккаунта ссылок другого не отзывает', async () => {
      await request(admin.email);
      await request(member.email);
      await settle(2);
      const [adminToken, memberToken] = resetTokens();

      expect((await resetPassword(ctx, memberToken!)).statusCode).toBe(200);
      expect((await resetPassword(ctx, adminToken!)).statusCode).toBe(200);
    });

    it('FR-004: не больше трёх действующих ссылок на аккаунт, в том числе при одновременных запросах', async () => {
      const responses = await Promise.all(Array.from({ length: 5 }, () => request(member.email)));
      expect(responses.map(({ statusCode }) => statusCode)).toEqual([204, 204, 204, 204, 204]);
      await drain(3);
      expect(memory.sent.filter(({ to }) => to === member.email)).toHaveLength(3);
    });

    it('FR-004: 11-й запрос с одного адреса за час — 429', async () => {
      const ip = '203.0.113.7';
      for (let index = 0; index < 10; index += 1) {
        expect((await request('nobody@example.test', ip)).statusCode).toBe(204);
      }
      expectEnvelope(await request('nobody@example.test', ip), 429, 'RATE_LIMITED');
    });

    it('сбой отправки: ответ прежний, ошибка без адреса и токена — в журнале и отчёте', async () => {
      memory.state.failWith = new MailError(429, 'daily_quota_exceeded');
      expect((await request(member.email)).statusCode).toBe(204);
      await vi.waitFor(() => {
        expect(reported).toEqual([memory.state.failWith]);
      });

      expect(log.text()).toContain('daily_quota_exceeded');
      expect(log.text()).not.toContain(member.email);
      expect(log.text()).not.toContain(tokenIn(memory.attempts[0]!.letter, '/reset-password'));
      // Очередь жива.
      memory.state.failWith = undefined;
      await drain(1);
    });

    it('три сбоя отправки не занимают предел ссылок: следующий запрос приходит; ссылка admin цела', async () => {
      const issued = await send(
        ctx,
        'POST',
        `/api/family/members/${member.profileId}/password-reset`,
        undefined,
        { cookie: await sessionCookie(ctx, admin) },
      );
      for (const status of [429, 500, undefined]) {
        memory.state.failWith = new MailError(status, 'x');
        await request(member.email);
      }
      await vi.waitFor(() => {
        expect(reported).toHaveLength(3);
      });
      expect(
        await ctx.db.select().from(verification).where(eq(verification.value, member.userId)),
      ).toHaveLength(1);

      memory.state.failWith = undefined;
      await request(member.email);
      await vi.waitFor(() => {
        expect(memory.sent).toHaveLength(1);
      });
      const adminToken = issued.json<{ url: string }>().url.split('#')[1]!;
      expect((await resetPassword(ctx, adminToken)).statusCode).toBe(200);
    });

    it('не email — 400', async () => {
      expectEnvelope(await request('не адрес'), 400, 'VALIDATION_ERROR');
    });
  });
});

describe('F10 FR-004: суточный предел писем и остановка', () => {
  const memory = createMemoryMailer();
  let ctx: TestApp;

  beforeEach(async () => {
    memory.sent.length = 0;
    ctx = await createTestApp({}, { mailer: memory.mailer });
    await resetDb(ctx.db);
  });

  it('писем подтверждения — не больше предела на весь сервис; остальным — 503', async () => {
    const { family } = await createFamily(ctx);
    const statuses: number[] = [];
    for (let index = 0; index <= CONFIRM_LETTERS_PER_DAY; index += 1) {
      const cookie = await sessionCookie(ctx, await addMember(ctx, family));
      statuses.push((await send(ctx, 'PUT', SETTINGS, { timeZone: ZONE }, { cookie })).statusCode);
    }
    await ctx.close();

    expect(statuses.filter((status) => status === 200)).toHaveLength(CONFIRM_LETTERS_PER_DAY);
    expect(statuses.at(-1)).toBe(503);
    expect(memory.sent).toHaveLength(CONFIRM_LETTERS_PER_DAY);
  });

  it('остановка ждёт письмо сброса, которое отправляется, и не начинает следующие', async () => {
    const { admin, family } = await createFamily(ctx);
    const second = await addMember(ctx, family);
    await ctx.close();
    const started: string[] = [];
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const app = await createTestApp(
      {},
      {
        mailer: {
          send: async (to) => {
            started.push(to);
            await gate;
          },
        },
      },
    );
    for (const { email } of [admin, second]) {
      await send(app, 'POST', '/api/password-reset', { email });
    }
    await vi.waitFor(() => {
      expect(started).toHaveLength(1);
    });
    let closed = false;
    const closing = app.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(closed).toBe(false);
    release();
    await closing;

    expect(started).toEqual([admin.email]);
  });
});

describe('F10 FR-012: отправка не настроена', () => {
  let ctx: TestApp;

  beforeAll(async () => {
    ctx = await createTestApp();
    await resetDb(ctx.db);
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('EM-1 — available: false; EM-2 и E-14 — 503 без следа в БД; EM-3 работает', async () => {
    const { admin } = await createFamily(ctx);
    const cookie = await sessionCookie(ctx, admin);

    expect((await get(ctx, SETTINGS, cookie)).json()).toEqual({ available: false, status: 'off' });
    expectEnvelope(
      await send(ctx, 'PUT', SETTINGS, { timeZone: ZONE }, { cookie }),
      503,
      'EMAIL_UNAVAILABLE',
    );
    expect(await ctx.db.select().from(emailSubscription)).toEqual([]);
    for (const email of [admin.email, 'nobody@example.test']) {
      expectEnvelope(
        await send(ctx, 'POST', '/api/password-reset', { email }),
        503,
        'EMAIL_UNAVAILABLE',
      );
    }
    expect((await send(ctx, 'DELETE', SETTINGS, undefined, { cookie })).statusCode).toBe(204);
  });
});
