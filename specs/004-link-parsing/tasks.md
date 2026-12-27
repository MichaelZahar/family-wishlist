---
description: 'Task list for F3 · Разбор ссылок'
---

# Tasks: F3 · Разбор ссылок

**Input**: Design documents from `/specs/004-link-parsing/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/api.md, quickstart.md

**Tests**: обязательны. Конституция, принцип III: тест пишется первым и сначала падает.

**Organization**: задачи сгруппированы по user stories спеки. Обозначения: `W-n` — роуты из `contracts/api.md`; `R-n` — решения из `research.md`; `I-n` — инварианты из `data-model.md`; `AC-n` — acceptance criteria брифа `docs/briefs/F3-link-parsing.md`; `H-1`, `M-n`, `L-n` — находки ревью безопасности плана (`plan.md`, «Правки по ревью безопасности плана»).

## Format: `[ID] [P?] [Story] Description`

- **[P]**: можно выполнять параллельно (другие файлы, нет зависимости от незавершённых задач)
- **[Story]**: user story спеки (US1…US5)
- Тесты лежат рядом с кодом: `*.test.ts`, `*.test.tsx`; e2e — в `e2e/`
- Выполненная задача отмечается `[x]` в нижнем регистре (C23)

## Правила выполнения

- Перед завершением каждой фазы: `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1).
- Тест раньше реализации (конституция III): в задаче теста ошибка `tsc` или импорта от ещё не созданного модуля, экспорта, типа или ещё не установленного пакета считается падением теста. `test-engineer` завершает задачу теста, когда `pnpm lint` и `pnpm typecheck` дают ошибки только от ещё не созданных модулей и экспортов, а `pnpm test` — падения только новых тестов задачи. Код 0 по C1 — в задаче реализации (решение человека 2026-12-05, F2).
- Реализация уже есть — падение теста до реализации подтверждается временной поломкой продукта; результат — в отчёте `test-engineer` (конституция III, P-8).
- Права проверяются только через `apps/api/src/authz/policy.ts` (C12). Обработчик W-6: `requireActor` → `assertCan(actor, 'wishPool.edit')` → разбор. До `assertCan` нет DNS-запросов, исходящих запросов и чтения БД (C19; `research.md`, R-2).
- Внешние страницы загружает только `apps/api/src/outbound/safe-fetch.ts` (конституция V). Сетевые модули и глобалы вне `apps/api/src/outbound/` запрещены статическим тестом и ESLint (R-23, L-1). `apps/api/src/modules/wishes/no-outbound.test.ts` F2 не меняется (I-7).
- Тесты не ходят в интернет: страницы отдаёт локальный сервер на `127.0.0.1`; обход loopback в тестах API — `createTestApp(…, { config: { linkParseAllowLoopback: true } })`, DNS — зависимость `resolveHost` в `buildApp` (R-12, R-23).
- Ошибки в журнал — только `{ type: error.name, code: error.code }`; исходный объект ошибки в логгер не передаётся (C20, M-4). До US5 разбор не пишет в журнал ничего, кроме журнала запросов Fastify.
- Ответы сериализуются схемами контракта: W-6 — `linkParseResultSchema`, W-1…W-4 — схемы F2 с полями F3. Полей брони нет (C13, FR-041, I-8).
- Каждая строка UI — ключ i18n в `ru.json` и `en.json` одновременно (C15, FR-042); совпадение наборов ключей проверяет `apps/web/src/i18n/index.test.ts`.
- `<img>` картинки желания — с `referrerpolicy="no-referrer"`; `dangerouslySetInnerHTML` в фиче нет (C24, R-15, R-22).
- Email, пароли, токены, cookie и полный адрес ссылки не попадают в логи и снимки тестов (C14, FR-044).
- e2e: лимиты E-1 и E-10 — 10 в час на IP (R-7 F1). Итог прогона после F3 — 7 × E-1, 8 × E-10 (`quickstart.md`, «Правила e2e F3»). Лимит W-6 — 30 / мин на пользователя; в CI упавший тест повторяется (`retries: 1`, `playwright.config.ts`). Сценарии разбора идут под двумя участниками общей семьи (T050): участник 1 — US1, US3, US4, участник 2 — US2; каждый делает ≤ 15 запросов W-6 за прогон, с повтором — ≤ 30. Каждый блок e2e указывает в комментарии «Расход лимитов» E-1, E-10 и W-6. Выход из общей сессии admin (`SHARED_ADMIN_STATE`) ЗАПРЕЩЁН.
- Контракт в `packages/shared` меняют только задачи T004–T007; расхождение с `contracts/api.md` — стоп и вопрос человеку (C3, конституция IV).
- Тесты API в одном worktree запускает один агент (`CLAUDE.md`, «Тесты»).

## Исполнители

Оркестратор — главная сессия. Задачу выполняет агент-владелец зоны (конституция VII, `.claude/agents`).

| Задачи                                                                                                                                                                                        | Агент                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Контракт и его тесты, документы: T004–T007, T077, T081; отметка статуса `Implemented` в T080                                                                                                  | `architect`                     |
| Тесты и тестовые помощники: T002, T008, T011, T012, T014, T016, T018–T023, T029–T040, T050–T052, T055–T057, T061, T063, T065, T067, T068, T072–T075, T083, T085, T087, T089, T092, T095, T097 | `test-engineer`                 |
| T003 (зависимости в `apps/api/package.json`); остальные задачи с путями `apps/api/**`, `eslint.config.js`, `.env.example`, миграция                                                           | `backend-dev`                   |
| Остальные задачи с путями `apps/web/**`                                                                                                                                                       | `frontend-dev`                  |
| T028, T053, T062, T066, T071, T086, T094, T098                                                                                                                                                | `reviewer`                      |
| T054                                                                                                                                                                                          | `security-reviewer`             |
| T078, T091; T098 — при изменении CSP или `Referer`                                                                                                                                            | `security-reviewer`, `reviewer` |
| T001, T076, T079, T080 (кроме отметки статуса), T099, T082                                                                                                                                    | оркестратор                     |

W-6 — без параметра пути: запись в `ISOLATION_COVERED_ROUTES` (`apps/api/src/test/isolation.ts`) не нужна; `apps/api/src/modules/route-coverage.test.ts` проверяет только роуты с параметром и проходит без изменений (`research.md`, R-2; `contracts/api.md`, «Уточнения»). W-1…W-5 — записи F2 без изменений.

---

## Phase 1: Setup

**Purpose**: исходное состояние ветки

- [x] T001 Проверить исходное состояние ветки `004-link-parsing`: `.env.local` worktree указывает на свою БД и порты (ADR-006, C4); `pnpm install`, `pnpm db:up`, `pnpm db:migrate`; `pnpm lint && pnpm typecheck && pnpm test` — код 0 до первых изменений. `git fetch` и проверка `apps/api/drizzle/` в `origin/main`: если F4 (ветка `003-wishlists`) уже смержена с миграцией `0002_*`, F3 генерирует следующий номер в T010. Красный прогон — стоп и разбор до T002

---

## Phase 2: Foundational

**Purpose**: контрактный тест библиотек и платформы, контракт F3, столбцы `wish`, W-2 и W-4 с новыми полями, переменная `LINK_PARSE_ALLOW_LOOPBACK`, основа web — для всех user stories

**⚠️ CRITICAL**: user stories не начинаются, пока фаза не завершена

### Контрактный тест библиотек и платформы

- [x] T002 Контрактный тест новых библиотек и поведения платформы (конституция III, P-1; `research.md`, R-23) — до установки зависимостей. `test-engineer` пишет `apps/api/src/modules/link-parse/contract.test.ts`: (1) `htmlparser2` — сущности в `content` декодируются; текст `<script>` приходит сырым текстом и не выполняется; имена тегов и атрибутов — в нижнем регистре; тег и сущность, разорванные между вызовами `write`, разбираются как целые; незакрытые теги не ломают разбор; `decodeEntities: false` оставляет `&amp;lt;` как есть (второй проход R-15, L-5); (2) `html-encoding-sniffer` — BOM важнее `Content-Type`, `Content-Type` важнее `<meta>`; `<meta charset>` в первых 1024 байтах находится; `defaultEncoding: 'UTF-8'` без объявления; имя `windows-1251` принимает `TextDecoder` Node и декодирует кириллицу; (3) Node — `net.BlockList` с блоком `127.0.0.0/8`: `check('::ffff:7f00:1', 'ipv6')` → `true`, `check('64:ff9b::7f00:1', 'ipv6')` → `false` (R-7); `new URL()` приводит `0x7f.1`, `2130706433`, `127.1` к `127.0.0.1`, `[::ffff:127.0.0.1]` — к `[::ffff:7f00:1]`, зону `%25eth0` отклоняет (R-6); `http.request` вызывает `lookup` с `{ all: true }` и не вызывает его для адреса IP в ссылке (R-8); собственный агент без `keepAlive` не идёт через `HTTP_PROXY` при `NODE_USE_ENV_PROXY=1` — проверка в дочернем процессе (R-8); поток `zlib` прерывается на пределе байт; `url.domainToUnicode('xn--80aswg.xn--p1ai')` → `сайт.рф` (R-16); (4) H-1 — `dns.promises.Resolver` с серверами на локальном `dgram`-сервере `127.0.0.1`, который не отвечает: `resolver.cancel()` прерывает висящий запрос; пока висят несколько запросов, `crypto.scrypt` завершается без ожидания DNS; (5) M-1 — `Sentry.init` с фиктивным DSN, транспортом без сети и опциями R-20 (`tracePropagationTargets: []`, `httpIntegration({ breadcrumbs: false, ignoreOutgoingRequests: () => true })`): тестовый сервер страниц не получает `sentry-trace`, `baggage`, `traceparent`; breadcrumb исходящего запроса нет. Часть (5) — в отдельном файле `apps/api/src/observability/sentry-outbound.contract.test.ts`: глобальный `Sentry.init` не влияет на другие тесты. Страницы и DNS-сервер — внутри тестов, без интернета. Тест падает: `htmlparser2` и `html-encoding-sniffer` не установлены, импорт и `tsc` дают ошибку — падение по «Правилам выполнения»; части (3)–(5) без новых пакетов проходят и фиксируют поведение платформы
- [x] T003 Добавить в `apps/api/package.json` зависимости `htmlparser2` `12.0.0` и `html-encoding-sniffer` `7.0.0` (версии — `research.md`, «Новые зависимости»; C10: вместе с первым кодом, который их использует — тестом T002), выполнить `pnpm install`. Тест T002 зелёный. Расхождение поведения с `research.md` — стоп, вопрос человеку, возврат на plan (конституция III)

### Контракт

