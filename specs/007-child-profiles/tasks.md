---
description: 'Task list for F8 · Детские профили'
---

# Tasks: F8 · Детские профили

**Input**: Design documents from `/specs/007-child-profiles/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/api.md, quickstart.md

**Tests**: обязательны. Конституция, принцип III: тест пишется первым и сначала падает.

**Organization**: задачи сгруппированы по user stories спеки. Обозначения: `CH-n` — роуты из `contracts/api.md`; `W-n` — роуты F2 и F3; `L-1…L-10`, `EV-n` — роуты F4; `L-11…L-15`, `SH-n`, `G-1` — роуты F5; `E-n` — роуты F1 и F7; `R-n` — решения из `research.md`; `RK-n` — принятые риски `research.md`, R-19; `I-n` — инварианты из `data-model.md`; `AC-n` — acceptance criteria брифа `docs/briefs/F8-child-profiles.md`. «Ребёнок» — детский профиль, «управляющий» — по глоссарию спеки.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: можно выполнять параллельно (другие файлы, нет зависимости от незавершённых задач)
- **[Story]**: user story спеки (US1…US8)
- Тесты лежат рядом с кодом: `*.test.ts`, `*.test.tsx`; e2e — в `e2e/`
- Выполненная задача отмечается `[x]` в нижнем регистре (C23)

## Правила выполнения

- Implement F8 начинается только после merge F7 в `main` и rebase ветки (✅ Q-75; T001). До T001 код F8 не пишется.
- Перед завершением каждой фазы: `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1).
- Тест раньше реализации (конституция III): в задаче теста ошибка `tsc` от ещё не созданного модуля, экспорта или типа считается падением теста. `test-engineer` завершает задачу теста, когда `pnpm lint` и `pnpm typecheck` дают ошибки только от ещё не созданных модулей и экспортов, а `pnpm test` — падения только новых тестов задачи. Код 0 по C1 — в задаче реализации (решение человека 2026-12-05, F2).
- Если hook `check.mjs` блокирует остановку агента из-за ошибок `tsc` от ещё не созданных модулей и экспортов — заглушки НЕ создаются: агент перечисляет ожидаемые ошибки в отчёте и останавливается повторно.
- Реализация уже есть — падение теста до реализации подтверждается временной поломкой продукта (конституция III, P-8). Поломку делает и откатывает владелец зоны по запросу `test-engineer` (P-10): `backend-dev` — `apps/api`, `frontend-dev` — `apps/web`, `architect` — `packages/shared`; после отката `git diff` зоны пуст. Результат — в отчёте `test-engineer`. Задачи с таким тестом помечены «P-8».
- Права проверяются только в `apps/api/src/authz/` (C12): `policy.ts` и `selected-profile.ts` (`resolveSelectedProfile` и `lockSelectedProfile` — единственные функции `authz`, читающие БД; R-3, R-7). Обработчик и репозиторий фильтр управления не собирают и `managed_by_profile_id` с актором не сравнивают, кроме применения области `ChildScope` (CH-3), созданной `childProfilesOf` в `authz`; в репозитории L-12 остаётся только условие кандидатов `profile.id <> managerProfileId` (D-25; `/speckit-analyze`, D1).
- Порядок проверок (`contracts/api.md`, «Порядок отказов»; R-4, C19):
  - W-, L-, EV- (25 роутов): порядок F2–F5 до `403 FORBIDDEN` включительно → `X-Profile-Id` (`resolveSelectedProfile`, `404`) → формат параметра пути (`isUuid`, `404`) → поиск в области → прочие отказы F2–F5;
  - CH-1: `401` → `403 FORBIDDEN`;
  - CH-2: `403 ORIGIN_NOT_ALLOWED` → `400` по телу → `401` → `403 FORBIDDEN` → блокировка семьи → актор перечитан (`401` или `403`) → управляющий (`404`) → `409 CHILD_PROFILE_LIMIT_REACHED`;
  - CH-3: `403 ORIGIN_NOT_ALLOWED` → `400` по телу → `401` → `403 FORBIDDEN` → формат `:profileId` (`404`) → детский профиль в области (`404`);
  - CH-4: `403 ORIGIN_NOT_ALLOWED` → `400` по телу → `401` → `403 FORBIDDEN` → формат `:profileId` (`404`) → блокировка семьи → актор перечитан (`401` или `403`) → детский профиль (`404`) → управляющий (`404`);
  - CH-5: `403 ORIGIN_NOT_ALLOWED` → `401` → `403 FORBIDDEN` → формат `:profileId` (`404`) → блокировка семьи → актор перечитан (`401` или `403`) → детский профиль (`404`);
  - E-12 (F7): порядок F7 до `409 LAST_ADMIN` включительно → `409 MANAGES_CHILD_PROFILE`.
- Каждый запрос CH-* и `resolveSelectedProfile` фильтрует по `family_id` актора (C5, D-01). CH-2, CH-4, CH-5 и E-12 — одна транзакция под `lockFamily` и `reloadActor` F7 (`apps/api/src/modules/family/lock-limits.ts`; R-6); CH-3 — без блокировки (R-8).
- Ответы сериализуются схемами контракта: `ChildProfile` — без `language`, `createdAt`, `familyId`, `userId` и полей брони (FR-035, I-8, C13).
- Роут с параметром пути, его запись в `ISOLATION_COVERED_ROUTES` (`apps/api/src/test/isolation.ts`) и вызов `expectIsolated` в названном файле — в задаче роута: иначе падает `apps/api/src/modules/route-coverage.test.ts`. Записи F8 — `contracts/api.md`, «Изоляция»: CH-3 → `modules/children/rename.test.ts`, CH-4 → `modules/children/manager.test.ts`, CH-5 → `modules/children/delete.test.ts`. Запись вносит `backend-dev` в задаче роута, как F5.
- Перечень `PROFILE_SCOPED_ROUTES` (`apps/api/src/test/selected-profile.ts`) — 25 роутов выбранного профиля; файл записи вызывает `expectProfileIsolated` с ключом каждого своего роута и `assertProfileIsolationCoverage` в `afterAll`; роут вне перечня или несуществующий файл — падение `apps/api/src/modules/selected-profile-coverage.test.ts`, невызванный ключ — падение файла записи (R-12, S-3). Новый роут под `/api/wishes`, `/api/wishlists`, `/api/events`, кроме `POST /api/wishes/parse`, без записи — падение теста покрытия.
- Web: выбранный профиль — сегмент адреса `/profiles/:profileId/…` (R-11, FR-041); страницы без выбранного профиля («Открытые мне», «Семья», «Настройки», «Приглашения») — всегда свой профиль; «Семья» → «Пул» ведёт в свой пул (✅ R-11, решение владельца 2026-12-22).
- Каждая строка UI — ключ i18n в `ru.json` и `en.json` одновременно (C15, FR-039); минимальный состав — `contracts/api.md`, «Ключи i18n»; совпадение наборов ключей проверяет `apps/web/src/i18n/index.test.ts`.
- Имена детских профилей в UI — после `stripInvisible`; в метке профиля и блоке «Детские профили» — в `<bdi>` (F5 R-17).
- e2e (R-14): создаёт, переименовывает, удаляет детские профили admin общей семьи (`SHARED_ADMIN_STATE`); сам управляющим не становится. Управляющий Б — `parseMember2`, новый управляющий В — `accessOwner`, получатель вишлиста ребёнка — admin общей семьи (`access.spec.ts` шаг 14 US4 F5 проверяет порядок «Открытые мне» `parseMember1`, F5 R-20), участник без управления — `parseMember1`, гость — контекст `openContext` без `storageState`. `member` и admin общей семьи управляющими НЕ становятся. Постоянные детские профили (управляющие `accessOwner` и `parseMember2`) — из `e2e/shared-family.setup.ts`; временный детский профиль `e2e/children.spec.ts` удаляется в конце сценария. R-CHD-06 в интерфейсе — шаги в `e2e/admin-panel.spec.ts` F7 на её отдельной семье. Выход из общих сессий ЗАПРЕЩЁН. Расход F8 за прогон: 0 × E-1, 0 × E-10; W-6 — 1 у `accessOwner`; L-14 — 1 у `parseMember2`; G-1 — ≤ 3 (итог прогона ≤ 18). Каждый блок указывает «Расход лимитов» в комментарии. 21-й детский профиль, гонки CH-2, E-12 и CH-4, L-12 и CH-4, 31-й W-6, изоляция семей, каскады D-24 — только тесты API.
- Контракт в `packages/shared` меняют только задачи T003–T005 (C3). Расхождение с `contracts/api.md` во время implement — стоп: агент, упёршийся в расхождение, сообщает оркестратору, решение принимает человек; правку `contracts/api.md` и `packages/shared` вносит `architect`, причина — в `research.md` (конституция IV; `/speckit-analyze`, D2).
- Миграция F8 генерируется `pnpm db:generate` после rebase (T007); номер не фиксируется (R-15, P-17). Правка миграций из git ЗАПРЕЩЕНА hook `.claude/hooks/guard-files.mjs`.
- Тесты API в одном worktree запускает один агент (`CLAUDE.md`, «Тесты»); БД — `wishlist_007_child_profiles_test` (C4).
- Волны P-7 (`docs/plan.md`, 4.1): истории P2 и ниже с общими файлами — волна тестов, затем реализация (`backend-dev` и `frontend-dev` параллельно), затем e2e; один агент на зону за волну.

## Исполнители

Оркестратор — главная сессия. Задачу выполняет агент-владелец зоны (конституция VII, `.claude/agents`).

| Задачи                                                                                                                                                                                                                            | Агент                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Контракт и его тесты, документы: T003–T005, T072, T078; разрешение конфликтов документов в T001; отметка статуса `Implemented` в T077; временная поломка `packages/shared` по P-10                                                | `architect`                     |
| Тесты и тестовые помощники: T006, T008, T009, T011–T015, T020–T024, T029–T033, T036–T038, T040, T041, T044, T045, T049–T052, T057–T060, T064, T067, T068; все `e2e/` (T025, T028, T035, T043, T048, T055, T063, T066, T069, T070) | `test-engineer`                 |
| Остальные задачи с путями `apps/api/**`, миграция: T007, T010, T016–T019, T026, T046, T053, T061; пересоздание миграции в T073                                                                                                    | `backend-dev`                   |
| Остальные задачи с путями `apps/web/**`: T027, T034, T042, T047, T054, T062, T065; ленивые маршруты в T071 при превышении                                                                                                         | `frontend-dev`                  |
| T039, T056                                                                                                                                                                                                                        | `security-reviewer`             |
| T075                                                                                                                                                                                                                              | `security-reviewer`, `reviewer` |
| T001, T002, T071, T073, T074 (с человеком), T076, T077 (кроме отметки статуса), T079                                                                                                                                              | оркестратор                     |

---

## Phase 1: Setup

**Purpose**: предусловие F7 (✅ Q-75), rebase, исходное состояние ветки (P-17)

Новых зависимостей и переменных окружения нет: P-1, P-2, P-4 не применяются (`research.md`, «Новые зависимости»).

- [x] T001 Предусловие implement (`plan.md`, «Порядок реализации», шаг 1; «Зависимость от F7»; `research.md`, R-15, R-18; ✅ Q-75): `git fetch`; F7 (`005-admin-panel`) смержена в `origin/main` — в `origin/main` есть `apps/api/drizzle/0007_next_forge.sql`, `apps/api/src/modules/family/lock-limits.ts`, `apps/api/src/modules/family/membership.ts`, `e2e/admin-panel.spec.ts`. F7 не смержена — стоп, implement не начинается. `git rebase origin/main` ветки `007-child-profiles`; конфликты — в документах ветки F8: `docs/domain-model.md` (D-19, D-20 F7 и D-23 F8), `docs/permissions.md` (раздел 2, «Семья»), `docs/prd.md`, `docs/README.md` — сохраняются строки обеих фич, разрешает `architect`. После rebase сверить точки стыка R-18 на свежем `main`: `lockFamily`, `reloadActor` экспортируются из `lock-limits.ts`; `removeMember` и `assertOtherAdmin` — в `membership.ts`; `createChildProfile` — в `apps/api/src/test/factories.ts`; `ERROR_CODES` — 16 кодов с `LAST_ADMIN`; `displayNameSchema` с отказом управляющих символов ASCII (F7 FR-044); последняя миграция — `0007_next_forge`; `membersList` в `e2e/support/app.ts` — все `listitem` в `main`; записи E-11, E-12 в `apps/api/src/test/isolation.ts` и тела E-11, E-13 в `bodyCandidates` `apps/api/src/modules/public/guest-column.test.ts`. Расхождение (F7 отказалась от `lockFamily` или `reloadActor`, другой номер или состав кодов) — стоп: `architect` пересматривает R-6, R-18 и `contracts/api.md` до T002 с решением человека. Миграцию F8 здесь НЕ генерировать (T007). Номер последней миграции `main` и итог сверки — в отчёте оркестратора для `docs/process-log.md`
- [x] T002 Проверить исходное состояние ветки после T001: `.env.local` worktree указывает на `wishlist_007_child_profiles`, `wishlist_007_child_profiles_test`, порты 3020 и 5193 (ADR-006, C4); `pnpm install`, `pnpm db:up`, `pnpm db:migrate` (миграции F7 к БД worktree); `pnpm lint && pnpm typecheck && pnpm test` — код 0 до первых изменений. Шаг 0 `plan.md`: решения владельца ✅ RK-1, ✅ R-11, ✅ RK-4 с подсказкой FR-043, ✅ метка только у управляющего, ✅ CH-4 из другой семьи — `404` admin и `403` member (2026-12-22); ревью плана `security-reviewer` (S-1…S-8) и `/speckit-analyze` выполнены, находки закрыты в `specs/007-child-profiles/` (`research.md`, «Ревью безопасности плана», «/speckit-analyze»). Красный прогон или незакрытый шаг 0 — стоп и разбор до T003

---

## Phase 2: Foundational

**Purpose**: контракт F8 в `packages/shared`, ограничения D-23 в `profile` и миграция, действия и области `authz`, `resolveSelectedProfile`, перечень `PROFILE_SCOPED_ROUTES`, перевод 25 роутов F2–F5 на область выбранного профиля — для всех user stories

