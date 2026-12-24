---
description: 'Task list for F15 · Напоминания'
---

# Tasks: F15 · Напоминания

**Input**: Design documents from `/specs/008-event-reminders/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/api.md, quickstart.md

**Tests**: обязательны. Конституция, принцип III: тест пишется первым и сначала падает.

**Organization**: задачи сгруппированы по user stories спеки. Обозначения: `RM-n` — роуты из `contracts/api.md`; `R-n` — решения из `research.md`; `S-n` — находки ревью плана; `I-n` — инварианты из `data-model.md`; `RK-n` — принятые ограничения; `AC-n` — acceptance criteria брифа; `USn.m` — сценарий m истории n.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: можно выполнять параллельно (другие файлы, нет зависимости от незавершённых задач)
- **[Story]**: user story спеки (US1…US6)
- Выполненная задача отмечается `[x]` в нижнем регистре (C23)

## Правила выполнения

- ⚠️ Ни одна задача не начинается до T001: implement — после merge F8 (решение человека 2026-12-22).
- Перед завершением каждой фазы: `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1).
- Тест раньше реализации: ошибка `tsc` или импорта от ещё не созданного модуля считается падением. Задача теста завершена, когда падают только её новые тесты и ошибки — только от ещё не созданных модулей. Заглушки ради hook `check.mjs` НЕ создаются (P-26).
- Реализация уже есть (US2, US3, US4, US6) — падение подтверждается временной поломкой продукта: делает и откатывает владелец зоны, `git diff` после отката пуст (P-8, P-10). Поломки — отдельные задачи: T032, T033, T038, T041, T058.
- e2e, a11y, 360 px и производительность пишутся после реализации волной «тесты → реализация → e2e» и падения до реализации не требуют (P-7).
- Права — только `apps/api/src/authz/policy.ts` (C12). Порядок обработчика: `requireActor` → `assertCan` → `recipientOf` → формат `:eventId` → поиск (C19, R-6).
- Каждый запрос к БД фильтруется по `family_id` актора (C5). В ответах и журнале нет данных о бронях, email, токенов и cookie (C13, C14).
- Контракт меняют только T003 и T004; расхождение с `contracts/api.md` — стоп и вопрос человеку (C3).
- Миграции — только `pnpm db:generate`, после rebase; номер берётся из `main` (P-17, P-28). Ручная правка SQL ЗАПРЕЩЕНА.
- Тесты API в worktree запускает один агент; БД — только своего worktree (C4). [P] у тестов API разрешает писать файлы параллельно, но не запускать.
- Ключи i18n добавляются в `ru.json` и `en.json` вместе (C15); формы числа — четыре суффикса в обеих локалях (R-11).
- Все e2e F15 — в одном файле `e2e/reminders.spec.ts`, `test.describe.serial`; владелец `accessOwner`, получатель `parseMember2`; удаление данных — в `finally`. Расход: 0 × E-1, E-10, B-1, G-1, L-14, W-6; ≤ 5 × RM-2 (R-14, P-12, P-22).
- Перед каждым запуском e2e порты `API_PORT` и `WEB_PORT` worktree свободны (P-19).

## Исполнители

Оркестратор — главная сессия. У задачи один исполнитель (конституция VII).

| Задачи                                                                                                    | Агент               |
| --------------------------------------------------------------------------------------------------------- | ------------------- |
| T003, T004, T065, T066, T072                                                                              | `architect`         |
| T005, T007, T009, T012–T019, T026–T031, T034, T036–T037, T039–T040, T042–T049, T055–T057, T059–T062, T074 | `test-engineer`     |
| T006, T008, T010, T011, T020, T021, T032, T038, T041, T050–T052, T058                                     | `backend-dev`       |
| T022–T025, T033, T053, T054, T075                                                                         | `frontend-dev`      |
| T035, T068                                                                                                | `security-reviewer` |
| T069                                                                                                      | `reviewer`          |
| T001, T002, T063, T064, T067, T070, T071, T073                                                            | оркестратор         |

---

## Phase 1: Setup

**Purpose**: ветка поверх F8, проверенные стыки

- [x] T001 ⚠️ Дождаться merge F8 (`007-child-profiles`) в `main`; `git fetch origin`, rebase `008-event-reminders` на `origin/main`. Проверить все 11 пунктов `specs/008-event-reminders/research.md`, R-16: (1) `recipientOf` и имена областей; (2) L-12 отклоняет управляющего, CH-4 удаляет его WishlistShare; (3) `selected-profile-coverage.test.ts` не требует области профиля для `/api/reminders`; (4) сброс кэша при смене профиля не удаляет `['reminders']`; (5) переключатель в шапке `apps/web/src/pages/Layout.tsx` при 360 px; (6) каскад CH-5 `profile` → `event`; (7) последняя миграция в `apps/api/drizzle`; (8) расход лимитов e2e и данные `parseMember2`, `accessOwner`; (9) предел детских профилей ≤ 20; (10) конфликты `isolation.ts`, `guest-column.test.ts`, `logging.test.ts`, локалей; (11) `applyLockLimits`, `restoreStatementTimeout` экспортируются из `apps/api/src/db/lock-limits.ts`, значения 5 с и 5,5 с. Результат по каждому пункту — в R-16; расхождение, меняющее решение, — стоп и вопрос человеку
- [x] T002 Подготовить окружение: `.env.local` указывает на `wishlist_008_event_reminders`, `wishlist_008_event_reminders_test`, порты 3010 и 5183 (ADR-006, C4); `pnpm install`, `pnpm db:up`, `pnpm db:migrate`; `pnpm lint && pnpm typecheck && pnpm test` — код 0 до первых изменений

