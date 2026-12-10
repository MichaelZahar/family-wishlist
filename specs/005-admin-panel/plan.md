# Implementation Plan: F7 · Админ-панель

**Branch**: `005-admin-panel` | **Date**: 2026-12-07 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/005-admin-panel/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

admin меняет роль участника, удаляет участника вместе с аккаунтом и данными, переименовывает семью и видит историю приглашений; в семье всегда остаётся admin (FR-001…FR-042, R-FAM-01…06).

Подход: три новых роута и новый ответ E-6 на прямой записи Drizzle; эндпоинты плагина `organization` не вызываются. Проверка последнего admin — транзакция с блокировкой строки семьи `FOR NO KEY UPDATE` и повторным чтением актора. Удаление — `DELETE` аккаунта с каскадом БД; ссылки приглашений на профиль — `SET NULL` expand-миграцией. История — keyset-курсор F2.

| Решение                                                                                                                                                          | Запись             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| Прямая запись Drizzle; `updateMemberRole`, `removeMember`, `deleteUser` Better Auth не используются                                                              | `research.md`, R-1 |
| Удаление: ссылки сброса, действующие приглашения удаляемого, затем `user` с каскадом в одной транзакции                                                          | R-2                |
| Снятие роли admin и удаление admin удаляют все ссылки сброса пароля семьи (FR-042)                                                                               | R-2, R-4           |
| Контрактный тест Better Auth: сессия, вход, повторная регистрация, ссылки сброса после прямой записи                                                             | R-3                |
| D-19: блокировка `organization` `FOR NO KEY UPDATE`, `READ COMMITTED`, `lock_timeout` 5 с и `statement_timeout` 5500 мс запроса блокировки, актор перечитывается | R-4                |
| E-11 `PUT …/:profileId/role`, E-12 `DELETE …/:profileId`, E-13 `PATCH /family`; `409 LAST_ADMIN`                                                                 | R-5, R-7           |
| Действия `member.changeRole`, `member.remove`, `family.rename`; E-6 — `invitation.list`                                                                          | R-6                |
| История: объединение по `status`, имена на момент запроса, курсор F2, `created_at` → `timestamptz(3)`                                                            | R-8                |
| Миграция `0007_next_forge`: `created_by_profile_id` NULL, FK `SET NULL` × 2                                                                                      | R-9                |
| FR-036 F1 заменён FR-041: правки спеки и контракта F1 внесены; тесты и e2e F1 — задачами                                                                         | R-10               |
| Глобальный `401` → `/login` в web                                                                                                                                | R-11               |
| e2e — одна отдельная семья: 1 × E-1, 1 × E-10                                                                                                                    | R-12               |
| Управляющие символы в названии семьи — `400` на входе E-1, E-13                                                                                                  | R-17               |

## Technical Context

**Language/Version**: TypeScript 6.0 (ESM), Node.js 26

**Primary Dependencies**: Fastify 5 + `fastify-type-provider-zod`, zod 4.6, Drizzle ORM 0.45.4, Better Auth 1.7.23 (плагин `organization`); React 19, TanStack Query 5, i18next. Новых зависимостей нет

**Storage**: PostgreSQL 17; `family_invitation` — две FK `ON DELETE SET NULL`, `created_by_profile_id` NULL, `created_at` `timestamptz(3)`; миграция `apps/api/drizzle/0007_next_forge.sql` (`data-model.md`)

**Testing**: Vitest — `shared` (схемы F7), `api` (`app.inject()`, контрактный тест Better Auth, гонки D-19 через параллельные `inject`, `dbSnapshot`), `web` (Testing Library + jsdom); e2e — Playwright, отдельная семья; производительность — `RUN_PERF=1`

**Target Platform**: Linux-сервер (Railway, один сервис, ADR-002); браузеры N-UX-03

**Project Type**: web-application — монорепо `apps/api`, `apps/web`, `packages/shared`

**Performance Goals**: E-4, E-6 p95 ≤ 300 мс; E-11, E-12, E-13 p95 ≤ 500 мс, E-12 — участник с 500 желаниями (SC-009, N-PERF-01)

