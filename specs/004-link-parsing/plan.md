# Implementation Plan: F3 · Разбор ссылок

**Branch**: `004-link-parsing` | **Date**: 2026-12-05, правки 2026-12-06 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/004-link-parsing/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

Пользователь вставляет ссылку в форму желания; API загружает страницу SSRF-защищённым клиентом и возвращает название, цену с валютой, картинку и магазин; форма заполняет пустые поля, пользователь сохраняет желание (FR-001…044, R-WSH-02, R-WSH-03).

Подход: роут W-6 `POST /api/wishes/parse` без записи в БД; сбой — `200 { status: "failed" }`, один ответ на все причины. SSRF-клиент на встроенных `node:http`/`node:https`: DNS через `dns.promises.Resolver` (c-ares, с отменой), проверка адресов по `net.BlockList`, проверка в `createConnection` до открытия сокета, редиректы вручную, предел одновременных разборов. Желание получает `image_url`, `store`, `parse_status` expand-миграцией. CSP `img-src https:` — ADR-008, принят.

| Решение                                                                                                               | Запись                 |
| --------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `POST /api/wishes/parse`, `wishPool.edit`, лимит `limitByUser(30, '1 minute')`, ≤ 16 разборов одновременно            | `research.md`, R-1…R-3 |
| Сбой — `200 { status: "failed" }`; `success` = найдены название и картинка                                            | R-4                    |
| `parse_status` присылает форма; желания F2 — `not_parsed`                                                             | R-5                    |
| Запрещённые адреса: список IPv4 IANA, IPv6 только из `2000::/3`                                                       | R-7                    |
| DNS — `Resolver` c-ares с `cancel()`; `lookup` без DNS + проверка в `createConnection`; `remoteAddress` — обнаружение | R-8                    |
| Тело — только `stream.pipeline` с общим `AbortSignal`                                                                 | R-10                   |
| Sentry: `tracePropagationTargets: []`, `ignoreOutgoingRequests`; ошибки в журнал — `{ type, code }`                   | R-20                   |
| Обход loopback — `LINK_PARSE_ALLOW_LOOPBACK`, только `127.0.0.1`, запрещён в production                               | R-12                   |
| `htmlparser2` + `html-encoding-sniffer`; Open Graph и JSON-LD `Product`                                               | R-13, R-14             |
| `imageUrl` — `https`, хост-имя; одна схема для W-6, W-2, W-4                                                          | R-17                   |
| Разбор — при вставке, потере фокуса и отправке формы                                                                  | R-21                   |
| CSP `img-src 'self' data: https:` — ADR-008, принят 2026-12-06                                                        | R-19                   |

## Technical Context

**Language/Version**: TypeScript 6.0 (ESM), Node.js 26

**Primary Dependencies**: Fastify 5 + `fastify-type-provider-zod` 7, zod 4.6, `@fastify/rate-limit` 11, Drizzle ORM; React 19, TanStack Query 5, i18next. Новые: `htmlparser2` 12 (API подтверждено через Context7), `html-encoding-sniffer` 7 (сверен по npm и README) — `apps/api` (`research.md`, «Новые зависимости»). Для US6 — `@anthropic-ai/sdk` 1.25 (ADR-020). HTTP-клиент, DNS, диапазоны адресов, распаковка, кодировки — встроенные модули Node

**Storage**: PostgreSQL 17; таблица `wish` — три новых столбца, миграция `apps/api/drizzle/0004_mushy_havok.sql` (`data-model.md`)

**Testing**: Vitest — `shared` (схемы F3, правила согласованности), `api` (`app.inject()`, локальный сервер страниц на `127.0.0.1`, подменённый DNS, контрактный тест библиотек и платформы), `web` (Testing Library + jsdom); e2e — Playwright с фикстурой сервера страниц и `page.route` для картинок; производительность — `RUN_PERF=1`

**Target Platform**: Linux-сервер (Railway, один сервис, ADR-002); исходящие запросы API к сайтам магазинов по IPv4/IPv6; браузеры N-UX-03 — `loading="lazy"`, `referrerpolicy`

**Project Type**: web-application — монорепо `apps/api`, `apps/web`, `packages/shared`

**Performance Goals**: W-6 ≤ 6 с, включая сбой, с запасным разбором — ≤ 26 с (FR-037, SC-002); W-1, W-3 с новыми полями p95 ≤ 300 мс на 150 000 желаний (SC-010); LCP пула из 50 желаний с картинками ≤ 2,5 с на 4G (SC-009)

