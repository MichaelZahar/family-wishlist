---
description: 'Task list for F1 · Auth и семья'
---

# Tasks: F1 · Auth и семья

**Input**: Design documents from `/specs/001-auth-family/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/api.md, quickstart.md

**Tests**: обязательны. Конституция, принцип III: тест пишется первым и сначала падает.

**Organization**: задачи сгруппированы по user stories спеки. Обозначения: `E-n`, `B-n` — роуты из `contracts/api.md`; `R-n` — решения из `research.md`; `I-n` — инварианты из `data-model.md`.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: можно выполнять параллельно (другие файлы, нет зависимости от незавершённых задач)
- **[Story]**: user story спеки (US1…US6)
- Тесты лежат рядом с кодом: `*.test.ts`, `*.test.tsx`; e2e — в `e2e/`

## Правила выполнения

- Перед завершением каждой фазы: `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1).
- Права проверяются только через `apps/api/src/authz/policy.ts` (C12).
- Каждая строка UI — ключ i18n в `ru.json` и `en.json` одновременно (C15).
- Каждый запрос к `profile` и `family_invitation` фильтруется по `family_id` актора (I-5).
- Email, пароли, токены и cookie не попадают в логи и снимки тестов (C14).
- Контракт в `packages/shared` меняется только задачей T004; расхождение с `contracts/api.md` — стоп и вопрос человеку (C3).

## Исполнители

Оркестратор — главная сессия. Задачу выполняет агент-владелец зоны (конституция VII, `.claude/agents`).

| Задачи                                                                                                                                                               | Агент                           |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Контракт, документы: T004, T078, T079                                                                                                                                | `architect`                     |
| Тесты и тестовые помощники: T011, T013, T014, T022, T027–T030, T037–T039, T044–T050, T058, T059, T065, T066, T071, T072, T073, T074, T075, T077, все `e2e/*.spec.ts` | `test-engineer`                 |
| Остальные задачи с путями `apps/api/**`                                                                                                                              | `backend-dev`                   |
| Остальные задачи с путями `apps/web/**`                                                                                                                              | `frontend-dev`                  |
| T080                                                                                                                                                                 | `security-reviewer`, `reviewer` |
| T001, T002, T081, T082                                                                                                                                               | оркестратор                     |

Задача с тестом и реализацией в одном пункте (плагины фазы 2): тест пишет `test-engineer`, реализацию — владелец зоны.

---

## Phase 1: Setup

**Purpose**: зависимости и конфигурация окружения

- [x] T001 Добавить в `apps/api/package.json` зависимости `better-auth` (точная версия `1.7.23`, без `^`), `@better-auth/drizzle-adapter` (`1.7.23`), `@fastify/rate-limit`; в devDependencies — `auth` (CLI Better Auth). Выполнить `pnpm install`
- [x] T002 [P] Добавить в `apps/web/package.json` зависимости `better-auth` (`1.7.23`), `react-router`, `@tanstack/react-query`. Выполнить `pnpm install`
- [x] T003 Создать `apps/api/src/config.ts`: чтение и zod-валидация env — `DATABASE_URL`, `APP_URL`, `BETTER_AUTH_SECRET` (≥ 32 символа), `API_PORT`, `API_HOST`, `TRUST_PROXY` → `trustProxy: boolean | string` (R-7: не задана или `false` — выключено; `true`; список адресов и подсетей через запятую; число — ошибка конфигурации); `APP_URL` нормализуется до origin без завершающего слэша (R-9); при ошибке — исключение с именем переменной без значения. Тест `apps/api/src/config.test.ts`. Передать `APP_URL` и `BETTER_AUTH_SECRET` в тесты через `vitest.config.ts` (как `DATABASE_URL_TEST`) и добавить их в `env` job `check` в `.github/workflows/ci.yml`. Добавить `TRUST_PROXY` с комментарием в `.env.example`

---

## Phase 2: Foundational

**Purpose**: контракт, схема БД, Better Auth, права, общие плагины — основа для всех user stories

**⚠️ CRITICAL**: user stories не начинаются, пока фаза не завершена

### Контракт и схема

