# Family Wishlist

Семейные вишлисты с бронированием подарков. Что делает система — `docs/prd.md`. Почему так решили — `docs/adr.md`. Принципы, гейты и DoD — `docs/constitution.md`.

## Стек

Монорепо pnpm, Node.js 26, TypeScript (ESM), Fastify, React + Vite, PostgreSQL 17, zod. Полный состав и альтернативы — ADR-001.

## Команды

Запускаются из корня.

| Команда                                                | Действие                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm install`                                         | Установка зависимостей и git-хуков                                                                                                                                                                                                                                                                                                               |
| `pnpm db:up` / `pnpm db:down`                          | Запуск / остановка Postgres в Docker Compose                                                                                                                                                                                                                                                                                                     |
| `pnpm db:migrate`                                      | Применение миграций Drizzle к `DATABASE_URL`                                                                                                                                                                                                                                                                                                     |
| `pnpm db:generate`                                     | Генерация миграции из Drizzle-схемы (`apps/api/drizzle`)                                                                                                                                                                                                                                                                                         |
| `pnpm db:seed`                                         | Семья с admin и member для локальной разработки (`scripts/db-seed.ts`)                                                                                                                                                                                                                                                                           |
| `pnpm wt:new <branch>`                                 | Worktree `../family-wishlist-<branch>` от `origin/main`: свои БД, порты, `.env.local`; ветка — `NNN-<имя>`, `chore/<имя>`, `fix/<имя>` (ADR-006)                                                                                                                                                                                                 |
| `pnpm wt:rm <branch>`                                  | Удаление БД и worktree; ветка остаётся. Отказ при незакоммиченных изменениях                                                                                                                                                                                                                                                                     |
| `pnpm --filter @family-wishlist/api auth:generate`     | Генерация схемы таблиц Better Auth в `apps/api/src/db/schema/auth.ts` из `src/auth/auth.cli.ts` (F1, R-13)                                                                                                                                                                                                                                       |
| `pnpm dev`                                             | API (`tsx watch`, порт `API_PORT`) + web (Vite, порт `WEB_PORT`)                                                                                                                                                                                                                                                                                 |
| `pnpm test`                                            | Vitest по всем пакетам                                                                                                                                                                                                                                                                                                                           |
| `pnpm vitest run --project api`                        | Тесты одного пакета: `api`, `web`, `shared`                                                                                                                                                                                                                                                                                                      |
| `RUN_PERF=1 pnpm vitest run --project api performance` | Тест производительности `apps/api/src/performance.test.ts` (N-PERF-01, исключение); в `pnpm test` не входит                                                                                                                                                                                                                                      |
| `pnpm e2e`                                             | Playwright (`e2e/`); сам поднимает `pnpm dev`. Первый запуск: `pnpm exec playwright install chromium`                                                                                                                                                                                                                                            |
| `pnpm exec playwright test <файл>`                     | Один файл e2e; `pnpm e2e -- --grep` сценарии не фильтрует                                                                                                                                                                                                                                                                                        |
| `pnpm lint`                                            | ESLint                                                                                                                                                                                                                                                                                                                                           |
| `pnpm format` / `pnpm format:check`                    | Prettier: запись / проверка                                                                                                                                                                                                                                                                                                                      |
| `pnpm typecheck`                                       | `tsc -b` по project references                                                                                                                                                                                                                                                                                                                   |
| `pnpm build`                                           | `tsc -b` + сборка web                                                                                                                                                                                                                                                                                                                            |
| `docker build -t family-wishlist .`                    | Образ прода (ADR-002). `docker run -p 3000:3000 --env-file <файл> family-wishlist` — проверка `/api/health` и статики; вход не работает: production требует `APP_URL` с `https:` и `CLIENT_IP_HEADER`. `DATABASE_URL` — через `host.docker.internal`. Миграции — `docker run --rm --env-file <файл> family-wishlist node dist/db/migrate-cli.js` |

Сброс окружения — ADR-006, «Последствия».

## Структура

| Путь                         | Содержание                                                                                                                                                                                                                                                                                                 |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/api`                   | Fastify-сервер. `src/app.ts` — `buildApp({ db, auth, config })`, `src/server.ts` — запуск, `src/config.ts` — разбор env                                                                                                                                                                                    |
| `apps/api/src/auth`          | Better Auth: `auth.ts` — `createAuth`, `handler.ts` — `/api/auth/*`, `session.ts` — хук сессии, `logger.ts` (R-21), `auth.cli.ts` — конфигурация CLI                                                                                                                                                       |
| `apps/api/src/authz`         | `policy.ts` — `assertCan`; единственное место проверки прав (C12)                                                                                                                                                                                                                                          |
| `apps/api/src/plugins`       | `errors.ts` — конверт ошибок, `Cache-Control: no-store` по умолчанию (статика переопределяет); `security-headers.ts` — helmet, CSP; `static.ts` — web из `WEB_DIST_DIR`, SPA-fallback; `client-ip.ts` — адрес клиента, `CLIENT_IP_HEADER`; `origin-check.ts` — проверка `Origin`; `rate-limit.ts` — лимиты |
| `apps/api/src/observability` | Sentry API: `scrub.ts` — очистка событий, `sentry-options.ts` — опции                                                                                                                                                                                                                                      |
| `apps/api/src/instrument.ts` | Инициализация Sentry; подключается через `node --import`                                                                                                                                                                                                                                                   |
| `apps/api/src/shutdown.ts`   | Остановка по `SIGTERM`/`SIGINT`: `app.close()`, пул БД                                                                                                                                                                                                                                                     |
| `apps/api/src/modules/*`     | Роуты: `health`, `registration`, `me`, `family`, `invitations`, `wishes` (F2)                                                                                                                                                                                                                              |
| `apps/api/src/test`          | Помощники тестов API, см. «Тесты»                                                                                                                                                                                                                                                                          |
| `apps/api/src/db`            | Drizzle: `client.ts`, `schema/`, `migrate.ts`. Миграции — `apps/api/drizzle`                                                                                                                                                                                                                               |
| `apps/web`                   | React + Vite. Прокси `/api` → API в `vite.config.ts`                                                                                                                                                                                                                                                       |
| `apps/web/src/api`           | Клиент API, клиент Better Auth, TanStack Query: `query-client.ts`, `query-keys.ts`                                                                                                                                                                                                                         |
| `apps/web/src/auth`          | Сессия в UI: `SessionGate`, `RequireAuth`, `RequireGuest`, `use-me.ts`, `language-sync.ts`, `session-cache.ts` — очистка кэша прежней сессии                                                                                                                                                               |
| `apps/web/src/components`    | Общие компоненты: `FormField`, `ConfirmDialog`, `DateTime`, `SecretLinkPanel`, `AppErrorBoundary`; F2 — `WishForm`, `Price`, `WishUrl`                                                                                                                                                                     |
| `apps/web/src/observability` | Sentry web: `scrub.ts` — очистка событий, `sentry-options.ts` — опции                                                                                                                                                                                                                                      |
| `apps/web/src/pages`         | Страницы и `Layout.tsx`. F2: `PoolPage`, `WishPage`, `WishCreatePage`, `WishEditPage`                                                                                                                                                                                                                      |
| `apps/web/src/test`          | Помощники тестов web: `setup.ts`, `render.tsx`, `page.ts`                                                                                                                                                                                                                                                  |
| `packages/shared`            | Контракт API: zod-схемы и типы. `src/auth` — F1, `src/wishes` — F2                                                                                                                                                                                                                                         |
| `scripts`                    | Служебные скрипты: `db-seed.ts`; `worktree/` — `pnpm wt:new`, `pnpm wt:rm`                                                                                                                                                                                                                                 |
| `e2e`                        | Тесты Playwright; конфигурация — `playwright.config.ts`. Проекты: `setup` → `chromium`                                                                                                                                                                                                                     |
| `e2e/support`                | `app.ts` — фикстуры и шаги сценариев, `i18n.ts` — тексты из локалей, `shared-family.ts` — общая семья прогона, `wishes.ts` — создание желаний через W-2                                                                                                                                                    |
| `docker/postgres/init`       | SQL, выполняемый при первом создании volume                                                                                                                                                                                                                                                                |
| `docs`                       | Оглавление и статусы документов — `docs/README.md`                                                                                                                                                                                                                                                         |
| `specs/NNN-feature`          | Спеки фич Spec Kit: `spec.md`, `plan.md`, `contracts/`, `tasks.md`                                                                                                                                                                                                                                         |
| `apps/web/src/i18n`          | Инициализация i18next; локали — `locales/ru.json`, `locales/en.json`; `error-message.ts` — код ошибки → i18n-ключ                                                                                                                                                                                          |
| `.specify`                   | Spec Kit: шаблоны, скрипты, `memory/constitution.md` — копия конституции                                                                                                                                                                                                                                   |
| `.claude/skills/speckit-*`   | Команды Spec Kit: `/speckit-specify`, `/speckit-plan`, `/speckit-tasks` и др.                                                                                                                                                                                                                              |
| `.claude/agents`             | Субагенты: `architect`, `backend-dev`, `frontend-dev`, `test-engineer`, `reviewer`, `security-reviewer`; зоны — конституция VII                                                                                                                                                                            |
| `.claude/skills/verify-spec` | `/verify-spec` — покрытие требований спеки тестами, гейт 2 конституции                                                                                                                                                                                                                                     |
| `.claude/skills/new-feature` | `/new-feature F<n>` — worktree, бриф, `/speckit-specify`                                                                                                                                                                                                                                                   |
| `.claude/skills/adr`         | `/adr <тема>` — новый ADR в `docs/adr.md`                                                                                                                                                                                                                                                                  |
| `.claude/skills/release`     | `/release <каталог фичи>` — гейты, quickstart, PR, шаги после мержа                                                                                                                                                                                                                                        |
| `.claude/settings.json`      | Hooks проекта; скрипты — `.claude/hooks/`                                                                                                                                                                                                                                                                  |
| `.claude/hooks`              | `guard-files.mjs` — запрет правки `.env*` и миграций из git; `format.mjs` — Prettier после правки; `check.mjs` — `pnpm lint` и `pnpm typecheck` на Stop и SubagentStop. `pnpm test` — правило C1, не hook                                                                                                  |
| `Dockerfile`                 | Образ прода (ADR-002). Настройки сервиса Railway — в интерфейсе Railway, список — ADR-002, «Последствия: деплой»                                                                                                                                                                                           |
| `.github/workflows/ci.yml`   | CI: install → audit → lint → format:check → typecheck → migrate → test → build → e2e, `docker build .` — в том же job. Имя job — обязательная проверка защиты `main`                                                                                                                                       |

