import { defineConfig, devices } from '@playwright/test';

// Один .env в корне; .env.local переопределяет порты под worktree (ADR-006).
for (const file of ['.env.local', '.env']) {
  try {
    process.loadEnvFile(file);
  } catch {
    // Файла нет — значения берутся из окружения (CI) или по умолчанию.
  }
}

const webPort = Number(process.env.WEB_PORT ?? 5173);
const baseURL = `http://localhost:${webPort}`;
const isCI = Boolean(process.env.CI);
// Облачная сессия: свой Chromium вместо `playwright install` (`scripts/cloud-setup.sh`).
const chromiumPath = process.env.E2E_CHROMIUM_PATH;

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    ...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
  },
  projects: [
    // Общая семья прогона: одна регистрация вместо регистрации в каждом сценарии (FR-020,
    // лимит E-1 — 10 в час на адрес). См. `e2e/support/shared-family.ts`.
    { name: 'setup', testMatch: /.*\.setup\.ts/, use: { ...devices['Desktop Chrome'] } },
    // F5 `access.spec.ts` US6 (шаг 18 quickstart.md F5) временно переименовывает `accessOwner`;
    // `children.spec.ts` F8 (US5, US6) ищет его по имени — он новый управляющий В (F8 R-14).
    // Порядок между файлами гарантирует только зависимость проектов: `children` идёт после
    // `access` и параллельно с `chromium`. `access.spec.ts` — проект целиком: его сценарии
    // US1…US5 проверяют имя `accessOwner` и полагаются на порядок внутри файла (один воркер).
    // Зависимость запускается и при запуске одного файла: `children.spec.ts` тянет `setup`
    // и `access.spec.ts`.
    {
      name: 'access',
      testMatch: /access\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
    },
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['setup'],
      testIgnore: [
        /access\.spec\.ts/,
        /children\.spec\.ts/,
        /feed\.spec\.ts/,
        /reservations\.spec\.ts/,
        /history\.spec\.ts/,
        /families\.spec\.ts/,
      ],
    },
    {
      name: 'children',
      testMatch: /children\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['access'],
    },
    // F14 (R-17): получатель `feed.spec.ts` — admin общей семьи. `children.spec.ts` (US5–US7)
    // временно открывает admin вишлист ребёнка: параллельно с ним лента и счётчик admin
    // не однозначны. Запуск одного файла тянет `setup`, `access` и `children` — 5 × E-10.
    {
      name: 'feed',
      testMatch: /feed\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['children'],
    },
    // F6 (specs/010-reservations/research.md, R-16): аккаунты те же, что у `access`, `children` и
    // `feed` (владелец — `accessOwner`), поэтому проект идёт после них. Запуск одного файла тянет
    // `setup`, `access`, `children`, `feed`.
    {
      name: 'reservations',
      testMatch: /reservations\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['feed'],
    },
    // F9 (specs/011-gift-history/research.md, R-16): аккаунты те же, что у `reservations`; лимиты W-4,
    // W-5, L-7, L-8 — в другую минуту после `feed`. Запуск одного файла тянет всю цепочку.
    {
      name: 'history',
      testMatch: /history\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['reservations'],
    },
    // F12: `emptyPoolMember` остаётся во второй семье, поэтому проект — последний. Запуск одного
    // файла тянет весь прогон.
    {
      name: 'families',
      testMatch: /families\.spec\.ts/,
      use: { ...devices['Desktop Chrome'] },
      dependencies: ['chromium', 'history'],
    },
  ],
  webServer: {
    command: 'pnpm dev',
    url: `${baseURL}/api/health`,
    reuseExistingServer: !isCI,
    timeout: 60_000,
    // F3: разбор страниц сервера `e2e/support/link-pages.ts` на `127.0.0.1` (R-12, R-23).
    // Только dev и e2e: в production значение — ошибка конфигурации (L-2). Уже запущенный
    // `pnpm dev` переиспользуется локально — его ДОЛЖНО запустить с той же переменной.
    // Личный ключ разработчика e2e не тратят (ADR-020).
    env: { LINK_PARSE_ALLOW_LOOPBACK: 'true', ANTHROPIC_API_KEY: '' },
  },
});