**Constraints**: права только в `authz`, `assertCan` до формата параметра и поиска (C12, C19); порядок отказов E-11, E-12 — `contracts/api.md`, «Общие правила»; D-19 атомарно при гонке (FR-007); каскад удаления в одной транзакции (D-20); полей брони нет (C13); email и токены вне журнала (C14); `Origin` на E-11…E-13 (N-SEC-13); expand-миграция (N-BAK-03); от 360 px (N-UX-01); `ru` и `en` (C15)

**Scale/Scope**: ≤ 10 семей × ≤ 30 профилей (`docs/nfr.md`, раздел 1); 3 новых роута, 1 изменённый ответ, 1 код ошибки, 3 действия `authz`, 0 новых таблиц и столбцов, 1 миграция

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

| Принцип или правило                           | Статус            | Как выполняется                                                                                                                                                      |
| --------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Спека раньше кода                          | ✅                | Спека из утверждённого брифа; FR-036 F1 заменён FR-041 в спеке F1 в том же PR (C16, R-10). ✅ Q-F7-1 → А: US4 сценарии 3 и 4, FR-033, AC-19 брифа уточнены           |
| I. Спека против PRD, ADR, NFR                 | ✅                | Противоречий нет: R-FAM-01…06, D-19, D-20, N-PRV-06, N-PRV-07, ADR-003, ADR-007 выполняются                                                                          |
| II. Трассируемость                            | ✅                | Роуты, действия `authz`, решения research ссылаются на FR, D-, N-, ✅ Q-                                                                                             |
| III. Тесты раньше реализации                  | ✅                | Тест по AC → реализация. Ячейки «Семья» `permissions.md` для E-6, E-11…E-13 — тесты матрицы и роутов; D-19 и D-20 — тесты гонок и каскада (`data-model.md`, I-1…I-4) |
| III, P-1. Контрактный тест библиотеки         | ✅ Запланирован   | Новых библиотек нет; поведение Better Auth после прямой записи — первая задача фазы основы (R-3)                                                                     |
| III, P-8/P-10. Падение теста при готовом коде | ✅ Запланирован   | Тесты F1 E-6 меняются под историю: падение подтверждается временной поломкой владельца зоны                                                                          |
| IV. Контракт первым                           | ✅                | `contracts/api.md` фиксируется здесь; `packages/shared/src/auth/` вносит `architect` после контрактного теста                                                        |
| V. Права только в `authz`                     | ✅                | `assertCan` с действиями R-6 в каждом роуте; повторная проверка под блокировкой — тоже `assertCan`. `409 LAST_ADMIN` — инвариант D-19, не право (R-4)                |
| V. Фильтр по `family_id`                      | ✅                | Семья — только из актора; цель ищется с `family_id` актора; `ISOLATION_COVERED_ROUTES` — E-11, E-12 (I-6)                                                            |
| V. Брони — на уровне сериализации             | ✅                | Схемы ответов F7 без полей брони; тест состава полей (FR-037)                                                                                                        |
| V. Своя криптография                          | ✅ Не применяется | Токены и пароли F7 не трогает; ссылки сброса удаляются строками `verification` по `value` (R-2)                                                                      |
| V. Секреты, токены, email вне логов           | ✅                | Роуты F7 не пишут email и имена; ошибки БД — тип и код (R-13)                                                                                                        |
| V, P-2. Логгер сторонней библиотеки           | ✅ Не применяется | Новых библиотек нет; Better Auth в F7 не вызывается                                                                                                                  |
| VI. Простота                                  | ✅                | Без зависимостей, таблиц, триггеров и очередей; блокировка одной строки; курсор и диалоги F1/F2 переиспользуются                                                     |
| VI. Архитектурное изменение — через ADR       | ✅                | Стек, хостинг, auth не меняются; Better Auth остаётся (ADR-003, ADR-007), модель данных — по D-20 и ✅ Q-51 из `domain-model.md`. Новый ADR не нужен                 |
| VII. Границы модулей                          | ✅                | Контракт — `architect`; API, миграция — `backend-dev`; web — `frontend-dev`; тесты `apps/**`, e2e — `test-engineer`; спеки F1, F7 — `architect`                      |
| VIII. Интерфейс                               | ✅                | Ключи `contracts/api.md`, «Ключи i18n», в `ru` и `en`; 360 px; e2e a11y и mobile на общей семье                                                                      |
| IX. Документация                              | ✅                | Артефакты по `docs/style-guide.md`                                                                                                                                   |
| Гейт 3, P-3. `security-reviewer`              | ✅                | Ревью плана 2026-12-08 — S-1…S-8 закрыты (`research.md`, «Правки по ревью безопасности плана»); после US1…US4 (T035) и перед PR — запланированы                      |
| DoD. Переменные окружения                     | ✅ Не применяется | Новых переменных нет                                                                                                                                                 |
| DoD, P-5. Принятый риск                       | ✅                | RK-1…RK-5 (`research.md`, R-15) приняты (✅ Q-F7-2 → А; RK-5 и расширение RK-1 — 2026-12-08); называются в описании PR                                               |
| DoD. Миграции обратно совместимы              | ✅                | `0007_next_forge` снимает NOT NULL, меняет действие FK и точность времени; код F4 работает с новой схемой (`data-model.md`, «Миграция»)                              |