**Constraints**: SSRF N-SEC-08…11 (FR-028…FR-036); права только в `authz` до любого исходящего запроса (C12, C19); полей брони нет (C13); полного адреса ссылки нет в журнале и Sentry (FR-044, C14); тесты без интернета; `Origin` на W-6 (N-SEC-13); от 360 px (N-UX-01); `ru` и `en` (C15); expand-миграция (N-BAK-03)

**Scale/Scope**: ≤ 50 одновременных пользователей × 30 разборов / мин; 1 новый роут, 2 изменённых тела, 3 столбца, 0 новых таблиц, 1 переменная окружения, 1 принятый ADR (ADR-008)

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

| Принцип или правило                         | Статус            | Как выполняется                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Спека раньше кода                        | ✅                | Спека из утверждённого брифа; TBD спеки закрыты в `research.md` без изменения FR; ✅ Q-F3-1 → А уточняет FR-021 (только Open Graph и JSON-LD), AC-3 без изменений; Q-F3-1…Q-F3-3 и решения M1, M3 `/speckit-analyze` — в Clarifications спеки                                                                                                               |
| II. Трассируемость                          | ✅                | W-6 и изменения W-2/W-4 ссылаются на FR; решения research — на FR, N-, ✅ Q-, ADR                                                                                                                                                                                                                                                                           |
| III. Тесты раньше реализации                | ✅                | Порядок: тест по AC → реализация. Ячейка `wishPool.edit` для W-6 — тест с подменой `assertCan`; инварианты I-5…I-8 — тесты схем и API                                                                                                                                                                                                                       |
| III, P-1. Контрактный тест новой библиотеки | ✅ Запланирован   | `htmlparser2`, `html-encoding-sniffer`, поведение Node (`BlockList`, `lookup`, `Resolver.cancel()` и `scrypt` при висящем DNS, прокси, `zlib`, `TextDecoder`), заголовки трассировки и breadcrumbs `@sentry/node` — первая задача фазы основы: тест пишется до установки пакетов и падает на импорте, затем `backend-dev` добавляет зависимости (R-23, C10) |
| IV. Контракт первым                         | ✅                | `contracts/api.md` фиксируется здесь; `packages/shared/src/wishes/` вносит `architect` первой задачей после контрактного теста                                                                                                                                                                                                                              |
| V. Права только в `authz`                   | ✅                | W-6: `requireActor` → `assertCan(actor, 'wishPool.edit')` до DNS и запроса; W-2/W-4 — механизм F2 без изменений                                                                                                                                                                                                                                             |
| V. Фильтр по `family_id`                    | ✅                | Новые столбцы — в таблице с `family_id`; запросы — в области `ownPool` (C5). W-6 данных семьи не читает                                                                                                                                                                                                                                                     |
| V. Брони — на уровне сериализации           | ✅                | `wishSchema` и `linkParseResultSchema` без полей брони (C13, FR-041)                                                                                                                                                                                                                                                                                        |
| V. Внешние URL                              | ✅                | Только `apps/api/src/outbound/`; проверка адреса до DNS, после DNS и в `createConnection` до сокета; статический тест и ESLint запрещают сетевые модули и глобалы вне него (R-6…R-12, R-23)                                                                                                                                                                 |
| V. Секреты, токены, email вне логов         | ✅                | Запись `link_parse` без адреса ссылки; ошибки — только `{ type, code }`; Sentry без breadcrumbs и заголовков трассировки исходящих запросов (R-20)                                                                                                                                                                                                          |
| V, P-2. Логгер сторонней библиотеки         | ✅ Не применяется | `htmlparser2`, `html-encoding-sniffer` не пишут в журнал; тест журнала проверяет и `console`                                                                                                                                                                                                                                                                |
| VI. Простота                                | ✅                | 2 зависимости с обоснованием; HTTP-клиент и диапазоны — встроенные модули; без таблиц попыток, без прокси картинок, без нового действия `authz`                                                                                                                                                                                                             |
| VI. Архитектурное изменение — через ADR     | ✅                | CSP `img-src` — ADR-008, принят 2026-12-06 (✅ Q-F3-2); правило C24 в `CLAUDE.md`                                                                                                                                                                                                                                                                           |
| VII. Границы модулей                        | ✅                | Контракт и его тесты (`packages/shared`) — `architect`; API, миграция, зависимости — `backend-dev`; web — `frontend-dev`; тесты `apps/**` и e2e — `test-engineer`                                                                                                                                                                                           |
| VIII. Интерфейс                             | ✅                | Ключи `wishes.form.*`, `wishes.view.store` в `ru` и `en`; 360 px; индикатор в `role="status"`                                                                                                                                                                                                                                                               |
| IX. Документация                            | ✅                | Артефакты по `docs/style-guide.md`                                                                                                                                                                                                                                                                                                                          |
| Гейт 3, P-3. `security-reviewer`            | ✅ Запланирован   | Разбор ссылок — в списке гейта 3: ревью плана до tasks, после User Story 1 + User Story 2 (SSRF-клиент и W-6) и перед PR                                                                                                                                                                                                                                    |
| DoD, P-4. Переменные окружения              | ✅                | `LINK_PARSE_ALLOW_LOOPBACK=true` при `NODE_ENV=production`, `RAILWAY_ENVIRONMENT_ID` или `WEB_DIST_DIR` — ошибка при старте; тест на каждое правило (R-12)                                                                                                                                                                                                  |
| DoD, P-5. Принятый риск                     | ✅                | 6 рисков `research.md`, R-25, приняты 2026-12-06 (✅ Q-F3-3); называются в описании PR                                                                                                                                                                                                                                                                      |
| DoD. Миграции обратно совместимы            | ✅                | `0004_mushy_havok` только добавляет столбцы; правил между столбцами в БД нет (`data-model.md`, «Миграция»)                                                                                                                                                                                                                                                  |

