---
description: 'Task list for F14 · Лента обновлений'
---

# Tasks: F14 · Лента обновлений

**Input**: Design documents from `/specs/009-updates-feed/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/api.md, quickstart.md

**Tests**: обязательны. Конституция, принцип III: тест пишется первым и сначала падает.

**Organization**: задачи сгруппированы по user stories спеки. Обозначения: `FD-n` — роуты из `contracts/api.md`; `R-n` — решения из `research.md`; `S-n`, `N-n` — находки ревью плана; `I-n` — инварианты из `data-model.md`; `RK-n` — принятые ограничения; `AC-n` — acceptance criteria брифа; `USn.m` — сценарий m истории n.

## Format: `[ID] [P?] [Story] Description · агент`

- **[P]**: можно выполнять параллельно (другие файлы, нет зависимости от незавершённых задач)
- **[Story]**: user story спеки (US1…US6)
- В конце строки — исполнитель (конституция VII). Задача с шагами разных зон (T001, T098) называет исполнителя у каждого шага; следующий шаг начинается после отчёта о предыдущем
- Выполненная задача отмечается `[x]` в нижнем регистре (C23)

## Правила выполнения

- ⚠️ Реализация начинается после T001–T003: merge F8 и F15, сверка R-19, базовый прогон (✅ Q-94).
- Перед завершением каждой фазы: `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1).
- Тест раньше реализации: ошибка `tsc` или импорта от ещё не созданного модуля считается падением. Заглушки ради hook `check.mjs` НЕ создаются (P-26).
- «Тест падает» в задаче нет — реализация уже есть: падение подтверждает временная поломка T052, T053, T078, T091. Поломку делает и откатывает владелец зоны (P-8, P-10).
- e2e, a11y, 360 px и производительность пишутся после реализации и падения до неё не требуют (P-7).
- Сценарий e2e МОЖЕТ не подтверждаться поломкой, если то же поведение подтверждено поломкой в тесте API или web: отчёт называет этот тест. Видимое только в e2e (T092, T093) подтверждается поломкой (конституция III, P-33).
- Порядок обработчика: `requireActor` → `assertCan` → область → поиск (C12, C19). Каждый запрос к БД фильтруется по `family_id`; исключение одно — `purgeExpiredFeed` (ADR-010).
- В ответах и журнале нет данных о бронях, email, токенов и cookie (C13, C14).
- `packages/shared` меняет только `architect`; расхождение с `contracts/api.md` — стоп и вопрос человеку (C3).
- Тесты API в worktree запускает один агент; БД — только своего worktree (C4). [P] у тестов API разрешает писать файлы параллельно, но не запускать.
- Проект `api` МОЖЕТ идти через `pnpm test:api:sharded`; для C1 — вместе с `pnpm vitest run --project web --project shared --project scripts` (P-39). Падение тестов блокировок и замеров под нагрузкой повторяется на тихой машине (P-35).
- Тесты US1–US3 отбирают записи по `type` или открывают доступ с `createdAt` 100 дней назад: в US4 в ленте и счётчике появятся открытия, и тест не должен от этого упасть.
- Все e2e F14 — в `e2e/feed.spec.ts`, `test.describe.serial`, проект Playwright `feed` после `children` (R-17); владелец `accessOwner`, получатель — admin общей семьи; удаление данных — в `finally`. Расход: 0 × E-1, E-10, B-1, G-1, L-14, W-6; у `accessOwner` — W-4 ≤ 9, W-5 ≤ 14, L-7 ≤ 10, L-8 ≤ 2, L-12 ≤ 8, L-13 ≤ 1, FD-1 ≤ 2, FD-3 ≤ 2; у admin — FD-1 ≤ 24, FD-3 ≤ 24. Расход по сценариям — R-17 (P-12, P-22).
- Перед каждым запуском e2e порты 3030 и 5203 свободны (P-19).

## Исполнители

| Агент                        | Задачи                                                                                                                                                                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| оркестратор (главная сессия) | T001 (rebase), T003, T098 (сверка, rebase), T099–T101, T104–T106, T108                                                                                                                                                                         |
| `architect`                  | T001 (конфликты `docs/`), T002, T004, T005, T096, T097, T107                                                                                                                                                                                   |
| `test-engineer`              | T006, T008, T010, T012, T015, T016, T018, T020–T030, T042–T050, T054, T055-1, T055-3, T055-5, T056–T062, T067–T070, T073–T076, T079–T085, T089, T092–T095, T103-1, T103-3, T103-5, T103-7, T103-9, T103-11, T103-12, T103-14, T103-16, T103-18 |
| `backend-dev`                | T007, T009, T011, T013, T014, T017, T019, T031–T036, T051, T052, T055-4, T055-6, T063, T064, T071, T078, T086–T088, T091, T098 (миграции), T103-2, T103-4, T103-6, T103-8, T103-10, T103-15, T103-19                                           |
| `frontend-dev`               | T037–T041, T053, T055-2, T065, T066, T072, T077, T090                                                                                                                                                                                          |
| `security-reviewer`          | T055, T102, T103-13, T103-17                                                                                                                                                                                                                   |
| `reviewer`                   | T103                                                                                                                                                                                                                                           |

---

## Phase 1: Setup

**Purpose**: ветка поверх F8 и F15, проверенные стыки, зелёная база

- [x] T001 Перенести ветку на `main` после merge F8 (`007-child-profiles`) и F15 (`008-event-reminders`): · оркестратор, `architect`
  - Оркестратор: дождаться обоих merge; `git fetch origin`, rebase `009-updates-feed` на `origin/main`. При конфликте rebase остановлен, файлы переданы `architect`
  - `architect`: разрешить конфликты в `docs/`: `docs/adr.md`, `docs/nfr.md`, `docs/domain-model.md`, `docs/permissions.md`, `docs/plan.md`, `docs/README.md`, `docs/constitution.md` — версия 2.0.1; обновить копию `.specify/memory/constitution.md` через `cp` (C17). Вернуть оркестратору список решений
  - Оркестратор: продолжить rebase. Конфликт вне `docs/`, `specs/` и копии конституции — стоп: кода F14 в ветке ещё нет, его не должно быть
- [x] T002 Сверить с кодом `main` пункты 1–13, 16 и 17 таблицы R-19 `specs/009-updates-feed/research.md`; пункты 14 и 15 — T106. Для CH-4, CH-5 и L-12 заново пройти порядок блокировок R-3, включая строки ленты. Итог по каждому пункту — в `research.md`; расхождение с R-3, R-13 или контрактом останавливает работу до правки плана, изменение поведения спеки — вопрос человеку · `architect`
- [x] T003 Подготовить окружение: `.env.local` указывает на `wishlist_009_updates_feed`, `wishlist_009_updates_feed_test`, порты 3030 и 5203 (ADR-006, C4); `pnpm install`, `pnpm db:migrate`; `pnpm db:up` — только если `docker compose ps` не показывает запущенный контейнер (P-38). Базовый прогон `pnpm lint && pnpm typecheck && pnpm test` — код 0 до первых изменений · оркестратор

**Checkpoint**: пункты R-19 закрыты, базовый прогон зелёный. До этого ни одна задача реализации не начинается

---

## Phase 2: Foundational

**Purpose**: контракт, правила объединения, `authz`, таблицы, время записи и пределы ожидания

**⚠️ CRITICAL**: user stories не начинаются, пока фаза не завершена

- [x] T004 [P] Написать тест `packages/shared/src/feed/schemas.test.ts` по `contracts/api.md`, «Типы», «Ошибки валидации», «Схемы `packages/shared`» (FR-003, FR-006, FR-017, FR-018, N-SEC-03): `cursor` длиннее 128 — `too_big`; `asOf` отсутствует — `invalid_type`, `2027-02-14` — `invalid_format`, годы 0001 и 9999 принимаются; `wishlists` ≥ 1; `wishTitles` 1…3; `changedFields` ≥ 1; `count` — целое ≥ 0; лишние поля каждого вида записи отбрасываются; `WISH_FIELDS` — семь полей в порядке `WishField`. Тест падает · `architect`
- [x] T005 Создать `packages/shared/src/feed/schemas.ts` и экспорт в `packages/shared/src/index.ts`: `WISH_FIELDS`, `FEED_PAGE_SIZE` = 50, `feedQuerySchema`, `feedEntrySchema`, `feedResponseSchema`, `feedCountResponseSchema`, `feedViewedInputSchema` и типы — строго по `contracts/api.md` (ADR-001, C3). Кодов ошибок не добавлять. Тест T004 зелёный · `architect`
- [x] T006 [P] Написать тест `apps/api/src/modules/feed/merge.test.ts` (R-4, FR-031…FR-039, SC-007): каждая строка таблицы R-4; ровно 24 часа — объединяется, на 1 мс больше — нет; начало окна — `min(created_at)` оставшихся строк; поля объединяются; `entry_id` у получателей разные; «добавлено» моложе 24 часов — правка пропускается, исчезновение удаляет строку; строки «добавлено» нет — обычная запись; два получателя с разными доступами дают разные записи. Время — аргумент. Тест падает · `test-engineer`
- [x] T007 Создать `apps/api/src/modules/feed/merge.ts`: чистые функции по R-4, вход — доступы, строки получателей и время, выход — строки для записи (FR-031…FR-039). Без БД и часов. Тест T006 зелёный · `backend-dev`
- [x] T008 [P] Дополнить тест `apps/api/src/authz/policy.test.ts` по `docs/permissions.md`, «Вишлисты» (R-13, FR-014, FR-015, N-SEC-01): `feed.view` — `true` для `member` и `admin`, `false` для гостя; `assertCan` гостя бросает `FORBIDDEN`. Тест падает · `test-engineer`
- [x] T009 Добавить `feed.view` в `apps/api/src/authz/policy.ts` со значением `['member', 'admin']` (R-13, C12). Тест T008 зелёный · `backend-dev`
- [x] T010 [P] Дополнить тест `apps/api/src/authz/selected-profile.test.ts` (S-5, S-8, R-3, P-24): `lockOwnerProfile` блокирует профиль владельца с заданной силой и сверяет `managed_by_profile_id`; свой профиль — `NULL` с обеих сторон; управляющий сменился или профиль удалён — `404`; сила `key share` (L-13, ✅ Q-101) не ждёт держателя `FOR SHARE` и `FOR NO KEY UPDATE`, ждёт незавершённое удаление профиля, после него — `404`; `poolScope` передаёт `managerProfileId`. Прежние тесты `lockSelectedProfile` не меняются (C11). Тест падает · `test-engineer`
- [x] T011 Добавить `lockOwnerProfile(tx, scope, strength)` с силой `share`, `no key update` или `key share` в `apps/api/src/authz/selected-profile.ts` и `managerProfileId` в `WishScope` и `poolScope` в `apps/api/src/authz/policy.ts` (R-3, S-5, C12). Тест T010 зелёный · `backend-dev`
- [x] T012 [P] Написать тест `apps/api/src/db/schema/feed.test.ts` прямыми вставками (I-1…I-3, I-6, S-1, D-01, D-28, D-29): каждый `CHECK` и FK из `data-model.md` отклоняет нарушение, в том числе строку без названия и без состава; строка другой семьи отклонена; удаление `wishlist_share` удаляет строки получателя; удаление `wishlist_item` удаляет незафиксированную строку и сохраняет зафиксированную; удаление профиля удаляет `feed_mark`; удаление `organization` прямым SQL (FR-013) — строк `feed_entry` и `feed_mark` семьи нет, строки другой семьи целы; в удаляемой семье есть детский профиль с управляющим (FK без каскада) и записи о его вишлисте. Тест падает · `test-engineer`
- [x] T013 Добавить `UNIQUE (id, family_id)` в `apps/api/src/db/schema/wish.ts` и `UNIQUE (wishlist_id, recipient_profile_id, family_id)` в `apps/api/src/db/schema/wishlist-access.ts`; сгенерировать первую миграцию в `apps/api/drizzle` через `pnpm db:generate` (R-18). Номер — следующий после `origin/main`, сейчас `0010_lively_hemingway` (P-17). SQL содержит только `ADD CONSTRAINT … UNIQUE` · `backend-dev`
- [x] T014 Создать `apps/api/src/db/schema/feed.ts`, экспорт в `apps/api/src/db/schema/index.ts` и вторую миграцию в `apps/api/drizzle` (R-18, P-17, P-28). Поля, ограничения и индексы — дословно по `data-model.md`: · `backend-dev`
  - `feed_entry`, поля: `entry_id` `uuid` — NOT NULL; у каждого получателя свой; `wishlist_id` `uuid` — NOT NULL; `wish_id` `uuid` — NOT NULL; `recipient_profile_id` `uuid` — NOT NULL; `family_id` `uuid` — NOT NULL (C5); `type` `text` — `wish_added`, `wish_updated`, `wish_removed`; `created_at` `timestamptz(3)` — NOT NULL; первое изменение строки — начало 24 часов; `occurred_at` `timestamptz(3)` — NOT NULL, `≥ created_at`; последнее изменение — время записи; `changed_fields` `text[]` — Только `wish_updated`: непустой набор из семи полей (R-6); `position` `integer` — Только `wish_added`: место в вишлисте при добавлении; `live_wish_id` `uuid` — Равен `wish_id`, пока желание в вишлисте; после исчезновения — `NULL` (R-7); `wish_title` `text` — Название на момент исчезновения; `NULL` — желание в вишлисте. У `wish_removed` — NOT NULL; `title_frozen_at` `timestamptz(3)` — Задано вместе с `wish_title`
  - `feed_entry`, ограничения: PK `(entry_id, wishlist_id, wish_id)`; FK `(wishlist_id, recipient_profile_id, family_id)` → `wishlist_share (wishlist_id, recipient_profile_id, family_id)`, `CASCADE`; FK `(wish_id, family_id)` → `wish (id, family_id)`, `CASCADE`; FK `(wishlist_id, live_wish_id)` → `wishlist_item (wishlist_id, wish_id)`, `CASCADE`; `CHECK`: ровно одно из `live_wish_id` и `wish_title` задано; `live_wish_id` равен `wish_id` или `NULL`; `wish_title` и `title_frozen_at` заданы вместе; `CHECK` вида, набора полей, связи `type` с `changed_fields`, `position`, `wish_title`
  - `feed_entry`, индексы: `feed_entry_recipient_idx (family_id, recipient_profile_id, occurred_at, entry_id, type)`; `feed_entry_wish_idx (wish_id, wishlist_id, recipient_profile_id)`; `feed_entry_share_idx (wishlist_id, recipient_profile_id)`; `feed_entry_live_idx (wishlist_id, live_wish_id)`, частичный: `live_wish_id IS NOT NULL`; `feed_entry_occurred_idx (occurred_at, entry_id)`
  - `feed_mark`: `recipient_profile_id` `uuid` — PK; `family_id` `uuid` — NOT NULL (C5); `viewed_at` `timestamptz(3)` — NOT NULL; только растёт (R-5); FK `(recipient_profile_id, family_id)` → `profile (id, family_id)`, `CASCADE`
  - В сгенерированный файл до коммита дописать `INSERT INTO feed_mark` всем взрослым профилям с `viewed_at = now()` (R-12); прочий SQL вручную не править
  - Миграция создавалась до последнего rebase — удалить её строку из `drizzle.__drizzle_migrations` обеих БД worktree или пересоздать БД (P-28)
  - Тест T012 зелёный
