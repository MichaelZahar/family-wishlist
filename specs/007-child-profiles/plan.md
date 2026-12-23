# Implementation Plan: F8 · Детские профили

**Branch**: `007-child-profiles` | **Date**: 2026-12-22 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/007-child-profiles/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

admin создаёт детский профиль без логина и назначает управляющего; управляющий переключается на ребёнка в шапке и ведёт его пул, вишлисты, события и доступ; admin меняет управляющего, переименовывает и удаляет ребёнка; участника-управляющего удалить нельзя (FR-001…FR-042, R-CHD-01…07).

Подход: новых таблиц нет — детский профиль уже заложен в `profile` (F1, D-06). Пять роутов CH-1…CH-5 под `/api/family/children`. Выбранный профиль — заголовок `X-Profile-Id` для 25 роутов F2–F5; проверка управления — в `authz` на каждом запросе. Web — префикс адреса `/profiles/:profileId/…`. D-23 — составной FK и `CHECK` в БД; лимит 20, смена управляющего, удаление и отказ R-CHD-06 — под блокировкой семьи F7. Новых зависимостей, переменных окружения и ADR нет.

| Решение                                                                                                                                      | Запись             |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| Роуты CH-1…CH-5; область выбранного профиля у W-1…W-5, L-1…L-15, EV-1…EV-5; отказ в E-12 F7                                                  | `research.md`, R-1 |
| Выбранный профиль — заголовок `X-Profile-Id`; нет заголовка — свой профиль                                                                   | R-2                |
| 5 действий `childProfile.*`; `resolveSelectedProfile` в `authz` заменяет `ownPool`, `ownProfile`; `managerProfileId` для F6                  | R-3                |
| Коды: недопустимый управляющий — `404`; лимит — `409 CHILD_PROFILE_LIMIT_REACHED`; R-CHD-06 — `409 MANAGES_CHILD_PROFILE` после `LAST_ADMIN` | R-4                |
| D-23 в БД: составной FK `(managed_by_profile_id, family_id)` и `CHECK`; взрослость — путь записи                                             | R-5                |
| CH-2, CH-4, CH-5, E-12 — под блокировкой семьи F7; удаление — каскад БД                                                                      | R-6                |
| L-12 в области ребёнка: без управляющего; сверка управления под `FOR SHARE` — `lockSelectedProfile` в `authz`                                | R-7                |
| Web: `/profiles/:profileId/…`, переключатель `<select>` вне `<nav>`, метка, блок «Детские профили»                                           | R-11               |
| Изоляция: 3 записи `ISOLATION_COVERED_ROUTES`, перечень `PROFILE_SCOPED_ROUTES` с тестом покрытия                                            | R-12               |
| e2e: 0 × E-1, 0 × E-10; постоянные детские профили `accessOwner` и `parseMember2`; R-CHD-06 — в файле F7                                     | R-14               |
| Риск RK-1 (гонка W-2 и CH-5 — `500`) ✅ принят владельцем 2026-12-22                                                                         | R-19               |
| Риск RK-4 (гостевой просмотр прежнего управляющего по ссылкам) ✅ принят владельцем 2026-12-22; подсказка о ссылках (FR-043)                 | R-19, R-11         |
| Метка профиля — только у пользователя с детскими профилями (FR-009); CH-4 из другой семьи: admin — `404`, member — `403`                     | R-11, R-4          |

## Technical Context

**Language/Version**: TypeScript 6.0 (ESM), Node.js 26

**Primary Dependencies**: без новых. Fastify 5 + `fastify-type-provider-zod`, zod 4, `drizzle-orm` + drizzle-kit, Better Auth (сессия, `member`); React 19, React Router, TanStack Query 5, i18next; e2e — Playwright + `@axe-core/playwright`. Механизмы F7: `lockFamily`, `reloadActor` (`apps/api/src/modules/family/lock-limits.ts`)

**Storage**: PostgreSQL 17; таблицы не добавляются. `profile`: составной FK управляющего вместо одиночного, `CHECK` против самоуправления; одна миграция, номер — после rebase на `main` с F7 (`data-model.md`; `research.md`, R-15)