**Повторная проверка после Phase 1** (2026-12-07): нарушений конституции нет. ✅ Q-F7-1 и ✅ Q-F7-2 решены человеком 2026-12-07; открытых вопросов нет.

## Project Structure

### Documentation (this feature)

```text
specs/005-admin-panel/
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
├── index.ts                     # реэкспорт схем F7
└── auth/
    ├── errors.ts                # + LAST_ADMIN
    ├── schemas.ts               # roleInputSchema, familyRenameInputSchema, familySchema, invitationHistory*;
    │                            #   invitationsResponseSchema удаляется после перехода API и web
    └── *.test.ts                # границы FamilyName, Role, объединение по status, курсор 1…128

apps/api/
├── drizzle/0007_next_forge.sql          # pnpm db:generate после rebase (P-17)
└── src/
    ├── auth/better-auth.contract.test.ts   # + блок F7: NV-7…NV-12 (R-3) — первая задача
    ├── authz/policy.ts          # + member.changeRole, member.remove, family.rename
    ├── plugins/errors.ts        # + LAST_ADMIN → 409
    ├── plugins/errors.test.ts   # + LAST_ADMIN в CONTRACT_STATUS
    ├── logging.test.ts          # + E-6, E-11…E-13: email, имена, токены вне журнала
    ├── db/schema/family-invitation.ts       # createdByProfileId NULL, onDelete set null × 2, createdAt precision 3
    ├── db/schema/family-invitation.test.ts  # каскад SET NULL
    ├── modules/family/
    │   ├── routes.ts            # + E-11, E-12, E-13
    │   ├── membership.ts        # транзакция с блокировкой: смена роли, удаление (R-4, R-2)
    │   ├── lock-limits.ts       # applyLockLimits, restoreStatementTimeout: пределы ожидания блокировки E-11…E-13 (R-4, R-7)
    │   ├── rename.ts            # E-13: транзакция с блокировкой семьи (R-7)
    │   ├── role.test.ts         # E-11, expectIsolated
    │   ├── remove.test.ts       # E-12, каскад, expectIsolated
    │   ├── last-admin.test.ts   # D-19: гонки E-11 × E-12
    │   ├── rename.test.ts       # E-13
    │   └── forbidden.test.ts    # C19: member → 403 до формата и поиска
    ├── modules/invitations/
    │   ├── admin-routes.ts      # E-6 → история с курсором
    │   ├── repository.ts        # listHistory; listActive удаляется
    │   ├── history.test.ts      # состояния, имена, пагинация, без токенов
    │   └── admin-routes.test.ts # ожидания FR-036 F1 → FR-041 (R-10)
    ├── test/isolation.ts        # + E-11, E-12
    ├── test/factories.ts        # addMember(ctx, family, opts?: UserOptions & { role? });
    │                            #   createInvitation(ctx, family, createdBy: TestUser | null, opts) + usedAt, revokedAt;
    │                            #   createChildProfile
    ├── test/factories.test.ts   # тест помощников
    └── performance.test.ts      # + E-4, E-6, E-11…E-13 (R-16)

apps/web/src/
├── App.test.tsx                 # глобальный 401 → /login
├── api/
│   ├── family.ts                # E-11, E-12, E-13
│   ├── invitations.ts           # E-6 с курсором
│   └── query-client.ts          # QueryCache/MutationCache: 401 → me = null (R-11)
├── i18n/error-message.ts         # + LAST_ADMIN → errors.lastAdmin
├── pages/
│   ├── Layout.test.tsx          # пункт «Приглашения» скрывается после смены своей роли
│   ├── FamilyPage.tsx           # действия строки, диалог удаления, переименование
│   ├── InvitationsPage.tsx      # история вместо списка действующих
│   └── SettingsPage.tsx         # блок «Удаление аккаунта»
└── i18n/locales/                # ru.json, en.json: family.*, invitations.history.*, settings.deleteAccount.*, errors.lastAdmin

e2e/
├── admin-panel.spec.ts          # отдельная семья, serial (R-12)
├── invitations.spec.ts          # шаги F1 под историю (R-10)
├── settings.spec.ts             # + текст процедуры удаления (общая семья)
├── a11y.spec.ts                 # + `/` с действиями admin и диалогом, `/invitations` с историей
└── mobile.spec.ts               # + те же экраны при 360 px
```