## Устройство сборки

- `@family-wishlist/shared` в dev и тестах читается из `src` по export-условию `@family-wishlist/source`; шаг сборки не нужен.
- Условие задано в четырёх местах: `tsconfig.base.json`, `apps/api/package.json` (скрипт `dev`), `apps/web/vite.config.ts`, `vitest.config.ts`.
- `apps/api` и `packages/shared`: `module: NodeNext`, относительные импорты — с расширением `.js`.
- `apps/web`: `moduleResolution: Bundler`, импорты без расширения.
- Env: один `.env` в корне, шаблон — `.env.example`. `.env.local` переопределяет значения под worktree (ADR-006).
- После `cp .env.example .env` задать `BETTER_AUTH_SECRET` не короче 32 символов: иначе API не стартует.
- API читает `.env` и `.env.local` через `--env-file-if-exists`, web — через `envDir` в `vite.config.ts`.
- TypeScript закреплён на 6.0.x: `typescript-eslint` 8 не поддерживает 7.x.
- `WEB_DIST_DIR` — каталог собранного web для отдачи из API; не задана — статика выключена (dev, тесты). В образе задана.
- Порт API — `API_PORT`, иначе `PORT` (Railway).
- `CLIENT_IP_HEADER=x-real-ip` — адрес клиента для лимитов из `X-Real-IP` (Railway); с `TRUST_PROXY` вместе ЗАПРЕЩЕНА. В production обязательна одна из двух (R-7).
- Sentry без DSN выключен: `SENTRY_DSN` (API), `SENTRY_WEB_DSN` → `VITE_SENTRY_DSN` при сборке образа (web). Локально, в тестах и CI DSN не задаётся.