---

## Phase 2: Foundational

**Purpose**: контракт, расчёт наступления, действия `authz`, таблица, фабрики

**⚠️ CRITICAL**: user stories не начинаются, пока фаза не завершена

- [x] T003 [P] Написать тест `packages/shared/src/reminders/schemas.test.ts` по `contracts/api.md`, «Типы», «Ошибки валидации», «Схемы `packages/shared`» (R-4, R-7, FR-012, FR-013, FR-029, N-SEC-03): `today` и `occurrenceDate` обязательны, `2027-02-29` → `invalid_format`, 1899-12-31 → `too_small`, 2101-01-01 → `too_big`, границы принимаются; `daysLeft` — целое 0…14; `wishlists` ≥ 1; `occurrenceDate` ответа 2101-01-05 допустима; лишние поля отбрасываются. Тест падает
- [x] T004 Создать `packages/shared/src/reminders/schemas.ts` и экспорт в `packages/shared/src/index.ts`: `remindersQuerySchema`, `reminderSchema`, `remindersResponseSchema`, `hideReminderInputSchema` и типы — строго по `contracts/api.md` (R-4, R-7, FR-012, FR-029, N-SEC-03, ADR-001). Кодов ошибок не добавлять. Тест T003 зелёный
- [x] T005 [P] Написать тест `apps/api/src/modules/events/occurrence.test.ts` (R-3, SC-002, FR-001, FR-003, FR-004, FR-008…FR-010): шесть строк таблицы R-3; для разового, ежегодного, перехода через границу года, 29 февраля в високосный и невисокосный год и даты в будущем году — каждый день от 15-го до наступления и день после; границы 15/14, 4/3, 0/−1; `occurrenceInYear('2000-02-29', 2027)` → `2027-02-28`. Тест падает
- [x] T006 Создать `apps/api/src/modules/events/occurrence.ts`: `occurrenceInYear`, `nextOccurrence`, `daysBetween`, `reminderFor` по R-3 (FR-001, FR-003, FR-004, FR-008…FR-010) — чистые функции, даты строками, `Date.UTC`, без чтения часов. Тест T005 зелёный
- [x] T007 [P] Дополнить тест `apps/api/src/authz/policy.test.ts` по `docs/permissions.md`, «События и напоминания» (R-6, FR-025, FR-032): `reminder.view` и `reminder.hide` — `true` для `member` и `admin`, `false` для гостя; `assertCan` гостя бросает `FORBIDDEN`. Тест падает
- [x] T008 Добавить `reminder.view` и `reminder.hide` в `Action` и `PERMISSIONS` `apps/api/src/authz/policy.ts` со значением `['member', 'admin']` (R-6, FR-025, FR-032, N-SEC-01). Тест T007 зелёный
- [x] T009 [P] Написать тест `apps/api/src/db/schema/hidden-reminder.test.ts` (прямые вставки Drizzle; `data-model.md`, I-1, I-2, FR-022, FR-024, D-20, D-26): повтор ключа отклонён; строки с другим `offset_days` или `occurrence_date` допустимы; `offset_days` 7 отклонён; событие или получатель другой семьи отклонены; удаление события, получателя, владельца события и семьи удаляет строку, чужие строки остаются; `hidden_at` заполняется сам. Тест падает
- [x] T010 Добавить `UNIQUE (id, family_id)` в `apps/api/src/db/schema/event.ts` и сгенерировать первую миграцию в `apps/api/drizzle` (`pnpm db:generate`; R-15). Проверить SQL: только `ADD CONSTRAINT … UNIQUE`
- [x] T011 Создать `apps/api/src/db/schema/hidden-reminder.ts`, экспорт в `apps/api/src/db/schema/index.ts` и вторую миграцию в `apps/api/drizzle`. Поля дословно по `data-model.md`: `event_id` `uuid` NOT NULL; `occurrence_date` `date` NOT NULL, строка `YYYY-MM-DD` в Drizzle, как `event.date`; `recipient_profile_id` `uuid` NOT NULL; `offset_days` `smallint` NOT NULL, `CHECK (offset_days IN (14, 3))`; `family_id` `uuid` NOT NULL (C5); `hidden_at` `timestamptz(3)` NOT NULL, `DEFAULT now()`. Ограничения: PK `(event_id, occurrence_date, recipient_profile_id, offset_days)`; FK `(event_id, family_id)` → `event (id, family_id)`, `CASCADE`; FK `(recipient_profile_id, family_id)` → `profile (id, family_id)`, `CASCADE`; FK `family_id` → `organization (id)`, `CASCADE`. Индекс `hidden_reminder_recipient_idx (family_id, recipient_profile_id, occurrence_date)`. Проверить: SQL только добавляет (N-BAK-03); `pnpm db:migrate` проходит на пустой БД и на БД с данными `main`; миграции `main` не пропущены (P-28). Тест T009 зелёный
- [x] T012 Дополнить `apps/api/src/test/factories.ts` и `apps/api/src/test/factories.test.ts`: `hideReminder(ctx, { event, recipient, occurrenceDate, offsetDays })` (R-2, D-26); фабрики события и вишлиста принимают детский профиль владельцем (R-13, D-13; если F8 этого не дала). `resetDb` новую таблицу очищает сам