- [x] T004 Создать контракт в `packages/shared/src/auth/schemas.ts` и `packages/shared/src/auth/errors.ts` строго по `contracts/api.md`: типы `Language` (`"ru"` \| `"en"`), `Role` (`"admin"` \| `"member"`), `Email` (формат email, ≤ 254 символа), `Password` (10…128 символов), `DisplayName` и `FamilyName` (1…80 символов после обрезки пробелов), `Me`, `Member`, `Invitation`, `InvitationCreated`, `PasswordResetLink`; тела запросов E-1, E-3, E-9, E-10; конверт ошибки `{ error: { code, message, fields? } }`; перечисление 13 кодов ошибок. Экспортировать из `packages/shared/src/index.ts`. Тест `packages/shared/src/auth/schemas.test.ts`: границы длины пароля 9/10/128/129, имя из пробелов отклоняется, `language: "de"` отклоняется, E-3 без полей отклоняется
- [x] T005 Создать `apps/api/src/auth/auth.ts` — фабрика `createAuth({ db, config })` (R-4, R-6, R-8, R-12, R-13): `baseURL = APP_URL`, `basePath: "/api/auth"`, адаптер `drizzleAdapter(db, { provider: "pg" })`, `advanced.database.generateId: "uuid"`, `emailAndPassword: { enabled: true, minPasswordLength: 10, maxPasswordLength: 128, resetPasswordTokenExpiresIn: 86400, revokeSessionsOnPasswordReset: true }`, `session: { expiresIn: 2592000, updateAge: 86400 }` без `cookieCache`, `rateLimit: { enabled: false }`, `verification: { storeIdentifier: "hashed" }`, плагин `organization({ creatorRole: "admin", allowUserToCreateOrganization: false })`; хук `databaseHooks.session.create.before` (R-18): строка `member` по `userId` новой сессии → `activeOrganizationId`; без участия — `null` только на пути `/sign-up/email`, на любом другом — отказ `401 INVALID_EMAIL_OR_PASSWORD`, сессия не создаётся; параметр `logger` необязателен, без него логгер Better Auth отключён (R-21)
- [x] T006 Добавить в `apps/api/src/auth/auth.ts` хук `organizationHooks.afterAddMember`: вставка строки `profile` (`family_id`, `user_id`, `display_name`, `language`) для создателя семьи и для добавленного участника (FR-026); имя и язык передаются через `AsyncLocalStorage` из вызывающего роута
- [x] T007 Сгенерировать схему таблиц Better Auth командой `pnpm --filter @family-wishlist/api auth:generate` (скрипт в `apps/api/package.json`, конфигурация CLI — `apps/api/src/auth/auth.cli.ts`, R-13) и экспортировать её из `apps/api/src/db/schema/index.ts`. Файл `auth.ts` вручную не править
- [x] T008 [P] Создать `apps/api/src/db/schema/profile.ts` по `data-model.md`: `id` uuid PK; `family_id` uuid NOT NULL FK → `organization.id`; `user_id` uuid NULL FK → `user.id`, уникален; `managed_by_profile_id` uuid NULL FK → `profile.id`; `display_name` text NOT NULL; `language` text NULL со значениями `ru` \| `en`; `avatar_url` text NULL; `created_at` timestamptz NOT NULL. CHECK D-06: `(user_id IS NULL) = (managed_by_profile_id IS NOT NULL)`. CHECK: `user_id IS NULL OR language IS NOT NULL`. Экспорт из `apps/api/src/db/schema/index.ts`
- [x] T009 [P] Создать `apps/api/src/db/schema/family-invitation.ts` по `data-model.md`: `id` uuid PK; `family_id` uuid NOT NULL FK → `organization.id`; `token_hash` text NOT NULL, уникален; `created_by_profile_id` uuid NOT NULL FK → `profile.id`; `created_at` timestamptz NOT NULL; `expires_at` timestamptz NOT NULL; `used_at` timestamptz NULL; `used_by_profile_id` uuid NULL FK → `profile.id`; `revoked_at` timestamptz NULL. Индекс `(family_id, created_at)`. Экспорт из `apps/api/src/db/schema/index.ts`
- [x] T010 Сгенерировать миграцию `pnpm db:generate` в `apps/api/drizzle/`, проверить SQL (оба CHECK, уникальные индексы, FK), применить `pnpm db:migrate`
- [x] T011 Тест `apps/api/src/db/schema/profile.test.ts` (D-06, D-11, I-1): БД отклоняет профиль с `user_id` и `managed_by_profile_id` одновременно; профиль без обоих; взрослый профиль без `language`; второй профиль с тем же `user_id`. Корректный взрослый профиль вставляется
- [x] T012 Проверить не подтверждённые на шаге plan пункты `research.md` (бывшая пометка **[NV]**) тестом `apps/api/src/auth/better-auth.contract.test.ts`: (1) серверный `setActiveOrganization` меняет `active_organization_id` сессии; (2) `createOrganization({ body: { userId } })` работает при `allowUserToCreateOrganization: false`; (3) `sendResetPassword` получает `token`, перехват через `AsyncLocalStorage` работает; (4) при `storeIdentifier: "hashed"` строка `verification` находится по `value = user.id`; (5) коды ответа `POST /reset-password` для неверного токена и короткого пароля; (6) `organizationHooks.afterAddMember` вызывается из `createOrganization` и `addMember`. Результаты записаны в `specs/001-auth-family/research.md` строками «Проверено»; расхождение — R-18. Расхождение с планом — стоп и вопрос человеку. Тест вызывает `auth.api.*` и `auth.handler` экземпляра `createAuth()` напрямую, без `buildApp`; окружение (БД, семьи, участники, cookie сессии) готовят фабрики `apps/api/src/test/factories.ts` (T013)
- [x] T013 Создать тестовые фабрики `apps/api/src/test/factories.ts`: `createTestContext()` (`auth`, `db`, `config`, `close`), `resetDb(db)` (TRUNCATE всех таблиц схемы между тестами), `createFamily(ctx, { familyName, admin })`, `addMember(ctx, family, { ... })`, `sessionCookie(ctx, user)`, `cookieHeader(headers)`, `createTwoFamilies(ctx)`. Фабрики создают данные через `auth.api.*` экземпляра из `createAuth()`, не прямыми вставками и без `buildApp`

### Права и общие плагины

