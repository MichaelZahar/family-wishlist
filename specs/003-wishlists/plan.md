# Implementation Plan: F4 · Вишлисты

**Branch**: `003-wishlists` | **Date**: 2026-12-05 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/003-wishlists/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

Пользователь собирает вишлисты из желаний своего пула, привязывает их к событиям своего профиля, редактирует и удаляет вишлисты и события (FR-001…FR-049, R-LST-01…02).

Подход: три таблицы с `family_id` — `event`, `wishlist`, `wishlist_item`; удаление физическое, событие обнуляется внешним ключом. 15 роутов L-1…L-10, EV-1…EV-5 без идентификатора профиля (✅ Q-40). `authz` проверяет действие до поиска и задаёт область `ownProfile`; чужое — `404` (✅ Q-41). Лимиты 50 и порядок добавления держат транзакции с блокировкой строки. Новых зависимостей и переменных окружения нет.

| Решение                                                                        | Запись             |
| ------------------------------------------------------------------------------ | ------------------ |
| Область `ownProfile(actor)` для вишлистов и событий                            | `research.md`, R-1 |
| `409 WISHLIST_LIMIT_REACHED`, `409 EVENT_LIMIT_REACHED`; `AppError` с `fields` | R-3                |
| Курсор L-6 — `position`; пул для выбора — курсор F2                            | R-5, R-15          |
| `position` = `max + row_number()` под блокировкой строки вишлиста              | R-6                |
| Лимиты 50 — блокировка строки профиля `FOR NO KEY UPDATE`                      | R-7                |
| «Сегодня» — дата в UTC−12; правила D-16, D-18 в обработчике                    | R-8                |
| Событие из формы вишлиста — `newEvent` в одной транзакции                      | R-10               |
| `ON DELETE CASCADE` для состава, `ON DELETE SET NULL` для события              | R-11               |
| D-02, D-13 держит путь записи; `family_id` состава = вишлиста — составной FK   | R-13               |

## Technical Context

**Language/Version**: TypeScript 6.0 (ESM), Node.js 26

**Primary Dependencies**: без новых. Fastify 5 + `fastify-type-provider-zod` 7.0.0, zod 4.6.7, `drizzle-orm` 0.45.4 + drizzle-kit; React 19, React Router, TanStack Query 5, i18next; e2e — Playwright + `@axe-core/playwright`

**Storage**: PostgreSQL 17; новые таблицы `event`, `wishlist`, `wishlist_item`, миграции `apps/api/drizzle/0002_*.sql` — таблицы, `0003_cynical_mad_thinker.sql` — `UNIQUE (id, family_id)` на `wishlist` и составной FK `wishlist_item (wishlist_id, family_id)` → `wishlist (id, family_id)` `ON DELETE CASCADE` (`data-model.md`, R-13)

**Testing**: Vitest — `shared` (схемы), `api` (`app.inject()` против `DATABASE_URL_TEST`, `expectIsolated`, подмена `Date` для R-8), `web` (Testing Library + jsdom); e2e — Playwright, сценарии AC-1…AC-11, AC-15, AC-17; AC-12…AC-14, AC-16 — тестами API; производительность — `RUN_PERF=1`

**Target Platform**: Linux-сервер (Railway, один сервис, ADR-002); браузеры N-UX-03 — `Intl.DateTimeFormat`, `<input type="date">`

**Project Type**: web-application — монорепо `apps/api`, `apps/web`, `packages/shared`

**Performance Goals**: p95 ≤ 300 мс чтение, ≤ 500 мс запись при 3 000 вишлистах, 150 000 строк `wishlist_item`, 3 000 событий и 50 одновременных запросах (N-PERF-01, SC-009; `research.md`, R-21); страница ≤ 50 (N-PERF-04)

