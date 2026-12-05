# Implementation Plan: F2 · Пул желаний

**Branch**: `002-wish-pool` | **Date**: 2026-12-05 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/002-wish-pool/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

Пользователь создаёт, просматривает, изменяет и удаляет желания в своём пуле желаний; пул — страницами по 50, новые первыми (FR-001…033, R-WSH-01).

Подход: одна таблица `wish` с `family_id` и `owner_profile_id`, мягкое удаление. Пять роутов W-1…W-5 без идентификатора профиля (✅ Q-28). `authz` проверяет действие до поиска и задаёт область поиска — пул актора; чужое желание — `404` (✅ Q-30). Новых зависимостей и переменных окружения нет.

| Решение                                                                      | Запись             |
| ---------------------------------------------------------------------------- | ------------------ |
| Область `ownPool(actor)` из `authz` вместо проверки владельца после загрузки | `research.md`, R-1 |
| Курсор `(created_at, id)`, `created_at` с точностью до миллисекунды          | R-3, R-4           |
| Цена — `numeric(11, 2)` в БД и строка в API                                  | R-5                |
| Список ISO 4217 без `XTS`, `XXX` — константа в `packages/shared`             | R-6                |
| Ссылка отклоняется, если zod изменил бы её                                   | R-8                |
| Изменение — `PUT` с полной заменой                                           | R-10               |

## Technical Context

**Language/Version**: TypeScript 6.0 (ESM), Node.js 26

**Primary Dependencies**: без новых. Fastify 5 + `fastify-type-provider-zod` 7, zod 4.6, Drizzle ORM + drizzle-kit; React 19, React Router, TanStack Query 5, i18next; e2e — Playwright + `@axe-core/playwright`

**Storage**: PostgreSQL 17; новая таблица `wish`, миграция `apps/api/drizzle/0001_*.sql` (`data-model.md`)

**Testing**: Vitest — `shared` (схемы, список валют), `api` (`app.inject()` против `DATABASE_URL_TEST`, `expectIsolated`), `web` (Testing Library + jsdom); e2e — Playwright, сценарии AC-1…AC-7; AC-8 (другая семья) — только тестом API; производительность — `RUN_PERF=1`

**Target Platform**: Linux-сервер (Railway, один сервис, ADR-002); браузеры из N-UX-03 — `Intl.NumberFormat` со строкой, `Intl.DisplayNames`

**Project Type**: web-application — монорепо `apps/api`, `apps/web`, `packages/shared`

**Performance Goals**: p95 ≤ 300 мс чтение (W-1, W-3), ≤ 500 мс запись (W-2, W-4, W-5) при 150 000 желаний (300 профилей × 500) и 50 одновременных запросах (N-PERF-01, SC-009; `research.md`, R-17); страница ≤ 50 (N-PERF-04)

**Constraints**: `family_id` в таблице и в каждом запросе (C5); права только в `authz` (C12), до поиска и до проверки `wishId` (C19); полей брони в ответах нет (C13, N-PRV-01); запросов по ссылке желания нет (FR-003); `Origin` на изменяющих роутах (N-SEC-13); от 360 px (N-UX-01); строки в `ru` и `en` (N-UX-04); JS первой загрузки ≤ 250 КБ gzip (N-PERF-03)

**Scale/Scope**: ≤ 10 семей × 30 профилей × 500 желаний — ≤ 150 000 строк `wish`; 5 роутов, 4 страницы, 1 таблица, 2 действия `authz`

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