Тесты лежат рядом с кодом: `*.test.ts`, `*.test.tsx`.

**Structure Decision**: существующее монорепо из ADR-001. Новых каталогов нет. Роуты F7 — в `modules/family` (участники и семья) и `modules/invitations` (история). Транзакция D-19 — отдельный файл `modules/family/membership.ts`: её вызывают E-11 и E-12. Переиспользуются `registerOriginCheck`, конверт ошибок, `requireActor`, `assertCan`, курсор F2, `ConfirmDialog`, `DateTime`, `FormField`.

## Порядок реализации

| Шаг | Содержание                                                                                                                                                                                                                                | Зависит от |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 0   | ✅ Решения человека Q-F7-1, Q-F7-2; ✅ `/speckit-analyze` (`research.md`, «Правки по `/speckit-analyze`»); ✅ ревью плана `security-reviewer` 2026-12-08: S-1…S-8, решения человека (`research.md`, «Правки по ревью безопасности плана») | —          |
| 1   | Контрактный тест Better Auth NV-7…NV-12 (R-3); расхождение — возврат на plan                                                                                                                                                              | 0          |
| 2   | Контракт `packages/shared` с тестами схем                                                                                                                                                                                                 | 1          |
| 3   | Миграция `0007_next_forge`, схема `family-invitation.ts`, действия `authz`, фабрики                                                                                                                                                       | 2          |
| 4   | US1 + US2 + US3 + US4 (P1): E-11, E-12, транзакция D-19, изоляция, права; web: действия строки, диалог, самоудаление, глобальный `401`; e2e шаги 3–6, 9, 10                                                                               | 3          |
| 5   | `security-reviewer` по шагу 4 (гейт 3, P-3)                                                                                                                                                                                               | 4          |
| 6   | US5: E-6 история, `InvitationsPage`, правки тестов и e2e F1 (R-10); удаление `invitationsResponseSchema`                                                                                                                                  | 5          |
| 7   | US6: E-13, форма названия; e2e шаг 7                                                                                                                                                                                                      | 5          |
| 8   | US7: блок в настройках; e2e шаг 8, `settings.spec.ts`                                                                                                                                                                                     | 5          |
| 9   | Polish: производительность, a11y, 360 px, `CLAUDE.md`; ручной проход `quickstart.md` (P-14); `security-reviewer`, затем `reviewer`; `/verify-spec`; `docs/process-log.md`; PR                                                             | 6–8        |

- Исполнители — субагенты `.claude/agents` по зонам конституции VII.
- US1…US4 — одна волна: удаление и смена роли без D-19 и без прав не выпускаются (P1, необратимость).
- Шаги 6, 7, 8 независимы; выполняются волнами «тесты → реализация → e2e», один агент на зону (P-7).
- Тесты API в одном worktree запускает один агент (`CLAUDE.md`, «Тесты»).

## Риски