**Constraints**: `family_id` в каждой таблице и каждом запросе (C5); права только в `authz` (C12), до поиска и до проверки параметров пути (C19); полей брони нет (C13, N-PRV-01); `Origin` на изменяющих роутах (N-SEC-13); ≤ 50 вишлистов и событий на профиль при одновременных запросах (D-15, D-17); «сегодня» — UTC−12 (✅ Q-45); от 360 px (N-UX-01); строки в `ru` и `en` (N-UX-04); JS первой загрузки ≤ 250 КБ gzip (N-PERF-03)

**Scale/Scope**: ≤ 300 профилей × (50 вишлистов, 50 событий); 15 роутов, 8 новых страниц и блок на странице желания F2, 3 таблицы, 4 действия `authz`, 2 кода ошибок

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

**До Phase 0**:

| Принцип или правило                         | Статус            | Как выполняется                                                            |
| ------------------------------------------- | ----------------- | -------------------------------------------------------------------------- |
| I. Спека раньше кода                        | ✅                | Спека из утверждённого брифа, Clarifications 2026-12-05; код — после tasks |
| II. Трассируемость                          | ✅                | Роуты ссылаются на FR; решения research — на FR, N-, D-, ✅ Q-             |
| III. Тесты раньше реализации                | ✅                | Порядок задач: тест по AC, ячейке матрицы и инварианту → реализация        |
| III, P-1. Контрактный тест новой библиотеки | ✅ Не применяется | Новых библиотек нет                                                        |
| IV. Контракт первым                         | ✅                | Контракт фиксируется в Phase 1                                             |
| V. Права только в `authz`                   | ✅                | План — действия и область в `authz`                                        |
| V. Фильтр по `family_id`                    | ✅                | Все три таблицы с `family_id` (C5)                                         |
| V. Брони — на уровне сериализации           | ✅                | Желание — `wishSchema` F2                                                  |
| V, P-2. Логгер сторонней библиотеки         | ✅ Не применяется | Новых библиотек нет                                                        |
| VI. Простота                                | ✅                | Решения — под масштаб `docs/nfr.md`, раздел 1                              |
| VII. Границы модулей                        | ✅                | Зоны — по агентам                                                          |
| VIII. Интерфейс                             | ✅                | i18n, 360 px                                                               |
| IX. Документация                            | ✅                | По `docs/style-guide.md`                                                   |

Неизвестных в Technical Context нет: стек — ADR-001, `CLAUDE.md`. Открытые технические вопросы спеки (коды, страницы, «сегодня», атомарность лимитов) — Phase 0.

**После Phase 1**:

| Принцип или правило                         | Статус            | Как выполняется                                                                                                                                                                                 |
| ------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Спека раньше кода                        | ✅                | Спека не меняется: решения plan укладываются в FR, Clarifications и Assumptions                                                                                                                 |
| II. Трассируемость                          | ✅                | L-1…L-10, EV-1…EV-5 ссылаются на FR; R-1…R-23 — на FR, D-, N-, ✅ Q-                                                                                                                            |
| III. Тесты раньше реализации                | ✅                | Ячейки матрицы, D-02, D-13…D-18 — тесты по `research.md`, R-22                                                                                                                                  |
| III, P-1. Контрактный тест новой библиотеки | ✅ Не применяется | Новых библиотек нет (`research.md`, «Новые зависимости»). API Drizzle (`for('no key update')`, `transaction`, `onDelete`) и `z.iso.date()` сверены по исходникам                                |
| IV. Контракт первым                         | ✅                | `contracts/api.md` фиксируется здесь; `packages/shared/src/events/`, `src/wishlists/`, коды ошибок вносит `architect` первой задачей implement                                                  |
| V. Права только в `authz`                   | ✅                | `assertCan` + область `ownProfile` из `authz`; обработчик фильтр доступа не собирает (R-1)                                                                                                      |
| V. Фильтр по `family_id`                    | ✅                | Репозитории принимают `ProfileScope` с `familyId`; `wishlist_item.family_id` (I-2)                                                                                                              |
| V. Брони — на уровне сериализации           | ✅                | `wishSchema` F2 в L-6, L-9; полей брони в схемах F4 нет (R-17). Тест N-PRV-01 — F6                                                                                                              |
| V. Внешние URL                              | ✅ Не применяется | F4 не загружает URL                                                                                                                                                                             |
| V, P-2. Логгер сторонней библиотеки         | ✅ Не применяется | Новых библиотек нет                                                                                                                                                                             |
| VI. Простота                                | ✅                | 3 таблицы, 0 зависимостей, без `status` и `holiday_id` до F9 и F15; один составной FK — `family_id` состава (S-1, R-13). Блокировки строк — минимальный механизм для D-15, D-17, R-6 (R-6, R-7) |
| VI. Модель данных без ADR                   | ✅                | Таблицы повторяют `docs/domain-model.md`; добавлен `wishlist_item.family_id` по D-01 — без нового ADR                                                                                           |
| VII. Границы модулей                        | ✅                | Контракт — `architect`; API, миграция, `AppError` — `backend-dev`; web, блок на странице желания F2 — `frontend-dev`; тесты — `test-engineer`                                                   |
| VIII. Интерфейс                             | ✅                | Ключи `wishlists.*`, `events.*`, `nav.*` в `ru` и `en`; даты — `Intl` (R-18); 360 px                                                                                                            |
| IX. Документация                            | ✅                | Артефакты по `docs/style-guide.md`                                                                                                                                                              |
| Гейт 3, P-3. `security-reviewer`            | ✅ Запланирован   | `authz` меняется в User Story 1: ревью после US1 и перед PR                                                                                                                                     |
| DoD, P-4. Переменные окружения              | ✅ Не применяется | Новых переменных нет                                                                                                                                                                            |
| DoD, P-5. Принятый риск                     | ✅                | Лимитов частоты и предела размера вишлиста нет — принятый риск, `research.md`, R-23; называется в описании PR                                                                                   |
| DoD. Миграции обратно совместимы            | ✅                | `0002` только создаёт таблицы; `0003` добавляет ограничения к таблицам F4 (R-13, N-BAK-03)                                                                                                      |

**Повторная проверка после Phase 1**: нарушений нет. Риск R-23 принят человеком 2026-12-06. Гейт пройден.

## Project Structure

### Documentation (this feature)