- [x] T004 [P] Дополнить тест `packages/shared/src/wishes/schemas.test.ts` по `contracts/api.md`, «Типы» (R-6, R-16…R-18, FR-011…FR-015, FR-023, FR-025): `WISH_STORE_MAX_LENGTH === 100`; `wishStoreSchema` — «Строка; обрезка пробелов по краям; 1…100 (R-16); без управляющих символов ASCII, иначе `invalid_format`»: 100 символов после обрезки принимается, 101 → `too_big`, `\t` и U+0000 внутри → `invalid_format`; `wishImageUrlSchema` — «Строка ≤ 2048; без пробелов по краям и управляющих символов ASCII; разбирается `new URL()`; схема `https:`; без имени пользователя и пароля; порт пуст; хост — по `URL.hostname` после приведения WHATWG: правила имени `research.md`, R-6, целиком (без завершающей точки, есть точка, не `localhost`, не `*.localhost`, `*.local`, `*.internal`) и не адрес IPv4/IPv6. Нарушение — `invalid_format`, длина — `too_big`; значение не меняется (R-17)»: 2048 / 2049 (`too_big`); `http:`, `https://u:p@img.test/a`, `https://img.test:8443/a`, `https://10.0.0.1/a`, `https://[2001:db8::1]/a`, `https://0x7f000001/a`, `https://2130706433/a` (M-3), `https://localhost./a`, `https://router.local./a`, `https://foo.localhost/a`, `https://router.local/a`, `https://api.internal/a`, `https://intranet/a` → `invalid_format`; `HTTPS://Img.test/A.png` принимается и не меняется посимвольно; `isAllowedHostName` и `isAllowedImageUrl` дают те же решения без zod; `parseStatusSchema` — `PARSE_STATUSES` ровно `not_parsed`, `success`, `partial`, `failed`; `wishInputSchema` — `imageUrl`, `store`: `""`, `null`, нет поля → `null`; `parseStatus`: `null`, нет поля → `not_parsed`, `""` и `"ok"` → `invalid_value`; четыре правила согласованности R-18 — ошибка `custom` на поле с лишним значением; каждый пример W-2 таблицы «Примеры ошибок валидации» контракта даёт ровно указанные `fields`; `wishSchema` — ключи ровно `id`, `title`, `description`, `url`, `price`, `currency`, `imageUrl`, `store`, `parseStatus`, `createdAt`; `.encode` объекта с лишними полями (`familyId`, `ownerProfileId`, `deletedAt`, поле брони) их отбрасывает (C13, I-8). Существующие проверки набора полей `Wish` F2 обновляются в этой задаче (`contracts/api.md`, «Схемы `packages/shared`»). Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T005 [P] Написать тест `packages/shared/src/wishes/link-parse.test.ts` по `contracts/api.md` (R-1, R-4, FR-022…FR-025, FR-027): `linkParseRequestSchema` — `{ "url": "" }` → `[{ path: "url", code: "too_small" }]`; `{ "url": "ftp://example.test" }` → `invalid_format`; нет поля и не строка → `invalid_type`; 2049 символов → `too_big`; `https://user:pass@shop.test/` и `https://shop.test:8080/` проходят (сбой — дело разбора, не схемы); поля вне схемы игнорируются; `linkParseResultSchema` — `z.discriminatedUnion('status', …)` без `.transform()`; `{ status: "failed" }` — `.encode` с лишними полями даёт ровно `{ "status": "failed" }`; `LinkParseFound` — ключи ровно `status`, `title`, `price`, `currency`, `imageUrl`, `store`; `status` только `success` или `partial`; правило исхода (`contracts/api.md`, «Уточнения»; R-4) — `superRefine`, ошибка `custom` на `status`: `success` без `title` или без `imageUrl`, `partial` с `title` и `imageUrl` вместе, `partial` без всех трёх: `title`, пары `price` + `currency`, `imageUrl` → отказ; `title` ≤ 200 или `null`; `price` и `currency` оба заданы или оба `null`; `price` — формат `WishPrice` F2 без нормализации (`"1999"`, `"1999.9"`); `imageUrl` — `WishImageUrl` или `null`; `store` — `WishStore`, обязателен; полей брони нет (FR-041). Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T006 Дополнить `packages/shared/src/wishes/schemas.ts` строго по `contracts/api.md`, «Схемы `packages/shared`»: `PARSE_STATUSES`, `parseStatusSchema`, `ParseStatus`, `WISH_STORE_MAX_LENGTH = 100`, `wishImageUrlSchema`, `wishStoreSchema`, `isAllowedHostName`, `isAllowedImageUrl` — без модулей Node (`node:net.isIP` нельзя: функции вызывает web), адрес IP распознаётся по `URL.hostname`; `wishInputSchema` — поля `imageUrl?`, `store?`, `parseStatus?` и `superRefine` по четырём правилам R-18; `wishSchema` с `imageUrl`, `store`, `parseStatus` без `.transform()` (F2 R-13). Реэкспорт из `packages/shared/src/index.ts`. Тест T004 зелёный
- [x] T007 Создать `packages/shared/src/wishes/link-parse.ts`: `linkParseRequestSchema`, `LinkParseRequest`, `linkParseResultSchema`, `LinkParseResult`, `ParseOutcome` по `contracts/api.md`; правило исхода — `superRefine` варианта `LinkParseFound`, без `.transform()` (R-4); реэкспорт из `packages/shared/src/index.ts`. `pnpm vitest run --project shared` — код 0

### Таблица `wish`

- [x] T008 Дополнить тест `apps/api/src/db/schema/wish.test.ts` по `data-model.md`, «`wish`: новые столбцы» (R-5, R-16, R-17, N-BAK-03): строка без новых столбцов получает `image_url = NULL`, `store = NULL`, `parse_status = 'not_parsed'` (FR-020); `parse_status = NULL` отклоняется (`text, NOT NULL`); БД отклоняет нарушения `wish_image_url_check` — «`image_url IS NULL OR (char_length(image_url) <= 2048 AND image_url ~* '^https://')`»: 2049 символов, `http://img.test/a`; принимает `HTTPS://img.test/a` (`~*`); `wish_store_check` — «`store IS NULL OR (char_length(store) BETWEEN 1 AND 100 AND store = btrim(store))`»: `''`, `' a'`, 101 символ; `wish_parse_status_check` — «`parse_status IN ('not_parsed', 'success', 'partial', 'failed')`»: `'ok'`; правила между столбцами БД не проверяет: строка с `url = NULL` и `store = 'Shop'` вставляется (`data-model.md`, «Ограничения БД»). Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T009 Добавить в `apps/api/src/db/schema/wish.ts` по `data-model.md` столбцы `image_url` — text, NULL; `store` — text, NULL; `parse_status` — text, NOT NULL, `DEFAULT 'not_parsed'`; ограничения `wish_image_url_check`, `wish_store_check`, `wish_parse_status_check` с условиями из таблицы «Ограничения БД» дословно. Индексы не меняются, `wish_pool_idx` F2 остаётся
- [x] T010 Сгенерировать миграцию `pnpm db:generate` в worktree → `apps/api/drizzle/0002_*.sql`; проверить SQL: только три `ALTER TABLE wish ADD COLUMN` (`image_url text`, `store text`, `parse_status text DEFAULT 'not_parsed' NOT NULL`) и три `ADD CONSTRAINT`; новых таблиц, `DROP`, `ALTER COLUMN` и изменений столбцов F2 нет (expand, N-BAK-03). Применить `pnpm db:migrate` к БД своего worktree (C4). Тест T008 зелёный. Конфликт номера с F4 (ветка `003-wishlists`, тоже `0002_*`): rebase на `main`, удалить свою миграцию и её запись в `apps/api/drizzle/meta/`, сгенерировать заново `pnpm db:generate` (`docs/plan.md`, 5.2); миграцию вручную не править (`.claude/hooks/guard-files.mjs`)

### W-2, W-4 и ответ `Wish` с полями F3

- [x] T011 Дополнить фабрику `createWish` в `apps/api/src/test/factories.ts` переопределяемыми `imageUrl`, `store`, `parseStatus`; без переопределений — `null`, `null`, значение по умолчанию столбца. Тест фабрики — `apps/api/src/test/factories.test.ts`. Тест и реализация помощника в одной задаче — допустимое исключение: помощник не код продукта
- [x] T012 [P] Дополнить тесты W-1…W-4 `apps/api/src/modules/wishes/create.test.ts`, `update.test.ts`, `get.test.ts`, `pool.test.ts` (R-17, R-18, FR-009…FR-015, FR-020, I-5…I-8): ключи `Wish` ровно как в `wishSchema` с полями F3 (C13, I-8); W-2 с `imageUrl`, `store`, `parseStatus: "success"` → `201`, значения сохранены и возвращены как пришли (`HTTPS://Img.test/A.png` посимвольно); `""`, `null`, нет поля → `imageUrl: null`, `store: null`, `parseStatus: "not_parsed"`; каждый пример W-2 таблицы «Примеры ошибок валидации» контракта → `400 VALIDATION_ERROR` с указанными `fields`, строк в `wish` не добавлено — включая M-3: `https://10.0.0.1/a.png`, `https://0x7f000001/a.png`, `https://localhost./a.png`, `https://router.local./a.png`; W-4 — полная замена: отсутствующие `imageUrl`, `store` очищаются, `parseStatus` → `not_parsed` (R-18); W-4 без `url` с `imageUrl` → `400`, строка не изменилась (I-5, FR-015); W-4 с `imageUrl` и `parseStatus: "failed"` → `400` (I-6); желание фабрики без новых полей в W-1 и W-3 → `imageUrl: null`, `store: null`, `parseStatus: "not_parsed"` (FR-020); FR-010, I-7 — обращение по `url` и `imageUrl` при W-2, W-4 исключают статические тесты `no-outbound.test.ts` F2 и T022: `safe-fetch` работает на `node:http`, заглушка `globalThis.fetch` его не видит. Тесты падают; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T013 Добавить `image_url`, `store`, `parse_status` в `INSERT`, `UPDATE` и `SELECT` `apps/api/src/modules/wishes/repository.ts`; значения — из `wishInputSchema` без изменений. Модуль `wishes` исходящих запросов не получает: `no-outbound.test.ts` F2 без изменений (I-7). Тесты T012 и `route-coverage.test.ts` зелёные

### Конфигурация

- [x] T014 [P] Дополнить тест `apps/api/src/config.test.ts` (R-12, L-2, DoD P-4), по тесту на каждое правило: `LINK_PARSE_ALLOW_LOOPBACK` пусто, нет переменной, `false` → `linkParseAllowLoopback: false`; `true` → `true`; `1`, `yes`, `TRUE` → ошибка конфигурации; `true` при `NODE_ENV=production` → ошибка; `true` при заданной `RAILWAY_ENVIRONMENT_ID` → ошибка; `true` при заданной `WEB_DIST_DIR` → ошибка; включённый обход — запись `warn` в журнал при старте (`createTestApp` с перехватом вывода); `resolveHost` из переменных окружения не читается. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T015 Добавить разбор `LINK_PARSE_ALLOW_LOOPBACK` в `apps/api/src/config.ts` с запретами R-12; запись `warn` при старте с включённым обходом в `apps/api/src/app.ts`; в `.env.example` — `LINK_PARSE_ALLOW_LOOPBACK=` с комментарием «только для локальных e2e; в production запрещена». В Railway переменная не задаётся: ADR-002 не меняется (C22 не применяется). Тест T014 зелёный

### Основа web

- [x] T016 [P] Дополнить тест `apps/web/src/api/client.test.ts` (R-21, FR-006): `apiFetch(path, { method: "POST", body, signal })` передаёт `signal` в `fetch`; отменённый запрос отклоняется `AbortError`. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T017 Добавить `signal` в `ApiFetchInit` в `apps/web/src/api/client.ts` (`contracts/api.md`, «Страницы web»). Тест T016 зелёный

**Checkpoint**: контрактный тест зелёный, расхождений с `research.md` нет; миграция `0002` применена; `pnpm vitest run --project shared` и `pnpm test` зелёные

---

## Phase 3: User Story 2 - Безопасная загрузка страницы (Priority: P1) 🎯 MVP

**Goal**: SSRF-клиент `apps/api/src/outbound/` загружает страницу только из внешнего интернета и в пределах лимитов; запроса к запрещённому адресу нет (FR-028…FR-036, N-SEC-08…10)

**Independent Test**: на локальном тестовом сервере — внутренние адреса, редирект на внутренний адрес, медленная и большая страница, цепочка из 4 редиректов, не-HTML; `safeFetch` по каждой ссылке даёт сбой с причиной, запрещённые адреса не получили запросов

Обе истории P1. US2 идёт раньше US1 по `plan.md`, «Порядок реализации», шаги 4 и 5: W-6 не появляется без SSRF-клиента. Сценарии US2 3–5 (AC-7, AC-8, AC-10) и сценарии 1–2 на уровне ответа W-6 требуют роута и проверяются в Phase 4 задачами T031, T033, T034, T052.