## Тесты

- Файлы — рядом с кодом: `src/**/*.test.ts`, в web также `*.test.tsx`.
- Проекты Vitest заданы в корневом `vitest.config.ts`: `shared`, `api` и `scripts` — окружение `node`, `web` — `jsdom` + Testing Library.
- API тестируется через `createTestApp(options, overrides)` (`apps/api/src/test/app.ts`) и `app.inject()` без запуска сервера; внутри — `createTestDb()`, `createAuth()`, `buildApp({ db, auth, config })`.
- `overrides.config` — частичный `Config` поверх тестового; прочие поля `overrides` — зависимости `buildApp` (например `reportError`).
- Проект `api` идёт с `fileParallelism: false`: файлы делят одну тестовую БД, `resetDb` делает TRUNCATE.
- Тесты API НЕ ДОЛЖНЫ запускаться двумя агентами одновременно в одном worktree: БД общая.
- Помощники тестов API — `apps/api/src/test/`:

| Файл           | Содержание                                                           |
| -------------- | -------------------------------------------------------------------- |
| `factories.ts` | Семьи, участники, приглашения, желания (`createWish`), cookie сессии |
| `app.ts`       | `createTestApp(options, overrides)`                                  |
| `http.ts`      | Cookie ответа, `expectEnvelope` — проверка конверта ошибки           |
| `isolation.ts` | `expectIsolated`, список `ISOLATION_COVERED_ROUTES` (N-SEC-02)       |
| `routes.ts`    | `recordRoutes`, `listRoutes` — перечень зарегистрированных роутов    |