| Риск                                                                          | Митигация                                                                                                                                  |
| ----------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Гонка двух admin оставляет семью без admin                                    | Блокировка строки семьи и повторное чтение под ней; тесты всех сочетаний E-11 × E-12 параллельными `inject` (R-4)                          |
| Устаревший актор действует после снятия роли или удаления                     | Актор перечитывается под блокировкой, `assertCan` по актуальной роли (R-4)                                                                 |
| Удаление оставляет данные участника                                           | Каскад БД в одной транзакции; тест по всем таблицам с `user_id`/`profile_id` участника (R-2, I-3)                                          |
| Обновление Better Auth включает кеш сессии — удалённый остаётся вошедшим      | Контрактный тест NV-7, NV-10 (R-3)                                                                                                         |
| Ссылка сброса удалённого продолжает действовать                               | Удаление строк `verification` в транзакции; тест NV-11                                                                                     |
| Снятый или удалённый admin захватывает аккаунт по выпущенной им ссылке сброса | Снятие роли и удаление admin удаляют все ссылки семьи под блокировкой (FR-042); NV-12, T017, T022; остаток — RK-1                          |
| Приглашение удалённого admin принимает посторонний                            | Действующие приглашения удаляемого отзываются в транзакции E-12 (FR-017); снятого — RK-5                                                   |
| Зависшая транзакция семьи держит E-11…E-13 и пул                              | `lock_timeout` 5 с и `statement_timeout` 5500 мс на запрос блокировки; истечение (`55P03` или `57014`) — `500` (R-4, R-7); тест T027, T046 |
| Детский профиль (F8) ломает удаление управляющего                             | FK без каскада — ошибка, не тихое удаление; F8 решает до появления детских профилей (R-14)                                                 |
| Бюджет E-1 и E-10 исчерпан повтором в CI                                      | 1 × E-1, 1 × E-10 на F7; остальное — тесты API и web (R-12)                                                                                |
| ⚠️ Принятые риски RK-1…RK-5                                                   | `research.md`, R-15; приняты (✅ Q-F7-2; 2026-12-08)                                                                                       |

## Решения человека

Решения 2026-12-07 и 2026-12-08; открытых вопросов нет. Запись — `research.md`, «Решения человека».

- ✅ Q-F7-1 → А: переименование — `PATCH /api/family` без параметра; семья Б не адресуема. Спека (US4, FR-033) и AC-19 брифа уточнены.
- ✅ Q-F7-2 → А: RK-1…RK-4 приняты; называются в описании PR.
- ✅ 2026-12-08, ревью плана `security-reviewer` S-1…S-8: ссылки сброса семьи отзываются при снятии роли и удалении admin (FR-042); пересмотр ✅ Q-51 — приглашения удалённого отзываются (FR-017), снятого — RK-5; тест блокировки вторым соединением; `lock_timeout`; управляющие символы в названии семьи (R-17).

## Изменения вне `specs/005-admin-panel`

| Файл                                     | Изменение                                                                                                                                                                                                                                                  |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `specs/001-auth-family/spec.md`          | FR-036 F1, US3 сценарии 4 и 9, Edge Cases, Assumptions — замена списка действующих историей F7 (C16, R-10)                                                                                                                                                 |
| `docs/briefs/F7-admin-panel.md`          | AC-19: переименование меняет только семью актора (✅ Q-F7-1); AC-6: второе действие — `409`, `403` или `401` (`/speckit-analyze`, F1); пересмотр 2026-12-08: AC-12, правило приглашений удалённого, ✅ Q-51, ссылки сброса; статус «утверждён» не меняется |
| `docs/prd.md`                            | R-FAM-04: приглашения удалённого отзываются, снятого с роли — остаются в силе (пересмотр ✅ Q-51, 2026-12-08)                                                                                                                                              |
| `docs/domain-model.md`                   | D-20 и ✅ Q-51: отзыв действующих приглашений удалённого (2026-12-08)                                                                                                                                                                                      |
| `specs/001-auth-family/contracts/api.md` | E-6 и `/invitations` — ссылка на контракт F7; `FamilyName`: на входе E-1 — без управляющих символов ASCII (R-17)                                                                                                                                           |
| `docs/plan.md`                           | «Перенесено в F5»: правило `\p{Cf}` для названия семьи (R-17)                                                                                                                                                                                              |
| `docs/permissions.md`                    | «Семья»: строка «Отозвать приглашение из истории» вместо списка действующих (FR-041, R-10)                                                                                                                                                                 |

## Complexity Tracking

Нарушений конституции нет; раздел не заполняется.