**Checkpoint**: обе миграции применены; `pnpm lint && pnpm typecheck && pnpm test` — код 0

---

## Phase 3: User Story 1 - Напоминание перед событием (Priority: P1) 🎯 MVP

**Goal**: получатель видит счётчик в навигации и блок напоминаний на «Открытые мне» (RM-1)

**Independent Test**: вишлист с событием через 14 дней открыт второму участнику — у него счётчик 1, напоминание «через 14 дней», ссылка ведёт на вишлист; при 15 днях напоминания нет

US1 без US2 не выпускается: права и состав ответа проверяет US2.

### Tests for User Story 1

- [x] T013 [P] [US1] Написать тест `apps/api/src/modules/reminders/list.test.ts` для RM-1 (US1.1–US1.5; FR-001, FR-003, FR-004, FR-012, FR-013, FR-016, FR-032): 14, 4, 3 и 0 дней — напоминание с верным `daysLeft`; 15 дней и прошедшее разовое — `{ "reminders": [] }`; порядок по `occurrenceDate`, затем `eventId`; напоминание о вишлисте дальше первых 50 SH-1; пустой вишлист напоминает; `400` по таблице «Ошибки валидации»; без сессии — `401`. Тест падает
- [x] T014 [P] [US1] Написать тест `apps/api/src/modules/reminders/forbidden.test.ts` для RM-1 (C19: мок `assertCan` → `403` без обращения к репозиторию) и дополнить `apps/api/src/modules/public/guest-column.test.ts`: `GET /api/reminders` в перечне обязательных, запрос с `today` → `401` (FR-032, SC-004, R-12). Тесты падают
- [x] T015 [P] [US1] Дополнить `apps/api/src/logging.test.ts`: RM-1 отвечает `200`, вывод не содержит имён, названий события и вишлиста, email и cookie (R-10, N-PRV-03). Тест падает: роута нет
- [x] T016 [P] [US1] Написать тест `apps/web/src/api/reminders.test.tsx` (R-9, FR-011, FR-005): `today` — дата устройства в момент запроса (`vi.useFakeTimers({ toFake: ['Date'] })`), после смены даты и возврата фокуса уходит новая; два потребителя — один запрос; ключ `['reminders']`; `enabled: false` запроса не отправляет. Тест падает
- [x] T017 [P] [US1] Написать тест `apps/web/src/components/RemindersBlock.test.tsx` и дополнить `apps/web/src/pages/SharedListPage.test.tsx` заглушкой RM-1 (FR-012…FR-016, FR-018, N-UX-05): блок между `h1` и списком; название, дата, дни, имя владельца, ссылки `/shared/:wishlistId`, несколько вишлистов — несколько ссылок; разовое — полная дата, ежегодное — день и месяц без «ежегодно», 2027-02-28 → «28 февраля» (US3.2); `daysLeft` 0 — «сегодня»; имена и названия в `<bdi>`; пусто и загрузка — блока нет; ошибка RM-1 — `role="alert"`, список работает. Тесты падают
- [x] T018 [P] [US1] Дополнить `apps/web/src/pages/Layout.test.tsx`; добавить заглушку RM-1 в `apps/web/src/App.test.tsx` и `apps/web/src/pages/InvitationsPage.test.tsx` (FR-017, FR-035, SC-006, R-11, R-12): 2 напоминания — доступное имя ссылки «Открытые мне, 2 напоминания»; 0 и ошибка — имя прежнее, счётчика нет; без `me` запрос не уходит. Прежние утверждения не ослабляются (C11). Новые тесты падают
- [x] T019 [P] [US1] Написать тест `apps/web/src/i18n/reminders.test.ts` (FR-013, FR-034, SC-011, AC-16): `ru` — через 1 день, 3 дня, 14 дней и 1 напоминание, 2 напоминания, 5 напоминаний; `en` — in 1 day, in 3 days, in 14 days и 1 reminder, 2 reminders; все ключи `contracts/api.md`, «Ключи i18n», есть в обеих локалях. Тест падает

### Implementation for User Story 1

- [x] T020 [US1] Создать `apps/api/src/modules/reminders/repository.ts`: выборка основания первым аргументом `RecipientScope` по условиям R-6 (`wishlist_share` ⋈ `wishlist` ⋈ `profile` владельца ⋈ `event`, одна `family_id`, событие владельца вишлиста, владелец ≠ актор), порядок вишлистов — `created_at`, `wishlist_id` по убыванию; расчёт `reminderFor`, группировка по событию, сортировка (R-7). Без предела и страниц (RK-4)
- [x] T021 [US1] Создать `apps/api/src/modules/reminders/routes.ts` с RM-1 `GET /api/reminders` (`remindersQuerySchema`, `remindersResponseSchema`, `reminder.view`, `recipientOf`) и подключить в `apps/api/src/app.ts`. Тесты T013–T015 зелёные
- [x] T022 [P] [US1] Добавить ключи `reminders.*` таблицы `contracts/api.md` в `apps/web/src/i18n/locales/ru.json` и `apps/web/src/i18n/locales/en.json`, `_one`, `_few`, `_many`, `_other` в обеих (FR-034, SC-011). Тест T019 и `apps/web/src/i18n/index.test.ts` зелёные
- [x] T023 [US1] Создать `apps/web/src/api/reminders.ts` с `useReminders` и ключ в `apps/web/src/api/query-keys.ts` (R-9): `queryFn` берёт `localToday()` и хранит `{ today, reminders }`. Тест T016 зелёный
- [x] T024 [US1] Создать `apps/web/src/components/RemindersBlock.tsx`, подключить в `apps/web/src/pages/SharedListPage.tsx`, стили — `apps/web/src/styles.css` (`section`, `h2`, `formatEventDate`; R-11). Искать e2e-локаторы `/shared`, которые захватит блок (P-21). Тест T017 зелёный
- [x] T025 [US1] Добавить счётчик в `apps/web/src/pages/Layout.tsx` и класс визуально скрытого текста в `apps/web/src/styles.css` (R-11); `enabled` — при загруженном `me`. Тест T018 зелёный
- [x] T026 [US1] Создать `e2e/reminders.spec.ts` с комментарием «Расход лимитов» и сценарием US1 (R-14, FR-012, FR-017, SC-001): событие через 14 дней — счётчик на `/wishes` и `/shared`, напоминание, переход в вишлист за ≤ 2 действия; событие сегодня — «сегодня»; через 15 дней — нет. Прогнать также `e2e/access.spec.ts`: локаторы `nav.shared` и `rows.first()` работают (R-12)

