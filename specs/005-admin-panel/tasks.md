---
description: 'Task list for F7 · Админ-панель'
---

# Tasks: F7 · Админ-панель

**Input**: Design documents from `/specs/005-admin-panel/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/api.md, quickstart.md

**Tests**: обязательны. Конституция, принцип III: тест пишется первым и сначала падает.

**Organization**: задачи сгруппированы по user stories спеки. Обозначения: `E-n` — роуты из `contracts/api.md` и F1; `R-n` — решения из `research.md`; `NV-n` — проверки контрактного теста Better Auth (`research.md`, R-3); `I-n` — инварианты из `data-model.md`; `RK-n` — принятые риски (`research.md`, R-15); `AC-n` — acceptance criteria брифа `docs/briefs/F7-admin-panel.md`.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: можно выполнять параллельно (другие файлы, нет зависимости от незавершённых задач)
- **[Story]**: user story спеки (US1…US7)
- Тесты лежат рядом с кодом: `*.test.ts`, `*.test.tsx`; e2e — в `e2e/`
- Выполненная задача отмечается `[x]` в нижнем регистре (C23)

## Правила выполнения

- Перед завершением каждой фазы: `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1).
- Тест раньше реализации (конституция III): в задаче теста ошибка `tsc` или импорта от ещё не созданного модуля, экспорта или типа считается падением теста. `test-engineer` завершает задачу теста, когда `pnpm lint` и `pnpm typecheck` дают ошибки только от ещё не созданных модулей и экспортов, а `pnpm test` — падения только новых тестов задачи. Код 0 по C1 — в задаче реализации (решение человека 2026-12-05, F2).
- Если hook `check.mjs` блокирует остановку агента из-за ошибок `tsc` от ещё не созданных модулей и экспортов — заглушки НЕ создаются: агент перечисляет ожидаемые ошибки в отчёте и останавливается повторно.
- Реализация уже есть (US4, часть US5, T055) — падение теста подтверждается временной поломкой продукта. Поломку делает владелец зоны по запросу `test-engineer`, откатывает её и подтверждает пустой `git diff` (конституция III, P-8, P-10); результат — в отчёте `test-engineer`. Поломки: T034 (T032, T033), T038, T055; T027 — тест блокировки, после T029 (ревью плана, S-3).
- Исключение P-7, как в F3, F4 (решение человека 2026-12-07 по `/speckit-analyze`, D2): падение до реализации подтверждают тесты API и web. e2e (T021, T026, T031, T043, T044, T051, T054), a11y (T057), 360 px (T058) и производительность (T056) пишутся после реализации волной «тесты → реализация → e2e» (P-7) и падения до реализации не требуют.
- Права проверяются только через `apps/api/src/authz/policy.ts` (C12). Обработчик E-11, E-12: `requireActor` (`apps/api/src/auth/session.ts`) → `assertCan` → формат `:profileId` (`isUuid`, `apps/api/src/db/uuid.ts`, иначе `404`) → транзакция `apps/api/src/modules/family/membership.ts` (C19; `contracts/api.md`, «Общие правила»).
- Порядок отказов E-11, E-12 — `contracts/api.md`, «Общие правила» (источник); шаги под блокировкой — `research.md`, R-4.
- Семья — только из актора; `familyId`, `profileId`, `userId` и прочие поля тела вне схемы игнорируются (I-6). Каждый запрос F7 к `member`, `profile`, `family_invitation`, `organization` фильтруется по `family_id` актора (C5).
- Смена роли, удаление и переименование — прямая запись Drizzle. `auth.api.updateMemberRole`, `auth.api.removeMember`, `auth.api.deleteUser` и эндпоинты плагина `organization` НЕ вызываются (R-1). Контрактный тест Better Auth (T002) — до любого кода продукта.
- `409 LAST_ADMIN` формирует сервис `membership.ts` под блокировкой, а не `authz`: это инвариант D-19, не право (R-4, R-6).
- Ответы сериализуются схемами контракта. Полей брони, email, токенов, ссылок приглашений, `familyId`, `createdByProfileId`, `usedByProfileId` в ответах нет (C13, FR-024, FR-037, I-7, I-8).
- Ошибки Postgres и Drizzle в журнал — только тип и код; email, имена, токены и cookie в журнал и снимки тестов не попадают (C14, FR-039, R-13).
- Роут с параметром пути, его запись в `ISOLATION_COVERED_ROUTES` (`apps/api/src/test/isolation.ts`) и вызов `expectIsolated` в названном файле — в задаче роута: иначе падает `apps/api/src/modules/route-coverage.test.ts`. Таблица записей — `contracts/api.md`, «Изоляция». E-6 и E-13 без параметра пути: записей нет.
- Каждая строка UI — ключ i18n в `ru.json` и `en.json` одновременно (C15, FR-040); совпадение наборов ключей проверяет `apps/web/src/i18n/index.test.ts`. Ключи — таблица `contracts/api.md`, «Ключи i18n»; ключ сверх неё добавляется в обе локали.
- Тест F1 меняется по решению в спеке, не ослабляется (C11): каждое прежнее утверждение «только действующие» заменяется утверждением о состоянии записи истории (R-10).
- e2e: лимиты E-1 и E-10 — 10 в час на IP (R-7 F1). F7 добавляет ровно один файл `e2e/admin-panel.spec.ts` — `test.describe.serial`, отдельная семья (`registerFamily`), 1 × E-1, 1 × E-10. Итог полного `pnpm e2e` после F7 — 9 × E-1, 9 × E-10 (R-12); ⚠️ запас 1 × E-1, `retries: 1` в CI расходует лимит повторно (P-11). Остальные проверки e2e F7 — на общей семье без изменения её состояния (P-12): диалог удаления открывается и отменяется, роли и название общей семьи не меняются. Каждый файл и блок указывает в комментарии «Расход лимитов». Выход из общей сессии admin (`SHARED_ADMIN_STATE`) ЗАПРЕЩЁН.
- Контракт в `packages/shared` меняют только задачи T003, T004, T042, T069 (`architect`); расхождение с `contracts/api.md` — стоп и вопрос человеку (C3, конституция IV).
- Миграцию генерирует только `pnpm db:generate`; ручная правка SQL запрещена (`.claude/hooks/guard-files.mjs`). Миграции и тесты — только к БД своего worktree (C4).
- Тесты API в одном worktree запускает один агент (`CLAUDE.md`, «Тесты»).
- Волны P-7 (`docs/plan.md`, 4.1): US1…US4 — одна волна P1 (`plan.md`, «Порядок реализации», шаг 4); US5, US6, US7 — волнами «тесты → реализация → e2e», один агент на зону за волну.

## Исполнители

Оркестратор — главная сессия. Задачу выполняет агент-владелец зоны (конституция VII, `.claude/agents`).

| Задачи                                                                                                                                                                                      | Агент                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Контракт и его тесты, документы: T003, T004, T042, T060, T065, T069, T071; отметка статуса `Implemented` в T064; поломка `packages/shared` по P-10                                          | `architect`                     |
| Тесты, тестовые помощники и e2e: T002, T005, T008, T009, T011, T013, T014, T017, T018, T021–T023, T026–T028, T031–T033, T036–T039, T043, T044, T046–T048, T051, T052, T054–T058, T067, T068 | `test-engineer`                 |
| T006, T007, T010, T012, T019, T024, T029, T040, T049; часть T034 в `apps/api/**`; поломки T027, T038, T055                                                                                  | `backend-dev`                   |
| T015, T016, T020, T025, T030, T041, T050, T053; часть T034 в `apps/web/**`                                                                                                                  | `frontend-dev`                  |
| T035                                                                                                                                                                                        | `security-reviewer`             |
| T045                                                                                                                                                                                        | `reviewer`                      |
| T062                                                                                                                                                                                        | `security-reviewer`, `reviewer` |
| Гейт 3 в T070                                                                                                                                                                               | `security-reviewer`             |
| T001, T059, T061, T063, T064 (кроме отметки статуса), T066, T070 (кроме гейта 3)                                                                                                            | оркестратор                     |

Запись роута в `ISOLATION_COVERED_ROUTES` вносит `backend-dev` в задаче роута (T019, T024).

---

## Phase 1: Setup

**Purpose**: исходное состояние ветки

Новых зависимостей и переменных окружения нет: P-2, P-4 не применяются (`research.md`, «Новые зависимости»). P-1 — контрактный тест поведения Better Auth после прямой записи (T002, R-3).

- [x] T001 Проверить исходное состояние ветки `005-admin-panel`: `.env.local` worktree указывает на свои БД `wishlist_005_admin_panel`, `wishlist_005_admin_panel_test` и порты 3010, 5183 (ADR-006, C4); `pnpm install`, `pnpm db:up`, `pnpm db:migrate`; `pnpm lint && pnpm typecheck && pnpm test` — код 0 до первых изменений. `git fetch origin` и `git ls-tree --name-only origin/main apps/api/drizzle/`: последняя миграция `main` на шаге plan — `0004_mushy_havok.sql`, F7 генерировала `0005_*` в T007; после merge `main` с F5 — `0007_next_forge` (`research.md`, R-18). Rebase ветки на свежий `origin/main` выполняется всегда перед генерацией миграции в T007, не только при появлении в `main` `0005_*` или новее (P-17). Красный прогон — стоп и разбор до T002

---

## Phase 2: Foundational

**Purpose**: контрактный тест Better Auth, контракт F7, миграция `0007_next_forge`, тестовые помощники, действия `authz`, код `LAST_ADMIN`, глобальный `401` в web — для всех user stories

**⚠️ CRITICAL**: user stories не начинаются, пока фаза не завершена

### Контрактный тест Better Auth

- [x] T002 Дополнить `apps/api/src/auth/better-auth.contract.test.ts` блоком F7 «прямая запись» по `research.md`, R-3 (P-1, конституция III), первым шагом фазы. Шесть проверок Better Auth 1.7.23 через `createTestContext()`, `createFamily`, `addMember`, `sessionCookie` (`apps/api/src/test/factories.ts`) и `createTestApp` для запросов `/api/auth/*`: NV-7 — строка `user` участника удалена прямым `DELETE FROM "user"` Drizzle → `auth.api.getSession({ headers })` с прежней cookie возвращает `null` (FR-012); NV-8 — после удаления `POST /api/auth/sign-in/email` с прежними email и паролем → `401`, код `INVALID_EMAIL_OR_PASSWORD`, тело ответа совпадает с ответом на неизвестный email (FR-013, AC-10); NV-9 — после удаления `auth.api.signUpEmail` с тем же email создаёт аккаунт с новым `user.id` (FR-014, AC-11); NV-10 — `member.role` изменён прямым `UPDATE member SET role` → `auth.api.getSession` с прежней cookie возвращает сессию (не `null`), `GET /api/invitations` под ней даёт `200` после повышения до `admin` и `403` после понижения до `member` без повторного входа: роль не кешируется, `cookieCache` выключен (FR-003); NV-11 — ссылка сброса, выпущенная E-5 F1 (`POST /api/family/members/:profileId/password-reset`), хранится строкой `verification` с `value = user.id` участника; после `DELETE FROM verification WHERE value = <user.id>` и `DELETE FROM "user"` `POST /api/auth/reset-password` с её токеном → `400 INVALID_TOKEN` (Edge Cases); NV-12 — ссылка сброса живого участника, выпущенная E-5 F1: `verification.value` равен `member.user_id::text` этого участника; после `DELETE FROM verification WHERE value IN (SELECT user_id::text FROM member WHERE organization_id = <familyId>)` без удаления `user` `POST /api/auth/reset-password` с её токеном → `400 INVALID_TOKEN`, вход с прежним паролем — `200`; ссылка участника другой семьи после того же запроса действует (FR-042; `research.md`, R-2). `auth.api.*` вызывается через свойство в момент вызова (C21); email и токены не выводятся в лог теста (C14). Новых зависимостей нет: тест ожидается зелёным. Расхождение с таблицей R-3 — стоп, вопрос человеку, возврат на plan (P-1); задачи ниже не начинаются

### Контракт