| Принцип или правило                         | Статус            | Как выполняется                                                                                                                                                  |
| ------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Спека раньше кода                        | ✅                | Спека из утверждённого брифа; код — после tasks. Спека не меняется: решения plan укладываются в FR и Assumptions                                                 |
| II. Трассируемость                          | ✅                | W-1…W-5 ссылаются на FR; решения research — на FR, N-, D-, ✅ Q-                                                                                                 |
| III. Тесты раньше реализации                | ✅                | Порядок задач: тест по AC и ячейке матрицы → реализация. Ячейки «Пул желаний» F2 — `research.md`, R-18                                                           |
| III, P-1. Контрактный тест новой библиотеки | ✅ Не применяется | Новых внешних библиотек нет (`research.md`, «Новые зависимости»). Поведение zod 4.6.7 для ссылок сверено по исходнику и закрепляется тестом схемы `shared` (R-8) |
| IV. Контракт первым                         | ✅                | `contracts/api.md` фиксируется здесь; `packages/shared/src/wishes/` вносит `architect` первой задачей implement                                                  |
| V. Права только в `authz`                   | ✅                | `assertCan` + область `ownPool` из `authz`; обработчик фильтр доступа не собирает (R-1)                                                                          |
| V. Фильтр по `family_id`                    | ✅                | Каждый метод репозитория принимает `WishScope` с `familyId` (R-1, `data-model.md`, I-2)                                                                          |
| V. Брони — на уровне сериализации           | ✅                | `wishSchema` без полей брони; сериализатор отбрасывает лишние поля (R-13). Тест N-PRV-01 — F6                                                                    |
| V. Внешние URL                              | ✅                | Ссылка не загружается (FR-003); SSRF-клиент — F3                                                                                                                 |
| V, P-2. Логгер сторонней библиотеки         | ✅ Не применяется | Новых библиотек нет; логирование — логгер Fastify F1 с `redact`                                                                                                  |
| VI. Простота                                | ✅                | 1 таблица, 0 зависимостей, без `limit`, без `updated_at`, без составного внешнего ключа                                                                          |
| VII. Границы модулей                        | ✅                | Контракт — `architect`; API, миграция — `backend-dev`; web — `frontend-dev`; тесты — `test-engineer`                                                             |
| VIII. Интерфейс                             | ✅                | Ключи `wishes.*`, `nav.wishes` в `ru` и `en`; названия валют и формат цены — `Intl` (R-7, R-14); 360 px                                                          |
| IX. Документация                            | ✅                | Артефакты по `docs/style-guide.md`                                                                                                                               |
| Гейт 3, P-3. `security-reviewer`            | ✅ Запланирован   | `authz` меняется в User Story 1: ревью после US1 и перед PR                                                                                                      |
| DoD, P-4. Переменные окружения              | ✅ Не применяется | Новых переменных нет                                                                                                                                             |
| DoD, P-5. Принятый риск                     | ✅                | Лимитов частоты и предела числа желаний нет — принятый риск, `research.md`, R-19; называется в описании PR                                                       |
| DoD. Миграции обратно совместимы            | ✅                | `0001` только создаёт таблицу (N-BAK-03)                                                                                                                         |

**Повторная проверка после Phase 1**: нарушений нет. Риск R-19 принят человеком 2026-12-05. Гейт пройден.

## Project Structure

### Documentation (this feature)

```text
specs/002-wish-pool/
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
packages/shared/src/
├── index.ts                     # + реэкспорт wishes
└── wishes/
    ├── currencies.ts            # CURRENCY_CODES, currencyCodeSchema (R-6)
    ├── schemas.ts               # wishInputSchema, wishSchema, wishPool*Schema, WISH_POOL_PAGE_SIZE
    └── *.test.ts                # границы FR-006…FR-011, поведение ссылки (R-8)

apps/api/
├── drizzle/0001_*.sql           # CREATE TABLE wish (pnpm db:generate)
└── src/
    ├── app.ts                   # + app.register(wishRoutes, { db })
    ├── authz/policy.ts          # + wishPool.view, wishPool.edit, ownPool(), WishScope (R-1)
    ├── db/schema/
    │   ├── wish.ts              # таблица wish (data-model.md)
    │   └── index.ts             # + export wish
    ├── modules/wishes/
    │   ├── routes.ts            # W-1…W-5
    │   ├── repository.ts        # запросы в области WishScope; условные UPDATE (R-2, R-11)
    │   └── cursor.ts            # кодирование и разбор курсора (R-3)
    ├── test/
    │   ├── factories.ts         # + createWish
    │   └── isolation.ts         # + GET, PUT, DELETE /api/wishes/:wishId
    └── performance.test.ts      # + замер W-1…W-5 (R-17)

apps/web/src/
├── App.tsx                      # + маршруты /wishes, /wishes/new, /wishes/:wishId, /wishes/:wishId/edit
├── api/
│   ├── client.ts                # + метод PUT в ApiFetchInit
│   ├── query-keys.ts            # + ['wishes'], ['wishes', wishId]
│   └── wishes.ts                # запросы W-1…W-5, useInfiniteQuery (R-15)
├── components/
│   ├── WishForm.tsx             # форма создания и изменения
│   └── Price.tsx                # цена по локали без округления (R-7)
├── pages/
│   ├── Layout.tsx               # + ссылка nav.wishes
│   ├── PoolPage.tsx             # /wishes
│   ├── WishCreatePage.tsx       # /wishes/new
│   ├── WishPage.tsx             # /wishes/:wishId, удаление через ConfirmDialog
│   └── WishEditPage.tsx         # /wishes/:wishId/edit
└── i18n/locales/                # ru.json, en.json: nav.wishes, wishes.*

e2e/
├── wishes.spec.ts               # AC-1…AC-7; AC-8 — тест API
├── a11y.spec.ts                 # + страницы F2 (R-16)
└── mobile.spec.ts               # + страницы F2 при 360 px
```