**Повторная проверка после Phase 1** (2026-12-06, после ревью безопасности плана и решений человека): нарушений конституции нет. Находки H-1, M-1…M-6, L-1…L-6 внесены в `research.md` и `contracts/api.md`; сводка — раздел «Правки по ревью безопасности плана» этого документа. Гейт пройден.

**Проверка после `/speckit-analyze`** (2026-12-06): D1 (III) — контрактный тест пишется до установки зависимостей и падает (`tasks.md`, T002, T003); H1, H2 — FR-045 и расширенный FR-025 в спеке. Нарушений нет.

## Project Structure

### Documentation (this feature)

```text
specs/004-link-parsing/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── api.md
├── checklists/
│   └── requirements.md
└── tasks.md             # создаёт /speckit-tasks
```

### Source Code (repository root)

```text
packages/shared/src/wishes/
├── schemas.ts                   # + wishImageUrlSchema, wishStoreSchema, parseStatusSchema, isAllowedHostName,
│                                #   isAllowedImageUrl (без модулей Node); wishInputSchema, wishSchema с полями F3 (R-17, R-18)
├── link-parse.ts                # linkParseRequestSchema, linkParseResultSchema с правилом исхода (R-1, R-4)
├── rules.ts                     # внутренние правила полей для schemas.ts и link-parse.ts: цена, управляющие символы, URL; не реэкспортируется
└── *.test.ts                    # границы WishImageUrl, WishStore, ParseStatus; согласованность; ответ W-6

apps/api/
├── package.json                 # + htmlparser2, html-encoding-sniffer (C10: после падающего контрактного теста)
├── drizzle/0004_mushy_havok.sql # ALTER TABLE wish ADD COLUMN image_url, store, parse_status (pnpm db:generate)
└── src/
    ├── app.ts                   # + linkParseRoutes; AppDeps.resolveHost (тесты передают через createTestApp); warn обхода
    ├── config.ts                # + LINK_PARSE_ALLOW_LOOPBACK, запрет при NODE_ENV=production, RAILWAY_ENVIRONMENT_ID, WEB_DIST_DIR (R-12)
    ├── security-headers.test.ts # img-src https: (ADR-008)
    ├── observability/
    │   ├── sentry-options.ts    # tracePropagationTargets: [], httpIntegration без исходящих (R-20, M-1)
    │   ├── sentry-outbound.contract.test.ts  # P-1: Sentry не шлёт заголовки трассировки (R-23)
    │   └── scrub.test.ts        # data breadcrumbs удаляется; scrub.ts без изменений (R-20)
    ├── plugins/security-headers.ts  # img-src https: (ADR-008, R-19)
    ├── types/html-encoding-sniffer.d.ts  # объявление типов библиотеки
    ├── db/schema/wish.ts        # + imageUrl, store, parseStatus, ограничения (data-model.md)
    ├── outbound/                # единственный исходящий HTTP-клиент (конституция V)
    │   ├── address-policy.ts    # R-6, R-7: проверка адреса ссылки, BlockList
    │   ├── safe-fetch.ts        # R-8…R-11: Resolver, Agent.createConnection, remoteAddress, редиректы, pipeline
    │   ├── outbound-only.test.ts  # статический тест: сетевые модули и глобалы только в outbound/ (R-23, L-1)
    │   ├── safe-fetch-resilience.test.ts  # M-2: битое сжатие, обрывы
    │   └── *.test.ts
    ├── modules/link-parse/
    │   ├── routes.ts            # W-6: requireActor → assertCan → parse; лимит (R-1…R-3)
    │   ├── parse.ts             # исход, предел 16 (FR-045), журнал link_parse (R-3, R-4, R-20)
    │   ├── charset.ts           # R-13
    │   ├── extract.ts           # Open Graph, JSON-LD Product (R-14)
    │   ├── sanitize.ts          # toPlainText, границы полей, магазин (R-15, R-16)
    │   ├── contract.test.ts     # P-1: библиотеки и платформа — первая задача
    │   ├── forbidden.test.ts    # C19: частичный мок assertCan
    │   └── *.test.ts
    ├── modules/wishes/
    │   └── repository.ts        # + новые столбцы в INSERT, UPDATE, SELECT; no-outbound.test.ts без изменений
    ├── test/
    │   ├── link-pages.ts        # локальный сервер страниц на 127.0.0.1:0
    │   ├── link-pages.test.ts   # тест помощника
    │   └── factories.ts         # createWish с imageUrl, store, parseStatus
    └── performance.test.ts      # W-1, W-3, W-2, W-4 с картинкой и магазином (R-24)

apps/web/src/
├── api/
│   ├── client.ts                # + signal в ApiFetchInit
│   └── link-parse.ts            # запрос W-6
├── components/
│   ├── WishForm.tsx             # фиксация ссылки, разбор, индикатор, миниатюра, «Убрать картинку», «Магазин» (R-21)
│   └── WishImage.tsx            # картинка с заглушкой, lazy, no-referrer (R-22)
├── pages/
│   ├── PoolPage.tsx             # миниатюра или заглушка, магазин
│   ├── WishPage.tsx             # картинка, магазин
│   ├── WishCreatePage.test.tsx  # imageUrl, store, parseStatus в W-2; WishCreatePage.tsx без изменений
│   └── WishEditPage.test.tsx    # начальные значения F3 и sourceUrl в форме, W-4; WishEditPage.tsx без изменений
├── styles.css                   # заглушка картинки, миниатюра 64 px
└── i18n/locales/                # ru.json, en.json: wishes.form.*, wishes.view.store

e2e/
├── support/link-pages.ts        # фикстура сервера страниц; запуск отдельно для ручной проверки
├── support/shared-family.ts     # + storageState двух участников для сценариев разбора
├── support/wishes.ts            # + imageUrl, store, parseStatus в W-2
├── link-parsing.spec.ts         # AC-1…AC-7, AC-9, AC-12…AC-16; AC-8 — форма при 429 через page.route
├── shared-family.setup.ts       # + два участника для сценариев разбора (2 × E-10)
├── a11y.spec.ts                 # + форма с индикатором и сообщением о сбое, пул с картинками
└── mobile.spec.ts               # + пул с миниатюрами, форма с миниатюрой при 360 px

eslint.config.js                 # no-restricted-imports, no-restricted-globals для apps/api/src вне outbound/ (L-1)
playwright.config.ts             # webServer.env: LINK_PARSE_ALLOW_LOOPBACK=true
.env.example                     # + LINK_PARSE_ALLOW_LOOPBACK= (только локальные e2e)
```