**⚠️ CRITICAL**: user stories не начинаются, пока фаза не завершена. Исключение — US1 может начаться после T010 и T011 (см. «Dependencies»)

### Контракт

- [x] T003 [P] Написать тесты `packages/shared/src/profiles/children.test.ts` и `packages/shared/src/profiles/selected.test.ts` по `contracts/api.md`, «Типы», «Схемы `packages/shared`», «Примеры ошибок валидации» (R-1, R-4, R-10; FR-002, FR-006, FR-035; AC-18): `SELECTED_PROFILE_HEADER === 'x-profile-id'`; `CHILD_PROFILES_MAX === 20`; `childProfileCreateInputSchema` — «`{ displayName: DisplayName, managerProfileId: uuid }`»: примеры дают ровно указанные `fields` — `{ "displayName": "  ", "managerProfileId": "<uuid>" }` → `[{ "path": "displayName", "code": "too_small" }]`, `"<81 символ>"` → `too_big`, `"\u200B\u202E"` → `too_small`, `{ "displayName": "Маша" }` → `[{ "path": "managerProfileId", "code": "invalid_type" }]`, `"managerProfileId": "x"` → `invalid_format`; `"Ма\u202Eша"` → `"Маша"` (AC-18); 80 видимых символов с U+200B внутри принимаются, 81 видимый → `too_big`; U+0000 и U+007F → отказ управляющих символов ASCII F7 (FR-044 F7); `familyId`, `userId`, `language`, `avatarUrl` в теле отбрасываются (FR-002); `childProfileRenameInputSchema` — «`{ displayName: DisplayName }`»: `{}` → `[{ "path": "displayName", "code": "invalid_type" }]`; `childProfileManagerInputSchema` — «`{ managerProfileId: uuid }`»: `{ "managerProfileId": 1 }` → `[{ "path": "managerProfileId", "code": "invalid_type" }]`; `childProfileManagerSchema` — ключи ровно `profileId`, `displayName`; `childProfileSchema` — ключи ровно `id`, `displayName`, `manager`; `manager: null` не проходит («`manager` не бывает `null`»); `.encode` отбрасывает `language`, `createdAt`, `familyId`, `userId` и поле брони; `childProfilesResponseSchema` — `{ children: ChildProfile[] }`, 20 элементов принимаются, 21 → `too_big`; `displayName` ответа из одних символов FR-043 (строка до F5) сериализуется без изменений — `displayNameValueSchema`, без `.transform()` и `.overwrite()`; одинаковые имена у двух элементов допустимы. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T004 [P] Изменить тест числа кодов в `packages/shared/src/auth/schemas.test.ts` (R-4, R-13; `contracts/api.md`, «Коды ошибок»): `ERROR_CODES` содержит ровно 18 кодов без повторов (16 после F7 → 18), в составе `CHILD_PROFILE_LIMIT_REACHED` и `MANAGES_CHILD_PROFILE`; список `contractCodes` теста дополняется двумя кодами. Новый состав, не ослабление (C11). Тест падает
- [x] T005 Реализовать контракт строго по `contracts/api.md`, «Схемы `packages/shared`»: `packages/shared/src/auth/errors.ts` — `+ CHILD_PROFILE_LIMIT_REACHED`, `+ MANAGES_CHILD_PROFILE`; `packages/shared/src/profiles/selected.ts` — `SELECTED_PROFILE_HEADER = 'x-profile-id'`; `packages/shared/src/profiles/children.ts` — `CHILD_PROFILES_MAX = 20`, `childProfileManagerSchema`, `childProfileSchema`, `childProfilesResponseSchema` (`children` — `.max(CHILD_PROFILES_MAX)`), `childProfileCreateInputSchema`, `childProfileRenameInputSchema`, `childProfileManagerInputSchema` и типы `ChildProfileManager`, `ChildProfile`, `ChildProfilesResponse`, `ChildProfileCreateInput`, `ChildProfileRenameInput`, `ChildProfileManagerInput`; имена входа — `displayNameSchema` F1 без копии, имена ответов — `displayNameValueSchema`; `managerProfileId`, `id`, `profileId` — `z.uuid()`; реэкспорт из `packages/shared/src/index.ts`. `auth/schemas.ts` не меняется (R-18). Тесты T003, T004 зелёные; `pnpm vitest run --project shared` — код 0

### Таблица `profile`

- [x] T006 [P] Дополнить тест `apps/api/src/db/schema/profile.test.ts` по `data-model.md`, «Ограничения» (R-5; D-23, D-01, R-CHD-04; прямые вставки Drizzle): `profile_managed_by_family_fk` — «`FOREIGN KEY (managed_by_profile_id, family_id) REFERENCES profile (id, family_id) ON DELETE NO ACTION`»: детский профиль с управляющим другой семьи → `23503`; удаление профиля управляющего, пока он управляет, → `23503`, ребёнок на месте; `profile_not_self_managed_check` — «`managed_by_profile_id <> id`»: `UPDATE` ребёнка на самого себя → `23514`; ограничения `profile_managed_by_profile_id_profile_id_fk` в `pg_constraint` нет; у взрослого `managed_by_profile_id IS NULL` — FK не проверяется (`MATCH SIMPLE`); `profile_adult_xor_managed_check` — «`(user_id IS NULL) = (managed_by_profile_id IS NOT NULL)`» и `profile_adult_language_check` — «`user_id IS NULL OR language IS NOT NULL`» по-прежнему действуют; ребёнок с `user_id`, `language`, `avatar_url` = `NULL` и управляющим той же семьи вставляется; фабрика `createChildProfile` F7 совместима с составным FK. Тест падает; ожидаемые ошибки — «Правила выполнения»
- [x] T007 Изменить `apps/api/src/db/schema/profile.ts` по `data-model.md` (R-5, R-15): одиночный FK `managed_by_profile_id → profile.id` заменить составным `profile_managed_by_family_fk` — `foreignKey` `(managed_by_profile_id, family_id)` → `profile (id, family_id)`, `ON DELETE NO ACTION`, цель — `profile_id_family_uidx` F5; добавить `check('profile_not_self_managed_check', …)` с условием «`managed_by_profile_id <> id`»; столбцы не меняются. Перед генерацией `git fetch`: если в `origin/main` после T001 появились миграции — rebase и T001 повторно. `pnpm db:generate` → одна миграция после `0007_next_forge`, номер — какой присвоит `drizzle-kit` (P-17). Проверить SQL: `DROP CONSTRAINT profile_managed_by_profile_id_profile_id_fk` раньше `ADD CONSTRAINT profile_managed_by_family_fk` и `ADD CONSTRAINT profile_not_self_managed_check`; других `DROP` и `ALTER COLUMN` нет (expand, N-BAK-03). Если `drizzle-kit` переставил операции — правка порядка в только что сгенерированном файле в этой же задаче (как F5 T073); миграции из git не правятся (`guard-files.mjs`). `pnpm db:migrate` к БД своего worktree (C4). Номер миграции — в отчёте для `docs/process-log.md`. Тест T006 зелёный

### Права

- [x] T008 [P] Дополнить тест `apps/api/src/authz/policy.test.ts` по `research.md`, R-3, и `contracts/api.md`, «Права» (N-SEC-01; названия тестов ссылаются на строки `docs/permissions.md`, «Семья»): `can` для `member`, `admin` × `childProfile.list` ✅ ✅, `childProfile.create` ❌ ✅, `childProfile.rename` ✅ ✅, `childProfile.changeManager` ❌ ✅, `childProfile.delete` ❌ ✅; гость × каждое действие `childProfile.*` — `false`; `assertCan(member, 'childProfile.create')` бросает `AppError('FORBIDDEN')`; `childProfilesOf(admin)` → `{ familyId, managerProfileId: null }`, `childProfilesOf(member)` → `{ familyId, managerProfileId: actor.profileId }`; `poolScope(selected)` → `WishScope` `{ familyId, ownerProfileId: selected.profileId }`; `profileScope(selected)` → `ProfileScope` `{ familyId, profileId, managerProfileId }`; объектные литералы не присваиваются `SelectedProfile`, `WishScope`, `ProfileScope`, `ChildScope` (`// @ts-expect-error`); модуль больше не экспортирует `ownPool` и `ownProfile` (`import * as policy`, ключей нет) — эта проверка зеленеет в T019. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T009 [P] Написать тест `apps/api/src/authz/selected-profile.test.ts` для `resolveSelectedProfile(db, actor, header)` по `contracts/api.md`, «Выбранный профиль» (R-2, R-3, R-9; FR-011, FR-016, FR-033): нет заголовка → `{ familyId: actor.familyId, profileId: actor.profileId, managerProfileId: null }` без запроса к БД (`db`-заглушка, бросающая на любой запрос); заголовок = `actor.profileId` → свой профиль без запроса к БД; `id` детского профиля семьи актора с `managed_by_profile_id` = `profileId` актора → `{ profileId: <ребёнок>, managerProfileId: actor.profileId }`; одинаковый `AppError('NOT_FOUND')` для: не UUID, пустая строка, два значения через `, ` (Node склеивает повтор), массив значений, взрослый участник семьи, детский профиль под управлением другого, детский профиль другой семьи, взрослый другой семьи, несуществующий UUID; без кэша — после `UPDATE profile SET managed_by_profile_id` напрямую следующий вызов → `NOT_FOUND`, после удаления ребёнка — `NOT_FOUND` (FR-016). `lockSelectedProfile(tx, scope)` (R-7; `/speckit-analyze`, D1): своя область (`managerProfileId: null`) — без запроса к БД; область ребёнка под управлением актора — успех, строка ребёнка удерживается `FOR SHARE` (параллельный `UPDATE profile` той же строки ждёт до `COMMIT` — `waitForLockWaitOrSettle`); после прямого `UPDATE managed_by_profile_id` и после удаления ребёнка → `AppError('NOT_FOUND')`; запрос фильтрует `family_id = scope.familyId`. Предел ожидания (R-7, P-23; решение владельца 2026-12-22), по образцу теста `lockFamily` F7 в `apps/api/src/modules/family/last-admin.test.ts` (T027 R-4, S-6: второе соединение `pg.Client` держит блокировку, `LOCK_TIMEOUT_MS` 5000, допуск 2000): второе соединение держит строку ребёнка `SELECT … FOR UPDATE` дольше 5 с → `lockSelectedProfile` отклоняется с кодом `55P03` через 5…7 с; после отказа `statement_timeout` соединения — прежнее значение. Тест падает
- [x] T010 Реализовать в `apps/api/src/authz/policy.ts` (R-3): действия `childProfile.list`, `childProfile.create`, `childProfile.rename`, `childProfile.changeManager`, `childProfile.delete` по таблице R-3 рядом с действиями F7 (`member.changeRole`, `member.remove`, `family.rename`); брендированные `SelectedProfile` (`familyId`, `profileId`, `managerProfileId`), `ChildScope` (`familyId`, `managerProfileId | null`); `poolScope(selected)`, `profileScope(selected)` (`ProfileScope` + `managerProfileId`), `childProfilesOf(actor)`. Создать `apps/api/src/authz/selected-profile.ts`: `resolveSelectedProfile(db, actor, header)` — значение заголовка `SELECTED_PROFILE_HEADER` из `@family-wishlist/shared`; один запрос по PK `profile.id = <значение> AND family_id = actor.familyId AND user_id IS NULL AND managed_by_profile_id = actor.profileId`; иначе `AppError('NOT_FOUND')`; без кэша. В том же файле `lockSelectedProfile(tx, scope)` — для `scope.managerProfileId` ≠ `null` запрос `SELECT managed_by_profile_id FROM profile WHERE id = scope.profileId AND family_id = scope.familyId FOR SHARE`, значение ≠ `scope.managerProfileId` или строки нет → `AppError('NOT_FOUND')`; по образцу `reloadActor` F7 (D1); запрос `FOR SHARE` ограничен `lock_timeout` 5 с и `statement_timeout` 5,5 с, как `lockFamily` в `apps/api/src/modules/family/lock-limits.ts` (R-7; P-23). `ownPool` и `ownProfile` остаются до T019. `can`, `assertCan` и прочие области — чистые функции. Тесты T008 (кроме отсутствия `ownPool`, `ownProfile`), T009 зелёные

### Тестовые помощники

- [x] T011 Создать `apps/api/src/test/selected-profile.ts` и тесты `apps/api/src/test/selected-profile.test.ts`, `apps/api/src/modules/selected-profile-coverage.test.ts` (R-12; `contracts/api.md`, «Изоляция»; FR-033, AC-16): `PROFILE_SCOPED_ROUTES` — 25 записей `{ route, test }`: W-1…W-5 → `modules/wishes/selected-profile.test.ts`, L-1…L-10 → `modules/wishlists/selected-profile.test.ts`, EV-1…EV-5 → `modules/events/selected-profile.test.ts`, L-11…L-15 → `modules/wishlist-access/selected-profile.test.ts`; `expectProfileIsolated({ route, app, db, actorCookie, request, … })` — ресурс детского профиля Р, актор — управляющий Р; `X-Profile-Id` взрослого участника семьи, детского профиля без управления, детского профиля другой семьи, взрослого другой семьи, несуществующего UUID, не-UUID → `404 NOT_FOUND`, тело — только конверт (`expectEnvelope`), `dbSnapshot` без изменений; контроль — тот же запрос с заголовком Р не `404`. S-2: второй детский профиль Р2 того же управляющего — запрос к ресурсу Р2 и к ресурсу самого управляющего с заголовком Р → `404`, `dbSnapshot` без изменений; параметр помощника для идентификаторов в теле (`bodyIds`) — подстановка идентификаторов Р2 и управляющего → `404`. S-3: `route` — ключ записи `PROFILE_SCOPED_ROUTES`; помощник проверяет, что каждый его запрос обработан роутом ключа (метод и `routeOptions.url`, через `recordRoutes` или хук тестового приложения), и регистрирует вызов; экспорт `assertProfileIsolationCoverage(file)` для `afterAll` файла записи — множество вызванных ключей равно множеству записей перечня с этим `test`, иначе падение. Тест помощника: вызов с запросом другого роута — падение; файл без вызова одного ключа — падение `assertProfileIsolationCoverage`. Тест покрытия по образцу `route-coverage.test.ts` (`listRoutes`): каждый роут приложения под `/api/wishes`, `/api/wishlists`, `/api/events`, кроме `POST /api/wishes/parse`, — в перечне; каждая запись — зарегистрированный роут без повторов; `HEAD` при `GET` — как в `route-coverage.test.ts`; файл записи существует. Текстовый поиск `expectProfileIsolated` в файле ЗАПРЕЩЁН (S-3). Тест и реализация помощника в одной задаче — исключение: помощник не код продукта. Тест покрытия падает до T012–T015 (файлов нет): ожидаемо