**Testing**: Vitest — `shared` (схемы `profiles/*`, `ERROR_CODES`), `api` (`app.inject()`, `expectIsolated`, `expectProfileIsolated`, гонки через `test/tx-gate.ts`, столбец «Управляющий» по каждой ячейке), `web` (Testing Library + jsdom: переключатель, маршруты профиля, блок «Детские профили»); e2e — Playwright, `e2e/children.spec.ts`, шаги в `e2e/admin-panel.spec.ts` F7; производительность — `RUN_PERF=1`

**Target Platform**: Linux-сервер (Railway, один сервис, ADR-002); браузеры N-UX-03 — нативный `<select>`, адреса SPA `/profiles/…` через SPA-fallback статики

**Project Type**: web-application — монорепо `apps/api`, `apps/web`, `packages/shared`

**Performance Goals**: p95 ≤ 300 мс чтение (CH-1; W-1, L-1, EV-1 с заголовком ребёнка), ≤ 500 мс запись (CH-2…CH-5, W-2) при 30 профилях в семье, из них 20 детских, 500 желаниях у ребёнка и 50 одновременных запросах (SC-010, N-PERF-01; `research.md`, R-16)

**Constraints**: лимиты частоты N-SEC-07 к CH-1…CH-5 не применяются — только сессия, своя семья, ≤ 20 детских профилей (S-8); `family_id` в каждом запросе (C5); права только в `authz` (C12), `assertCan` до заголовка, параметра пути и поиска (C19); полей брони нет (C13); email и токены вне журнала (C14); `Origin` на CH-2…CH-5 (N-SEC-13); проверка управления без кэша (FR-016); ≤ 20 детских профилей при одновременных запросах; от 360 px (N-UX-01); `ru` и `en` (C15); expand-миграция (N-BAK-03); implement — после merge F7 (✅ Q-75)

**Scale/Scope**: ≤ 10 семей × ≤ 30 профилей, из них ≤ 20 детских; 5 новых роутов, 25 роутов F2–F5 с новой областью, 1 изменённый роут F7 (E-12); 0 таблиц, 2 ограничения `profile`; 5 действий `authz`, 2 кода ошибок; 12 адресов web под префиксом, 1 блок страницы семьи, переключатель и метка; 0 зависимостей, 0 переменных окружения, 0 ADR

Неизвестных в Technical Context нет: стек — ADR-001, `CLAUDE.md`. Вопросы, переданные спекой на plan, закрыты в `research.md` («Вопросы спеки к plan»).

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

**До Phase 0**:

| Принцип или правило                         | Статус                   | Как выполняется                                                                                 |
| ------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------- |
| I. Спека раньше кода                        | ✅                       | Спека из утверждённого брифа, Clarifications 2026-12-10; код — после tasks и merge F7 (✅ Q-75) |
| I. Противоречия PRD, ADR, NFR               | ✅                       | Спека повторяет R-CHD-01…07, D-23…D-25 без расхождений; ADR-003 закладывает управляющего        |
| II. Трассируемость                          | ✅                       | FR спеки ссылаются на R-, D-, N-, AC-, ✅ Q-                                                    |
| III. Тесты раньше реализации                | ✅                       | Порядок задач: тест по AC, ячейке «Управляющий» и инварианту → реализация                       |
| III, P-1. Контрактный тест новой библиотеки | ✅ Не применяется        | Новых библиотек не ожидается (бриф)                                                             |
| IV. Контракт первым                         | ✅                       | Контракт фиксируется в Phase 1                                                                  |
| V. Права только в `authz`                   | ⚠️ Закрывается в Phase 0 | Проверка управления читает БД; место — `authz` или модуль роута — решение Phase 0               |
| V. Фильтр по `family_id`                    | ✅                       | Детский профиль — строка `profile` с `family_id` (D-01)                                         |
| V. Брони — на уровне сериализации           | ✅                       | Броней в F8 нет; DTO без полей брони                                                            |
| V. Секреты, токены вне логов                | ✅                       | Новых секретов нет; FR-038                                                                      |
| VI. Простота                                | ✅                       | Решения — под масштаб `docs/nfr.md`, раздел 1                                                   |
| VI. Архитектурное изменение — через ADR     | ⚠️ Закрывается в Phase 0 | Форма выбора профиля в API и проверка D-23 в БД — решения Phase 0; нужен ли ADR (C2) — там же   |
| VII. Границы модулей                        | ✅                       | Зоны — по агентам                                                                               |
| VIII. Интерфейс                             | ✅                       | i18n, 360 px, WCAG 2.1 AA для сценария 7 PRD                                                    |
| IX. Документация                            | ✅                       | По `docs/style-guide.md`                                                                        |