**Checkpoint**: US1 работает; C1 — код 0

---

## Phase 4: User Story 2 - Напоминание только получателю (Priority: P1)

**Goal**: напоминание видит только получатель; ответ не раскрывает лишнего

**Independent Test**: до события 3 дня — напоминание есть только у получателя; владелец, участник и admin без доступа, пользователь другой семьи его не видят

US2 проверяет права на RM-1. Сценарии про скрытие чужого напоминания требуют RM-2 и выполняются в US5 до её реализации:

| Сценарий                      | Чтение (RM-1), US2 | Скрытие (RM-2), US5 |
| ----------------------------- | ------------------ | ------------------- |
| US2.4 — пользователь семьи Б  | T028               | T043                |
| US2.5 — владелец и участник В | T027               | T042                |

До US5 роута скрытия нет: скрыть чужое напоминание нельзя.

### Tests for User Story 2

- [x] T027 [P] [US2] Написать тест `apps/api/src/modules/reminders/access.test.ts` (US2.1–US2.3, US2.5 в части чтения; FR-002, FR-025, FR-026, SC-004, D-27): вишлист без события, личный, открытый только по ссылке — напоминания нет ни у кого; вишлист открыт Б — напоминание у Б, нет у владельца, участника В и admin; после открытия admin — есть и у admin; вишлист открыт и Б, и по ссылке — напоминание только у Б
- [x] T028 [P] [US2] Написать тест `apps/api/src/modules/reminders/isolation.test.ts` — изоляция семей RM-1 (S-4, AC-14, US2.4 в части чтения, SC-004, N-SEC-02): в обеих семьях близкие события и открытые вишлисты; ответ каждого получателя содержит только данные своей семьи, БД без изменений (`dbSnapshot`). `route-coverage.test.ts` отсутствие этого теста не заметит
- [x] T029 [P] [US2] Написать тест `apps/api/src/modules/reminders/privacy.test.ts` (US2.6; FR-029, FR-030, SC-007, AC-15): набор ключей ответа равен типу `Reminder`; нет других получателей, признака ссылки, других событий владельца, неоткрытых вишлистов, полей брони. В файле — пометка: F6 повторяет с забронированным желанием
- [x] T030 [P] [US2] Написать тест `apps/api/src/modules/reminders/child-profile.test.ts` (US2.7, AC-13, FR-026, FR-031, SC-004, R-6): вишлист ребёнка «Маша» открыт В — имя «Маша», имени управляющего в ответе нет; у управляющего Б напоминания нет; CH-4 на получателя В — его напоминание исчезает; RM-1 с `X-Profile-Id` совпадает с ответом без заголовка
- [x] T031 [P] [US2] Дополнить `apps/web/src/App.test.tsx` и `apps/web/src/pages/GuestWishlistPage.test.tsx` (S-4, N-SEC-02, US2.8, FR-032): после выхода и входа другого пользователя в той же вкладке прежних напоминаний и счётчика нет; ответ RM-1, начатый до выхода, их не возвращает; `401` RM-1 ведёт на `/login`; `/s` запроса RM-1 не отправляет

### Подтверждение падения (P-8, P-10)

- [x] T032 [US2] По запросу `test-engineer` временно сломать `apps/api/src/modules/reminders/repository.ts` и `apps/api/src/modules/reminders/routes.ts`: без условия «владелец ≠ актор» и без `wishlist_share` (T027); без `family_id` (T028) — если падение даёт только снятие нескольких условий, назвать их; лишнее поле в схеме и ответе (T029); имя управляющего вместо владельца, чтение `X-Profile-Id` (T030). Каждый тест падает; откат, `git diff` пуст
- [x] T033 [US2] По запросу `test-engineer` временно сломать `apps/web`: не удалять `['reminders']` в `apps/web/src/auth/session-cache.ts`, вызвать `useReminders` на `apps/web/src/pages/GuestWishlistPage.tsx`. Тесты T031 падают; откат, `git diff` пуст

### Интеграция и гейт