### Tests for User Story 2

> Сначала тесты, они падают

- [x] T018 [P] [US2] Тест `apps/api/src/outbound/address-policy.test.ts` (R-6, R-7, R-12; FR-028, FR-029, FR-031; L-3): схема и порт — `http:` + 80 и `https:` + 443 разрешены; `http:` + 443, `https:` + 80, `:8080` → `blocked_scheme_port`; `user:pass@` и `user@` → `credentials` (FR-029); имя — `localhost`, `localhost.`, `router.local.`, `foo.localhost`, `printer.local`, `api.internal`, `postgres` (без точки) → `blocked_host`; адрес в ссылке после приведения WHATWG — `0x7f.1`, `2130706433`, `127.1`, `[::ffff:127.0.0.1]`, `[::ffff:10.0.0.1]` → `blocked_address` без DNS-запроса; L-3 — скобки IPv6 снимаются до `net.isIP`: `[2001:4860::8888]` разрешён, `[::1]`, `[fd00::1]`, `[fe80::1]`, `[64:ff9b::a00:1]`, `[2002:7f00:1::]` запрещены; таблица R-7 — на каждый блок IPv4 (`0.0.0.0/8` … `240.0.0.0/4`, `168.63.129.16/32`) и IPv6 (вне `2000::/3`, `2001::/23`, `2001:db8::/32`, `2002::/16`, `3fff::/20`) первый, последний и соседний разрешённый адрес; обход R-12 — при `allowLoopback` разрешён только `127.0.0.1` на любом порту, `127.0.0.2`, `::1`, `10.0.0.1` блокируются; порт вне 80/443 при обходе допустим, только если все адреса назначения — `127.0.0.1`; без обхода `127.0.0.1` запрещён. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T019 [P] [US2] Помощник `apps/api/src/test/link-pages.ts` (R-23): сервер `node:http` на `127.0.0.1:0` внутри теста; страницы набора `quickstart.md`, «Правила e2e F3» (`/full` — дополнительно `<img src>`, `<link rel="stylesheet">`, `<script src>` на пути сервера, `/jsonld`, `/title-only`, `/no-meta`, `/not-html`, `/slow`, `/large`, `/redirect/:n`, `/redirect-internal`, `/xss`, `/cp1251`) и страницы устойчивости: битый gzip, битый br, обрыв chunked, RST посреди тела, сжатое тело < 2 МБ с распакованным > 2 МБ, `Content-Encoding` вне списка R-10 и цепочка кодировок, 3xx без `Location`, `300`, `304`, `500`, редирект с `Set-Cookie`; счётчик запросов по пути и запись заголовков каждого запроса. Тест помощника — `apps/api/src/test/link-pages.test.ts`. Тест и реализация помощника в одной задаче — допустимое исключение
- [x] T020 [P] [US2] Тест `apps/api/src/outbound/safe-fetch.test.ts` после T019 (R-8…R-12; FR-028…FR-036; SC-004; H-1, M-6, L-4): каждый случай — сбой с причиной из списка R-20 и счётчик запросов к запрещённому адресу 0; AC-5 — подменённый `resolveHost` даёт внутренний адрес каждой группы FR-031 → `blocked_address`, соединения нет; несколько адресов, один внутренний → сбой (Edge Cases); `/redirect-internal` → редирект на `http://10.0.0.1/` → сбой, соединения с `10.0.0.1` нет (FR-032); FR-030 — `resolveHost` вызван ровно один раз на переход, сокет соединяется с проверенным адресом; редиректы — 3 перехода проходят, 4-й → `too_many_redirects`; переход `http:` 80 ↔ `https:` 443 разрешён и проверяется заново, иное сочетание → `bad_redirect`; 3xx без `Location`, `300`, `304` → сбой; метод перехода — `GET` без тела; `Set-Cookie` редиректа не отправляется дальше (FR-036); AC-6 — `/slow` → `timeout` не позже 5 с от начала, срок общий для DNS, соединения, редиректов и тела (FR-033); `/large` → `too_large` на 2 097 152 байт после распаковки, сжатое тело < 2 МБ с распакованным > 2 МБ → `too_large`; `/not-html` → `not_html`, тело не читается (FR-035); код не 2xx → `http_status`; `Content-Encoding` вне списка или цепочка → сбой; заголовки запроса по R-11 — `User-Agent`, `Accept`, `Accept-Encoding: gzip, deflate, br`; `Accept-Language` передаётся, только если ≤ 256 символов из языковых тегов и `q`; `Cookie`, `Authorization`, `Referer`, `Origin` не отправляются (FR-036); собственный агент не идёт через `HTTP_PROXY` при `NODE_USE_ENV_PROXY=1`; L-4 — опции запроса `rejectUnauthorized: true`, `insecureHTTPParser: false`, `maxHeaderSize: 16384`; `resolveHost`, ответивший после срока, — сбой без соединения (`signal.aborted` после DNS); один `AbortSignal` на `Resolver`, запрос и `pipeline`; M-6 — `createConnection` агента с адресом IP вне R-7 в `options.host` и с чужой функцией `lookup` бросает исключение до открытия сокета: счётчик соединений тестового сервера 0, процесс жив; `socket.remoteAddress` вне R-7 (подмена в тесте) → сбой `internal`; H-1 — `resolveHost` по умолчанию (c-ares `Resolver`, серверы — параметром) с неотвечающим DNS-сервером `dgram` на `127.0.0.1` → `timeout` не позже 5 с от начала разбора с допуском ≤ 250 мс (FR-033, R-10), `resolver.cancel()` вызван, `crypto.scrypt` во время ожидания завершается. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T021 [P] [US2] Тест `apps/api/src/outbound/safe-fetch-resilience.test.ts` после T019 (M-2; R-10): битый gzip, битый br, обрыв chunked, RST посреди тела, отмена во время распаковки → сбой; процесс жив; обработчики `unhandledRejection` и `uncaughtException`, подключённые в тесте, не вызваны; повторный `safeFetch` после каждого случая работает. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T022 [P] [US2] Статический тест `apps/api/src/outbound/outbound-only.test.ts` (L-1; R-23; конституция V): исходники `apps/api/src/**/*.ts`, кроме `*.test.ts` и `src/test/**`, импортируют `http`, `https`, `http2`, `net`, `tls`, `dns`, `dgram`, `child_process` (с префиксом `node:` и без), `undici` и обращаются к глобальным `fetch`, `WebSocket`, `EventSource` только в `apps/api/src/outbound/`; из `node:net` вне `outbound/` — только `isIP`, `isIPv4`, `isIPv6`, `BlockList`; рабочий код не импортирует `src/test/**`. Положительные проверки: функция проверки на образцах исходника внутри теста находит `import 'node:http'`, `from 'http'`, `fetch(` вне `outbound/`; `apps/api/src/outbound/safe-fetch.ts` существует и импортирует `node:http` и `node:https` — тест падает до T025. Если тест находит существующий код F1/F2 — список находок оркестратору до T025
- [x] T023 [P] [US2] Дополнить тест `apps/api/src/observability/sentry-options.test.ts` (M-1; R-20): опции содержат `tracePropagationTargets: []`; `httpIntegration` — `breadcrumbs: false`, `ignoreOutgoingRequests` возвращает `true` для любого исходящего запроса. Поведение `@sentry/node` с этими опциями — контрактный тест T002. Тест падает

### Implementation for User Story 2

- [x] T024 [US2] Реализовать `apps/api/src/outbound/address-policy.ts` (R-6, R-7, R-12): проверка ссылки до DNS через `isAllowedHostName` из `@family-wishlist/shared`; список блоков R-7 — константа модуля на `net.BlockList`; IPv6 — только из `2000::/3`; скобки IPv6 снимаются до `net.isIP` (L-3); обход — только `127.0.0.1`. Тест T018 зелёный
- [x] T025 [US2] Реализовать `apps/api/src/outbound/safe-fetch.ts` (R-8…R-11): `dns.promises.Resolver({ timeout, tries: 1 })`, `resolve4` и `resolve6` параллельно, `cancel()` по сигналу срока (H-1); `resolveHost` — параметр, по умолчанию c-ares; собственный агент без `keepAlive` с проверкой в `createConnection` до открытия сокета (M-6); `lookup` без DNS с поддержкой `all: true`; сокет не закрывается внутри `lookup` и `connectionAttempt` (M-2); `remoteAddress` — обнаружение; явные опции TLS и парсера, `signal.aborted` после DNS, один `AbortSignal.timeout(5000)` (L-4); редиректы вручную (R-9); цепочка «ответ → распаковка → счётчик» только через `stream.pipeline` с общим сигналом, без отдельных обработчиков `error` (M-2, R-10); заголовки R-11. Результат — тело или причина сбоя R-20; текст ошибок Node наружу не выходит (M-4). Тесты T019–T022 зелёные
- [x] T026 [P] [US2] Добавить в `eslint.config.js` для `apps/api/src/**`, кроме `apps/api/src/outbound/**`, `**/*.test.ts` и `apps/api/src/test/**`, правила `no-restricted-imports` (модули T022) и `no-restricted-globals` (`fetch`, `WebSocket`, `EventSource`) — дублирующий рубеж L-1. `pnpm lint` — код 0
- [x] T027 [P] [US2] Добавить в `apps/api/src/observability/sentry-options.ts` `tracePropagationTargets: []` и `httpIntegration({ breadcrumbs: false, ignoreOutgoingRequests: () => true })` (M-1, R-20): исходящие запросы `safe-fetch` без заголовков трассировки и breadcrumbs. Тест T023 зелёный
- [x] T028 [US2] Ревью US2: агент `reviewer` по диффу `origin/main...HEAD` — `apps/api/src/outbound/**`, `eslint.config.js`, `apps/api/src/observability/sentry-options.ts`, тесты Phase 3. Находки: тест (`test-engineer`) и исправление (владелец зоны) до начала Phase 4

**Checkpoint**: `safeFetch` проходит таблицу R-7, AC-5 и AC-6 на уровне клиента; статический тест и ESLint зелёные

---

## Phase 4: User Story 1 - Автозаполнение желания по ссылке (Priority: P1) 🎯 MVP

**Goal**: W-6 разбирает страницу через `safeFetch` и возвращает название, цену с валютой, картинку и магазин; форма создания заполняет пустые поля и сохраняет желание (FR-001…FR-010, FR-021…FR-027, FR-037…FR-041); сценарии US2 на уровне W-6 и формы

**Independent Test**: войти, вставить в форму создания ссылку на тестовую страницу с полными метаданными — поля заполнены, желание сохраняется с ними; вставить ссылку на недоступную страницу — сообщение о сбое, желание сохраняется с ручными полями

### Tests for User Story 1