- [x] T014 [P] Написать тест `apps/api/src/authz/policy.test.ts` по блоку «Семья» `docs/permissions.md`: по одному случаю на ячейку — `member.list` (member ✅, admin ✅), `invitation.create` (❌, ✅), `invitation.list` (❌, ✅), `invitation.revoke` (❌, ✅), `passwordReset.issue` (❌, ✅). Тест падает
- [x] T015 Реализовать `apps/api/src/authz/policy.ts`: `can(actor, action)` и `assertCan(actor, action)` (бросает `FORBIDDEN`); тип `Actor = { userId, profileId, familyId, role }`. Таблица прав — данные, не ветвления
- [x] T016 [P] Создать `apps/api/src/plugins/errors.ts` + тест `apps/api/src/plugins/errors.test.ts`: класс `AppError(code, message?)` — без сообщения `message` равен коду, статус — из таблицы «Коды ошибок»; обработчик ошибок Fastify → конверт из контракта; ошибки zod → `400 VALIDATION_ERROR` с `fields[]` (`path` через точку, `code` = `issue.code`); ошибка Fastify со `statusCode` 400…499 → `400 VALIDATION_ERROR` с `fields: []`; неизвестная ошибка → `500 INTERNAL_ERROR` без текста исходной ошибки и стека (R-16). Настройка логгера: `redact` для `req.headers.cookie`, `req.headers.authorization`, тела запросов не логируются (N-PRV-03)
- [x] T017 [P] Создать `apps/api/src/plugins/origin-check.ts` + тест `apps/api/src/plugins/origin-check.test.ts` (R-9): для `POST`, `PATCH`, `PUT`, `DELETE` заголовок `Origin` обязан строго равняться `APP_URL`, иначе `403 ORIGIN_NOT_ALLOWED`; `GET`, `HEAD`, `OPTIONS` не проверяются. Тесты: совпадает → проходит; чужой → 403; отсутствует → 403
- [x] T018 [P] Создать `apps/api/src/plugins/rate-limit.ts` + тест `apps/api/src/plugins/rate-limit.test.ts` (R-7): регистрация `@fastify/rate-limit` с `global: false`, `hook: "preHandler"`, хранилище в памяти; ответ `429 RATE_LIMITED` в конверте контракта с заголовком `Retry-After`; помощники `limitByIp(max, window)`, `limitByUser(max, window)`, `limitByIpAndEmail(max, window)` (email из тела в нижнем регистре). Тест адреса клиента: при `trustProxy: true` два разных `X-Forwarded-For` считаются раздельно; без `trustProxy` заголовок игнорируется
- [x] T019 Создать `apps/api/src/auth/session.ts` + тест `apps/api/src/auth/session.test.ts`: `getActor(request, { auth, db })` — сессия через `auth.api.getSession` с `disableRefresh: true` → `Actor` (профиль и роль читаются из `profile` и `member` по `user_id` и активной семье сессии; активную семью выставляют хук входа и роуты E-1, E-10 — R-18); `registerSession(app, { auth, db })` — глобальный хук `onRequest`: заполняет `request.actor`, запрос не отклоняет; второе обращение к `getSession`, без `disableRefresh`, — только при наступившем сроке продления и полученном акторе, его `Set-Cookie` уходит в ответ; сессия без актора не продлевается (R-8); функция `requireActor(request)` → `401 UNAUTHENTICATED` без актора
- [x] T020 Создать `apps/api/src/auth/handler.ts` + тест `apps/api/src/auth/handler.test.ts` (R-5): роут `/api/auth/*` передаёт в `auth.handler` только `POST /sign-in/email`, `POST /sign-out`, `GET /get-session`, `POST /reset-password`; остальные пути → `404 NOT_FOUND`. Тест: `/sign-up/email`, `/request-password-reset`, `/organization/create`, `/organization/invite-member` → 404. Лимит `limitByIpAndEmail(5, "1 minute")` на `/sign-in/email`
- [x] T021 Обновить `apps/api/src/app.ts` и `apps/api/src/server.ts`: `buildApp({ db, auth, config })`, `trustProxy` из `config.trustProxy` в опциях Fastify, регистрация по порядку: `errors`, `origin-check`, глобальный хук `registerSession` (T019), `rate-limit`, роут auth, существующий `health`. `GET /api/health` от сессии не зависит: запрос с cookie при недоступной БД → `503`. Обновить `apps/api/src/app.test.ts` и `apps/api/src/modules/health/routes.test.ts` под новую сигнатуру
- [x] T022 Создать `apps/api/src/test/app.ts`: `createTestApp()` — БД из `createTestDb()`, `createAuth()`, `buildApp({ db, auth, config })`; возвращает `app`, `auth`, `db` и функцию закрытия

### Основа web

- [x] T023 [P] Создать `apps/web/src/api/client.ts` + тест: `apiFetch(path, init)` — JSON, `credentials: "include"`, разбор конверта ошибки в `ApiError(code, fields)`; `apps/web/src/api/auth-client.ts` — `createAuthClient()` из `better-auth/react` (вход, выход, сброс пароля); `apps/web/src/api/query-client.ts` — `QueryClient`
- [x] T024 [P] Добавить ключи `errors.*` из таблицы «Коды ошибок» `contracts/api.md` и `errors.validation.*` в `apps/web/src/i18n/locales/ru.json` и `en.json`; создать `apps/web/src/i18n/error-message.ts` + тест: `ApiError` → ключ i18n, неизвестный код → `errors.generic`
- [x] T025 Создать `apps/web/src/auth/use-me.ts` (запрос `GET /api/me`, `401` → `null`), `apps/web/src/auth/RequireAuth.tsx` и `apps/web/src/auth/RequireGuest.tsx` + тесты: без сессии защищённый маршрут ведёт на `/login`; с сессией `/login` и `/register` ведут на `/`
- [x] T026 Переписать `apps/web/src/App.tsx` и `apps/web/src/main.tsx`: `QueryClientProvider`, `BrowserRouter`, маршруты из `contracts/api.md` («Страницы web») с заглушками страниц, общий каркас `apps/web/src/pages/Layout.tsx` (навигация, от 360 px). Обновить `apps/web/src/App.test.tsx`

**Checkpoint**: миграция применена, проверка Better Auth (T012) записана в `research.md`, `pnpm test` зелёный

---

## Phase 3: User Story 1 - Создание семьи (Priority: P1) 🎯 MVP