- [x] T034 [US2] Дополнить `e2e/reminders.spec.ts` сценарием US2: у `accessOwner` и участника без доступа напоминания о событии нет; у `parseMember2` есть
- [x] T035 [US2] Ревью `security-reviewer` после US1 и US2 (гейт 3, P-3): `apps/api/src/authz/policy.ts`, `apps/api/src/modules/reminders`, миграции, `apps/web/src/api/reminders.ts`; дифф против `origin/main` (P-9). Находки critical и high закрыты до фазы 5

**Checkpoint**: MVP — US1 и US2; C1 — код 0

---

## Phase 5: User Story 3 - Ежегодные события и календарь получателя (Priority: P2)

**Goal**: ежегодное событие напоминает каждый год; дни — по календарю устройства

**Independent Test**: события 1990-01-05, 2000-02-29, 2028-06-01 и 1990-06-15 дают напоминания за 14 дней до ожидаемых наступлений и только тогда

- [x] T036 [US3] Написать тест `apps/api/src/modules/reminders/calendar.test.ts` на RM-1 (US3.1–US3.6; FR-008…FR-011, SC-002, AC-11, AC-12, AC-17, AC-18): граница года и следующий год; 2027-02-14 → `2027-02-28`, 2028-02-15 → `2028-02-29`; дата в будущем году до неё не напоминает; `today` 2027-03-01 и 2027-02-28 в один момент дают разные ответы; день после ежегодного наступления — нет; `today` далеко от часов сервера принимается (R-4)
- [x] T037 [US3] Дополнить `e2e/reminders.spec.ts` сценарием US3 (FR-011, FR-014): `page.clock.setFixedTime` — 2027-02-14 → «28 февраля», «через 14 дней»; второй контекст с датой на день раньше — напоминания нет. `page.clock` в проекте первый: если вход или запросы не работают со сдвинутой датой — вернуть вопрос оркестратору, а не ослаблять сценарий
- [x] T038 [US3] По запросу `test-engineer` временно сломать `apps/api/src/modules/events/occurrence.ts` (29 февраля → 1 марта; без перехода года; без нижней границы `date`) и `apps/api/src/modules/reminders/routes.ts` (дата сервера вместо `today`). Тест T036 падает; откат, `git diff` пуст

**Checkpoint**: US3 проверена; C1 — код 0

---

## Phase 6: User Story 4 - Актуальность напоминания (Priority: P2)

**Goal**: напоминание следует за доступом, привязкой и датой события

**Independent Test**: вишлист открыт за 10 дней — получатель сразу видит «через 10 дней»; доступ отозван — на следующем запросе напоминания нет

- [x] T039 [US4] Написать тест `apps/api/src/modules/reminders/freshness.test.ts` через роуты продукта (US4.1–US4.5; FR-005…FR-007, FR-018, SC-003, N-SEC-06, AC-6…AC-8): L-12 за 10 дней; привязка к событию через 2 дня; отзыв L-13, удаление вишлиста L-5, отвязка L-4, удаление события EV-5 — каждый убирает напоминание в той же сессии; EV-4 на +30 дней и смена «ежегодное»; новые названия события, вишлиста и имя владельца
- [x] T040 [US4] Дополнить `e2e/reminders.spec.ts` сценарием US4 (FR-005, FR-006): открытие вишлиста за 10 дней → «через 10 дней» после обновления; отзыв доступа → блока и счётчика нет
- [x] T041 [US4] По запросу `test-engineer` временно сломать `apps/api/src/modules/reminders/repository.ts` (ответ из кэша в памяти процесса). Тест T039 падает; откат, `git diff` пуст

**Checkpoint**: US4 проверена; C1 — код 0

---

## Phase 7: User Story 5 - Скрытие напоминания (Priority: P2)

**Goal**: получатель скрывает напоминание текущего срока на всех своих устройствах (RM-2)

**Independent Test**: первый получатель скрыл напоминание за 14 дней — его нет в двух браузерах, у второго осталось; за 3 дня первый видит новое

### Tests for User Story 5

