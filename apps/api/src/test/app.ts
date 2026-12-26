import type { FastifyServerOptions } from 'fastify';

import { type AppDeps, buildApp } from '../app.js';
import type { Config } from '../config.js';
import { createTestContext, type TestContext, type TestContextOptions } from './factories.js';

// Приложение целиком поверх тестового контекста (T022): та же БД и тот же экземпляр auth,
// что у фабрик, поэтому созданные фабриками пользователи входят через `app.inject`.
export type TestApp = TestContext & { app: Awaited<ReturnType<typeof buildApp>> };

// Переопределения для одного теста: поля `Config` поверх конфигурации из env и прочие
// зависимости `buildApp`, кроме БД и auth. `auth` создаётся с исходной конфигурацией.
// `realPasswordHash: true` — scrypt Better Auth вместо быстрого тестового хеша (`TestContextOptions`).
export type TestAppOverrides = { config?: Partial<Config> } & TestContextOptions &
  Partial<Omit<AppDeps, 'db' | 'auth' | 'config'>>;

export async function createTestApp(
  options: FastifyServerOptions = {},
  overrides: TestAppOverrides = {},
): Promise<TestApp> {
  const { config: configOverrides, realPasswordHash, google, ...deps } = overrides;
  const ctx = createTestContext({ realPasswordHash, google });
  const config: Config = { ...ctx.config, ...configOverrides };

  try {
    const app = await buildApp({ ...deps, db: ctx.db, auth: ctx.auth, config }, options);

    return {
      ...ctx,
      config,
      app,
      // Сначала приложение, затем пул: хуки `onClose` могут обращаться к БД.
      close: async () => {
        try {
          await app.close();
        } finally {
          await ctx.close();
        }
      },
    };
  } catch (error) {
    await ctx.close();
    throw error;
  }
}