- [x] T015 Дополнить `apps/api/src/test/factories.ts` и `apps/api/src/test/factories.test.ts` (R-16): `createFeedEntry`, `setFeedMark`, `ageFeed` — сдвиг `created_at` и `occurred_at` ленты и `created_at` доступов в прошлое; опция `createdAt` у `shareWishlist` · `test-engineer`
- [x] T016 [P] Написать тест `apps/api/src/modules/feed/lock-budget.test.ts` (S-7, N-5, P-23; `apps/api/src/test/lock-wait.ts`, `apps/api/src/test/settings-probe.ts`): бюджет и часы — аргументы. После первого ожидания предел следующего запроса ≤ бюджет − время, которое держатель точно держал блокировку: бюджет в тесте большой (60 с), и медленный CI его не исчерпает. Остатка нет (часы подменены) — ошибка без запроса; `statement_timeout` не ставится в `0`; после последней блокировки он равен пределу соединения. Отдельно — значение по умолчанию: `LOCK_BUDGET_MS` = 5 000, вызов без аргумента ставит предел ≤ 5 000 мс. Тест падает · `test-engineer`
- [x] T017 Создать `apps/api/src/modules/feed/lock-budget.ts` — `lockBudget(tx, { budgetMs, now })` по R-3, «Предел ожидания» (S-7, N-5); по умолчанию — `LOCK_BUDGET_MS` = 5 000 и часы процесса. `applyLockLimits` F7 и F8 не менять. Тест T016 зелёный · `backend-dev`
- [x] T018 [P] Написать тест `apps/api/src/modules/feed/clock.test.ts` (R-5, N-1, N-3, N-6, I-9, FR-028): без держателей `asOf` = время БД − 1 мс, до миллисекунды; держатель метки семьи — начало его транзакции − 1 мс; держатель старше минуты — время БД − 1 минута − 1 мс; держатель без `xact_start` или без строки в `pg_stat_activity` — то же, в том числе когда у второго держателя `xact_start` есть (N-6); метка другой семьи не влияет; метка никого не ждёт; проверка перед `COMMIT` — время записи и предел в аргументах: время записи на 31 с раньше времени БД — ошибка, на 20 с — нет; `RECORD_MAX_AGE_MS` = 30 000 — предел по умолчанию. Возраст держателя — подменой времени или аргументом, без ожидания минуты. Тест падает · `test-engineer`
- [x] T019 Создать `apps/api/src/modules/feed/clock.ts` по R-5 и R-3 (N-1, N-3, N-6): метка `pg_advisory_xact_lock_shared` и `clock_timestamp()` записи; `readAsOf(db, familyId)` — отдельный запрос вне транзакции, `statement_timestamp()`, `pg_locks LEFT JOIN pg_stat_activity`, `min(COALESCE(xact_start, '-infinity'))`; проверка возраста записи последним запросом перед `COMMIT`, предел — аргумент, по умолчанию `RECORD_MAX_AGE_MS` = 30 000. Тест T018 зелёный · `backend-dev`

**Checkpoint**: обе миграции применены к БД worktree; C1 — код 0

---

## Phase 3: User Story 1 - Изменения желаний в ленте (Priority: P1) 🎯 MVP

**Goal**: получатель видит на странице «Обновления» добавленные, изменённые и исчезнувшие желания (FD-1)

**Independent Test**: вишлист с двумя давно добавленными желаниями открыт второму участнику; владелец добавляет третье, меняет цену первого, исключает второе — у участника три записи, новые первыми, каждая ведёт в вишлист

US1 без US2 не выпускается: права, изоляцию и лимит закрывает US2.

### Tests for User Story 1

- [x] T020 [P] [US1] Написать тест `apps/api/src/modules/feed/list.test.ts` для FD-1 (FR-009, FR-040, N-SEC-03; `contracts/api.md`, «Уточнения», «Ошибки валидации»): пусто — `entries: []`, `nextCursor: null`; порядок `time`, затем `id` по убыванию; `asOf` задан без `cursor` и `null` с ним; `viewedAt` `null` без отметки; FD-1 отметку не меняет; `400` на неверный и длинный курсор. Тест падает · `test-engineer`
- [x] T021 [P] [US1] Написать тест `apps/api/src/modules/feed/changes.test.ts` через роуты W-4, W-5, L-7, L-8 (US1.1…US1.4, US1.6; FR-002…FR-006, SC-002): «добавлено», «изменено» по каждому из семи полей, «больше нет» одинаково после L-8 и W-5; сохранение без изменений и цена `10` → `10.00` — записи нет; повторное L-7, отклонённое изменение, желание вне вишлистов и в неоткрытом вишлисте — записей нет; значений полей в ответе нет; названия вишлиста и желания и имя владельца — текущие. Тест падает · `test-engineer`
- [x] T022 [P] [US1] Написать тест `apps/api/src/modules/feed/title.test.ts` (US1.5; FR-007, SC-005, S-1, S-2, D-09): исключение → переименование → W-5 и возврат → переименование → новое исчезновение — прежние записи хранят прежнее название; желание осталось в другом вишлисте — название первой записи не меняется; строка состава удалена прямым SQL → переименование → нового названия в FD-1 нет; `deleted_at` прямым SQL → W-4 `404`, название прежнее. Тест падает · `test-engineer`
- [x] T023 [P] [US1] Написать тест `apps/api/src/modules/feed/forbidden.test.ts` для FD-1 (C19: мок `assertCan` → `403` без обращения к репозиторию); дополнить `apps/api/src/modules/public/guest-column.test.ts` (`GET /api/feed` → `401`, FR-015) и `apps/api/src/logging.test.ts` (вывод без имён, названий, email и cookie; N-PRV-03). Тесты падают · `test-engineer`
- [x] T024 [P] [US1] Написать тест `apps/api/src/modules/feed/record-race.test.ts` (R-3, `apps/api/src/test/tx-gate.ts`, `apps/api/src/test/lock-wait.ts`; I-4): · `test-engineer`
  - W-4 и L-8, L-7 и W-5, две правки одного желания — итог по таблице «Гонки»
  - L-5, L-13, E-12 получателя и E-12 владельца против W-4, W-5, L-8 — нет `500` от FK и взаимной блокировки, строк удалённого доступа нет
  - N-7: запись о правке содержит вишлисты 1 и 2, желание исключено из 1, получателей двое; W-4 против L-5 вишлиста 1 — без `500` и взаимной блокировки
  - S-8: L-12 ждёт незавершённую W-4; W-4 после L-12 даёт запись
  - S-6: два одновременных L-12 с получателями в обратном порядке — оба `204`
  - Q-101: L-13 против E-12 владельца. Отдельное соединение держит строку `share_link` вишлиста; E-12 удаляет строки ленты и ждёт её; затем идёт L-13; держатель отпускает — E-12 `204`, L-13 `404`, без `500`. До T034 тест ДОЛЖЕН падать с `40P01` в журнале. `40P01` не воспроизводится — стоп и отчёт оркестратору, тест не подгоняется
  - Q-101: L-5 ждёт ту же строку `share_link`, L-13 того же вишлиста завершается — оба `204`, строк доступа и ленты нет
  - Тест падает