- [x] T003 [P] Дополнить тест `packages/shared/src/auth/schemas.test.ts` по `contracts/api.md`, «Типы» и «Схемы `packages/shared`» (FR-002, FR-020…FR-024, FR-028, FR-037): `ERROR_CODES` — ровно 16 кодов без повторов, прежние 15 и `LAST_ADMIN` (заменить проверку «ровно 15» теста T004 F4); `roleInputSchema` — `{ role: "admin" }` и `{ role: "member" }` принимаются, `{ role: "owner" }` → `[{ path: "role", code: "invalid_value" }]`, `{}` → `[{ path: "role", code: "invalid_type" }]`, поля вне схемы (`familyId`, `profileId`) отбрасываются; `familyRenameInputSchema` — правило `FamilyName` F1 «обрезка, 1…80»: `"   "` → `[{ path: "name", code: "too_small" }]`, 81 символ → `too_big`, 80 символов принимается, `"  Семья  "` → `"Семья"`, 80 символов с пробелами по краям принимается; управляющие символы (`research.md`, R-17): `familyRenameInputSchema` `{ name: "a\u0000b" }` → `[{ path: "name", code: "invalid_format" }]`, `"a\tb"` и `"a\u007Fb"` → `invalid_format`, `"  Семья\n"` → `"Семья"` (обрезка раньше проверки); `registerBodySchema` с `familyName: "a\u0000b"` → `[{ path: "familyName", code: "invalid_format" }]`; `familyNameSchema` и `meSchema.family.name` значение `"a\u0000b"` принимают (схемы ответов не меняются); `familySchema` — ключи ровно `id`, `name`; `meSchema.family` — та же форма, что `familySchema`; `INVITATION_STATUSES` — ровно `active`, `used`, `revoked`, `expired`; `INVITATION_HISTORY_PAGE_SIZE === 50`; `invitationHistoryItemSchema` — `z.discriminatedUnion('status', …)` без `.transform()`, общие поля `id` (UUID), `createdAt`, `expiresAt` (ISO 8601, UTC, с миллисекундами и `Z`), `createdByName` (`DisplayName` или `null`); по таблице `InvitationHistoryItem`: `active` — `usedAt`, `revokedAt`, `usedByName` равны `null`; `used` — `usedAt` дата, `revokedAt: null`, `usedByName` — `DisplayName` или `null`; `revoked` — `usedAt: null`, `revokedAt` дата, `usedByName: null`; `expired` — все три `null`; нарушение (например `active` с `usedAt`) — ошибка разбора; `.encode` элемента с лишними полями `token`, `tokenHash`, `url`, `familyId`, `createdByProfileId`, `usedByProfileId`, `email` и полем брони их отбрасывает (FR-024, C13); `invitationHistoryQuerySchema` — `cursor` отсутствует или строка 1…128: `""` → `too_small`, 129 символов → `too_big`, содержимое курсора не проверяется; `invitationHistoryResponseSchema` — `{ invitations, nextCursor }`, `invitations` ≤ 50, 51 элемент → `too_big`, `nextCursor` — строка ≤ 128 или `null`; каждый пример таблицы «Примеры ошибок валидации» контракта для E-11 и E-13 даёт ровно указанные `fields`. Существующие тесты `invitationsResponseSchema` не трогать: схема удаляется в T042. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T004 Дополнить `packages/shared` строго по `contracts/api.md`, «Схемы `packages/shared`»: `LAST_ADMIN` в `ERROR_CODES` `packages/shared/src/auth/errors.ts`; в `packages/shared/src/auth/schemas.ts` — `roleInputSchema`, `RoleInput` (на `roleSchema` F1), `familyNameInputSchema`, `FamilyNameInput` (`familyNameSchema` F1 + `.superRefine(rejectPattern(CONTROL_CHAR_PATTERN))` из `packages/shared/src/wishes/rules.ts`; R-17), поле `familyName` в `registerBodySchema` — на `familyNameInputSchema`; `familyNameSchema` не меняется; `familyRenameInputSchema`, `FamilyRenameInput` (на `familyNameInputSchema`), `familySchema`, `Family` (`meSchema.family` использует его без изменения формы), `INVITATION_STATUSES`, `invitationStatusSchema`, `InvitationStatus`, `INVITATION_HISTORY_PAGE_SIZE = 50`, `invitationHistoryItemSchema`, `InvitationHistoryItem` (`z.discriminatedUnion('status', …)`, без `.transform()`), `invitationHistoryQuerySchema`, `InvitationHistoryQuery`, `invitationHistoryResponseSchema`, `InvitationHistoryResponse`. `invitationsResponseSchema` остаётся до T042. Реэкспорт — `packages/shared/src/index.ts`. Тест T003 зелёный; `pnpm vitest run --project shared` — код 0. Ожидаемые ошибки `tsc` до T012 и T015: `LAST_ADMIN` отсутствует в `Record<ErrorCode, …>` `apps/api/src/plugins/errors.ts` и `apps/web/src/i18n/error-message.ts`

### Таблица `family_invitation` и миграция `0007_next_forge`

- [x] T005 [P] Написать тест `apps/api/src/db/schema/family-invitation.test.ts` по `data-model.md`, «`family_invitation`: изменения» и «Миграция» (прямые вставки Drizzle, как `wish.test.ts` F2; FR-015, D-20, I-4, N-BAK-03): строка с `created_by_profile_id = NULL` вставляется; удаление профиля автора (`DELETE FROM profile`) обнуляет `created_by_profile_id`, строка приглашения остаётся с прежними `token_hash`, датами и `family_id`; удаление профиля вступившего обнуляет `used_by_profile_id`, `used_at` не меняется; удаление `user` автора каскадом через `profile` даёт тот же результат; ссылка на несуществующий профиль по-прежнему отклоняется (`23503`); `created_at` хранит миллисекунды: вставка `2026-12-07T10:00:00.123Z` читается обратно с `.123`, микросекунды отбрасываются (`timestamptz(3)`); `created_at` без значения задаёт БД (`DEFAULT now()`). Тест падает
- [x] T006 Изменить `apps/api/src/db/schema/family-invitation.ts` по `data-model.md`: `created_by_profile_id` — uuid, NULL, FK → `profile.id` `ON DELETE SET NULL`; `used_by_profile_id` — uuid, NULL, FK → `profile.id` `ON DELETE SET NULL`; `created_at` — `timestamptz(3)`, `DEFAULT now()`. Индексы не меняются (`family_invitation_family_id_created_at_idx`). Код F1 E-7 пишет автора всегда; исправить типы `string | null` там, где F1 читает `createdByProfileId`, без изменения поведения
- [x] T007 Сгенерировать миграцию после `git fetch origin` и rebase на свежий `origin/main` — всегда, даже без новой миграции в `main` (T001, P-17): `pnpm db:generate` → `apps/api/drizzle/0007_next_forge.sql`. Проверить SQL по `data-model.md`, «Миграция»: только `ALTER COLUMN "created_by_profile_id" DROP NOT NULL`; `DROP CONSTRAINT` и `ADD CONSTRAINT … REFERENCES "profile"("id") ON DELETE set null` для `created_by_profile_id` и `used_by_profile_id`; `ALTER COLUMN "created_at" SET DATA TYPE timestamp (3) with time zone`. Новых таблиц и столбцов, `DROP COLUMN`, `DROP TABLE` и изменений других таблиц нет (expand, N-BAK-03). Конфликт номера — rebase на `main`, удалить свою миграцию и её запись в `apps/api/drizzle/meta/`, сгенерировать заново; SQL вручную не править. Применить `pnpm db:migrate` к БД своего worktree (C4). Тест T005 зелёный

### Тестовые помощники

- [x] T008 Дополнить `apps/api/src/test/factories.ts`: `addMember(ctx, family, opts?: UserOptions & { role?: 'admin' | 'member' })` — прежние поля `UserOptions` сохраняются, `role` по умолчанию `member`, `admin` — второй admin семьи, возвращаемый `TestUser.role` совпадает с ролью в `member`; `createInvitation(ctx, family, createdBy: TestUser | null, opts)` — третий позиционный аргумент `createdBy` прежней сигнатуры расширяется до `TestUser | null`, отдельного поля автора в `opts` нет; `null` пишет `created_by_profile_id = NULL` (автор удалён); новые поля `opts` `usedAt?: Date`, `revokedAt?: Date` поверх дат состояния; `createChildProfile(ctx, family, managedBy: TestUser, displayName?)` — прямая вставка `profile` без `user_id` с `managed_by_profile_id`, как в `apps/api/src/modules/family/password-reset.test.ts` (детский профиль — не участник, FR-033). Без переопределений поведение прежнее: существующие тесты F1–F4 не меняются. Тест помощников — `apps/api/src/test/factories.test.ts`. Тест и реализация помощника в одной задаче — допустимое исключение: помощник не код продукта

### Права и ошибки

- [x] T009 [P] Дополнить тест `apps/api/src/authz/policy.test.ts` по `docs/permissions.md`, «Семья» (R-6, FR-032): `member.changeRole`, `member.remove`, `family.rename` — `can` даёт `true` только для `admin`, `false` для `member`; `assertCan` для `member` бросает `AppError('FORBIDDEN')`; `invitation.list` не меняется (E-6 — «Видеть историю приглашений», FR-041). Название каждого теста ссылается на строку матрицы «Изменить роль / удалить участника…» или «Переименовать семью». Строки матрицы F1 в названиях тестов переименовываются по `docs/permissions.md`: `invitation.list` — «Видеть историю приглашений», `invitation.revoke` — «Отозвать приглашение из истории»; утверждения не меняются (C11). Тест падает
- [x] T010 Добавить в `apps/api/src/authz/policy.ts` действия `member.changeRole`, `member.remove`, `family.rename` строками таблицы `PERMISSIONS` со значением `['admin']` и комментарием-ссылкой на `docs/permissions.md`, «Семья», и `specs/005-admin-panel/research.md`, R-6. «Кроме последнего admin» в `authz` не реализуется: это D-19 в `membership.ts` (R-4). Тест T009 зелёный
- [x] T011 [P] Дополнить тест `apps/api/src/plugins/errors.test.ts` (R-5): запись `['LAST_ADMIN', 409]` в `CONTRACT_STATUS` — проверка «состав `CONTRACT_STATUS` равен `ERROR_CODES`» падает без неё после T004; `new AppError('LAST_ADMIN')` из обработчика → `409`, конверт `{ error: { code: "LAST_ADMIN", message } }` без `fields`; прежние коды и статусы не меняются. Тест падает
- [x] T012 Добавить `LAST_ADMIN: 409` в `ERROR_STATUS` `apps/api/src/plugins/errors.ts`. Тест T011 зелёный; `pnpm typecheck` по `apps/api` — без ошибок от `LAST_ADMIN`

### Основа web