### Область выбранного профиля: тесты

> Столбец «Управляющий» `docs/permissions.md` — «Пул желаний», «Вишлисты», «События» (SC-009; R-13). Каждая ячейка — успех с заголовком ребёнка; владелец ресурса — ребёнок; данные управляющего не изменены (FR-012, FR-013, I-5). Тесты F2–F5 без заголовка не меняются (R-2).

- [x] T012 [P] Тест `apps/api/src/modules/wishes/selected-profile.test.ts` для W-1…W-5 (R-2, R-3; FR-012, FR-013, FR-033; AC-4): управляющий с `X-Profile-Id` ребёнка — W-2 → `201`, строка `wish` с `owner_profile_id` ребёнка и `family_id` семьи ребёнка; W-1 — только желания ребёнка; W-3, W-4, W-5 желания ребёнка → `200`, `200`, `204`; пул управляющего не изменился; W-3 желания управляющего с заголовком ребёнка → `404` (D-02); заголовок = свой `profileId` — свой пул; без заголовка — как F2; `expectProfileIsolated` для каждого из W-1…W-5 с ключом роута, `afterAll` — `assertProfileIsolationCoverage` (S-2, S-3); порядок отказов — без сессии и с недопустимым заголовком → `401`, без `Origin` и с недопустимым заголовком → `403 ORIGIN_NOT_ALLOWED`, невалидное тело W-2 с недопустимым заголовком → `400`; с заголовком ребёнка и не-UUID `:wishId` → `404`. C19 (`/speckit-analyze`, C1): дополнить `apps/api/src/modules/wishes/forbidden.test.ts` — при отказе замоканного `assertCan` W-1…W-5 с `X-Profile-Id` чужого профиля (взрослый, ребёнок другой семьи) и не-UUID → `403`, не `404`; запроса к `profile` нет — `resolveSelectedProfile` не вызван (частичный мок `../../authz/selected-profile.js` со шпионом). Эта часть проходит до T016 — P-8 после T016: поломка — `backend-dev`, `resolveSelectedProfile` до `assertCan`. Тест падает
- [x] T013 [P] Тест `apps/api/src/modules/wishlists/selected-profile.test.ts` для L-1…L-10 (R-2, R-3; FR-012, FR-013, FR-033): управляющий с заголовком ребёнка — L-2 → `201` с владельцем-ребёнком; L-1 — только вишлисты ребёнка; L-3, L-4, L-5, L-6 вишлиста ребёнка; L-7 желаний ребёнка, L-8, L-9 (пул ребёнка), L-10 (вишлисты желания ребёнка) — успех; вишлисты управляющего не изменились; `expectProfileIsolated` для каждого из L-1…L-10 (ключ роута, `assertProfileIsolationCoverage`); S-2 — L-2 и L-4 с `eventId` события Р2 и управляющего, L-2 и L-7 с `wishIds` из пула Р2 и управляющего при заголовке Р → `404`, вишлист не изменён; порядок отказов — как T012; C19 — `apps/api/src/modules/wishlists/forbidden.test.ts` для L-1…L-10, как T012 (P-8 после T017). Тест падает
- [x] T014 [P] Тест `apps/api/src/modules/events/selected-profile.test.ts` для EV-1…EV-5 (R-2, R-3; FR-012, FR-013, FR-033): управляющий с заголовком ребёнка — EV-2 → `201`, `event.profile_id` ребёнка; EV-1 — только события ребёнка; EV-3, EV-4, EV-5 события ребёнка — успех; события управляющего не изменились; `expectProfileIsolated` для каждого из EV-1…EV-5 (ключ роута, `assertProfileIsolationCoverage`, S-2); порядок отказов — как T012; C19 — `apps/api/src/modules/events/forbidden.test.ts` для EV-1…EV-5, как T012 (P-8 после T018). Тест падает
- [x] T015 [P] Тест `apps/api/src/modules/wishlist-access/selected-profile.test.ts` для L-11…L-15 (R-2, R-3; FR-012): управляющий с заголовком ребёнка — L-11 вишлиста ребёнка → `200`; L-12 взрослому участнику без управления → `204`; L-13 → `204`; L-14 → `201`; L-15 → `204`; `expectProfileIsolated` для каждого из L-11…L-15 (ключ роута, `assertProfileIsolationCoverage`, S-2; для L-14 — с учётом лимита 30 / час: запросы помощника не превышают его); S-2 — L-12 с `profileIds` = [Р2] и [управляющий] при заголовке Р → `404`, строк нет; порядок отказов — как T012, для L-14 `429` — до `401` (F5); C19 — `apps/api/src/modules/wishlist-access/forbidden.test.ts` для L-11…L-15, как T012 (P-8 после T019). Исключение управляющего из получателей — US5 (T044). Тест падает

### Область выбранного профиля: реализация

- [x] T016 Перевести W-1…W-5 в `apps/api/src/modules/wishes/routes.ts` на область выбранного профиля (R-2, R-3): `requireActor` → `assertCan` → `resolveSelectedProfile(db, actor, request.headers[SELECTED_PROFILE_HEADER])` → `isUuid` параметра пути → репозиторий с `poolScope(selected)`. Пути, схемы, тела и ответы не меняются; `apps/api/src/modules/wishes/repository.ts` — только тип области, если нужен. W-6 (`modules/link-parse`) не меняется (FR-017). Тесты T012 и все тесты F2 зелёные
- [x] T017 Перевести L-1…L-10 в `apps/api/src/modules/wishlists/routes.ts` на `profileScope(selected)` по порядку T016 (R-2, R-3); репозитории F4 не меняются: D-02, D-13 держит прежнее условие `owner_profile_id = scope.profileId`. Тесты T013 и все тесты F4 зелёные
- [x] T018 Перевести EV-1…EV-5 в `apps/api/src/modules/events/routes.ts` на `profileScope(selected)` по порядку T016 (R-2, R-3). Тесты T014 и все тесты F4 по событиям зелёные
- [x] T019 Перевести L-11…L-15 в `apps/api/src/modules/wishlist-access/routes.ts` на `profileScope(selected)` по порядку T016 (R-2, R-3); условие L-12 — в US5 (T046). Удалить `ownPool`, `ownProfile` из `apps/api/src/authz/policy.ts`; обновить комментарии с этими именами в `apps/api/src/db/schema/wish.ts`, `wishlist.ts`, `event.ts`. Поиск по `apps/api/src`: вызовов `ownPool`, `ownProfile` нет. Тесты T008 (полностью), T011 (покрытие), T012–T015, все тесты F2–F5 зелёные

**Checkpoint**: миграция F8 применена; 25 роутов в `PROFILE_SCOPED_ROUTES`; `pnpm vitest run --project shared` и `pnpm lint && pnpm typecheck && pnpm test` зелёные

---

## Phase 3: User Story 1 - Создание детского профиля (Priority: P1) 🎯 MVP

**Goal**: admin создаёт детский профиль с именем и управляющим — взрослым участником семьи, в том числе собой; все участники видят список детских профилей; лимит 20 (FR-001…FR-006, FR-028 частично; CH-1, CH-2; AC-1…AC-3, AC-18, AC-20)

**Independent Test**: семья из admin и member Б; admin создаёт «Машу» с управляющим Б — у Б в переключателе есть «Маша», у admin нет; member через API создаёт детский профиль — `403`; при 20 детских профилях 21-й не создаётся

CH-1 и CH-2 без параметра пути: записей `ISOLATION_COVERED_ROUTES` нет, изоляция — отдельными проверками (R-12). Переключатель — US2: в US1 наличие «Маши» у Б проверяется по CH-1 (`manager.profileId`), в интерфейсе — e2e US2 (T035).

### Tests for User Story 1

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек («Правила выполнения»).

- [x] T020 [P] [US1] Тест `apps/api/src/modules/children/list.test.ts` для CH-1 (R-10; FR-008, FR-028, FR-035; AC-15, AC-19): нет детских профилей → `200 { children: [] }`; элемент — ключи ровно как в `childProfileSchema`: `id`, `displayName`, `manager` (`profileId`, `displayName`); порядок — `created_at` по возрастанию, при равенстве `id`; `manager.displayName` — текущее имя управляющего после E-3; member и admin получают одинаковый список; детских профилей семьи Б в CH-1 семьи А нет (R-12); полей `language`, `createdAt`, `familyId`, `userId` и брони нет; без сессии → `401`; `Cache-Control: no-store`; `HEAD /api/family/children` — как `GET` без тела
- [x] T021 [P] [US1] Тест `apps/api/src/modules/children/create.test.ts` для CH-2 (R-4…R-6; FR-001…FR-006; AC-1…AC-3, AC-18, AC-20): admin с управляющим member Б → `201 ChildProfile`; строка `profile`: `user_id`, `language`, `avatar_url` — `NULL`, `managed_by_profile_id` — Б, `family_id` — семья актора (FR-002, D-06, D-11); E-4 ребёнка не содержит (AC-1, AC-15); CH-1 содержит ребёнка с `manager.profileId` = Б (AC-1); управляющий — сам admin → `201` (US1 сценарий 2); AC-3 — `managerProfileId` детского профиля, взрослого другой семьи, несуществующего UUID → `404`, строк нет; профиль с `user_id` без строки `member` семьи (строка удалена в тесте напрямую) → `404`; примеры CH-2 таблицы «Примеры ошибок валидации» → `400` ровно с указанными `fields`, строк нет; `"Ма\u202Eша"` → `201`, имя `"Маша"` (AC-18); `familyId`, `userId`, `language`, `avatarUrl` в теле игнорируются; два профиля с одинаковым именем — оба `201`; FR-005 — при 20 детских профилях 21-й → `409 CHILD_PROFILE_LIMIT_REACHED`, строк нет; при 20 детских профилях и недопустимом управляющем (детский профиль, другая семья, несуществующий) → `404`, не `409`: порядок «управляющий → лимит» (`/speckit-analyze`, U1); FR-005 при одновременных запросах — два CH-2 при 19 (`pauseTransaction` из `apps/api/src/test/tx-gate.ts`): один `201`, один `409`, в семье 20 (I-3); невалидное тело без сессии → `400`; без сессии → `401`; member → `403 FORBIDDEN`, строк нет (AC-2); FR-036 — без `Origin` и с чужим → `403 ORIGIN_NOT_ALLOWED`; `reloadActor` — admin, снятый с роли (E-11) или удалённый (E-12), пока CH-2 ждёт блокировку семьи, → `403` или `401`, строк нет (R-6). Тест падает
- [x] T022 [P] [US1] Тест `apps/api/src/modules/children/forbidden.test.ts` (C19, R-4; FR-003): частичный мок `vi.mock('../../authz/policy.js', async (importOriginal) => ({ ...(await importOriginal()), assertCan: vi.fn() }))`, отказ — `mockImplementation`, бросающий `AppError('FORBIDDEN')`; CH-1 → `403`; CH-2 → `403` до поиска управляющего и счёта лимита; `assertCan` вызван с `childProfile.list`, `childProfile.create`; БД без изменений. CH-3…CH-5 дополняются в T051, T059. Тест падает
- [x] T023 [P] [US1] Дополнить `apps/api/src/modules/public/guest-column.test.ts` (R-13; FR-037): форма тела CH-2 `{ displayName, managerProfileId }` в `bodyCandidates` — расширение обхода, не ослабление (C11); CH-1, CH-2 с `Authorization: Bearer <действующий токен>` без cookie → `401`, `dbSnapshot` без изменений. Тест падает
- [x] T024 [P] [US1] Тесты `apps/web/src/components/FamilyChildren.test.tsx`, дополнения `apps/web/src/pages/FamilyPage.test.tsx`, `apps/web/src/i18n/error-message.test.ts` (R-11; FR-001, FR-002, FR-028; `contracts/api.md`, «Страницы web»): блок после списка участников — заголовок `family.children.title`, список `<ul aria-labelledby>`; строка — имя ребёнка в `<bdi>` после `stripInvisible`, `family.children.managerName` с именем управляющего; пусто — `family.children.empty`; два детских профиля — две строки в порядке CH-1; два детских профиля с одинаковым именем — две строки, действия каждой адресуют свой `id` (E2); список участников детских профилей не содержит и подписан `family.membersTitle` (`aria-labelledby`); admin — форма «Добавить детский профиль»: `family.children.create.name`, выбор `family.children.create.manager` из участников E-4, в том числе себя, `family.children.create.submit` → один `POST /api/family/children` с `{ displayName, managerProfileId }`, затем перезапрос CH-1; пустое имя → `family.children.errors.nameRequired` до запроса; `400` — ошибка под полем (`fieldErrorKey`); `409 CHILD_PROFILE_LIMIT_REACHED` → `errors.childProfileLimitReached` над формой; `404` → `errors.notFound` и перезапрос CH-1; `403` → `errors.forbidden`, перезапрос E-2 и CH-1; member формы создания не видит; `error-message.ts`: `CHILD_PROFILE_LIMIT_REACHED` → `errors.childProfileLimitReached`, `MANAGES_CHILD_PROFILE` → `errors.managesChildProfile`. Тест падает
- [x] T025 [P] [US1] Подготовить помощники e2e (R-13, R-14; P-15): `membersList(page)` в `e2e/support/app.ts` — только `listitem` списка с подписью `t('family.membersTitle')` (`getByRole('list', { name })`); поиск по `e2e/` всех вызовов `membersList` (`shared-family.setup.ts`, `invitations.spec.ts`, `existing-email.spec.ts`, `register.spec.ts`, `login.spec.ts`, `password-reset.spec.ts`, `a11y.spec.ts`, `mobile.spec.ts`, `admin-panel.spec.ts`) — ожидания не меняются; `e2e/support/children.ts` — `createChildViaApi(page, { displayName, managerProfileId })` через CH-2 из контекста страницы с `Origin` (образец — `shareWishlistViaApi`), `deleteChildViaApi(page, profileId)` (CH-5, работает после T061), `profilePath(profileId, path)`; результат поиска — в отчёте
- [x] T026 [US1] Создать `apps/api/src/modules/children/repository.ts` и `routes.ts` — CH-1, CH-2 (R-6, R-10): порядок «Правила выполнения»; CH-1 — `profile` ребёнка ⋈ `profile` управляющего по `(managed_by_profile_id, family_id)`, фильтр `family_id` актора, порядок `created_at`, `id`; CH-2 — одна транзакция: `lockFamily`, `reloadActor` из `apps/api/src/modules/family/lock-limits.ts` (импорт в одну сторону), управляющий: `profile.id = managerProfileId`, `family_id` актора, `user_id IS NOT NULL`, есть строка `member` семьи (иначе `404`); `count(*) FROM profile WHERE family_id AND user_id IS NULL` ≥ `CHILD_PROFILES_MAX` → `AppError('CHILD_PROFILE_LIMIT_REACHED')`; `INSERT INTO profile (family_id, managed_by_profile_id, display_name)`; ответ `201` по `childProfileSchema`. Проверка `Origin` (`registerOriginCheck`) на изменяющих роутах. Статус `409` для `CHILD_PROFILE_LIMIT_REACHED` и `MANAGES_CHILD_PROFILE` в `apps/api/src/plugins/errors.ts`. Зарегистрировать `childProfileRoutes` в `apps/api/src/app.ts`. Тесты T020–T023 и `route-coverage.test.ts` зелёные
- [x] T027 [P] [US1] Реализовать web US1: `apps/web/src/api/children.ts` (`useChildProfiles()`, `useCreateChildProfile()`), ключ `childProfilesQueryKey = ['family', 'children']` в `apps/web/src/api/query-keys.ts`; `apps/web/src/components/FamilyChildren.tsx` — список и форма создания для admin; вставка `<FamilyChildren />` в `apps/web/src/pages/FamilyPage.tsx` после списка участников; `<ul>` участников — `aria-labelledby` на заголовок `family.membersTitle` (для `membersList`, R-13); `apps/web/src/i18n/error-message.ts` — 2 кода; ключи `family.children.title`, `family.children.empty`, `family.children.managerName`, `family.children.create.title`, `…create.name`, `…create.manager`, `…create.submit`, `family.children.errors.nameRequired`, `errors.childProfileLimitReached`, `errors.managesChildProfile` в `ru.json` и `en.json`. От 360 px (N-UX-01). Тест T024 зелёный
- [x] T028 [US1] e2e US1 после T025–T027 (R-14): `e2e/shared-family.setup.ts` — после приглашений admin создаёт через CH-2 (`createChildViaApi`) два постоянных детских профиля: управляющий `accessOwner` и управляющий `parseMember2`; идентификаторы и имена — поля `SharedFamily` в `e2e/support/shared-family.ts`; комментарий «Расход лимитов» setup не меняется по E-1, E-10. Файл `e2e/children.spec.ts` — `test.describe.serial`, блок US1 — шаги 2, 3 `quickstart.md`: admin на «Семья» создаёт временный детский профиль с уникальным именем `Ма‮ша-…` (U+202E) и управляющим `parseMember2` за ≤ 3 действия (SC-001) — в блоке «Детские профили» имя без U+202E и «Управляющий: <имя `parseMember2`>»; в `membersList` ребёнка нет (AC-1, AC-15, AC-18); пустое имя и 81 символ — ошибка под полем, профиль не создан. Идентификатор временного профиля — для блоков US2…US7. Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14, 0 × G-1