- [x] T042 [P] [US5] Написать тест `apps/api/src/modules/reminders/hide.test.ts` (US5.1–US5.4, US5.6, US2.5; FR-003, FR-019, FR-020, FR-022, FR-024, FR-025, FR-027, FR-033, SC-005; `docs/permissions.md`, «Скрыть своё напоминание», N-SEC-01): `204`, напоминания нет в RM-1 из двух сессий; повтор и два одновременных — `204`, одна строка; срок 3 показан после скрытия 14; `today` показанного списка скрывает его срок после полуночи; перенос даты и следующее ежегодное наступление показывают новое; доступ отозван и открыт снова — остаётся скрытым; событие перенесено и возвращено на прежнюю дату — скрытое остаётся скрытым; изменено только название события — скрытое не возвращается; admin с открытым ему вишлистом — `204`; вишлист остаётся в SH-1; удаление события и получателя удаляет строку. Одинаковый `404`: владелец, управляющий владельца-ребёнка (F8), участник В, admin без доступа, несуществующее, неверный `:eventId`, `today` вне срока, чужая `occurrenceDate` после EV-4. `400` по таблице; чужой `Origin` — `403`, БД без изменений. Тест падает
- [x] T043 [P] [US5] Написать тест `apps/api/src/modules/reminders/hide-isolation.test.ts` (US2.4, FR-027, AC-14, N-SEC-02): `expectIsolated` для RM-2 с актором другой семьи; у получателя напоминание осталось, и сам он скрывает его с `204`. Без этой проверки тест прошёл бы до реализации: отсутствующий роут тоже отвечает `404`. Тест падает
- [x] T044 [P] [US5] Написать тест `apps/api/src/modules/reminders/hide-limit.test.ts` (S-1, R-8, FR-033, FR-036, N-SEC-07): 60 запросов — не `429`; 61-й — `429 RATE_LIMITED` с `Retry-After`, строки нет; у другого пользователя `204`; порядок `403 ORIGIN_NOT_ALLOWED` → `400` → `429` → `401` → `403 FORBIDDEN` → `404`; `400` лимит не расходует; RM-1 не ограничен. Тест падает
- [x] T045 [P] [US5] Написать тест `apps/api/src/modules/reminders/hide-race.test.ts` (S-2, R-5, FR-024, P-23; `tx-gate.ts`, `lock-wait.ts`, `settings-probe.ts`): RM-2 одновременно с EV-5, E-12 получателя и E-12 владельца — `204` с каскадом или `404`, не ошибка FK; блокируется профиль получателя, а не владельца; удаление события удерживается дольше 5 с — `500`, строки нет; внутри транзакции `lock_timeout` 5 с, `statement_timeout` после блокировки — значение соединения; EV-4 RM-2 не задерживает. Тест падает
- [x] T046 [P] [US5] Написать тест `apps/api/src/modules/reminders/hide-privacy.test.ts` (S-4, US5.1, US5.5; FR-023, FR-028, SC-005, SC-007, AC-9): скрытие Б не меняет ответ RM-1 у В о том же событии; ответы владельца EV-1, EV-3, L-3, L-11 до и после RM-2 одинаковы. Тест падает
- [x] T047 [P] [US5] Дополнить для RM-2 `apps/api/src/modules/reminders/forbidden.test.ts` (C19), `apps/api/src/modules/public/guest-column.test.ts` (кандидат тела, `401`; FR-032) и `apps/api/src/logging.test.ts` (R-10). Тесты падают
- [x] T048 [P] [US5] Дополнить `apps/web/src/api/reminders.test.tsx` (R-5, R-9, FR-019): RM-2 отправляет `today` полученного списка, а не текущую дату; `204` — строка удалена из кэша, RM-1 запрошен снова; ответ RM-1, начатый до скрытия, строку не возвращает; `404` — только обновление. Тест падает
- [x] T049 [P] [US5] Дополнить `apps/web/src/components/RemindersBlock.test.tsx` (US5.1; FR-019, FR-035, FR-036, R-11): «Скрыть» — одно нажатие без диалога; доступное имя «Скрыть: {название}»; повторное нажатие до ответа второго запроса не отправляет; фокус — на `h2`, после последнего — на `h1`; `404` — без сообщения; `429` и `500` — `role="alert"`, напоминание остаётся. Тест падает

### Implementation for User Story 5

- [x] T050 [US5] Дополнить `apps/api/src/modules/reminders/repository.ts` скрытием (R-5): транзакция — `applyLockLimits` (`apps/api/src/db/lock-limits.ts`), выборка с основанием `FOR KEY SHARE OF` событие и профиль получателя, `restoreStatementTimeout`; `reminderFor(event, today)`, сверка `occurrenceDate`; вставка `ON CONFLICT DO NOTHING`. Основание — функция `selectGrounds` с `JOIN`, одна для RM-1 и RM-2: второй копии условий R-6 нет
- [x] T051 [US5] Исключить скрытые напоминания из RM-1 в `apps/api/src/modules/reminders/repository.ts`: второй запрос по `hidden_reminder_recipient_idx` с наступлением `today…today + 14` (R-7)
- [x] T052 [US5] Добавить RM-2 `POST /api/reminders/:eventId/hide` в `apps/api/src/modules/reminders/routes.ts`: `reminder.hide`, `limitReminderHideByUser(60, '1 minute')` с хранилищем 100 000 записей (`apps/api/src/plugins/rate-limit.ts`, R-8, FR-036); запись в `ISOLATION_COVERED_ROUTES` `apps/api/src/test/isolation.ts` с файлом T043. Тесты T042–T047 и `route-coverage.test.ts` зелёные
- [x] T053 [US5] Добавить `useHideReminder` в `apps/web/src/api/reminders.ts` (R-9). Тест T048 зелёный
- [x] T054 [US5] Добавить «Скрыть», управление фокусом и ошибку в `apps/web/src/components/RemindersBlock.tsx`, `apps/web/src/pages/SharedListPage.tsx` (фокус на `h1`) и `apps/web/src/styles.css`. Тест T049 зелёный
- [x] T055 [US5] Дополнить `e2e/reminders.spec.ts` сценарием US5 (FR-019, FR-020, SC-005): скрытие за 14 дней — нет в двух контекстах `parseMember2`, вишлист в списке; `page.clock` за 3 дня — напоминание снова есть. Не больше 5 × RM-2 на файл

**Checkpoint**: US5 работает; US2.4 и US2.5 закрыты полностью; C1 — код 0

---

## Phase 8: User Story 6 - Несколько вишлистов одного события (Priority: P2)

**Goal**: одно напоминание на событие со ссылками на все открытые вишлисты

**Independent Test**: три вишлиста события, два открыты — одно напоминание, счётчик 1, две ссылки; третий не назван

US6.3 и US6.4 требуют RM-2, поэтому фаза идёт после US5.