```text
specs/003-wishlists/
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
├── index.ts                     # + реэкспорт events, wishlists
├── auth/errors.ts               # + WISHLIST_LIMIT_REACHED, EVENT_LIMIT_REACHED
├── events/
│   ├── schemas.ts               # EVENT_TYPES, EVENT_LIMIT, eventInputSchema, eventSchema, defaultYearly
│   └── schemas.test.ts          # границы FR-031, даты (R-8, R-9)
└── wishlists/
    ├── schemas.ts               # WISHLIST_LIMIT, WISHLIST_WISHES_PAGE_SIZE, wishlistInputSchema, wishlistSchema, addWishesInputSchema, ответы L-*
    └── schemas.test.ts          # границы FR-005, пара eventId/newEvent, wishIds

apps/api/
├── drizzle/0002_*.sql           # CREATE TABLE event, wishlist, wishlist_item (pnpm db:generate)
├── drizzle/0003_cynical_mad_thinker.sql # UNIQUE (id, family_id) на wishlist, составной FK wishlist_item → wishlist (S-1, R-13)
└── src/
    ├── app.ts                   # + app.register(wishlistRoutes), app.register(eventRoutes)
    ├── authz/policy.ts          # + wishlist.view/edit, event.view/edit, ownProfile(), ProfileScope (R-1)
    ├── plugins/errors.ts        # + ERROR_STATUS для новых кодов; AppError с fields (R-3)
    ├── db/schema/
    │   ├── event.ts             # таблица event
    │   ├── wishlist.ts          # таблицы wishlist, wishlist_item
    │   └── index.ts             # + export
    ├── modules/events/
    │   ├── routes.ts            # EV-1…EV-5
    │   ├── repository.ts        # запросы в области ProfileScope; лимит под блокировкой профиля (R-7); экспорт Tx, lockProfile, insertEventWithinLimit, findEventForBinding, customFieldError (R-24)
    │   └── dates.ts             # todayUtcMinus12, правила D-16, D-18 (R-8)
    ├── modules/wishlists/
    │   ├── routes.ts            # L-1…L-10
    │   ├── repository.ts        # вишлисты, состав, position (R-6), newEvent (R-10); помощники — из events/repository.ts (R-24)
    │   └── cursor.ts            # курсор position (R-5)
    ├── test/
    │   ├── factories.ts         # + createEvent, createWishlist, addToWishlist
    │   └── isolation.ts         # + 11 записей (contracts/api.md, «Изоляция»)
    └── performance.test.ts      # + замер F4 (R-21)

apps/web/src/
├── App.tsx                      # + /wishlists…, /events…
├── api/
│   ├── query-keys.ts            # + ключи R-19
│   ├── wishes.ts                # + инвалидация ['wishlists'] в useUpdateWish (W-4), useDeleteWish (W-5)
│   ├── wishlists.ts             # L-1…L-10
│   └── events.ts                # EV-1…EV-5
├── components/
│   ├── WishlistForm.tsx         # название, выбор события, «Новое событие»
│   ├── EventForm.tsx            # форма события
│   ├── EventFields.tsx          # поля события: EventForm и WishlistForm
│   ├── EventDate.tsx            # дата разового и ежегодного события (FR-038)
│   └── WishWishlists.tsx        # блок «Вишлисты» на странице желания (R-14)
├── pages/
│   ├── Layout.tsx               # + nav.wishlists, nav.events
│   ├── WishlistsPage.tsx        # /wishlists
│   ├── WishlistCreatePage.tsx   # /wishlists/new
│   ├── WishlistPage.tsx         # /wishlists/:wishlistId
│   ├── WishlistEditPage.tsx     # /wishlists/:wishlistId/edit
│   ├── WishlistAddPage.tsx      # /wishlists/:wishlistId/add
│   ├── EventsPage.tsx           # /events
│   ├── EventCreatePage.tsx      # /events/new
│   ├── EventEditPage.tsx        # /events/:eventId/edit
│   └── WishPage.tsx             # + WishWishlists
├── i18n/error-message.ts        # + коды лимитов
└── i18n/locales/                # ru.json, en.json: nav.*, wishlists.*, events.*, errors.*

e2e/
├── wishlists.spec.ts            # AC-1…AC-11, AC-15, AC-17
├── support/wishlists.ts         # создание вишлистов и событий через L-2, EV-2; очистка
├── a11y.spec.ts                 # + страницы F4 (R-20)
└── mobile.spec.ts               # + страницы F4 при 360 px
```

Тесты лежат рядом с кодом: `*.test.ts`, `*.test.tsx`.

**Structure Decision**: существующее монорепо из ADR-001. Новые каталоги — `packages/shared/src/events`, `packages/shared/src/wishlists`, `apps/api/src/modules/events`, `apps/api/src/modules/wishlists`. Переиспользуются без изменений: `registerOriginCheck`, `requireActor`, `isUuid`, курсор пула F2 (`modules/wishes/cursor.ts`), `wishSchema`, `expectIsolated`, `ConfirmDialog`, `FormField`, `Price`, `WishUrl`. Меняются: `AppError` (поле `fields`), `ERROR_CODES`, страница желания F2 (блок), хуки W-4 и W-5 F2 (инвалидация). Модуль `wishlists` импортирует общие помощники из `modules/events/repository.ts` (R-24).

## Порядок реализации

