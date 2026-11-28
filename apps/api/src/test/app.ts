import type { FastifyServerOptions } from 'fastify';

import { buildApp } from '../app.js';
import { createTestContext, type TestContext } from './factories.js';

// Приложение целиком поверх тестового контекста (T022): та же БД и тот же экземпляр auth,
// что у фабрик, поэтому созданные фабриками пользователи входят через `app.inject`.
export type TestApp = TestContext & { app: Awaited<ReturnType<typeof buildApp>> };

export async function createTestApp(options: FastifyServerOptions = {}): Promise<TestApp> {
  const ctx = createTestContext();

  try {
    const app = await buildApp({ db: ctx.db, auth: ctx.auth, config: ctx.config }, options);

    return {
      ...ctx,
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