- [x] T025 [P] [US1] Написать тест `apps/api/src/modules/feed/record-limits.test.ts` (R-3, S-7, N-3, N-5, N-8; SC-002). Пределы — `overrides.feedLimits` (`lockBudgetMs`, `recordMaxAgeMs`); реальных ожиданий 5 с и 30 с нет: · `test-engineer`
  - ошибка записи ленты откатывает W-4
  - S-7: бюджет 2 с; W-4 ждёт строку владельца, затем строку желания, каждую держат не меньше 1,2 с после начала ожидания (`waitUntilBlockedBy`) — `500`, изменение не сохранено. Каждое ожидание меньше бюджета, сумма всегда больше: медленный CI итог не меняет
  - N-5: бюджет 2 с, ожидание около 0,3 с, затем L-7 вставляет 1 450 строк; временный триггер задерживает первую вставку в `feed_entry` на 2,5 с, дольше всего бюджета — успех, строк 1 450. `settings-probe.ts` на `feed_entry`: `statement_timeout` равен пределу соединения
  - N-8: бюджет 0,5 с; L-12 ждёт незавершённый L-13 того же доступа, держатель отпускает после ответа — `500`, доступ не создан
  - Q-101: бюджет 0,5 с; L-13 ждёт строку владельца, в другом случае — строку доступа, держатель отпускает после ответа — `500`, доступ на месте; повтор — `204`
  - N-3: `recordMaxAgeMs` = 100, тот же триггер задерживает вставку на 300 мс — `500`, откат; с пределом по умолчанию та же задержка — успех
  - без `feedLimits` действует 5 с: `settings-probe.ts` на `wish` в W-4 показывает `statement_timeout` больше 0 и ≤ 5 000 мс
  - в `apps/api/src/modules/wishlist-access/child-share.test.ts` тест предела L-12 F8 ждёт `57014` вместо `55P03` (R-16): код прерывания другой, ответ `500` прежний
  - Тест падает
- [x] T026 [P] [US1] Написать тест `apps/web/src/api/feed.test.tsx` (R-14): `useFeed` — ключ `['feed', 'list']`, следующая страница по `nextCursor`; возврат фокуса и сети не запрашивает ленту снова. Тест падает · `test-engineer`
- [x] T027 [P] [US1] Написать тест `apps/web/src/components/FeedEntryRow.test.tsx` (US1.1, US1.2, US1.4, US1.9; FR-003, FR-004, FR-006, FR-008, FR-043, N-UX-05): три вида записи с одним желанием; поля — в порядке `WISH_FIELDS`, описание и картинка — без содержимого; время — по локали; ссылка `/shared/:wishlistId`; названия и имя в `<bdi>` (`expectBidiIsolated`); `<b>x</b>` и `{{x}}` в названии показаны текстом. Тест падает · `test-engineer`
- [x] T028 [P] [US1] Написать тест `apps/web/src/pages/FeedPage.test.tsx` и дополнить `apps/web/src/App.test.tsx` маршрутом `/feed` (US1.7; FR-001, FR-009, FR-028, FR-040): `h1`, список, пустое состояние, «Показать ещё»; ошибка и `429` (`errors.rateLimited`) — `role="alert"`; без сессии — `/login`. Тесты падают · `test-engineer`
- [x] T029 [P] [US1] Дополнить тест `apps/web/src/pages/Layout.test.tsx` (FR-001, R-16): «Обновления» — сразу после «Открытые мне»; ожидаемый состав ссылок меняется по FR-001, прочие утверждения не ослабляются (C11). Тест падает · `test-engineer`
- [x] T030 [P] [US1] Написать тест `apps/web/src/i18n/feed.test.ts` (US1.8; FR-042, SC-012, AC-13): все ключи `contracts/api.md`, «Ключи i18n», есть в обеих локалях; `ru` — 1 новая запись, 2 новые записи, 5 новых записей, 21 желание, 12 желаний; `en` — 1 и 2. Тест падает · `test-engineer`

### Implementation for User Story 1

- [x] T031 [US1] Создать `apps/api/src/modules/feed/record.ts` (R-1, R-3, R-4, R-7): получатели `FOR KEY SHARE` в порядке R-3, для W-4 — вместе с вишлистами дополняемых записей, прочитанными после блокировки желания (N-7); метка и время; строки ленты, которые изменит операция, — `FOR UPDATE` по первичному ключу последней блокировкой; возврат предела соединения; применение `merge.ts`; фиксация названия только у строк с `live_wish_id` исчезающего желания; вставка пачками по 1 000; проверка возраста записи. Пределы — аргумент `feedLimits` (R-3). Возвращает получателей, которым добавлены строки · `backend-dev`
- [x] T032 [US1] Перевести W-4 и W-5 в `apps/api/src/modules/wishes/repository.ts` на транзакции по таблице R-3: `lockOwnerProfile` `FOR SHARE`, желание `FOR NO KEY UPDATE`, сравнение семи полей до и после (R-6), вызов `record.ts` (FR-003…FR-005). Добавить в `buildApp` (`apps/api/src/app.ts`) необязательную зависимость `feedLimits` (R-3) и передать её в W-4, W-5; T033 и T034 — в L-7, L-8, L-12, L-13 · `backend-dev`
- [x] T033 [US1] Перевести L-7 и L-8 в `apps/api/src/modules/wishlists/repository.ts` на шаги R-3 с вызовом `record.ts` (FR-002, FR-004): L-7 — `INSERT … RETURNING wish_id, position`; L-8 — фиксация названия до `DELETE` · `backend-dev`
- [x] T034 [US1] Изменить L-12 в `apps/api/src/modules/wishlist-access/repository.ts` (R-3, S-6, S-8): `lockOwnerProfile` `FOR NO KEY UPDATE` вместо `lockSelectedProfile`, получатели по `id`, `created_at` — время после метки (R-5); предел соединения возвращается после `INSERT` (N-8). Ответы L-12 не меняются. Там же L-13 — транзакция по таблице R-3 (✅ Q-101): `lockOwnerProfile` `FOR KEY SHARE`, строка доступа `FOR UPDATE`, предел соединения, `DELETE`; бюджет — `feedLimits.lockBudgetMs`. Ответы L-13 — прежние, кроме `500` по пределу. Тесты T024 и T025 зелёные · `backend-dev`
- [x] T035 [US1] Создать `apps/api/src/modules/feed/repository.ts` с чтением страницы (R-8, FR-006…FR-008, FR-010): `readAsOf` — до транзакции; затем `REPEATABLE READ READ ONLY`: страница групп `feed_entry` по курсору и состав записей; область `recipientOf(actor)`, `family_id` в каждом условии (C5); `viewedAt` из `feed_mark` · `backend-dev`
- [x] T036 [US1] Создать `apps/api/src/modules/feed/routes.ts` с FD-1 `GET /api/feed` и подключить в `apps/api/src/app.ts`: `requireActor` → `assertCan('feed.view')` → `recipientOf` → поиск (C19, R-13). Тесты T020, T021, T022, T023 зелёные · `backend-dev`
- [x] T037 [P] [US1] Добавить ключи `nav.feed` и `feed.*` таблицы `contracts/api.md` в `apps/web/src/i18n/locales/ru.json` и `apps/web/src/i18n/locales/en.json`, четыре суффикса числа в обеих (FR-042, C15). Тест T030 зелёный · `frontend-dev`
- [x] T038 [P] [US1] Создать `apps/web/src/api/feed.ts` с `useFeed` и ключи в `apps/web/src/api/query-keys.ts` (R-14): `gcTime: 0`, `staleTime: Infinity`. Тест T026 зелёный · `frontend-dev`
- [x] T039 [US1] Создать `apps/web/src/components/FeedEntryRow.tsx` для трёх видов записи (R-15, FR-043): `Trans` с `<bdi>`; `shouldUnescape`, `escapeValue`, `dangerouslySetInnerHTML` ЗАПРЕЩЕНЫ. Тест T027 зелёный · `frontend-dev`
- [x] T040 [US1] Создать `apps/web/src/pages/FeedPage.tsx`, маршрут `/feed` в `apps/web/src/App.tsx` под `RequireAuth`, стили в `apps/web/src/styles.css` (FR-001, FR-009). Тест T028 зелёный · `frontend-dev`
- [x] T041 [US1] Добавить пункт «Обновления» в `apps/web/src/pages/Layout.tsx` (FR-001). Проверить e2e-локаторы навигации (P-21). Тест T029 зелёный · `frontend-dev`
- [x] T042 [US1] Создать `e2e/feed.spec.ts` с комментарием «Расход лимитов» и сценарием US1 (R-17, FR-002…FR-004, FR-008, SC-001): желания добавлены до открытия вишлиста; `accessOwner` добавляет, меняет, исключает; admin видит записи и открывает вишлист из записи за ≤ 2 действия. В `playwright.config.ts` добавить проект `feed`: `testMatch` — `feed.spec.ts`, `dependencies: ['children']`; в `chromium` добавить `feed.spec.ts` в `testIgnore`. `pnpm exec playwright test --list` показывает сценарии F14 один раз, в проекте `feed`. Запуск файла тянет `setup`, `access`, `children` (расход — R-17); `e2e/reminders.spec.ts` прогнать отдельно · `test-engineer`

**Checkpoint**: US1 работает; C1 — код 0

---

## Phase 4: User Story 2 - Приватность ленты (Priority: P1)

**Goal**: записи видит только получатель и только об изменениях после открытия; частота изменений ограничена

**Independent Test**: вишлист открыт одному участнику из трёх; изменения после открытия видит только он, после отзыва записей нет и у него; гость и пользователь другой семьи не видят ничего

### Tests for User Story 2

- [x] T043 [P] [US2] Написать тест `apps/api/src/modules/feed/access.test.ts` (US2.1, US2.3, US2.4; FR-010, FR-011, FR-014, FR-015, SC-003, D-28): записи — у Б и у admin, которому вишлист открыт; у владельца, участника В и admin без доступа их нет; открыт только по ссылке — ни у кого; изменения до открытия не видны; доступ отозван и открыт в первые 24 часа после добавления — «добавлено» нет, следующая правка даёт запись · `test-engineer`
- [x] T044 [P] [US2] Написать тест `apps/api/src/modules/feed/revocation.test.ts` через роуты продукта (US2.5, US2.6, US2.7; FR-011…FR-013, SC-004, D-29): L-13 — записей нет в той же сессии, записи об отзыве нет; повторный L-12 прежних записей не возвращает; L-5, E-12 владельца и получателя, CH-5 — строк `feed_entry` в БД нет, `feed_mark` удалённого нет, чужие строки остаются · `test-engineer`
- [x] T045 [P] [US2] Написать тест `apps/api/src/modules/feed/isolation.test.ts` для FD-1 (US2.8; FR-014, SC-003, N-SEC-02, AC-10): обе семьи с записями; чужой курсор данных чужой семьи не открывает. Параметров пути нет: `ISOLATION_COVERED_ROUTES` в `apps/api/src/test/isolation.ts` не меняется, `apps/api/src/modules/route-coverage.test.ts` зелёный · `test-engineer`
- [x] T046 [P] [US2] Написать тест `apps/api/src/modules/feed/privacy.test.ts` (US2.9, US2.13 без броней; FR-017, FR-018, FR-020, SC-005, AC-11): набор ключей каждого вида записи равен типу контракта; нет других получателей, ссылки, управляющего, неоткрытых вишлистов, идентификаторов желания и владельца; `id` одной правки у двух получателей различаются; ответы W-4, W-5, L-7, L-8 одинаковы с получателями и без них. В файле — пометка: F6 повторяет с бронью · `test-engineer`
- [x] T047 [P] [US2] Написать тест `apps/api/src/modules/feed/child-profile.test.ts` (US2.11, US2.12; FR-014, FR-016, AC-12, S-5): вишлист «Маши» открыт В — владелец «Маша», имени управляющего нет; у управляющего Б записи нет; `X-Profile-Id` не меняет ответ FD-1; W-4, W-5, L-7, L-8, L-12 от имени ребёнка ждут CH-4 — `404`, данные прежние; CH-4 удаляет записи нового управляющего; CH-4 и CH-5 против W-4 — без `500` и взаимной блокировки; L-13 против CH-5 — схема T024 с `share_link`: CH-5 `204`, L-13 `404` (✅ Q-101). Падение подтверждает T052: на прежнем порядке — `40P01`; не воспроизводится — стоп и отчёт оркестратору, тест не подгоняется · `test-engineer`
- [x] T048 [P] [US2] Написать тест `apps/api/src/modules/feed/limit.test.ts` (US2.14; FR-044, N-SEC-07): 60 запросов каждого из W-4, W-5, L-7, L-8, FD-1 — не `429`; 61-й — `429 RATE_LIMITED` с `Retry-After`, желание, вишлист и лента прежние; через минуту успех (время — `vi`, без ожидания); счётчики роутов раздельны; у другого пользователя успех; ребёнок и управляющий — один счётчик; порядок отказов по `contracts/api.md`; `400` лимит не расходует; FD-2, FD-3 — вне лимита. Тест падает · `test-engineer`
- [x] T049 [P] [US2] Дополнить `apps/web/src/App.test.tsx` и `apps/web/src/pages/GuestWishlistPage.test.tsx` (US2.2; FR-015, N-SEC-02): после выхода и входа другого пользователя в той же вкладке прежней ленты нет, ответ FD-1, начатый до выхода, её не возвращает; `401` FD-1 ведёт на `/login`; `/s` роуты FD- не вызывает · `test-engineer`
- [x] T050 [P] [US2] Дополнить `apps/web/src/pages/WishEditPage.test.tsx`, `apps/web/src/pages/WishPage.test.tsx`, `apps/web/src/pages/WishlistPage.test.tsx`, `apps/web/src/pages/WishlistAddPage.test.tsx` (FR-044): `429` W-4, W-5, L-8, L-7 — `errors.rateLimited`, введённое и список на месте · `test-engineer`