Тесты лежат рядом с кодом: `*.test.ts`, `*.test.tsx`.

**Structure Decision**: существующее монорепо из ADR-001. Новые каталоги — `apps/api/src/outbound` (единственный исходящий клиент, конституция V) и `apps/api/src/modules/link-parse`. Модуль `modules/wishes` исходящих запросов не получает: `no-outbound.test.ts` F2 действует без изменений. Механизмы F1/F2 переиспользуются: `registerOriginCheck`, `limitByUser`, конверт ошибок, `requireActor`, `assertCan`, `ownPool`, `FormField`.

## Порядок реализации

| Шаг | Содержание                                                                                                                                                                                                       | Задачи     | Зависит от |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---------- |
| 0   | ✅ Решения человека Q-F3-1…Q-F3-3; ✅ ревью плана `security-reviewer` (2026-12-06); ✅ `/speckit-analyze`                                                                                                        | —          | —          |
| 1   | Контрактный тест библиотек и платформы (P-1) до установки зависимостей, затем зависимости; при расхождении — возврат на plan                                                                                     | T002, T003 | 0          |
| 2   | Контракт в `packages/shared` с тестами схем                                                                                                                                                                      | T004–T007  | 1          |
| 3   | Миграция `0002`, `wish.ts`, репозиторий F2 с новыми столбцами; `config.ts` с `LINK_PARSE_ALLOW_LOOPBACK`; `signal` в клиенте web                                                                                 | T008–T017  | 2          |
| 4   | User Story 2: `outbound/` — проверка адреса, SSRF-клиент, статический тест и ESLint, опции Sentry M-1; тесты AC-5, AC-6, DNS rebinding на уровне клиента                                                         | T018–T028  | 3          |
| 5   | User Story 1: W-6 (кодировка, извлечение, санитизация, исход, предел FR-045, лимит), CSP `img-src` (ADR-008), `WishImage`, форма создания с разбором; сценарии US2 на уровне W-6 и формы; e2e US1 и US2          | T029–T052  | 4          |
| 6   | `security-reviewer` по US1 + US2 (гейт 3, P-3)                                                                                                                                                                   | T054       | 5          |
| 7   | User Story 3: пул, страница желания, «Убрать картинку»; e2e US3                                                                                                                                                  | T055–T062  | 6          |
| 8   | User Story 4: форма изменения — смена и удаление ссылки; e2e US4                                                                                                                                                 | T063–T066  | 6          |
| 9   | User Story 5: журнал `link_parse`, очистка breadcrumbs Sentry                                                                                                                                                    | T067–T071  | 6          |
| 10  | Polish: журнал W-6 и W-2/W-4, производительность, a11y, 360 px, размер сборки, `CLAUDE.md`; финальное ревью `security-reviewer`, затем `reviewer`; `/verify-spec`; финальная проверка; `docs/process-log.md`; PR | T072–T082  | 7–9        |