- [x] T029 [P] [US1] Тест `apps/api/src/modules/link-parse/charset.test.ts` (R-13): BOM важнее `charset` из `Content-Type`; `Content-Type` важнее `<meta>`; `<meta charset="windows-1251">` и `<meta http-equiv="Content-Type">` в первых 1024 байтах; без объявления — UTF-8, а не `windows-1252`; кодировка, которую `TextDecoder` не поддерживает, — UTF-8 с U+FFFD, сбоя нет; многобайтовый символ на границе кусков декодируется целым. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T030 [P] [US1] Тест `apps/api/src/modules/link-parse/extract.test.ts` (R-14, FR-021, ✅ Q-F3-1): порядок источников таблицы R-14 — название `Product.name` → `og:title`; цена `Product.offers` (`price` + `priceCurrency` или `priceSpecification`) → `product:price:*` → `og:price:*`, пара из одного источника (FR-024); картинка `og:image:secure_url` → `og:image` → `og:image:url` → `Product.image` (строка, массив, `ImageObject.url`/`contentUrl`); магазин — `og:site_name`; `<title>`, `twitter:title`, `itemprop` не читаются: страница только с `<title>` — полей нет; JSON-LD — `@graph`, массивы, `@type` строкой, элементом массива, с префиксом `schema:` и `https://schema.org/`; блок с ошибкой JSON пропускается; `AggregateOffer` без `price` цены не даёт; пределы — ≤ 20 блоков, ≤ 512 КБ каждый, глубина обхода ≤ 8, узлов ≤ 10 000: вложенность 600 000 уровней не роняет процесс; тег, разорванный между кусками текста, разбирается. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T031 [P] [US1] Тест `apps/api/src/modules/link-parse/sanitize.test.ts` (R-15, R-16; FR-022…FR-025; AC-7, US2 сценарий 3; L-5, M-3): `toPlainText` — `<b>Наушники</b><script>alert(1)</script>` → `Наушники`; текст `<script>`, `<style>`, `<noscript>`, `<template>` отбрасывается; `&amp;lt;b&amp;gt;` после первого декодирования не становится тегом (второй проход без декодирования сущностей, L-5); удаляются U+0000…U+001F, U+007F…U+009F и класс `Cf`: U+202E, U+061C, U+200B…U+200D, U+2060…U+2064, U+FEFF, U+E0001; пробелы схлопываются, края обрезаются; название обрезается до 200 единиц UTF-16, магазин — до 100, одиночный суррогат в конце отбрасывается; пустой результат — поле не найдено; цена — строка после обрезки или число JSON без экспоненты, `"1 999"`, `"1,5"`, `"1e3"`, `"1.005"` → цена и валюта пусты, без округления (FR-024); валюта — обрезка, верхний регистр, вне `CURRENCY_CODES` → пара пуста; картинка — относительный адрес разрешается от итогового адреса страницы; `http:`, > 2048, хост — адрес IP, `*.local`, `localhost.` → следующий источник R-14 (M-3, `isAllowedImageUrl`); магазин — `og:site_name`, иначе домен итогового адреса: без `www.`, без завершающей точки, без скобок IPv6, `xn--80aswg.xn--p1ai` → `сайт.рф`. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T032 [P] [US1] Тест `apps/api/src/modules/link-parse/parse.test.ts` (R-4, FR-026, FR-027): исход `success` — найдены название и картинка; `partial` — найдено хотя бы одно из трёх, название и картинка вместе не найдены; `failed` — ничего из трёх, магазин на исход не влияет; `status` вычисляется из найденных полей, результат каждого исхода проходит `linkParseResultSchema` с правилом исхода (R-4), `store` задан всегда (FR-013); исключение в коде разбора → `failed`, причина `internal`, не исключение наружу. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T033 [US1] Тест W-6 `apps/api/src/modules/link-parse/routes.test.ts` после T019 через `createTestApp(…, { config: { linkParseAllowLoopback: true }, resolveHost })` (R-1, R-4, R-11, R-16, R-24): AC-1 — `/full` и `/jsonld` под именем `www.shop.test` (подменённый DNS → `127.0.0.1`) → `200`, `status: "success"`, название, цена, валюта, картинка, `store` из `og:site_name`; ключи ответа ровно как в `linkParseResultSchema`, полей желания и брони нет (FR-041, R-2); AC-2 — `/title-only` → `partial`, `store: "shop.test"` (FR-013), цена, валюта, картинка `null`; AC-3 — `/no-meta`, `/not-html`, страница только с `<title>` (✅ Q-F3-1), недоступный порт → тело ответа ровно `{"status":"failed"}`; US2 сценарии 1–2, FR-027, SC-004 — тела ответов для `127.0.0.1` без обхода, `10.0.0.1`, `169.254.169.254`, `[::1]`, `[fd00::1]`, имени с внутренним адресом, `/redirect-internal`, `/redirect/4`, `/large`, `/slow`, `user:pass@` байт в байт равны; AC-6, порт — без обхода `https://shop.test:8080/` → тот же ответ, `resolveHost` вызван 0 раз (FR-028); FR-035 — `/full` с `<img>`, стилем и скриптом: сервер страниц получил запрос только к пути страницы; запрещённые адреса получили 0 запросов; AC-7 — `/xss` → `title` без тегов и текста скрипта; `/cp1251` → название на кириллице без искажений (R-13); FR-037, SC-002 — `/slow` и цепочка из 3 редиректов с задержкой → ответ ≤ 6 с; FR-008 — строк `wish` до и после равны, роут к таблице `wish` не обращается (R-2); `Accept-Language` запроса W-6 доходит до страницы по правилу R-11, `Cookie` сессии — нет (FR-036); примеры W-6 «Примеры ошибок валидации» контракта → `400` с указанными `fields`, тело > 8 КБ → `400 VALIDATION_ERROR`, `fields: []`, 0 запросов к серверу страниц; ответ с `Cache-Control: no-store`. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T034 [P] [US1] Тест `apps/api/src/modules/link-parse/access.test.ts` (R-2, R-3; FR-038…FR-040, FR-045; N-SEC-13; AC-8, AC-10 — US2 сценарии 4–5; H-1, L-6): порядок отказов — без `Origin` и с чужим `Origin` → `403 ORIGIN_NOT_ALLOWED`; невалидное тело без сессии → `400`, не `401`; без сессии → `401 UNAUTHENTICATED`; у каждого отказа сервер страниц получил 0 запросов, `resolveHost` вызван 0 раз (C19); AC-8 — 30 запросов за минуту → `200`, 31-й → `429 RATE_LIMITED` с `Retry-After`, сервер страниц получил 30 запросов; `400` счётчик не увеличивает, `401` увеличивает; две сессии одного пользователя делят счётчик (Edge Cases); лимит W-6 не пересекается с лимитами E-5 и E-7 F1; FR-045, H-1, L-6 — 16 висящих разборов одновременно, 17-й → сразу `{"status":"failed"}`, 0 новых запросов к серверу страниц и 0 вызовов `resolveHost`. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T035 [P] [US1] Тест `apps/api/src/modules/link-parse/forbidden.test.ts` (C19; F2 R-18): частичный мок `vi.mock('../../authz/policy.js', async (importOriginal) => ({ ...(await importOriginal()), assertCan: vi.fn() }))`, отказ — `AppError('FORBIDDEN')`; W-6 → `403 FORBIDDEN`; сервер страниц получил 0 запросов, `resolveHost` вызван 0 раз; `assertCan` вызван с `'wishPool.edit'`. Тест падает
- [x] T036 [P] [US1] Тест `apps/web/src/api/link-parse.test.ts` (R-1, R-21): запрос W-6 — `POST /api/wishes/parse` с телом `{ url }`, `signal` передаётся; ответ разбирается `linkParseResultSchema`; ответ, нарушающий правило исхода (R-4), — сбой разбора; `429`, `401` и сетевой сбой — отказ, который форма показывает как сбой разбора. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T037 [P] [US1] Тест `apps/web/src/components/WishImage.test.tsx` (R-22; FR-018, FR-019; C24): `<img>` с `src`, `alt=""`, `referrerpolicy="no-referrer"`, `decoding="async"`, `width`, `height`; `loading` — из свойства; `onError` → заглушка того же размера с `aria-hidden="true"`, без внешних ресурсов. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T038 [P] [US1] Дополнить тест `apps/web/src/components/WishForm.test.tsx` (R-21, R-22; FR-001…FR-007, FR-012…FR-014; AC-1…AC-4, AC-12, AC-16; SC-007, SC-012): вставка ссылки запускает W-6 после применения текста; потеря фокуса полем ссылки — тоже; повторная вставка той же ссылки и невалидная по `wishUrlSchema` ссылка запроса не делают; во время разбора видна область `role="status"` с `wishes.form.parsing`, поля и кнопка сохранения доступны (FR-005); ответ заполняет название, только если поле пусто, цену и валюту — только если пусты обе (FR-003, AC-12); цена без валюты, введённая пользователем, не заполняется (Edge Cases); картинка (миниатюра `WishImage`) и магазин заменяются значениями ответа (FR-014); `failed`, `429`, `401`, сетевой сбой → `wishes.form.parseFailed` в той же области, ссылка и введённые значения сохранены (FR-007, US2 сценарий 4); смена ссылки до ответа — первый запрос отменён, применяется только ответ последней ссылки, картинка и магазин прежней ссылки очищены сразу (FR-006, FR-014); успешная отправка (обработчик сохранения формы завершился успехом) во время разбора отменяет запрос, поздний ответ форму не меняет (AC-16); отправка с ошибкой проверки формы, с ответом `400` или сетевым сбоем разбор не отменяет — его ответ заполняет пустые поля по FR-003 (FR-006, решение M1 2026-12-06); размонтирование отменяет запрос; поле «Магазин» — подпись `wishes.form.store`, `maxLength` 100, недоступно при пустой ссылке; ошибки `store` сервера — по таблице «Ошибки полей формы» контракта, `imageUrl` и `parseStatus` — ошибка формы `errors.generic`; значения полей — текстом React, `innerHTML` с текстом страницы нет. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T039 [P] [US1] Дополнить тест `apps/web/src/pages/WishCreatePage.test.tsx` (R-5, R-21; FR-009, FR-010; US1 сценарий 7): тело W-2 содержит `imageUrl`, `store`, `parseStatus` состояния формы и ссылку как вставлена; успешное сохранение до ответа W-6 — `parseStatus: "not_parsed"`, картинки нет, запрос W-6 отменён; W-2 с ответом `400` — запрос W-6 не отменён; уход со страницы без сохранения — W-2 не отправлен. Тест падает
- [x] T040 [P] [US1] Дополнить тест `apps/api/src/security-headers.test.ts` (ADR-008, R-19, C24): `img-src` ровно `'self' data: https:`; остальные директивы CSP, включая `connect-src 'self'`, и `Referrer-Policy: no-referrer` не изменились. Тест падает

### Implementation for User Story 1