**Checkpoint**: AC-1…AC-3, AC-18, AC-20 проходят в API-тестах; блок «Детские профили» с созданием; C19 для CH-1, CH-2

---

## Phase 4: User Story 2 - Пул ребёнка (Priority: P1)

**Goal**: управляющий переключается на ребёнка в шапке и ведёт его пул; выбранный профиль — в адресе страницы; метка профиля; страницы «Открытые мне», «Семья», «Настройки» — свои (FR-008…FR-012, FR-017, FR-040, FR-041; AC-4, AC-17)

**Independent Test**: управляющий «Маши» переключается на неё, создаёт желание вручную и по ссылке, изменяет одно, удаляет другое — желания в пуле «Маши»; после переключения на свой профиль его пул не изменён

API пула ребёнка готов в Phase 2 (T012, T016). Разбор по ссылке в пуле ребёнка в e2e — у `accessOwner` после смены управляющего (T055): бюджет W-6 R-14.

### Tests for User Story 2

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек («Правила выполнения»).

- [x] T029 [P] [US2] Тест `apps/api/src/modules/link-parse/shared-limit.test.ts` (FR-017, AC-17; R-13): 30 запросов W-6 актора за минуту без заголовка — не `429`; 31-й с `X-Profile-Id` ребёнка → `429 RATE_LIMITED` с `Retry-After`; W-6 с недопустимым `X-Profile-Id` отвечает как без заголовка (заголовок W-6 не читает, R-2). P-8: поломка — `backend-dev`, ключ лимита W-6 с добавкой значения заголовка
- [x] T030 [P] [US2] Дополнить тест `apps/web/src/api/client.test.ts` (R-2, R-11): `apiFetch(path, { profileId })` отправляет заголовок `SELECTED_PROFILE_HEADER` со значением `profileId`; без `profileId` заголовка нет; `apps/web/src/api/link-parse.ts` (W-6) заголовок не отправляет. Тест падает
- [x] T031 [P] [US2] Тесты `apps/web/src/profiles/ProfileRoute.test.tsx`, `apps/web/src/profiles/selected-profile.test.ts`, дополнения `apps/web/src/App.test.tsx` (R-11; FR-011, FR-033, FR-041; US2 сценарии 4, 7, 9; Edge Cases): `/profiles/:id/wishes` с `id` ребёнка под управлением актора по CH-1 — пул ребёнка, W-1 с заголовком `X-Profile-Id`, ключ кэша `['profile', id, …]`; адреса `wishes`, `wishes/new`, `wishes/:wishId`, `wishes/:wishId/edit`, `wishlists`, `wishlists/new`, `wishlists/:wishlistId`, `wishlists/:wishlistId/add`, `wishlists/:wishlistId/edit`, `events`, `events/new`, `events/:eventId/edit` под префиксом открывают те же страницы; `/profiles/:id` → `…/wishes`; `/profiles/<свой id>/wishes` → замена адреса на `/wishes`; `:profileId` не UUID, ребёнок под управлением другого, несуществующий → переход на `/wishes` и уведомление `profiles.unavailable` (US2 сценарий 9); `404` запроса W-1 на странице ребёнка → перезапрос CH-1; управление снято — `/wishes` и `profiles.unavailable`; при каждом переходе с `profiles.unavailable` данные профиля удалены из кэша — `queryClient.getQueryData` по ключам `['profile', <id>, …]` → `undefined` (`removeQueries`, не только инвалидация; S-5); `profilePath(path)` сохраняет префикс выбранного профиля; без префикса — свой профиль (FR-011); выход (`apps/web/src/auth/session-cache.ts`) удаляет ключи `profile`. Тест падает
- [x] T032 [P] [US2] Тесты `apps/web/src/profiles/ProfileSwitcher.test.tsx`, `apps/web/src/profiles/ProfileLabel.test.tsx`, дополнения `apps/web/src/pages/Layout.test.tsx` (R-11, R-17; FR-008…FR-010, FR-040; SC-002; US2 сценарии 2, 3, 5): нет управляемых детских профилей — переключателя нет (FR-008); `<select>` с подписью `profiles.switcher.label` вне `<nav>`; варианты — свой профиль (`profiles.switcher.own`, «{{name}} (я)») и детские профили с `manager.profileId` = `Me.profile.id` в порядке CH-1; дети других управляющих не показаны; два управляемых ребёнка — оба варианта в порядке CH-1; два ребёнка с одинаковым именем — два варианта с разными `value`, выбор каждого ведёт в свой `/profiles/:id/…` (E2); имена вариантов — после `stripInvisible`; выбор со страниц пула и желания → `/profiles/:id/wishes`, вишлистов → `…/wishlists`, событий → `…/events`, с прочих страниц → пул; выбор своего профиля — адрес без префикса; после выбора фокус — на заголовке `h1` страницы; навигация: «Пул», «Вишлисты», «События» — с префиксом выбранного профиля, «Открытые мне», «Семья», «Настройки», «Приглашения» — без префикса (FR-010); метка `profiles.label` («Профиль: {{name}}») — текст в `<bdi>` под заголовком, не `heading`, пока виден переключатель: у управляющего на своих страницах — с его именем, у пользователя без управляемых детей метки нет (FR-009, I1; решение владельца 2026-12-22); язык интерфейса — язык `Me` при выбранном ребёнке (FR-040). Тест падает
- [x] T033 [P] [US2] Дополнить тесты страниц пула `apps/web/src/pages/PoolPage.test.tsx`, `WishPage.test.tsx`, `WishCreatePage.test.tsx`, `WishEditPage.test.tsx` (R-11; FR-009, FR-012, FR-041; US2 сценарии 1, 8): под `/profiles/:id/…` каждый запрос W- несёт `X-Profile-Id`; ссылки и переходы после создания и изменения сохраняют префикс; метка ребёнка видна; страницы своего профиля — без заголовка `X-Profile-Id`; метка с именем пользователя — только если он управляет хотя бы одним ребёнком по CH-1, без управляемых детей метки нет, как F2 (FR-009, I1). Ключи кэша W-, L-, EV- меняются на `['profile', profileId ?? 'own', …]` (R-11): ожидания инвалидации с ключами строкой (`['wishes']`, `['wishlists']`, `['events']`, `['wishlists', id, 'access']`, `['wishes', wishId, 'wishlists']`) в существующих тестах web переводятся на константы `apps/web/src/api/query-keys.ts` нового вида — поиск по `apps/web/src/**/*.test.*`, в том числе `WishlistAccess.test.tsx`, `WishWishlists.test.tsx`, `EventCreatePage.test.tsx`; проверка та же, ключ новый — не ослабление (C11); перечень файлов — в отчёте. Тест падает
- [x] T034 [US2] Реализовать web US2 (R-11): `apps/web/src/api/client.ts` — поле `ApiFetchInit.profileId` → заголовок `SELECTED_PROFILE_HEADER`; `apps/web/src/api/query-keys.ts` — ключи W-, L-, EV- вида `['profile', profileId ?? 'own', …]`; клиенты `apps/web/src/api/wishes.ts`, `wishlists.ts`, `events.ts`, `wishlist-access.ts` берут выбранный профиль из контекста и передают `profileId`; `link-parse.ts` не меняется; `apps/web/src/profiles/selected-profile.ts` (`useSelectedProfile`, `profilePath`), `ProfileRoute.tsx` (сверка с CH-1, `profiles.unavailable` с `removeQueries({ queryKey: ['profile', <id>] })` — S-5, перезапрос CH-1 на `404`), `ProfileSwitcher.tsx`, `ProfileLabel.tsx`; `apps/web/src/App.tsx` — один список маршрутов профиля, смонтированный в корне и под `/profiles/:profileId` (`ProfileRoute`), страницы не дублируются; `apps/web/src/pages/Layout.tsx` — переключатель вне `<nav>`, пункты «Пул», «Вишлисты», «События» через `profilePath`; страницы `PoolPage.tsx`, `WishPage.tsx`, `WishCreatePage.tsx`, `WishEditPage.tsx` — ссылки через `profilePath`, `<ProfileLabel />` под заголовком (метка — только пока есть управляемые дети, FR-009); `apps/web/src/auth/session-cache.ts` — сброс ключей `profile` при выходе; ключи `profiles.switcher.label`, `profiles.switcher.own`, `profiles.label`, `profiles.unavailable` в `ru.json` и `en.json`. От 360 px. Тесты T030–T033 и все тесты web зелёные
- [x] T035 [US2] e2e US2 (R-13, R-14, P-15): сначала поиск по `e2e/` локаторов, которые меняет переключатель и метка у `accessOwner` и `parseMember2` (постоянные детские профили T028): `getByRole('combobox')`, `getByLabel`, `getByText` с именем участника, `first()` в шапке, последовательности `Tab` в `a11y.spec.ts`, `mobile.spec.ts`, `link-parsing.spec.ts`, `access.spec.ts`; найденное — правка теста без ослабления (C11) и запись в отчёте. Блок US2 `e2e/children.spec.ts` — шаги 1, 4, 6–8, 10 `quickstart.md`: admin и `member` — переключателя нет (US2 сценарий 5); `parseMember2` выбирает временный детский профиль за ≤ 2 действия (SC-002) — адрес `/profiles/<id>/wishes`, метка с именем ребёнка; создаёт два желания вручную, изменяет первое, удаляет второе — желания в пуле ребёнка, свой пул `parseMember2` без изменений (AC-4); обновление страницы и адрес желания в новой странице того же контекста — профиль ребёнка, метка (FR-041); две страницы — свой пул и пул ребёнка, по желанию в каждой — каждое в пуле своей страницы (US2 сценарий 8); из профиля ребёнка «Открытые мне», «Семья», «Настройки» — страницы `parseMember2` (FR-010); `parseMember1` открывает адрес пула ребёнка — свой пул и `profiles.unavailable` (US2 сценарий 9). Желания ребёнка остаются для US4. Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14, 0 × G-1

**Checkpoint**: AC-4 (вручную), AC-17, FR-041 проходят; переключатель и метка работают

---

## Phase 5: User Story 3 - Права и изоляция (Priority: P1)

**Goal**: данные ребёнка видит и меняет только управляющий; member, admin без управления и другая семья — `404`; ребёнок вне действий над участниками; ответы без брони (FR-007, FR-032, FR-033, FR-035, FR-037; AC-7, AC-14, AC-16, AC-19)

**Independent Test**: «Маша» управляется Б; member В, admin А без управления и пользователь другой семьи читают и меняют пул, события, неоткрытые вишлисты «Маши» через API — `404`; admin другой семьи меняет её управляющего — `404`, member любой семьи — `403`; данные не раскрыты и не изменены

Код уже ограничен областями (Phase 2): падение новых тестов подтверждается временной поломкой (P-8, P-10). Смена управляющего другой семьёй (CH-4) — T049. Тест N-PRV-01 с бронью — F6 (спека, Assumptions).