- Исполнители — субагенты `.claude/agents` по зонам конституции VII.
- Шаги 7, 8, 9 независимы; выполняются волнами «тесты → реализация → e2e», один агент на зону (`docs/plan.md`, 4.1, P-7). e2e — в каждой истории; `reviewer` — после каждой истории.
- US5 входит в тот же PR, что US1 и US2: до шага 9 нет записи `error` для причины `internal` и обнаружения `remoteAddress` (R-8, R-20).
- Тесты API в одном worktree запускает один агент (`CLAUDE.md`, «Тесты»).
- Шаг 4 раньше шага 5: W-6 не появляется без SSRF-клиента; разбор не вызывает сеть мимо `outbound/`.

## Риски

| Риск                                                                   | Митигация                                                                                                                                                                                          |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Обход проверки адреса: адрес в ссылке, второе разрешение имени, прокси | `lookup` без DNS; проверка `options` в `createConnection` собственного агента до открытия сокета; `remoteAddress` — только обнаружение: для HTTPS ClientHello уже ушёл; тесты на каждый путь (R-8) |
| Висящий DNS занимает пул потоков libuv и останавливает вход и БД       | `Resolver` c-ares вне пула, `cancel()` по сроку; предел одновременных разборов (R-3, R-8)                                                                                                          |
| Ошибка потока тела роняет процесс                                      | Только `stream.pipeline` с общим `AbortSignal`; тесты на битое сжатие и обрывы (R-10)                                                                                                              |
| Заголовки трассировки Sentry уходят магазинам                          | `tracePropagationTargets: []`, `ignoreOutgoingRequests`; контрактный тест (R-20)                                                                                                                   |
| Забытый служебный диапазон IPv6                                        | IPv6 только из `2000::/3`; таблица тестов на каждый блок (R-7)                                                                                                                                     |
| Новый код обращается в сеть мимо `safe-fetch`                          | Статический тест сетевых модулей по `apps/api/src` (R-23)                                                                                                                                          |
| Полный адрес ссылки в журнале или Sentry                               | Ссылка только в теле `POST`; ошибки — `{ type, code }`, исходный объект ошибки в логгер не передаётся; breadcrumbs без исходящих запросов (R-20)                                                   |
| Обход loopback включён в проде                                         | Ошибка конфигурации при старте; только `127.0.0.1` (R-12)                                                                                                                                          |
| Поздний ответ разбора меняет сохранённое желание                       | Номер запуска, отмена запроса после успешного сохранения и при размонтировании; тесты web (R-21)                                                                                                   |
| `parseStatus`, `imageUrl` присылает клиент                             | Проверка формата и согласованности схемой; метрика — из журнала сервера (R-5, R-17)                                                                                                                |
| Обновление `htmlparser2`, `html-encoding-sniffer` меняет поведение     | Контрактный тест (R-23)                                                                                                                                                                            |
| ⚠️ Принятые риски R-25                                                 | Условия пересмотра — `research.md`, R-25                                                                                                                                                           |