- [x] T056 [US6] Написать тест `apps/api/src/modules/reminders/multiple-wishlists.test.ts` (US6.1–US6.4; FR-015, FR-021, FR-029, SC-006, AC-10): два из трёх открыты — один элемент, два вишлиста, открытые последними первыми, третьего нет; отзыв одного оставляет второй; скрыто за 14 дней и открыт третий — нет, за 3 дня — три вишлиста; скрыто за 3 дня и открыт третий — нет, в SH-1 он есть
- [x] T057 [US6] Дополнить `e2e/reminders.spec.ts` сценарием US6 (FR-015, SC-006): два вишлиста — одно напоминание, две ссылки, счётчик 1; название третьего не показано
- [x] T058 [US6] По запросу `test-engineer` временно сломать `apps/api/src/modules/reminders/repository.ts` (без группировки по событию; скрытие сравнивается со временем открытия вишлиста). Тест T056 падает; откат, `git diff` пуст

**Checkpoint**: все user stories работают; C1 — код 0

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: нефункциональные требования, гейты, документы

- [x] T059 Добавить проверку доступности в `e2e/reminders.spec.ts` (SC-010, FR-035, N-UX-02): `/shared` с напоминаниями — 0 нарушений WCAG 2.1 AA; «Скрыть» и ссылки доступны с клавиатуры
- [x] T060 Добавить проверку 360 px в `e2e/reminders.spec.ts` для `ru` и `en` (SC-009, N-UX-01, P-18): названия из 200 символов, счётчик и переключатель профиля F8 — без горизонтальной прокрутки; «Скрыть» не уже содержимого, в одну строку, не пересекает текст
- [x] T061 [P] Дополнить `apps/api/src/performance.test.ts` замером RM-1 и RM-2 (SC-008, N-PERF-01, R-7): не меньше двух семей по 30 профилей, у получателей по 120 открытых вишлистов с близкими событиями, 50 одновременных запросов 50 разных пользователей; p95 RM-1 ≤ 300 мс, RM-2 ≤ 500 мс. RM-2 — не больше 60 запросов в минуту на пользователя вместе с прогревом, каждый ответ — `204`: иначе измеряется `429` (R-8)
- [x] T062 Запустить `RUN_PERF=1 pnpm vitest run --project api performance` (`apps/api/src/performance.test.ts`; SC-008, N-PERF-01), числа — в отчёт. Порог превышен — вопрос оркестратору: сужение `event.date ≤ today + 14` (R-7)
- [x] T063 Получить код 0 от `pnpm lint && pnpm typecheck && pnpm test` (C1)
- [x] T064 Проверить, что порты 3010 и 5183 свободны (P-19); получить код 0 от `pnpm format:check && pnpm build && pnpm e2e` (C1a). Фактический расход лимитов сверить с R-14
- [x] T065 [P] Обновить `docs/domain-model.md`: сущность Reminder вычисляется, хранится только скрытие `hidden_reminder` (R-1, R-2); статусы F15 в `docs/plan.md` и `docs/README.md`
- [x] T066 [P] Обновить `CLAUDE.md`: модуль `reminders`, `occurrence.ts`, `apps/web/src/api/reminders.ts`, `RemindersBlock`, `packages/shared/src/reminders`, фабрика `hideReminder`; раздел «Тесты» — близкие события создаёт только `e2e/reminders.spec.ts`, расход RM-2; «Состояние» — таблица и миграции
- [x] T067 Организовать ручной проход `specs/008-event-reminders/quickstart.md` владельцем, шаги 1–19, до финального ревью (P-14); находки закрыты. Выполнен 2026-12-24 агентом-оркестратором по решению человека (P-36), после T068–T070: отступление от P-14
- [x] T068 Финальное ревью `security-reviewer` всего диффа против `origin/main` (гейт 3): RM-1, RM-2, лимит, блокировки, `apps/api/src/modules/reminders`, миграции; critical и high закрыты
- [x] T069 Ревью `reviewer` всего диффа против `origin/main` (гейт 3): соответствие спеке, контракту и `CLAUDE.md`; находки закрыты
- [x] T070 Выполнить `/verify-spec` по `specs/008-event-reminders/spec.md` (гейт 2): каждый FR и SC подтверждён тестом
- [x] T071 Повторить C1 и C1a после правок ревью, если код менялся после T063 и T064
- [x] T072 Записать F15 в `docs/process-log.md`; сменить Status на `Implemented` в `specs/008-event-reminders/spec.md`; передать F6 проверку AC-15 с бронью
- [x] T073 Подготовить PR по `.claude/skills/release/SKILL.md`: `git fetch origin main` непосредственно перед push (P-29); в описании — RK-1…RK-6 (P-5). Push и PR — только с согласия человека; merge — после зелёного CI
- [x] T074 Написать тесты web на повторный RM-1 (P-1, R-9): после CH-3, CH-4, CH-5, E-12 другого участника и `404` SH-2 запрос уходит, счётчик и имя владельца обновлены; после удаления себя (E-12) запроса нет. Тесты падают
- [x] T075 Добавить инвалидацию `remindersQueryKey` (P-1, R-9): `useDeleteChildProfile`, `useRenameChildProfile`, `useChangeChildManager` в `apps/web/src/api/children.ts`; `useRemoveMember`, кроме удаления себя, в `apps/web/src/api/family.ts`; эффект `404` в `apps/web/src/pages/SharedWishlistPage.tsx`. Тесты T074 зелёные; T073 — после T075

---