- [x] T013 [P] Дополнить тест `apps/web/src/i18n/error-message.test.ts`: запись `LAST_ADMIN: 'errors.lastAdmin'` в `KEY_BY_CODE` (тип `Record<ErrorCode, string>` и проверка состава требуют её после T004); `LAST_ADMIN` → `errors.lastAdmin` (`contracts/api.md`, «Коды ошибок»); ключ существует в `ru.json` и `en.json`. Тест падает
- [x] T014 [P] Дополнить тест `apps/web/src/api/query-client.test.ts` и `apps/web/src/App.test.tsx` (R-11, FR-012; US4 сценарий 5): запрос (`useQuery`) с ошибкой `ApiError` кода `UNAUTHENTICATED` → данные `meQueryKey` равны `null`, кэш остальных запросов удалён (как `removePreviousSessionCache`, `apps/web/src/auth/session-cache.ts`); мутация с тем же отказом → то же; ошибки `FORBIDDEN`, `NOT_FOUND`, `LAST_ADMIN`, `VALIDATION_ERROR`, `INVALID_EMAIL_OR_PASSWORD` и сетевой сбой кэш не меняют; запрос E-2 (`fetchMe` в `apps/web/src/auth/use-me.ts` сам превращает `401` в `null`) не вызывает повторных запросов и цикла. В `App.test.tsx`: вошедший пользователь на `/`, ответ E-4 — `401 UNAUTHENTICATED` → переход на `/login` (`RequireAuth`), данных семьи на экране нет. Тест падает
- [x] T015 Добавить `LAST_ADMIN` → `errors.lastAdmin` в `apps/web/src/i18n/error-message.ts`; ключ `errors.lastAdmin` («В семье должен остаться администратор» и перевод) в `apps/web/src/i18n/locales/ru.json` и `en.json` (C15). Тест T013 зелёный; `pnpm typecheck` по `apps/web` — без ошибок от `LAST_ADMIN`
- [x] T016 Реализовать глобальный `401` в `apps/web/src/api/query-client.ts` (R-11): `QueryCache` и `MutationCache` с `onError` — только для `ApiError` с кодом `UNAUTHENTICATED`: удалить кэш, кроме `me`, и записать `me` = `null`; `RequireAuth` ведёт на `/login`. Действует на страницах F1–F4. Тест T014 зелёный; `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1)

**Checkpoint**: контрактный тест T002 зелёный и совпадает с R-3; миграция `0007_next_forge` применена; `pnpm vitest run --project shared` и `pnpm test` зелёные

---

## Phase 3: User Story 1 - Удаление участника (Priority: P1) 🎯 MVP

**Goal**: admin удаляет участника с подтверждением; аккаунт, сессии, участие, профиль, желания, вишлисты, события и ссылки сброса стираются, приглашения остаются с пустыми ссылками (FR-009…FR-016; E-12)

**Independent Test**: в семье admin и member с желаниями, вишлистами, событиями и открытой сессией; admin удаляет member с подтверждением — member нет в списке участников, его следующий запрос отклонён как от невошедшего, вход с прежним паролем отклонён, его данных в системе нет

Блокировка семьи, повторное чтение актора и `409 LAST_ADMIN` — US3 (T027, T029). US1…US4 выпускаются вместе: удаление без D-19 не выпускается (`plan.md`, «Порядок реализации», шаг 4).

### Tests for User Story 1

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек: ожидаемые ошибки — в отчёте, повторная остановка («Правила выполнения»).

- [x] T017 [P] [US1] Тест E-12 `apps/api/src/modules/family/remove.test.ts` (R-2, R-5; FR-009…FR-016, FR-033, FR-037, FR-038; I-3, I-4; AC-7, AC-8, AC-9, AC-10, AC-11). Подготовка: admin А, member М (`addMember`) с двумя желаниями (`createWish`), вишлистом с желанием и событием (`createWishlist`, `addToWishlist`, `createEvent`), сессией М (`sessionCookie`), ссылкой сброса М, выпущенной E-5 F1, приглашением с автором М и приглашением, принятым М (`createInvitation`, `state: 'used'`, `usedBy: М`). AC-7 — `DELETE /api/family/members/:profileId` М с cookie А и `Origin` → `204` без тела; после — 0 строк М в `user`, `session`, `account`, `member`, `profile`, `wish`, `wishlist`, `wishlist_item`, `event`, `verification` (I-3, SC-003); данные А и строка `organization` на месте; оба приглашения на месте, `created_by_profile_id` и `used_by_profile_id` — `NULL` (I-4, FR-015); приглашение с автором М, действовавшее до удаления, — `revoked_at` задан, `used_at` пуст (FR-017); E-4 без М (FR-016); FR-012 — `GET /api/me` с прежней cookie М → `401 UNAUTHENTICATED`; FR-013 — `POST /api/auth/sign-in/email` с email и паролем М → `401 INVALID_EMAIL_OR_PASSWORD`, тело совпадает с ответом на неизвестный email; ссылка сброса М → `POST /api/auth/reset-password` → `400 INVALID_TOKEN`; AC-11 — новое приглашение А, E-10 с email М → новый аккаунт и профиль с новыми `user.id` и `profile.id`, роль `member`, 0 желаний, вишлистов и событий (FR-014). AC-8 — два admin, А удаляет второго admin → `204`, А остаётся admin. AC-9 — два admin, второй admin удаляет себя → `204`, cookie ответом не очищается (RK-4), его следующий запрос → `401`. Повторное удаление того же `profileId` → `404 NOT_FOUND` (Edge Cases). Две сессии М (два `sessionCookie`) — после E-12 обе → `401 UNAUTHENTICATED` (Edge Cases; ревью плана, S-8). Гонка двух admin А и В над одной целью — `Promise.all` двух E-12 к М → один `204` и один `404 NOT_FOUND`, `500` нет; строк М нет (S-8). FR-042 (S-1): два admin А и В, member М и М2; В выпускает E-5 ссылки для А и для М, А — для М2; А удаляет В → `204`; все три ссылки → `POST /api/auth/reset-password` → `400 INVALID_TOKEN`, в том числе выпущенная А (все ссылки семьи); вход А, М и М2 с прежними паролями → `200`; ссылка участника семьи Б, выпущенная admin Б до удаления, → `200`. Удаление member: А выпускает ссылку для М2, удаляет М (member) → ссылка М2 действует (`POST /api/auth/reset-password` → `200`). FR-017 (S-2): второй admin В выпустил приглашения — действующее, использованное, отозванное, истёкшее (`createInvitation`); А удаляет В → действующее: `revoked_at` задан, `created_by_profile_id` — `NULL`, E-9 и E-10 по его токену → `410 INVITATION_INVALID`; у использованного, отозванного и истёкшего `used_at`, `revoked_at`, `expires_at` не изменились; действующее приглашение А не отозвано. FR-037, N-PRV-02 — удаление участника без данных даёт тот же статус, заголовки и пустое тело. `expectIsolated` — admin семьи Б удаляет М → `404`, БД без изменений; рядом — тот же запрос под admin своей семьи даёт `204`; FR-033 — детский профиль своей семьи (`createChildProfile` с `managedBy` = А — участник, которого тест не удаляет: FK `managed_by_profile_id` без каскада, R-14), несуществующий UUID, удалённый участник и не-UUID → один и тот же `404`, тело — только конверт; параметр длиннее 100 символов → `400 VALIDATION_ERROR`, `fields: []`. member М удаляет А и себя → `403 FORBIDDEN`, БД без изменений (полный C19 — T032). Без сессии → `401`; FR-038 — без `Origin` и с чужим → `403 ORIGIN_NOT_ALLOWED`, `dbSnapshot` без изменений; ответ с `Cache-Control: no-store`. Единственного admin здесь не удалять: `409 LAST_ADMIN` — T027. Тест падает
- [x] T018 [P] [US1] Дополнить тест `apps/web/src/pages/FamilyPage.test.tsx` (R-11; FR-010, FR-012, FR-016, FR-035; AC-7, AC-9; US1 сценарии 1, 2, 4). Семья — два admin и member, `me` — admin (свои действия видны, FR-008 — T028): в строке каждого участника кнопка `family.actions.remove`; нажатие открывает `ConfirmDialog` (`role="alertdialog"`) с заголовком `family.remove.confirmTitle` с именем участника и текстом `family.remove.confirmText`; «Отмена» (`family.remove.cancel`) — запроса `DELETE` нет, участник в списке; подтверждение (`family.remove.confirm`) — один `DELETE /api/family/members/:profileId`, затем перезапрос E-4, участника нет в списке; своя строка — заголовок `family.remove.confirmSelfTitle`, после `204` — кэш очищен, `me` = `null`, язык браузера, переход на `/login`, как выход B-2 F1 (AC-9); ответ `404` — текст `errors.notFound` и перезапрос E-4 (Edge Cases); ответ `403 FORBIDDEN` (актор снят с роли в другой вкладке) — текст `errors.forbidden`, перезапрос E-2 и E-4, диалог закрыт (`contracts/api.md`, «Страницы web»); `me` — member: кнопок удаления нет. Текст диалога один для любого участника (FR-037). Строки — через ключи `ru` и `en`. Тест падает

### Implementation for User Story 1

- [x] T019 [US1] Создать `apps/api/src/modules/family/membership.ts` с `removeMember(db, actor, profileId)` (R-1, R-2): одна транзакция Drizzle; цель — участник семьи актора: `member` ⋈ `profile` (`member.user_id = profile.user_id`, `member.organization_id = profile.family_id`), `profile.id = :profileId`, `profile.family_id = actor.familyId` — то же соединение, что у E-4; нет — `AppError('NOT_FOUND')` (детский профиль без `member` не находится, FR-033); шаги `research.md`, R-2: (1) ссылки сброса — цель admin: `DELETE FROM verification WHERE value IN (SELECT user_id::text FROM member WHERE organization_id = actor.familyId)` (FR-042), цель member: `DELETE FROM verification WHERE value = <user.id>`; (2) `UPDATE family_invitation SET revoked_at = now()` действующих приглашений с `created_by_profile_id` = профиль цели и `family_id` актора (FR-017) — до шага 3, пока ссылка на автора не обнулена; (3) `DELETE FROM "user" WHERE id = <user.id>` — остальное удаляет каскад БД, перечня таблиц в коде нет. Better Auth не вызывается. Добавить E-12 `DELETE /api/family/members/:profileId` в `apps/api/src/modules/family/routes.ts`: параметр — `z.string()`; `requireActor` → `assertCan(actor, 'member.remove')` → `isUuid` (иначе `404`) → `removeMember` → `204`; проверка `Origin` — как у E-5 (`registerOriginCheck`, `apps/api/src/plugins/origin-check.ts`). Ошибки БД в журнал — только тип и код (R-13). Запись `{ route: 'DELETE /api/family/members/:profileId', test: 'modules/family/remove.test.ts' }` в `ISOLATION_COVERED_ROUTES` `apps/api/src/test/isolation.ts`. Блокировка, повторное чтение актора и `LAST_ADMIN` — T029 в этой же функции. Тест T017 и `route-coverage.test.ts` зелёные
- [x] T020 [US1] Создать `apps/web/src/api/family.ts` с `useRemoveMember()` (E-12 через `apiFetch`; инвалидация `familyMembersQueryKey`). В `apps/web/src/pages/FamilyPage.tsx` — кнопка «Удалить» в строке участника только для admin (`me.role`), `ConfirmDialog` F1 с именем участника и составом удаляемого, отдельный заголовок для себя; самоудаление после `204` — как выход B-2 F1 в `apps/web/src/pages/Layout.tsx` (`queryClient.clear()`, `me` = `null`, язык браузера, `/login`); общий код с выходом — решение `frontend-dev`; `404` — `errors.notFound` и перезапрос E-4; `403` — `errors.forbidden`, перезапрос E-2 и E-4. Ключи `family.actions.remove`, `family.remove.confirmTitle`, `family.remove.confirmSelfTitle`, `family.remove.confirmText`, `family.remove.confirm`, `family.remove.cancel` в `apps/web/src/i18n/locales/ru.json` и `en.json` (тексты — `contracts/api.md`, «Ключи i18n»). Ссылка сброса пароля F1 в строке не меняется. От 360 px (N-UX-01). Тест T018 зелёный
- [x] T021 [US1] Создать e2e `e2e/admin-panel.spec.ts` (R-12): `test.describe.serial`; отдельная семья — admin А регистрирует семью (`registerFamily`, 1 × E-1), выпускает приглашение F1, участник Б принимает его в отдельном контексте (`openContext`, 1 × E-10); учётные данные А и Б — переменные файла для следующих шагов. Сессии А и Б создаются один раз на файл, входа по email между шагами нет: после регистрации А и принятия приглашения Б их `storageState` сохраняется в `test-results/` (`context.storageState({ path })`), следующие тесты открывают контексты фикстурой `openContext({ storageState })`; фикстура закрывает контекст после каждого теста, поэтому между тестами `serial` переходит сохранённое состояние, а не контекст. Другой вариант — контексты в `test.beforeAll({ browser })` и `test.afterAll` с экспортом помощника `newContext` из `e2e/support/app.ts`. Шаг 3 `research.md`, R-12 (US1 сценарий 2): А на `/` нажимает «Удалить» у Б — диалог называет Б и состав удаляемого; «Отмена» — Б в списке, запроса удаления нет. Комментарий в начале файла: «Расход лимитов (файл): 1 × E-1, 1 × E-10; входов по email: А — 1 (шаг 10), Б — 0; лимит B-1 — 5 в минуту на пару «адрес + email»» (как `e2e/settings.spec.ts:16`, `submitLogin` в `e2e/support/app.ts`); комментарий блока — «Расход лимитов: 0 × E-1, 0 × E-10». Шаги 1–2 (история) добавляет T044, шаги 4–6 — T026, 7 — T051, 8 — T054, 9–10 — T031

**Checkpoint**: E-12 удаляет участника целиком (I-3, I-4); `DELETE /api/family/members/:profileId` в `ISOLATION_COVERED_ROUTES`

---

## Phase 4: User Story 2 - Смена роли (Priority: P1)

**Goal**: admin назначает member роль admin и снимает её с любого admin, в том числе с себя; новая роль действует со следующего запроса (FR-001…FR-004, FR-017…FR-018; E-11)

**Independent Test**: в семье admin и member с открытой сессией; admin назначает member admin — у него роль admin в списке, его следующий запрос к приглашениям выполнен; admin снимает с него роль — его следующий запрос к приглашениям отклонён «нет прав»

### Tests for User Story 2

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек: ожидаемые ошибки — в отчёте, повторная остановка («Правила выполнения»).

- [x] T022 [P] [US2] Тест E-11 `apps/api/src/modules/family/role.test.ts` (R-5; FR-001…FR-003, FR-017, FR-018, FR-033, FR-038; AC-1, AC-2, AC-3, AC-12). AC-1 — `PUT /api/family/members/:profileId/role` `{ "role": "admin" }` от admin А к member М → `200 Member`, ключи ровно как в `memberSchema` F1, `role: "admin"`; E-4 показывает М admin; FR-003 — `GET /api/invitations` с прежней cookie М → `200` без повторного входа. AC-2 — два admin, А снимает роль со второго → `200`, `role: "member"`; его следующий `GET /api/invitations` → `403 FORBIDDEN`. AC-3 — два admin, А снимает роль с себя → `200`; следующий `GET /api/invitations` А → `403`. Повтор роли — `admin` → `admin` и `member` → `member` → `200 Member`, `dbSnapshot` без изменений (Edge Cases). AC-12, FR-017, FR-018 — приглашение, выпущенное вторым admin до снятия с него роли, после снятия принимается E-10: новый участник — `member`, `used_by_profile_id` — его профиль, `created_by_profile_id` — профиль снятого admin. Тело: `{ "role": "owner" }` → `400`, `[{ path: "role", code: "invalid_value" }]` (FR-002); `{}` → `[{ path: "role", code: "invalid_type" }]`; невалидное тело без сессии → `400`, не `401`; поля `familyId`, `profileId` в теле игнорируются. `expectIsolated` — admin семьи Б меняет роль М → `404`, БД без изменений; рядом — тот же запрос под admin своей семьи даёт `200`; детский профиль (`createChildProfile` с `managedBy` = А — участник, которого тест не удаляет: FK без каскада, R-14), несуществующий UUID, удалённый участник и не-UUID → один и тот же `404`; параметр длиннее 100 символов → `400`, `fields: []`. member меняет роль себе и А → `403 FORBIDDEN`, роль не изменена. Без сессии → `401`; FR-038 — без `Origin` и с чужим → `403 ORIGIN_NOT_ALLOWED`, `dbSnapshot` без изменений; `Cache-Control: no-store`. FR-042 (S-1): два admin А и В, member М; В выпускает E-5 ссылки для А и М, А — для М; А снимает роль с В → `200`; все ссылки → `POST /api/auth/reset-password` → `400 INVALID_TOKEN`; вход А и М с прежними паролями → `200`; ссылка участника семьи Б → `200`. Не отзывают: А выпускает ссылку для М, назначает admin member М2 (`member` → `admin`) → ссылка М действует; повтор роли (`admin` → `admin`, `member` → `member`) → ссылка действует; отказ `403`, `404`, `409` ссылок не трогает (`dbSnapshot` `verification` без изменений). Снятие роли с единственного admin не проверять: `409 LAST_ADMIN` — T027. Тест падает
- [x] T023 [P] [US2] Дополнить тесты `apps/web/src/pages/FamilyPage.test.tsx` и `apps/web/src/pages/Layout.test.tsx` (R-11; FR-001, FR-004; AC-1…AC-3). Семья — два admin и member, `me` — admin: в строке member — кнопка `family.actions.makeAdmin`, в строке admin — `family.actions.removeAdmin`; нажатие без диалога отправляет один `PUT /api/family/members/:profileId/role` с телом `{ role }`, затем перезапрос E-4, подпись роли меняется; смена своей роли — также перезапрос E-2: после ответа `me.role = "member"` кнопки действий admin и ссылка навигации «Приглашения» в `Layout` исчезают без перезагрузки страницы (FR-004); `404` — `errors.notFound` и перезапрос E-4; `403 FORBIDDEN` (актор снят с роли другим admin) — `errors.forbidden`, перезапрос E-2 и E-4, после ответа E-2 с `me.role = "member"` действия admin и ссылка «Приглашения» скрыты (`contracts/api.md`, «Страницы web»); во время запроса кнопка недоступна; `me` — member: кнопок смены роли нет. Тест падает

### Implementation for User Story 2

- [x] T024 [US2] Добавить `changeRole(db, actor, profileId, role)` в `apps/api/src/modules/family/membership.ts` (R-1, R-5): транзакция; цель ищется так же, как в `removeMember` (T019), нет — `AppError('NOT_FOUND')`; роль цели равна новой — вернуть `Member` без `UPDATE` (Edge Cases); иначе `UPDATE member SET role WHERE id = <member.id> AND organization_id = actor.familyId`; при `admin` → `member` в той же транзакции — удаление ссылок сброса семьи запросом шага 1 R-2 для admin (FR-042); вернуть `Member` (`profileId`, `displayName`, `role`). Better Auth не вызывается. Добавить E-11 `PUT /api/family/members/:profileId/role` в `apps/api/src/modules/family/routes.ts`: тело — `roleInputSchema`, ответ — `memberSchema`; `requireActor` → `assertCan(actor, 'member.changeRole')` → `isUuid` (иначе `404`) → `changeRole`; проверка `Origin` — как у E-12. Запись `{ route: 'PUT /api/family/members/:profileId/role', test: 'modules/family/role.test.ts' }` в `ISOLATION_COVERED_ROUTES`. Тест T022 и `route-coverage.test.ts` зелёные
- [x] T025 [US2] Добавить `useChangeRole()` в `apps/web/src/api/family.ts` (инвалидация `familyMembersQueryKey`; при смене своей роли — также `meQueryKey`). В `apps/web/src/pages/FamilyPage.tsx` — «Назначить администратором» в строке member и «Снять роль администратора» в строке admin, только для admin, без подтверждения (действие обратимо, R-11); `404` — `errors.notFound` и перезапрос E-4; `403` — `errors.forbidden`, перезапрос E-2 и E-4. Ключи `family.actions.makeAdmin`, `family.actions.removeAdmin` в `ru.json` и `en.json`. От 360 px; подписи кнопок в одну строку (P-18). Тест T023 зелёный
- [x] T026 [US2] Дополнить e2e `e2e/admin-panel.spec.ts` шагами 4–6 `research.md`, R-12, после шага 3: контексты А и Б — из сохранённых сессий T021, без входа по email. Шаг 4 — страница Б открыта на `/` до повышения; А назначает Б admin; Б в той же странице и той же сессии, без повторного входа, переходит на `/invitations` — заголовок страницы приглашений виден (AC-1); шаг 5 — А снимает роль с Б; Б в той же странице открывает `/invitations` — отказ «нет прав», ссылки «Приглашения» в навигации Б нет (AC-2); шаг 6 — А снова назначает Б admin; А снимает роль с себя — действия admin у А и ссылка «Приглашения» скрыты без перезагрузки (AC-3, FR-004). Расход лимитов: 0 × E-1, 0 × E-10; входов по email — 0

**Checkpoint**: AC-1…AC-3, AC-12 (без истории) проходят; `PUT /api/family/members/:profileId/role` в `ISOLATION_COVERED_ROUTES`

---

## Phase 5: User Story 3 - Последний admin (Priority: P1)

**Goal**: снятие роли и удаление последнего admin отклоняются `409 LAST_ADMIN`, в том числе при одновременных действиях; единственный admin не видит у себя действий (FR-005…FR-008; D-19, I-1, I-2)

**Independent Test**: единственный admin снимает роль с себя и удаляет себя через API — оба действия отклонены, роль и участие не изменены; два admin одновременно снимают роль друг с друга — выполнено одно действие, в семье ровно один admin

### Tests for User Story 3

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек: ожидаемые ошибки — в отчёте, повторная остановка («Правила выполнения»).

- [x] T027 [P] [US3] Тест `apps/api/src/modules/family/last-admin.test.ts` (R-4; FR-005…FR-007; D-19, I-1, I-2; AC-4, AC-5, AC-6; US3 сценарии 1, 2, 4, 5). Последовательно: AC-4 — единственный admin А с member М: E-11 `{ "role": "member" }` к себе → `409 LAST_ADMIN` (`expectEnvelope`), `dbSnapshot` без изменений; AC-5 — E-12 к себе → `409 LAST_ADMIN`, аккаунт, сессия и участие А на месте, следующий запрос А → `200`; единственный admin E-11 `{ "role": "admin" }` к себе → `200` без проверки D-19 (повтор роли); устаревший интерфейс (Edge Cases) — А удаляет второго admin, затем удаляет себя → `409`. Гонки (FR-007, AC-6, US3 сценарии 4–5): два admin А и В с сессиями, пара запросов через `Promise.all` двух `app.inject` в каждом сочетании — E-11 А→В и E-11 В→А; E-12 А→В и E-12 В→А; E-11 А→В и E-12 В→А; E-12 А→В и E-11 В→А; E-11 А→себя и E-11 В→себя; E-12 А→себя и E-12 В→себя; каждое сочетание — не меньше 20 повторов на свежей семье; итог каждого повтора — ровно один успешный ответ (`200` или `204`), порядок определяется по нему. Ожидаемый код второго ответа (`contracts/api.md`, «Уточнения»; иной код — падение): E-11 А→В × E-11 В→А — только `403 FORBIDDEN` (проигравший снят с роли); E-12 А→В × E-12 В→А — только `401 UNAUTHENTICATED` (проигравший удалён); E-11 А→В × E-12 В→А — `403`, если первым выполнен E-11 А→В, `401`, если первым E-12 В→А; E-12 А→В × E-11 В→А — `401`, если первым E-12 А→В, `403`, если первым E-11 В→А; E-11 А→себя × E-11 В→себя — только `409 LAST_ADMIN`; E-12 А→себя × E-12 В→себя — только `409 LAST_ADMIN`. В семье ровно одна строка `member` с `role = 'admin'` и профилем в семье (I-1). Актор, снятый с роли или удалённый до получения блокировки, ничего не меняет: `dbSnapshot` после отказа равен снимку после первого запроса (R-4, шаг 1). Детерминированный тест блокировки (R-4; ревью плана, S-3): второе соединение — отдельный клиент `pg` к `DATABASE_URL_TEST` вне пула приложения — выполняет `BEGIN; SELECT id FROM organization WHERE id = $1 FOR NO KEY UPDATE`; запрос E-11 запускается без `await`; ожидание блокировки — опрос `pg_stat_activity` (`wait_event_type = 'Lock'`, `state = 'active'`) или `pg_locks` (`granted = false`, `relation = 'organization'::regclass`) с пределом 2 с; затем в удерживающей транзакции — изменение и `COMMIT`; ответ E-11 по таблице R-4: E-11 А→В `{ role: member }` при снятии роли с А → `403 FORBIDDEN`, при удалении А → `401 UNAUTHENTICATED`, при удалении В → `404 NOT_FOUND`; E-11 А→А `{ role: member }` при снятии роли с В → `409 LAST_ADMIN`; после каждого ответа `dbSnapshot` равен снимку после `COMMIT` удерживающей транзакции. Тот же тест для E-12 А→В при снятии роли с А → `403`. Подтверждение падения — временная поломка `backend-dev` по запросу `test-engineer` (P-10), по очереди: убрать `.for('no key update')` — ожидание блокировки не наступает, тест падает на опросе; перенести перечитывание актора до блокировки — снятый А проходит шаг 1, тест падает на коде ответа; откат и пустой `git diff` `apps/api/**`; результат — в отчёте `test-engineer`. `lock_timeout` (R-4; S-6): второе соединение держит блокировку дольше 5 с; E-11 А→В и E-12 А→В, запущенные во время удержания, → `500 INTERNAL_ERROR` (`expectEnvelope`) через 5…7 с; `dbSnapshot` без изменений; в журнале — код `55P03` или `57014`, без SQL и параметров (R-13); после `ROLLBACK` удерживающей транзакции тот же E-11 → `200`. Таймаут теста — ≥ 15 с. Перед тестом убедиться, что пул тестовой БД даёт ≥ 2 соединения: иначе гонка не воспроизводится. Тест падает: до T029 оба запроса гонки проходят и семья остаётся без admin
- [x] T028 [P] [US3] Дополнить тест `apps/web/src/pages/FamilyPage.test.tsx` (R-11; FR-006, FR-008; US3 сценарий 3): `me` — единственный admin (число admin — по ответу E-4, свой профиль — `me.profile.id`): в своей строке нет `family.actions.removeAdmin` и `family.actions.remove`, в строках других участников действия есть; два admin — в своей строке оба действия есть; ответ `409 LAST_ADMIN` на E-11 или E-12 — текст `errors.lastAdmin` над списком, перезапрос E-4, диалог удаления закрыт; ответ `403 FORBIDDEN` проигравшего гонки — текст `errors.forbidden`, перезапрос E-2 и E-4, диалог закрыт (`contracts/api.md`, «Страницы web»). Тест падает

### Implementation for User Story 3

- [x] T029 [US3] Дополнить `apps/api/src/modules/family/membership.ts` транзакцией D-19 для `changeRole` и `removeMember` по `research.md`, R-4: уровень изоляции — умолчание Postgres `READ COMMITTED`, не `SERIALIZABLE`; первым запросом `SELECT set_config('lock_timeout', '5s', true), set_config('statement_timeout', '5500ms', true)` (S-6; значения — константы модуля; `statement_timeout` — уточнение реализации 2026-12-08, R-4), вторым — `SELECT id FROM organization WHERE id = <actor.familyId> FOR NO KEY UPDATE` (Drizzle `.for('no key update')`; не `FOR UPDATE`: вставки `wish`, `member`, `family_invitation` с `FOR KEY SHARE` не ждут), третьим — `SET LOCAL statement_timeout = DEFAULT`; под блокировкой по порядку: (1) актор перечитывается из `member` ⋈ `profile` семьи — нет участия → `AppError('UNAUTHENTICATED')`, роль изменилась → `assertCan` с актуальной ролью (`403`); (2) цель — как в T019; (3) повтор роли — ответ без записи и без шага 4; (4) действие снимает роль admin или удаляет admin, а других admin в семье нет → `AppError('LAST_ADMIN')`; (5) запись, фиксация: E-11 `admin` → `member` и E-12 цели admin удаляют ссылки сброса семьи, E-12 отзывает действующие приглашения цели (R-2, R-4, шаг 5; FR-017, FR-042). `55P03` и `57014` не перехватываются: ответ — `500` штатного обработчика `apps/api/src/plugins/errors.ts`. Очередь в памяти, триггер БД и условный `UPDATE` с подсчётом не используются (R-4, «Alternatives»). E-13 берёт ту же блокировку тем же порядком запросов (R-7, T049); пределы — `apps/api/src/modules/family/lock-limits.ts`. Тест T027 зелёный; тесты T017, T022 зелёные
- [x] T030 [US3] В `apps/web/src/pages/FamilyPage.tsx` скрыть у себя «Снять роль администратора» и «Удалить», пока в ответе E-4 один admin и это `me.profile.id` (FR-008); ответ `409 LAST_ADMIN` — `errors.lastAdmin` над списком (`role="alert"`), перезапрос E-4; ответ `403` — `errors.forbidden` над списком, перезапрос E-2 и E-4. Тест T028 зелёный
- [x] T031 [US3] Дополнить e2e `e2e/admin-panel.spec.ts`: в шаге 5 — после снятия роли с Б у А нет своих действий «снять роль» и «удалить» (FR-008); в конце файла шаги 9–10 `research.md`, R-12: шаг 9 — Б назначает А admin; А удаляет себя с подтверждением — страница `/login`; Б видит семью без А; у Б нет своих действий (AC-9, FR-008); шаг 10 — А входит с прежними email и паролем — сообщение неверного входа (AC-10). Шаги 7 и 8 (T051, T054) вставляются перед шагом 9. Расход лимитов: 0 × E-1, 0 × E-10

**Checkpoint**: AC-4…AC-6, US3 сценарии 1–5 проходят; гонки всех сочетаний E-11 × E-12 оставляют ровно одного admin

---

## Phase 6: User Story 4 - Права и изоляция (Priority: P1)

**Goal**: member получает «нет прав» на действиях фичи до проверки формата и поиска; admin другой семьи — «не найдено»; интерфейс member действий не показывает (FR-032…FR-036; C19, N-SEC-01, N-SEC-02)

**Independent Test**: member своей семьи и admin другой семьи выполняют через API смену роли, удаление участника, переименование семьи и чтение истории приглашений — member получает «нет прав», admin другой семьи — «не найдено»; данные не изменены

Изоляция E-11, E-12 по семье — `expectIsolated` в T017, T022. E-6 и E-13 появляются в US5 и US6: их проверки прав — T038, T047; US4 сценарий 4 (переименование с `familyId` семьи Б) — T046. Код US1…US3 уже проверяет права: падение новых тестов подтверждается временной поломкой (P-8, P-10, T034).

### Tests for User Story 4

- [x] T032 [P] [US4] Тест `apps/api/src/modules/family/forbidden.test.ts` (C19; FR-032; AC-18; US4 сценарии 1, 2): реальный member М семьи (без мока `authz`) с сессией и `Origin` — E-11 `{ "role": "admin" }` и E-12 к своему `profileId`, к admin семьи, к другому member, к несуществующему UUID, к не-UUID и к профилю другой семьи → один и тот же `403 FORBIDDEN` (`expectEnvelope`), не `404`: права проверяются до формата параметра и поиска; `dbSnapshot` без изменений после каждого запроса. Невалидное тело E-11 от member → `400` (тело проверяется раньше прав). Подтверждение падения — временная поломка `backend-dev`: проверка `isUuid` перед `assertCan` в E-11 и E-12 (T034)
- [x] T033 [P] [US4] Дополнить тесты `apps/web/src/pages/FamilyPage.test.tsx` и `apps/web/src/pages/InvitationsPage.test.tsx` (FR-034, FR-035; AC-18): `me` — member: ни в одной строке, включая свою, нет `family.actions.makeAdmin`, `family.actions.removeAdmin`, `family.actions.remove`; ссылка сброса пароля F1 member тоже не видна (как F1); `/invitations` под member — как F1: отказ «нет прав», истории нет. Подтверждение падения — временная поломка `frontend-dev`: показ действий без проверки роли (T034)

### Implementation for User Story 4

- [x] T034 [US4] Временные поломки по запросу `test-engineer` (P-8, P-10): `backend-dev` в `apps/api/src/modules/family/routes.ts` переносит `isUuid` перед `assertCan` — T032 падает; `frontend-dev` в `apps/web/src/pages/FamilyPage.tsx` показывает действия без проверки роли — T033 падает. Каждый владелец откатывает поломку и подтверждает пустой `git diff` своей зоны; результат — в отчёте `test-engineer`. Если T032 или T033 падает без поломки — исправление владельцем зоны в той же задаче; тесты не меняются (C11). `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1)
- [x] T035 [US4] Ревью безопасности US1…US4 (P-3, гейт 3): агент `security-reviewer` по диффу `origin/main...HEAD` — `apps/api/src/authz/policy.ts`, `apps/api/src/modules/family/**`, `apps/api/src/db/schema/family-invitation.ts`, миграция `apps/api/drizzle/0007_next_forge.sql`, `apps/api/src/plugins/errors.ts`, `apps/api/src/test/isolation.ts`, `packages/shared/src/auth/**`, `apps/web/src/api/query-client.ts`, `apps/web/src/api/family.ts`, `apps/web/src/pages/FamilyPage.tsx`. Проверить: C12, C19, C13, C14; блокировку и повторное чтение актора R-4; удаление `verification` и каскад R-2; удаление ссылок сброса семьи при E-11 `admin` → `member` и E-12 admin, отзыв действующих приглашений удаляемого (FR-042, FR-017); три первых запроса транзакции — `set_config` `lock_timeout` 5 с и `statement_timeout` 5500 мс, блокировка семьи, `SET LOCAL statement_timeout = DEFAULT` (R-4, R-7); отсутствие вызовов `auth.api.updateMemberRole`, `removeMember`, `deleteUser` (R-1); глобальный `401` не реагирует на `INVALID_EMAIL_OR_PASSWORD`. Находки HIGH и MEDIUM: тест (`test-engineer`) и исправление (владелец зоны) до начала Phase 7; запись — `docs/process-log.md`, F7, «Находки ревью»

**Checkpoint**: AC-18, AC-19 для E-11, E-12 проходят; ревью US1…US4 закрыто

---

## Phase 7: User Story 5 - История приглашений (Priority: P2)

**Goal**: E-6 возвращает историю всех приглашений семьи страницами ≤ 50; страница приглашений показывает историю вместо списка действующих F1 и отзывает действующее из истории (FR-017…FR-027, FR-041; R-8, R-10)

**Independent Test**: выпустить четыре приглашения; одно принять, одно отозвать, у одного истечь срок; открыть страницу приглашений — четыре записи, новые первыми, у каждой состояние, автор, вступивший и даты; токенов и ссылок нет

### Tests for User Story 5

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек: ожидаемые ошибки — в отчёте, повторная остановка («Правила выполнения»).

- [x] T036 [P] [US5] Тест E-6 `apps/api/src/modules/invitations/history.test.ts` (R-8; FR-017, FR-019…FR-025, FR-037; I-7; AC-12…AC-15). AC-13 — четыре приглашения (`createInvitation`): действующее, использованное member М, отозванное, истёкшее → `200`, 4 элемента, `createdAt` по убыванию; `status` — `active`, `used`, `revoked`, `expired` по таблице `contracts/api.md`, «`InvitationHistoryItem`»; `createdByName` — имя автора, `usedByName` — имя М у `used`, `null` у остальных; даты — ISO 8601 UTC с миллисекундами и `Z`; ответ проходит `invitationHistoryResponseSchema`; ключи каждого элемента ровно по его варианту. FR-021 — `expires_at` в прошлом без `used_at` и `revoked_at` → `expired` по часам БД; отозванное после истечения → `revoked`. FR-024, I-7 — текст ответа не содержит токенов и `token_hash` ни одного приглашения, email участников, ключей `token`, `tokenHash`, `url`, `familyId`, `createdByProfileId`, `usedByProfileId`; полей брони нет (FR-037). FR-019 — автор снят с роли admin и сменил имя (PATCH E-3) → `createdByName` — новое имя. AC-15, FR-023 — вступивший удалён E-12 → `used`, `usedByName: null`; AC-12 — автор удалён E-12 → `createdByName: null`; его приглашение, действовавшее до удаления, — `revoked` с `revokedAt`, E-10 по его токену → `410 INVITATION_INVALID` (FR-017; пересмотр ✅ Q-51); приглашение, использованное до удаления автора, — `used` с `createdByName: null`; автор снят с роли E-11 → его действующее приглашение остаётся `active` и принимается E-10: новый участник — `member`, запись `used` с его именем, `createdByName` — имя снятого admin (FR-017, FR-018); RK-2 — `used` с `used_by_profile_id = NULL` → `usedByName: null`. FR-025 — E-8 на действующее → `204`; следующий E-6 — `revoked` с `revokedAt`; E-9 по его токену — отказ F1. AC-14, FR-022 — 51 приглашение → 50 и `nextCursor`, вторая страница — 1 и `nextCursor: null`, каждое приглашение ровно один раз; ровно 50 → одна страница, `nextCursor: null`; новое приглашение, выпущенное между запросами страниц, — вторая страница без пропусков и повторов, нового в ней нет; приглашения с равным `createdAt` — порядок по `id` убыванию, курсор не пропускает их. Курсор: `?cursor=%%%` → `400`, `[{ path: "cursor", code: "invalid_format" }]`; курсор, собранный `encodeCursor` из приглашения семьи Б (её `created_at` и `id`), под admin семьи А → `200`, только приглашения семьи А с `(created_at, id)` меньше курсора, ни одного приглашения семьи Б (ревью плана, S-8); 129 символов → `too_big`; невалидный курсор без сессии → `400`, не `401` (схема query до обработчика). Изоляция — admin семьи А не видит приглашений семьи Б (D-01); member → `403 FORBIDDEN`; без сессии → `401`; `HEAD /api/invitations` → как `GET` без тела; `Cache-Control: no-store`. Тест падает
- [x] T037 [P] [US5] Изменить ожидания E-6 в `apps/api/src/modules/invitations/admin-routes.test.ts` по R-10 (FR-041, C11): утверждения «в ответе только действующие», «использованное исчезло», «отозванное исчезло», «истёкшее не показано» заменяются утверждениями о записи истории с состоянием `used`, `revoked`, `expired`; форма ответа — `invitationHistoryResponseSchema`; проверки FR-037 F1 (member → `403`) и тесты E-7, E-8 не меняются; каждое прежнее утверждение заменено, не удалено. Тест падает: E-6 F1 возвращает `{ invitations: Invitation[] }`
- [x] T038 [P] [US5] Дополнить тест `apps/api/src/modules/family/forbidden.test.ts` (C19, FR-032; AC-18): реальный member — `GET /api/invitations` и `GET /api/invitations?cursor=<валидный курсор>` → `403 FORBIDDEN`. Подтверждение падения — временная поломка `backend-dev`: `invitation.list` разрешено `member` в `apps/api/src/authz/policy.ts`, откат с пустым `git diff` (P-10)
- [x] T039 [P] [US5] Изменить тест `apps/web/src/pages/InvitationsPage.test.tsx` по R-10 и `contracts/api.md`, «Страницы web» (FR-020, FR-023, FR-025…FR-027, FR-041; N-UX-05): ключи `invitations.empty`, `invitations.listTitle`, `invitations.createdAt`, `invitations.expiresAt` заменяются ключами `invitations.history.*` (C11: каждое утверждение заменено). Заглушка E-6 с записями всех четырёх `status`: заголовок `invitations.history.title`; подпись состояния `invitations.history.status.active` / `.used` / `.revoked` / `.expired`; `invitations.history.createdBy` с именем автора, `invitations.history.usedBy` с именем вступившего; `null` → `invitations.history.deletedMember`; даты через `DateTime` с подписями `invitations.history.createdAt`, `.expiresAt`, `.usedAt`, `.revokedAt` в формате локали `ru` и `en`; «Отозвать» только у `active`: `ConfirmDialog` F1, подтверждение — `DELETE /api/invitations/:id`, перезапрос, запись `revoked`; `nextCursor` — кнопка `invitations.history.loadMore`, запрос с `cursor`, записи добавляются под загруженными, повтор по `id` показывается один раз; `nextCursor: null` — кнопки нет; пустой ответ — `invitations.history.empty` и кнопка «Создать приглашение» (FR-027); в записях истории нет токенов и ссылок; создание приглашения F1 и панель ссылки не меняются. Тест падает

### Implementation for User Story 5

- [x] T040 [US5] Реализовать историю в `apps/api/src/modules/invitations/repository.ts` и `apps/api/src/modules/invitations/admin-routes.ts` (R-8): `listHistory(db, familyId, after?)` — 51 строка `family_invitation` семьи, `ORDER BY created_at DESC, id DESC`, keyset `(created_at, id) < (курсор)`; `status` — `CASE` по часам БД `now()` по таблице R-8; `createdByName`, `usedByName` — `LEFT JOIN profile` автора и вступившего с фильтром `profile.family_id = familyId`; `token_hash` не выбирается; `listActive` удалить. E-6: query — `invitationHistoryQuerySchema` с `superRefine` через `decodeCursor` из `apps/api/src/modules/wishes/cursor.ts` (формат F2 без изменений; перенос в общий модуль API — решение `backend-dev`), ответ — `invitationHistoryResponseSchema`, `nextCursor` — `encodeCursor` 50-й записи при 51 строке; `requireActor` → `assertCan(actor, 'invitation.list')`. Значения курсора — только параметры Drizzle, без `sql.raw`. Тесты T036, T037, T038 зелёные
- [x] T041 [US5] Создать `apps/web/src/api/invitations.ts`: `useInvitationHistory()` — `useInfiniteQuery`, ключ начинается с `invitationsQueryKey` (иначе `seedPreviousSessionCache` в `apps/web/src/test/page.ts` не проверяет очистку), ответ — `invitationHistoryResponseSchema`; `useRevokeInvitation()`. В `apps/web/src/pages/InvitationsPage.tsx` — история вместо списка действующих: «Создать приглашение» F1, затем записи с состоянием, автором, вступившим и датами (`DateTime`); «Отозвать» только у `active` с `ConfirmDialog` F1; «Показать ещё» по `nextCursor`, склейка страниц убирает повтор по `id`; пустое состояние с кнопкой создания; обновление кэша после создания — перезапрос истории. Ключи `invitations.history.*` по таблице `contracts/api.md`, «Ключи i18n», в `ru.json` и `en.json`; удалить из обеих локалей `invitations.listTitle`, `invitations.empty`, `invitations.createdAt`, `invitations.expiresAt` (R-10, C15). От 360 px. Тесты T039, T033 зелёные; `apps/web/src/i18n/index.test.ts` зелёный
- [x] T042 [US5] Удалить `invitationsResponseSchema` и `InvitationsResponse` из `packages/shared/src/auth/schemas.ts`, их тесты из `packages/shared/src/auth/schemas.test.ts` и реэкспорт из `packages/shared/src/index.ts` (R-10, `contracts/api.md`, «Схемы `packages/shared`»). Перед удалением поиск по `apps/`, `e2e/`, `scripts/` (кроме `dist/`) подтверждает 0 использований. `pnpm vitest run --project shared` и `pnpm typecheck` — код 0
- [x] T043 [US5] Изменить e2e `e2e/invitations.spec.ts` по R-10 (C11): шаг AC-3 F1 «использованное исчезло» → запись в состоянии «использовано» с именем вступившего; шаг R-AUTH-06 «после отзыва — пусто» → запись «отозвано» с датой отзыва; `invitations.empty` → `invitations.history.empty`; `invitations.createdAt`, `invitations.expiresAt` → `invitations.history.createdAt`, `invitations.history.expiresAt`. Расход лимитов файла не меняется: 1 × E-1, 1 × E-10. P-15: прогнать `e2e/mobile.spec.ts` и `e2e/a11y.spec.ts` и проверить селекторы `/invitations` — `rows.first()` в `mobile.spec.ts` берёт новейшую запись истории, только что созданное действующее приглашение с кнопкой «Отозвать»; селектор, который зависит от состава списка, исправить. Результат поиска — в отчёте
- [x] T044 [US5] Дополнить e2e `e2e/admin-panel.spec.ts` шагами 1–2 `research.md`, R-12, перед шагом 3: шаг 1 — А после регистрации открывает `/invitations` до выпуска приглашений — пустое состояние истории и кнопка «Создать приглашение» (FR-027); шаг 2 — приглашение Б из T021 переносится в этот шаг: Б принимает первое приглашение — в истории оно «использовано» с именем Б; А выпускает второе и отзывает его из истории с подтверждением — «отозвано» с датой отзыва (FR-025); А выпускает третье — «действует», его токен сохраняется для шага 7. Ссылок и токенов в записях нет (AC-13). Расход лимитов файла прежний: 1 × E-1, 1 × E-10
- [x] T045 [US5] Ревью US5: агент `reviewer` по диффу задач T036–T044 — тесты F1 изменены по FR-041, не ослаблены (C11, R-10); ключи `invitations.listTitle`, `invitations.empty`, `invitations.createdAt`, `invitations.expiresAt` удалены из обеих локалей; селекторы e2e по порядку и составу списка проверены (P-15); в ответе и на странице нет токенов и ссылок (FR-024). Находки: тест (`test-engineer`) и исправление (владелец зоны) до Phase 8

**Checkpoint**: AC-12…AC-15, FR-041 проходят; `invitationsResponseSchema` удалена

---

## Phase 8: User Story 6 - Переименование семьи (Priority: P2)

**Goal**: admin меняет название семьи на странице семьи; новое название видят участники и страница действующего приглашения (FR-028…FR-030, FR-033; E-13)

**Independent Test**: admin меняет название семьи — member видит новое название на странице семьи, страница действующего приглашения показывает новое название

### Tests for User Story 6

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек: ожидаемые ошибки — в отчёте, повторная остановка («Правила выполнения»).

- [x] T046 [P] [US6] Тест E-13 `apps/api/src/modules/family/rename.test.ts` (R-7; FR-028…FR-030, FR-033, FR-038; AC-16, AC-17, AC-19; US4 сценарий 4). AC-16 — `PATCH /api/family` `{ "name": "  Новая семья  " }` от admin → `200 Family`, ключи ровно `id`, `name`, `name: "Новая семья"`; со следующего запроса E-2 `Me.family.name` member семьи и E-9 `familyName` по токену действующего приглашения — новое название (FR-030); `organization.slug` не изменился. AC-17 — название из 80 символов принимается, 80 символов с пробелами по краям принимается, 81 символ после обрезки → `400`, `[{ path: "name", code: "too_big" }]`; `""` и `"   "` → `too_small`; без `name` → `invalid_type`; `{ "name": "a\u0000b" }` → `400`, `[{ path: "name", code: "invalid_format" }]` (R-17; ревью плана, S-4); название не изменилось (FR-029, SC-007). E-1 F1 с `familyName: "a\u0000b"` → `400`, `[{ path: "familyName", code: "invalid_format" }]`, аккаунт и семья не созданы (R-17). `lock_timeout` (R-7; S-6): второе соединение держит `SELECT … FROM organization WHERE id = $1 FOR NO KEY UPDATE` дольше 5 с → E-13 → `500 INTERNAL_ERROR` через 5…7 с, название не изменилось, в журнале — код `55P03` или `57014`; таймаут теста ≥ 15 с. Тот же `name` → `200`, название прежнее (Edge Cases). AC-19, ✅ Q-F7-1 — тело `{ "name": "А2", "familyId": "<id семьи Б>" }` от admin семьи А → `200`, переименована только семья А, строка семьи Б без изменений. member → `403 FORBIDDEN`, `dbSnapshot` без изменений; без сессии → `401`; невалидное тело без сессии → `400`; FR-038 — без `Origin` и с чужим → `403 ORIGIN_NOT_ALLOWED`; `Cache-Control: no-store`; полей брони и `slug` в ответе нет. Тест падает
- [x] T047 [P] [US6] Дополнить тест `apps/api/src/modules/family/forbidden.test.ts` (C19, FR-032; AC-18): реальный member — `PATCH /api/family` с валидным телом → `403 FORBIDDEN`, `dbSnapshot` без изменений; с невалидным телом → `400` (тело раньше прав). Тест падает (роута нет)
- [x] T048 [P] [US6] Дополнить тест `apps/web/src/pages/FamilyPage.test.tsx` (FR-028…FR-030, FR-034; `contracts/api.md`, «Ошибки полей формы»): `me` — admin: поле с подписью `family.rename.label`, заполненное `me.family.name`, кнопка `family.rename.save`; пробелы по краям обрезаются до запроса `PATCH /api/family`; `"   "` → `family.rename.errors.nameRequired` под полем без запроса; 81 символ → `errors.validation.too_big` под полем без запроса; `"a\u0000b"` → `fieldErrorKey('invalid_format')` F1 под полем без запроса; ответ `400` с `fields` → ключи по таблице контракта; после `200` — `family.rename.saved`, перезапрос E-2, новое название на странице; `me` — member: формы нет (FR-034). Тест падает

### Implementation for User Story 6

- [x] T049 [US6] Добавить E-13 `PATCH /api/family` в `apps/api/src/modules/family/routes.ts` (R-7): тело — `familyRenameInputSchema`, ответ — `familySchema`; `requireActor` → `assertCan(actor, 'family.rename')` → `UPDATE organization SET name = <name> WHERE id = actor.familyId RETURNING id, name`; семья — только из актора, поле `familyId` тела не читается; `slug` не меняется; транзакция — порядок E-11, E-12 (R-7; S-6): `applyLockLimits` (`apps/api/src/modules/family/lock-limits.ts`: `set_config` `lock_timeout` 5 с и `statement_timeout` 5500 мс) → `SELECT id FROM organization WHERE id = <actor.familyId> FOR NO KEY UPDATE`, строки нет → `AppError('UNAUTHENTICATED')` → `restoreStatementTimeout` (`SET LOCAL statement_timeout = DEFAULT`) → актор перечитывается из `member` ⋈ `profile` семьи, как в T029: нет участия → `AppError('UNAUTHENTICATED')`, роль изменилась → `assertCan(actor, 'family.rename')` с актуальной ролью (`403`) (ревью T062, S-1, 2026-12-08) → `UPDATE … RETURNING id, name`; предел запроса на `UPDATE` не действует (тест I-1, триггер `BEFORE UPDATE ON organization`); `55P03` и `57014` не перехватываются — `500` штатного обработчика; одновременные запросы — действует последний; проверка `Origin` — как у E-12. Запись в `ISOLATION_COVERED_ROUTES` не нужна: параметра пути нет. Тесты T046, T047 зелёные
- [x] T050 [US6] Добавить `useRenameFamily()` в `apps/web/src/api/family.ts` (инвалидация `meQueryKey`). В `apps/web/src/pages/FamilyPage.tsx` — форма переименования только для admin на `FormField`: поле с текущим названием, «Сохранить название», проверка `familyRenameInputSchema` до запроса, ошибки поля по таблице контракта, сообщение `family.rename.saved` после `200`. Ключи `family.rename.label`, `family.rename.save`, `family.rename.saved`, `family.rename.errors.nameRequired` в `ru.json` и `en.json`. От 360 px. Тест T048 зелёный
- [x] T051 [US6] Дополнить e2e `e2e/admin-panel.spec.ts` шагом 7 `research.md`, R-12, перед шагом 9: Б (admin) переименовывает семью; А после перезагрузки `/` видит новое название; в новом контексте без сессии (`openContext`) страница третьего приглашения из шага 2 показывает новое название (AC-16, FR-030). Расход лимитов: 0 × E-1, 0 × E-10

**Checkpoint**: AC-16, AC-17, AC-19 (переименование) проходят

---

## Phase 9: User Story 7 - Процедура удаления аккаунта (Priority: P3)

**Goal**: в настройках каждый вошедший видит, что удаление аккаунта — по запросу к admin семьи; действия самоудаления нет (FR-031; N-PRV-07)

**Independent Test**: войти member и admin, открыть настройки — у обоих текст процедуры удаления аккаунта, действия удаления нет

### Tests for User Story 7

- [x] T052 [P] [US7] Дополнить тест `apps/web/src/pages/SettingsPage.test.tsx` (FR-031, AC-20): `me` — member и `me` — admin: блок с заголовком `settings.deleteAccount.title` и текстом `settings.deleteAccount.text`, одинаковый для обеих ролей; в блоке нет кнопок и ссылок; запросов удаления страница не отправляет; тексты на `ru` и `en`. Тест падает

### Implementation for User Story 7

- [x] T053 [US7] Добавить блок «Удаление аккаунта» в `apps/web/src/pages/SettingsPage.tsx` без кнопок (R-11); ключи `settings.deleteAccount.title`, `settings.deleteAccount.text` в `ru.json` и `en.json` (тексты — `contracts/api.md`, «Ключи i18n»). От 360 px. Тест T052 зелёный
- [x] T054 [US7] Дополнить e2e: `e2e/settings.spec.ts` — участник сценария и admin общей семьи (`SHARED_ADMIN_STATE`, `openContext`) видят на `/settings` блок процедуры удаления, кнопки удаления нет (AC-20); расход лимитов файла не меняется: 0 × E-1, 1 × E-10. `e2e/admin-panel.spec.ts` — шаг 8 `research.md`, R-12, перед шагом 9: А (member после шага 6) открывает `/settings` — текст процедуры удаления. Расход лимитов блока: 0 × E-1, 0 × E-10

**Checkpoint**: все user stories работают; `e2e/admin-panel.spec.ts` содержит шаги 1–10 R-12

---

## Phase 10: Polish & Cross-Cutting Concerns

**Purpose**: журнал, производительность, a11y, 360 px, документы, ревью, гейты, PR

- [x] T055 [P] Дополнить тест `apps/api/src/logging.test.ts` (FR-039, N-PRV-03, C14, R-13): прогнать E-6 с курсором, E-11, E-12 (включая самоудаление), E-13 и отказы `400`, `403`, `404`, `409 LAST_ADMIN` с перехватом вывода логгера и `console`; в выводе нет email, паролей, отображаемых имён участников, названия семьи, токенов приглашений и ссылок сброса, значений cookie. Реализация уже есть: подтверждение падения — временная поломка `backend-dev` по запросу `test-engineer` (P-8, P-10): запись email или отображаемого имени удаляемого участника в журнал в E-12 (`apps/api/src/modules/family/membership.ts` или `routes.ts`) либо названия семьи в E-13 — тест падает; откат и пустой `git diff` `apps/api/**`; результат — в отчёте `test-engineer`
- [x] T056 [P] Дополнить тест `apps/api/src/performance.test.ts` (R-16, SC-009, N-PERF-01): E-6 — первая и вторая страница на 300 приглашениях семьи, E-4 на 30 участниках: p95 ≤ 300 мс; E-11 и E-13: p95 ≤ 500 мс; E-12 участника с 500 желаниями, 50 вишлистами по 50 желаний и 50 событиями: p95 ≤ 500 мс. Заполнение вне замера. Тест вне `pnpm test`: `RUN_PERF=1 pnpm vitest run --project api performance`; результат — оркестратору для `docs/process-log.md`
- [x] T057 [P] Дополнить e2e `e2e/a11y.spec.ts` (N-UX-02, SC-010) на общей семье (`SHARED_ADMIN_STATE`), axe, WCAG 2.1 A/AA, отказ на `serious` и `critical`: `/` с действиями admin в строках и формой переименования; открытый диалог удаления участника — затем «Отмена» (P-12: роли и название общей семьи не меняются); `/invitations` с историей; `/settings` с блоком удаления аккаунта. Расход лимитов: 0 × E-1, 0 × E-10
- [x] T058 Дополнить e2e `e2e/mobile.spec.ts` после T057 (N-UX-01, SC-010, P-18): страницы T057 при ширине 360 px без горизонтальной прокрутки; в строке участника кнопки «Назначить администратором», «Удалить» и ссылка сброса — подпись в одну строку, ширина кнопки не меньше ширины по содержимому; запись истории с длинными именами автора и вступившего. Диалог удаления только открывается и закрывается. Расход лимитов: 0 × E-1, 0 × E-10
- [x] T059 Проверить размер первой загрузки: `pnpm build`, суммарный gzip JS из `apps/web/dist/assets` ≤ 250 КБ (N-PERF-03); при превышении — задача `frontend-dev`
- [x] T060 Обновить `CLAUDE.md` по `docs/style-guide.md` (C7): «Структура» — `apps/api/src/modules/family/membership.ts` (транзакция D-19: смена роли и удаление участника), E-11…E-13 в модуле `family`; `apps/web/src/api` — `family.ts`, `invitations.ts`, глобальный `401` в `query-client.ts`; `e2e/admin-panel.spec.ts`; «Тесты» — фабрики `addMember` с ролью, `createChildProfile`, `createInvitation` с `createdBy: null`; строку «Полный `pnpm e2e` расходует 8 из 10 E-1 в час» — 9 из 10 (R-12); «Состояние» — F7 реализована, миграция `0007_next_forge` (`family_invitation`: ссылки на профиль `SET NULL`, `created_at` с миллисекундами)
- [x] T061 Полная проверка и ручной проход до финального ревью (P-14; C1, C1a): `pnpm lint && pnpm typecheck && pnpm test && pnpm format:check && pnpm build && pnpm e2e` — код 0; `RUN_PERF=1 pnpm vitest run --project api performance` — пороги R-16; ручной проход `specs/005-admin-panel/quickstart.md`, шаги 1–22, включая язык `en` (шаг 21), 360 px (шаг 22) и проверку журнала `pnpm dev` (FR-039). Результат — оркестратору для `docs/process-log.md`
- [x] T062 Финальное ревью (гейт 3): агент `security-reviewer`, затем агент `reviewer` по диффу `origin/main...HEAD` (P-9). Проверить закрытие находок T035; статически — `auth.api.updateMemberRole`, `removeMember`, `deleteUser` не вызываются; `assertCan` в каждом роуте F7 до формата параметра и поиска (C19); полей брони и токенов в ответах F7 нет (C13, FR-024). Блокеры, HIGH и MEDIUM: тест (`test-engineer`) и исправление (владелец зоны); остальное — в `docs/process-log.md`. Повторное ревью после исправлений
- [x] T063 Запустить `/verify-spec specs/005-admin-panel` (гейт 2): нет ни одного ❌; иначе вернуть находки владельцам зон и повторить
- [x] T064 Повторная проверка после исправлений T062, T063 (C1, C1a): `pnpm lint && pnpm typecheck && pnpm test && pnpm format:check && pnpm build && pnpm e2e` — код 0. Затем агент `architect` отмечает в `specs/005-admin-panel/spec.md` статус `Implemented`
- [x] T065 Дополнить `docs/process-log.md`, раздел F7: «Время» — даты этапов и число запусков субагентов по типам, строки implement по волнам (P-7); результат T002 (NV-7…NV-12); находки ревью T035, T045, T062; результаты T056, T061, T063; итерации и сбои; расход лимитов e2e; «Что сработало» и выводы для ретро. Обновить статус F7 в `docs/README.md`
- [ ] T066 Описание PR `005-admin-panel` → `main` по `docs/style-guide.md`: состав F7, ссылки на спеку и задачи; замена FR-036 F1 историей (FR-041, R-10) и правки `specs/001-auth-family/`; миграция `0007_next_forge` (expand, N-BAK-03); ⚠️ принятые риски RK-1…RK-5 (`research.md`, R-15) с условиями пересмотра (P-5, DoD, ✅ Q-F7-2, решения 2026-12-08); ⚠️ бюджет e2e — 9 × E-1, 9 × E-10 из 10 в час (R-12); ⚠️ F8 — удаление управляющего детскими профилями (R-14); результаты гейтов 2 и 3

## Phase 11: Имена на входе (ревью безопасности после merge F5)

**Purpose**: находки L-2, L-3 ревью безопасности после merge `main` с F5; решения человека 2026-12-10 (`spec.md`, FR-043, FR-044, SC-012; `research.md`, R-19; `contracts/api.md`, «Имена на входе»)

Порядок: T067 и T068 параллельно (один агент `test-engineer` — последовательно); T069 после обоих; T070 после T069; T071 после T070. T066 (PR) — после T071.

- [x] T067 [P] Тесты схем и API по `contracts/api.md`, «Имена на входе», «Примеры ошибок валидации» (R-19; FR-043, FR-044, SC-012). Тест падает до T069. `packages/shared/src/auth/schemas.test.ts`: `familyNameInputSchema` — `"Семья\u200B\u202E"` → `"Семья"`, `" \u200BСемья "` → `"Семья"`; 80 видимых символов с U+200B внутри принимаются, 81 — `too_big` (длина после удаления); `"\u200B\u2060 "` и `"\uFEFF\u200B"` → `too_small`; `"\u200B\u0000"` → `invalid_format`; `"\u200B\n"` → `too_small`; U+200C, U+200D, U+00AD, 👨‍👩‍👧 сохраняются (FR-044 F5); то же через `registerBodySchema.familyName` и `familyRenameInputSchema.name`; `displayNameSchema` — `"a\u0000b"`, `"Имя\u001B[31m"`, `"Имя\nФамилия"`, `"a\u007Fb"` → `invalid_format`; `"\u200B\u0000"` → `invalid_format`; `"\u200B\n"` → `too_small`; `"\n Имя \t"` → `"Имя"`; `"\u0000"` + 80 × `"a"` → `too_big` и `invalid_format`; то же через `registerBodySchema`, `updateMeBodySchema`, `invitationAcceptBodySchema`; схемы ответов без изменений: `meSchema`, `memberSchema`, `familySchema` и `invitationHistoryItemSchema` `.encode` значений `"a\u0000b"` и `"\u200B"` проходят и значение не меняют. API: `apps/api/src/modules/registration/routes.test.ts` (E-1) — `familyName` `"Семья\u200B"` сохранено как `"Семья"`, `"\uFEFF\u200B"` → `400` `[{ "path": "familyName", "code": "too_small" }]`; `displayName` `"a\u0000b"` → `400` `invalid_format`, пользователя, семьи и профиля нет; `apps/api/src/modules/me/update.test.ts` (E-3) — `"a\u0000b"`, `"Имя\u001B[31m"` → `400` `[{ "path": "displayName", "code": "invalid_format" }]`, имя не изменено, `reportError` (`overrides`) не вызван — не `500` (Postgres `22021`); `apps/api/src/modules/invitations/public-routes.test.ts` (E-10) — `"Имя\nФамилия"` → `400` `invalid_format`, приглашение не использовано, аккаунта нет; `apps/api/src/modules/family/rename.test.ts` (E-13) — `"Семья\u200B\u202E"` → `200` `{ name: "Семья" }`, в БД `"Семья"`; `"\u200B\u2060 "` → `400` `too_small`, `"\u200B\u0000"` → `400` `invalid_format`, название не изменено. Страховка ответов (проходит и до T069, R-18): название семьи и имя, записанные фабрикой или SQL с U+200B и U+001B, E-2, E-4, E-6, E-9 отдают `200` с прежним значением
- [x] T068 [P] Тесты web по `contracts/api.md`, «Имена на входе» (R-19; FR-043, FR-044). Тест падает до T069. `apps/web/src/pages/RegisterPage.test.tsx` — `displayName` `"a\u0000b"` → под полем `errors.validation.invalid_format`; `familyName` `"\u200B\u2060"` → под полем `errors.validation.too_small`; `fetch` не вызван; `familyName` `"Семья\u200B"` уходит в теле как `"Семья"`; `apps/web/src/pages/InvitePage.test.tsx` — `displayName` `"Имя\tФамилия"` → `errors.validation.invalid_format`, запроса E-10 нет (не `\n`: `<input type="text">` удаляет переводы строки из значения, санитизация значения HTML; тест API E-10 — с `\n`); `apps/web/src/pages/SettingsPage.test.tsx` — `"Имя\u001B[31m"` → `errors.validation.invalid_format`, запроса E-3 нет; `apps/web/src/pages/FamilyPage.test.tsx`, форма названия — `"\u200B\u2060 "` → `family.rename.errors.nameRequired`, `"\u200B\u0000"` → `errors.validation.invalid_format`, запроса E-13 нет; `"Семья\u200B"` уходит как `{ "name": "Семья" }`. Тексты — из локали `ru`, как в соседних тестах файла
- [x] T069 Изменить `packages/shared/src/auth/schemas.ts` по `contracts/api.md`, «Схемы `packages/shared`», «Имена на входе» после T067, T068 (`architect`; R-19): `familyNameInputSchema` — `z.string().overwrite(stripInvisible).trim().min(1).max(80).superRefine(rejectPattern(CONTROL_CHAR_PATTERN))`, не от `familyNameSchema`; `displayNameSchema` — + `.superRefine(rejectPattern(CONTROL_CHAR_PATTERN))` после `.max(80)`; `familyNameSchema`, `displayNameValueSchema` без изменений; комментарии схем — ссылки на R-19. `apps/api/**` и `apps/web/**` не меняются: роуты E-1, E-3, E-10, E-13 и формы web используют эти схемы. Тесты T067, T068 зелёные; если тест web остаётся красным из-за кода формы — задача `frontend-dev` с правкой `apps/web/**`. `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1)
- [x] T070 Проверка после T069 (C1, C1a; гейты 2 и 3): `pnpm lint && pnpm typecheck && pnpm test && pnpm format:check && pnpm build && pnpm e2e` — код 0; `/verify-spec specs/005-admin-panel` — FR-043, FR-044, SC-012 без ❌; агент `security-reviewer` — повторный гейт 3 по диффу T067…T069 (`git diff dfaa7c9...HEAD`): L-2, L-3 закрыты; схемы ответов не меняют сохранённые значения; NUL в имени и названии — `400`, не `500`. Блокеры, HIGH и MEDIUM — тест (`test-engineer`) и исправление (владелец зоны). Результат: C1 и C1a на `ce17eb2` — код 0; файлов тестов 180, тестов 5667 пройдено, 1 пропущен; e2e 116 из 116; бандл web 205.57 КБ gzip. Гейт 3 (`security-reviewer`, `dfaa7c9..ce17eb2`) принят, HIGH и MEDIUM нет: L-3, L-4 исправлены в `662c59b`, каждая проверка подтверждена поломкой; L-1, L-2 — кандидаты в бэклог (`docs/process-log.md`, F7, «Открытые замечания»). Гейт 2: `/verify-spec` повторно не запускался; FR-043, FR-044, SC-012 покрыты тестами T067, T068 (shared, API E-1, E-3, E-10, E-13, web), все зелёные
- [x] T071 Документы после T070 (`architect`): `spec.md` — статус `Implemented` без пометки об открытых задачах; `docs/process-log.md`, раздел F7, «Находки ревью» — таблица ревью безопасности после merge `main` с F5: L-2, L-3 с решениями 2026-12-10 и коммитами; результат повторного гейта 3 (T070)

---

## Dependencies & Execution Order

### Phase Dependencies

| Фаза                        | Зависит от | Блокирует |
| --------------------------- | ---------- | --------- |
| 1. Setup                    | —          | 2         |
| 2. Foundational             | 1          | 3–9       |
| 3. US1 Удаление участника   | 2          | 4–6       |
| 4. US2 Смена роли           | 3          | 5, 6      |
| 5. US3 Последний admin      | 4          | 6         |
| 6. US4 Права и изоляция     | 5          | 7–9       |
| 7. US5 История приглашений  | 6          | —         |
| 8. US6 Переименование семьи | 6          | —         |
| 9. US7 Процедура удаления   | 6          | —         |
| 10. Polish                  | 7–9        | —         |
| 11. Имена на входе          | 10 (T062)  | T066      |

### User Story Dependencies

- **T002** — первая задача основы: расхождение контрактного теста с R-3 останавливает работу до решения на plan (P-1).
- **US1** — первая история после основы: E-12 и `membership.ts`.
- **US2** зависит от US1 по файлам: `membership.ts`, `routes.ts`, `FamilyPage.tsx`, `family.ts`, `e2e/admin-panel.spec.ts`. Сценарии самоудаления e2e (шаги 9–10) требуют смены роли.
- **US3** зависит от US1 и US2: D-19 охраняет E-11 и E-12 (спека, US3, «Why this priority»).
- **US4** проверяет права на коде US1…US3; ревью T035 — до Phase 7.
- **US5, US6, US7** зависят от основы и ревью T035; друг от друга по коду не зависят. Общие файлы — `apps/api/src/modules/family/forbidden.test.ts` (T038, T047), `apps/web/src/pages/FamilyPage.tsx` и `FamilyPage.test.tsx` (US6 и предыдущие), `ru.json`, `en.json`, `e2e/admin-panel.spec.ts` (T044, T051, T054).
- US1…US4 — одна волна P1 и один выпуск: удаление и смена роли без D-19 и без прав не выпускаются (`plan.md`, «Порядок реализации»).

### Within Each User Story

1. Тесты пишутся и падают (волна `test-engineer`).
2. API: `membership.ts` или репозиторий → роут → запись в `ISOLATION_COVERED_ROUTES` (`backend-dev`); параллельно web: `apps/web/src/api/*`, страницы, ключи i18n (`frontend-dev`).
3. e2e (`test-engineer`).
4. Ревью: `security-reviewer` после US4 (T035), `reviewer` после US5 (T045), оба в T062.

### Parallel Opportunities

- Фаза 2: T002 первой; затем T003, T005, T009, T011, T013, T014 параллельно (разные файлы и зоны); T004 после T003; T006 → T007 после T005; T008 после T007 (фабрика `createInvitation` с `createdBy: null` требует новой схемы); T010, T012 после своих тестов; T015, T016 после T013, T014 и T004.
- US1: T017 и T018 параллельно; T019 (`backend-dev`) и T020 (`frontend-dev`) параллельно — web проверяется на заглушках `fetch`; T021 после обоих.
- US2, US3: та же схема — пара тестов параллельно, затем пара реализаций, затем e2e.
- US4: T032 и T033 параллельно; T034 — обе зоны параллельно; T035 последней.
- После T035: US5, US6, US7 волнами P-7 — волна тестов (T036–T039, T046–T048, T052; T038 и T047 правят один файл — один агент последовательно), волна реализации (`backend-dev`: T040, T049; `frontend-dev`: T041, T050, T053; `architect`: T042 после T040 и T041), волна e2e (T043, T044, T051, T054 — один агент: общий файл `e2e/admin-panel.spec.ts`), затем T045.
- Тесты API в одном worktree запускает один агент: параллельно идут пары «API + web», а не две API-задачи.
- Фаза 10: T055–T057 параллельно; T058 после T057; T059, T060 параллельно с ними; затем T061 → T062 → T063 → T064 → T065 → T066 последовательно.
- Фаза 11: T067 и T068 параллельно (зоны `packages/shared`, `apps/api` и `apps/web`; тесты API — один агент); T069 после обоих; затем T070 → T071 → T066.

## Parallel Example: User Story 1

```text
Task: "Тест E-12 apps/api/src/modules/family/remove.test.ts"
Task: "Тест apps/web/src/pages/FamilyPage.test.tsx — удаление участника"
```

## Parallel Example: User Story 2

```text
Task: "Тест E-11 apps/api/src/modules/family/role.test.ts"
Task: "Тесты apps/web/src/pages/FamilyPage.test.tsx и Layout.test.tsx — смена роли"
```

## Parallel Example: User Story 3

```text
Task: "Тест apps/api/src/modules/family/last-admin.test.ts — AC-4, AC-5, гонки"
Task: "Тест apps/web/src/pages/FamilyPage.test.tsx — единственный admin, 409"
```

## Parallel Example: User Story 4

```text
Task: "Тест apps/api/src/modules/family/forbidden.test.ts — member → 403 до формата"
Task: "Тесты apps/web/src/pages/FamilyPage.test.tsx и InvitationsPage.test.tsx — member без действий"
```

## Parallel Example: User Story 5

```text
Task: "Тест E-6 apps/api/src/modules/invitations/history.test.ts"
Task: "Тест apps/api/src/modules/invitations/admin-routes.test.ts — FR-041"
Task: "Тест apps/api/src/modules/family/forbidden.test.ts — E-6"
Task: "Тест apps/web/src/pages/InvitationsPage.test.tsx — история"
```

Реализация: T040 (`backend-dev`) и T041 (`frontend-dev`) параллельно; T042 (`architect`) — после обоих.

## Parallel Example: User Story 6

```text
Task: "Тест E-13 apps/api/src/modules/family/rename.test.ts"
Task: "Тест apps/api/src/modules/family/forbidden.test.ts — E-13"
Task: "Тест apps/web/src/pages/FamilyPage.test.tsx — форма названия"
```

## Parallel Example: User Story 7

```text
Task: "Тест apps/web/src/pages/SettingsPage.test.tsx — блок удаления аккаунта"
```

US7 идёт в одной волне с US5 и US6: её тест и реализация — только `apps/web`.

## Implementation Strategy

### MVP First

1. Фазы 1–2: контрактный тест Better Auth, контракт, миграция `0007_next_forge`, права, `LAST_ADMIN`, глобальный `401`.
2. Фазы 3–6 (US1…US4, все P1): удаление участника, смена роли, D-19, права и изоляция — минимальный выпускаемый результат. Выполняет обязательство N-PRV-06: удаление аккаунта по запросу. Удаление и смена роли без D-19 и без прав не выпускаются: удаление необратимо (конституция V; спека, US3, US4).
3. Ревью безопасности US1…US4 (T035) — до фазы 7.
4. Остановка и проверка: AC-1…AC-12, AC-18, AC-19 для E-11, E-12; e2e шаги 3–6, 9, 10.

### Incremental Delivery

| Шаг | Истории               | Проверяется                                                     |
| --- | --------------------- | --------------------------------------------------------------- |
| 1   | US1 + US2 + US3 + US4 | AC-1…AC-12, AC-18, AC-19 (E-11, E-12); D-19; гейт 3 (T035)      |
| 2   | US5                   | AC-12…AC-15, FR-041; правки тестов F1 (R-10)                    |
| 3   | US6                   | AC-16, AC-17, AC-19 (E-13)                                      |
| 4   | US7                   | AC-20                                                           |
| 5   | Polish                | SC-009, SC-010, N-PRV-03, N-PERF-03, гейты 2 и 3, ручной проход |

Исполнение — субагенты под оркестратором. Внутри истории: `test-engineer` → `backend-dev` и `frontend-dev` параллельно → e2e (`test-engineer`). US5, US6, US7 — общими волнами (P-7).

## Покрытие требований

Номера FR в таблице — требования F7 (`spec.md`); требования F1 в задачах — с суффиксом «F1».

| Требования                              | Задачи                                               |
| --------------------------------------- | ---------------------------------------------------- |
| FR-001                                  | T022, T023, T024, T025, T026                         |
| FR-002                                  | T003, T004, T022                                     |
| FR-003                                  | T002 (NV-10), T022, T026                             |
| FR-004                                  | T023, T025, T026                                     |
| FR-005…FR-007, D-19, I-1, I-2           | T027, T029, T031                                     |
| FR-008                                  | T028, T030, T031                                     |
| FR-009, FR-010                          | T017, T018, T019, T020, T021, T031                   |
| FR-011, I-3, D-20, SC-003               | T002 (NV-7, NV-11), T017, T019                       |
| FR-012                                  | T002 (NV-7), T014, T016, T017, T031                  |
| FR-013                                  | T002 (NV-8), T017, T031                              |
| FR-014                                  | T002 (NV-9), T017                                    |
| FR-015, I-4                             | T005, T006, T007, T017, T036                         |
| FR-016                                  | T017, T018                                           |
| FR-017…FR-019                           | T017, T019, T022, T036                               |
| FR-042, I-9                             | T002 (NV-12), T017, T019, T022, T024, T029           |
| FR-020…FR-024, FR-041, I-7              | T003, T004, T036, T037, T039, T040, T041, T043, T044 |
| FR-025                                  | T036, T039, T041, T044                               |
| FR-026, FR-027                          | T039, T041, T044                                     |
| FR-028…FR-030, R-17                     | T003, T004, T046, T048, T049, T050, T051             |
| FR-031                                  | T052, T053, T054                                     |
| FR-032, `permissions.md`, «Семья»       | T009, T010, T017, T022, T032, T038, T046, T047       |
| FR-033                                  | T017, T022, T046                                     |
| FR-034, FR-035                          | T018, T033, T039, T048                               |
| FR-036                                  | T014, T016, T017, T022, T036, T046                   |
| FR-037, C13, I-8                        | T003, T017, T036, T046, T062                         |
| FR-038, N-SEC-13                        | T017, T022, T046                                     |
| FR-039, C14                             | T055, T061                                           |
| FR-040                                  | каждая задача web, `apps/web/src/i18n/index.test.ts` |
| C19                                     | T032, T038, T047                                     |
| `ISOLATION_COVERED_ROUTES`              | T019, T024                                           |
| N-BAK-03                                | T005, T007                                           |
| SC-001                                  | T061 (вручную, `quickstart.md`)                      |
| SC-002                                  | T027                                                 |
| SC-004                                  | T022                                                 |
| SC-005                                  | T017, T022, T032, T046                               |
| SC-006                                  | T036                                                 |
| SC-007                                  | T046, T048                                           |
| SC-008                                  | T003, T036, T062                                     |
| SC-009                                  | T056                                                 |
| SC-010                                  | T057, T058, T061                                     |
| SC-011                                  | T017, T022                                           |
| R-4: блокировка, `lock_timeout`         | T027, T029, T046, T049                               |
| N-PERF-03                               | T059                                                 |
| P-1 (контрактный тест)                  | T002                                                 |
| Гейты конституции 2 и 3                 | T035, T062, T063                                     |
| Принятые риски RK-1…RK-5 (P-5)          | T066                                                 |
| FR-043, FR-044, SC-012, R-19 (L-2, L-3) | T067, T068, T069, T070                               |