### Tests for User Story 3

- [x] T036 [P] [US3] Дополнить файлы `ISOLATION_COVERED_ROUTES` F2–F5 вызовами `expectIsolated` с ресурсом ребёнка без заголовка и с заголовком ребёнка (R-12; FR-032, SC-003; AC-7): `apps/api/src/modules/wishes/get.test.ts`, `update.test.ts`, `delete.test.ts`; `apps/api/src/modules/wishlists/get.test.ts`, `update.test.ts`, `delete.test.ts`, `wishes.test.ts`, `add-wishes.test.ts`, `remove-wish.test.ts`, `pool.test.ts`, `wish-wishlists.test.ts`; `apps/api/src/modules/events/get.test.ts`, `update.test.ts`, `delete.test.ts`; `apps/api/src/modules/wishlist-access/access.test.ts`, `share.test.ts`, `unshare.test.ts`, `link-issue.test.ts`, `link-revoke.test.ts` — под member В без управления и admin А без управления → `404`, `dbSnapshot` без изменений; рядом — тот же запрос управляющего с заголовком ребёнка проходит; списки `apps/api/src/modules/wishes/pool.test.ts` (W-1), `apps/api/src/modules/wishlists/list.test.ts` (L-1), `apps/api/src/modules/events/list.test.ts` (EV-1) member и admin без управления не содержат данных ребёнка. S-2 — управляющий двух детей Р и Р2: в тех же файлах запрос к ресурсу Р2 с заголовком Р → `404`, `dbSnapshot` без изменений. Тест называет ячейки «Член семьи», «admin» `docs/permissions.md`. P-8: поломка — `backend-dev`, условие `managed_by_profile_id = actor.profileId` снято в `resolveSelectedProfile`
- [x] T037 [P] [US3] Тест `apps/api/src/modules/children/rights.test.ts` (R-12, R-13; FR-007, FR-033, FR-035, FR-037; AC-14, AC-16, AC-19; US3 сценарии 2, 3, 5…7): AC-16 — две семьи, у ребёнка семьи А пул, вишлист, событие; пользователь семьи Б с `X-Profile-Id` ребёнка А на W-1, W-2, L-1, L-2, EV-1, EV-2 → `404`, `dbSnapshot` без изменений; CH-2 admin семьи Б с `managerProfileId` профиля семьи А → `404`, строк нет; AC-14 — детский профиль, созданный CH-2: E-5 (сброс пароля), E-11 (смена роли), E-12 (удаление участника) с его `:profileId` → `404`, строки не изменены; US3 сценарий 2 — вишлист ребёнка открыт admin А без управления: SH-1, SH-2 А → `200`, W-1 и L-3 с заголовком ребёнка → `404`; US3 сценарий 6 — управляющий с заголовком взрослого участника и детского профиля без управления → `404` (FR-033); AC-19 — ответы CH-1, CH-2 и W-1, W-3, L-1, L-3, L-6, EV-1 ребёнка содержат ровно ключи схем контракта, полей брони нет; FR-037 — 25 роутов выбранного профиля и CH-1 без сессии с заголовком ребёнка → `401`; S-4 — SH-1, SH-2 получателя и G-1 гостя с `X-Profile-Id` управляемого актором ребёнка отвечают тем же статусом и телом, что без заголовка (получатель — управляющий другого ребёнка семьи). P-8 (`/speckit-analyze`, C3): поломка — `backend-dev`, `resolveSelectedProfile` принимает любой UUID профиля как область (условия `family_id`, `user_id IS NULL` и `managed_by_profile_id` сняты) — AC-16 и US3 сценарий 6 падают; для S-4 — поломка SH-2: область `recipientOf` строится из `X-Profile-Id`
- [x] T038 [P] [US3] Дополнить тест `apps/web/src/App.test.tsx` (FR-037; US3 сценарий 7; `quickstart.md`, шаг 24): без сессии `/profiles/<id>/wishes`, `/profiles/<id>/wishlists/<id>`, `/profiles/<id>/events` → `/login`. P-8: поломка — `frontend-dev`, маршруты профиля вне `RequireAuth`

### Review

- [x] T039 [US3] Ревью безопасности US1–US3 (`plan.md`, шаг 8; P-3, гейт 3): агент `security-reviewer` по диффу `origin/main...HEAD` — `apps/api/src/authz/**`, `apps/api/src/db/schema/profile.ts`, миграция F8, `apps/api/src/modules/children/**`, `apps/api/src/modules/{wishes,wishlists,events,wishlist-access}/routes.ts`, `apps/api/src/test/selected-profile.ts`, `apps/api/src/plugins/errors.ts`, `packages/shared/src/profiles/**`, `apps/web/src/api/client.ts`, `apps/web/src/profiles/**`, `apps/web/src/App.tsx`. Проверить: C12, C19 (порядок «Правила выполнения»; T022), фильтр `family_id` в каждом запросе F8 (C5), заголовок `X-Profile-Id` без кэша и вне журнала (R-2, R-9, C14), отсутствие `ownPool`, `ownProfile` и литералов областей вне `apps/api/src/authz/`, полноту `PROFILE_SCOPED_ROUTES`. Находки HIGH и MEDIUM: тест (`test-engineer`) и исправление (владелец зоны) до начала Phase 6; запись — `docs/process-log.md`, F8, «Находки ревью»

**Checkpoint**: AC-7, AC-14, AC-16, AC-19 проходят; SC-003, SC-009 по 25 роутам; ревью US1–US3 закрыто

---

## Phase 6: User Story 4 - Вишлисты и события ребёнка (Priority: P2)

**Goal**: управляющий создаёт события ребёнка, вишлисты из его пула и привязывает вишлист к событию ребёнка; лимиты — на профиль (FR-013…FR-015; AC-5)

**Independent Test**: в пуле «Маши» 3 желания; управляющий создаёт событие «День рождения Маши», вишлист с привязкой к нему, добавляет 3 желания — вишлист и событие принадлежат «Маше»; добавление желания управляющего и привязка к его событию — отказ

US4…US8 выполняются волнами «тесты → реализация → e2e», один агент на зону (P-7). API — Phase 2 (T013, T014, T017, T018): тесты API — P-8.

### Tests for User Story 4

- [x] T040 [P] [US4] Тест `apps/api/src/modules/wishlists/child-owner.test.ts` (R-4; FR-013…FR-015; AC-5; D-02, D-13, D-15, D-17; I-5, I-6): с заголовком ребёнка EV-2 «День рождения Маши» → событие ребёнка; L-2 с `eventId` события ребёнка → `201`, L-7 с 3 `wishIds` ребёнка → `204`, владелец — ребёнок; вишлисты и события управляющего без изменений; FR-014 — L-2 и L-4 с `eventId` события управляющего → `404`; L-7 с `wishIds` управляющего → `404`, вишлист не изменён; FR-015 — у управляющего 50 вишлистов и 50 событий: L-2 и EV-2 ребёнка → `201`; у ребёнка 50 вишлистов → 51-й `409 WISHLIST_LIMIT_REACHED`, 50 событий → 51-е `409 EVENT_LIMIT_REACHED`; US4 сценарий 4 — L-4, L-5, EV-4, EV-5 ребёнка меняют только данные ребёнка. P-8: поломка — `backend-dev`, `profileScope(selected)` в L-2 заменён областью актора
- [x] T041 [P] [US4] Дополнить тесты страниц `apps/web/src/pages/WishlistsPage.test.tsx`, `WishlistPage.test.tsx`, `WishlistCreatePage.test.tsx`, `WishlistAddPage.test.tsx`, `WishlistEditPage.test.tsx`, `EventsPage.test.tsx`, `EventCreatePage.test.tsx`, `EventEditPage.test.tsx`, `apps/web/src/components/WishWishlists.test.tsx` (R-11; FR-009, FR-013): под `/profiles/:id/…` запросы L-, EV- несут `X-Profile-Id`; варианты события в форме вишлиста — события ребёнка (EV-1 с заголовком); ссылки и переходы после создания, изменения и удаления — с префиксом; метка ребёнка на страницах вишлистов, вишлиста и событий; свой профиль — как F4. Тест падает

### Implementation for User Story 4

- [x] T042 [US4] Реализовать в страницах `apps/web/src/pages/WishlistsPage.tsx`, `WishlistPage.tsx`, `WishlistCreatePage.tsx`, `WishlistAddPage.tsx`, `WishlistEditPage.tsx`, `EventsPage.tsx`, `EventCreatePage.tsx`, `EventEditPage.tsx` и компоненте `apps/web/src/components/WishWishlists.tsx` ссылки и переходы через `profilePath`, `<ProfileLabel />` под заголовком (R-11). Падения T040 после отката поломки — правка `backend-dev` в T017, T018. Тест T041 зелёный
- [x] T043 [US4] e2e US4 (R-14): `e2e/support/wishes.ts` и `e2e/support/wishlists.ts` — необязательный параметр `profileId` у помощников создания через W-2, L-2, EV-2 (заголовок `X-Profile-Id`). Блок US4 `e2e/children.spec.ts` — шаг 9 `quickstart.md`: `parseMember2` в профиле временного ребёнка (3 желания через W-2 с `profileId`) создаёт событие «День рождения …», вишлист с привязкой к нему и добавляет 3 желания в интерфейсе — вишлист и событие на страницах ребёнка; на своих страницах `parseMember2` их нет (AC-5). Вишлист ребёнка остаётся для US5. Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14, 0 × G-1

**Checkpoint**: AC-5, FR-014, FR-015 проходят

---

## Phase 7: User Story 5 - Открытие вишлиста ребёнка (Priority: P2)

**Goal**: управляющий открывает вишлист ребёнка взрослым семьи и по ссылке; управляющий — не получатель; получатель и гость видят имя ребёнка, имени управляющего нет (FR-018…FR-020, FR-022; AC-6, AC-10, AC-11; D-25)

**Independent Test**: управляющий открывает вишлист «Маши» member В и по ссылке — В видит вишлист на странице «Открытые мне» с владельцем «Маша»; гость видит «Маша»; имени управляющего нет в ответах; открытие вишлиста себе и «Маше» — отказ

### Tests for User Story 5

- [x] T044 [P] [US5] Тест `apps/api/src/modules/wishlist-access/child-share.test.ts` (R-7; FR-018, FR-019, FR-022; AC-6, AC-10, AC-11; D-07, D-25; I-4): AC-10 — управляющий без заголовка L-12 своего вишлиста с `profileIds` = [ребёнок] → `404`, строк нет (условие F5 `user_id IS NOT NULL`); AC-11 — с заголовком ребёнка L-12 с `profileIds` = [управляющий] → `404`; [управляющий, взрослый В] → `404`, ни одна строка не создана; [детский профиль] → `404`; [В] → `204`; R-7 — L-12 с заголовком ребёнка приостановлен перед первым запросом (`pauseTransaction`), управление снято прямым `UPDATE`, транзакция продолжена → `404`, строк нет; FR-022 — SH-1, SH-2, G-1 вишлиста ребёнка: `ownerDisplayName` — имя ребёнка, имени управляющего нет в теле ответа (поиск строки по JSON); US5 сценарий 2 — после L-13 следующий SH-2 В → `404`, после L-15 G-1 → `404`; FR-017 для L-14 (`/speckit-analyze`, C2) — 30 × L-14 актора в своём профиле за час (вишлисты актора), 31-й с `X-Profile-Id` ребёнка → `429 RATE_LIMITED` с `Retry-After`, ссылка ребёнка не выпущена. P-8 для FR-017: поломка — `backend-dev`, ключ лимита L-14 с добавкой значения заголовка. P-8 для AC-10 и FR-022: поломка — `backend-dev`, условие `user_id IS NOT NULL` снято в L-12; `ownerDisplayName` из профиля управляющего. R-7, P-23 (решение владельца 2026-12-22): второе соединение держит строку ребёнка `FOR UPDATE` дольше 5 с → L-12 в области ребёнка → `500 INTERNAL_ERROR` через 5…7 с, строк `wishlist_share` не добавлено, в журнале `55P03` без SQL; после `ROLLBACK` повтор → `204` (образец — `last-admin.test.ts` F7). Часть AC-11 и R-7 падает до T046
- [x] T045 [P] [US5] Дополнить тест `apps/web/src/components/WishlistAccess.test.tsx` (R-11; FR-020; US5 сценарий 5): на вишлисте выбранного ребёнка кандидаты — участники E-4 без `Me.profile.id` (управляющий) и без текущих получателей; детских профилей среди кандидатов нет; на своём вишлисте — как F5 (без владельца). Тест падает

### Implementation for User Story 5

- [x] T046 [US5] Изменить L-12 в `apps/api/src/modules/wishlist-access/repository.ts` (R-7; `/speckit-analyze`, D1): первый запрос транзакции — вызов `lockSelectedProfile(tx, scope)` из `apps/api/src/authz/selected-profile.ts` (T010); отказ функции — `404`, доступ не создан; сравнения `managed_by_profile_id` с управляющим в репозитории нет (C12). Условие кандидатов дополняется `profile.id <> scope.managerProfileId` (D-25, правило данных); прочие условия F5 R-8 не меняются. Тест T044 зелёный
- [x] T047 [P] [US5] Изменить кандидатов в `apps/web/src/components/WishlistAccess.tsx` (R-11, FR-020): при выбранном ребёнке — E-4 без `Me.profile.id` и текущих получателей. Тест T045 зелёный
- [x] T048 [US5] e2e US5 (R-14) — шаги 11, 12 `quickstart.md`, блок US5 `e2e/children.spec.ts`: `parseMember2` на вишлисте временного ребёнка → «Доступ» — `parseMember2` среди кандидатов нет; открывает вишлист admin и `accessOwner`; выпускает ссылку; admin на «Открытые мне» — вишлист по названию, владелец — имя ребёнка, имени `parseMember2` нет (AC-6, FR-022); гость (`openContext` без `storageState`) по ссылке — имя ребёнка; `parseMember2` отзывает доступ admin — после обновления у admin «Вишлист недоступен» (US5 сценарий 2); снова открывает вишлист admin (для US7). Ссылка остаётся активной для US6. Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 1 × L-14 (`parseMember2`), ≤ 1 × G-1