| Шаг | Содержание                                                                                                                                                                                 | Зависит от |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| 1   | Контракт в `packages/shared`: схемы событий и вишлистов, коды ошибок, с тестами                                                                                                            | —          |
| 2   | Таблицы, миграция `0002`; `authz` — действия и `ownProfile` с тестами матрицы; `AppError` с `fields`                                                                                       | 1          |
| 3   | User Story 1: L-1, L-2 (без события), L-3, L-6 первая страница, L-7, L-9 с `expectIsolated` и записями `ISOLATION_COVERED_ROUTES`; список, форма, вишлист, пул для выбора; лимит вишлистов | 2          |
| 4   | `security-reviewer` по US1 (P-3, гейт 3); находка S-1 — миграция `0003` (R-13)                                                                                                             | 3          |
| 5   | User Story 2: C19 (`forbidden.test.ts`), видимость списков, D-02 в L-7, `404` и вход в web. `expectIsolated` и записи `ISOLATION_COVERED_ROUTES` роутов US1 — в шаге 3, в задаче роута     | 3          |
| 6   | User Story 3: L-8, L-10; блок «Вишлисты» на странице желания; инвалидация после W-4, W-5                                                                                                   | 5          |
| 7   | User Story 4: L-4 (название), L-5; удаление с подтверждением                                                                                                                               | 5          |
| 8   | User Story 5: EV-1…EV-5, `eventId` и `newEvent` в L-2, L-4; правила дат R-8; лимит событий; страницы событий                                                                               | 7          |
| 9   | User Story 6: курсор L-6, «Показать ещё» в вишлисте и пуле для выбора                                                                                                                      | 3          |
| 10  | e2e, a11y, 360 px, производительность; запись в `docs/process-log.md`; финальное ревью `security-reviewer`, затем `reviewer`                                                               | 4–9        |

- Исполнители — субагенты `.claude/agents` по зонам конституции VII.
- Шаги 6, 7, 9 независимы; шаг 8 ждёт L-4 из шага 7. Волны «тесты → реализация → e2e», один агент на зону (P-7, `docs/plan.md`, 4.1).
- Тесты API в одном worktree запускает один агент (`CLAUDE.md`, «Тесты»).
- Роут с параметром пути, запись в `ISOLATION_COVERED_ROUTES` и вызов `expectIsolated` — в одной задаче: иначе падает `route-coverage.test.ts`.
- Волна 1 параллельна F3 и F7: `0002` может совпасть по номеру; правка `packages/shared/src/index.ts` и `auth/errors.ts` — конфликт при rebase (`docs/plan.md`, 5.2).

## Риски

| Риск                                                             | Митигация                                                                                     |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Обработчик ищет вишлист или событие без области `ownProfile`     | Репозитории принимают только `ProfileScope`; `expectIsolated` в семье и между семьями (R-22)  |
| Чужое желание или событие из тела запроса попадает в вишлист     | Выборка в области до записи; тесты с чужими `wishIds`, `eventId` и снимком БД (R-13)          |
| Гонка лимита 50 или `position`                                   | Блокировки строк профиля и вишлиста; тест 10 одновременных запросов (R-6, R-7)                |
| Сдвиг даты на сутки при показе или проверке                      | Сравнение строк `YYYY-MM-DD`; `Intl` с `timeZone: 'UTC'`; тесты на границе UTC−12 (R-8, R-18) |
| Устаревший вишлист после изменения или удаления желания в F2     | Инвалидация `['wishlists']` после W-4, W-5 (R-19)                                             |
| Конфликт миграций и `packages/shared` с F3, F7                   | Rebase и `pnpm db:generate`; этапы `architect` разнесены во времени (`docs/plan.md`, 5.2)     |
| ⚠️ Принятый риск: нет лимитов частоты и предела размера вишлиста | Принятый риск, условие пересмотра — `research.md`, R-23                                       |

## Complexity Tracking

Нарушений конституции нет; раздел не заполняется.