### Implementation for User Story 2

- [x] T051 [US2] Подключить лимит 60 в минуту на пользователя у W-4, W-5 в `apps/api/src/modules/wishes/routes.ts`, L-7, L-8 в `apps/api/src/modules/wishlists/routes.ts`, FD-1 в `apps/api/src/modules/feed/routes.ts` (R-13, FR-044): новая обёртка над `limitByUserWithLargeStore` (хранилище 100 000) в `apps/api/src/plugins/rate-limit.ts`, как `limitReminderHideByUser` F15, счётчик у каждого роута свой. Тест T048 зелёный · `backend-dev`

### Подтверждение падения (P-8, P-10)

- [x] T052 [US2] По запросу `test-engineer` временно сломать `apps/api/src/modules/feed/repository.ts`, `apps/api/src/modules/feed/record.ts`, `apps/api/src/authz/selected-profile.ts` и `apps/api/src/modules/wishlist-access/repository.ts`: без условия получателя (T043); без `family_id` (T045); запись ленты всем профилям семьи и запись без проверки доступа (T043, T044); лишнее поле и общий `entry_id` (T046); без сверки управляющего и с чтением `X-Profile-Id` (T047); L-13 — одним `DELETE` без строки владельца (T047, `40P01`). Если падение даёт только снятие нескольких условий или защищает FK — назвать это в отчёте. Откат, `git diff` пуст · `backend-dev`
- [x] T053 [US2] По запросу `test-engineer` временно сломать `apps/web/src/auth/session-cache.ts`, `apps/web/src/pages/GuestWishlistPage.tsx` и `apps/web/src/i18n/error-message.ts`. Тесты T049, T050 падают; откат, `git diff` пуст · `frontend-dev`

### Интеграция и гейт

- [x] T054 [US2] Дополнить `e2e/feed.spec.ts` сценарием US2 (FR-010…FR-012, FR-015): у `accessOwner` записей своего вишлиста нет; правка до открытия не видна; отзыв доступа убирает записи без повторного входа; `/feed` без сессии — вход · `test-engineer`
- [x] T055 [US2] Ревью после US1 и US2 (гейт 3, P-3), дифф против `origin/main` (P-9): `apps/api/src/authz`, `apps/api/src/modules/feed`, `apps/api/src/modules/wishes`, `apps/api/src/modules/wishlists`, `apps/api/src/modules/wishlist-access`, миграции, лимиты; отдельно — порядок блокировок R-3 с кодом CH-4, CH-5, L-12 и L-13, `asOf`, проверка 30 с (N-1, N-3, N-5…N-8). Находки critical и high закрыты до фазы 5 · `security-reviewer`

### Исправления по ревью T055

Находки — `research.md`, «Ревью после US1 и US2 (T055)». Выполняются до фазы 5: T060–T066 опираются на новый ключ. SR-1 и SR-2 решены 2026-12-25: T103-7…T103-10.

- [x] T055-1 [US2] Дополнить тесты `apps/web/src/api/feed.test.tsx` и `apps/web/src/pages/FeedPage.test.tsx` (SR-3, R-14, N-SEC-02): ключ — `['feed', profileId, 'list']`, без `me` запроса нет; `me` сменился с А на Б при открытой ленте — записи А исчезают в том же рендере, FD-1 запрошен снова без `cursor`; ответ «Показать ещё», начатый при А, в ленте Б не появляется. Прежнее ожидание ключа (T026) заменяется по R-14, прочие утверждения не ослабляются (C11). Тесты падают · `test-engineer`
- [x] T055-2 [US2] Добавить `profileId` в ключ ленты: `apps/web/src/api/query-keys.ts` (`feedListQueryKey(profileId)`, `feedCountQueryKey(profileId)`), `apps/web/src/api/feed.ts` — `useFeed` берёт профиль из `useMe`, `enabled` при загруженном `me` (SR-3, R-14). Тест T055-1 зелёный · `frontend-dev`
- [x] T055-3 [P] [US2] Дополнить тест `apps/api/src/modules/feed/limit.test.ts` (SR-4, R-13): `HEAD /api/feed` — `404`, счётчик FD-1 не расходует. Тест падает · `test-engineer`
- [x] T055-4 [US2] Добавить `exposeHeadRoute: false` FD-1 в `apps/api/src/modules/feed/routes.ts` (SR-4, R-13). Тест T055-3 зелёный · `backend-dev`
- [x] T055-5 [P] [US2] Написать тест `apps/api/src/modules/feed/removed-history.test.ts` (SR-5, R-3, R-7, FR-007, FR-033): у желания есть строки «изменено» и «добавлено» старше 24 часов и «добавлено» моложе; W-5 и L-8 удаляют только последнее, прочие фиксируют с названием; запросы операции не возвращают строк старше 24 часов. Тест падает на последнем утверждении · `test-engineer`
- [x] T055-6 [US2] Изменить `recordRemoved` в `apps/api/src/modules/feed/record.ts` и поиск строк в `apps/api/src/modules/feed/merge.ts` (SR-5, R-3): блокировка всех живых строк по первичному ключу, возврат только `wish_added` не старше 24 часов, `UPDATE` без возврата данных, `Map` по «получатель + вишлист». Порядок блокировок и предел ожидания не меняются. Тесты T055-5, T006, T022, T024, T025 зелёные · `backend-dev`

**Checkpoint**: MVP — US1 и US2; C1 — код 0

---

## Phase 5: User Story 3 - Счётчик и новые записи (Priority: P2)

**Goal**: число новых записей в навигации; открытие ленты обнуляет его на всех устройствах (FD-2, FD-3)

**Independent Test**: две новые записи — счётчик 2 на двух устройствах; лента открыта на одном — записи помечены, счётчика нет на обоих; владелец меняет желание — счётчик 1

### Tests for User Story 3

- [x] T056 [P] [US3] Написать тест `apps/api/src/modules/feed/count.test.ts` для FD-2 (US3.4…US3.6; FR-025, FR-026, FR-029, SC-006): число равно числу записей FD-1 с `time > viewedAt`; отметки нет — все; объединённая запись — 1; отзыв доступа и S-1 (состав удалён прямым SQL) уменьшают счётчик вместе с лентой. Тест падает · `test-engineer`
- [x] T057 [P] [US3] Написать тест `apps/api/src/modules/feed/viewed.test.ts` для FD-3 (US3.2, US3.7, US3.9, US2.10; FR-019, FR-021, FR-026…FR-028, N-SEC-13): после `204` счётчик 0 в двух сессиях, у В не меняется; меньший `asOf` и повтор отметку не уменьшают; `asOf` из будущего не скрывает последующие изменения; `profileId` и `familyId` в теле не действуют; `400` по контракту; без `Origin` и с чужим — `403`, отметка прежняя; профиль удалён одновременно (E-12) — `401`; ответы владельца L-1, L-3, L-11 до и после FD-3 одинаковы. Тест падает · `test-engineer`
- [x] T058 [P] [US3] Написать тест `apps/api/src/modules/feed/viewed-race.test.ts` через FD-1 и FD-3 (R-5, N-1, N-3, FR-028; `apps/api/src/test/tx-gate.ts`): W-4 завершается между запросом `asOf` и чтением страницы — запись видна и остаётся новой; W-4 ставит метку после запроса `asOf` — остаётся новой; незавершённая W-4 не задерживает FD-1, её запись остаётся новой; держатель метки старше минуты — записи старше минуты просмотрены. Тест падает · `test-engineer`
- [x] T059 [P] [US3] Дополнить для FD-2 и FD-3 `apps/api/src/modules/feed/forbidden.test.ts` (C19), `apps/api/src/modules/feed/isolation.test.ts` (отметка и счётчик другой семьи не меняются, N-SEC-02), `apps/api/src/modules/feed/child-profile.test.ts` (`X-Profile-Id` ничего не меняет, FR-016), `apps/api/src/modules/public/guest-column.test.ts` (кандидат тела, `401`), `apps/api/src/logging.test.ts` и `apps/api/src/modules/feed/limit.test.ts` (`HEAD /api/feed/count` — `404`, SR-4). Тесты падают · `test-engineer`
- [x] T060 [P] [US3] Дополнить тест `apps/web/src/api/feed.test.tsx` (US3.8; R-14, FR-027, FR-028): FD-3 уходит с `asOf` первой страницы после её загрузки; ошибка FD-1 — FD-3 не уходит; после FD-3 счётчик запрошен снова; FD-2, начатый до FD-3, прежнего числа не возвращает; ошибка FD-3 — лента работает; ключи `['profile', …]` F8 ленту не сбрасывают; после успешных CH-4, CH-5 и E-12 другого участника FD-2 запрошен снова, после CH-3 и удаления себя — нет; обновление счётчика открытую ленту не перезапрашивает; `me` сменился с А на Б — FD-3 уходит только с `asOf` ленты Б (SR-3). Ключи — `['feed', profileId, 'list']` и `['feed', profileId, 'count']`. Тест падает · `test-engineer`
- [x] T061 [P] [US3] Дополнить тест `apps/web/src/pages/Layout.test.tsx` и добавить заглушку FD-2 в тесты web с `Layout`: `apps/web/src/App.test.tsx`, `apps/web/src/pages/InvitationsPage.test.tsx`, `apps/web/src/pages/GuestWishlistPage.test.tsx`, `apps/web/src/profiles/ProfileRoute.test.tsx` и найденные поиском; образец — `apps/web/src/test/reminders.ts` (US3.1, US3.5; FR-025, FR-030, R-15, R-16): 2 — «2 новые записи» для скринридера; 0 и ошибка — счётчика нет; 100 — «99+»; напоминание F15 и лента считаются отдельно; без `me` запроса нет; `me` сменился — число прежнего пользователя не показано, FD-2 запрошен снова (SR-3). В `apps/web/src/pages/SharedWishlistPage.test.tsx`: `404` SH-2 — FD-2 запрошен снова (R-14). Новые тесты падают · `test-engineer`
- [x] T062 [P] [US3] Дополнить тест `apps/web/src/pages/FeedPage.test.tsx` (US3.2, US3.3; FR-026, FR-027): «Новое» — текстом, по `viewedAt` первой страницы, в том числе на второй; `viewedAt` `null` — все; возврат фокуса пометок не меняет; после ухода и возврата пометок нет; `me` сменился — пометки по `viewedAt` нового пользователя (SR-3). Тест падает · `test-engineer`