**Checkpoint**: AC-6, AC-10, AC-11 (открытие) проходят; D-25 в L-12

---

## Phase 8: User Story 6 - Смена управляющего (Priority: P2)

**Goal**: admin меняет управляющего; прежний теряет доступ из своей учётной записи со следующего запроса; доступы нового к вишлистам ребёнка удаляются, ссылки остаются, admin и новый управляющий видят подсказку о них; участника-управляющего удалить нельзя (FR-016, FR-021, FR-023…FR-027, FR-042, FR-043; AC-8, AC-9, AC-11, AC-12; R-CHD-03, R-CHD-06)

**Independent Test**: «Маша» управляется Б, вишлист «Маши» открыт В; удаление Б — `409`; admin назначает управляющим В — следующий запрос Б к данным «Маши» — `404` без повторного входа, В ведёт пул «Маши», доступа В к её вишлисту нет; удаление Б после смены — Б удалён

### Tests for User Story 6

- [x] T049 [P] [US6] Тест `apps/api/src/modules/children/manager.test.ts` для CH-4 (R-4, R-6, R-7; FR-004, FR-016, FR-021, FR-023, FR-042; AC-3, AC-8, AC-11): admin → `200 ChildProfile` с новым управляющим; AC-8 — следующий запрос прежнего управляющего с заголовком ребёнка (W-1, W-2, L-1) → `404` без повторного входа, новый → `200`; CH-1 — новый `manager`; FR-021 — строки `wishlist_share` нового управляющего на вишлисты ребёнка удалены, строки других получателей и на вишлисты других профилей не изменены; FR-042 — `share_link` не изменены, L-11 нового управляющего — `link.active: true`, L-15 нового отзывает ссылку, выпущенную прежним, G-1 → `404`; тот же управляющий → `200` без записи, доступы не изменены; admin назначает себя, будучи получателем, — его доступ удалён (Edge Cases); AC-3 — `managerProfileId` детского профиля, взрослого другой семьи, несуществующего UUID, профиля с `user_id` без строки `member` → `404`, управляющий не изменён; `:profileId` взрослого, несуществующий, не-UUID → `404`; `expectIsolated` — под admin другой семьи и с детским профилем другой семьи, рядом — под admin своей семьи `200`; AC-16, US3 сценарий 3 (решение владельца 2026-12-22, I2) — admin другой семьи на CH-4 ребёнка → `404`, member другой семьи → `403 FORBIDDEN` до поиска, управляющий не изменён; RK-4 — после CH-4 ссылка, выпущенная прежним управляющим, отвечает G-1 `200` до отзыва (FR-042); пример `{ "managerProfileId": 1 }` → `400` `[{ "path": "managerProfileId", "code": "invalid_type" }]`; параметр длиннее 100 → `400`, `fields: []`; невалидное тело без сессии → `400`; без сессии → `401`; member, в том числе управляющий, → `403`, управляющий не изменён (US6 сценарий 8); без `Origin` и с чужим → `403 ORIGIN_NOT_ALLOWED`; `reloadActor` — admin, снятый с роли во время ожидания блокировки, → `403`; гонка D-25 (R-7) — L-12 прежнего управляющего на нового держит `FOR SHARE` (`pauseTransaction` перед `COMMIT`), CH-4 ждёт (`waitForLockWaitOrSettle`), после обоих доступа нового управляющего нет; CH-4 зафиксирован раньше — L-12 → `404`. Тест падает
- [x] T050 [P] [US6] Тест `apps/api/src/modules/family/manages-child.test.ts` для E-12 и смены роли (R-4, R-6; FR-024…FR-026; AC-9, AC-12; I-2): member Б управляет ребёнком — E-12 Б → `409 MANAGES_CHILD_PROFILE`, `dbSnapshot` без изменений (AC-12); Б управляет двумя — `409`; после CH-4 на В — E-12 Б → `204`, ребёнок управляется В (US6 сценарий 5); последний admin, который управляет ребёнком, → `409 LAST_ADMIN`, не `MANAGES_CHILD_PROFILE` (FR-026); E-12 Б одновременно с CH-4 его ребёнка (`pauseTransaction`) — исход `409` или `204` после смены, у ребёнка всегда управляющий, `500` и `23503` нет (FR-025); AC-9 — E-11 управляющего admin → member при втором admin: управление не изменилось, CH-2, CH-4, CH-5 снятого → `403`; E1 (Edge Cases, D-22) — E-12 участника В, получателя вишлиста ребёнка, → `204`: строки `wishlist_share` В на вишлист ребёнка нет, строка `profile` ребёнка, его вишлисты и доступы других получателей не изменены; S-4 — E-12 с `X-Profile-Id` управляемого актором ребёнка отвечает как без заголовка (`409`, `204`, `404` по случаю). Тесты E-12 F7 (`remove.test.ts`, `last-admin.test.ts`, `remove-race.test.ts`) не меняются. Тест падает
- [x] T051 [P] [US6] Дополнить `apps/api/src/modules/public/guest-column.test.ts` формой тела CH-4 `{ managerProfileId }` в `bodyCandidates` (R-13) и `apps/api/src/modules/children/forbidden.test.ts` — CH-4 → `403` для своего, чужого и не-UUID `:profileId` до поиска, `assertCan` с `childProfile.changeManager`, БД без изменений (C19). Тест падает
- [x] T052 [P] [US6] Дополнить тесты `apps/web/src/components/FamilyChildren.test.tsx`, `apps/web/src/pages/FamilyPage.test.tsx`, `apps/web/src/profiles/ProfileSwitcher.test.tsx` (R-11; FR-023, FR-027; US6 сценарий 6): admin — «Сменить управляющего» (`family.children.manager.action`): выбор `family.children.manager.select` из E-4, в том числе себя; `family.children.manager.save` → один `PUT /api/family/children/:id/manager`; `family.children.manager.cancel` — без запроса; после `200` — перезапрос CH-1, сброс ключей `profile`; `404` → `errors.notFound` и перезапрос CH-1; member действия нет; E-12 `409 MANAGES_CHILD_PROFILE` → `errors.managesChildProfile` над списком участников, участник в списке; после перезапроса CH-1 ребёнок пропадает из переключателя прежнего управляющего; FR-043 (RK-4) — после `200` CH-4 admin видит `family.children.manager.linksKept` в блоке «Детские профили»; `apps/web/src/components/WishlistAccess.test.tsx` — на вишлисте выбранного ребёнка с активной ссылкой (L-11 `link.active: true`) подсказка `wishlists.access.link.childKeptHint` рядом со статусом ссылки, без активной ссылки и на своём вишлисте — нет. Тест падает

### Implementation for User Story 6

- [x] T053 [US6] Добавить CH-4 в `apps/api/src/modules/children/repository.ts` и `routes.ts` (R-6): одна транзакция — `lockFamily`, `reloadActor`; детский профиль `id`, `family_id`, `user_id IS NULL` (иначе `404`); управляющий — как шаг 1 CH-2 (иначе `404`); тот же — `200` без записи; `UPDATE profile SET managed_by_profile_id`; `DELETE FROM wishlist_share WHERE family_id AND recipient_profile_id = <новый> AND wishlist_id IN (вишлисты ребёнка)`; `share_link` не трогается. Запись `PUT /api/family/children/:profileId/manager` → `modules/children/manager.test.ts` в `ISOLATION_COVERED_ROUTES`. Шаг R-CHD-06 в `removeMember` (`apps/api/src/modules/family/membership.ts`) после `assertOtherAdmin`: `EXISTS (SELECT 1 FROM profile WHERE family_id AND managed_by_profile_id = <цель>)` → `AppError('MANAGES_CHILD_PROFILE')`, ничего не изменено. Тесты T049–T051, тесты E-12 F7 и `route-coverage.test.ts` зелёные
- [x] T054 [P] [US6] Реализовать web US6: «Сменить управляющего» в `apps/web/src/components/FamilyChildren.tsx`, после `200` — сообщение `family.children.manager.linksKept` (FR-043); `useChangeChildManager()` в `apps/web/src/api/children.ts`; подсказка `wishlists.access.link.childKeptHint` в `apps/web/src/components/WishlistAccess.tsx` при выбранном ребёнке и активной ссылке (FR-043); `409 MANAGES_CHILD_PROFILE` E-12 в `apps/web/src/pages/FamilyPage.tsx` — `errors.managesChildProfile` над списком участников (FR-027); ключи `family.children.manager.action`, `…manager.select`, `…manager.save`, `…manager.cancel`, `…manager.linksKept`, `wishlists.access.link.childKeptHint` в `ru.json` и `en.json`. От 360 px. Тест T052 зелёный
- [x] T055 [US6] e2e US6 (R-14) — шаги 15–17 `quickstart.md`, блок US6 `e2e/children.spec.ts`: `parseMember2` открыт на пуле временного ребёнка; admin меняет управляющего на `accessOwner` — сообщение о действующих ссылках (FR-043); `parseMember2` обновляет — `profiles.unavailable`, свой пул, ребёнка нет в переключателе, без повторного входа (AC-8); `accessOwner` — ребёнок в переключателе; вишлист ребёнка → «Доступ»: `accessOwner` не среди получателей, admin среди них, ссылка активна, рядом подсказка перевыпустить или отозвать (AC-11, FR-021, FR-042, FR-043); `accessOwner` создаёт желание в пуле ребёнка по ссылке на страницу `e2e/support/link-pages.ts` (AC-4 «по ссылке», 1 × W-6); `accessOwner` отзывает ссылку → гость «ссылка недействительна» (FR-042). Шаги R-CHD-06 в `e2e/admin-panel.spec.ts` F7 на её семье (R-14; сценарий F7 Б не удаляет — удаляется А на шаге 9): после шага 3, пока А — admin, Б — member, А создаёт детский профиль с управляющим Б; удаление Б — `errors.managesChildProfile`, Б в списке (AC-12, FR-027, US6 сценарии 4, 6); А меняет управляющего на себя. Шаг 9: после назначения А admin удаление А самим собой — `errors.managesChildProfile`, А в списке; Б меняет управляющего на себя; удаление А проходит (US6 сценарий 5). Ожидания шагов F7 не меняются. Расход лимитов: 0 × E-1, 0 × E-10, 1 × W-6 (`accessOwner`), 0 × L-14, ≤ 1 × G-1; `admin-panel.spec.ts` — 0 сверх F7
- [x] T056 [US6] Ревью безопасности US6 (`plan.md`, шаг 12; гейт 3): агент `security-reviewer` по диффу — `apps/api/src/modules/children/**`, `apps/api/src/modules/family/membership.ts`, `apps/api/src/authz/selected-profile.ts` (`lockSelectedProfile`), `apps/api/src/modules/wishlist-access/repository.ts` (L-12, R-7), тесты гонок T021, T049, T050. Проверить блокировки семьи и `FOR SHARE` строки ребёнка, порядок `LAST_ADMIN` → `MANAGES_CHILD_PROFILE`, D-25 при гонке, `reloadActor`. Находки HIGH и MEDIUM: тест и исправление до начала Phase 9; запись — `docs/process-log.md`, F8, «Находки ревью»

**Checkpoint**: AC-8, AC-9, AC-11 (смена), AC-12, FR-042 проходят; CH-4 в `ISOLATION_COVERED_ROUTES`; ревью US6 закрыто

---

## Phase 9: User Story 7 - Изменение и удаление детского профиля (Priority: P2)

**Goal**: admin и управляющий меняют имя ребёнка; admin удаляет ребёнка с подтверждением, данные стираются каскадом (FR-029…FR-031, FR-034; AC-13; D-24)

**Independent Test**: «Маша» управляется Б, у неё желания, событие, вишлист, открытый В и по ссылке; Б и admin переименовывают её — имя изменено; Б удаляет через API — `403`; admin удаляет с подтверждением — запрос В `404`, ссылка недействительна, данных ребёнка в системе нет

### Tests for User Story 7

- [x] T057 [P] [US7] Тест `apps/api/src/modules/children/rename.test.ts` для CH-3 (R-8; FR-006, FR-029, FR-034; AC-13, AC-18): admin → `200 ChildProfile` с новым именем; управляющий-member → `200`; member В без управления → `404`, имя не изменено (FR-034); управляющий, снятый с роли admin, переименовывает своего ребёнка → `200` (Edge Cases); `"Ма\u202Eша"` → `"Маша"`; `{}` → `400` `[{ "path": "displayName", "code": "invalid_type" }]`, `"  "` → `too_small`, 81 символ → `too_big`; `:profileId` взрослого → `404`, имя взрослого не изменено; несуществующий, не-UUID → `404`; параметр длиннее 100 → `400`, `fields: []`; `expectIsolated` — под admin другой семьи, с детским профилем другой семьи, под member той же семьи без управления; рядом — под admin своей семьи `200`; без сессии → `401`; без `Origin` и с чужим → `403`; AC-13 — следующие SH-1, SH-2, G-1 вишлиста ребёнка отдают новое `ownerDisplayName`; S-4 — CH-3 admin с `X-Profile-Id` управляемого ребёнка отвечает как без заголовка (`200` своего ребёнка, `404` вне области). Тест падает
- [x] T058 [P] [US7] Тест `apps/api/src/modules/children/delete.test.ts` для CH-5 (R-6; FR-031; AC-13; D-24, D-14, D-22; I-7; SC-005): у ребёнка желания, событие, вишлист с составом, доступ В, активная и отозванная ссылки; admin → `204`; строк `profile`, `wish`, `wishlist`, `wishlist_item`, `event`, `wishlist_share`, `share_link` ребёнка нет; данные управляющего и других профилей не изменены; следующий SH-2 В → `404`, G-1 → `404`, запрос управляющего с заголовком ребёнка → `404`; управляющий-member → `403`, данные на месте (AC-13); `:profileId` взрослого → `404`, взрослый не удалён; несуществующий, не-UUID → `404`; `expectIsolated` — под admin другой семьи и с детским профилем другой семьи, рядом — под admin своей семьи `204`; при 20 детских профилях после CH-5 одного CH-2 → `201` (Edge Cases); параметр длиннее 100 → `400`; без сессии → `401`; без `Origin` и с чужим → `403`; `reloadActor` — admin, снятый с роли во время ожидания блокировки, → `403`, ничего не удалено. RK-1 (гонка W-2 и CH-5 → `500`) — принятый риск, тестом не закрепляется (R-19). Тест падает
- [x] T059 [P] [US7] Дополнить `apps/api/src/modules/children/forbidden.test.ts` (C19): CH-3 и CH-5 → `403` для своего, чужого и не-UUID `:profileId` до поиска; `assertCan` с `childProfile.rename`, `childProfile.delete`; БД без изменений. Тест падает
- [x] T060 [P] [US7] Дополнить тест `apps/web/src/components/FamilyChildren.test.tsx` (R-11; FR-029, FR-030; US7 сценарий 4): admin — «Изменить имя» (`family.children.rename.action`, `…rename.name`, `…rename.save`, `…rename.cancel`) → один `PATCH /api/family/children/:id`, перезапрос CH-1; пустое имя → `family.children.errors.nameRequired` до запроса; «Удалить» (`family.children.delete.action`) → `ConfirmDialog`: заголовок `family.children.delete.confirmTitle` с именем ребёнка, текст `…confirmText` об удалении без восстановления; `…cancel` — без запроса, фокус на кнопке «Удалить»; `…confirm` → `DELETE /api/family/children/:id`, после `204` перезапрос CH-1 и сброс ключей `profile`; `404` → `errors.notFound` и перезапрос CH-1. Тест падает