**Goal**: человек без аккаунта регистрируется и становится admin новой семьи (FR-001…005, FR-026, FR-030, FR-035)

**Independent Test**: зарегистрироваться на пустой БД; открыта `/`, в списке участников один admin

### Tests for User Story 1

> Сначала тесты, они падают

- [x] T027 [P] [US1] Тест `apps/api/src/modules/registration/routes.test.ts` для E-1: AC-1 (201, `Me` с `role: "admin"`, cookie сессии, в БД `user`, `organization`, `member`, `profile` с `language`); пароль 9 символов → 400 `VALIDATION_ERROR` с `fields[].path = "password"`, ничего не создано; пароль из 10 одинаковых символов → 201; пустое любое поле → 400; существующий email → 409 `EMAIL_TAKEN`, семья не создана (FR-035); email в другом регистре → 409 (FR-005); запрос с действующей сессией → 409 `ALREADY_IN_FAMILY`; сбой `createOrganization` (мок) → аккаунт удалён (I-3); 11-й запрос за час с одного IP → 429 (FR-020); email аккаунта без участия (остаток сбоя отката) → 201, прежний аккаунт удалён
- [x] T028 [P] [US1] Тест `apps/api/src/modules/me/routes.test.ts` для E-2: с сессией → 200 `Me`; без сессии → 401 `UNAUTHENTICATED`; ответ по сессии младше 1 дня не содержит `Set-Cookie` (продление — T038)
- [x] T029 [P] [US1] Тест `apps/api/src/modules/family/routes.test.ts` для E-4: admin и member получают список `{ profileId, displayName, role }` своей семьи; без сессии → 401; в ответе нет email
- [x] T030 [P] [US1] Тест `apps/web/src/pages/RegisterPage.test.tsx`: успешная отправка ведёт на `/`; ошибка `EMAIL_TAKEN` показывает текст из i18n; пароль короче 10 символов показывает ошибку поля без запроса; поля имеют подписи (`label`)

### Implementation for User Story 1

- [x] T031 [US1] Реализовать E-1 в `apps/api/src/modules/registration/routes.ts` и `service.ts` (R-4): отказ при действующей сессии → `signUpEmail` → `createOrganization({ userId, name, slug })` без заголовков сессии (slug — uuid; с заголовками — `403`, R-4) → `setActiveOrganization` с cookie новой сессии → ответ `Me` с cookie сессии; `422 USER_ALREADY_EXISTS…` → `409 EMAIL_TAKEN`; сбой после создания аккаунта → удаление аккаунта и повтор ошибки; лимит `limitByIp(10, "1 hour")`. Зарегистрировать в `apps/api/src/app.ts`; перед `signUpEmail` аккаунт с тем же email без строки `member` удаляется
- [x] T032 [P] [US1] Реализовать E-2 в `apps/api/src/modules/me/routes.ts`: сборка `Me` из актора, `user`, `profile`, `organization`. Зарегистрировать в `apps/api/src/app.ts`
- [x] T033 [P] [US1] Реализовать E-4 в `apps/api/src/modules/family/routes.ts`: `assertCan(actor, "member.list")`, выборка `profile` + `member.role` с фильтром `family_id = actor.familyId`. Зарегистрировать в `apps/api/src/app.ts`
- [x] T034 [US1] Реализовать `apps/web/src/pages/RegisterPage.tsx`: поля email, пароль, имя, название семьи; `language` — текущий язык i18n; валидация схемой E-1 из `@family-wishlist/shared`; ключи `register.*` в `ru.json` и `en.json`
- [x] T035 [US1] Реализовать `apps/web/src/pages/FamilyPage.tsx` + тест `apps/web/src/pages/FamilyPage.test.tsx`: название семьи, список участников с ролью; ключи `family.*` в `ru.json` и `en.json`
- [x] T036 [US1] Добавить e2e `e2e/register.spec.ts`: шаги 1–2 `quickstart.md` (короткий пароль → отказ; регистрация → `/` с одним admin)

**Checkpoint**: AC-1 проходит в API-тестах и e2e

---

## Phase 4: User Story 2 - Вход и выход (Priority: P1)

**Goal**: участник входит по email и паролю, остаётся в системе 30 дней и может выйти (FR-014…019)

**Independent Test**: войти созданным аккаунтом, открыть `/`, выйти — `/` ведёт на `/login`

### Tests for User Story 2

- [x] T037 [P] [US2] Тест `apps/api/src/auth/sign-in.test.ts` для B-1, B-2 через `app.inject` (AC-6, AC-7): верные данные → 200 и cookie `HttpOnly; SameSite=Lax`; `expires_at` сессии = сейчас + 30 дней (±1 мин); после `sign-out` `GET /api/me` → 401; неверный пароль и неизвестный email → одинаковые статус и тело `401 INVALID_EMAIL_OR_PASSWORD`; 6-я попытка за минуту для пары IP + email → 429 `RATE_LIMITED`, тело одинаково для существующего и несуществующего email; другой email с того же IP не блокируется; email в другом регистре входит (FR-005); email с пробелом по краям → `400 INVALID_EMAIL` в формате Better Auth, обрезка — на web (R-20); `POST` B-1 и B-2 без `Origin` или с чужим → `403 ORIGIN_NOT_ALLOWED` в конверте контракта (R-9); аккаунт без участия получает тот же `401 INVALID_EMAIL_OR_PASSWORD`
- [x] T038 [P] [US2] Тест `apps/api/src/auth/session-renewal.test.ts` (FR-015, R-8): сессия с `updated_at` старше 1 дня продлевается при `GET /api/me` — `expires_at` = сейчас + 30 дней (±1 мин), ответ содержит `Set-Cookie` сессии; то же на другом роуте с сессией (E-4); сессия младше 1 дня не продлевается, `Set-Cookie` нет; сессия с истёкшим `expires_at` → 401; `GET /api/health` cookie не продлевает
- [x] T039 [P] [US2] Тест `apps/web/src/pages/LoginPage.test.tsx`: успех ведёт на `/`; `INVALID_EMAIL_OR_PASSWORD` (формат Better Auth, `error.code`) и `RATE_LIMITED` (конверт контракта, `error.error.code`) показывают тексты из i18n; email с пробелами по краям и в верхнем регистре уходит в запрос обрезанным и в нижнем регистре (R-20); пароль не остаётся в поле после ошибки