- Роут с параметром пути ДОЛЖЕН иметь запись в `ISOLATION_COVERED_ROUTES` и вызов `expectIsolated` в названном там файле; иначе падает `apps/api/src/modules/route-coverage.test.ts`.
- `apps/web/src/test/setup.ts`: запрос без заглушки `fetch` отклоняется; тесты web в сеть не ходят.
- e2e: проект `setup` (`e2e/shared-family.setup.ts`) один раз создаёт общую семью прогона; учётные данные и `storageState` admin — в `test-results/.shared-family/`.
- e2e: лимиты E-1 и E-10 — 10 в час на IP (R-7). Сценарий без требования чистой семьи берёт данные из общей семьи: `readSharedFamily()`, `SHARED_ADMIN_STATE`.
- e2e: новые контексты браузера открываются фикстурой `openContext` из `e2e/support/app.ts`; `browser.newContext()` наследует `storageState` файла.
- Тестам API нужен запущенный Postgres (`pnpm db:up`); миграции к тестовой БД применяет `apps/api/src/test/global-setup.ts`.
- Тестовая БД `wishlist_test` (`DATABASE_URL_TEST`) создаётся скриптом `docker/postgres/init/01-test-db.sql`.
- Pre-commit (husky + lint-staged): `eslint --fix` и `prettier --write` по staged-файлам.

## Правила