### Implementation for User Story 7

- [x] T061 [US7] Добавить CH-3 и CH-5 в `apps/api/src/modules/children/repository.ts` и `routes.ts` (R-6, R-8): CH-3 — `UPDATE profile SET display_name WHERE id AND family_id AND user_id IS NULL AND <условие childProfilesOf(actor)> RETURNING`, пусто — `404`, без блокировки; CH-5 — транзакция с `lockFamily`, `reloadActor`; `DELETE FROM profile WHERE id AND family_id AND user_id IS NULL RETURNING id`, пусто — `404`; каскад БД, перечня таблиц в коде нет. Записи `PATCH /api/family/children/:profileId` → `modules/children/rename.test.ts` и `DELETE /api/family/children/:profileId` → `modules/children/delete.test.ts` в `ISOLATION_COVERED_ROUTES`. Тесты T057–T059 и `route-coverage.test.ts` зелёные
- [x] T062 [P] [US7] Реализовать web US7 в `apps/web/src/components/FamilyChildren.tsx`: «Изменить имя» для admin, «Удалить» через `ConfirmDialog` (FR-030); `useRenameChildProfile()`, `useDeleteChildProfile()` в `apps/web/src/api/children.ts`; ключи `family.children.rename.*`, `family.children.delete.*` по `contracts/api.md`, «Ключи i18n» в `ru.json` и `en.json`. От 360 px. Тест T060 зелёный
- [x] T063 [US7] e2e US7 (R-14) — шаги 13, 18, 22 `quickstart.md`, блок US7 `e2e/children.spec.ts`: `accessOwner` переименовывает временного ребёнка через API CH-3 (у member действия в интерфейсе — US8), admin — в интерфейсе; admin на «Открытые мне» — новое имя владельца (AC-13); admin «Удалить» → «Отмена» — диалог называет ребёнка, всё на месте; подтверждение — admin «Вишлист недоступен», `accessOwner` на странице ребёнка — `profiles.unavailable`, ребёнка нет в блоке и переключателе; гость по отозванной ссылке — «ссылка недействительна» (AC-13, SC-005). Удаление — и очистка семьи прогона. В `e2e/admin-panel.spec.ts` детский профиль остаётся под управлением Б (R-14, T055). Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14, ≤ 1 × G-1

**Checkpoint**: AC-13, D-24, SC-005 проходят; CH-3, CH-5 в `ISOLATION_COVERED_ROUTES`

---

## Phase 10: User Story 8 - Детские профили на странице семьи (Priority: P3)

**Goal**: все участники видят список детских профилей с управляющими; действия — по ролям: member — только «Изменить имя» у своих детей (FR-028; AC-15; US8 сценарии 1…3)

**Independent Test**: в семье «Маша» с управляющим Б; member и admin открывают страницу семьи — оба видят «Машу» и имя Б в списке детских профилей; в списке участников «Маши» нет

### Tests for User Story 8

- [x] T064 [P] [US8] Дополнить тест `apps/web/src/components/FamilyChildren.test.tsx` (FR-028; US8 сценарии 1…3; `docs/permissions.md`, «Семья»): member видит все детские профили с управляющими; создания, смены управляющего и удаления нет; «Изменить имя» — только у детей с `manager.profileId` = `Me.profile.id`; admin — все действия у каждого ребёнка; пустой список — `family.children.empty`, у admin форма создания, у member — нет. Тест падает

### Implementation for User Story 8

- [x] T065 [US8] Реализовать действия по ролям в `apps/web/src/components/FamilyChildren.tsx`: «Изменить имя» у управляющего-member для своих детей; остальные действия — только admin (по `Me.role`). Тест T064 зелёный
- [x] T066 [US8] e2e US8 (R-14) — шаг 19 `quickstart.md`, отдельный тест `e2e/children.spec.ts` вне `describe.serial`; временный ребёнок цепочки может существовать одновременно, поэтому проверки — по имени постоянных детей T028, без счёта строк и без утверждения «только» (`/speckit-analyze`, I3): `parseMember1` на «Семья» видит постоянных детей с именами управляющих, у строки каждого из них «Изменить имя» нет; `parseMember2` — у строки своего постоянного ребёнка «Изменить имя» есть, без нажатия, у строки постоянного ребёнка `accessOwner` — нет; admin — все действия у строк постоянных детей; `membersList` детских профилей не содержит (AC-15). Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14, 0 × G-1

**Checkpoint**: AC-15 проходит; все user stories работают

---

## Phase 11: Polish & Cross-Cutting Concerns

**Purpose**: проверки нескольких user stories; ручной проход, ревью, документы, гейты

Порядок: T067–T072 параллельно (T070 — после T069); затем T073 → T074 → T075 → T076 → T077 → T078 → T079. Ручной проход T074 — до финального ревью и `/verify-spec` (P-14).

- [x] T067 [P] Дополнить тест `apps/api/src/logging.test.ts` (FR-038, N-PRV-03, C14; R-13): CH-1…CH-5 и W-1, W-2, L-12, L-14 с `X-Profile-Id` ребёнка с перехватом вывода логгера, включая `console`; в логах нет email, значений cookie, токенов сессии, адреса и токена ссылки
- [x] T068 [P] Дополнить тест `apps/api/src/performance.test.ts` (R-16; SC-010, N-PERF-01): 30 профилей в семье, из них 20 детских, 500 желаний у ребёнка; заполнение вне замера; по 50 одновременных запросов через `app.inject`; p95 W-1, L-1, EV-1 с заголовком ребёнка и CH-1 ≤ 300 мс; W-2, CH-2, CH-3, CH-4, CH-5 ≤ 500 мс (CH-3 — `/speckit-analyze`, I5) (CH-2 и CH-5 — с восполнением детских профилей между сериями под лимитом 20). Запуск `RUN_PERF=1 pnpm vitest run --project api performance`; результат — оркестратору для `docs/process-log.md`
- [x] T069 [P] Дополнить e2e `e2e/a11y.spec.ts` (R-17; SC-012, N-UX-02): axe, WCAG 2.1 A/AA, отказ на `serious` и `critical` — шапка с переключателем, пул и вишлист постоянного ребёнка `accessOwner` с меткой (вишлист создаётся и удаляется в тесте), страница семьи с блоком «Детские профили» у admin, открытый и отменённый диалог удаления (состояние не меняется); клавиатура — переключатель достижим `Tab`, выбор стрелками и `Enter`, после смены фокус на заголовке страницы. Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14, 0 × G-1
- [x] T070 Дополнить e2e `e2e/mobile.spec.ts` после T069 (R-17; SC-011, N-UX-01, P-18): экраны T069 и формы создания, изменения имени, смены управляющего при 360 px без горизонтальной прокрутки; кнопки не уже ширины по содержимому, подписи в одну строку; переключатель и метка с длинным именем ребёнка (80 символов) не ломают шапку; на `ru` и `en`. Расход лимитов: 0 × E-1, 0 × E-10, 0 × W-6, 0 × L-14, 0 × G-1
- [x] T071 Проверить размер первой загрузки: `pnpm build`, суммарный gzip JS из `apps/web/dist/assets` ≤ 250 КБ (N-PERF-03); при превышении — ленивые маршруты в `apps/web/src/App.tsx` (задача `frontend-dev`)
- [x] T072 [P] Обновить `CLAUDE.md` (R-14; P-15): «Структура» — `packages/shared/src/profiles` (`selected.ts`, `children.ts`), модуль `children` (CH-1…CH-5) в списке роутов, `apps/api/src/authz/selected-profile.ts` (`resolveSelectedProfile`, `lockSelectedProfile`), `apps/web/src/profiles` (`ProfileRoute`, `ProfileSwitcher`, `ProfileLabel`, `selected-profile.ts`), компонент `FamilyChildren`, `apps/web/src/api/children.ts`, маршруты `/profiles/:profileId/…`, `e2e/support/children.ts`; «Тесты» — помощник `apps/api/src/test/selected-profile.ts` (`PROFILE_SCOPED_ROUTES`, `expectProfileIsolated`, `assertProfileIsolationCoverage`) в таблице помощников, правило «роут под `/api/wishes`, `/api/wishlists`, `/api/events`, кроме W-6, ДОЛЖЕН иметь запись в `PROFILE_SCOPED_ROUTES` и вызов `expectProfileIsolated` с ключом роута в файле записи, `assertProfileIsolationCoverage` — в `afterAll`; иначе падает `selected-profile-coverage.test.ts` или файл записи»; e2e — постоянные детские профили `accessOwner` и `parseMember2` из `setup`, правило «`member` и admin общей семьи не управляют детскими профилями», `membersList` — только список участников, бюджет G-1 ≤ 18 запросов за прогон, W-6 у `accessOwner` ≤ 1, L-14 у `parseMember2` ≤ 1; «Состояние» — F7 и F8 смержены, номер миграции F8, ограничения `profile`. Утверждения о независимости тестов — с поиском по коду (P-15)
- [ ] T073 Повторная сверка миграций перед ревью (R-15, P-17): `git fetch`; если в `origin/main` после T007 появились миграции — rebase на `origin/main`, удалить миграцию F8 и её записи в `apps/api/drizzle/meta/` (файл ещё не в `main`), сгенерировать заново `pnpm db:generate` (`backend-dev`), проверить SQL по T007; из `drizzle.__drizzle_migrations` обеих БД worktree удалить строку прежней миграции F8 либо пересоздать БД (P-28); `pnpm db:migrate`, `pnpm lint && pnpm typecheck && pnpm test` — код 0. Иначе — без изменений
- [ ] T074 Ручной проход `specs/007-child-profiles/quickstart.md` владельцем (P-14) до T075 и T076: шаги 1–24, шаги 4, 5 и 23 — на телефоне 360 px или в эмуляции, шаг 5 «по ссылке» — реальный магазин (F3), время шагов 2 и 4 (SC-001, SC-002), клавиатурный шаг 23 (SC-012), проверка журнала `pnpm dev` (N-PRV-03). Изменение поведения по итогам — новые задачи «тест → реализация → ревью» с решением человека и правкой спеки (C16)
- [x] T075 Финальное ревью (гейт 3): агент `security-reviewer`, затем `reviewer` по диффу `origin/main...HEAD` (P-9). Проверить закрытие находок T039, T056 и ревью плана; статически: области `SelectedProfile`, `WishScope`, `ProfileScope`, `ChildScope` создаются только в `apps/api/src/authz/`; `ownPool`, `ownProfile` нигде нет; каждый роут выбранного профиля вызывает `resolveSelectedProfile` после `assertCan`; `managed_by_profile_id` сравнивается с актором только в `apps/api/src/authz/selected-profile.ts` (`resolveSelectedProfile`, `lockSelectedProfile`; D1), кроме применения области `ChildScope` (CH-3), созданной `childProfilesOf` в `authz`; в схемах и ответах F8 нет полей брони (C13); RK-1…RK-5 записаны с условиями пересмотра (P-5). Блокеры, HIGH и MEDIUM: тест (`test-engineer`) и исправление (владелец зоны); остальное — в `docs/process-log.md`. Повторное ревью после исправлений
- [x] T076 Запустить `/verify-spec specs/007-child-profiles` (гейт 2): нет ни одного ❌; иначе вернуть находки владельцам зон и повторить
- [ ] T077 Финальная проверка (C1, C1a): `pnpm lint && pnpm typecheck && pnpm test && pnpm format:check && pnpm build && pnpm e2e` — код 0; `RUN_PERF=1 pnpm vitest run --project api performance` — пороги R-16. Затем агент `architect` отмечает в `specs/007-child-profiles/spec.md` статус `Implemented`
- [ ] T078 Дополнить `docs/process-log.md`, раздел F8: «Время» — даты этапов и запуски субагентов по типам, строки implement по историям или волнам (P-7); итог T001 (merge F7, rebase, конфликты) и номер миграции F8 (T007, T073); находки ревью плана, T039, T056, T075; результаты T068, T074, T076, T077; итерации и сбои; расход лимитов e2e; «Что сработало» и выводы для ретро. Обновить статус F8 в `docs/README.md`
- [ ] T079 PR `007-child-profiles` → `main` через `/release specs/007-child-profiles`: описание по `docs/style-guide.md` — состав F8, ссылки на спеку и задачи; ⚠️ принятый риск RK-1 (гонка W-2 и CH-5 → `500`, ✅ принят владельцем 2026-12-22, условие пересмотра — `23503` на FK `wish` → `profile` в Sentry прода) ⚠️ RK-4 (прежний управляющий читает вишлист ребёнка по сохранённой ссылке, ✅ принят владельцем 2026-12-22, подсказка FR-043, условие пересмотра — запрос пользователей или F6), RK-2, RK-3, RK-5 с условиями пересмотра (P-5, DoD); номер миграции F8 после `0007_next_forge`; закрытие F7 R-14 (удаление управляющего — `409`, не FK); расход лимитов полного `pnpm e2e` — E-1 9 из 10, E-10 9 из 10, G-1 ≤ 18; результаты гейтов 2 и 3

---

## Dependencies & Execution Order

### Phase Dependencies

