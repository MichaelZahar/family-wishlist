import react from '@vitejs/plugin-react';
import { defaultClientConditions, defaultServerConditions, loadEnv } from 'vite';
import { configDefaults, defineConfig } from 'vitest/config';

// Пакет shared читается из исходников, без сборки (см. exports в packages/shared/package.json).
const sourceCondition = '@family-wishlist/source';

// Тесты API идут против тестовой БД из .env / .env.local (ADR-006); в CI переменная задана окружением.
const env = loadEnv('test', import.meta.dirname, '');
process.env.DATABASE_URL_TEST ??= env.DATABASE_URL_TEST;
// Значения только для тестов: настоящие секреты из .env в тесты не попадают (C14).
process.env.APP_URL = 'http://localhost:5173';
process.env.BETTER_AUTH_SECRET = 'test-only-secret-test-only-secret-0000';
delete process.env.TRUST_PROXY;
// Настройки деплоя (статика web, адрес клиента за прокси, Sentry) тесты задают явно.
delete process.env.CLIENT_IP_HEADER;
delete process.env.WEB_DIST_DIR;
delete process.env.SENTRY_DSN;
delete process.env.SENTRY_WEB_DSN;
delete process.env.SENTRY_RELEASE;
delete process.env.PORT;
delete process.env.RESEND_API_KEY;
delete process.env.EMAIL_FROM;
delete process.env.ANTHROPIC_API_KEY;

// Тест времени ответа (F1 T074, SC-010; F2 T052, SC-009; N-PERF-01)
// не входит в `pnpm test`: нагружает CPU и зависит от машины. Включается переменной окружения:
// `RUN_PERF=1 pnpm vitest run --project api performance`.
const PERFORMANCE_TEST = 'src/performance.test.ts';
const performanceRequested = process.env.RUN_PERF === '1';

const nodeResolve = {
  resolve: { conditions: [sourceCondition, ...defaultServerConditions] },
  ssr: { resolve: { conditions: [sourceCondition, ...defaultServerConditions] } },
};

export default defineConfig({
  test: {
    projects: [
      {
        ...nodeResolve,
        test: {
          name: 'shared',
          root: 'packages/shared',
          environment: 'node',
          include: ['src/**/*.test.ts'],
        },
      },
      {
        ...nodeResolve,
        test: {
          name: 'api',
          root: 'apps/api',
          environment: 'node',
          include: ['src/**/*.test.ts'],
          exclude: [...configDefaults.exclude, ...(performanceRequested ? [] : [PERFORMANCE_TEST])],
          globalSetup: ['src/test/global-setup.ts'],
          // Файлы делят одну тестовую БД, resetDb делает TRUNCATE — параллельный запуск недопустим.
          fileParallelism: false,
        },
      },
      {
        // Чистая логика служебных скриптов: `pnpm wt:new`, `pnpm wt:rm` (ADR-006).
        test: {
          name: 'scripts',
          root: 'scripts',
          environment: 'node',
          include: ['**/*.test.ts'],
        },
      },
      {
        plugins: [react()],
        resolve: { conditions: [sourceCondition, ...defaultClientConditions] },
        test: {
          name: 'web',
          root: 'apps/web',
          environment: 'jsdom',
          include: ['src/**/*.test.{ts,tsx}'],
          // Позднее связывание `fetch`: запросы `authClient` попадают в заглушку теста, не в сеть.
          setupFiles: ['src/test/setup.ts'],
        },
      },
    ],
  },
});