### Implementation for User Story 2

- [x] T040 [US2] Довести `apps/api/src/auth/handler.ts` и `apps/api/src/plugins/rate-limit.ts` до прохождения тестов входа: перевод `429` роута `/api/auth/sign-in/email` в конверт контракта, cookie без изменений; хук `Origin` действует на `/api/auth/*` (R-9); email в теле B-1 API не обрезает (R-20); после успешной проверки пароля аккаунт без строки `member` получает `401 INVALID_EMAIL_OR_PASSWORD`, сессия не создаётся (R-18)
- [x] T041 [US2] Реализовать `apps/web/src/pages/LoginPage.tsx`: `authClient.signIn.email`, после успеха — сброс кеша `me` и переход на `/`; ссылки на `/register`; ключи `login.*` в `ru.json` и `en.json`
- [x] T042 [US2] Добавить выход в `apps/web/src/pages/Layout.tsx`: кнопка вызывает `authClient.signOut`, очищает кеш запросов, ведёт на `/login`; ключ `nav.signOut` в `ru.json` и `en.json`
- [x] T043 [US2] Добавить e2e `e2e/login.spec.ts`: шаги 8–9 `quickstart.md` (выход → `/` ведёт на `/login`; 6 неверных входов → сообщение о лимите)

**Checkpoint**: AC-6, AC-7 проходят

---

## Phase 5: User Story 6 - Изоляция семей (Priority: P1)

**Goal**: участник одной семьи не получает данных другой (FR-031, D-01, N-SEC-02)

**Independent Test**: две семьи; под admin семьи А `GET /api/family/members` и `GET /api/me` не содержат данных семьи Б

Роуты приглашений и сброса пароля появляются в US3 и US4; их тесты изоляции (AC-9) входят в те фазы и используют помощник из этой.

- [x] T044 [US6] Создать `apps/api/src/test/isolation.ts`: помощник `expectIsolated({ app, actorCookie, request })` — запрос под актором семьи А к ресурсу семьи Б возвращает `404 NOT_FOUND`, а состояние ресурса в БД не меняется
- [x] T045 [US6] Тест `apps/api/src/modules/isolation.test.ts`: E-2 и E-4 под admin семьи А возвращают только семью А; пользователь, чьё участие удалено из БД, получает 401 на E-2
- [x] T046 [US6] Тест `apps/api/src/modules/route-coverage.test.ts`: перечисляет зарегистрированные роуты `/api/*` (кроме `/api/health` и `/api/auth/*`) и падает, если роут с параметром пути отсутствует в списке покрытых тестом изоляции (N-SEC-02)

**Checkpoint**: изоляция E-2, E-4 доказана; новый роут с параметром без теста изоляции ломает сборку

---

## Phase 6: User Story 3 - Приглашение взрослого по ссылке (Priority: P2)

**Goal**: admin выпускает, видит и отзывает приглашения; приглашённый вступает в семью как member (FR-006…013, FR-035…038)

**Independent Test**: admin создаёт приглашение; второй человек регистрируется по ссылке и виден в списке семьи; повторное открытие ссылки даёт отказ

### Tests for User Story 3

- [x] T047 [P] [US3] Тест `apps/api/src/modules/invitations/token.test.ts` (R-2): токен — 32 байта в base64url (43 символа); два вызова дают разные токены; `hashToken` — SHA-256 в hex, детерминирован
- [x] T048 [P] [US3] Тест `apps/api/src/modules/invitations/admin-routes.test.ts` для E-6, E-7, E-8: AC-2 (201, `url` = `<APP_URL>/invite#<token>`, `expiresAt` = `createdAt` + 7 дней, в БД только хеш); список содержит только действующие, новые первыми, без токена и `url` (FR-036, FR-038); отзыв → 204, приглашение исчезает из списка (FR-011); отзыв использованного, отозванного, истёкшего → 409 `INVITATION_NOT_ACTIVE`; несуществующий id → 404; AC-5: member получает 403 `FORBIDDEN` на E-6, E-7, E-8, включая чужой id; без сессии → 401; AC-9: `expectIsolated` для E-8 с приглашением семьи Б; 31-е создание за час → 429
- [x] T049 [P] [US3] Тест `apps/api/src/modules/invitations/public-routes.test.ts` для E-9, E-10: lookup действующего → 200 `{ familyName }`; AC-3 (201, `Me` с `role: "member"`, cookie, профиль в семье приглашения, `used_at` и `used_by_profile_id` заполнены); AC-4: истёкший, использованный, отозванный, несуществующий токен → одинаковый 410 `INVITATION_INVALID`, аккаунт не создан; существующий email → 409 `EMAIL_TAKEN`, приглашение остаётся действующим (FR-035); пароль 9 символов → 400, приглашение действует; с действующей сессией E-9 и E-10 → 409 `ALREADY_IN_FAMILY` (FR-010); два одновременных E-10 с одним токеном → один 201, второй 410; 11-й E-10 за час с IP → 429; 31-й E-9 за час с IP → 429; счётчики E-9 и E-10 раздельные; токен отсутствует в логах запроса
- [x] T050 [P] [US3] Тесты `apps/web/src/pages/InvitationsPage.test.tsx` и `apps/web/src/pages/InvitePage.test.tsx`: создание показывает ссылку и кнопку копирования; список без ссылок; отзыв убирает строку; member не видит пункт меню и получает экран «нет прав»; `/invite#<token>` читает токен из фрагмента; `INVITATION_INVALID` показывает подсказку обратиться к admin; `ALREADY_IN_FAMILY` показывает отказ