- [x] T041 [P] [US1] Реализовать `apps/api/src/modules/link-parse/charset.ts` (R-13): `html-encoding-sniffer` по первым ≤ 1024 байтам, `defaultEncoding: 'UTF-8'`; поток через `TextDecoder(<кодировка>, { stream: true })`. Тест T029 зелёный
- [x] T042 [P] [US1] Реализовать `apps/api/src/modules/link-parse/extract.ts` (R-14): потоковый `Parser` из `htmlparser2`, без DOM; только `<meta>` `og:*`, `product:price:*` и `<script type="application/ld+json">` с пределами R-14. Тест T030 зелёный
- [x] T043 [P] [US1] Реализовать `apps/api/src/modules/link-parse/sanitize.ts` (R-15, R-16): `toPlainText` по шести шагам R-15, второй проход — `decodeEntities: false`, удаление `/\p{Cf}/gu` (L-5); границы полей — схемы `@family-wishlist/shared` (`wishTitleSchema`, `wishStoreSchema`, `wishPriceSchema`, `CURRENCY_CODES`, `isAllowedImageUrl`); магазин — `og:site_name` или домен через `url.domainToUnicode`. Тест T031 зелёный
- [x] T044 [US1] Реализовать `apps/api/src/modules/link-parse/parse.ts` (R-3, R-4): `safeFetch` → `charset` → `extract` → `sanitize` → исход; предел одновременных разборов `LINK_PARSE_MAX_CONCURRENT = 16` (FR-045), сверх — `failed`, причина `busy`, без DNS и соединения (H-1, L-6); исключение → `failed`, причина `internal`; ошибки не передаются в логгер (M-4). Тест T032 зелёный
- [x] T045 [US1] Реализовать W-6 в `apps/api/src/modules/link-parse/routes.ts` (R-1…R-3): `POST /api/wishes/parse`, тело — `linkParseRequestSchema`, предел тела 8 КБ, ответ — `linkParseResultSchema`; `config: { rateLimit: limitByUser(30, '1 minute') }`; `requireActor` → `assertCan(actor, 'wishPool.edit')` → `parse`. Зарегистрировать `linkParseRoutes` в `apps/api/src/app.ts`; добавить в `AppDeps` зависимость `resolveHost` (по умолчанию — c-ares `safe-fetch`, из env не читается; L-2). Запись в `ISOLATION_COVERED_ROUTES` не добавляется: параметра пути нет. Тесты T033–T035 и `apps/api/src/modules/route-coverage.test.ts` зелёные
- [x] T046 [P] [US1] Изменить `img-src` на `'self' data: https:` в `apps/api/src/plugins/security-headers.ts` (ADR-008, R-19, C24); прочие директивы не менять. Тест T040 зелёный
- [x] T047 [US1] Создать `apps/web/src/api/link-parse.ts`: запрос W-6 через `apiFetch` с `signal`, ответ — `linkParseResultSchema`. Тест T036 зелёный
- [x] T048 [P] [US1] Создать `apps/web/src/components/WishImage.tsx` и стили заглушки и миниатюры 64 px в `apps/web/src/styles.css` (R-22): заглушка — блок CSS со значком из CSS, `aria-hidden="true"`. Тест T037 зелёный
- [x] T049 [US1] Реализовать разбор в `apps/web/src/components/WishForm.tsx` (R-21, R-22): `commitUrl` при вставке, потере фокуса и отправке; `sourceUrl`; номер запуска и `AbortController`; отмена разбора — только после успешного сохранения и при размонтировании; область `role="status"`; миниатюра `WishImage`; поле «Магазин» на `FormField`, недоступное при пустой ссылке; ошибки `store`, `imageUrl`, `parseStatus` по таблице контракта; ключи `wishes.form.store`, `wishes.form.image`, `wishes.form.parsing`, `wishes.form.parseFailed` в `apps/web/src/i18n/locales/ru.json` и `en.json`. `apps/web/src/pages/WishCreatePage.tsx` отправляет `imageUrl`, `store`, `parseStatus`. От 360 px (N-UX-01). Тесты T038, T039 зелёные
- [x] T050 [US1] Подготовить e2e F3 (R-12, R-23; `quickstart.md`, «Правила e2e F3»): фикстура `e2e/support/link-pages.ts` — сервер `node:http` на `127.0.0.1`, порт выбирает ОС, набор страниц `quickstart.md` с картинками `https://images.example.test/…`, запуск отдельно для ручной проверки; `playwright.config.ts` — `webServer.env: { LINK_PARSE_ALLOW_LOOPBACK: 'true' }`; `e2e/shared-family.setup.ts` — два участника общей семьи по приглашению для сценариев разбора: участник 1 — US1, US3, US4, участник 2 — US2 (M8: бюджет W-6 с повтором в CI); `storageState` — константы в `e2e/support/shared-family.ts`; помощник `page.route` для `https://images.example.test/**`: ответ из локального файла, проверка отсутствия `Referer`. Расход лимитов: 0 × E-1, 2 × E-10 (в `setup`), 0 × W-6
- [x] T051 [US1] Добавить e2e `e2e/link-parsing.spec.ts`, блок US1 — шаги 1–8 `quickstart.md` под участником 1 T050 (`openContext`): AC-1 — `/full`, поля заполнены не позже 6 с, сохранённое желание первое в пуле, ссылка совпадает посимвольно (FR-009); AC-2 — `/title-only`, магазин `127.0.0.1`; AC-3 — `/no-meta`, сообщение о сбое, сохранение с ручным названием; AC-4 — `/slow`, ввод не блокируется, индикатор виден; AC-12 — введённые название и цена сохраняются; AC-16 — `/slow`, сохранение до ответа, через 7 с форма и желание не изменились; US1 сценарий 7 — уход без сохранения, желание не создано. Расход лимитов: 0 × E-1, 0 × E-10, 7 × W-6 (участник 1)
- [x] T052 [US1] Дополнить e2e `e2e/link-parsing.spec.ts`, блок US2 — шаги 14–16 `quickstart.md` под участником 2 T050 (AC-5…AC-7, FR-027): `/xss` — название текстом, обработчик `page.on('dialog')` не вызван; `/cp1251` — кириллица без искажений; `http://10.0.0.1/`, `http://169.254.169.254/`, `http://[::1]:3000/`, `/redirect-internal`, `/redirect/4`, `/large`, `http://[::1]:8080/` — каждый раз то же сообщение о сбое; реальных DNS-запросов нет: хосты — адреса IP; порт вне 80/443 проверяет T033 (при обходе порт для `127.0.0.1` разрешён, R-12); AC-8 — ответ W-6 заменён на `429` через `page.route`: сообщение о сбое, поля доступны, желание сохраняется. Расход лимитов: 0 × E-1, 0 × E-10, 9 × W-6 (участник 2)
- [x] T053 [US1] Ревью US1: агент `reviewer` по диффу `origin/main...HEAD`. Находки: тест (`test-engineer`) и исправление (владелец зоны) до T054
- [x] T054 [US1] Ревью безопасности US1 + US2 (гейт 3, P-3): агент `security-reviewer` по диффу `origin/main...HEAD` — `apps/api/src/outbound/**`, `apps/api/src/modules/link-parse/**`, `apps/api/src/config.ts`, `apps/api/src/observability/**`, `apps/api/src/plugins/security-headers.ts`, `apps/api/src/modules/wishes/repository.ts`, миграция `0002`, `packages/shared/src/wishes/**`, `apps/web/src/components/WishForm.tsx`, `WishImage.tsx`. Проверка закрытия H-1, M-2, M-3, M-5, M-6, L-1…L-6 и части M-1 (T027) по таблице «Покрытие находок ревью безопасности плана»; M-1 целиком (T070) и M-4 (T069) — в T078. Находки HIGH и MEDIUM: тест (`test-engineer`) и исправление (владелец зоны) до начала Phase 5; находки — в `docs/process-log.md`, F3, «Находки ревью»

**Checkpoint**: AC-1…AC-8, AC-10, AC-12, AC-16 проходят в тестах API, web и e2e; ревью US1 + US2 закрыто. MVP по поведению готов; US5 обязательно входит в тот же PR: до T069 нет записи `error` для причины `internal` и обнаружения `remoteAddress` (R-8, R-20)

---

## Phase 5: User Story 3 - Картинка и магазин желания (Priority: P2)

**Goal**: миниатюра и магазин в пуле и на странице желания; «Убрать картинку» в форме; ленивая загрузка без `Referer` (FR-011, FR-012, FR-016…FR-020)

**Independent Test**: создать желание по ссылке с картинкой и магазином, открыть пул и страницу желания — миниатюра и магазин видны; сделать картинку недоступной — видна заглушка; убрать картинку в форме и сохранить — картинки нет

US3, US4, US5 выполняются волнами «тесты → реализация → e2e», один агент на зону (`docs/plan.md`, 4.1, P-7).

### Tests for User Story 3

- [x] T055 [P] [US3] Дополнить тест `apps/web/src/pages/PoolPage.test.tsx` (R-22; FR-016, FR-017, FR-019, FR-020; AC-9): у каждого желания `WishImage` 64 × 64 с `loading="lazy"` и `referrerpolicy="no-referrer"`; желание без картинки, включая желание F2, — та же заглушка (FR-020, R-22; решение M3 2026-12-06); ошибка загрузки — заглушка, магазин виден; магазин — текст под названием; желание F2 (`imageUrl: null`, `store: null`) — заглушка картинки, магазина нет. Тест падает
- [x] T056 [P] [US3] Дополнить тест `apps/web/src/pages/WishPage.test.tsx` (R-22; FR-016, FR-019; AC-9): картинка до 240 px, `loading="eager"`, `referrerpolicy="no-referrer"`; без картинки заглушки нет; ошибка загрузки — заглушка; магазин с подписью `wishes.view.store`. Тест падает
- [x] T057 [P] [US3] Дополнить тест `apps/web/src/components/WishForm.test.tsx` (FR-011, FR-012; AC-15; ✅ Q-34): кнопка `wishes.form.removeImage` у миниатюры очищает `imageUrl`, `parseStatus` не меняет; поля ввода адреса картинки нет ни в форме создания, ни в форме изменения; изменённый магазин уходит в W-2 как введён (после обрезки пробелов). Тест падает

### Implementation for User Story 3

- [x] T058 [US3] Показать миниатюру `WishImage` с `loading="lazy"` и магазин в `apps/web/src/pages/PoolPage.tsx`; строки пула одной высоты на 360 px, магазин обрезается многоточием (`apps/web/src/styles.css`). Тест T055 зелёный
- [x] T059 [US3] Показать картинку `WishImage` с `loading="eager"` и магазин в `apps/web/src/pages/WishPage.tsx`; ключ `wishes.view.store` в `ru.json` и `en.json`. Тест T056 зелёный
- [x] T060 [US3] Добавить кнопку «Убрать картинку» в `apps/web/src/components/WishForm.tsx`; ключ `wishes.form.removeImage` в `ru.json` и `en.json`. Тест T057 зелёный
- [x] T061 [US3] Дополнить e2e `e2e/link-parsing.spec.ts`, блок US3 — шаги 9, 10, 18, 19 `quickstart.md` (AC-9, AC-15; FR-017…FR-019): помощник `e2e/support/wishes.ts` создаёт желание через W-2 с `imageUrl`, `store`, `parseStatus`; миниатюра и магазин в пуле и на странице желания; запрос картинки без `Referer` (обработчик `page.route`, T050); `route.abort()` — заглушка, магазин виден; ленивая загрузка — желаний с картинками больше, чем помещается в экран с запасом над порогом ленивой загрузки Chromium: картинки нижних строк не запрошены до прокрутки и запрошены после неё; `/full` → «Убрать картинку», изменить магазин, сохранить — картинки нет, магазин введённый; поля адреса картинки нет. Расход лимитов: 0 × E-1, 0 × E-10, 1 × W-6 (участник 1)
- [x] T062 [US3] Ревью US3: агент `reviewer` по диффу волны. Находки: тест и исправление владельцем зоны

**Checkpoint**: AC-9, AC-15 проходят

---

## Phase 6: User Story 4 - Смена и удаление ссылки (Priority: P2)

**Goal**: в форме изменения смена ссылки запускает разбор, картинка и магазин следуют за ссылкой; без ссылки картинки и магазина нет (FR-002, FR-014, FR-015, ✅ Q-32, ✅ Q-38)

**Independent Test**: создать желание по ссылке с картинкой и магазином; в форме изменения заменить ссылку на страницу только с названием — картинка очищена, магазин — домен новой страницы; очистить ссылку и сохранить — у желания нет картинки и магазина

### Tests for User Story 4

- [x] T063 [P] [US4] Дополнить тест `apps/web/src/pages/WishEditPage.test.tsx` (R-5, R-21; FR-002, FR-006, FR-014, FR-015; AC-13, AC-14; ✅ Q-32, ✅ Q-38): форма получает `imageUrl`, `store`, `parseStatus` желания, `sourceUrl` — ссылка желания; сохранение без смены ссылки — W-6 не вызван, `PUT` содержит прежние `imageUrl`, `store`, `parseStatus` (US4 сценарий 3); замена ссылки — W-6 вызван, картинка очищена сразу, ответ `partial` без картинки — магазин из ответа, название не меняется, если поле не пусто (AC-13); ответ `failed` и отказ `429` — картинка и магазин очищены, `parseStatus` — `failed` и `not_parsed` соответственно (Edge Cases); замена ссылки и сохранение до ответа — `PUT` без картинки прежней ссылки, магазин — значение поля на момент сохранения, `parseStatus: "not_parsed"`; очистка ссылки — картинка и магазин очищены, поле «Магазин» недоступно, `PUT` с `imageUrl: null`, `store: null`, `parseStatus: "not_parsed"` (AC-14); желание F2 без картинки и магазина — вставка другой ссылки заполняет пустые поля, картинку и магазин (US4 сценарий 4). Тест падает. Код начального состояния формы изменения уже внесён в T049: тесты на начальное состояние подтверждаются временной поломкой продукта (P-8), результат — в отчёте (R53-3)