### Implementation for User Story 3

- [x] T063 [US3] Дополнить `apps/api/src/modules/feed/repository.ts` счётчиком и отметкой (R-9, R-5, R-13): `count(DISTINCT entry_id)` с `occurred_at > viewed_at`; `viewed_at = GREATEST(прежнее, LEAST(asOf, время БД))`; `INSERT … SELECT` из своего `profile` под `FOR KEY SHARE` · `backend-dev`
- [x] T064 [US3] Добавить FD-2 `GET /api/feed/count` и FD-3 `PUT /api/feed/viewed` в `apps/api/src/modules/feed/routes.ts` (`feed.view`, C19, FR-021); у FD-2 — `exposeHeadRoute: false` (SR-4). Тесты T056, T057, T058, T059 зелёные · `backend-dev`
- [x] T065 [US3] Добавить `useFeedCount` и отметку просмотра в `apps/web/src/api/feed.ts` (R-14): ключ `feedCountQueryKey(profileId)`, `asOf` — из данных текущего ключа; `cancelQueries`, затем `invalidateFeedCount(queryClient)` — предикат на счётчик любого профиля, ленту не задевает. Вызвать `invalidateFeedCount` в `useChangeChildManager` и `useDeleteChildProfile` (`apps/web/src/api/children.ts`) и в `useRemoveMember`, кроме удаления себя (`apps/web/src/api/family.ts`). Тест T060 зелёный · `frontend-dev`
- [x] T066 [US3] Добавить счётчик в `apps/web/src/pages/Layout.tsx`, пометки и отметку в `apps/web/src/pages/FeedPage.tsx` и `apps/web/src/components/FeedEntryRow.tsx`, стили в `apps/web/src/styles.css`, `invalidateFeedCount` в эффект `404` `apps/web/src/pages/SharedWishlistPage.tsx` (R-14, R-15). Тесты T061, T062 зелёные · `frontend-dev`
- [x] T067 [US3] Дополнить `e2e/feed.spec.ts` сценарием US3 (FR-025, FR-027, SC-006): admin открывает ленту — счётчика нет в двух контекстах; правка — счётчик 1 на `/wishes`; запись помечена, после ухода и возврата пометки нет. Ждать смены числа, а не его наличия (P-25) · `test-engineer`

**Checkpoint**: US3 работает; C1 — код 0

---

## Phase 6: User Story 4 - «Вам открыли вишлист» (Priority: P2)

**Goal**: открытие вишлиста видно в ленте и счётчике; день выпуска не создаёт новых записей

**Independent Test**: владелец открывает вишлист участнику — одна запись «вам открыли вишлист» с рабочей ссылкой; смена названия и события записей не даёт

### Tests for User Story 4

- [x] T068 [P] [US4] Написать тест `apps/api/src/modules/feed/opened.test.ts` (US4.1…US4.3; FR-022, FR-023, FR-026, R-2, AC-16): L-12 — одна запись с временем открытия, `id` вишлиста, текущим названием и именем; L-4, EV-4 записей не дают; повторный L-12 времени не меняет; отзыв и новое открытие — запись с новым временем, новая; FD-2 считает открытия; порядок общий с желаниями. Тест падает · `test-engineer`
- [x] T069 [P] [US4] Написать тест `apps/api/src/modules/feed/release.test.ts` (US4.4, US4.5; FR-024, FR-026, R-12, AC-25): `INSERT` отметок из миграции на заполненной тестовой БД. Файл тест находит в `apps/api/drizzle` по содержимому `INSERT INTO feed_mark` (кавычки и регистр не важны), а не по имени: T098 может его сменить. Найден не ровно один файл — тест падает; открытия 10 и 100 дней назад — видно первое, не новое, счётчик 0; новое открытие — счётчик 1; детский профиль отметки не получает; вступивший позже видит новыми все свои записи; желание, добавленное до выпуска, — по FR-034. Тест падает · `test-engineer`
- [x] T070 [P] [US4] Дополнить тест `apps/web/src/components/FeedEntryRow.test.tsx` видом `wishlist_opened` (US4.1; FR-022, FR-043). Тест падает · `test-engineer`

### Implementation for User Story 4

- [x] T071 [US4] Добавить открытия из `wishlist_share` в страницу и счётчик `apps/api/src/modules/feed/repository.ts` (`UNION ALL`, R-2, R-8, R-9), не старше 90 дней. Тесты T068, T069 зелёные · `backend-dev`
- [x] T072 [US4] Добавить вид `wishlist_opened` в `apps/web/src/components/FeedEntryRow.tsx`. Тест T070 зелёный · `frontend-dev`
- [x] T073 [US4] Дополнить `e2e/feed.spec.ts` сценарием US4 (FR-022): `accessOwner` открывает вишлист admin — запись «вам открыли вишлист», счётчик, переход в вишлист · `test-engineer`

**Checkpoint**: US4 работает; C1 — код 0

---

## Phase 7: User Story 5 - Объединение записей (Priority: P2)

**Goal**: частые правки, пакетные добавления и общие желания дают одну запись

**Independent Test**: 12 желаний одним действием, две правки давнего желания за день, правка желания из двух открытых вишлистов — три записи

Правила записи созданы в фазах 2 и 3; тесты API подтверждаются поломкой T078.

### Tests for User Story 5

- [x] T074 [P] [US5] Написать тест `apps/api/src/modules/feed/merge-flow.test.ts` через роуты продукта с `ageFeed` (US5.1…US5.12; FR-029, FR-031…FR-039, SC-007, AC-17…AC-22, AC-24): каждый сценарий — отдельный тест. Edge Cases: все желания одного добавления исчезли за 24 часа — записи нет; поле изменено и возвращено — названо; исчезло и добавлено снова — две записи; снова исчезло за 24 часа — только первая запись об исчезновении; дополненная просмотренная запись снова новая; `wishTitles` — первые три по `position` · `test-engineer`
- [x] T075 [P] [US5] Написать тест `apps/api/src/modules/feed/partial-revoke.test.ts` (FR-012, FR-017, FR-038, ✅ Q-98, RK-1): отзыв одного из двух вишлистов — запись остаётся со ссылкой на другой, поля и время, известные только по закрытому, исчезают; уже разделённые записи остаются двумя; отзыв до второй правки — одна запись · `test-engineer`
- [x] T076 [P] [US5] Дополнить тест `apps/web/src/components/FeedEntryRow.test.tsx` (US5.5, US5.7; FR-035, FR-037, FR-042): 12 желаний — «Добавлено 12 желаний» и три названия; одно — его название; несколько вишлистов — несколько ссылок в порядке ответа. Тест падает · `test-engineer`

### Implementation for User Story 5

- [x] T077 [US5] Добавить пакетное добавление и несколько ссылок в `apps/web/src/components/FeedEntryRow.tsx` и `apps/web/src/styles.css`. Тест T076 зелёный · `frontend-dev`
- [x] T078 [US5] По запросу `test-engineer` временно сломать `apps/api/src/modules/feed/merge.ts` и `apps/api/src/modules/feed/record.ts`: окно от последней правки вместо первой; без пропуска правок при «добавлено»; `entry_id` на вишлист; фиксация без условия вишлиста; поля записи общие для всех строк. Тесты T074 и T075 падают; откат, `git diff` пуст · `backend-dev`
- [x] T079 [US5] Дополнить `e2e/feed.spec.ts` сценарием US5 (FR-035, FR-037): три желания одним действием — одна запись с числом; правка желания из двух открытых вишлистов — одна запись с двумя ссылками · `test-engineer`

**Checkpoint**: US5 работает; C1 — код 0

---

## Phase 8: User Story 6 - Длинная лента и срок (Priority: P3)

**Goal**: страницы по 50; срок 90 дней и предел 20 000 строк

**Independent Test**: 120 записей — страницы 50, 50 и 20, каждая запись один раз; из записей 89- и 91-дневной давности видна первая

e2e у истории нет: сроки и 120 записей проверяют тесты API и web (R-16, R-17).

### Tests for User Story 6

- [x] T080 [P] [US6] Написать тест `apps/api/src/modules/feed/pagination.test.ts` (US6.1, US6.2; FR-040, SC-008, N-PERF-04, AC-9): 120 записей — 50, 50, 20; равное время — порядок по `id`; новая запись и дополнение старой между страницами — остальные без пропусков и повторов; запись, удалённая между страницами, не приходит · `test-engineer`
- [x] T081 [P] [US6] Написать тест `apps/api/src/modules/feed/retention.test.ts` (US6.3; FR-041, SC-008, AC-23): желания и открытия 89 и 91 день назад — видны только 89-дневные, FD-2 их же и считает, оба вишлиста доступны; ровно 90 дней — видно (аргумент `now` репозитория). Тест падает · `test-engineer`
- [x] T082 [P] [US6] Написать тест `apps/api/src/modules/feed/purge.test.ts` (R-11, S-3, ADR-010, N-PRV-08, I-8): · `test-engineer`
  - просроченные строки двух семей удалены, непросроченные целы; объединённая запись на границе остаётся целиком
  - 2 500 просроченных удаляет один запуск; занятые чужой транзакцией строки пропущены без ожидания, запуск завершается (N-9)
  - ошибка очистки не отменяет W-4 другой семьи и попадает в журнал без данных (C14, C20)
  - одновременно работает не больше одной очистки; запуск во время работы даёт одну повторную
  - возвращается только число удалённых строк
  - Тест падает
- [x] T083 [P] [US6] Написать тест `apps/api/src/modules/feed/trim.test.ts` с малым пределом в аргументе (US6.4; FR-041, FR-029, R-11, I-7, I-8, RK-3): · `test-engineer`
  - ровно предел — ничего не удалено; +1 строка — самая старая запись удалена целиком
  - граница внутри записи из 12 желаний и из 3 вишлистов — запись удалена вся
  - другой получатель, другая семья и открытия не затронуты
  - FD-2 равен числу новых записей FD-1 до и после; непросмотренная удалённая запись уходит из счётчика
  - запись, которую одновременно дополняет W-4, не удалена частично
  - N-9: лишняя запись занята другой транзакцией — запуск завершается, запись цела; следующий запуск её удаляет
  - после удаления «добавлено» W-4 даёт «изменено», L-8 — «больше нет»
  - значение предела по умолчанию — 20 000
  - Тест падает
- [x] T084 [P] [US6] Написать тест `apps/api/src/modules/feed/maintenance.test.ts` (N-4, R-11): остановка ждёт текущую пачку, затем закрывает пул, новых пачек нет; запуск при старте идёт после `listen` и его не задерживает; W-4, W-5, L-7, L-8 запускают срок и предел для затронутых получателей, FD-3 — только срок; ответ очистку не ждёт. Тест падает · `test-engineer`
- [x] T085 [P] [US6] Дополнить тест `apps/web/src/pages/FeedPage.test.tsx` (US6.1, US6.2; FR-040, R-8): «Показать ещё» — следующие 50, на последней странице кнопки нет; запись, пришедшая второй раз, показана один раз — последним вхождением. Тест падает · `test-engineer`

### Implementation for User Story 6