| #   | Правило                                                                                                                                                | Источник                                              |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| C1  | Перед завершением задачи агент ДОЛЖЕН получить код 0 от `pnpm lint && pnpm typecheck && pnpm test`                                                     | —                                                     |
| C1a | Перед PR агент ДОЛЖЕН получить код 0 от `pnpm format:check && pnpm build && pnpm e2e`                                                                  | `.github/workflows/ci.yml`                            |
| C2  | Агент НЕ ДОЛЖЕН менять стек, хостинг или auth без нового ADR                                                                                           | `docs/adr.md`, преамбула                              |
| C3  | Контракт в `packages/shared` меняет только агент `architect`                                                                                           | ADR-001                                               |
| C4  | Агент НЕ ДОЛЖЕН запускать миграции и тесты против БД чужого worktree                                                                                   | ADR-006                                               |
| C5  | Доменные таблицы ДОЛЖНЫ содержать `family_id`                                                                                                          | ADR-004                                               |
| C6  | Агент НЕ ДОЛЖЕН коммитить `.env` и `.env.*`, кроме `.env.example`                                                                                      | `.gitignore`                                          |
| C7  | Документы, `CLAUDE.md` и PR-описания пишутся по `docs/style-guide.md`                                                                                  | `docs/style-guide.md`                                 |
| C8  | При конфликте документов приоритет: конституция → ADR → NFR → PRD → спека фичи                                                                         | `docs/constitution.md`, «Управление»                  |
| C9  | Термины — из глоссария PRD, без синонимов                                                                                                              | `docs/style-guide.md`, S8                             |
| C10 | Зависимость добавляется вместе с первым кодом, который её использует                                                                                   | —                                                     |
| C11 | Тест НЕ ДОЛЖЕН ослабляться или удаляться ради прохождения                                                                                              | `docs/constitution.md`, III                           |
| C12 | Права проверяются только в модуле `authz`; проверки в обработчиках ЗАПРЕЩЕНЫ                                                                           | `docs/constitution.md`, V                             |
| C13 | Данные о бронях НЕ ДОЛЖНЫ попадать владельцу желания                                                                                                   | `docs/constitution.md`, V                             |
| C14 | Секреты, токены, email НЕ ДОЛЖНЫ попадать в код, логи и тестовые снимки                                                                                | `docs/constitution.md`, V                             |
| C15 | Строки UI — через i18n-ключи; локали `ru` и `en` обновляются вместе                                                                                    | `docs/constitution.md`, VIII                          |
| C16 | Изменение поведения ДОЛЖНО менять спеку в том же PR                                                                                                    | `docs/constitution.md`, I                             |
| C17 | При изменении `docs/constitution.md` агент ДОЛЖЕН в том же коммите обновить копию: `cp docs/constitution.md .specify/memory/constitution.md`           | `docs/constitution.md`, шапка                         |
| C18 | Агент НЕ ДОЛЖЕН править `.specify/memory/constitution.md` напрямую и запускать `/speckit-constitution`                                                 | `docs/constitution.md`, шапка                         |
| C19 | Обработчик ДОЛЖЕН вызвать `assertCan` до поиска ресурса и до валидации параметра пути                                                                  | `specs/001-auth-family/contracts/api.md`, «Уточнения» |
| C20 | Ошибки и аргументы логгера Better Auth НЕ ДОЛЖНЫ попадать в лог как есть: только текст сообщения                                                       | `specs/001-auth-family/research.md`, R-21             |
| C21 | `auth.api.*` вызывается через свойство в момент вызова (`auth.api.x(…)`); сохранять метод в переменную ЗАПРЕЩЕНО: тесты подменяют его через `vi.spyOn` | `docs/process-log.md`, F1                             |
| C22 | Настройки сервиса Railway меняются в интерфейсе; изменение ДОЛЖНО попасть в ADR-002 в том же PR                                                        | `docs/adr.md`, ADR-002                                |
| C23 | Выполненная задача в `tasks.md` отмечается `[x]` в нижнем регистре: Prettier переписывает `[X]`                                                        | `docs/process-log.md`, F1, сбой 2                     |

## Состояние

Фаза 3 «Walking skeleton» завершена: прод на Railway — `https://family-wishlist-production-30258392.up.railway.app`, деплой из `main` после зелёного CI (PR #4, #5; ADR-002, «Последствия: деплой»). Таблицы в схеме: `profile`, `family_invitation`, `wish`, таблицы Better Auth.

- F1 (`specs/001-auth-family`) реализована и смержена (PR #2). Запись о процессе — `docs/process-log.md`.
- Защита `main` включена: merge только через PR с зелёным CI; правило действует и для admin.
- Известные ограничения F1 — `specs/001-auth-family/research.md`, «Известные ограничения F1».
- F2 «Пул желаний» (`specs/002-wish-pool`) реализована и смержена (PR #8). Запись о процессе — `docs/process-log.md`.
- Волна 0 (остаток фазы 2: hooks, skills, `pnpm wt:new`) завершена на ветке `chore/wave-0`; PR не создан. Следующая — волна 1 по `docs/plan.md`, раздел 5.1.
- F4 «Вишлисты» (`specs/003-wishlists`) — в работе, ветка `003-wishlists`: spec и plan готовы.

| Не настроено                                      | Когда                                    |
| ------------------------------------------------- | ---------------------------------------- |
| Лимит входа по одному IP — принятый риск F1 (R-7) | Выход за масштаб `docs/nfr.md`, раздел 1 |
| Бэкапы Postgres (N-BAK-01)                        | Фаза 5                                   |