Нарушений нет; две позиции ⚠️ — работа Phase 0, а не нарушение.

**После Phase 1**:

| Принцип или правило                         | Статус                   | Как выполняется                                                                                                                                                                                                                                                                             |
| ------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Спека раньше кода                        | ✅                       | Решения plan укладываются в FR, Clarifications и Assumptions; коды — в контракте. Решения владельца 2026-12-22 внесены в спеку: Clarifications «Session 2026-12-22», FR-043, FR-009, FR-023, SC-004                                                                                         |
| I. Противоречия PRD, ADR, NFR               | ✅                       | Противоречий нет. D-23 дополнен способом проверки в БД (`docs/domain-model.md`): бриф передал его plan                                                                                                                                                                                      |
| II. Трассируемость                          | ✅                       | CH-1…CH-5, `X-Profile-Id`, коды ссылаются на FR; R-1…R-20 — на FR, D-, N-, ✅ Q-                                                                                                                                                                                                            |
| III. Тесты раньше реализации                | ✅                       | Ячейки «Управляющий», «Член семьи», «admin»; D-23…D-25, FR-005, FR-025 — тесты по `research.md`, R-13. Правки тестов F1–F7 — расширение обхода и состава кодов, не ослабление (R-13, C11)                                                                                                   |
| III, P-1. Контрактный тест новой библиотеки | ✅ Не применяется        | Новых библиотек нет (`research.md`, «Новые зависимости»)                                                                                                                                                                                                                                    |
| IV. Контракт первым                         | ✅                       | `contracts/api.md` фиксируется здесь; `packages/shared` вносит `architect` первой задачей implement после rebase                                                                                                                                                                            |
| V. Права только в `authz`                   | ✅                       | `resolveSelectedProfile`, `lockSelectedProfile` (L-12) и `childProfilesOf` — в `apps/api/src/authz/`; обработчик и репозиторий управление не сверяют (R-3, R-7; `/speckit-analyze`, D1). C19 — порядок R-4                                                                                  |
| V. Фильтр по `family_id`                    | ✅                       | Составной FK управляющего (R-5); каждый запрос CH-* и `resolveSelectedProfile` — по `family_id` актора                                                                                                                                                                                      |
| V. Брони — на уровне сериализации           | ✅                       | `ChildProfile` без полей брони; `managerProfileId` в области готовит R-RES-09 F6, C13 не затронут (R-3, R-20)                                                                                                                                                                               |
| V. Секреты, токены вне логов                | ✅                       | Новых секретов нет; заголовок — идентификатор профиля, журнал заголовков не пишет (R-2); тест журнала CH-* (R-13)                                                                                                                                                                           |
| V, P-2. Логгер сторонней библиотеки         | ✅ Не применяется        | Новых библиотек нет                                                                                                                                                                                                                                                                         |
| VI. Простота                                | ✅                       | 0 таблиц, 0 зависимостей, 0 триггеров; механизмы F1–F7: `lockFamily`, `reloadActor`, `lockProfile`, каскады, `expectIsolated`. Пути F2–F5 не меняются                                                                                                                                       |
| VI. Архитектурное изменение — через ADR     | ✅ Не требуется          | Стек, хостинг, auth не меняются; управляющий заложен ADR-003 и D-06; модель данных повторяет `docs/domain-model.md`. Заголовок — деталь контракта, как `Authorization` G-1 F5 (R-2)                                                                                                         |
| VII. Границы модулей                        | ✅                       | Контракт, документы — `architect`; API, миграция — `backend-dev`; web — `frontend-dev`; тесты `apps/**` и e2e — `test-engineer`                                                                                                                                                             |
| VIII. Интерфейс                             | ✅                       | Ключи `profiles.*`, `family.children.*`, `errors.*` в `ru` и `en`; 360 px и геометрия строки (P-18); axe — R-17                                                                                                                                                                             |
| IX. Документация                            | ✅                       | Артефакты по `docs/style-guide.md`; `domain-model.md` (D-23) и `permissions.md` (раздел 2) обновлены в этом коммите                                                                                                                                                                         |
| Гейт 3, P-3. `security-reviewer`            | ✅ Ревью плана проведено | Ревью плана — после `/speckit-tasks`, 2026-12-22: S-1…S-8 закрыты в документах (`research.md`, «Ревью безопасности плана»); `/speckit-analyze` — D1, C1…C3, I1…I6, E1, E2, U1, A1, D2 закрыты («/speckit-analyze»). Далее — после User Story 3 (T039), User Story 6 (T056), перед PR (T075) |
| N-SEC-07. Лимиты частоты                    | ✅ Не применяется к CH-* | Роуты CH-1…CH-5 — только с сессией, в своей семье; создание ограничено 20 детскими профилями (S-8). W-6 и L-14 — лимиты F3, F5 на пользователя (FR-017)                                                                                                                                     |
| DoD, P-4. Переменные окружения              | ✅ Не применяется        | Новых переменных нет                                                                                                                                                                                                                                                                        |
| DoD, P-5. Принятый риск                     | ✅                       | RK-1, RK-4 записаны с условием пересмотра (`research.md`, R-19); ✅ приняты владельцем 2026-12-22; RK-1…RK-5 называются в описании PR                                                                                                                                                       |
| DoD. Миграции обратно совместимы            | ✅                       | Только замена FK на более строгий и `CHECK`; детских строк в проде нет (`data-model.md`, «Миграция»)                                                                                                                                                                                        |