- [x] T086 [US6] Добавить условие срока с аргументом `now` в страницу и счётчик `apps/api/src/modules/feed/repository.ts` (FR-041, R-8, R-9). Тест T081 зелёный · `backend-dev`
- [x] T087 [US6] Создать `apps/api/src/modules/feed/purge.ts` (R-11, ADR-010): `purgeExpiredFeed` — единственный запрос без `family_id`; `trimRecipientFeed` — с `family_id` и получателем; пачки около 1 000 строк, отдельные транзакции, `statement_timeout` 5 с, `FOR UPDATE SKIP LOCKED`; остановка, когда пачка ничего не удалила (N-9); возвращают число строк. Тесты T082 и T083 зелёные, кроме запуска из роутов · `backend-dev`
- [x] T088 [US6] Создать `apps/api/src/modules/feed/maintenance.ts`: очередь получателей, одна очистка в процессе, ожидание окончания, остановка (R-11, N-4). Передать зависимостью `buildApp` в `apps/api/src/app.ts`; запускать после `COMMIT` в `apps/api/src/modules/wishes/routes.ts`, `apps/api/src/modules/wishlists/routes.ts`, `apps/api/src/modules/feed/routes.ts`; в `apps/api/src/server.ts` — запуск после `listen` и ожидание в хуке перед `pool.end()`. Тесты T082, T083, T084 зелёные · `backend-dev`
- [x] T089 [US6] Проверить ожидание очистки в тестах (R-16, «Влияние на существующие тесты»): `createTestApp` очистку не запускает; `createMaintainedApp` (`apps/api/src/test/feed-maintenance.ts`) запускает настоящую, его `close()` останавливает её и ждёт текущую пачку до закрытия пула. Прогнать весь проект `api` дважды: случайных падений нет · `test-engineer`
- [x] T090 [US6] Убрать повтор записи по `id` в `apps/web/src/pages/FeedPage.tsx` (R-8). Тест T085 зелёный · `frontend-dev`
- [x] T091 [US6] По запросу `test-engineer` временно сломать курсор в `apps/api/src/modules/feed/repository.ts`: сравнение только по времени; страница 49. Тест T080 падает; откат, `git diff` пуст · `backend-dev`

**Checkpoint**: все user stories работают; C1 — код 0

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: нефункциональные требования, гейты, документы, выпуск

- [x] T092 Добавить проверку доступности в `e2e/feed.spec.ts` (SC-011, N-UX-02): `/feed` с записями каждого вида и пустая — 0 нарушений WCAG 2.1 AA; ссылки и «Показать ещё» доступны с клавиатуры. 51 запись не создаётся: `nextCursor` подменяет `page.route`, запрос следующей страницы до API не доходит (R-17) · `test-engineer`
- [x] T093 Добавить проверку 360 px в `e2e/feed.spec.ts` для `ru` и `en` (US1.8; SC-010, N-UX-01, P-18): название из 200 символов и на иврите, счётчики F14 и F15 и переключатель профиля F8 — без горизонтальной прокрутки; подписи в одну строку, элементы не пересекаются. Данные — один набор на оба языка (R-17). Переключатель у admin появляется подменой ответа CH-1 `GET /api/family/children` через `page.route`: добавлен ребёнок с именем 80 символов и управляющим admin, форма — по контракту F8 (R-19, п. 17). Счётчик F15 у admin — так же, подменой ответа RM-1 `GET /api/reminders`: одно напоминание, форма — по контракту F15 (R-19, п. 17). Это проверка вёрстки, а не прав F8 и напоминаний F15; ребёнок не выбирается, независимость счётчиков (FR-030) проверяет T061. Подменой ответа FD-1 добавлены два случая: пакет с тремя длинными названиями и «изменено» с несколькими вишлистами · `test-engineer`
- [x] T094 [P] Дополнить `apps/api/src/performance.test.ts` (SC-009, N-PERF-01, R-10): 30 профилей, у получателя 20 000 строк (10 000 записей), желание в 50 вишлистах × 29 получателей; по 50 одновременных запросов. p95 FD-1, FD-2 ≤ 300 мс; FD-3, W-4, W-5, L-7, L-8, L-12 ≤ 500 мс; отдельно — W-4 при идущей очистке. Ещё два замера: (1) SR-5 — W-5 и L-8 желания с историей ленты за 90 дней, ≤ 500 мс (разовый замер `backend-dev`: W-5 желания со 137 800 строками истории — 50 вишлистов × 29 получателей, правка каждый день — около 2 с, основное — `UPDATE` с фиксацией названия; решение по порогу принимает человек по числам T094 и T095); (2) SR-2 — пачка до 60 одновременных W-4 одного пользователя на одно желание и параллельный запрос другой семьи: время обоих и число `500`, без порога, для решения человека. На пользователя — ≤ 60 запросов в минуту к роуту вместе с прогревом, каждый ответ успешен: иначе измеряется `429` · `test-engineer`
- [x] T095 Запустить `RUN_PERF=1 pnpm vitest run --project api performance` (`apps/api/src/performance.test.ts`), числа — в отчёт и `specs/009-updates-feed/research.md`, R-10, через `architect`. Порог превышен — вопрос оркестратору. Числа SR-2 — в RK-6, решение принимает человек · `test-engineer`
- [x] T096 [P] Обновить `docs/domain-model.md`: FeedEntry — строка на получателя, удаляется и с WishlistShare (D-29, ADR-010); статусы F14 — в `docs/plan.md` и `docs/README.md` · `architect`
- [x] T097 Обновить `CLAUDE.md`: модуль `feed`, таблицы и миграции, `packages/shared/src/feed`, `api/feed.ts`, `FeedPage`, `FeedEntryRow`; «Тесты» — фабрики ленты (`createFeedEntry`, `setFeedMark`, `ageFeed`), помощники API `apps/api/src/test/feed-requests.ts` (запросы FD-1, W-4, W-5, L-5, L-7, L-8, L-12, L-13, строки ленты) и `apps/api/src/test/race.ts` (шаги гонок поверх `tx-gate.ts`), таблицы `wish` и `feed_entry` в `apps/api/src/test/settings-probe.ts`, помощник web `apps/web/src/test/feed.ts`, ожидание очистки, проект Playwright `feed` (`setup` → `access` → `children` → `feed`) и причина; вишлисты admin открывают только `e2e/children.spec.ts` и `e2e/feed.spec.ts`, в `chromium` это ЗАПРЕЩЕНО; расход W-4, W-5, L-7, L-8, FD-1; «Состояние» · `architect`
- [x] T098 Сверить миграции в `apps/api/drizzle` с `origin/main` (P-17): · оркестратор, `backend-dev`
  - Оркестратор: `git fetch origin`; новых миграций в `origin/main` нет — задача закрыта. Есть — rebase; конфликты разрешает владелец зоны, в `apps/api/drizzle` — `backend-dev`
  - `backend-dev`: удалить обе миграции F14 и сгенерировать заново через `pnpm db:generate`, дописать `INSERT` отметок (T014); удалить строки прежних миграций F14 из `drizzle.__drizzle_migrations` обеих БД своего worktree или пересоздать БД (P-28, C4). Тесты T012 и T069 зелёные
  - Оркестратор: принять отчёт, перейти к T099
- [x] T099 Получить код 0 от `pnpm lint && pnpm typecheck && pnpm test` в корне репозитория (C1) · оркестратор
- [x] T100 Проверить, что порты 3030 и 5203 свободны (P-19); получить код 0 от `pnpm format:check && pnpm build && pnpm e2e` (C1a). JS первой загрузки из `apps/web/dist/assets` ≤ 250 КБ gzip (N-PERF-03). Фактический расход лимитов сверить с R-17 `specs/009-updates-feed/research.md`: W-4, W-5, L-5, L-7, L-8, L-12, L-13, FD-1, FD-3 не достигают 60 в минуту и при повторе CI · оркестратор
- [x] T101 Организовать ручной проход `specs/009-updates-feed/quickstart.md`, шаги 1–22, до финального ревью (P-14); находки закрыты. Выполнен 2026-12-25 агентом-оркестратором по поручению владельца (P-36), коммит `15e625c`, после T102 и T103: отступление от P-14. Находок в продукте нет; Safari не проверен. Итог — `quickstart.md`, «Итог ручного прохода» · оркестратор
- [x] T102 Финальное ревью всего диффа против `origin/main` (гейт 3): `apps/api/src/modules/feed/`, в том числе `purge.ts` и границы исключения ADR-010, FD-1…FD-3, лимиты, блокировки, миграции; critical и high закрыты · `security-reviewer`
- [x] T103 Ревью всего диффа против `origin/main` (гейт 3): соответствие `specs/009-updates-feed/spec.md`, контракту и `CLAUDE.md`; находки закрыты · `reviewer`
- [x] T103-1 Удалить из `apps/api/src/authz/selected-profile.test.ts` блок «F8 T009 lockSelectedProfile» и ставшие лишними импорты, типы и помощники (M-1); название внешнего блока и комментарий — без `lockSelectedProfile`. Тесты `resolveSelectedProfile` и T010 не меняются. Покрытие случаев — `research.md`, «Финальное ревью» · `test-engineer`
- [x] T103-2 Удалить `lockSelectedProfile` и лишние импорты из `apps/api/src/authz/selected-profile.ts` (M-1), после T103-1. `applyLockLimits` и `restoreStatementTimeout` остаются: их используют другие транзакции. Поиск `lockSelectedProfile` по `apps/api/src` после T103-3 и T103-4 пуст · `backend-dev`
- [x] T103-3 [P] Исправить тексты о блокировке L-12 (L-1): комментарии и название T049 (a) в `apps/api/src/modules/children/manager.test.ts`, комментарий в `apps/api/src/modules/wishlist-access/child-share.test.ts` — `FOR NO KEY UPDATE` через `lockOwnerProfile` (R-3). Утверждения тестов не меняются · `test-engineer`
- [x] T103-4 [P] Исправить комментарии о блокировке L-12 (L-1): `apps/api/src/modules/children/repository.ts` (CH-4), `apps/api/src/db/lock-limits.ts`. Код не меняется · `backend-dev`
- [x] T103-5 Изменить ожидания `apps/api/src/modules/feed/merge.test.ts` (L-4): `delete` у `mergeRemoved` — список `entryId`; набор случаев прежний. Тест падает · `test-engineer`
- [x] T103-6 Вернуть из `mergeRemoved` в `apps/api/src/modules/feed/merge.ts` только `entryId`, поправить `apps/api/src/modules/feed/record.ts`, удалить `FeedRowKey` (L-4). Условие удаления в БД — прежнее: область, желание, вишлисты. Тест T103-5 зелёный · `backend-dev`

### Решения пользователя 2026-12-25

RK-5…RK-8, SC-009, QR-1. Порядок — по номерам; T103-7…T103-19 выполняются до T104. T103-18 и T103-19 — до замера T103-16 и закрытия T103-17. T099 и T100 после них повторяет T105.

- [x] T103-7 Дополнить тест `apps/api/src/modules/feed/limit.test.ts` (FR-044, US2.14, R-13, RK-5, RK-7): · `test-engineer`
  - L-12, L-13 и FD-3: 61-й запрос — `429` с `Retry-After`, доступы, лента и отметка прежние; через минуту — успех; у другого пользователя — успех; счётчик каждого роута свой; ребёнок и управляющий у L-12 и L-13 — один счётчик
  - порядок отказов — `contracts/api.md`: `403 ORIGIN_NOT_ALLOWED` и `400` лимит не расходуют, `404` расходует
  - утверждение T048 «у L-12 и FD-3 лимита нет» заменяется: `max` 60, хранилище ≥ 100 000; для FD-2 остаётся. Это новое требование, а не ослабление (C11)
  - комментарий «Расход лимитов» в `e2e/feed.spec.ts`: у FD-3, L-12 и L-13 лимит есть, числа — R-17. Сценарии не меняются
  - Тест падает
