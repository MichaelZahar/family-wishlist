import { scrypt } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { account, user } from '../db/schema/index.js';
import { createTestApp, type TestApp } from '../test/app.js';
import {
  addMember,
  createFamily,
  createTestContext,
  resetDb,
  sessionCookie,
  type TestContext,
} from '../test/factories.js';
import { FAST_HASH_PREFIX, fastPasswordHasher } from '../test/fast-password-hash.js';
import { createAuth } from './auth.js';

// Тест-страж хеша пароля. Тесты API по умолчанию хешируют пароль быстрой заглушкой
// `src/test/fast-password-hash.ts` (`createTestContext`, `createTestApp`). Здесь проверяется, что:
// - `createAuth` без `passwordHasher` — рабочий путь `server.ts` — хеширует scrypt Better Auth;
// - рабочий код не передаёт `passwordHasher` (импорт `src/test` из рабочего кода запрещает
//   `outbound/outbound-only.test.ts`);
// - вход B-1 и сброс пароля E-5 → B-4 проходят с настоящим scrypt (`realPasswordHash: true`).

// Фиктивные значения только для тестов (C14).
const PASSWORD = 'hash-guard-password-01';
const WRONG_PASSWORD = 'hash-guard-wrong-password-01';
const NEW_PASSWORD = 'hash-guard-new-password-02';

// scrypt Better Auth 1.7.23 (`@better-auth/utils/password`, node): `<соль 16 байт hex>:<ключ 64 байта hex>`.
const SCRYPT_FORMAT = /^[0-9a-f]{32}:[0-9a-f]{128}$/;
const SCRYPT_PARAMS = { N: 16_384, r: 16, p: 1, maxmem: 128 * 16_384 * 16 * 2 };
const SCRYPT_KEY_LENGTH = 64;

const SRC_DIR = fileURLToPath(new URL('..', import.meta.url));
const TEST_DIR = join(SRC_DIR, 'test');
// Корневой `scripts/`: `db-seed.ts` тоже вызывает `createAuth`.
const SCRIPTS_DIR = fileURLToPath(new URL('../../../../scripts', import.meta.url));
const ROOT_DIR = fileURLToPath(new URL('../../../..', import.meta.url));
const AUTH_MODULE = join('apps', 'api', 'src', 'auth', 'auth.ts');

function scryptKey(password: string, salt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, SCRYPT_KEY_LENGTH, SCRYPT_PARAMS, (error, key) => {
      if (error) reject(error);
      else resolve(key.toString('hex'));
    });
  });
}

async function expectScrypt(stored: string | null, password: string): Promise<void> {
  expect(stored).toMatch(SCRYPT_FORMAT);
  expect(stored!.startsWith(`${FAST_HASH_PREFIX}:`)).toBe(false);

  const [salt, key] = stored!.split(':');

  expect(await scryptKey(password, salt!)).toBe(key);
}

async function passwordHashOf(ctx: TestContext, userId: string): Promise<string | null> {
  const [row] = await ctx.db
    .select({ password: account.password })
    .from(account)
    .where(eq(account.userId, userId));

  return row?.password ?? null;
}