**Повторная проверка после Phase 1** (2026-12-22): нарушений конституции нет. Решения владельца 2026-12-22: RK-1 принят, R-11 подтверждено.

**Повторная проверка после ревью плана и `/speckit-analyze`** (2026-12-22): находка D1 (конституция V) закрыта переносом сверки L-12 в `authz`; нарушений нет. Решения владельца: RK-4 с подсказкой, метка только у управляющего, CH-4 из другой семьи — `404` admin и `403` member.

## Вопросы спеки к plan

| #   | Вопрос (спека, Assumptions; бриф, «Следующим этапом»)             | Решение                            |
| --- | ----------------------------------------------------------------- | ---------------------------------- |
| 1   | Форма выбора профиля в API                                        | R-2; контракт, «Выбранный профиль» |
| 2   | Выбранный профиль в адресе страницы (FR-041)                      | R-11; контракт, «Страницы web»     |
| 3   | Перечень роутов F2–F5 под областью выбранного профиля             | R-1, R-12                          |
| 4   | Коды AC-3, AC-10, AC-11, AC-20; код и порядок R-CHD-06 и R-FAM-02 | R-4; контракт, «Роуты»             |
| 5   | Проверка D-23 в БД                                                | R-5; `data-model.md`               |
| 6   | Различие управляющего и владельца в области (F6)                  | R-3                                |
| 7   | Номер миграции                                                    | R-15                               |
| 8   | Бюджет E-1, E-10, W-6, L-14; семья сценариев e2e                  | R-14                               |
| 9   | Принятые риски с условием пересмотра                              | R-19                               |

## Project Structure

### Documentation (this feature)

