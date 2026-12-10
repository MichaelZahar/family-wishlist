import { inspect } from 'node:util';

import { eq } from 'drizzle-orm';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';

import { buildApp } from '../app.js';
import { createDb, type Db } from '../db/client.js';
import { session } from '../db/schema/index.js';
import { buildLoggerOptions } from '../plugins/errors.js';
import {
  createFamily,
  createTestContext,
  resetDb,
  sessionCookie,
  type TestContext,
} from '../test/factories.js';
import { rowCounts } from '../test/http.js';
import { createAuth } from './auth.js';

// S-1 (ревью US1, HIGH). Источник: конституция V и C14 — секреты, токены и email не попадают
// в логи; N-PRV-03; spec.md FR-032. Better Auth пишет ошибки своим логгером: по умолчанию —
// в `console`, целиком, вместе с `query`, `params` и `detail` ошибки Drizzle (email, имя, токен
// сессии). Исправление: `createAuth({ db, config, logger })`, где `logger` — pino-совместимый
// `{ error, warn, info, debug }`; в него и в `console` идут только очищенные данные.

// Фиктивные значения только для тестов (C14). Уникальные строки: их ищем в выводе.
const LEAK_EMAIL = 'leak-s1-marker@example.test';
const LEAK_NAME = 'leak-s1-display-name';
const LEAK_FAMILY = 'leak-s1-family-name';
const LEAK_PASSWORD = 'leak-s1-password-0001';
const OTHER_PASSWORD = 'leak-s1-password-0002';
// Порт 1 закрыт: подключение отклоняется сразу.
const BROKEN_DATABASE_URL = 'postgres://wishlist:wishlist@127.0.0.1:1/wishlist_test';

const CONSOLE_METHODS = ['error', 'warn', 'log', 'info', 'debug', 'trace'] as const;
type Level = 'error' | 'warn' | 'info' | 'debug';
type LogFn = (...args: unknown[]) => void;
type AuthLogger = Record<Level, LogFn>;
type App = Awaited<ReturnType<typeof buildApp>>;

// Текст значения со всеми вложенными полями: у ошибки — сообщение, стек, `cause`, `query`, `params`.
function render(value: unknown): string {
  return inspect(value, { depth: 12, breakLength: Infinity, maxStringLength: null });
}

// Все формы токена сессии: значение cookie как есть, раскодированное, токен без подписи.
function tokenForms(cookie: string): string[] {
  const raw = cookie.slice(cookie.indexOf('=') + 1);
  const decoded = decodeURIComponent(raw);
  const token = decoded.split('.')[0] ?? '';

  expect(token.length).toBeGreaterThan(16);

  return [raw, decoded, token];
}