### Implementation for User Story 4

- [x] T064 [US4] Проверить, что `apps/web/src/pages/WishEditPage.tsx` передаёт в `WishForm` начальные `imageUrl`, `store`, `parseStatus` и `sourceUrl` желания, а `PUT` отправляет текущие `imageUrl`, `store`, `parseStatus` (`contracts/api.md`, «Страницы web»); править `WishEditPage.tsx`, если нужно. Изменения `apps/web/src/components/WishForm.tsx` для формы изменения (начальные `imageUrl`, `store`, `parseStatus`, `sourceUrl = initial.url`) уже внесены в T049 (R53-3). Тест T063 зелёный
- [x] T065 [US4] Дополнить e2e `e2e/link-parsing.spec.ts`, блок US4 — шаги 11–13 `quickstart.md` (AC-13, AC-14, ✅ Q-32): желание с картинкой и магазином создано через W-2 (`e2e/support/wishes.ts`); замена ссылки на `/title-only` — картинка очищена, магазин `127.0.0.1`, название прежнее; очистка ссылки и сохранение — нет картинки и магазина; желание F2 со ссылкой сохраняется без смены ссылки — запроса W-6 нет (`page.waitForRequest` не срабатывает), поля не изменились. Расход лимитов: 0 × E-1, 0 × E-10, 1 × W-6 (участник 1)
- [x] T066 [US4] Ревью US4: агент `reviewer` по диффу волны. Находки: тест и исправление владельцем зоны

**Checkpoint**: AC-13, AC-14 проходят

---

## Phase 7: User Story 5 - Метрика автозаполнения (Priority: P3)

**Goal**: на каждую попытку разбора — запись журнала с исходом и идентификатором запроса, без полного адреса ссылки; Sentry без адресов исходящих запросов (FR-043, FR-044, N-OBS-01, N-OBS-03, N-PRV-03)

**Independent Test**: выполнить разбор страницы с полными метаданными, страницы только с названием и недоступной страницы — в журнале три записи с исходом и идентификатором запроса, без полного адреса ссылки

### Tests for User Story 5

- [x] T067 [P] [US5] Тест `apps/api/src/modules/link-parse/logging.test.ts` (R-20; FR-043, FR-044; AC-11; SC-008; M-4; P-2): перехват вывода логгера и `console`; `/full`, `/title-only`, недоступная страница → ровно три записи `info` с `event: "link_parse"`, `outcome` (`ParseOutcome`) `success`, `partial`, `failed`, `reqId`, `found` (`title`, `price`, `image`, `siteName` — булевы), `host` без порта, `redirects`, `durationMs`; `reason` — только у `failed`; каждая причина списка R-20 из сценариев T020, T033, T034 (`blocked_address`, `timeout`, `too_many_redirects`, `not_html`, `too_large`, `no_metadata`, `busy`, `internal` и прочие) попадает в `reason`; ответ W-6 причины не содержит (FR-027, US5 сценарий 2); в выводе нет полного адреса ссылки, пути, query, фрагмента, текста ошибок Node (`ENOTFOUND <имя>`), cookie, токенов и email (FR-044, C14); M-4 — разбор бросает `TypeError` с `input` = ссылка и ошибку соединения с `address`, `port` → в выводе только `{ type, code }`, адреса нет; `remoteAddress` вне R-7 → запись уровня `error` с причиной `internal`; отказы `400`, `401`, `403`, `429` записи `link_parse` не создают; `htmlparser2` и `html-encoding-sniffer` в `console` не пишут. Тест падает
- [x] T068 [P] [US5] Дополнить тест `apps/api/src/observability/scrub.test.ts` (M-1, R-20): `scrubEvent` удаляет `url` из `data` каждого breadcrumb; остальные поля breadcrumb не меняются. Тест падает

### Implementation for User Story 5

- [x] T069 [US5] Добавить запись `link_parse` в `apps/api/src/modules/link-parse/parse.ts` через `request.log` (R-20): поля таблицы R-20, исход — поле `outcome` (`parse_status` брифа, AC-11); одна запись на попытку, включая `busy` и `internal`; ошибки — только `{ type: error.name, code: error.code }` (C20, M-4). Отказ с причиной `busy` пишется в запись `link_parse` (S-2). Проверка схемой результата (R-4) не пишет ничего, кроме записи `link_parse` с причиной `internal`: ошибка zod в лог и Sentry не попадает (S-1). Тест T067 зелёный
- [x] T070 [P] [US5] Удалять `url` из `data` breadcrumbs в `apps/api/src/observability/scrub.ts` — второй рубеж M-1. Тест T068 зелёный
- [x] T071 [US5] Ревью US5: агент `reviewer` по диффу волны. Находки: тест и исправление владельцем зоны

**Checkpoint**: AC-11, SC-008 проходят; все user stories работают

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: проверки, затрагивающие несколько user stories; ревью и документы

- [x] T072 [P] Дополнить тест `apps/api/src/logging.test.ts` (N-PRV-03, C14, FR-044): прогнать W-6 и W-2, W-4 с `imageUrl`, `store` с перехватом вывода логгера, включая `console`; в логах нет email, значений cookie, токенов сессии и полного адреса ссылки
- [x] T073 [P] Дополнить тест `apps/api/src/performance.test.ts` (R-24, SC-010, N-PERF-01): заполнение F2 — 150 000 желаний, у половины `image_url` 300 символов и `store`; p95 W-1 (первая и десятая страница) и W-3 ≤ 300 мс; W-2 и W-4 с `imageUrl` 300 символов, `store` и `parseStatus` ≤ 500 мс (N-PERF-01); пороги F2 R-17 без изменений. Тест вне `pnpm test`, запуск `RUN_PERF=1 pnpm vitest run --project api performance`; результат — оркестратору для `docs/process-log.md`
- [x] T074 [P] Дополнить e2e `e2e/a11y.spec.ts` (SC-012, N-UX-02): `@axe-core/playwright`, теги WCAG 2.1 A/AA, отказ на `serious` и `critical` — `/wishes/new` с индикатором разбора, с сообщением о сбое, с миниатюрой и кнопкой «Убрать картинку»; пул с картинками и заглушками; `/wishes/:wishId` с картинкой. Ответы W-6 — через `page.route`. Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6
- [x] T075 Дополнить e2e `e2e/mobile.spec.ts` после T074 (SC-011, N-UX-01): пул с миниатюрами и длинным магазином, `/wishes/new` с миниатюрой и сообщением о сбое, `/wishes/:wishId` с картинкой при ширине 360 px без горизонтальной прокрутки. Ответы W-6 — через `page.route`. Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6
- [x] T076 Проверить размер первой загрузки: `pnpm build`, суммарный gzip JS из `apps/web/dist/assets` ≤ 250 КБ (N-PERF-03)
- [x] T077 Обновить `CLAUDE.md`: «Структура» — `apps/api/src/outbound` (единственный исходящий клиент), `apps/api/src/modules/link-parse`, модуль `link-parse` в списке роутов, `WishImage` в компонентах, `packages/shared/src/wishes` с `link-parse.ts`, `e2e/support/link-pages.ts`; «Устройство сборки» — `LINK_PARSE_ALLOW_LOOPBACK` (только локальные e2e и ручная проверка; `true` — ошибка при старте вместе с `NODE_ENV=production`, заданной `RAILWAY_ENVIRONMENT_ID` или `WEB_DIST_DIR`); «Тесты» — помощник `link-pages.ts` в таблице, зависимость `resolveHost` в `overrides`; «Состояние» — столбцы `image_url`, `store`, `parse_status` таблицы `wish`, F3 реализована, следующая фича
- [x] T078 Финальное ревью (гейт 3): агент `security-reviewer`, затем агент `reviewer` по диффу `origin/main...HEAD`. Проверить закрытие всех находок ревью плана (таблица «Покрытие находок ревью безопасности плана»), включая M-1 целиком (T027, T070) и M-4 (T069), и обязательства ADR-008 (C24). Блокеры и находки HIGH и MEDIUM: тест (`test-engineer`) и исправление (владелец зоны); остальные — в `docs/process-log.md`. Повторное ревью после исправлений
- [x] T079 Запустить `/verify-spec specs/004-link-parsing` (гейт 2): нет ни одного ❌; иначе вернуть находки владельцам зон и повторить

### Изменения по ручному проходу T080 (FR-046…FR-048, R-26, R-27; implement, 2026-12-06)

Порядок: T083 → T084 → T085 → T087 → T088 → T086 → T089 → T090 → T091 → T092 → T093 → T094 → T080. Решения человека по ручному проходу T080. API и `packages/shared` не меняются; FR-047, FR-048 меняют «Страницы web» контракта (R-27). T087, T088 правят те же файлы, что T083, T084: идут после них.