```text
specs/007-child-profiles/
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
├── index.ts                     # + реэкспорт profiles/selected, profiles/children
├── auth/errors.ts               # + CHILD_PROFILE_LIMIT_REACHED, MANAGES_CHILD_PROFILE (16 → 18)
├── auth/schemas.test.ts         # число ERROR_CODES — 18
└── profiles/
    ├── selected.ts              # SELECTED_PROFILE_HEADER
    ├── selected.test.ts         # значение SELECTED_PROFILE_HEADER
    ├── children.ts              # CHILD_PROFILES_MAX, childProfile*Schema (CH-1…CH-4)
    └── children.test.ts         # AC-18, границы имени, managerProfileId, состав DTO

apps/api/
├── drizzle/<NNNN>_*.sql         # profile: DROP одиночного FK, ADD составного FK и CHECK (R-15)
└── src/
    ├── app.ts                   # + childProfileRoutes
    ├── authz/
    │   ├── policy.ts            # + 5 действий childProfile.*; poolScope, profileScope (+ managerProfileId), childProfilesOf; − ownPool, ownProfile
    │   └── selected-profile.ts  # resolveSelectedProfile(db, actor, header) → SelectedProfile | 404; lockSelectedProfile(tx, scope) — FOR SHARE в L-12 (R-2, R-3, R-7)
    ├── db/schema/profile.ts     # profile_managed_by_family_fk, profile_not_self_managed_check
    ├── modules/children/
    │   ├── routes.ts            # CH-1…CH-5
    │   └── repository.ts        # CH-2, CH-4, CH-5 под lockFamily + reloadActor (R-6); CH-3 в childProfilesOf (R-8)
    ├── modules/family/membership.ts     # removeMember: 409 MANAGES_CHILD_PROFILE после assertOtherAdmin (F7)
    ├── modules/wishes/routes.ts         # W-1…W-5: resolveSelectedProfile → poolScope
    ├── modules/wishlists/routes.ts      # L-1…L-10: → profileScope
    ├── modules/events/routes.ts         # EV-1…EV-5: → profileScope
    ├── modules/wishlist-access/
    │   ├── routes.ts            # L-11…L-15: → profileScope
    │   └── repository.ts        # L-12: lockSelectedProfile первым запросом; кандидаты без управляющего (R-7)
    ├── test/
    │   ├── factories.ts         # createChildProfile (F7) — используется
    │   ├── isolation.ts         # + CH-3, CH-4, CH-5
    │   └── selected-profile.ts  # PROFILE_SCOPED_ROUTES, expectProfileIsolated (ключ роута), assertProfileIsolationCoverage (R-12)
    ├── modules/selected-profile-coverage.test.ts   # перечень роутов выбранного профиля
    ├── modules/{wishes,wishlists,events,wishlist-access}/forbidden.test.ts   # + C19 с X-Profile-Id
    ├── modules/public/guest-column.test.ts         # + формы тела CH-2, CH-4 (R-13)
    ├── logging.test.ts          # + CH-1…CH-5; W-1, W-2, L-12, L-14 с X-Profile-Id
    └── performance.test.ts      # + замер F8: CH-1…CH-5, W-1, W-2, L-1, EV-1 (R-16)

apps/web/src/
├── App.tsx                      # маршруты профиля: корень и /profiles/:profileId (ProfileRoute)
├── api/
│   ├── client.ts                # ApiFetchInit.profileId → X-Profile-Id
│   ├── query-keys.ts            # ключи W-, L-, EV- с профилем
│   ├── children.ts              # CH-1…CH-5
│   └── wishes.ts, wishlists.ts, events.ts, wishlist-access.ts   # + profileId
├── profiles/
│   ├── ProfileRoute.tsx         # контекст выбранного профиля, сверка с CH-1, переход при недоступности
│   ├── selected-profile.ts      # useSelectedProfile, profilePath
│   ├── ProfileSwitcher.tsx      # <select> в шапке
│   └── ProfileLabel.tsx         # метка «Профиль: …»
├── components/
│   ├── FamilyChildren.tsx       # блок «Детские профили»: список, формы, ConfirmDialog
│   └── WishlistAccess.tsx       # кандидаты без управляющего; подсказка о ссылках (FR-043)
├── pages/
│   ├── Layout.tsx               # + ProfileSwitcher; навигация с префиксом выбранного профиля
│   ├── FamilyPage.tsx           # + FamilyChildren; 409 MANAGES_CHILD_PROFILE E-12
│   └── Pool…, Wish…, Wishlist…, Event…Page.tsx  # profilePath в ссылках, ProfileLabel
├── i18n/error-message.ts        # + 2 кода
└── i18n/locales/                # ru.json, en.json: ключи контракта

e2e/
├── children.spec.ts             # US1…US8 по R-14; «Расход лимитов» в комментарии
├── admin-panel.spec.ts          # + шаги R-CHD-06 (F7, своя семья)
├── shared-family.setup.ts       # + 2 постоянных детских профиля через CH-2
├── support/
│   ├── app.ts                   # membersList — только список участников, подпись family.membersTitle (R-13)
│   ├── children.ts              # createChildViaApi, renameChildViaApi, deleteChildIfPresentViaApi, profilePath, createChildInUi, changeChildManagerInUi, childrenBlock, childrenList, childRow, profileSwitcher, profileLabel, waitForChildren, routeChildName, trackChildWrites
│   └── shared-family.ts         # + идентификаторы постоянных детских профилей
├── a11y.spec.ts                 # + переключатель, страницы ребёнка, блок «Детские профили» (R-17)
└── mobile.spec.ts               # + те же экраны при 360 px, геометрия строки (P-18)
```