### Implementation for User Story 3

- [x] T051 [US3] Реализовать `apps/api/src/modules/invitations/token.ts`: `generateToken()` (`randomBytes(32)`, base64url), `hashToken()` (SHA-256, hex)
- [x] T052 [US3] Реализовать `apps/api/src/modules/invitations/repository.ts`: `create`, `listActive(familyId)`, `revoke(id, familyId)`, `claim(tokenHash)` и `release(id)` — условный `UPDATE … WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > now() RETURNING` (переходы из `data-model.md`); все методы, кроме `claim` и поиска по хешу, принимают `familyId`
- [x] T053 [US3] Реализовать E-6, E-7, E-8 в `apps/api/src/modules/invitations/admin-routes.ts`: `assertCan` до поиска ресурса; `expires_at = created_at + 7 дней`; `url` собирается из `APP_URL`; лимит `limitByUser(30, "1 hour")` на E-7. Зарегистрировать в `apps/api/src/app.ts` и добавить E-8 в список `route-coverage.test.ts`
- [x] T054 [US3] Реализовать E-9, E-10 в `apps/api/src/modules/invitations/public-routes.ts`: отказ при действующей сессии; E-10: валидация тела → `claim` → `signUpEmail` → `addMember({ userId, organizationId, role: "member" })` → `setActiveOrganization` → запись `used_by_profile_id` → `Me`; при `EMAIL_TAKEN` и любом сбое после `claim` — `release` и удаление созданного аккаунта; лимит `limitByIp(10, "1 hour")` на E-10 и `limitByIp(30, "1 hour")` на E-9, счётчики раздельные. Зарегистрировать в `apps/api/src/app.ts`
- [x] T055 [US3] Реализовать `apps/web/src/pages/InvitationsPage.tsx`: создание, показ ссылки один раз, копирование, список, отзыв с подтверждением; пункт меню только для admin; ключи `invitations.*` в `ru.json` и `en.json`
- [x] T056 [US3] Реализовать `apps/web/src/pages/InvitePage.tsx`: токен из `location.hash`, `POST /api/invitations/lookup`, форма email, пароль, имя; `language` — текущий язык; после успеха — `/`; ключи `invite.*` в `ru.json` и `en.json`
- [x] T057 [US3] Добавить e2e `e2e/invitations.spec.ts`: шаги 3–7 `quickstart.md` в двух контекстах браузера; создание приглашения и отзыв приглашения — каждое за ≤ 3 клика с `/` (SC-003, SC-011)

**Checkpoint**: AC-2…AC-5 и AC-9 для приглашений проходят

---

## Phase 7: User Story 4 - Сброс пароля через admin (Priority: P3)

**Goal**: admin выпускает ссылку сброса; участник задаёт новый пароль, прежние сессии завершаются (FR-021…025)

**Independent Test**: admin выпускает ссылку для участника с активной сессией; после смены пароля старая сессия и старый пароль не работают

### Tests for User Story 4

- [x] T058 [P] [US4] Тест `apps/api/src/modules/family/password-reset.test.ts` для E-5 и B-4: AC-8 (201, `url` = `<APP_URL>/reset-password#<token>`, `expiresAt` = сейчас + 24 ч; новый пароль входит, старый — нет; повторное использование токена → 400); все прежние сессии участника удалены (FR-022); новая ссылка делает прежнюю недействительной (FR-024); токен старше 24 ч → 400, пароль не изменён (FR-025); новый пароль 9 символов → 400, токен действует; member → 403 `FORBIDDEN` (FR-023); admin для самого себя → 201; несуществующий и детский `profileId` → 404; AC-9: `expectIsolated` с `profileId` семьи Б, ссылка не выпущена; 31-й выпуск за час → 429; токен отсутствует в логах
- [x] T059 [P] [US4] Тесты `apps/web/src/pages/ResetPasswordPage.test.tsx` и дополнение `apps/web/src/pages/FamilyPage.test.tsx`: admin видит действие «ссылка сброса» у каждого участника, member — нет; ссылка показывается один раз с кнопкой копирования; `/reset-password#<token>` читает токен из фрагмента; успех: сообщение и ссылка на `/login`; `INVALID_TOKEN` показывает подсказку обратиться к admin

### Implementation for User Story 4

- [x] T060 [US4] Добавить в `apps/api/src/auth/auth.ts` колбэк `emailAndPassword.sendResetPassword`, который кладёт `token` в `AsyncLocalStorage` и ничего не отправляет; экспортировать `captureResetToken(fn)`
- [x] T061 [US4] Реализовать E-5 в `apps/api/src/modules/family/password-reset.ts` (R-6): `assertCan(actor, "passwordReset.issue")` → поиск профиля с `family_id = actor.familyId` и `user_id IS NOT NULL` (иначе 404) → удаление строк `verification` с `value = user.id` → `requestPasswordReset` внутри `captureResetToken` → `PasswordResetLink`; лимит `limitByUser(30, "1 hour")`. Зарегистрировать в `apps/api/src/app.ts` и добавить в список `route-coverage.test.ts`
- [x] T062 [US4] Добавить в `apps/web/src/pages/FamilyPage.tsx` действие «ссылка сброса» для admin: вызов E-5, показ ссылки и срока, копирование; ключи `family.reset.*` в `ru.json` и `en.json`
- [x] T063 [US4] Реализовать `apps/web/src/pages/ResetPasswordPage.tsx`: токен из `location.hash`, поле нового пароля с проверкой длины, `authClient.resetPassword`; ключи `resetPassword.*` в `ru.json` и `en.json`
- [x] T064 [US4] Добавить e2e `e2e/password-reset.spec.ts`: шаги 10–11 `quickstart.md`