## Решения человека

Решения 2026-12-06; открытых вопросов нет.

- ✅ Q-F3-1 → А: название — только из Open Graph и JSON-LD; `<title>` и `twitter:title` не используются; страница только с `<title>` — сбой. FR-021 уточнён: Open Graph и schema.org JSON-LD, микроданные `itemprop` не читаются; AC-3 без изменений (`research.md`, R-14).
- ✅ Q-F3-2 → А: ADR-008 принят с правками ревью безопасности: пересмотр — F5 и F6; адрес картинки владельца — побочный канал факта брони (C13), экраны только для бронирующего (F6) не загружают картинку без отдельного решения; хост картинки — правила имени R-6 целиком по приведённому `URL.hostname`; уточнён риск внутренней сети зрителя (`docs/adr.md`, ADR-008; `research.md`, R-17).
- ✅ Q-F3-3 → А: шесть рисков `research.md`, R-25, приняты; риск «имя картинки с внутренним адресом» — в уточнённой формулировке, пересмотр — F5 или F6.

## Правки по ревью безопасности плана

Ревью `security-reviewer`, 2026-12-06. Low исполняются задачами implement.

| Находка | Уровень | Правка                                                                                                       | Запись              |
| ------- | ------- | ------------------------------------------------------------------------------------------------------------ | ------------------- |
| H-1     | High    | DNS — `dns.promises.Resolver` (c-ares) с `cancel()`; предел 16 одновременных разборов, сверх — `busy`        | R-3, R-8, R-23      |
| M-1     | Medium  | Sentry: `tracePropagationTargets: []`, `httpIntegration({ breadcrumbs: false, ignoreOutgoingRequests })`     | R-20, R-23          |
| M-2     | Medium  | Тело — только `stream.pipeline` с общим `AbortSignal`; сокет не закрывается в `lookup` и `connectionAttempt` | R-8, R-10, R-23     |
| M-3     | Medium  | Хост картинки — правила имени R-6 целиком, по приведённому `URL.hostname`                                    | R-6, R-17, контракт |
| M-4     | Medium  | Ошибки в журнал — только `{ type, code }`; исходный объект ошибки в логгер не передаётся                     | R-20, R-23          |
| M-5     | Medium  | ADR-008: пересмотр F5 и F6, побочный канал брони                                                             | ADR-008, R-17, R-25 |
| M-6     | Medium  | Проверка в `createConnection` до открытия сокета; `remoteAddress` — обнаружение                              | R-8, R-23           |
| L-1     | Low     | Статический тест: больше модулей и глобалов, `src/test/**`; ESLint                                           | R-23                |
| L-2     | Low     | Обход запрещён и при `RAILWAY_ENVIRONMENT_ID`, `WEB_DIST_DIR`; `warn`; `resolveHost` не из env               | R-12                |
| L-3     | Low     | Скобки IPv6 снимаются до `net.isIP`                                                                          | R-6                 |
| L-4     | Low     | Явные опции TLS и парсера; `signal.aborted` после DNS; один сигнал                                           | R-8                 |
| L-5     | Low     | Второй проход очистки без декодирования сущностей; удаление класса `Cf`                                      | R-15                |
| L-6     | Low     | Усилитель запросов — закрыт пределом H-1                                                                     | R-3                 |

## Изменения по ручному проходу T080

Решения человека в implement, 2026-12-06: FR-046…FR-048 (`research.md`, R-26, R-27), задачи T083–T091. Меняется только `WishForm`: дополнение схемы ссылки, порядок полей и список валют. Новых зависимостей и абстракций нет: `completeUrl` и `CURRENCY_ORDER` — локальные в `WishForm`. `packages/shared` и API не меняются.

## Complexity Tracking

Нарушений конституции нет; раздел не заполняется.