| Фаза                       | Зависит от                | Блокирует |
| -------------------------- | ------------------------- | --------- |
| 1. Setup (merge F7)        | merge F7 в `main`         | 2         |
| 2. Foundational            | 1                         | 3–10      |
| 3. US1 Создание            | 2 (T010, T011 — минимум)  | 4, 8, 9   |
| 4. US2 Пул ребёнка         | 2, 3                      | 5, 6      |
| 5. US3 Права и изоляция    | 2, 4                      | 6 (T039)  |
| 6. US4 Вишлисты и события  | 4, 5 (T039)               | 7         |
| 7. US5 Открытие вишлиста   | 6                         | 8         |
| 8. US6 Смена управляющего  | 3, 7                      | 9 (T056)  |
| 9. US7 Изменение, удаление | 3, 8 (T056 и e2e-цепочка) | 10        |
| 10. US8 Страница семьи     | 3, 9                      | —         |
| 11. Polish                 | 3–10                      | —         |

### User Story Dependencies

- **US1** — только Phase 2: CH-1, CH-2 не зависят от перевода роутов F2–F5 (T012–T019) и могут идти параллельно с ним после T010, T011 (`plan.md`, шаг 5 зависит от шага 3).
- **US2** зависит от Phase 2 (перевод W-) и US1: управляющий появляется через CH-2, переключатель читает CH-1 (`plan.md`, шаг 6).
- **US3** зависит от перевода 25 роутов (Phase 2) и US2: проверяет изоляцию готовых областей; после US3 — ревью T039 (`plan.md`, шаг 8).
- **US4** зависит от US2 (страницы профиля) и T039.
- **US5** зависит от US4: открывается вишлист ребёнка (`plan.md`, шаг 10).
- **US6** зависит от US1 и US5: CH-4 удаляет доступы нового управляющего, гонка с L-12 R-7 (`plan.md`, шаг 11).
- **US7** API зависит только от US1 (`plan.md`, шаг 13); e2e US7 продолжает `describe.serial` после US6 (удаление — последний шаг и очистка).
- **US8** зависит от US1 и US7: действия по ролям поверх создания, смены, изменения и удаления.

### Within Each User Story

1. Тесты пишутся и падают (волна `test-engineer`); для уже работающего кода — временная поломка владельцем зоны (P-8, P-10).
2. Репозиторий → роут → запись в `ISOLATION_COVERED_ROUTES` → регистрация в `app.ts` (`backend-dev`); параллельно клиенты API web, компоненты, страницы и ключи i18n (`frontend-dev`).
3. e2e (`test-engineer`): блоки `e2e/children.spec.ts` — одна цепочка `describe.serial` с временным детским профилем US1 → US2 → US4 → US5 → US6 → US7.
4. После US3 и US6 — ревью `security-reviewer` (T039, T056).

### Parallel Opportunities

- Фаза 2: T003, T004 (`architect`), T006, T008, T009 (`test-engineer`) — разные файлы; T005 после T003, T004; T007 после T006 и T005; T010 после T008, T009 и T005; T011 после T010; T012–T015 параллельно после T011; T016 → T017 → T018 → T019 (`backend-dev`, тесты API — один агент).
- US1 после T010, T011 — параллельно с T012–T019: тесты US1 и тесты перевода — разные файлы, но тесты API запускает один агент.
- Внутри истории тесты с [P] пишутся одновременно; тесты API и web — разные файлы.
- После тестов истории `backend-dev` и `frontend-dev` работают параллельно: web проверяется на заглушках `fetch` (T026 ∥ T027, T046 ∥ T047, T053 ∥ T054, T061 ∥ T062).
- Общие файлы US6…US8: `apps/api/src/modules/children/repository.ts`, `routes.ts`, `forbidden.test.ts`, `apps/api/src/test/isolation.ts`, `apps/web/src/components/FamilyChildren.tsx`, `FamilyChildren.test.tsx`, `apps/web/src/api/children.ts`, `ru.json`, `en.json`, `e2e/children.spec.ts` — один агент на зону за волну.
- Тесты API в одном worktree запускает один агент: параллельно идут пары «API + web», а не две API-задачи.
- Фаза 11: T067, T068, T069, T071, T072 параллельно; T070 — после T069; T073 → T079 последовательно.

## Parallel Example: Foundational

```text
Task: "Тесты packages/shared/src/profiles/children.test.ts, selected.test.ts"        (architect)
Task: "Тест packages/shared/src/auth/schemas.test.ts — 18 кодов"                      (architect)
Task: "Тест apps/api/src/db/schema/profile.test.ts — D-23"                            (test-engineer)
Task: "Тест apps/api/src/authz/policy.test.ts — childProfile.*, области"              (test-engineer)
Task: "Тест apps/api/src/authz/selected-profile.test.ts — resolveSelectedProfile"     (test-engineer)
```

После T011:

```text
Task: "Тест apps/api/src/modules/wishes/selected-profile.test.ts"
Task: "Тест apps/api/src/modules/wishlists/selected-profile.test.ts"
Task: "Тест apps/api/src/modules/events/selected-profile.test.ts"
Task: "Тест apps/api/src/modules/wishlist-access/selected-profile.test.ts"
```

## Parallel Example: User Story 1

```text
Task: "Тест apps/api/src/modules/children/list.test.ts"
Task: "Тест apps/api/src/modules/children/create.test.ts"
Task: "Тест apps/api/src/modules/children/forbidden.test.ts (C19)"
Task: "Дополнение apps/api/src/modules/public/guest-column.test.ts (тело CH-2)"
Task: "Тесты apps/web/src/components/FamilyChildren.test.tsx, FamilyPage.test.tsx, error-message.test.ts"
Task: "Помощники e2e: membersList в e2e/support/app.ts, e2e/support/children.ts"
```

Реализация: T026 (`backend-dev`) и T027 (`frontend-dev`) параллельно; T028 — после обеих.

## Parallel Example: User Story 2

```text
Task: "Тест apps/api/src/modules/link-parse/shared-limit.test.ts (AC-17, P-8)"
Task: "Тест apps/web/src/api/client.test.ts (X-Profile-Id)"
Task: "Тесты apps/web/src/profiles/ProfileRoute.test.tsx, selected-profile.test.ts, App.test.tsx"
Task: "Тесты apps/web/src/profiles/ProfileSwitcher.test.tsx, ProfileLabel.test.tsx, Layout.test.tsx"
Task: "Тесты страниц пула PoolPage, WishPage, WishCreatePage, WishEditPage; ключи кэша в тестах web"
```

## Parallel Example: User Story 3

```text
Task: "expectIsolated с ресурсом ребёнка в файлах ISOLATION_COVERED_ROUTES F2–F5 (P-8)"
Task: "Тест apps/api/src/modules/children/rights.test.ts (AC-14, AC-16, AC-19, P-8)"
Task: "Тест apps/web/src/App.test.tsx — /profiles/* без сессии (P-8)"
```

## Parallel Example: User Story 4 и 5

```text
Task: "Тест apps/api/src/modules/wishlists/child-owner.test.ts (AC-5, FR-014, FR-015)"
Task: "Тесты страниц вишлистов и событий под /profiles/:id"
Task: "Тест apps/api/src/modules/wishlist-access/child-share.test.ts (AC-10, AC-11, R-7)"
Task: "Тест apps/web/src/components/WishlistAccess.test.tsx (кандидаты без управляющего)"
```

## Parallel Example: User Story 6

```text
Task: "Тест apps/api/src/modules/children/manager.test.ts (CH-4, гонка L-12)"
Task: "Тест apps/api/src/modules/family/manages-child.test.ts (E-12, AC-9)"
Task: "Дополнения guest-column.test.ts (тело CH-4), children/forbidden.test.ts (CH-4)"
Task: "Тесты FamilyChildren.test.tsx, FamilyPage.test.tsx, ProfileSwitcher.test.tsx (смена управляющего, 409)"
```

## Parallel Example: User Story 7

```text
Task: "Тест apps/api/src/modules/children/rename.test.ts (CH-3)"
Task: "Тест apps/api/src/modules/children/delete.test.ts (CH-5, D-24)"
Task: "Дополнение children/forbidden.test.ts (CH-3, CH-5)"
Task: "Тест FamilyChildren.test.tsx (изменение имени, диалог удаления)"
```

## Implementation Strategy

### MVP First

1. Фаза 1: merge F7 в `main`, rebase, сверка точек стыка R-18 (T001), зелёный исходный прогон (T002).
2. Фаза 2: контракт, D-23 в БД и миграция, `authz`, `resolveSelectedProfile`, `PROFILE_SCOPED_ROUTES`, перевод 25 роутов F2–F5.
3. Фазы 3–5 (US1 + US2 + US3, все P1): создание детского профиля, переключатель и пул ребёнка, изоляция — минимальный проверяемый результат. Пул ребёнка без изоляции не выпускается (конституция V; FR-032, FR-033).
4. Ревью US1–US3 (T039) — до фазы 6.
5. Остановка и проверка: AC-1…AC-4, AC-7, AC-14, AC-16…AC-20; SC-003, SC-009.
6. PR не создаётся без US4…US8: удаление участника-управляющего без R-CHD-06 упало бы на FK (`500`), спека F8 — один выпуск (FR-001…FR-042).

### Incremental Delivery

| Шаг | Истории         | Проверяется                                                                |
| --- | --------------- | -------------------------------------------------------------------------- |
| 1   | US1 + US2 + US3 | AC-1…AC-4, AC-7, AC-14, AC-16…AC-20; SC-002, SC-003, SC-009; гейт 3 (T039) |
| 2   | US4, US5        | AC-5, AC-6, AC-10, AC-11 (открытие); D-25 в L-12                           |
| 3   | US6             | AC-8, AC-9, AC-11 (смена), AC-12; FR-042; гейт 3 (T056)                    |
| 4   | US7, US8        | AC-13, AC-15; D-24; SC-005                                                 |
| 5   | Polish          | SC-001, SC-010…SC-012, N-PRV-03, N-PERF-03; ручной проход; гейты 2 и 3     |

Исполнение — субагенты под оркестратором. Внутри истории: `test-engineer` → `backend-dev` и `frontend-dev` параллельно → e2e (`test-engineer`).

## Покрытие требований

| Требования                                         | Задачи                                                     |
| -------------------------------------------------- | ---------------------------------------------------------- |
| FR-001, FR-002, AC-1, D-06, D-11                   | T003, T005, T021, T024, T026, T027, T028                   |
| FR-003, AC-2                                       | T008, T021, T022, T049, T051, T058, T059                   |
| FR-004, AC-3, D-23, I-1                            | T006, T007, T021, T037, T049                               |
| FR-005, AC-20, R-CHD-07, I-3                       | T003, T021, T026, T058                                     |
| FR-006, AC-18                                      | T003, T005, T021, T028, T057                               |
| FR-007, AC-14                                      | T037                                                       |
| FR-008…FR-011, FR-040                              | T031, T032, T034, T035                                     |
| FR-041                                             | T031, T033, T034, T035                                     |
| FR-012, FR-013, I-5, AC-4                          | T012–T019, T033, T035, T040, T055                          |
| FR-014, FR-015, AC-5, I-6                          | T040, T041, T042, T043                                     |
| FR-016, AC-8, SC-004                               | T009, T049, T055                                           |
| FR-017, AC-17                                      | T029, T044                                                 |
| FR-018, FR-019, AC-10, AC-11, D-25, I-4            | T009, T010, T044, T046, T049, T053                         |
| R-7, P-23: предел ожидания `lockSelectedProfile`   | T009, T010, T044, T046                                     |
| FR-020                                             | T045, T047, T048                                           |
| FR-021, FR-042                                     | T049, T053, T055                                           |
| FR-043, RK-4                                       | T049, T052, T054, T055                                     |
| FR-022, SC-008                                     | T044, T048                                                 |
| FR-023, FR-024, AC-9                               | T049, T050, T053, T054                                     |
| FR-025…FR-027, AC-12, I-2, SC-007                  | T050, T052, T053, T054, T055                               |
| FR-028, AC-15                                      | T020, T024, T027, T064, T065, T066                         |
| FR-029, FR-034, AC-13                              | T057, T060, T061, T062, T063                               |
| FR-030, FR-031, D-24, I-7, SC-005                  | T058, T060, T061, T062, T063                               |
| FR-032, FR-033, AC-7, AC-16, SC-003                | T009, T011–T015, T036, T037, T049                          |
| Заголовок вне роутов выбранного профиля (S-4)      | T037, T050, T057                                           |
| FR-035, AC-19, I-8                                 | T003, T020, T037 (тест с бронью — F6)                      |
| FR-036, N-SEC-13                                   | T021, T049, T057, T058                                     |
| FR-037                                             | T020, T023, T037, T038                                     |
| FR-038, N-PRV-03                                   | T067, T074                                                 |
| FR-039                                             | каждая задача web, `apps/web/src/i18n/index.test.ts`       |
| `permissions.md`, «Семья» (5 действий)             | T008, T010, T022, T051, T059                               |
| `permissions.md`, столбец «Управляющий»            | T012–T015, T036                                            |
| C19                                                | `forbidden.test.ts` F2–F5 в T012–T015; T022, T051, T059    |
| `ISOLATION_COVERED_ROUTES` (CH-3…CH-5)             | T053, T061                                                 |
| `PROFILE_SCOPED_ROUTES` и тест покрытия (R-12)     | T011, T012–T015, T019                                      |
| R-13: `guest-column`, `ERROR_CODES`, `membersList` | T004, T023, T025, T051                                     |
| R-14: бюджеты e2e, постоянные детские профили      | T028, T035, T043, T048, T055, T063, T066, T069, T070, T072 |
| SC-001, SC-002                                     | T028, T035, T074                                           |
| SC-006                                             | T021                                                       |
| SC-009                                             | T012–T015, T036                                            |
| SC-010                                             | T068                                                       |
| SC-011                                             | T070, T074                                                 |
| SC-012                                             | T069, T074                                                 |
| N-BAK-03, P-17, R-15                               | T001, T007, T073                                           |
| N-PERF-03                                          | T071                                                       |
| Гейты конституции 2 и 3                            | T039, T056, T075, T076                                     |
| Принятые риски RK-1…RK-5 (P-5)                     | T049, T058, T075, T079                                     |