**Checkpoint**: AC-8 проходит

---

## Phase 8: User Story 5 - Профиль: имя и язык (Priority: P3)

**Goal**: пользователь меняет отображаемое имя и язык; язык действует на любом устройстве после входа (FR-027…029)

**Independent Test**: сменить язык на `en`, выйти, войти в новом контексте браузера — интерфейс на английском

### Tests for User Story 5

- [x] T065 [P] [US5] Тест `apps/api/src/modules/me/update.test.ts` для E-3: смена `displayName` обновляет `profile.display_name` и `user.name` (R-11) и видна в E-4 другому участнику; смена `language` на `en` сохраняется и возвращается в `Me` после нового входа (AC-10); пустое имя и имя из пробелов → 400; `language: "de"` → 400; тело без полей → 400; без сессии → 401; чужой `Origin` → 403
- [x] T066 [P] [US5] Тесты `apps/web/src/pages/SettingsPage.test.tsx` и `apps/web/src/auth/language-sync.test.tsx`: сохранение имени; выбор языка сразу меняет интерфейс; после загрузки `Me` язык i18n равен `profile.language`; без сессии язык — из браузера, иначе `en` (FR-029)

### Implementation for User Story 5

- [x] T067 [US5] Реализовать E-3 в `apps/api/src/modules/me/routes.ts`: обновление `profile` и `user.name` в одной транзакции Drizzle с фильтром по `actor.profileId`; ответ `Me`
- [x] T068 [US5] Реализовать `apps/web/src/auth/language-sync.ts`: при появлении `Me` вызывает `i18n.changeLanguage(profile.language)`; подключить в `apps/web/src/pages/Layout.tsx`
- [x] T069 [US5] Реализовать `apps/web/src/pages/SettingsPage.tsx`: поле имени, выбор языка `ru`/`en`, сохранение через E-3 с обновлением кеша `me`; ключи `settings.*` в `ru.json` и `en.json`
- [x] T070 [US5] Добавить e2e `e2e/settings.spec.ts`: шаг 12 `quickstart.md` (язык `en` сохраняется после выхода и входа в новом контексте)

**Checkpoint**: AC-10 проходит; все user stories работают

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: проверки, затрагивающие несколько user stories

- [x] T071 [P] Тест `apps/api/src/logging.test.ts` (N-PRV-03, FR-032): прогнать E-1, B-1, E-7, E-10, E-5, B-4 с перехватом вывода логгера; в логах нет email, паролей, значений cookie, токенов приглашения и сброса
- [x] T072 [P] Добавить e2e `e2e/mobile.spec.ts`: страницы `/register`, `/login`, `/invite`, `/reset-password`, `/`, `/invitations`, `/settings` при ширине 360 px без горизонтальной прокрутки (N-UX-01, SC-009)
- [x] T073 [P] Добавить `@axe-core/playwright` в devDependencies корня и e2e `e2e/a11y.spec.ts`: страницы `/register`, `/login`, `/invite` (с действующим и недействительным токеном), `/reset-password` и страницы с сессией `/`, `/invitations`, `/settings` без нарушений WCAG 2.1 AA уровней serious и critical (N-UX-02)
- [x] T074 [P] Тест `apps/api/src/performance.test.ts` (SC-010, N-PERF-01): 50 одновременных `POST /api/auth/sign-in/email` для 50 разных аккаунтов через `app.inject` — p95 ≤ 1 с; то же для E-1 и E-10 по 20 запросов. Тест исключён из `pnpm test` и запускается командой `RUN_PERF=1 pnpm vitest run --project api performance`; порог — исключение N-PERF-01 (`docs/nfr.md`); результат записать в `docs/process-log.md`
- [x] T075 [P] Тест `apps/web/src/i18n/index.test.ts` (уже есть проверка совпадения ключей) дополнить: ни одно значение в `ru.json` и `en.json` не пустое; в `apps/web/src/pages/` нет строковых литералов с кириллицей вне тестов (N-UX-04)
- [x] T076 Проверить размер первой загрузки: `pnpm build`, суммарный gzip JS из `apps/web/dist/assets` ≤ 250 КБ (N-PERF-03); при превышении — ленивые маршруты в `apps/web/src/App.tsx`
- [x] T077 [P] Добавить e2e `e2e/existing-email.spec.ts`: шаг 13 `quickstart.md` (регистрация с занятым email → явный отказ)
- [x] T078 Обновить `CLAUDE.md`: структура (`auth`, `authz`, `modules`, `plugins`, `pages`), команда генерации схемы Better Auth, состояние; обновить `scripts/db-seed.ts` — семья с admin и member для локальной разработки
- [x] T079 Создать `docs/process-log.md` с записью F1: методология, конфигурация агентов, время, итерации, ручные правки, находки ревью, выводы (конституция, DoD)
- [x] T080 Ревью: агент `security-reviewer`, затем агент `reviewer` по диффу `main...HEAD`. Блокеры и находки уровня «высоко» и выше исправляет владелец зоны; остальные записываются в `docs/process-log.md`. Повторное ревью после исправлений
- [x] T081 Запустить `/verify-spec specs/001-auth-family`: гейт пройден — нет ни одного ❌; иначе вернуть находки владельцам зон и повторить
- [x] T082 Финальная проверка: `pnpm lint && pnpm typecheck && pnpm test && pnpm format:check && pnpm build && pnpm e2e` — код 0; ручной проход `specs/001-auth-family/quickstart.md`; отметить в `specs/001-auth-family/spec.md` статус `Implemented`
- [x] T083 Общие лимиты входа по адресу и по email (FR-039, фаза 5): тесты `apps/api/src/auth/sign-in.test.ts`, `apps/api/src/plugins/rate-limit.test.ts`; `createSignInLimiter` в `apps/api/src/plugins/rate-limit.ts`, вызов — `apps/api/src/auth/handler.ts`
- [x] T084 Финальные проверки: лимит B-4 (FR-040) — `apps/api/src/auth/handler.ts`, тест `apps/api/src/modules/family/password-reset.test.ts`; U-1 — `apps/web/src/pages/InvitationsPage.tsx`; U-3 (FR-035) — `RegisterPage.tsx`, `InvitePage.tsx`; тесты рядом