function productionSources(dir: string = SRC_DIR): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);

    if (entry.isDirectory()) return path === TEST_DIR ? [] : productionSources(path);

    return entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('хеш пароля: рабочий путь — scrypt Better Auth, тесты — быстрая заглушка', () => {
  describe('createAuth без passwordHasher', () => {
    let ctx: TestContext;

    beforeAll(() => {
      ctx = createTestContext();
    });

    beforeEach(async () => {
      await resetDb(ctx.db);
    });

    afterAll(async () => {
      await resetDb(ctx.db);
      await ctx.close();
    });

    it('signUpEmail хранит scrypt Better Auth: соль:ключ hex, ключ совпадает с scrypt(N=16384, r=16, p=1)', async () => {
      // Как в server.ts: без passwordHasher.
      const auth = createAuth({ db: ctx.db, config: ctx.config });

      const { response } = await auth.api.signUpEmail({
        body: { email: 'hash-guard@example.test', password: PASSWORD, name: 'Страж' },
        returnHeaders: true,
      });

      await expectScrypt(await passwordHashOf(ctx, response.user.id), PASSWORD);
    });

    it('createAuth с passwordHasher при config.isProduction → ошибка; без него — экземпляр создаётся', () => {
      const production = { ...ctx.config, isProduction: true };

      expect(() =>
        createAuth({ db: ctx.db, config: production, passwordHasher: fastPasswordHasher }),
      ).toThrow('passwordHasher запрещён в production');
      expect(() => createAuth({ db: ctx.db, config: production })).not.toThrow();
    });

    it('рабочий код и scripts/ не передают passwordHasher: опция встречается только в auth/auth.ts', () => {
      const sources = [...productionSources(), ...productionSources(SCRIPTS_DIR)];

      // Обход действительно видит вызовы createAuth: server.ts и scripts/db-seed.ts.
      expect(sources.map((path) => relative(ROOT_DIR, path))).toEqual(
        expect.arrayContaining([
          join('apps', 'api', 'src', 'server.ts'),
          join('scripts', 'db-seed.ts'),
        ]),
      );

      const offenders = sources
        .map((path) => ({ file: relative(ROOT_DIR, path), source: readFileSync(path, 'utf8') }))
        .filter(({ file, source }) => file !== AUTH_MODULE && /passwordHasher/.test(source))
        .map(({ file }) => file);

      expect(offenders).toEqual([]);
    });
  });

  describe('createTestApp по умолчанию', () => {
    let ctx: TestApp;

    beforeAll(async () => {
      ctx = await createTestApp();
    });

    afterAll(async () => {
      await resetDb(ctx.db);
      await ctx.close();
    });

    it('хранит хеш быстрой заглушки, а не scrypt', async () => {
      await resetDb(ctx.db);
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

      const stored = await passwordHashOf(ctx, admin.userId);

      expect(stored?.startsWith(`${FAST_HASH_PREFIX}:`)).toBe(true);
      expect(stored).not.toMatch(SCRYPT_FORMAT);
    });
  });

  describe('createTestApp с realPasswordHash: true — вход и сброс пароля end-to-end', () => {
    let ctx: TestApp;
    let ipSequence = 0;

    beforeAll(async () => {
      ctx = await createTestApp({}, { realPasswordHash: true });
    });

    beforeEach(async () => {
      await resetDb(ctx.db);
    });

    afterAll(async () => {
      await resetDb(ctx.db);
      await ctx.close();
    });

    function post(url: string, payload: object | undefined, cookie?: string) {
      ipSequence += 1;

      return ctx.app.inject({
        method: 'POST',
        url,
        headers: { origin: ctx.config.appUrl, ...(cookie ? { cookie } : {}) },
        remoteAddress: `198.51.100.${(ipSequence % 250) + 1}`,
        ...(payload === undefined ? {} : { payload }),
      });
    }

    function signIn(email: string, password: string) {
      return post('/api/auth/sign-in/email', { email, password });
    }

    it('B-1: фабрика хранит scrypt; верный пароль → 200, неверный → 401 INVALID_EMAIL_OR_PASSWORD', async () => {
      const { admin } = await createFamily(ctx, { admin: { password: PASSWORD } });

      await expectScrypt(await passwordHashOf(ctx, admin.userId), PASSWORD);

      const ok = await signIn(admin.email, PASSWORD);

      expect(ok.statusCode).toBe(200);
      expect(String(ok.headers['set-cookie'])).toMatch(/session_token=[^;]/);

      const wrong = await signIn(admin.email, WRONG_PASSWORD);

      expect(wrong.statusCode).toBe(401);
      expect(wrong.json<{ code?: unknown }>().code).toBe('INVALID_EMAIL_OR_PASSWORD');
    });

    it('E-1: POST /api/register → 201; пароль хранится scrypt и входит', async () => {
      const email = 'hash-guard-register@example.test';
      const registered = await post('/api/register', {
        email,
        password: PASSWORD,
        displayName: 'Страж',
        familyName: 'Семья стража',
        language: 'ru',
      });

      expect(registered.statusCode).toBe(201);

      const [row] = await ctx.db
        .select({ userId: account.userId })
        .from(account)
        .innerJoin(user, eq(user.id, account.userId))
        .where(eq(user.email, email));

      await expectScrypt(await passwordHashOf(ctx, row!.userId), PASSWORD);
      expect((await signIn(email, PASSWORD)).statusCode).toBe(200);
    });

    it('E-5 → B-4: новый пароль хранится scrypt и входит, старый — нет', async () => {
      const { family, admin } = await createFamily(ctx);
      const member = await addMember(ctx, family, { password: PASSWORD });
      const adminCookie = await sessionCookie(ctx, admin);

      const issued = await post(
        `/api/family/members/${member.profileId}/password-reset`,
        undefined,
        adminCookie,
      );

      expect(issued.statusCode).toBe(201);

      const token = new URL(issued.json<{ url: string }>().url).hash.slice(1);
      const reset = await post('/api/auth/reset-password', { token, newPassword: NEW_PASSWORD });

      expect(reset.statusCode).toBe(200);
      await expectScrypt(await passwordHashOf(ctx, member.userId), NEW_PASSWORD);
      expect((await signIn(member.email, NEW_PASSWORD)).statusCode).toBe(200);
      expect((await signIn(member.email, PASSWORD)).statusCode).toBe(401);
    });
  });
});