describe('S-1 логгер Better Auth: в console и логгер приложения не попадают email, имя, пароль и токен сессии (C14)', () => {
  let ctx: TestContext;
  let consoleSpies: MockInstance[];
  const closers: (() => Promise<unknown>)[] = [];

  beforeAll(() => {
    ctx = createTestContext();
  });

  beforeEach(async () => {
    await resetDb(ctx.db);
    // Вывод глушится и запоминается: проверяется всё, что дошло бы до stdout и stderr.
    consoleSpies = CONSOLE_METHODS.map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const close of closers.splice(0).reverse()) await close();
  });

  afterAll(async () => {
    await resetDb(ctx.db);
    await ctx.close();
  });

  function consoleCalls(): unknown[][] {
    return consoleSpies.flatMap((spy) => spy.mock.calls as unknown[][]);
  }

  // Приложение с Better Auth поверх `db`. Логгер, переданный в createAuth, пишет в логгер
  // приложения (pino, уровень trace, поток перехвачен) и запоминает аргументы каждого вызова.
  async function buildLoggedApp(db: Db = ctx.db) {
    const chunks: string[] = [];
    const calls: { level: Level; args: unknown[] }[] = [];
    const holder: { app?: App } = {};

    const forward =
      (level: Level): LogFn =>
      (...args) => {
        calls.push({ level, args });
        const log = holder.app?.log;

        // Вызов как у pino: `this` — сам логгер.
        if (log) Reflect.apply(log[level], log, args);
      };
    const logger: AuthLogger = {
      error: forward('error'),
      warn: forward('warn'),
      info: forward('info'),
      debug: forward('debug'),
    };

    // Хешер — как у фабрики: иначе пароль созданных ею пользователей не подойдёт.
    const auth = createAuth({
      db,
      config: ctx.config,
      logger,
      ...(ctx.passwordHasher ? { passwordHasher: ctx.passwordHasher } : {}),
    });

    const app = await buildApp(
      { db, auth, config: ctx.config },
      {
        logger: {
          ...buildLoggerOptions(),
          level: 'trace',
          stream: {
            write(chunk: string) {
              chunks.push(chunk);
            },
          },
        },
      },
    );
    holder.app = app;
    closers.push(() => app.close());

    return {
      app,
      auth,
      // Вывод логгера приложения (JSON-строки pino).
      appLog: () => chunks.join(''),
      // Аргументы, с которыми Better Auth вызвал переданный логгер.
      authLog: () => calls,
    };
  }

  async function buildBrokenApp() {
    const broken = createDb(BROKEN_DATABASE_URL);
    closers.push(() => broken.pool.end());

    return buildLoggedApp(broken.db);
  }

  type Logged = Awaited<ReturnType<typeof buildLoggedApp>>;

  function expectNoSecrets(logged: Logged, secrets: string[]) {
    const outputs = {
      console: render(consoleCalls()),
      'логгер приложения': logged.appLog(),
      'логгер, переданный в createAuth': render(logged.authLog()),
    };

    for (const [index, secret] of secrets.entries()) {
      expect(secret).not.toBe('');

      for (const [name, output] of Object.entries(outputs)) {
        // Сообщение без вывода и без значения: в отчёт о падении секрет не попадает.
        expect(output.includes(secret), `${name}: найдено значение №${index + 1} из списка`).toBe(
          false,
        );
      }
    }
  }

  // Better Auth пишет только в переданный логгер; `console` он не трогает.
  function expectConsoleUntouched() {
    expect(consoleCalls().length, 'вызовы console.*').toBe(0);
  }

  function expectErrorLogged(logged: Logged) {
    expect(
      logged.authLog().filter((call) => call.level === 'error').length,
      'вызовы logger.error переданного логгера',
    ).toBeGreaterThan(0);
    // Запись дошла до логгера приложения: уровень pino `error` = 50.
    expect(logged.appLog()).toContain('"level":50');
  }

  function register(app: App, body: Record<string, unknown>, ip: string) {
    return app.inject({
      method: 'POST',
      url: '/api/register',
      headers: { origin: ctx.config.appUrl },
      remoteAddress: ip,
      payload: body,
    });
  }

  function registerBody(overrides: Record<string, unknown> = {}) {
    return {
      email: LEAK_EMAIL,
      password: LEAK_PASSWORD,
      displayName: LEAK_NAME,
      familyName: LEAK_FAMILY,
      language: 'ru',
      ...overrides,
    };
  }

  describe('(а) сбой уникального индекса user.email внутри signUpEmail', () => {
    it('S-1 C14: два параллельных POST /api/register с одним email — в логах нет email, имени, пароля и токена сессии', async () => {
      const logged = await buildLoggedApp();

      const responses = await Promise.all([
        register(logged.app, registerBody(), '198.51.100.1'),
        register(logged.app, registerBody({ password: OTHER_PASSWORD }), '198.51.100.2'),
      ]);
      const created = responses.filter((response) => response.statusCode === 201);
      const [row] = await ctx.db.select({ token: session.token }).from(session);

      // Сценарий воспроизведён: один запрос создал аккаунт, второй получил отказ.
      expect(created).toHaveLength(1);
      expect(row).toBeDefined();

      expectNoSecrets(logged, [LEAK_EMAIL, LEAK_NAME, LEAK_PASSWORD, OTHER_PASSWORD, row!.token]);
      expectConsoleUntouched();
    });

    it('S-1 C14: вставка дубля email в signUpEmail (проверка «email свободен» пропущена) — в логах нет email, имени и пароля', async () => {
      await createFamily(ctx, { admin: { email: LEAK_EMAIL, displayName: LEAK_NAME } });
      const logged = await buildLoggedApp();
      const before = await rowCounts(ctx.db);
      const context = await logged.auth.$context;
      // Гонка без гонки: signUpEmail не видит существующий аккаунт и доходит до вставки.
      const lookup = vi
        .spyOn(context.internalAdapter, 'findUserByEmail')
        .mockResolvedValueOnce(null);

      const response = await register(logged.app, registerBody(), '198.51.100.3');

      expect(lookup).toHaveBeenCalledTimes(1);
      expect(response.statusCode).not.toBe(201);
      expect(response.body).not.toContain(LEAK_EMAIL);
      expect(await rowCounts(ctx.db)).toEqual(before);

      expectNoSecrets(logged, [LEAK_EMAIL, LEAK_NAME, LEAK_PASSWORD]);
      expectConsoleUntouched();
    });
  });

  describe('(б) действующий cookie при недоступной БД', () => {
    it.each([
      ['GET', '/api/me'],
      ['GET', '/api/auth/get-session'],
      ['POST', '/api/auth/sign-out'],
    ] as const)(
      'S-1 C14: %s %s с cookie сессии, БД недоступна — в логах нет токена и cookie сессии; сбой записан в логгер',
      async (method, url) => {
        const { admin } = await createFamily(ctx, {
          admin: { email: LEAK_EMAIL, displayName: LEAK_NAME, password: LEAK_PASSWORD },
        });
        const cookie = await sessionCookie(ctx, admin);
        const logged = await buildBrokenApp();

        const response = await logged.app.inject({
          method,
          url,
          headers: { cookie, origin: ctx.config.appUrl },
        });

        // Сценарий воспроизведён: запрос не обслужен.
        expect(response.statusCode).toBeGreaterThanOrEqual(500);
        for (const form of tokenForms(cookie)) expect(response.body).not.toContain(form);

        expectNoSecrets(logged, [...tokenForms(cookie), LEAK_EMAIL, LEAK_NAME]);
        expectConsoleUntouched();
        expectErrorLogged(logged);
      },
    );

    it('S-1 C14: сбой запроса сессии с параметрами в тексте ошибки (БД доступна) — токена в логах нет', async () => {
      const { admin } = await createFamily(ctx, { admin: { email: LEAK_EMAIL } });
      const cookie = await sessionCookie(ctx, admin);
      const logged = await buildLoggedApp();
      const context = await logged.auth.$context;
      const [, , token = ''] = tokenForms(cookie);
      // Ошибка в том же виде, что у Drizzle: параметры запроса — в тексте и в поле `params`.
      const failure = Object.assign(new Error(`Failed query: select 1\nparams: ${token}`), {
        query: 'select 1',
        params: [token],
        cause: Object.assign(new Error('connection terminated'), { detail: `Key (${token})` }),
      });

      vi.spyOn(context.internalAdapter, 'findSession').mockRejectedValueOnce(failure);

      const response = await logged.app.inject({
        method: 'GET',
        url: '/api/auth/get-session',
        headers: { cookie },
      });

      expect(response.statusCode).toBeGreaterThanOrEqual(500);
      expect(response.body).not.toContain(token);

      expectNoSecrets(logged, tokenForms(cookie));
      expectConsoleUntouched();
      expectErrorLogged(logged);
    });
  });

  describe('(в) не-API ошибка внутри роута /api/auth/*', () => {
    it('S-1 C14: POST /api/auth/sign-in/email при недоступной БД — 500; в логах нет email и пароля; сбой записан в логгер', async () => {
      const logged = await buildBrokenApp();

      const response = await logged.app.inject({
        method: 'POST',
        url: '/api/auth/sign-in/email',
        headers: { origin: ctx.config.appUrl },
        payload: { email: LEAK_EMAIL, password: LEAK_PASSWORD },
      });

      expect(response.statusCode).toBe(500);
      expect(response.body).not.toContain(LEAK_EMAIL);

      expectNoSecrets(logged, [LEAK_EMAIL, LEAK_PASSWORD]);
      expectConsoleUntouched();
      expectErrorLogged(logged);
    });

    it('S-1 C14: POST /api/auth/reset-password — ошибка с данными пользователя в тексте, `params` и `cause` → в логах их нет', async () => {
      const { admin } = await createFamily(ctx, {
        admin: { email: LEAK_EMAIL, displayName: LEAK_NAME },
      });
      const logged = await buildLoggedApp();
      const context = await logged.auth.$context;
      const failure = Object.assign(
        new Error(`Failed query: select 1\nparams: ${LEAK_EMAIL},${LEAK_NAME}`),
        {
          query: 'select 1',
          params: [LEAK_EMAIL, LEAK_NAME],
          cause: Object.assign(new Error('duplicate key'), {
            detail: `Key (email)=(${LEAK_EMAIL}) already exists.`,
          }),
        },
      );

      vi.spyOn(context.internalAdapter, 'findVerificationValue').mockRejectedValueOnce(failure);

      const response = await logged.app.inject({
        method: 'POST',
        url: '/api/auth/reset-password',
        headers: { origin: ctx.config.appUrl },
        payload: { token: 'leak-s1-reset-token-000000', newPassword: LEAK_PASSWORD },
      });
      const [row] = await ctx.db.select().from(session).where(eq(session.userId, admin.userId));

      expect(response.statusCode).toBe(500);
      expect(response.body).not.toContain(LEAK_EMAIL);
      expect(row).toBeUndefined();

      expectNoSecrets(logged, [LEAK_EMAIL, LEAK_NAME, LEAK_PASSWORD, 'leak-s1-reset-token-000000']);
      expectConsoleUntouched();
      expectErrorLogged(logged);
    });
  });

  describe('штатные отказы на уровне trace', () => {
    // Better Auth пишет `Sign-up attempt for existing email: <email>` на уровне info:
    // с логгером приложения эта строка дошла бы до логов.
    it('S-1 C14: регистрация с занятым email и вход с неверным паролем — в логах нет email и пароля', async () => {
      const { admin } = await createFamily(ctx, {
        admin: { email: LEAK_EMAIL, displayName: LEAK_NAME, password: LEAK_PASSWORD },
      });
      const logged = await buildLoggedApp();

      const taken = await register(
        logged.app,
        registerBody({ password: OTHER_PASSWORD }),
        '198.51.100.4',
      );
      const wrong = await logged.app.inject({
        method: 'POST',
        url: '/api/auth/sign-in/email',
        headers: { origin: ctx.config.appUrl },
        payload: { email: admin.email, password: OTHER_PASSWORD },
      });

      // Верный пароль через тот же экземпляр входит: 401 выше — именно из-за пароля.
      const right = await logged.app.inject({
        method: 'POST',
        url: '/api/auth/sign-in/email',
        headers: { origin: ctx.config.appUrl },
        payload: { email: admin.email, password: LEAK_PASSWORD },
      });

      expect(taken.statusCode).toBe(409);
      expect(wrong.statusCode).toBe(401);
      expect(right.statusCode).toBe(200);

      expectNoSecrets(logged, [LEAK_EMAIL, LEAK_NAME, LEAK_PASSWORD, OTHER_PASSWORD]);
      expectConsoleUntouched();
    });
  });

  describe('createAuth без logger', () => {
    it('S-1 C14: экземпляр без переданного логгера не пишет email и токен сессии в console', async () => {
      const { admin } = await createFamily(ctx, { admin: { email: LEAK_EMAIL } });
      const cookie = await sessionCookie(ctx, admin);
      const broken = createDb(BROKEN_DATABASE_URL);
      closers.push(() => broken.pool.end());
      const auth = createAuth({ db: broken.db, config: ctx.config });

      const signIn = await auth.handler(
        new Request(`${ctx.config.appUrl}/api/auth/sign-in/email`, {
          method: 'POST',
          headers: { origin: ctx.config.appUrl, 'content-type': 'application/json' },
          body: JSON.stringify({ email: LEAK_EMAIL, password: LEAK_PASSWORD }),
        }),
      );
      const current = await auth.handler(
        new Request(`${ctx.config.appUrl}/api/auth/get-session`, { headers: { cookie } }),
      );
      const output = render(consoleCalls());

      expect(signIn.status).toBe(500);
      expect(current.status).toBe(500);
      for (const [index, secret] of [LEAK_EMAIL, LEAK_PASSWORD, ...tokenForms(cookie)].entries()) {
        expect(output.includes(secret), `console: найдено значение №${index + 1} из списка`).toBe(
          false,
        );
      }
    });
  });
});