---

## Dependencies & Execution Order

### Phase Dependencies

| Фаза                  | Зависит от | Блокирует          |
| --------------------- | ---------- | ------------------ |
| 1. Setup              | —          | 2                  |
| 2. Foundational       | 1          | 3–8                |
| 3. US1 Создание семьи | 2          | 4–8                |
| 4. US2 Вход и выход   | 3          | 6–8 (e2e)          |
| 5. US6 Изоляция       | 3          | тесты AC-9 в 6 и 7 |
| 6. US3 Приглашения    | 3, 5       | —                  |
| 7. US4 Сброс пароля   | 3, 5       | —                  |
| 8. US5 Имя и язык     | 3          | —                  |
| 9. Polish             | 3–8        | —                  |

### User Story Dependencies

- **US1** — единственная история без зависимости от других: создаёт аккаунт, семью, сессию.
- **US2, US5, US6** зависят только от US1.
- **US3, US4** зависят от US1 и помощника изоляции из US6; друг от друга не зависят.
- e2e-сценарии US3–US5 используют вход из US2.

### Within Each User Story

1. Тесты пишутся и падают.
2. Репозиторий и сервис → роуты → регистрация в `app.ts`.
3. Страницы web и ключи i18n.
4. e2e.

### Parallel Opportunities

- Фаза 2: T008 и T009 (разные файлы схемы); T014, T016, T017, T018 (тест прав и плагины); T023, T024 (web). Web-задачи фазы 2 не зависят от задач API и идут параллельно с ними.
- Внутри каждой истории тесты с [P] пишутся одновременно.
- После фазы 5 истории US3, US4, US5 идут параллельно: общие файлы — только `apps/api/src/app.ts`, `apps/api/src/auth/auth.ts`, `ru.json`, `en.json`, `FamilyPage.tsx`, `Layout.tsx`.

## Parallel Example: User Story 3

```text
Task: "Тест apps/api/src/modules/invitations/token.test.ts"
Task: "Тест apps/api/src/modules/invitations/admin-routes.test.ts"
Task: "Тест apps/api/src/modules/invitations/public-routes.test.ts"
Task: "Тесты apps/web/src/pages/InvitationsPage.test.tsx и InvitePage.test.tsx"
```

## Implementation Strategy

### MVP First

1. Фазы 1–2: основа. Задача T012 — точка остановки: расхождение Better Auth с планом возвращает работу на `/speckit-plan`.
2. Фаза 3 (US1) + фаза 4 (US2): регистрация, вход, выход — минимальный проверяемый результат.
3. Остановка и проверка: AC-1, AC-6, AC-7.

### Incremental Delivery

| Шаг | Истории   | Проверяется                              |
| --- | --------- | ---------------------------------------- |
| 1   | US1 + US2 | AC-1, AC-6, AC-7                         |
| 2   | US6       | Изоляция E-2, E-4                        |
| 3   | US3       | AC-2…AC-5, AC-9                          |
| 4   | US4       | AC-8, AC-9                               |
| 5   | US5       | AC-10                                    |
| 6   | Polish    | N-PRV-03, N-UX-01, N-PERF-03, quickstart |

Исполнение — субагенты под оркестратором (бриф, Q-22). Внутри истории: `test-engineer` → `backend-dev` и `frontend-dev` параллельно → e2e. Истории US3, US4, US5 после шага 2 можно вести параллельно; общие файлы перечислены в «Parallel Opportunities».

## Покрытие требований

| Требования                               | Задачи                      |
| ---------------------------------------- | --------------------------- |
| FR-001…005, FR-026, FR-035 (регистрация) | US1                         |
| FR-014…019                               | US2                         |
| FR-006…013, FR-020, FR-035…038           | US3                         |
| FR-039                                   | T083                        |
| FR-040                                   | T084                        |
| FR-021…025                               | US4                         |
| FR-027…029                               | US5                         |
| FR-030                                   | US1                         |
| FR-031                                   | US6, тесты AC-9 в US3 и US4 |
| FR-032                                   | T016, Polish                |
| FR-033                                   | T017                        |
| FR-034                                   | каждая страница, T075       |
| `permissions.md`, «Семья»                | T014, T015                  |
| SC-003, SC-011                           | T057                        |
| SC-010                                   | T074                        |
| N-UX-02                                  | T073                        |
| D-06, D-11, I-1                          | T011                        |
| Гейты конституции 2 и 3                  | T081, T080                  |