Тесты лежат рядом с кодом: `*.test.ts`, `*.test.tsx`.

**Structure Decision**: существующее монорепо из ADR-001. Новые каталоги — `packages/shared/src/wishes`, `apps/api/src/modules/wishes`. Механизмы F1 переиспользуются без изменений: `registerOriginCheck`, конверт ошибок, `requireActor` (`apps/api/src/auth/session.ts`), `isUuid` (`apps/api/src/db/uuid.ts`), `expectIsolated`, `ConfirmDialog`, `FormField`.

## Порядок реализации

| Шаг | Содержание                                                                                                                   | Зависит от |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 1   | Контракт в `packages/shared`: схемы и список валют с тестами                                                                 | —          |
| 2   | Таблица `wish`, миграция `0001`; действия и `ownPool` в `authz` с тестами матрицы                                            | 1          |
| 3   | User Story 1: W-1 первая страница, W-2; пул, создание, пустое состояние                                                      | 2          |
| 4   | `security-reviewer` по US1 (P-3, гейт 3)                                                                                     | 3          |
| 5   | User Story 2: W-3; изоляция в семье и между семьями для W-1…W-3, запись `ISOLATION_COVERED_ROUTES` для W-3                   | 3          |
| 6   | User Story 3: W-4, страница изменения; изоляция W-4, запись `ISOLATION_COVERED_ROUTES`                                       | 5          |
| 7   | User Story 4: W-5, удаление с подтверждением; изоляция W-5, запись `ISOLATION_COVERED_ROUTES`                                | 5          |
| 8   | User Story 5: курсор W-1, «Показать ещё»                                                                                     | 3          |
| 9   | e2e, a11y, 360 px, производительность; запись в `docs/process-log.md`; финальное ревью `security-reviewer`, затем `reviewer` | 4–8        |

- Исполнители — субагенты `.claude/agents` по зонам конституции VII.
- Шаги 6, 7, 8 независимы друг от друга. В каждом: тесты API → API → тесты web → web.
- Тесты API в одном worktree запускает один агент (`CLAUDE.md`, «Тесты»).
- W-3…W-5 с параметром пути появляются в шагах 5–7. Запись в `ISOLATION_COVERED_ROUTES` и вызов `expectIsolated` — в той же задаче, что роут: иначе падает `route-coverage.test.ts`.

## Риски

| Риск                                                          | Митигация                                                                                |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Обработчик ищет желание без области `ownPool`                 | Репозиторий принимает только `WishScope`; тесты `expectIsolated` в семье и между семьями |
| Пропуски и повторы страниц при равном `created_at`            | `timestamptz(3)`, второй ключ `id`; тест на желаниях с одинаковым временем (R-3, R-4)    |
| Округление цены при показе (`JPY`) или потеря знаков          | `Price` с явными границами знаков; тесты web на `USD`, `JPY`, `KWD` (R-7)                |
| Обновление zod меняет обработку ссылки                        | Тест схемы `shared` на пробелы, `\t`, `https:example.com`, `javascript:` (R-8)           |
| Список ISO 4217 устаревает                                    | Дата редакции в файле; обновление — PR `architect` (R-6)                                 |
| Пул admin общей семьи e2e растёт между прогонами              | Правила e2e — `quickstart.md`                                                            |
| ⚠️ Принятый риск: нет лимитов частоты и предела числа желаний | Принятый риск, условие пересмотра — `research.md`, R-19                                  |

## Complexity Tracking

Нарушений конституции нет; раздел не заполняется.