- [x] T103-8 Поставить `limitFeedRouteByUser()` L-12 и L-13 в `apps/api/src/modules/wishlist-access/routes.ts` и FD-3 в `apps/api/src/modules/feed/routes.ts`; обновить комментарии о лимитах там же и в `apps/api/src/plugins/rate-limit.ts` (FR-044, R-13). Тест T103-7 зелёный; тесты F5, F8 и F15 с L-12 и L-13 зелёные без правок · `backend-dev`
- [x] T103-9 Написать тесты очереди (FR-045, US2.15, R-20, SR-2): · `test-engineer`
  - `apps/api/src/modules/feed/change-queue.test.ts`, без БД: не больше двух задач пользователя; FIFO; другой пользователь не ждёт; ошибка задачи освобождает место; истечение срока отклоняет только своего ожидающего, его задача не вызвана; `close()` отклоняет ожидающих и новые вызовы, начатые завершаются; после окончания записей и таймеров нет; значения по умолчанию — 2 и 10 с
  - `apps/api/src/modules/feed/change-queue-routes.test.ts`, через роуты: две операции из W-4, W-5, L-7, L-8 стоят на блокировке, третья того же пользователя не начинает транзакцию и не берёт соединения пула; ребёнок и управляющий — одна очередь; изменение другого пользователя, L-12, L-13 и FD-3 того же — вне очереди
  - истечение (`feedLimits.queueWaitMs`) — `500`, данные и лента прежние, повтор — успех; ожидание в очереди дольше `lockBudgetMs` — успех: бюджет R-3 начинается после очереди
  - `401` и `403` — без ожидания; текст ошибки в журнале — без данных пользователя (C14)
  - остановка: сервер слушает порт, `app.close()` при ожидающем изменении — ответ `500` до хука `onClose`, начатое изменение сохранено
  - Тесты падают
- [x] T103-10 Создать `apps/api/src/modules/feed/change-queue.ts` (`createChangeQueue`, `CHANGES_PER_USER`, `CHANGE_QUEUE_WAIT_MS`); создать очередь и хук `preClose` в `apps/api/src/app.ts`; обернуть W-4, W-5 в `apps/api/src/modules/wishes/routes.ts` и L-7, L-8 в `apps/api/src/modules/wishlists/routes.ts` сразу после `assertCan`, вместе с `resolveSelectedProfile`; `queueWaitMs` — в `FeedLimits` (`apps/api/src/modules/feed/record.ts`) (FR-045, R-20). Тесты T103-9 зелёные, весь проект `api` зелёный · `backend-dev`
- [x] T103-11 Изменить `apps/api/src/performance.test.ts` (SC-009, N-PERF-01, R-10): · `test-engineer`
  - предельный объём — W-4 (новая запись, дополнение, при идущей очистке), W-5, L-7 по 1 450 строк: порог p95 3 с; названия тестов — с новым порогом. Основание — решение пользователя 2026-12-25 (C11)
  - обычный объём, новый блок: 10 семей × 30 профилей, 50 владельцев по 500 желаний; желание в 2 вишлистах × 29 получателей, история — одна запись; 50 одновременных W-4 (новая запись и дополнение), W-5, L-7 с 2 желаниями — по 58 строк, p95 ≤ 500 мс
  - FD-1, FD-2, FD-3, L-8, L-12 и L-8 с историей — пороги прежние
  - W-5 с историей 130 500 строк (RK-8): без порога, все `204`, время — в вывод
  - SR-2: p95 W-1 другой семьи при пачках 10, 30 и 60 — ≤ 300 мс (US2.15); время пачки и число `500` — в вывод, без порога
- [x] T103-12 Повторить T095 на тихой машине (P-35): `RUN_PERF=1 pnpm vitest run --project api performance`. Числа — в `specs/009-updates-feed/research.md`, R-10 и RK-6, через `architect`; T095 закрывается вместе с этой задачей. Порог превышен — вопрос оркестратору, порог не меняется · `test-engineer`
- [x] T103-13 Ревью изменений T103-7…T103-12 (гейт 3): очередь R-20 — ключ, обход через `X-Profile-Id`, утечка мест и памяти, истечение, остановка; место относительно `assertCan` (C19); лимиты L-12, L-13, FD-3; остаток RK-6. Critical и high закрыты · `security-reviewer`
  - Находки QR-1…QR-4 — `research.md`, «Ревью очереди и лимитов (T103-13)». Решения 2026-12-25: QR-1 и граница SC-009 — T103-14…T103-17; QR-2 — код не меняется
- [x] T103-14 Дополнить тесты для L-5, L-12, L-13 (FR-044, FR-045, R-3, R-13, R-20, QR-1): · `test-engineer`
  - `apps/api/src/modules/feed/change-queue-routes.test.ts`: L-5, L-12, L-13 — в наборе изменений: третье ждёт без соединения, ребёнок и управляющий — одна очередь, истечение — `500` и данные прежние, повтор — успех, `401` и `403` — без ожидания, место освобождается
  - «вне очереди» у того же пользователя остаётся только FD-3. Утверждение о L-12 и L-13 меняется вслед за FR-045, это не ослабление (C11)
  - `apps/api/src/modules/feed/limit.test.ts`: L-5 — 61-й запрос `429` с `Retry-After` и до `401`, вишлист на месте; через минуту — успех; свой счётчик, ребёнок и управляющий — один; `404` лимит расходует
  - `apps/api/src/modules/feed/record-limits.test.ts`: L-5 ждёт строку вишлиста дольше бюджета — `500`, вишлист, доступы и лента на месте, повтор — `204`; предел снят до `DELETE`: `statement_timeout` в каскаде равен пределу соединения
  - циклы L-5 в тестах API: 60 и больше от одного пользователя в минуту нет (R-16)
  - комментарий «Расход лимитов» в `e2e/feed.spec.ts`: 8 × L-5 (R-17). Сценарии не меняются
  - Тесты падают
- [x] T103-15 Провести L-12, L-13 (`apps/api/src/modules/wishlist-access/routes.ts`) и L-5 (`apps/api/src/modules/wishlists/routes.ts`) через `changeQueue.run` (FR-044, FR-045, R-3, R-13, R-20). Тесты T103-14 зелёные, весь проект `api` зелёный · `backend-dev`
  - вызов — сразу после `assertCan`, внутри — `resolveSelectedProfile`; очередь передаётся в `wishlistAccessRoutes` в `apps/api/src/app.ts`
  - L-5: `limitFeedRouteByUser()`; `deleteWishlist` в `apps/api/src/modules/wishlists/repository.ts` — транзакция с `lockBudget`: вишлист области `FOR UPDATE`, снятие предела, `DELETE`
  - комментарии — там же, в `apps/api/src/modules/feed/change-queue.ts` и `apps/api/src/plugins/rate-limit.ts`
- [x] T103-16 Изменить `apps/api/src/performance.test.ts` и повторить замер на тихой машине (SC-009, US2.15, P-35): · `test-engineer`
  - W-4, 290 строк: порог p95 1 с вместо «без порога»
  - SR-2: W-1 другой семьи ≤ 300 мс и при пачках L-12 и L-13
  - новый замер: два долгих W-4 или W-5 вместе с пачкой L-12, L-13 или L-5 того же пользователя — W-1 другой семьи ≤ 300 мс; время пачки и число `500` — в вывод
  - QS-2: L-5 вишлиста с историей 130 500 строк (50 желаний × 29 получателей × 90 записей), запросы по одному — без порога; все `204`, время — в вывод и в `research.md`, R-3 и R-10
  - необязательно: L-4, L-14, L-15 вместе с долгими L-7 — без порога, риск RK-9 принят
  - числа — в `specs/009-updates-feed/research.md`, R-10 и RK-6, через `architect`. Порог превышен — вопрос оркестратору, порог не меняется
- [x] T103-17 Ревью изменений T103-14…T103-16, T103-18 и T103-19 (гейт 3): место L-5, L-12, L-13 относительно `assertCan` (C19), обход очереди, лимит и предел L-5, остаток R-20. Critical и high закрыты · `security-reviewer`
  - Находки QS-1, QS-2 и замечание об EV-5 — `research.md`, «Ревью L-5, L-12, L-13 (T103-17)». QS-1 — T103-18, T103-19; QS-2 — T103-16
- [x] T103-18 Дополнить тесты L-5 против CH-4 (FR-014, R-3, S-5, S-7, QS-1): · `test-engineer`
  - `apps/api/src/modules/feed/child-profile.test.ts`: CH-4 перед `COMMIT`, L-5 прежнего управляющего ждёт — `200` и `404`, вишлист, доступы и лента на месте; смена управляющего отменена — L-5 `204`
  - там же: L-5 ждёт строку вишлиста, CH-4 ждёт L-5 — `204` и `200`, без `40P01`
  - `apps/api/src/modules/feed/record-limits.test.ts`: L-5 ждёт строку владельца дольше бюджета — `500`, данные на месте, повтор — `204`; ожидание строк владельца и вишлиста — один бюджет
  - Тесты падают
- [x] T103-19 Вызвать `lockOwnerProfile(tx, scope, 'share')` первой блокировкой `deleteWishlist` в `apps/api/src/modules/wishlists/repository.ts`, под тем же `lockBudget`, до строки вишлиста `FOR UPDATE` (R-3, S-5, QS-1). Комментарии — там же и в `apps/api/src/authz/selected-profile.ts`. Тесты T103-18 зелёные, весь проект `api` зелёный · `backend-dev`

### Гейты и выпуск

- [x] T104 Выполнить `/verify-spec` по `specs/009-updates-feed/spec.md` (гейт 2): каждый FR и SC подтверждён тестом · оркестратор
- [x] T105 Повторить C1 и C1a в корне репозитория после правок ревью, если код менялся после T099 и T100 · оркестратор
- [x] T106 До выпуска получить от владельца по Railway (R-19, пункты 14 и 15): `SHOW track_activities` — `on`; размер тома PostgreSQL и занятое место — свободно больше 2,9 ГБ либо человек принял меньшее с наблюдением. `architect` записывает размер тома в `docs/adr.md`, ADR-002 (C22) · оркестратор
- [x] T107 Записать F14 в `docs/process-log.md`; Status `Implemented` в `specs/009-updates-feed/spec.md`; передать F6 проверку AC-11 и US2.13 с бронью; отдельными задачами вне F14 — общая проверка курсора (L-5) и обработчик `pool.on('error')` в `apps/api/src/db/client.ts` · `architect`
- [x] T108 Подготовить PR по `.claude/skills/release/SKILL.md`: `git fetch origin main` непосредственно перед push (P-29); RK-5…RK-12 решены 2026-12-25; в описании — ADR-010, RK-1…RK-4, RK-8, RK-9 (L-4, L-14, L-15 вне очереди), RK-10 (W-4 задерживают E-12), RK-11 (каскад L-5 без предела времени), RK-12 (ожидания без очереди и предела), остаток RK-6, остаток N-3 и том 500 МБ (P-5). Push и PR — только с согласия человека; merge — после зелёного CI. PR #25 смержен 2026-12-25 (`0c4a29c`), CI на `24ad89f` зелёный (run 51765495526) · оркестратор

---

## Dependencies & Execution Order

| Фаза            | Зависит от     | Порядок внутри                                                                                                                                                                                                                                                 |
| --------------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Setup        | Merge F8 и F15 | T001 → T002 → T003; блокирует всё                                                                                                                                                                                                                              |
| 2. Foundational | 1              | Тест → реализация в каждой паре; T013 → T014 → T015; T005, T014 → T007                                                                                                                                                                                         |
| 3. US1 (P1)     | 2              | T031 → T032 → T033 → T034; T035 → T036; T037, T038 → T039 → T040 → T041 → T042                                                                                                                                                                                 |
| 4. US2 (P1)     | 3              | Тесты → T051 → T052, T053 → T054 → T055 → T055-1 → T055-2; T055-3 → T055-4; T055-5 → T055-6                                                                                                                                                                    |
| 5. US3 (P2)     | 4              | T063 → T064; T065 → T066; затем T067                                                                                                                                                                                                                           |
| 6. US4 (P2)     | 5              | T071, T072 → T073; счётчик — из US3                                                                                                                                                                                                                            |
| 7. US5 (P2)     | 4              | Счётчик в US5.2 и US5.5 — из US3                                                                                                                                                                                                                               |
| 8. US6 (P3)     | 5, 6           | T086 → T087 → T088 → T089 → T091                                                                                                                                                                                                                               |
| 9. Polish       | 5–8            | T094 → T095; T098 → T099 → T100 → T101 → T102, T103 → T103-1 → T103-2; T103-3, T103-4; T103-5 → T103-6; T103-7 → T103-8 → T103-9 → T103-10 → T103-11 → T103-12 → T103-13 → T103-14 → T103-15 → T103-18 → T103-19 → T103-16 → T103-17 → T104 → T105 → T106–T108 |