- [x] T083 Дополнить тест `apps/web/src/components/WishForm.test.tsx` (FR-046, R-26; US1 сценарий 8) для формы создания и изменения. Дополняются при вставке, уходе из поля и отправке через Enter без ухода из поля: `amazon.com/dp/B0` → `https://amazon.com/dp/B0` в поле и в теле W-6; `  www.ozon.ru/p  ` → `https://www.ozon.ru/p`; `amazon.com:8080/x` → `https://amazon.com:8080/x`; `//shop.example/p` → `https://shop.example/p`; `medium.com/@user/p` → `https://medium.com/@user/p`; значение отправки — дополненное. Не дополняются, W-6 нет, при отправке — ошибка поля ссылки F2: `mailto:a@b.c`, `javascript:alert(1)`, `ftp://a.b`, `localhost:3000/x`, `ivan@mail.example`, `shop.example@evil.example/p`, `//user@evil.example`. Не меняются: `http://a.b`, `HTTPS://A.B`. Пустое значение и только пробелы — пусто, W-6 нет. Вставка `a.com/x`, затем уход из поля — один запрос W-6. Значение без схемы 2041 символ — после дополнения 2049, W-6 нет, ошибка `too_big`. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T084 Реализовать дополнение схемы в `apps/web/src/components/WishForm.tsx` (FR-046, R-26): в `commitUrl` после обрезки и до сравнения с `sourceUrl` — признак схемы `^[a-z][a-z0-9+-]*:/i`, проверка `@` до первого `/`, `?`, `#` после ведущих `//`; дополненное значение записывается в поле. `packages/shared` и API не меняются. Тест T083 зелёный; `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1)
- [x] T085 Дополнить e2e `e2e/link-parsing.spec.ts`, блок US1, под участником 1 T050: вставить `127.0.0.1:<порт>/full` без схемы — поле `https://127.0.0.1:<порт>/full`, тело W-6 с этим значением; ответ W-6 — через `page.route`; сохранить — ссылка желания с `https://`. Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6
- [x] T087 Дополнить тест `apps/web/src/components/WishForm.test.tsx` (FR-047, FR-048, R-27; US1 сценарии 9–11) для формы создания и изменения: атрибуты `name` полей `input`, `textarea`, `select` формы в порядке DOM — ровно `url`, `title`, `description`, `price`, `currency`, `store`; область `role="status"` — после поля ссылки и до поля названия; элементов с `tabindex` > 0 нет. Фокус после отправки: невалидная ссылка `mailto:a@b.c` и пустое название → поле ссылки; пустое название и цена без валюты → поле названия; запроса нет. Список валют: тест F2 T019 «`CURRENCY_CODES` по порядку» заменяется (R-27, C11) — значения пунктов ровно `''`, `EUR`, `USD`, затем `CURRENCY_CODES` без `EUR` и `USD` в исходном порядке; число пунктов `CURRENCY_CODES.length + 1`; значения без повторов; пустой пункт выбран; в форме изменения с `currency: "USD"` выбран `USD`. Тест подписи пункта F2 (R-7) и тест фокуса после «Убрать картинку» не меняются. Тест падает
- [x] T088 Реализовать FR-047, FR-048 в `apps/web/src/components/WishForm.tsx`: поле ссылки, область `role="status"` и миниатюра — перед полем названия; константа `FIELDS` — `url`, `title`, `description`, `price`, `currency`, `store` (фокус на первое поле с ошибкой); `useCurrencyOptions` — `EUR`, `USD`, затем остальные `CURRENCY_CODES`, подпись пункта без изменений. Без `tabindex` и перестановки через CSS. `packages/shared` не меняется. Проверить вид на 360 px (N-UX-01). Тест T087 зелёный; `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1). e2e: утверждение «от порядка полей не зависят» оказалось неверным — `FORM_FIELD_NAMES` в `e2e/link-parsing.spec.ts` проверяет порядок; e2e US3 упал в прогоне T080 и исправлен в T092 (ревью T094, R-E)
- [x] T086 Ревью T083–T085, T087, T088: агент `reviewer` по диффу задач; для T088 — порядок DOM и Tab, фокус на первое поле с ошибкой (N-UX-02). Находки: тест (`test-engineer`) и исправление (`frontend-dev`) до T080

Исправления по ревью T086 (FR-046, R-26): закрыты находки R-1, R-3, R-4, R-5, R-7, R-8. R-1, R-4 — тест и исправление T089, T090; R-3, R-5, R-7, R-8 — правки документов. Находка R-2 — фокус после «Убрать картинку» — закрыта решением человека 2026-12-06 (фокус на поле «Название»; FR-011; `research.md`, R-22, R-27) через T092–T094.

- [x] T089 Дополнить тест `apps/web/src/components/WishForm.test.tsx` (FR-046, R-26) для формы создания и изменения. Не дополняются, W-6 нет, при отправке — ошибка поля ссылки F2, запроса W-2/W-4 нет, в поле — значение без `https:`: `/user@evil.example`, `///user@evil.example`, `/\user@evil.example`, `/shop.example/p`, `\\shop.example`, `//<Tab>/user@evil.example` (табуляция внутри значения), `shop:8080/x`. Дополняется: `127.0.0.1:8080/x` → `https://127.0.0.1:8080/x`. Обрезка: `  https://a.b  ` при уходе из поля — в поле `https://a.b`, тело W-6 с `https://a.b`; `  /user@evil.example  ` — в поле `/user@evil.example`. Тест падает
- [x] T090 Исправить дополнение схемы в `apps/web/src/components/WishForm.tsx` (FR-046, R-26): обрезанное значение записывается в поле при каждой фиксации; значение с ведущим `/` или `\` не дополняется, кроме `//` и третьего символа не `/` и не `\`; правило `@` сохраняется; дополненное значение разбирается `new URL` — ошибка разбора, непустые `username` или `password` → дополнения нет. `packages/shared` и API не меняются. Тесты T083, T089 зелёные; `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1)
- [x] T091 Повторное ревью FR-046 по диффу T089, T090: агенты `security-reviewer` (обходы дополнения: ведущие `/` и `\`, табуляция и перевод строки, имя пользователя и пароль, чужой хост) и `reviewer`. Находки: тест (`test-engineer`) и исправление (`frontend-dev`) до T080
- [x] T092 Изменить тест фокуса после «Убрать картинку» в `apps/web/src/components/WishForm.test.tsx` для формы создания и изменения (FR-011; US3 сценарий 3; `research.md`, R-22): после нажатия «Убрать картинку» фокус — на поле названия (`name="title"`), не на поле «Магазин». Требование изменено решением человека 2026-12-06 (находка R-2 ревью T086): тест меняется, не ослабляется (C11). Также `e2e/link-parsing.spec.ts`: `FORM_FIELD_NAMES` по FR-047 и `toBeFocused` поля названия после «Убрать картинку». Тест падает
- [x] T093 Исправить перенос фокуса после «Убрать картинку» в `apps/web/src/components/WishForm.tsx` (FR-011, R-22): `storeRef` (объявление, вызов `focus()`, `ref` поля «Магазин») заменить ссылкой на поле названия; исправить комментарии около строк 194 и 404 под новое поведение (находка R-D ревью T091). `packages/shared` и API не меняются. Тест T092 зелёный; `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1)
- [x] T094 Ревью T092, T093: агент `reviewer` по диффу задач — фокус после «Убрать картинку» в обеих формах, порядок Tab (FR-011, FR-047, N-UX-02), тест изменён по требованию, не ослаблен (C11). Находки: тест (`test-engineer`) и исправление (`frontend-dev`) до T080
- [x] T080 Финальная проверка (C1, C1a): `pnpm lint && pnpm typecheck && pnpm test && pnpm format:check && pnpm build && pnpm e2e` — код 0; `RUN_PERF=1 pnpm vitest run --project api performance` — пороги R-24; ручной проход `specs/004-link-parsing/quickstart.md`, шаги 1–26, включая шаг 17 на реальном магазине, клавиатурный проход шага 22 (SC-012), Lighthouse шага 23 (SC-009) и проверку журнала `pnpm dev` (FR-043, FR-044, N-PRV-03). Затем агент `architect` отмечает в `specs/004-link-parsing/spec.md` статус `Implemented`
- [x] T081 Дополнить `docs/process-log.md`, раздел F3: «Время» — даты этапов и число запусков субагентов по типам; находки ревью T028, T053, T054, T062, T066, T071, финального ревью T078, ревью T086 и повторного ревью T091 (`reviewer` и `security-reviewer`, принято; находки R-A…R-D, S-1…S-3; S-1 — известное ограничение `research.md`, R-28), ревью T094; решение по фокусу после «Убрать картинку» (R-2 ревью T086); результаты T079, T080; итерации и сбои; результат T073; итоги тестов; расход лимитов e2e; «Что сработало» и выводы для ретро. Обновить статус F3 в `docs/README.md`

### Интеграция с F4 (FR-049, R-29; implement, 2026-12-06)

Решение человека 2026-12-06 по находкам M-1 и M-4 ревью merge F4 в ветку F3 (merge-коммит `dd44d66`): страница вишлиста показывает картинку и магазин как пул; страница выбора желаний — без них. Спека F4 не правится (`specs/003-wishlists/spec.md`, Assumptions). `packages/shared` и API не меняются. M-1, M-4 здесь — находки ревью merge, не находки ревью безопасности плана.

Порядок: T095 и T097 параллельно (разные зоны и файлы); T096 — после T095; T098 — после T096 и T097; затем T099 → T082.