Тесты лежат рядом с кодом: `*.test.ts`, `*.test.tsx`.

**Structure Decision**: существующее монорепо из ADR-001. Новые каталоги — `packages/shared/src/profiles`, `apps/api/src/modules/children`, `apps/web/src/profiles`. Модуль `children` импортирует `lockFamily`, `reloadActor` из `modules/family/lock-limits.ts` F7 — импорт в одну сторону. Переиспользуются без изменений: `displayNameSchema`, `displayNameValueSchema`, `stripInvisible`, `registerOriginCheck`, `requireActor`, `isUuid`, `lockProfile`, `expectIsolated`, `ConfirmDialog`, `FormField`. Меняются: `policy.ts` (области), обработчики W-, L-, EV- (вызов области), L-12, E-12, `apiFetch`, ключи запросов, маршруты и ссылки страниц F2–F5.

## Порядок реализации

| Шаг | Содержание                                                                                                                                                                                                                                                        | Зависит от |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 0   | ✅ Решения владельца по RK-1, R-11, RK-4, метке и CH-4 из другой семьи (2026-12-22); ✅ `/speckit-tasks`; ✅ ревью плана `security-reviewer` и `/speckit-analyze`, находки закрыты в документах (`research.md`)                                                   | —          |
| 1   | Merge F7 в `main`; rebase F8 на свежий `main`; сверка номеров миграций и правок `policy.ts`, `membership.ts`, `FamilyPage.tsx`, локалей (P-17; R-18)                                                                                                              | 0          |
| 2   | Контракт в `packages/shared`: `profiles/*`, 2 кода, с тестами                                                                                                                                                                                                     | 1          |
| 3   | Миграция `profile` и тест ограничений D-23; `authz`: действия, `resolveSelectedProfile`, области с тестами матрицы; `PROFILE_SCOPED_ROUTES`, тест покрытия, `expectProfileIsolated` — тесты до перевода роутов                                                    | 2          |
| 4   | Перевод W-, L-, EV- на область выбранного профиля с тестами столбца «Управляющий» до реализации; тесты F2–F5 без заголовка — без изменений                                                                                                                        | 3          |
| 5   | User Story 1: CH-1, CH-2 (лимит и гонка — тесты до реализации), C19 (`forbidden.test.ts`); блок «Детские профили» (список, создание), `aria-labelledby` списка участников для `membersList`; e2e US1; переключатель у Б в интерфейсе — e2e US2                    | 3          |
| 6   | User Story 2: маршруты `/profiles/:profileId`, `apiFetch` с заголовком, ключи кэша и тесты web с ключами строкой, переключатель, метка, недоступный профиль; поиск e2e-локаторов метки; e2e US2                                                                   | 4, 5       |
| 7   | User Story 3: изоляция — `expectProfileIsolated` на 25 роутах, «Член семьи», «admin», другая семья, `401`, AC-14, AC-19                                                                                                                                           | 4          |
| 8   | `security-reviewer` по US1–US3: `authz`, заголовок, область (гейт 3, P-3)                                                                                                                                                                                         | 6, 7       |
| 9   | User Story 4: вишлисты и события ребёнка, FR-014, FR-015; e2e US4                                                                                                                                                                                                 | 6          |
| 10  | User Story 5: L-12 без управляющего (R-7), AC-10, FR-022; блок «Доступ» без управляющего; e2e US5                                                                                                                                                                 | 9          |
| 11  | User Story 6: CH-4 (D-25, гонка L-12 и CH-4), E-12 `409 MANAGES_CHILD_PROFILE` (гонка с CH-4), AC-9; UI смены управляющего, подсказка о ссылках (FR-043) и отказ E-12; e2e US6 с разбором ссылки у `accessOwner` и шаги в `admin-panel.spec.ts`                   | 5, 10      |
| 12  | `security-reviewer` по US6: E-12 и блокировки (гейт 3)                                                                                                                                                                                                            | 11         |
| 13  | User Story 7: CH-3, CH-5 (каскад D-24), `ConfirmDialog`; e2e US7                                                                                                                                                                                                  | 5          |
| 14  | User Story 8: блок для member, действия по ролям; e2e US8                                                                                                                                                                                                         | 5, 13      |
| 15  | Polish: a11y, 360 px, производительность, `CLAUDE.md` (бюджет G-1, правило управляющих e2e, модуль `children`); ручной проход `quickstart.md` владельцем (P-14); финальное ревью `security-reviewer`, затем `reviewer`; `/verify-spec`; `docs/process-log.md`; PR | 6–14       |