- US3–US6 меняют общие файлы: `repository.ts`, `FeedPage.tsx`, `FeedEntryRow.tsx`. Выполняются волнами «тесты → реализация → e2e», один агент на зону (P-7): волна A — US3 и US4, волна B — US5 и US6.
- e2e-задачи T042, T054, T067, T073, T079, T092, T093 меняют один файл: только последовательно.

## Parallel Examples

| Группа              | Задачи                                                                    | Условие                                      |
| ------------------- | ------------------------------------------------------------------------- | -------------------------------------------- |
| Основа, тесты       | T004 (`architect`) и T006, T008, T010, T012, T016, T018 (`test-engineer`) | Разные файлы                                 |
| US1, тесты          | T020–T030                                                                 | Разные файлы; тесты API запускает один агент |
| US1, реализация     | T031–T036 (`backend-dev`) и T037–T041 (`frontend-dev`)                    | Контракт T005 готов                          |
| US2, тесты          | T043–T050                                                                 | Разные файлы                                 |
| Волна A, реализация | T063, T064, T071 (`backend-dev`) и T065, T066, T072 (`frontend-dev`)      | После тестов US3 и US4                       |
| Волна B, реализация | T086–T088 (`backend-dev`) и T077, T090 (`frontend-dev`)                   | После тестов US5 и US6                       |
| Polish              | T094, T096                                                                | Разные файлы                                 |

## Implementation Strategy

### MVP

1. Фазы 1 и 2.
2. US1 и US2 вместе: 55 задач, T001–T055. Лента видна только получателю, частота ограничена; счётчика, открытий и очистки ещё нет.
3. Стоп: C1, ревью `security-reviewer`, демонстрация владельцу.

### Далее

1. Волна A: US3 и US4.
2. Волна B: US5 и US6.
3. Polish. PR один на фичу. MVP отдельно не выпускается: без US6 хранимое не удаляется (FR-041, ADR-010).

## Покрытие требований

Таблица называет тесты и реализацию. Временные поломки T052, T053, T078, T091 и гейты фазы 9 в ней не указаны.

| Требование | Задачи                                               |
| ---------- | ---------------------------------------------------- |
| FR-001     | T028, T029, T037, T040, T041                         |
| FR-002     | T021, T031, T033, T042                               |
| FR-003     | T004, T021, T027, T031, T032, T039, T042             |
| FR-004     | T021, T027, T031, T032, T033, T039, T042             |
| FR-005     | T021, T032, T033                                     |
| FR-006     | T004, T021, T027, T035, T039                         |
| FR-007     | T022, T031, T035                                     |
| FR-008     | T027, T035, T039, T042                               |
| FR-009     | T020, T028, T040                                     |
| FR-010     | T035, T043, T054                                     |
| FR-011     | T034, T043, T044, T054                               |
| FR-012     | T014, T044, T054, T075                               |
| FR-013     | T012, T014, T044                                     |
| FR-014     | T008, T009, T035, T043, T045, T047                   |
| FR-015     | T008, T009, T023, T036, T043, T049, T054             |
| FR-016     | T035, T047, T059                                     |
| FR-017     | T004, T005, T046, T075                               |
| FR-018     | T004, T005, T046; данные о бронях — F6               |
| FR-019     | T057                                                 |
| FR-020     | T046; с бронью — F6                                  |
| FR-021     | T057, T064                                           |
| FR-022     | T068, T070, T071, T072, T073                         |
| FR-023     | T068                                                 |
| FR-024     | T014, T069, T071                                     |
| FR-025     | T056, T061, T063, T064, T066, T067                   |
| FR-026     | T056, T057, T062, T063, T068, T069                   |
| FR-027     | T057, T060, T062, T063, T064, T065, T066, T067       |
| FR-028     | T018, T019, T028, T035, T057, T058, T060, T063, T065 |
| FR-029     | T056, T063, T074, T083                               |
| FR-030     | T061, T066                                           |
| FR-031     | T006, T007, T031, T074                               |
| FR-032     | T006, T007, T031, T074                               |
| FR-033     | T006, T007, T031, T074                               |
| FR-034     | T006, T007, T031, T069, T074                         |
| FR-035     | T006, T007, T031, T035, T074, T076, T077, T079       |
| FR-036     | T006, T007, T031, T074                               |
| FR-037     | T006, T007, T031, T035, T074, T076, T077, T079       |
| FR-038     | T006, T007, T031, T035, T074, T075                   |
| FR-039     | T006, T007, T031, T074                               |
| FR-040     | T020, T028, T035, T038, T040, T080, T085, T090       |
| FR-041     | T081, T082, T083, T084, T086, T087, T088             |
| FR-042     | T030, T037, T076, T077                               |
| FR-043     | T027, T039, T070, T072                               |
| FR-044     | T048, T050, T051, T103-7, T103-8, T103-14, T103-15   |
| FR-045     | T103-9, T103-10, T103-11, T103-14, T103-15, T103-16  |
| SC-001     | T042, T061, T066, T067                               |
| SC-002     | T021, T025, T074                                     |
| SC-003     | T023, T043, T045, T047                               |
| SC-004     | T044, T054                                           |
| SC-005     | T022, T046, T075; данные о бронях — F6               |
| SC-006     | T056, T057, T060, T067                               |
| SC-007     | T006, T074                                           |
| SC-008     | T080, T081, T085                                     |
| SC-009     | T094, T095, T103-11, T103-12, T103-16                |
| SC-010     | T093                                                 |
| SC-011     | T092                                                 |
| SC-012     | T030                                                 |

| Сценарий | Задачи                            |
| -------- | --------------------------------- |
| US1.1    | T021, T027                        |
| US1.2    | T021, T027                        |
| US1.3    | T021                              |
| US1.4    | T021, T027                        |
| US1.5    | T022                              |
| US1.6    | T021                              |
| US1.7    | T028                              |
| US1.8    | T030, T093                        |
| US1.9    | T027                              |
| US2.1    | T043                              |
| US2.2    | T049                              |
| US2.3    | T043                              |
| US2.4    | T043                              |
| US2.5    | T044                              |
| US2.6    | T044                              |
| US2.7    | T044                              |
| US2.8    | T045                              |
| US2.9    | T046                              |
| US2.10   | T057                              |
| US2.11   | T047                              |
| US2.12   | T047                              |
| US2.13   | T046; с бронью — F6               |
| US2.14   | T048, T103-7, T103-14             |
| US2.15   | T103-9, T103-11, T103-14, T103-16 |
| US3.1    | T061                              |
| US3.2    | T057, T062                        |
| US3.3    | T062                              |
| US3.4    | T056                              |
| US3.5    | T056, T061                        |
| US3.6    | T056                              |
| US3.7    | T057                              |
| US3.8    | T060                              |
| US3.9    | T057                              |
| US4.1    | T068, T070                        |
| US4.2    | T068                              |
| US4.3    | T068                              |
| US4.4    | T069                              |
| US4.5    | T069                              |
| US5.1    | T074                              |
| US5.2    | T074                              |
| US5.3    | T074                              |
| US5.4    | T074                              |
| US5.5    | T074, T076                        |
| US5.6    | T074                              |
| US5.7    | T074, T076                        |
| US5.8    | T074                              |
| US5.9    | T074                              |
| US5.10   | T074                              |
| US5.11   | T074                              |
| US5.12   | T074                              |
| US6.1    | T080, T085                        |
| US6.2    | T080, T085                        |
| US6.3    | T081                              |
| US6.4    | T083                              |

| Тест R-16, находка или ограничение                 | Задачи                                        |
| -------------------------------------------------- | --------------------------------------------- |
| Объединение, R-4                                   | T006, T074                                    |
| Права, гость, другая семья, чужой курсор           | T008, T023, T043, T045, T059                  |
| Состав ответа, разные `id`                         | T046                                          |
| Частичный отзыв                                    | T075                                          |
| Гонки и удаления R-3                               | T024, T047                                    |
| Каскады                                            | T012, T044, T047                              |
| S-1, S-2, D-09                                     | T012, T022, T056                              |
| S-3, очистка по сроку                              | T082                                          |
| S-4, FR-044, лимит                                 | T048, T050                                    |
| S-5, смена управляющего                            | T010, T047, T103-18, T103-19                  |
| S-6, S-8, L-12                                     | T024                                          |
| S-7, N-5, предел ожидания                          | T016, T025                                    |
| N-1, N-3, N-6, метка и `asOf`                      | T018, T025, T057, T058                        |
| N-2, RK-3, предел 20 000 строк                     | T083                                          |
| N-4, старт и остановка                             | T084                                          |
| N-7, W-4 против L-5                                | T024, T031                                    |
| N-8, предел L-12                                   | T025, T034                                    |
| Q-101, L-13 против удаления профиля и предел       | T010, T011, T024, T025, T034, T047, T052      |
| N-9, остановка очистки                             | T082, T083, T087                              |
| SR-3, смена пользователя в соседней вкладке        | T055-1, T055-2, T060, T061, T062, T065, T066  |
| SR-4, `HEAD`                                       | T055-3, T055-4, T059, T064                    |
| SR-5, чтение истории при исчезновении              | T055-5, T055-6, T094                          |
| SR-1, RK-5, лимит L-12 и L-13                      | T103-7, T103-8                                |
| SR-2, RK-6, очередь изменений                      | T094, T095, T103-9, T103-10, T103-11, T103-12 |
| RK-8, W-5 с длинной историей                       | T094, T095, T103-11, T108                     |
| M-1, L-1, прежняя блокировка F8                    | T103-1, T103-2, T103-3, T103-4                |
| L-4, результат `mergeRemoved`                      | T103-5, T103-6                                |
| FS-1, RK-7, лимит FD-3                             | T103-7, T103-8                                |
| QR-1: очередь, лимит и предел L-5                  | T103-14, T103-15, T103-16, T103-17            |
| Граница SC-009, 290 строк                          | T103-16                                       |
| QS-1, L-5 против CH-4                              | T103-17, T103-18, T103-19                     |
| QS-2, RK-11, каскад L-5 с длинной историей         | T103-16, T103-17                              |
| QR-2, известное поведение                          | —                                             |
| QR-3, известное поведение                          | —                                             |
| RK-9, RK-10 (QR-4), принятые риски                 | T103-13, T108                                 |
| RK-12, ожидания без очереди и предела              | T103-17, T108                                 |
| Откат при ошибке ленты                             | T025                                          |
| Изоляция FD-2, FD-3, тело, `X-Profile-Id`          | T047, T057, T059                              |
| `Origin` у FD-3                                    | T057                                          |
| Разметка в названии                                | T027                                          |
| Выпуск, ответы владельца                           | T057, T069                                    |
| Web: ошибка FD-1, поздний FD-2, смена пользователя | T049, T060                                    |
| Влияние на существующие тесты                      | T025, T029, T061, T089                        |
| RK-1…RK-4, RK-8…RK-12, остатки N-3 и RK-6 в PR     | T108                                          |