- [x] T095 [P] [US3] Дополнить тест `apps/web/src/pages/WishlistPage.test.tsx` (FR-049; US3 сценарий 6; находка M-1): ответ L-6 с тремя желаниями — с `imageUrl` и `store`; с `imageUrl: null` и `store` (заглушка); желание F2 (`imageUrl: null`, `store: null`, `parseStatus: "not_parsed"`). У каждого — `WishImage` 64 × 64 с `loading="lazy"`, `referrerpolicy="no-referrer"`, `alt=""`; заглушка с `aria-hidden="true"`; ошибка загрузки — заглушка, магазин виден; магазин — текст под названием; у желания F2 магазина нет; кнопка «Исключить» на месте. В `apps/web/src/pages/WishlistAddPage.test.tsx`: ответ L-9 с `imageUrl` и `store` — `<img>`, заглушки и текста магазина нет. Дополнить e2e: `e2e/wishlists.spec.ts` — вишлист admin общей семьи с желанием через W-2 с `imageUrl`, `store`, `parseStatus` (`e2e/support/wishes.ts`) и желанием без картинки: миниатюра и магазин видны, запрос картинки без `Referer` (обработчик `page.route`, как T061), `route.abort()` — заглушка, магазин виден; страница выбора — без `<img>`; `e2e/a11y.spec.ts` — `/wishlists/:wishlistId` с картинкой и заглушкой; `e2e/mobile.spec.ts` — `/wishlists/:wishlistId` с миниатюрой и длинным магазином при 360 px без горизонтальной прокрутки. Созданные вишлисты удаляются в конце сценария (`deleteWishlistsViaApi`). Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6. Тесты падают
- [x] T096 [US3] Показать миниатюру `WishImage` и магазин в строке `apps/web/src/pages/WishlistPage.tsx` (FR-049, R-29): параметры, класс миниатюры и класс магазина — как в `PoolPage.tsx`; стили строки пула переиспользуются (`apps/web/src/styles.css`), новых стилей — только если без них ломается строка с кнопкой «Исключить» на 360 px. `WishlistAddPage.tsx` не меняется. Новых строк UI нет; если появятся — ключи в `ru.json` и `en.json` вместе (C15). Проверить вид на 360 px (N-UX-01). Тесты T095 зелёные; `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1)
- [x] T097 [P] [US3] Дополнить тесты API `apps/api/src/modules/wishlists/wishes.test.ts` (L-6) и `apps/api/src/modules/wishlists/pool.test.ts` (L-9) (FR-049; находка M-4): желание с `imageUrl`, `store` и `parseStatus: "success"` (`createWish` из `apps/api/src/test/factories.ts`) — в ответе ровно эти значения; желание F2 — `imageUrl: null`, `store: null`, `parseStatus: "not_parsed"`; ответ проходит `wishlistWishesResponseSchema` и `wishlistPoolResponseSchema`. Реализация уже есть: падение подтверждается временной поломкой выборки полей в `apps/api/src/modules/wishlists/` с откатом; результат — в отчёте (конституция III, P-8). Если тест падает без поломки — находка: исправление `backend-dev` до T098
- [x] T098 Ревью T095–T097: агент `reviewer` по диффу задач — FR-049 выполнен, вид строки вишлиста совпадает с пулом, `WishlistAddPage` без картинки и магазина, тесты не ослаблены (C11). Агент `security-reviewer` — только если дифф меняет CSP, `WishImage` или политику `Referer` (ADR-008, C24). Находки: тест (`test-engineer`) и исправление (владелец зоны)
- [x] T099 Повторная проверка (C1, C1a): `pnpm lint && pnpm typecheck && pnpm test && pnpm format:check && pnpm build && pnpm e2e` — код 0; ручной проход `quickstart.md`, шаг 27. Результат — оркестратору для `docs/process-log.md`, F3

### Выпуск

- [x] T082 Описание PR `004-link-parsing` → `main` по `docs/style-guide.md`: состав F3, включая показ картинки и магазина в вишлисте F4 (FR-049, R-29), ссылки на спеку и задачи, ADR-008; ⚠️ шесть принятых рисков `research.md`, R-25, с условиями пересмотра и ограничение dev-окружения L-2 (P-5, DoD); новые зависимости `htmlparser2`, `html-encoding-sniffer`; переменная `LINK_PARSE_ALLOW_LOOPBACK` в Railway не задаётся; результаты гейтов 2 и 3; раздел «После мержа» для `/release`: через месяц после выпуска посчитать по журналу Railway долю записей `link_parse` с `outcome: "success"` (SC-003, цель ≥ 70%) и долю `reason: "too_large"` (R-25); результат — в `docs/process-log.md`, F3

---

## Phase: запасной разбор (US6, 2026-12-26)

- [x] T110 [US6] Тесты: `apps/api/src/outbound/page-reader.test.ts`, `apps/api/src/modules/link-parse/assist.test.ts` (FR-050…FR-055)
- [x] T111 [US6] Реализация: `apps/api/src/outbound/page-reader.ts`, `apps/api/src/modules/link-parse/assist.ts`, `parse.ts`, `routes.ts`, `ANTHROPIC_API_KEY` в `config.ts` и `server.ts`
- [x] T112 [US6] Проверка на проде с ключом: три ссылки владельца, записи `link_parse`
- [x] T113 [US1] Нижняя цена диапазона `AggregateOffer.lowPrice` (FR-056): `apps/api/src/modules/link-parse/extract.ts`, `extract.test.ts`
- [x] T114 [US5] Код ответа сайта `httpStatus` в записи `link_parse` (FR-043, R-20): `apps/api/src/outbound/safe-fetch.ts`, `apps/api/src/modules/link-parse/parse.ts`, `logging.test.ts`
- [x] T115 [US6] Цена с запятой, знак валюты, название из адреса, `assist.price` в журнале (FR-053, FR-055): `apps/api/src/outbound/page-reader.ts`, `apps/api/src/modules/link-parse/assist.ts`
- [x] T116 [US6] Проверка T115 на проде: цена IKEA, название `themindgames.com`. Журнал 2026-12-27: IKEA — все поля, одна попытка; шахматы — название

## Dependencies & Execution Order

### Phase Dependencies

| Фаза                       | Зависит от | Блокирует |
| -------------------------- | ---------- | --------- |
| 1. Setup                   | —          | 2         |
| 2. Foundational            | 1          | 3–7       |
| 3. US2 Безопасная загрузка | 2          | 4         |
| 4. US1 Автозаполнение      | 3          | 5–7       |
| 5. US3 Картинка и магазин  | 4          | —         |
| 6. US4 Смена ссылки        | 4          | —         |
| 7. US5 Метрика             | 4          | —         |
| 8. Polish                  | 4–7        | —         |

### User Story Dependencies

- **US2** — первая история после основы: `safeFetch` нужен W-6 (`plan.md`, «Порядок реализации», шаг 4). Без US1 у неё нет роута: сценарии US2 на уровне W-6 и формы проверяются в Phase 4.
- **US1** зависит от US2: W-6 вызывает только `safeFetch`.
- **US3, US4, US5** зависят от US1 (W-6, разбор в форме, `WishImage`); друг от друга не зависят.
- T002 — первая задача основы; расхождение контрактного теста с `research.md` останавливает работу до решения на plan.
- Ревью безопасности US1 + US2 (T054) — до начала Phase 5: находки в `outbound/` и `link-parse/` меняют основу следующих историй.

### Within Each User Story

1. Тесты пишутся и падают.
2. API: `outbound/` → `charset`, `extract`, `sanitize` → `parse` → роут → регистрация в `app.ts`.
3. Web: запрос W-6, компоненты, страницы и ключи i18n.
4. e2e.
5. Ревью `reviewer`; после Phase 4 — также `security-reviewer`.

### Parallel Opportunities

- Фаза 2: T002, затем T003; тесты контракта T004, T005 и тесты T008, T014, T016 — параллельно с ними; T012 — после T006 и T011; T013 — после T010 и T012.
- Фаза 3: T018, T019, T022, T023 параллельно; T020 и T021 — после T019, параллельно друг другу; T026, T027 — параллельно с T024, T025.
- Фаза 4: тесты T029–T032, T034–T040 параллельно; T033 — после T019; реализация API T041–T043 параллельно, затем T044, T045; web T047–T049 параллельно с API: web проверяется на заглушках `fetch`.
- После Phase 4: US3, US4, US5 идут волнами P-7 — одна волна тестов (T055–T057, T063, T067, T068), одна волна реализации (`frontend-dev`: T058–T060, T064; `backend-dev`: T069, T070), одна волна e2e (T061, T065). Общие файлы — `apps/web/src/components/WishForm.tsx`, `WishForm.test.tsx`, `ru.json`, `en.json`, `e2e/link-parsing.spec.ts`, `apps/api/src/modules/link-parse/parse.ts`.
- Тесты API в одном worktree запускает один агент: параллельно идут пары «API + web», а не две API-задачи.
- Фаза 8: T072–T074 параллельно; T075 — после T074; T083 → T084 → T085 → T087 → T088 → T086 → T089 → T090 → T091 → T092 → T093 → T094 → T080 → T081 последовательно; затем T095 и T097 параллельно, T096 — после T095, T098 — после T096 и T097, затем T099 → T082.

## Parallel Example: User Story 1

```text
Task: "Тест apps/api/src/modules/link-parse/charset.test.ts"
Task: "Тест apps/api/src/modules/link-parse/extract.test.ts"
Task: "Тест apps/api/src/modules/link-parse/sanitize.test.ts"
Task: "Тест apps/api/src/modules/link-parse/parse.test.ts"
Task: "Тест apps/api/src/modules/link-parse/access.test.ts"
Task: "Тест apps/api/src/modules/link-parse/forbidden.test.ts"
Task: "Тест apps/web/src/api/link-parse.test.ts"
Task: "Тест apps/web/src/components/WishImage.test.tsx"
Task: "Тест apps/web/src/components/WishForm.test.tsx"
Task: "Тест apps/web/src/pages/WishCreatePage.test.tsx"
Task: "Тест apps/api/src/security-headers.test.ts"
```

## Parallel Example: User Story 2

```text
Task: "Тест apps/api/src/outbound/address-policy.test.ts"
Task: "Помощник apps/api/src/test/link-pages.ts"
Task: "Тест apps/api/src/outbound/outbound-only.test.ts"
Task: "Тест apps/api/src/observability/sentry-options.test.ts"
```

## Implementation Strategy

### MVP First

1. Фазы 1–2: контрактный тест библиотек и платформы, контракт, столбцы `wish`, конфигурация.
2. Фаза 3 (US2) + фаза 4 (US1): SSRF-клиент, W-6, форма создания с разбором — минимальный выпускаемый результат. Обе истории P1. Разбор без US2 не выпускается: W-6 без SSRF-клиента открывает доступ к внутренней сети и БД (конституция V, N-SEC-08…11).
3. Ревью безопасности US1 + US2 (T054) — до фазы 5.
4. Остановка и проверка: AC-1…AC-8, AC-10, AC-12, AC-16.
5. PR не создаётся без US5: запись `link_parse`, причины `internal` уровня `error` и обнаружение `remoteAddress` — в T069.

### Incremental Delivery

| Шаг | Истории   | Проверяется                                                    |
| --- | --------- | -------------------------------------------------------------- |
| 1   | US2 + US1 | AC-1…AC-8, AC-10, AC-12, AC-16; гейт 3 после US1 + US2         |
| 2   | US3       | AC-9, AC-15; FR-017, FR-018                                    |
| 3   | US4       | AC-13, AC-14; ✅ Q-32                                          |
| 4   | US5       | AC-11, SC-008                                                  |
| 5   | Polish    | SC-009…SC-012, N-PRV-03, N-PERF-03, гейты 2 и 3, ручной проход |
| 6   | US3 + F4  | FR-049; находки M-1, M-4 ревью merge F4 (T095–T099)            |

Исполнение — субагенты под оркестратором. Внутри истории: `test-engineer` → `backend-dev` и `frontend-dev` параллельно → e2e (`test-engineer`) → `reviewer`.

## Покрытие находок ревью безопасности плана

| Находка | Уровень | R                      | Тесты                        | Реализация             |
| ------- | ------- | ---------------------- | ---------------------------- | ---------------------- |
| H-1     | High    | R-3, R-8, R-23; FR-045 | T002 (4), T020, T034         | T025, T044             |
| M-1     | Medium  | R-20, R-23             | T002 (5), T023, T068         | T027, T070, T078       |
| M-2     | Medium  | R-8, R-10, R-23        | T002 (`zlib`), T021          | T025                   |
| M-3     | Medium  | R-6, R-17              | T004, T012, T031             | T006, T043             |
| M-4     | Medium  | R-20, R-23             | T067, T072                   | T025, T044, T069, T078 |
| M-5     | Medium  | R-17, R-25             | T037, T040, T055, T056, T061 | T046, T048, T078       |
| M-6     | Medium  | R-8, R-23              | T020                         | T025                   |
| L-1     | Low     | R-23                   | T022                         | T026                   |
| L-2     | Low     | R-12                   | T014                         | T015, T045             |
| L-3     | Low     | R-6                    | T018                         | T024                   |
| L-4     | Low     | R-8                    | T020                         | T025                   |
| L-5     | Low     | R-15                   | T002 (1), T031               | T043                   |
| L-6     | Low     | R-3                    | T034                         | T044                   |

M-5 — обязательство ADR-008 (C24): CSP не шире `https:`, `referrerpolicy="no-referrer"`; запрет загрузки картинки на экранах только для бронирующего — ревью F5 и F6.

## Покрытие требований

| Требования                     | Задачи                                                                  |
| ------------------------------ | ----------------------------------------------------------------------- |
| FR-001, FR-003…FR-007          | T038, T039, T049, T051                                                  |
| FR-002                         | T063, T064, T065                                                        |
| FR-008                         | T033                                                                    |
| FR-009, FR-010                 | T012, T039, T051, T083, T085                                            |
| FR-011, FR-012                 | T004, T012, T038, T057, T060, T061, T092, T093, T094                    |
| FR-013                         | T031, T032, T033                                                        |
| FR-014, FR-015                 | T004, T012, T038, T063, T064, T065                                      |
| FR-016…FR-019                  | T037, T055, T056, T058, T059, T061                                      |
| FR-020                         | T008, T012, T055                                                        |
| FR-021…FR-024, FR-026          | T030, T031, T032, T033                                                  |
| FR-025 (хост картинки, H2)     | T004, T012, T031, T033                                                  |
| FR-027                         | T033, T052, T067                                                        |
| FR-028…FR-036                  | T018, T020, T021, T033                                                  |
| FR-037, SC-002                 | T033, T080                                                              |
| FR-038…FR-040                  | T034, T035, T052                                                        |
| FR-045                         | T034, T044                                                              |
| FR-046                         | T083, T084, T085, T089, T090, T091, T080 (`quickstart.md`, шаги 24, 25) |
| FR-047, FR-048                 | T087, T088, T080 (`quickstart.md`, шаг 26)                              |
| FR-049                         | T095, T096, T097, T098, T099 (`quickstart.md`, шаг 27)                  |
| FR-041, C13, I-8               | T004, T005, T012, T033                                                  |
| FR-042                         | каждая задача web, `apps/web/src/i18n/index.test.ts`                    |
| FR-043, FR-044, SC-003, SC-008 | T067, T069, T072, T080                                                  |
| I-5, I-6                       | T004, T012                                                              |
| I-7                            | T012, T022                                                              |
| N-SEC-13                       | T034                                                                    |
| N-BAK-03                       | T008, T010                                                              |
| ADR-008, C24                   | T037, T040, T046, T056, T095                                            |
| R-12, DoD P-4                  | T014, T015                                                              |
| P-1 (контрактный тест)         | T002                                                                    |
| SC-001                         | T080 (вручную, `quickstart.md`, шаг 1)                                  |
| SC-004, SC-005                 | T020, T031, T033, T052                                                  |
| SC-006, SC-007                 | T038, T051, T063                                                        |
| SC-009                         | T061, T080 (Lighthouse)                                                 |
| SC-010                         | T073                                                                    |
| SC-011                         | T075, T080, T095, T099                                                  |
| SC-012                         | T038, T074, T080                                                        |
| Гейты конституции 2 и 3        | T054, T078, T079                                                        |
| Принятые риски R-25 (P-5)      | T082                                                                    |