- Исполнители — субагенты `.claude/agents` по зонам конституции VII.
- Шаги 9, 10, 13, 14 — волной «тесты → реализация → e2e», один агент на зону (P-7).
- Шаг 4 меняет обработчики 25 роутов одной задачей на модуль: роут, запись `PROFILE_SCOPED_ROUTES` и вызов `expectProfileIsolated` — вместе.
- Тесты API в одном worktree запускает один агент (`CLAUDE.md`, «Тесты»).
- Роут с параметром пути, запись в `ISOLATION_COVERED_ROUTES` и вызов `expectIsolated` — в одной задаче.
- Новый блок страницы семьи и переключатель в шапке — с поиском e2e-локаторов страниц по ролям и тексту (P-21, R-13).

## Зависимость от F7

Реализация F8 — после merge F7 (`specs/005-admin-panel`, PR #17) в `main` и rebase F8 (✅ Q-75; выполнено в T001, последняя миграция `main` — `0007_next_forge`). Ожидаемые точки стыка и конфликта — `research.md`, R-18:

- `packages/shared/src/auth/errors.ts` и тест числа кодов: F7 15 → 16, F8 16 → 18.
- `apps/api/src/authz/policy.ts`: действия F7 и F8 в одной таблице; замена `ownPool`, `ownProfile`.
- `apps/api/src/modules/family/membership.ts`: шаг R-CHD-06 в `removeMember` F7.
- `apps/api/src/modules/family/lock-limits.ts`: `lockFamily`, `reloadActor` — используются CH-2, CH-4, CH-5; пределы ожидания блокировки и `Tx` перенесены в `apps/api/src/db/lock-limits.ts` (T039-2).
- `apps/api/src/test/factories.ts` (`createChildProfile` F7), `isolation.ts`, `guest-column.test.ts` — записи обеих фич.
- `apps/web/src/pages/FamilyPage.tsx`, локали, `error-message.ts` — блоки и ключи обеих фич.
- `e2e/admin-panel.spec.ts` F7 — шаги R-CHD-06; `e2e/support/app.ts` — `membersList`.
- Миграция F8 — после `0007_next_forge` F7.
- `docs/domain-model.md` (D-19, D-20 F7 и D-23 F8), `docs/permissions.md`, `docs/prd.md` — строки обеих фич.

F8 не противоречит F7: E-11, E-12 по-прежнему отвечают `404` на детский профиль (FR-033 F7); смена роли не трогает `profile` (FR-024); блокировка семьи и порядок отказов F7 не меняются — F8 добавляет шаг после `LAST_ADMIN`. Если F7 до merge откажется от `lockFamily` или `reloadActor`, R-6 пересматривается до implement.

## Риски

| Риск                                                                      | Митигация                                                                                                                |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Роут F2–F5 игнорирует `X-Profile-Id` и пишет в пул управляющего           | `ownPool`, `ownProfile` удаляются; перечень `PROFILE_SCOPED_ROUTES` и тест покрытия по `listRoutes` (R-12)               |
| Новый роут F9+ под `/api/wishlists` без области выбранного профиля        | Тест покрытия падает на роуте вне перечня (R-12, R-20)                                                                   |
| Не-управляющий получает данные ребёнка                                    | `resolveSelectedProfile` в `authz`, `404` на каждом запросе; `expectProfileIsolated` × 6 случаев × 25 роутов (R-2, R-12) |
| Управляющий становится получателем вишлиста ребёнка (D-25)                | Условие L-12, удаление в CH-4, блокировка `FOR SHARE` строки ребёнка; тест гонки до реализации (R-7)                     |
| 21-й детский профиль или удаление управляющего при одновременных запросах | Блокировка семьи F7 для CH-2, CH-4, CH-5, E-12; тесты гонок до реализации (R-6)                                          |
| Список детских профилей ломает счёт `membersList` e2e F1, F7              | Сужение `membersList` до списка участников; `member` и admin общей семьи не управляют детьми (R-13, R-14)                |
| Шапка `accessOwner` и `parseMember2` меняется во время сценариев F3, F5   | Постоянные детские профили из `setup`: переключатель у них во всём прогоне (R-14)                                        |
| Конфликт rebase с F7                                                      | Шаг 1; перечень точек стыка R-18; новые файлы F8 — в своих каталогах (бриф)                                              |
| Гонка W-2 и CH-5 — `500`                                                  | RK-1 ✅ принят владельцем 2026-12-22 (R-19)                                                                              |
| Прежний управляющий читает вишлист ребёнка по сохранённой ссылке          | RK-4 ✅ принят владельцем 2026-12-22; подсказка перевыпустить или отозвать (FR-043, R-19)                                |
| admin назначает себя управляющим без журнала                              | RK-5 — известное ограничение, кандидат F15+ (R-19)                                                                       |
| Проверка права в репозитории L-12                                         | `lockSelectedProfile` в `authz` (R-7); T075 проверяет отсутствие сравнений `managed_by_profile_id` вне `authz`           |

## Решения человека

Решения 2026-12-22:

- ✅ RK-1 (`research.md`, R-19) → принять риск: `500` в гонке W-2 прежнего управляющего и CH-5 — известное ограничение; условие пересмотра — `23503` в Sentry прода.
- ✅ R-11 подтверждено: страницы без выбранного профиля — свой профиль; «Семья» → «Пул» ведёт в свой пул.
- ✅ S-1 → риск RK-4 и подсказка: ссылки при смене управляющего остаются (FR-042); admin и новый управляющий видят подсказку (FR-043); условие пересмотра — запрос пользователей или F6.
- ✅ I1 → метка выбранного профиля только у пользователя, который управляет хотя бы одним детским профилем (FR-009).
- ✅ I2 → CH-4 из другой семьи: admin — `404`, member любой семьи — `403` до поиска (C19).

Открытых решений нет.

## Complexity Tracking

Нарушений конституции нет; раздел не заполняется.