## Dependencies & Execution Order

| Фаза            | Зависит от | Примечание                                                                   |
| --------------- | ---------- | ---------------------------------------------------------------------------- |
| 1. Setup        | Merge F8   | T001 блокирует всё                                                           |
| 2. Foundational | 1          | T003 → T004; T005 → T006; T007 → T008; T009 → T010 → T011 → T012             |
| 3. US1 (P1)     | 2          | T020 → T021; T022, T023 → T024, T025 → T026                                  |
| 4. US2 (P1)     | 3          | Тесты → T032, T033 → T034 → T035                                             |
| 5. US3 (P2)     | 4          | T036 → T038                                                                  |
| 6. US4 (P2)     | 4          | T039 → T041; от US3 не зависит                                               |
| 7. US5 (P2)     | 4          | T050 → T051 → T052; T053 → T054; T055 — после T052, T054                     |
| 8. US6 (P2)     | 7          | US6.3, US6.4 требуют RM-2                                                    |
| 9. Polish       | 5–8        | T061 → T062; T063, T064 → T067 → T068, T069 → T070…T072 → T074 → T075 → T073 |

- e2e-задачи T026, T034, T037, T040, T055, T057, T059, T060 меняют один файл: только последовательно.
- US3, US4, US5 независимы по поведению, но делят БД тестов и `repository.ts`: в одном worktree — волнами, один агент на зону (P-7).

## Parallel Examples

| Группа          | Задачи                                                  | Условие                                           |
| --------------- | ------------------------------------------------------- | ------------------------------------------------- |
| Основа, тесты   | T003 (`architect`) и T005, T007, T009 (`test-engineer`) | Разные файлы                                      |
| US1, тесты      | T013–T019                                               | Разные файлы; тесты API запускает один агент      |
| US1, реализация | T020–T021 (`backend-dev`) и T022–T025 (`frontend-dev`)  | Контракт T004 готов                               |
| US2, тесты      | T027–T031                                               | Разные файлы                                      |
| US5, тесты      | T042–T049                                               | Разные файлы                                      |
| US5, реализация | T050–T052 (`backend-dev`) и T053–T054 (`frontend-dev`)  | После тестов                                      |
| Polish          | T061, T065, T066                                        | T065 и T066 выполняет один `architect` по очереди |

## Implementation Strategy

### MVP

1. Фазы 1 и 2.
2. US1 и US2 вместе: 35 задач, T001–T035. Напоминания видны только получателю; скрытия ещё нет.
3. Стоп: C1, ревью `security-reviewer`, демонстрация владельцу.

### Далее

1. US3 и US4 — проверка готового расчёта и актуальности.
2. US5, затем US6.
3. Polish. PR один на фичу; MVP отдельно не выпускается без решения человека.

## Покрытие требований

| Требование | Задачи                             |
| ---------- | ---------------------------------- |
| FR-001     | T005, T006, T013                   |
| FR-002     | T027                               |
| FR-003     | T005, T006, T013, T042             |
| FR-004     | T005, T006, T013                   |
| FR-005     | T016, T039, T040                   |
| FR-006     | T039, T040                         |
| FR-007     | T039                               |
| FR-008     | T005, T006, T036                   |
| FR-009     | T005, T006, T036                   |
| FR-010     | T005, T006, T036                   |
| FR-011     | T016, T036, T037                   |
| FR-012     | T003, T004, T013, T017, T026       |
| FR-013     | T003, T013, T017, T019             |
| FR-014     | T017, T037                         |
| FR-015     | T017, T056, T057                   |
| FR-016     | T013, T017                         |
| FR-017     | T018, T026                         |
| FR-018     | T017, T039                         |
| FR-019     | T042, T048, T049, T055             |
| FR-020     | T042, T055                         |
| FR-021     | T056                               |
| FR-022     | T009, T042                         |
| FR-023     | T046                               |
| FR-024     | T009, T042, T045                   |
| FR-025     | T007, T008, T027, T042             |
| FR-026     | T027, T030                         |
| FR-027     | T042, T043                         |
| FR-028     | T046                               |
| FR-029     | T003, T004, T029, T056             |
| FR-030     | T029; с бронью — F6 (AC-15)        |
| FR-031     | T030                               |
| FR-032     | T007, T008, T013, T014, T031, T047 |
| FR-033     | T042, T044                         |
| FR-034     | T019, T022                         |
| FR-035     | T018, T049, T059                   |
| FR-036     | T044, T049, T052                   |
| SC-001     | T026                               |
| SC-002     | T005, T036                         |
| SC-003     | T039                               |
| SC-004     | T014, T027, T028, T030             |
| SC-005     | T042, T046, T055                   |
| SC-006     | T018, T056, T057                   |
| SC-007     | T029, T046; данные о бронях — F6   |
| SC-008     | T061, T062                         |
| SC-009     | T060                               |
| SC-010     | T059                               |
| SC-011     | T019, T022; `i18n/index.test.ts`   |

| Находка ревью или ограничение | Задачи                |
| ----------------------------- | --------------------- |
| S-1, лимит RM-2               | T044, T049, T052      |
| S-2, предел ожидания          | T001 (11), T045, T050 |
| S-3, объём ответа             | T001 (9), T061, T062  |
| S-4, приватность              | T028, T031, T046      |
| P-1, устаревший счётчик       | T074, T075            |
| RK-1…RK-6                     | T073 (описание PR)    |
