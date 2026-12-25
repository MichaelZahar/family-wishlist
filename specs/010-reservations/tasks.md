---
description: 'Task list for F6 · Бронирование'
---

# Tasks: F6 · Бронирование

**Input**: Design documents from `/specs/010-reservations/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/api.md, quickstart.md; утверждены владельцем 2026-12-24

**Tests**: обязательны. Конституция, принцип III: тест пишется первым и сначала падает.

**Organization**: задачи сгруппированы по user stories спеки. Обозначения: `SH-3`, `L-16`, `RS-n`, `G-n` — роуты из `contracts/api.md`; `R-n` — решения из `research.md`; `S-n` — находки ревью плана; `I-n` — инварианты из `data-model.md`; `РК-n` — принятые риски; `AC-n` — acceptance criteria брифа; `USn.m` — сценарий m истории n. Пути `reservations/…` и `public/…` в тексте задач — внутри `apps/api/src/modules/`.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: можно выполнять параллельно (другие файлы, нет зависимости от незавершённых задач)
- **[Story]**: user story спеки (US1…US7)
- Выполненная задача отмечается `[x]` в нижнем регистре (C23)

## Правила выполнения

**Проверки**:

- Перед завершением каждой фазы: `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1). `pnpm test:api:sharded` заменяет проект `api` только вместе с `pnpm vitest run --project web --project shared --project scripts` (P-39).
- Тест раньше реализации: ошибка `tsc` или импорта от ещё не созданного модуля считается падением. Задача теста завершена, когда падают только её новые тесты и ошибки — только от ещё не созданных модулей. Заглушки НЕ создаются (P-26).
- Отсутствующий роут отвечает `404`: тест, который ждёт `404`, рядом ДОЛЖЕН показать успех того же запроса у субъекта с правом. Иначе он зелёный до реализации.
- Реализация уже есть (US2, US7) — падение подтверждается временной поломкой: делает и откатывает владелец зоны по запросу `test-engineer`, `git diff` после отката пуст (P-8, P-10). Поломки — отдельные задачи: T040, T041, T085, T086.
- e2e, a11y, 360 px и производительность пишутся после реализации волной «тесты → реализация → e2e» (P-7). Отчёт e2e называет тест API или web, который подтверждает то же поведение падением (P-33).
- Прежний тест меняется только по `research.md`, R-15: новое ожидание точное, не слабее прежнего (C11).

**Код**:

- Права — только `apps/api/src/authz/policy.ts` (C12). Порядок отказов — `contracts/api.md`, «Порядок отказов» (C19).
- Каждый запрос к БД фильтруется по `family_id` (C5). Данных о бронях нет у владельца (C13); имени гостя, токенов, email и cookie нет в журнале (C14).
- `reservation` читают только `apps/api/src/modules/reservations` и роуты G-2…G-5 (I-6). Схемы и ответы прежних роутов не меняются (R-5).
- Контракт меняет только T005; расхождение с `contracts/api.md` — стоп и вопрос человеку (C3).
- Миграции — только `pnpm db:generate`, после сверки с `origin/main`; ручная правка SQL ЗАПРЕЩЕНА (P-17, P-28).
- Ключи i18n добавляет T021 — все сразу, в `ru.json` и `en.json` (C15).

**Облачный контейнер**:

- `pnpm wt:new` не используется: контейнер один, БД одна. Проект `api`, `pnpm test:api:sharded` и `pnpm e2e` запускает один агент за раз. [P] у тестов API разрешает писать файлы параллельно, но не запускать.
- Окружение (Node.js 26, Postgres 17) готовит `./scripts/cloud-setup.sh`; после паузы сессии скрипт запускается снова.
- Hooks `.claude/settings.json` не работают. Каждый агент перед отчётом сам запускает `pnpm exec prettier --write <свои файлы>`, `pnpm lint`, `pnpm typecheck` и сам соблюдает запреты `guard-files.mjs`: `.env*` и миграции из git не правятся. Исключение — миграции F6, которых нет в `origin/main`: T094 удаляет их и создаёт заново; ручная правка SQL запрещена и там. `--no-verify` ЗАПРЕЩЁН (C25).
- Коммиты делает оркестратор, не реже раза за фазу. PR — только по явной команде владельца.

**e2e**:

- Все e2e F6 — в `e2e/reservations.spec.ts`, `test.describe.serial`, проект `reservations`; удаление данных — в `finally`. Аккаунты — таблица R-16; `emptyPoolMember` вишлистов НЕ получает.
- Расход за прогон: 0 × E-1, E-10, B-1, W-6, RM-2; ≤ 3 × L-14; ≤ 28 × G-1…G-5; ≤ 4 × G-3 на ссылку. Доли — в задачах; комментарий «Расход лимитов» — в каждом сценарии (P-22).
- Перед каждым запуском e2e порты `API_PORT` и `WEB_PORT` свободны (P-19).

## Исполнители

Оркестратор — главная сессия. У задачи один исполнитель (конституция VII).

| Агент               | Задачи                                                                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `architect`         | T002, T005, T092, T103                                                                                                                                   |
| `test-engineer`     | T003, T004, T008, T011, T012, T014, T016, T018, T020, T022–T028, T033–T039, T042, T044–T054, T060–T063, T066–T070, T073–T077, T082–T084, T087–T090, T095 |
| `backend-dev`       | T006, T009, T010, T013, T015, T029, T030, T040, T055, T056, T064, T071, T078, T079, T085, T094                                                           |
| `frontend-dev`      | T007, T017, T019, T021, T031, T032, T041, T057, T058, T059, T065, T072, T080, T081, T086, T091                                                           |
| `security-reviewer` | T043, T099                                                                                                                                               |
| `reviewer`          | T100                                                                                                                                                     |
| оркестратор         | T001, T093, T096, T097, T098, T101, T102, T104                                                                                                           |

---

## Phase 1: Setup

**Purpose**: рабочее окружение и проверенные стыки с `main`

- [x] T001 Подготовить окружение: `git fetch origin`; `main` ушёл вперёд — перебазировать `010-reservations` на `origin/main`. `scripts/cloud-setup.sh` ещё нет в `main` — взять файл из `origin/claude/project-thread-t05v2h`, в коммиты F6 не включать; к первому e2e (T033) та ветка ДОЛЖНА быть в `main`: в ней правка `playwright.config.ts` (`E2E_CHROMIUM_PATH`). Не смержена — вопрос владельцу. Запустить скрипт; `node -v` — 26, Postgres — 17. `pnpm lint && pnpm typecheck && pnpm test` — код 0 до первых изменений
- [x] T002 Сверить план с `origin/main` и записать итог в `specs/010-reservations/research.md`, R-17: смержена ли F14; последняя миграция `apps/api/drizzle` (P-17); число действий `apps/api/src/authz/policy.ts` (ожидается 24) и `ERROR_CODES` (ожидается 18); ADR-010 и ADR-011 в `docs/adr.md` не заняты другой темой; расход лимитов e2e по R-16. F14 смержена — повторить по её тестам поиск P-15 и P-21 (P-40), дополнить таблицу R-15 её тестами и роутами. Расхождение, меняющее решение, — стоп и вопрос человеку

---

## Phase 2: Foundational

**Purpose**: контракт и новый код, таблица, `authz`, правило показа, смена пользователя, очистка Sentry, ключи i18n

**⚠️ CRITICAL**: user stories не начинаются, пока фаза не завершена

### Контракт (P-30: T005–T007 — одна волна, `typecheck` зелёный после T007)

- [x] T003 [P] Написать тест `packages/shared/src/reservations/schemas.test.ts` по `contracts/api.md`, «Типы», «Ошибки валидации», «Схемы `packages/shared`» (R-5, R-6, FR-019, FR-020, FR-022, FR-040, N-SEC-03): `guestNameSchema` — 1 и 50 символов приняты, 51 — `too_big`, пустое, из пробелов и символов FR-043 F5 — `too_small`, невидимые символы удалены до проверки длины; `reservationToken` — 43 символа base64url, 42, 44 и `+` — `invalid_format`; `wishId` не uuid — `invalid_format`; варианты SH-3 по `state`, `taken` не проходит в `wishlistReservationsResponseSchema`; у `unavailable` и `deleted` нет цены, магазина, ссылки, `changed`; адреса картинки нет ни в одном варианте; лишние поля отбрасываются. Тест падает
- [x] T004 [P] Дополнить тесты кодов ошибок (FR-004; P-30, R-15): `packages/shared/src/auth/schemas.test.ts` — 19 кодов, `WISH_ALREADY_RESERVED` в перечне; `apps/api/src/plugins/errors.test.ts` — `409`; `apps/web/src/i18n/error-message.test.ts` — `errors.wishAlreadyReserved`. T002 нашла другое число кодов — прибавить 1 к нему. Тесты падают
- [x] T005 Создать `packages/shared/src/reservations/schemas.ts` с 10 схемами и типами `contracts/api.md`, «Схемы `packages/shared`», экспорт — `packages/shared/src/index.ts`; добавить `WISH_ALREADY_RESERVED` в `ERROR_CODES` `packages/shared/src/auth/errors.ts` (R-8, FR-004, FR-022, FR-040). Поля желания — из `sharedWishSchema`, имя — как `displayNameSchema`, предел 50. Тест T003 и часть T004 в `shared` зелёные
- [x] T006 Добавить `WISH_ALREADY_RESERVED` → `409` в `apps/api/src/plugins/errors.ts` (P-30, FR-004). Часть T004 в `api` зелёная
- [x] T007 Добавить `WISH_ALREADY_RESERVED` → `errors.wishAlreadyReserved` в `apps/web/src/i18n/error-message.ts` и ключ в `apps/web/src/i18n/locales/ru.json`, `apps/web/src/i18n/locales/en.json` (P-30, FR-004, FR-051). Часть T004 в `web` зелёная

### Таблица

- [x] T008 [P] Написать тест `apps/api/src/db/schema/reservation.test.ts` (прямые вставки Drizzle; `data-model.md`, I-1, I-2; D-01, D-03, D-04, D-08, D-42): вторая строка на желание отклонена; повтор `guest_token_hash` отклонён; отклонены строка без дарящего, с профилем и именем сразу, с именем без хеша или без `share_link_id`; `guest_name` 0 и 51 символ, `wish_title` 0 и 201, хеш не `^[0-9a-f]{64}$`; желание или дарящий другой семьи; удаление профиля дарящего, владельца, желания и семьи стирает строку, чужие строки остаются; мягкое удаление желания и удаление `share_link` строку не меняют (FR-003; D-09, D-41); `created_at` — до миллисекунд. Тест падает
- [x] T009 Добавить `UNIQUE (id, family_id)` в `apps/api/src/db/schema/wish.ts` и сгенерировать первую миграцию в `apps/api/drizzle` (`pnpm db:generate`; R-18). Проверить SQL: только `ADD CONSTRAINT … UNIQUE`
- [x] T010 Создать `apps/api/src/db/schema/reservation.ts`, экспорт в `apps/api/src/db/schema/index.ts` и вторую миграцию в `apps/api/drizzle`. Поля дословно по `data-model.md`: `id` `uuid` PK; `family_id` NOT NULL, тип как у `wish`; `wish_id` `uuid` NOT NULL; `reserver_profile_id` `uuid`, `guest_name` `text`, `guest_token_hash` `text`, `share_link_id` `uuid` — допускают NULL; `wish_title` `text` NOT NULL; `wish_fingerprint` `text` NOT NULL; `created_at` `timestamptz(3)` NOT NULL `DEFAULT now()`. `UNIQUE (wish_id)`, `UNIQUE (guest_token_hash)`; FK `(wish_id, family_id)` → `wish (id, family_id)`, `(reserver_profile_id, family_id)` → `profile (id, family_id)`, `family_id` → `organization (id)` — все `CASCADE`; у `share_link_id` FK нет. `CHECK`: задан ровно один из `reserver_profile_id`, `guest_name`; `guest_name`, `guest_token_hash`, `share_link_id` заданы или пусты вместе; `char_length(guest_name)` 1…50; `char_length(wish_title)` 1…200; хеши — `^[0-9a-f]{64}$`. Индекс `(family_id, reserver_profile_id, created_at DESC, id DESC)`. SQL только добавляет (N-BAK-03); `pnpm db:migrate` проходит на пустой БД и на БД с данными `main`. Тест T008 зелёный (FR-003)
- [x] T011 Дополнить `apps/api/src/test/factories.ts` и `apps/api/src/test/factories.test.ts`: `createReservation(ctx, { wish, reserver, createdAt? })`, `createGuestReservation(ctx, { wish, link, guestName })` → строка и токен (D-04, D-08); отпечаток — функцией T015. Добавить `reservation` в `ProbedTable` `apps/api/src/test/settings-probe.ts`. Проверить, что `resetDb` очищает таблицу. Выполняется после T010 и T015

### Права, отпечаток, правило показа

- [x] T012 [P] Дополнить `apps/api/src/authz/policy.test.ts` по `docs/permissions.md`, «Брони», и R-7 (FR-001, FR-002, FR-013, FR-021, FR-035, FR-036, D-05, N-SEC-01): 28 действий (число T002 + 4); четыре действия × `member`, `admin`, гость ссылки, `ReservationGuest` — таблица R-7; у гостя ссылки ровно 3 права, у `ReservationGuest` ровно 2, остальные `FORBIDDEN`; `namedReservationsOf` — `null` для `member`; `childReservations` — `null` для своего профиля; `cancellableBy` различает `admin` и `member`; области содержат `familyId`. Тест падает
- [x] T013 Дополнить `apps/api/src/authz/policy.ts` (FR-001; R-7, C12): действия `reservation.view`, `reservation.create`, `reservation.viewOwn`, `reservation.cancel`; субъект `ReservationGuest` `{ kind: 'reservationGuest', reservationId, familyId }`; брендированные области `reserverOf`, `namedReservationsOf`, `childReservations`, `cancellableBy`. Роль сравнивается только здесь. Тест T012 зелёный
- [x] T014 [P] Написать тесты `apps/api/src/modules/reservations/fingerprint.test.ts` и `apps/api/src/modules/reservations/view.test.ts` (R-2, R-11; FR-038, FR-040…FR-044, AC-6…AC-8): отпечаток известного набора зафиксирован строкой; каждое из пяти полей меняет его, картинка и магазин — нет; `null` ≠ пустая строка; возврат значений — прежний отпечаток. `view`: порядок `deleted` → `unavailable` → `available`; у первых двух — название на момент брони, владелец, дата и ничего больше; `changed` только у `available`; ≤ 1 пометки. Тесты падают
- [x] T015 Создать `apps/api/src/modules/reservations/fingerprint.ts` и `apps/api/src/modules/reservations/view.ts` — чистые функции по R-2 и R-11 (FR-041…FR-044). `view.ts` принимает строку брони, текущие поля желания и признак видимости: одна функция для RS-2 и G-4. Тесты T014 зелёные

### Смена пользователя в браузере (S-1, В-4) и Sentry (S-3)

- [x] T016 [P] Написать тесты по R-13 (S-1, F-1, FR-012, FR-021, N-SEC-02): `apps/web/src/auth/session-channel.test.ts` — канал `family-wishlist.session`, сообщение — константа `changed` без личных данных, нет `BroadcastChannel` — без ошибки; `apps/web/src/App.test.tsx` — сигнал из другого экземпляра канала и `pageshow` с `persisted` заменяют `QueryClient` и дерево, данные прежнего исчезают до ответа `me`; `apps/web/src/auth/RequireAuth.test.tsx` — `me` вернул другого пользователя, SH-2 смонтирован и в полёте: прежних данных нет ни до, ни после позднего ответа, тот же пользователь дерево не перемонтирует. Отправители — `LoginPage`, `RegisterPage`, `InvitePage`, `ResetPasswordPage`, `Layout`, `FamilyPage` (`apps/web/src/pages/*.test.tsx`): сигнал после успеха, при ошибке нет; прежние ожидания сохраняются. Случай первого монтирования: `me` — `null`, затем по фокусу другой пользователь — кэш прежнего удалён до рендера страницы. Новые случаи падают. Отдельно поправить порядок заполнения кэша по R-15, «Кэш до первого монтирования»: `apps/web/src/pages/Layout.test.tsx`, `apps/web/src/profiles/ProfileRoute.test.tsx` (два теста), `apps/web/src/pages/SettingsPage.test.tsx`; ожидания прежние (C11), эти файлы зелёные до и после T017
- [x] T017 Реализовать R-13 (FR-012; S-1): `apps/web/src/auth/session-channel.ts` (один экземпляр канала на вкладку); `apps/web/src/App.tsx` — новый `QueryClient` и `key` дерева по сигналу; `apps/web/src/auth/RequireAuth.tsx` — поддерево с `key={me.user.id}`, ленивый `useState` вызывает `removePreviousSessionCache` (`apps/web/src/auth/session-cache.ts`); отправка сигнала — вход, выход, регистрация, принятие приглашения, сброс пароля, E-12 себя. Тесты T016 зелёные
- [x] T018 [P] Дополнить `apps/web/src/observability/scrub.test.ts` (S-3, R-14, FR-031): `ui.click` и `ui.input` — `message` обрезан с первого `[`, теги, `id`, классы остаются; название с `"] > ` не остаётся; прежний случай «`button.primary` не меняется» — без правок (C11). Тест падает
- [x] T019 Обрезать `message` записей `ui.*` в `scrubBreadcrumb` `apps/web/src/observability/scrub.ts` (FR-031; S-3, R-14). Выполняется после T018, тест зелёный

### Строки

- [x] T020 [P] Написать тест `apps/web/src/i18n/reservations.test.ts` (AC-20; FR-051, SC-015, N-UX-04): каждый ключ таблицы `contracts/api.md`, «Ключи i18n», есть в `ru` и `en` с текстом таблицы; `nameNotice` не называет владельца взрослым или ребёнком (FR-025, N-PRV-05). Тест падает
- [x] T021 Добавить ключи `reservations.*` таблицы контракта в `apps/web/src/i18n/locales/ru.json` и `apps/web/src/i18n/locales/en.json` (SC-015; FR-051), в том числе `reservations.cancelled`, `reservations.guest.copyLink`, `linkCopied`, `hideLink`. После T007: файлы общие. Тест T020 и `apps/web/src/i18n/index.test.ts` зелёные

**Checkpoint**: обе миграции применены; C1 — код 0

---

## Phase 3: User Story 1 - Бронь получателя и «занято» (Priority: P1) 🎯 MVP

**Goal**: участник бронирует и отменяет желание, остальные видят «Занято» без имени (SH-3, RS-1, RS-3)

**Independent Test**: владелец и два получателя с разными вишлистами, в которых есть одно желание; первый бронирует — у второго «Занято» и отказ; первый отменяет — у второго свободно

US1 без US2 не выпускается: тайну брони и изоляцию проверяет US2. Имена для admin и L-16 — US5; до T071 admin получает `taken`, тесты US1 этого не закрепляют.

### Tests for User Story 1

- [x] T022 [P] [US1] Написать тест `apps/api/src/modules/reservations/shared.test.ts` для SH-3 (AC-1, AC-2, US1.6; US1.1–US1.3; FR-005, FR-006, FR-008, FR-010, FR-019, FR-020, SC-007): своя бронь — `mine` с `reservationId`, чужая участника и гостя — `taken`; наборы ключей точные, имени и времени нет; желание в двух вишлистах занято в обоих; > 50 желаний — один ответ без страниц; исключённых и удалённых нет, без броней — `[]`; чужой, личный, несуществующий вишлист и неверный `:wishlistId` — одинаковый `404`; `X-Profile-Id` игнорируется (✅ Q-68). `expectIsolated`, записи SH-3 и RS-3 в `ISOLATION_COVERED_ROUTES` `apps/api/src/test/isolation.ts` (N-SEC-02): обе вносит эта задача, для RS-3 — файл T024. Тест падает
- [x] T023 [P] [US1] Написать тест `apps/api/src/modules/reservations/create.test.ts` для RS-1 (AC-1, AC-2; US1.1, US1.2, US1.5, US1.6; FR-001…FR-004, FR-009…FR-011, FR-049, FR-050; D-05, D-40; N-SEC-01, N-SEC-13): получатель, admin-получатель и управляющий ребёнка — `204`, дарящий — взрослый профиль, `wish_title` и `wish_fingerprint` записаны; повтор — `204`, одна строка; занято участником или гостем — `409` без имени; 51 бронь одного участника. Одинаковый `404` у занятого и свободного: member и admin без доступа, своё желание, удалённое, другая семья, желание ребёнка вне его вишлистов. `400` по контракту, `401`, чужой `Origin` — `403`, БД без изменений. Тест падает
- [x] T024 [P] [US1] Написать тест `apps/api/src/modules/reservations/cancel.test.ts` для RS-3 своей брони (US1.3; FR-007, FR-008, FR-036, FR-043, FR-050; D-41, SC-007): `204`, строки нет, у второго получателя свободно и бронь проходит; отмена после отзыва доступа, исключения, удаления желания и вишлиста — `204`; повторная, чужая, несуществующая, неверный `:reservationId` — одинаковый `404`; чужой `Origin` — `403`. `expectIsolated` для RS-3; запись в `ISOLATION_COVERED_ROUTES` вносит T022. Тест падает
- [x] T025 [P] [US1] Написать тест `apps/api/src/modules/reservations/race.test.ts` — вся таблица R-4 для RS-1 и RS-3 на PostgreSQL 17 (`tx-gate.ts`, `lock-wait.ts`, `settings-probe.ts`; FR-003, FR-009, FR-014, SC-002, D-03, РК-12): 10 одновременных броней разных дарящих через два вишлиста — одна `204`, остальные `409`; два запроса одного дарящего — оба `204`, одна строка; открытая бронь и отмена не задерживают W-4, W-5, L-4, L-5, L-8, L-13…L-15, CH-4; E-12 дарящего и владельца, CH-5 ждут бронь, оставшихся строк 0; бронь во время удаления дарящего — `404`, не ошибка FK; незавершённая первая бронь дольше 5 с — `500`, данные прежние; внутри транзакции `lock_timeout` 5 с, `statement_timeout` восстановлен. Тест падает (AC-2, US1.2)
- [x] T026 [P] [US1] Дополнить общие тесты для SH-3, RS-1, RS-3: `apps/api/src/modules/reservations/forbidden.test.ts` — мок `assertCan` → `403` без обращения к репозиторию (C19); `apps/api/src/modules/public/guest-column.test.ts` — роуты в обязательных, тело RS-1 `{ wishId }`, гостевой токен → `401` (FR-050); `apps/api/src/modules/path-param-length.test.ts` — SH-3, RS-3; `apps/api/src/logging.test.ts` — успех и отказы без имён, названий, email и cookie (N-PRV-03). Тесты падают
- [x] T027 [P] [US1] Написать тест `apps/web/src/api/reservations.test.tsx` (R-12, FR-006…FR-008, FR-021): SH-3 — ключ `['shared', wishlistId, 'reservations']`, `gcTime: 0`; после RS-1 и RS-3 перечитываются `['shared']` и `['reservations']`; `409` и `404` перечитывают состояние; `404` RS-3 — не ошибка. Тест падает
- [x] T028 [P] [US1] Написать тест `apps/web/src/components/WishReservation.test.tsx`; дополнить `apps/web/src/components/SharedWishRow.test.tsx`, `apps/web/src/pages/SharedWishlistPage.test.tsx`, заглушку SH-3 — в `apps/web/src/App.test.tsx` (US1.1, US1.3, US1.4, US1.7; FR-004, FR-006, FR-007, FR-052, S-8; R-15): свободно — «Забронировать: {название}» без диалога; `mine` — «Вы забронировали» и отмена через `ConfirmDialog`, «Не отменять» бронь не меняет; `taken` — «Занято», действий нет; `409` — «Желание уже занято.» в строке; `404` — «Желание недоступно.»; ошибка SH-3 — желания показаны, «Повторить»; двойное нажатие — один запрос; итог — `role="status"`: `reservations.mine` или `reservations.cancelled`; фокус по таблице контракта «Итог действия и фокус»: на «Отменить», на «Забронировать», без действия — на тексте состояния; название в диалоге — в `<bdi>`, в теле. Счёт кнопок `SharedWishRow` — точный, по имени. Тесты падают

### Implementation for User Story 1

- [x] T029 [US1] Создать `apps/api/src/modules/reservations/repository.ts` (FR-001; R-4, R-6, R-7, S-6, I-3, I-4): бронь — `applyLockLimits`, один `SELECT … FOR KEY SHARE OF wish, profile` с условиями `reserverOf` и `wish.owner_profile_id <> actor.profileId`, `restoreStatementTimeout`, `INSERT … ON CONFLICT DO NOTHING`, чтение существующей; отмена своей — один `DELETE … RETURNING` с теми же пределами; занятые желания вишлиста без столбцов имени — область `recipientOf`. `EXISTS` — через `exists(db.select()…)` (P-20)
- [x] T030 [US1] Создать `apps/api/src/modules/reservations/routes.ts` с SH-3, RS-1, RS-3 и подключить в `apps/api/src/app.ts` (`contracts/api.md`, «Порядок отказов», C19). Тесты T022–T026 и `apps/api/src/modules/route-coverage.test.ts` зелёные до начала T032 (риск плана: гонки на PostgreSQL 17 — до экранов)
- [x] T031 [US1] Создать `apps/web/src/api/reservations.ts` (SH-3, RS-1, RS-3) и ключи в `apps/web/src/api/query-keys.ts` (R-12). Тест T027 зелёный
- [x] T032 [US1] Создать `apps/web/src/components/WishReservation.tsx`, подключить через `apps/web/src/components/SharedWishRow.tsx` и `apps/web/src/components/SharedWishlistView.tsx` в `apps/web/src/pages/SharedWishlistPage.tsx`, стили — `apps/web/src/styles.css` (R-12, N-UX-01, FR-052). `WishImage` не перемонтируется при смене состояния (FR-016). Гостевая страница не меняется. Назвать e2e-локаторы, которые захватит блок (P-21). Тест T028 зелёный
- [x] T033 [US1] Добавить проект `reservations` в `playwright.config.ts` (зависит от `children`; `chromium` файл исключает; R-16) и создать `e2e/reservations.spec.ts` со сценарием US1 (SC-001, FR-004…FR-008, AC-1, AC-2): `parseMember1` бронирует за 1 действие, `parseMember2` видит «Занято» в другом вишлисте, отмена освобождает; отказ «уже занято» на устаревшем экране. В `e2e/access.spec.ts`, US1 шаг 4, заменить счёт кнопок точным счётом по имени: раскрытие и «Забронировать» отдельно (R-15). Прогнать оба файла

**Checkpoint**: US1 работает; C1 — код 0

---

## Phase 4: User Story 2 - Тайна брони и изоляция семей (Priority: P1)

**Goal**: ни один ответ, отказ и экран владельца не зависит от брони; другая семья не видит и не меняет ничего

**Independent Test**: у владельца два одинаковых желания, одно забронировано — ответы всех его роутов и отказы отличаются только данными желаний

Роуты поздних историй входят в проверку вместе с ними (P-31):

| Проверка               | US2: SH-3, RS-1, RS-3 | Позже                                                       |
| ---------------------- | --------------------- | ----------------------------------------------------------- |
| Тайна брони, владелец  | T034, T035            | G-2…G-4 — T048; RS-2 — T062; L-16 — T069; G-5 — T075        |
| Две семьи (US2.7)      | T038                  | G-2, G-3 — T044, T045; RS-2 — T061; L-16 — T068; G-5 — T075 |
| Картинка гостя (US2.6) | T039                  | T052, T060                                                  |

### Tests for User Story 2

- [x] T034 [P] [US2] Написать тест `apps/api/src/modules/reservations/owner-privacy.test.ts` (US2.1, US2.4; FR-012, SC-003, AC-4, AC-5, C13, N-PRV-01; R-15): два одинаковых желания, одно забронировано участником, затем гостем; владелец-member, владелец-admin с открытым второму admin вишлистом и управляющий вне L-16. Роуты W-1…W-6, L-1…L-15, EV-1…EV-5, CH-1…CH-5, SH-1, SH-2, G-1, E-4, E-12, RM-1: коды и ответы после замены идентификаторов совпадают, ключей брони нет. Перечень сверяется с `listRoutes`: роут без строки или без причины исключения роняет тест
- [x] T035 [P] [US2] Написать тест `apps/api/src/modules/reservations/owner-refusals.test.ts` (US2.4; US2.2; FR-013, D-05, AC-5, AC-11, R-10): RS-1 и RS-3 владельца, в том числе admin, для занятого и свободного желания — одинаковые код, тело, заголовки и число запросов к БД; SH-3 своего вишлиста — `404` в обоих случаях; бронь не изменилась
- [x] T036 [P] [US2] Написать тест `apps/api/src/modules/reservations/owner-actions.test.ts` (US2.3; FR-014, AC-6, N-PRV-02, D-09, D-14, D-22, D-41; FR-025 F2, FR-027 F4, FR-035 F5): владелец и управляющий ребёнка — W-4, L-4, L-8, W-5, L-13, L-14, L-15, L-5, EV-5 с бронью и без: ответы совпадают; строка `reservation` побайтно прежняя после каждого действия (SC-008)
- [x] T037 [P] [US2] Дополнить `apps/api/src/modules/reminders/privacy.test.ts` повтором с бронью (US2.5; FR-015, AC-16; обязательство AC-15, FR-030, SC-007 F15): ответ RM-1 получателя до брони, после брони участника, после брони гостя и после отмены одинаков; пометку «F6 ДОЛЖЕН повторить» заменить ссылкой на этот случай
- [x] T038 [P] [US2] Написать тест `apps/api/src/modules/reservations/isolation.test.ts` — две семьи с бронями и открытыми вишлистами (US2.7; FR-049, AC-18, D-01, N-SEC-02): SH-3, RS-1, RS-3 с идентификаторами другой семьи — `404`, `dbSnapshot` прежний; рядом тот же запрос своей семьи проходит
- [x] T039 [P] [US2] Дополнить `apps/web/src/pages/SharedWishlistPage.test.tsx` и `apps/web/src/pages/WishlistPage.test.tsx` (US2.1, US2.6; FR-012, FR-016, SC-003, AC-17, S-1): `<img>` у свободного и занятого желания одинаков, после RS-1 — тот же элемент DOM; SH-3 в полёте, `me` вернул владельца — данных прежнего нет ни до, ни после позднего ответа; то же по сигналу канала; свой вишлист владельца — запросов броней и элементов брони нет

### Подтверждение падения (P-8, P-10)

- [x] T040 [US2] По запросу `test-engineer` временно сломать `apps/api`: поле брони в ответе W-3 и L-6 (T034); чтение `reservation` до проверки видимости в RS-1 и ответ `409` владельцу (T035); запрет W-5 и L-13 при брони, удаление брони в L-5 (T036); признак брони в RM-1 (T037); выборка без `family_id` в `apps/api/src/modules/reservations/repository.ts` — если падение даёт только снятие нескольких условий, назвать их (T038). Итог: снятие всех сравнений `family_id` без условий профиля теста не роняет — доступ держат `profileId` и составные FK; падение даёт пара «`family_id` + условие профиля». Каждый тест падает; откат, `git diff` пуст
- [x] T041 [US2] По запросу `test-engineer` временно сломать `apps/web`: `key` строки по состоянию брони в `apps/web/src/components/SharedWishRow.tsx`, снятие `key` поддерева в `apps/web/src/auth/RequireAuth.tsx`, блок брони в своём вишлисте `apps/web/src/pages/WishlistPage.tsx`. Тест T039 падает; откат, `git diff` пуст

### Интеграция и гейт

- [x] T042 [US2] Дополнить `e2e/reservations.spec.ts` сценарием US2 (US2.1, US2.6; FR-012, FR-016, AC-5, AC-17): желание забронировано — на `/wishes`, странице желания и вишлиста `accessOwner` нет текстов брони, ответы `/api/*` её полей не содержат; запросы картинок у получателя одинаковы. 0 × G-, 0 × L-14
- [x] T043 [US2] Ревью `security-reviewer` после US1 и US2 (гейт 3, P-3, P-27), дифф против `origin/main` (P-9): `apps/api/src/authz/policy.ts`, `apps/api/src/modules/reservations`, миграции, `apps/web/src/auth`, `apps/web/src/App.tsx`, `apps/web/src/observability/scrub.ts`; S-1, S-3, S-6. Находки critical и high закрыты до фазы 5

**Checkpoint**: MVP — US1 и US2; C1 — код 0

---

## Phase 5: User Story 3 - Гостевая бронь (Priority: P1)

**Goal**: гость бронирует с именем, видит «Занято» после своего действия и получает личную ссылку (G-2, G-3, G-4)

**Independent Test**: гость бронирует по ссылке; в другом браузере до «Показать занятые» о занятости ничего, после — «Занято» без имени

Отмена с клавиатуры в US3.11 и страница `/s/reservation` требуют G-5 и выполняются в US6 (P-31): T076, T077, T089.

### Tests for User Story 3

- [x] T044 [P] [US3] Написать тест `apps/api/src/modules/public/reserved.test.ts` для G-2 (US3.1, US3.2; FR-005, FR-019, FR-023, FR-024, FR-028, SC-004, SC-005, AC-9, S-6): `wishIds` занятых желаний всего вишлиста ссылки, других ключей нет; нет занятых — `[]`; желание вне вишлиста ссылки и другой семьи не названо; ответ G-1 с бронью и без побайтно одинаков, набор ключей прежний; нет заголовка, неверный формат, неизвестный и отозванный токен — одинаковый `404`; ссылка отозвана после `resolveGuest` (G-2 без транзакции: отзыв — в обёртке `assertCan` через `vi.mock`) — `404`; `noindex`, `HEAD` нет. Тест падает
- [x] T045 [P] [US3] Написать тест `apps/api/src/modules/public/reserve.test.ts` для G-3 (US3.3, US3.5, US3.7–US3.9; FR-003, FR-004, FR-010, FR-022, FR-026, FR-028, FR-030, SC-002, AC-10, D-04, D-08, D-40, S-4, S-6): `204` без токена в ответе, в БД — SHA-256, очищенное имя, `share_link_id`; повтор с тем же токеном — `204`, строка и имя прежние; другой токен и тот же токен для другого желания — `409` без имени; одновременные брони гостей и участников — одна строка; желание вне вишлиста ссылки, удалённое, другой семьи — одинаковый `404`; cookie вошедшего прав не добавляет, бронь гостевая; `400` по контракту; чужой `Origin` — `403`; отзыв ссылки между `resolveGuest` и блокировкой (`pauseTransaction`) — `404`, строки нет. Тест падает
- [x] T046 [P] [US3] Написать тест `apps/api/src/modules/public/reserve-limit.test.ts` (AC-10; US3.6; FR-027, SC-006, N-SEC-07, S-7, R-9): 10-й запрос проходит, 11-й — `429` с `Retry-After`, строки нет; в счёт идут `204`, `404`, `409`, не идут `400` и недействительная ссылка; две ссылки с одного IP и два IP с одной ссылкой считаются отдельно; `x-ratelimit-limit` — 60; 61-й запрос вперемешку G-1…G-4 — `429`. Тест падает
- [x] T047 [P] [US3] Написать тесты `apps/api/src/modules/public/reservation.test.ts` и `apps/api/src/modules/public/reservation-guest.test.ts` для G-4 (FR-029, FR-033, FR-034, FR-040…FR-044, AC-11, D-43, I-5): набор ключей точный, нет `id`, `wishId`, имени гостя, картинки; `available` с `changed`, `unavailable` после отзыва или замены ссылки и исключения, `deleted`; брони участников токеном не открываются; нет заголовка, неверный формат, неизвестный токен, токен ссылки, стёртая бронь — одинаковый `404`; `resolveReservationGuest` без токена верного формата в БД не обращается. Тесты падают
- [x] T048 [P] [US3] Дополнить общие тесты для G-2…G-4: `apps/api/src/modules/public/session-skip.test.ts` — тело-образец G-3, 61-й запрос каждого роута — `429`; `apps/api/src/modules/public/forbidden.test.ts` — C19; `apps/api/src/modules/reservations/owner-privacy.test.ts` — строки G-2…G-4: без сессии, владелец прав гостя сверх ссылки не получает (РК-1); `apps/api/src/logging.test.ts` и `apps/api/src/error-reporting.test.ts` — все исходы, включая `500`: нет имени гостя, названия, токенов и их хешей в журнале, событиях и адресах (US3.10; FR-031, SC-009, AC-19). Тесты падают
- [x] T049 [P] [US3] Написать тест `apps/web/src/guest/reservation-store.test.ts` (R-3, R-12, S-4; FR-029, FR-030, FR-037) — вся таблица «Событие · Запись» R-12: токен 43 символа из `crypto.getRandomValues` записан до запроса; `confirmed`; `sentAt` и порог 1 минута; запись другого токена не меняется и не удаляется; после подтверждённой и снятой брони — новый токен; имени и названия в `localStorage` нет; хранилище недоступно или испорчено — работа из памяти страницы. Тест падает
- [x] T050 [P] [US3] Дополнить `apps/web/src/api/public.test.ts` (R-12, S-5, FR-023, FR-028, FR-031): G-2, G-3, G-4 — `credentials: 'omit'`, токен в `Authorization`, не в адресе и не в ключе; ключи `['guest-reservations', …]`; повтора при ошибке, по фокусу и сети нет; `gcTime: 0`, мутация G-3 сбрасывается после завершения. Тест падает
- [x] T051 [P] [US3] Написать тест `apps/web/src/components/GuestReservationForm.test.tsx` (US3.4, US3.8; FR-022, FR-025, FR-052, N-UX-02, R-14): форма открывается по «Забронировать», видны `label` и `nameNotice` до отправки; ошибка связана с полем; двойная отправка — один запрос; фокус; имени гостя нет в атрибутах элементов. Тест падает
- [x] T052 [P] [US3] Дополнить `apps/web/src/pages/GuestWishlistPage.test.tsx` (AC-9; US2.6, US3.1–US3.3, US3.7, US3.9, US3.12, US6.1; FR-016, FR-023, FR-024, FR-028…FR-030, SC-005, S-2, S-4, S-5, РК-6): до «Показать занятые» G-2 нет; после — «Занято», предупреждение рядом, действие есть при ≥ 1 желании; `me`: `401` — отметки сразу, загрузка, `500`, пользователь — отметок и G-4 нет до действия; блок «Мои брони в этом браузере» одинаков при записях и без них и на экране недействительной ссылки, G-4 — после раскрытия; бронь этой страницы видна сразу; личная ссылка `/s/reservation#…` показана и доступна позже; смена `me` и фрагмента сбрасывает показ и кэш; G-4 перед G-3 у подтверждённой записи; `409` — G-2 только после действия; новый запрос картинки не уходит; после G-3 `204` G-4 для этого желания не уходит; `navigator.languages` `de-DE` — дата и цена в блоке по `de-DE`, интерфейс `en`; после G-3 фокус — в поле личной ссылки в строке, «Скопировать ссылку» → `reservations.guest.linkCopied`, «Скрыть ссылку» → фокус на «Показать личную ссылку»; ссылка «Открыть в приложении» остаётся. Счёт кнопок — точный. Тест падает
- [x] T053 [P] [US3] Написать тест `apps/web/src/observability/reservations.test.tsx` (AC-19; US3.10; SC-009, FR-031, S-3, R-14): настоящая интеграция `Breadcrumbs` `@sentry/react` с опциями проекта, клик по «Забронировать» и отправка формы с названием `Книга"] > a` и именем-образцом, затем ошибка — в событии нет названия, имени, токенов. Все исходы G-3 и G-4. Тест падает
- [x] T054 [P] [US3] Написать тесты `apps/web/src/components/ReservationItem.test.tsx`, `apps/web/src/components/DateTime.test.tsx` и `apps/web/src/i18n/browser-locale.test.ts` (R-12; FR-033, FR-038, FR-040…FR-044, N-UX-05, S-8): `ReservationItem` — поля и пометка по `status`, `<img>` нет, имена и названия в `<bdi>`, действия — от родителя; дата и цена — по `locale` (`de-DE`), без него — по языку интерфейса; `DateTime` без `locale` — прежний вывод; `browserLocale` — первая локаль `navigator.languages`, пустая или недопустимая — `undefined`. Тесты падают

### Implementation for User Story 3

- [x] T055 [US3] Создать `apps/api/src/modules/public/reservation-guest.ts` — `resolveReservationGuest`, единственный конструктор `ReservationGuest` (FR-027; R-7, C19); в `apps/api/src/plugins/rate-limit.ts` добавить ограничитель «ссылка + IP» через `app.createRateLimit()` (R-9, S-7): один экземпляр на приложение, `cache: 100_000`, ключ — `shareLinkId` из поля запроса (`decorateRequest`) и нормализованный IP, нет поля — исключение; отказ только по `isExceeded`, `Retry-After` из `ttlInSeconds`
- [x] T056 [US3] Дополнить `apps/api/src/modules/reservations/repository.ts` гостевой бронью (`FOR KEY SHARE OF wish`; `share_link.id`, `revoked_at IS NULL`, `family_id` — в этом же запросе, S-6), чтением занятых желаний ссылки и одной брони; добавить G-2, G-3, G-4 в `apps/api/src/modules/public/routes.ts` с `GUEST_LIMIT`, `session: 'skip'`, без `HEAD` (R-8, ADR-009, ADR-011). Тесты T044–T048 зелёные
- [x] T057 [US3] Создать `apps/web/src/guest/reservation-store.ts` и дополнить `apps/web/src/api/public.ts`, `apps/web/src/api/query-keys.ts` (R-3, R-12). Тесты T049, T050 зелёные
- [x] T058 [US3] Создать `apps/web/src/components/ReservationItem.tsx` — один элемент для G-4 и RS-2 (`reservationViewSchema`; R-11, R-12); добавить `locale?` в `apps/web/src/components/DateTime.tsx`; вынести `browserLocale` из `apps/web/src/pages/GuestWishlistPage.tsx` в `apps/web/src/i18n/browser-locale.ts`. Тест T054 и прежние случаи `de-DE` в `apps/web/src/pages/GuestWishlistPage.test.tsx` зелёные
- [x] T059 [US3] Создать `apps/web/src/components/GuestReservationForm.tsx`; подключить бронь, «Показать занятые», личную ссылку и блок броней браузера в `apps/web/src/pages/GuestWishlistPage.tsx` и `apps/web/src/components/SharedWishlistView.tsx`, стили — `apps/web/src/styles.css` (R-12, S-2, S-5, S-8). Бронь блока — `ReservationItem` из T058 с `locale={browserLocale()}`; личная ссылка — `SecretLinkPanel` без изменений, в строке желания; фокус — `contracts/api.md`, «Итог действия и фокус». Назвать e2e-локаторы `/s`, которые захватят новые элементы (P-21). Тесты T051–T053 зелёные
- [x] T060 [US3] Дополнить `e2e/reservations.spec.ts` сценарием US3 (US3.1, US3.2, US3.3, US3.12; SC-001, SC-005, SC-010, FR-016, FR-023, FR-029, AC-9, AC-10, S-2): гость бронирует за ≤ 3 действия; второй контекст — до действия запроса G-2 нет, после — «Занято» без имени; перезагрузка — «Вы забронировали»; владелец в браузере гостя — cookie из файла `SHARED_ACCESS_OWNER_STATE` добавлены в контекст гостя через `context.addCookies`, `localStorage` гостя остаётся: до нажатия — без «Вы забронировали» и без G-4. Бюджет: ≤ 9 × G- (по шагам — R-16), 1 × L-14. Сузить локаторы `/s` в `e2e/access.spec.ts`, `e2e/children.spec.ts`, `e2e/a11y.spec.ts`, `e2e/mobile.spec.ts`, если T059 их назвала

**Checkpoint**: US3 работает; C1 — код 0

---

## Phase 6: User Story 4 - «Мои брони» (Priority: P2)

**Goal**: дарящий видит все свои брони с верной пометкой и отменяет любую (RS-2, `/reservations`)

**Independent Test**: брони желаний, которые владелец изменил, исключил, закрыл и удалил, — у каждой верная пометка, каждая отменяется

### Tests for User Story 4

- [x] T061 [P] [US4] Написать тест `apps/api/src/modules/reservations/list.test.ts` для RS-2 через роуты продукта (AC-1, AC-18; US4.1–US4.7, US4.9, US2.7; FR-011, FR-038…FR-044, FR-049, SC-008, AC-6…AC-8, D-09, D-41, N-SEC-06): W-4 каждого поля → `changed`, возврат → нет; картинка и магазин → нет; W-5 → `deleted`; L-8 единственного вишлиста → `unavailable`, возврат снимает, L-8 одного из двух — нет; L-13 и переименование → прежнее название, `unavailable`, без новых данных; затем W-5 → `deleted`; наборы ключей точные, картинки нет; 51 бронь — две страницы, новые первыми, одинаковый `created_at` — по `id`; испорченный курсор — `400`; чужие, гостевые и брони другой семьи отсутствуют; `X-Profile-Id` ребёнка ответ не меняет. Тест падает
- [x] T062 [P] [US4] Дополнить общие тесты для RS-2: `apps/api/src/modules/reservations/forbidden.test.ts`, `apps/api/src/modules/reservations/owner-privacy.test.ts` (в списке владельца нет броней на его желания), `apps/api/src/modules/public/guest-column.test.ts`, `apps/api/src/logging.test.ts`. Тесты падают
- [x] T063 [P] [US4] Написать тест `apps/web/src/pages/MyReservationsPage.test.tsx`; дополнить `apps/web/src/pages/SharedListPage.test.tsx` и `apps/web/src/App.test.tsx` (AC-1, AC-17; US4.1–US4.9; FR-007, FR-038…FR-044, FR-052, N-UX-05, S-8, ✅ Q-107): ссылка «Мои брони» под `h1` `/shared` всегда, в том числе при ошибке списка; `/reservations` вне `/profiles`, без сессии — `/login`; поля и пометка по `status`, дата по локали; `<img>` нет; имена и названия в `<bdi>`; пусто — `reservations.my.empty`; «Показать ещё»; отмена с подтверждением — `reservations.cancelled` в `role="status"` страницы, фокус — на `h1`; `404` — без ошибки и без этого текста, фокус тот же. Элемент брони проверяет T054. Тесты падают

### Implementation for User Story 4

- [x] T064 [US4] Добавить RS-2 в `apps/api/src/modules/reservations/repository.ts` и `apps/api/src/modules/reservations/routes.ts`: видимость — `reserverOf`, элемент — `view.ts`, курсор `(created_at, id)` — кодировка F2 (R-11). Тесты T061, T062 зелёные
- [x] T065 [US4] Создать `apps/web/src/pages/MyReservationsPage.tsx`; элемент — `ReservationItem` из T058; RS-2 — в `apps/web/src/api/reservations.ts`; маршрут — `apps/web/src/App.tsx`; ссылка — `apps/web/src/pages/SharedListPage.tsx`; стили — `apps/web/src/styles.css` (FR-039; R-12). Тест T063 зелёный
- [x] T066 [US4] Дополнить `e2e/reservations.spec.ts` сценарием US4 (AC-17, US4.1, US4.2, US4.6, US4.7, US4.8; FR-039…FR-043, SC-008, SC-010, AC-6, AC-8): путь из «Открытые мне», «изменено», «недоступно», отмена после потери доступа, 0 запросов картинок. Поиск — по названию желания. Прогнать `e2e/reminders.spec.ts`: `Tab` до цели ≤ 40 шагов (R-15). 0 × G-, 0 × L-14

**Checkpoint**: US4 работает; C1 — код 0

---

## Phase 7: User Story 5 - Имя дарящего и управляющий (Priority: P2)

**Goal**: admin и управляющий видят, кто забронировал; управляющий бронирует желания ребёнка (SH-3 с именами, L-16)

**Independent Test**: вишлист открыт получателю, admin и по ссылке — имя есть только у admin; управляющий видит имя у желания ребёнка и ничего у своего

### Tests for User Story 5

- [x] T067 [P] [US5] Написать тест `apps/api/src/modules/reservations/named.test.ts` для SH-3 admin (US5.1–US5.3, US5.8; FR-017, FR-019…FR-021, SC-004, AC-3, AC-4, S-9): `takenByMember` — имя без `reservationId`, `takenByGuest` — имя и `reservationId`, `mine`; наборы ключей точные, времени нет; member и гость имени не получают; переименование участника — новое имя; admin без доступа — `404`; владелец-admin — `404`; роль снята E-11 — со следующего запроса `taken`, его брони прежние. Тест падает
- [x] T068 [P] [US5] Написать тест `apps/api/src/modules/reservations/child.test.ts` для L-16 (AC-18; US5.4–US5.7; FR-002, FR-005, FR-006, FR-012, FR-018, FR-021, FR-048, AC-12, AC-15, D-41, S-6 F8, N-SEC-02): управляющий с `X-Profile-Id` ребёнка — имена и `mine`; бронь и отмена желания ребёнка, бронь в RS-2 управляющего; без заголовка, свой вишлист, свой вишлист с заголовком ребёнка — одинаковый `404` с бронью и без; CH-4 — брони обоих сохранены, в том числе бронь нового управляющего, сделанная получателем (D-25), новый видит имена, прежний — `404` и `unavailable` в RS-2. `expectIsolated`, `expectProfileIsolated`, `expectChildIsolated`, `assertProfileIsolationCoverage`; записи L-16 в `apps/api/src/test/isolation.ts` и `apps/api/src/test/selected-profile.ts`. Тест падает
- [x] T069 [P] [US5] Дополнить общие тесты для L-16: `apps/api/src/modules/reservations/forbidden.test.ts`, `apps/api/src/modules/reservations/owner-privacy.test.ts`, `apps/api/src/modules/path-param-length.test.ts`, `apps/api/src/modules/public/guest-column.test.ts`, `apps/api/src/logging.test.ts` — без имён дарящих. Тесты падают
- [x] T070 [P] [US5] Дополнить `apps/web/src/components/WishReservation.test.tsx`, `apps/web/src/pages/WishlistPage.test.tsx`, `apps/web/src/api/reservations.test.tsx`, `apps/web/src/App.test.tsx` (US5.8; US5.1–US5.6; FR-017…FR-021, S-8, R-12): имя — `expectBidiIsolated`, метка «гость» — отдельный элемент; у брони участника «Отменить» нет; вишлист ребёнка — состояния и действия, ключ содержит `profileId`; свой вишлист — запроса L-16 нет; роль снята — после перечитывания имени нет, `gcTime: 0`. Тесты падают

### Implementation for User Story 5

- [x] T071 [US5] Добавить в `apps/api/src/modules/reservations/repository.ts` чтение с именами — только по областям `namedReservationsOf` и `childReservations`; в `apps/api/src/modules/reservations/routes.ts` — имена admin в SH-3 и L-16 с `resolveSelectedProfile` (FR-017, FR-018; R-6, R-7, R-8). Тесты T067–T069, `route-coverage.test.ts`, `selected-profile-coverage.test.ts` зелёные
- [x] T072 [US5] Показать имя и метку в `apps/web/src/components/WishReservation.tsx`; подключить L-16 в `apps/web/src/pages/WishlistPage.tsx` только под `/profiles/:profileId`; хук — `apps/web/src/api/reservations.ts`, ключ — `apps/web/src/api/query-keys.ts` (R-12). Назвать e2e-локаторы вишлиста ребёнка, которые захватит блок (P-21). Тест T070 зелёный
- [x] T073 [US5] Дополнить `e2e/reservations.spec.ts` сценарием US5 (US5.1, US5.6; FR-017…FR-019, AC-3, AC-12): имя видит admin, не видит `parseMember2`; `accessOwner` видит имя и бронирует в вишлисте `accessOwnerChild`, в своём вишлисте о брони ничего. Поиск у admin — по названию. 0 × G-, 0 × L-14

**Checkpoint**: US5 работает; C1 — код 0

---

## Phase 8: User Story 6 - Отмена гостевой брони (Priority: P2)

**Goal**: гостевую бронь отменяют гость, admin с доступом и управляющий ребёнка (G-5, RS-3 чужой гостевой, `/s/reservation`)

**Independent Test**: гость отменяет одну бронь из того же браузера, другую — по личной ссылке с другого устройства после отзыва ссылки вишлиста; обе свободны

### Tests for User Story 6

- [x] T074 [P] [US6] Написать тест `apps/api/src/modules/reservations/cancel-guest.test.ts` для RS-3 чужой брони — строки «Отменить чужую…» `docs/permissions.md` (US6.4–US6.8; FR-013, FR-035…FR-037, AC-11, AC-21, D-05, D-43, S-6): гостевую отменяют admin-получатель и управляющий ребёнка — `204`, строки нет, G-4 гостя — `404` без имени отменившего; одинаковый `404` и прежняя БД: владелец-member, владелец-admin, получатель, член семьи, admin без доступа, прежний управляющий, admin и управляющий на бронь участника; владельцу ответ одинаков с бронью и без. Тест падает
- [x] T075 [P] [US6] Написать тест `apps/api/src/modules/public/cancel.test.ts` для G-5 (AC-19, US3.10; US2.7, US6.1–US6.3; FR-008, FR-032, FR-034, FR-037, FR-050, AC-11, D-41, D-43, SC-007): `204` с активной, отозванной и заменённой ссылкой и после удаления желания и вишлиста; имени и хеша в БД нет; повтор, чужой токен, токен ссылки, нет заголовка — тот же `404`, что у G-4; одновременные G-5 — `204` и `404`; чужой `Origin` — `403`; новая бронь прежний токен не оживляет. Дополнить для G-5 `apps/api/src/modules/public/session-skip.test.ts`, `apps/api/src/modules/public/forbidden.test.ts`, `apps/api/src/modules/reservations/owner-privacy.test.ts`, `apps/api/src/logging.test.ts` (FR-031, SC-009). Тесты падают
- [x] T076 [P] [US6] Написать тест `apps/web/src/pages/GuestReservationPage.test.tsx`, дополнить `apps/web/src/App.test.tsx` (SC-010, US3.11; US6.2, US6.3, US6.5; FR-032…FR-034, FR-040, S-5, S-8): `/s/reservation#<токен>` с учётом регистра; одна бронь по `status`, без картинки и имени гостя; отмена с подтверждением → `reservations.cancelled` в `role="status"`, фокус на `h1`; `404` и неверный фрагмент — одно сообщение; смена фрагмента удаляет прежние данные до рендера; язык — браузера, дата и цена — по `navigator.languages` `de-DE`; токена нет в адресах запросов. Тесты падают
- [x] T077 [P] [US6] Дополнить тесты отмены: `apps/web/src/pages/GuestWishlistPage.test.tsx` — отмена в строке и в блоке браузера, в том числе при недействительной ссылке, запись удаляется после `204` и `404`, `reservations.cancelled` после `204`, фокус — на «Забронировать» в строке и на кнопке раскрытия в блоке, новая бронь — с новым токеном (FR-031, US3.10, US3.11; US6.1; FR-029, FR-032, FR-037, S-4); `apps/web/src/components/WishReservation.test.tsx` и `apps/web/src/pages/WishlistPage.test.tsx` — «Отменить» у `takenByGuest`, в теле диалога имя, метка и `confirm.guestText` (US6.5, US6.7; FR-035, S-8); `apps/web/src/observability/reservations.test.tsx` — клик «Отменить» и исходы G-5 (SC-009). Тесты падают

### Implementation for User Story 6

- [x] T078 [US6] Расширить `DELETE` RS-3 в `apps/api/src/modules/reservations/repository.ts` чужими ветвями `cancellableBy`: гостевая бронь видимого желания, актор — admin-получатель или управляющий владельца, `wish.owner_profile_id <> actor.profileId` в обеих (FR-035; R-7, S-6). Тест T074 зелёный
- [x] T079 [US6] Добавить G-5 в `apps/api/src/modules/public/routes.ts` и удаление по `ReservationGuest` в `apps/api/src/modules/reservations/repository.ts` (R-4, R-8). После T078: файл общий. Тест T075 зелёный
- [x] T080 [US6] Создать `apps/web/src/pages/GuestReservationPage.tsx`, G-5 — в `apps/web/src/api/public.ts`, маршрут `/s/reservation` с `caseSensitive` — в `apps/web/src/App.tsx` (R-12, S-5). Элемент брони — `ReservationItem` с `locale={browserLocale()}`. Тест T076 зелёный
- [x] T081 [US6] Добавить отмену в `apps/web/src/pages/GuestWishlistPage.tsx`, `apps/web/src/guest/reservation-store.ts` и отмену гостевой брони в `apps/web/src/components/WishReservation.tsx` (R-12, FR-032, FR-035). После T080. Тест T077 зелёный
- [x] T082 [US6] Дополнить `e2e/reservations.spec.ts` сценарием US6 (US6.1, US6.2, US6.3, US6.5; FR-032…FR-035, AC-11, AC-21): гость бронирует, перезагружает страницу и отменяет в том же браузере; бронирует второе и третье желание; ссылка вишлиста отозвана L-15 — личная ссылка второй брони в другом контексте показывает «недоступно» и отменяет; admin отменяет третью — по её личной ссылке «Брони нет». Бюджет по шагам — R-16: ≤ 11 × G-, 1 × L-14, ≤ 4 × G-3

**Checkpoint**: US6 работает; US3.11 закрыт в части отмены; C1 — код 0

---

## Phase 9: User Story 7 - Брони при удалении профилей (Priority: P2)

**Goal**: брони удалённого и брони на его желания стёрты; экран удаления о них не сообщает

**Independent Test**: участник с бронями удалён — чужие желания свободны, у других дарящих его броней нет, ответ и экран такие же, как без броней

Продукт готов: каскады — T010, E-12 и CH-5 не меняются (FR-047). Гонки с удалением — T025.

- [x] T083 [P] [US7] Написать тест `apps/api/src/modules/reservations/deletion.test.ts` через E-12 и CH-5 (US7.1–US7.4; FR-045…FR-047, SC-007, SC-011, AC-13, AC-14, D-20, D-24, D-42, N-PRV-06; FR-037 F7): брони удалённого стёрты, желания свободны в SH-3; брони на желания удалённого и ребёнка исчезли из RS-2 других дарящих, G-4 гостя — `404`; строк `reservation` с его идентификаторами 0, чужие брони прежние; ответы и отказы E-12 и CH-5 (`LAST_ADMIN`, `MANAGES_CHILD_PROFILE`, `404`) одинаковы с бронями и без
- [x] T084 [P] [US7] Дополнить `apps/web/src/pages/FamilyPage.test.tsx` и `apps/web/src/components/FamilyChildren.test.tsx` (US7.2, US7.3; FR-047, AC-13): страница и диалоги удаления не запрашивают роуты броней; тексты диалога и итога прежние
- [x] T085 [US7] По запросу `test-engineer` временно сломать: в тестовой БД пересоздать оба составных FK `reservation` без `CASCADE` (E-12, CH-5 отвечают ошибкой); добавить число броней в ответ E-12 `apps/api/src/modules/family/routes.ts`. Тест T083 падает; откат, пересоздание тестовой БД, `git diff` пуст
- [x] T086 [US7] По запросу `test-engineer` временно добавить запрос броней и строку о них в диалоги `apps/web/src/pages/FamilyPage.tsx` и `apps/web/src/components/FamilyChildren.tsx`. Тест T084 падает; откат, `git diff` пуст
- [x] T087 [US7] Дополнить `e2e/reservations.spec.ts` сценарием US7 (US7.3; FR-046, AC-14): admin создаёт временного ребёнка под управлением `accessOwner` (CH-2), вишлист ребёнка открыт `parseMember1`, бронь, admin удаляет ребёнка (CH-5) — в «Мои брони» желания нет, сообщения нет. Участник не удаляется: E-10 исчерпан бюджетом (R-16). 0 × G-, 0 × L-14

**Checkpoint**: все user stories работают; C1 — код 0

---

## Phase 10: Polish & Cross-Cutting Concerns

**Purpose**: нефункциональные требования, сверка с `main`, гейты, документы

- [x] T088 Добавить проверку доступности в `e2e/reservations.spec.ts` (SC-014, FR-052, AC-20, N-UX-02): вишлист с бронями, `/s` с открытой формой и показанными занятыми, `/reservations`, `/s/reservation` — 0 нарушений WCAG 2.1 AA. Проверки `/s` и `/s/reservation` идут в сценарии T089 `ru` на той же ссылке. Бюджет вместе с T089: ≤ 8 × G-, 1 × L-14
- [x] T089 Добавить в `e2e/reservations.spec.ts` проверку 360 px для `ru` и `en` с клавиатуры (US1.7, US3.11; SC-013, AC-20, N-UX-01, N-UX-05, P-18): название 200 и имя гостя 50 символов — без горизонтальной прокрутки; кнопки не уже содержимого, в одну строку, не пересекают текст; бронь и отмена получателя и гостя — с клавиатуры, даты — по локали. Запросы G- по шагам — R-16
- [x] T090 [P] Дополнить `apps/api/src/performance.test.ts` и запустить `RUN_PERF=1 pnpm vitest run --project api performance` на тихой машине (SC-012, N-PERF-01, P-35): две семьи по 30 профилей, вишлист с 50 бронями на странице, 50 одновременных запросов разных пользователей; p95 SH-3, L-16, RS-2, G-2 ≤ 300 мс, RS-1, RS-3, G-3 ≤ 500 мс; G-2 и G-3 — каждый запрос со своей ссылкой и своим `remoteAddress` (лимиты R-9), G-3 — на свободное желание. G-4 и G-5 не замеряются (R-15); каждый ответ — ожидаемый успех. Числа — в отчёт; порог превышен — вопрос оркестратору
- [x] T091 [P] Выполнить `pnpm build` и замерить бандл `apps/web/dist` (N-PERF-03): ≤ 250 КБ gzip, рост ≤ 10 КБ к 212 (R-12). Больше — причина и предложение оркестратору
- [x] T092 [P] Обновить `CLAUDE.md`: «Структура» — `modules/reservations`, `public/reservation-guest.ts`, `packages/shared/src/reservations`, `apps/web/src/guest`, `session-channel.ts`, новые страницы и компоненты, проект `reservations`; «Тесты» — фабрики броней, строка нового роута в `owner-privacy.test.ts`, аккаунты и бюджет G-1…G-5 ≤ 46, L-14 (R-16), время прогона; «Правила» — в C19 рядом с G-1: G-2, G-3 и токен брони G-4, G-5; «Состояние» — таблица, миграции, ADR-011. Проверить `docs/domain-model.md` и `docs/permissions.md` против кода
- [x] T093 Повторная сверка перед гейтами: `git fetch origin`; `main` ушёл вперёд — rebase или merge `origin/main` (R-17), конфликты `app.ts`, `App.tsx`, `query-keys.ts`, локалей, `CLAUDE.md` — обе стороны сохраняются. Итог — в отчёт: смержена ли F14, есть ли новые миграции. Нет изменений — T094 и T095 закрываются с пометкой «не требовалось» Итог 2026-12-25: `main` ушёл на PR #23 (облачная сессия), merge `origin/main` без конфликтов. Повтор в тот же день после открытия PR #24: смержена F14 (PR #25), merge с конфликтами в 28 файлах, обе стороны сохранены.
- [x] T094 Если в `main` появились миграции: проверить `git ls-tree -r origin/main -- apps/api/drizzle`, что миграций F6 там нет; удалить их файлы, снимки и записи журнала из `apps/api/drizzle` (разрешённое исключение, «Облачный контейнер»), вернуть `meta/_journal.json` из `main`, создать заново `pnpm db:generate` поверх `main` (P-17); удалить прежние строки из `drizzle.__drizzle_migrations` обеих БД или пересоздать БД (P-28); `pnpm db:migrate` применяет миграции `main` и F6; тест T008 зелёный Повтор 2026-12-25 после мержа F14 (PR #25): миграции F6 созданы заново, осталась `0013_perfect_blockbuster`.
- [x] T095 Если `main` изменился: повторить поиск P-15 (массивы имён, порядок, `Tab`) и P-21 (локаторы изменённых страниц) по новым тестам `main` (P-40), исправить найденное; пересчитать числа действий и кодов, бюджеты R-16. F14 смержена — добавить её роуты в `apps/api/src/modules/reservations/owner-privacy.test.ts` и тест «бронь и отмена не создают записей ленты, лента от брони не зависит» (FR-015, D-10, R-FEED-01). F14 не смержена — назвать в отчёте: проверку пишет F14 (R-17) Повтор 2026-12-25 после мержа F14 (PR #25): FD-1…FD-3 — в `owner-privacy.test.ts`, тест ленты — в `apps/api/src/modules/feed/privacy.test.ts`, порядок проектов e2e — R-16.
- [x] T096 Получить код 0 от `pnpm lint && pnpm typecheck && pnpm test` (C1) Тесты API — `pnpm test:api:sharded 3` (P-39), остальные проекты — `pnpm vitest run`.
- [x] T097 Проверить, что порты `API_PORT` и `WEB_PORT` свободны (P-19); получить код 0 от `pnpm format:check && pnpm build && pnpm e2e` (C1a). Сверить расход лимитов и рост времени прогона с R-16
- [x] T098 Пройти `specs/010-reservations/quickstart.md`, шаги 1–33, до ревью (P-14, P-41): агент-оркестратор, каждый пользователь и гость — в отдельном профиле браузера (P-36); журнал API и адреса — на имя гостя и токены (шаг 27). Нативный `<select>` с клавиатуры и журнал — за владельцем, если он не решит иначе. Изменение поведения — правка спеки и новая задача; находки закрыты
- [x] T099 Финальное ревью `security-reviewer` всего диффа против `origin/main` (гейт 3, P-9), после T098: S-1…S-9, `apps/api/src/authz`, `apps/api/src/modules/reservations`, `apps/api/src/modules/public`, лимиты, миграции, `apps/web/src/guest`, `apps/web/src/auth`, канал картинки (ADR-008); critical и high закрыты
- [x] T100 Ревью `reviewer` всего диффа против `origin/main` (гейт 3), после T098: соответствие спеке, `contracts/api.md`, `CLAUDE.md`, ADR-011; находки закрыты
- [x] T101 Выполнить `/verify-spec` по `specs/010-reservations/spec.md` (гейт 2), после T098–T100: каждый FR, SC и сценарий подтверждён тестом
- [x] T102 Повторить C1 и C1a после правок ревью, если код менялся после T096 и T097
- [x] T103 Записать F6 в `docs/process-log.md`: ход, сбои, отступления, закрытие F-1 (F15), работа в облаке, предложения к ретро; сменить Status на `Implemented` в `specs/010-reservations/spec.md`; обновить `docs/README.md` и `docs/plan.md`, 5.1. F14 не смержена — записать в `docs/plan.md`, 5.1, передачу ей проверки FR-015 в части ленты
- [x] T104 Подготовить описание PR по `.claude/skills/release/SKILL.md`: РК-1…РК-13 с условиями пересмотра (DoD, P-5), ссылка на `specs/010-reservations/plan.md`, «Риски». `git fetch origin main` непосредственно перед созданием: `main` изменился — снова T093–T097 (P-29). PR — только по явной команде владельца; merge — владельцем после зелёного CI Описание подготовлено 2026-12-25; PR ждёт команды владельца.

---

## Dependencies & Execution Order

| Фаза            | Зависит от | Примечание                                                                                                                                   |
| --------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Setup        | —          | T001 → T002                                                                                                                                  |
| 2. Foundational | 1          | T003, T004 → T005 → T006, T007; T008 → T009 → T010; T012 → T013; T014 → T015; T010, T015 → T011; T016 → T017; T018 → T019; T020, T007 → T021 |
| 3. US1 (P1)     | 2          | T022–T028 → T029 → T030 → T032 → T033; T031 → T032                                                                                           |
| 4. US2 (P1)     | 3          | T034–T039 → T040, T041 → T042 → T043                                                                                                         |
| 5. US3 (P1)     | 4          | T044–T054 → T055 → T056; T057, T058 → T059; T056, T059 → T060                                                                                |
| 6. US4 (P2)     | 4          | T061–T063 → T064, T065 → T066; T065 берёт `ReservationItem` из T058 (US3)                                                                    |
| 7. US5 (P2)     | 4, 6       | T068 читает RS-2 (T064); T067–T070 → T071, T072 → T073                                                                                       |
| 8. US6 (P2)     | 5, 6, 7    | `takenByGuest` — US5, `ReservationItem` — US3 (T058); T074–T077 → T078 → T079; T080 → T081 → T082                                            |
| 9. US7 (P2)     | 5, 6       | T083, T084 → T085, T086 → T087                                                                                                               |
| 10. Polish      | 8, 9       | T088–T092 → T093 → T094 → T095 → T096 → T097 → T098 → T099, T100 → T101 → T102 → T103 → T104                                                 |

- Критический путь: T001 → T002 → T008 → T009 → T010 → T011 → T022–T026 → T029 → T030 → T032 → T033 → T034–T039 → T040 → T042 → T043 → общая волна US3 + US4 (T044–T066) → T067–T073 → T074–T082 → T088 → T089 → T093 → T095…T104.
- Фазы 5 и 6 независимы по поведению, кроме общего `ReservationItem` (T058), но делят `repository.ts`, `App.tsx`, `SharedWishlistView.tsx` и БД тестов: одна волна «тесты → реализация → e2e», один агент на зону (P-7).
- e2e-задачи T033, T042, T060, T066, T073, T082, T087–T089 меняют один файл: только последовательно.
- Общие тесты (`logging`, `guest-column`, `owner-privacy`, `forbidden`, `session-skip`) пополняют T026, T048, T062, T069, T075: при объединении фаз — последовательно.

## Parallel Examples

| Группа          | Задачи                                                                                                  | Условие                                         |
| --------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Основа, тесты   | T003, T004, T008, T012, T014, T016, T018, T020                                                          | Разные файлы; тесты API запускает один агент    |
| Основа, код     | T009, T010, T013, T015 (`backend-dev`) и T017, T019, T021 (`frontend-dev`)                              | После T005–T007                                 |
| US1, тесты      | T022–T028                                                                                               | Разные файлы: `isolation.ts` меняет только T022 |
| US1, реализация | T029–T030 (`backend-dev`) и T031 (`frontend-dev`)                                                       | T032 — после T030                               |
| US2, тесты      | T034–T039                                                                                               | Разные файлы                                    |
| US3, реализация | T055–T056 (`backend-dev`) и T057–T059 (`frontend-dev`)                                                  | Контракт T005 готов                             |
| US3 + US4       | T044–T054 и T061–T063; затем T055, T056, T064 (`backend-dev`) и T057, T058, T059, T065 (`frontend-dev`) | Общая волна (P-7)                               |
| US6 + US7       | T074–T077 и T083, T084                                                                                  | После US3, US4, US5; e2e — по очереди           |
| Polish          | T090, T091, T092                                                                                        | T090 — без нагрузки других агентов (P-35)       |
| Ревью           | T099 и T100                                                                                             | Только чтение; тесты API запускает один         |

## Implementation Strategy

### MVP

1. Фазы 1 и 2.
2. US1 и US2 вместе: 43 задачи, T001–T043. Участники бронируют, владелец о бронях не узнаёт.
3. Стоп: C1, ревью `security-reviewer`, демонстрация владельцу.

### Далее

1. US3 и US4 — общей волной, затем US5.
2. US6 и US7 — общей волной.
3. Polish. PR один на фичу; MVP отдельно не выпускается без решения человека.

## Покрытие требований

| Требование | Задачи                                                     |
| ---------- | ---------------------------------------------------------- |
| FR-001     | T012, T013, T023, T029                                     |
| FR-002     | T012, T023, T068                                           |
| FR-003     | T008, T010, T023, T025, T045                               |
| FR-004     | T004, T005, T006, T007, T023, T028, T033, T045             |
| FR-005     | T022, T033, T044, T068                                     |
| FR-006     | T022, T027, T028, T033, T068                               |
| FR-007     | T024, T027, T028, T033, T063                               |
| FR-008     | T022, T024, T027, T033, T075                               |
| FR-009     | T023, T025                                                 |
| FR-010     | T022, T023, T045                                           |
| FR-011     | T023, T061                                                 |
| FR-012     | T016, T017, T034, T039, T042, T068                         |
| FR-013     | T012, T035, T074                                           |
| FR-014     | T025, T036                                                 |
| FR-015     | T037; лента — T095                                         |
| FR-016     | T032, T039, T042, T052, T060                               |
| FR-017     | T067, T070, T071, T073                                     |
| FR-018     | T068, T070, T071, T073                                     |
| FR-019     | T003, T022, T044, T067, T070, T073                         |
| FR-020     | T003, T022, T067, T070                                     |
| FR-021     | T012, T016, T027, T067, T068, T070                         |
| FR-022     | T003, T005, T045, T051                                     |
| FR-023     | T044, T050, T052, T060                                     |
| FR-024     | T044, T052                                                 |
| FR-025     | T020, T051                                                 |
| FR-026     | T045                                                       |
| FR-027     | T046, T055                                                 |
| FR-028     | T044, T045, T050, T052                                     |
| FR-029     | T047, T049, T052, T060, T077                               |
| FR-030     | T045, T049, T052, T059, T060                               |
| FR-031     | T018, T019, T048, T050, T053, T075, T077                   |
| FR-032     | T075, T076, T077, T081, T082                               |
| FR-033     | T047, T054, T058, T076, T082                               |
| FR-034     | T047, T075, T076, T082                                     |
| FR-035     | T012, T074, T077, T078, T081, T082                         |
| FR-036     | T012, T024, T074                                           |
| FR-037     | T049, T074, T075, T077                                     |
| FR-038     | T014, T054, T058, T061, T063                               |
| FR-039     | T061, T063, T065, T066                                     |
| FR-040     | T003, T005, T014, T047, T054, T058, T061, T063, T066, T076 |
| FR-041     | T014, T015, T047, T054, T058, T061, T063, T066             |
| FR-042     | T014, T015, T047, T054, T058, T061, T063, T066             |
| FR-043     | T014, T015, T024, T047, T054, T058, T061, T063, T066       |
| FR-044     | T014, T015, T047, T054, T058, T061, T063                   |
| FR-045     | T083                                                       |
| FR-046     | T083, T087                                                 |
| FR-047     | T083, T084                                                 |
| FR-048     | T068                                                       |
| FR-049     | T023, T038, T061                                           |
| FR-050     | T023, T024, T026, T075                                     |
| FR-051     | T007, T020, T021                                           |
| FR-052     | T028, T032, T051, T052, T054, T063, T076, T077, T088       |
| SC-001     | T033, T060                                                 |
| SC-002     | T025, T045                                                 |
| SC-003     | T034, T039                                                 |
| SC-004     | T044, T067                                                 |
| SC-005     | T044, T052, T060                                           |
| SC-006     | T046                                                       |
| SC-007     | T022, T024, T075, T083                                     |
| SC-008     | T036, T061, T066                                           |
| SC-009     | T048, T053, T075, T077                                     |
| SC-010     | T060, T066, T076                                           |
| SC-011     | T083                                                       |
| SC-012     | T090                                                       |
| SC-013     | T089                                                       |
| SC-014     | T088                                                       |
| SC-015     | T020, T021                                                 |

### Acceptance criteria и сценарии

| AC    | Задачи                       | AC    | Задачи                       |
| ----- | ---------------------------- | ----- | ---------------------------- |
| AC-1  | T022, T023, T033, T061, T063 | AC-12 | T068, T073                   |
| AC-2  | T022, T023, T025, T033       | AC-13 | T083, T084                   |
| AC-3  | T067, T073                   | AC-14 | T083, T087                   |
| AC-4  | T034, T067                   | AC-15 | T068                         |
| AC-5  | T034, T035, T042             | AC-16 | T037                         |
| AC-6  | T014, T036, T061, T066       | AC-17 | T039, T042, T054, T063, T066 |
| AC-7  | T014, T061                   | AC-18 | T038, T061, T068             |
| AC-8  | T014, T061, T066             | AC-19 | T048, T053, T075             |
| AC-9  | T044, T052, T060             | AC-20 | T020, T054, T088, T089       |
| AC-10 | T045, T046, T060             | AC-21 | T074, T082                   |
| AC-11 | T035, T047, T074, T075, T082 | —     | —                            |

| Сценарий | Задачи           | Сценарий | Задачи                       | Сценарий | Задачи                 |
| -------- | ---------------- | -------- | ---------------------------- | -------- | ---------------------- |
| US1.1    | T022, T023, T028 | US3.3    | T045, T052, T060             | US5.2    | T067                   |
| US1.2    | T022, T023, T025 | US3.4    | T051                         | US5.3    | T067, T070             |
| US1.3    | T022, T024, T028 | US3.5    | T045                         | US5.4    | T068, T070             |
| US1.4    | T028             | US3.6    | T046                         | US5.5    | T068                   |
| US1.5    | T023             | US3.7    | T045, T052                   | US5.6    | T068, T073             |
| US1.6    | T022, T023       | US3.8    | T045, T051                   | US5.7    | T068                   |
| US1.7    | T028, T089       | US3.9    | T045, T052                   | US5.8    | T067, T070             |
| US2.1    | T034, T039, T042 | US3.10   | T048, T053, T075, T077       | US6.1    | T052, T075, T077, T082 |
| US2.2    | T035             | US3.11   | T052, T054, T076, T077, T089 | US6.2    | T075, T076, T082       |
| US2.3    | T036             | US3.12   | T052, T060                   | US6.3    | T075, T076, T082       |
| US2.4    | T034, T035       | US4.1    | T061, T063, T066             | US6.4    | T074                   |
| US2.5    | T037             | US4.2    | T061, T063, T066             | US6.5    | T074, T076, T077, T082 |
| US2.6    | T039, T042, T052 | US4.3    | T061, T063                   | US6.6    | T074                   |
| US2.7    | T038, T061, T075 | US4.4    | T061, T063                   | US6.7    | T074, T077             |
| US3.1    | T044, T052, T060 | US4.5    | T061                         | US6.8    | T074                   |
| US3.2    | T044, T052, T060 | US4.6    | T061, T063, T066             | US7.1    | T083                   |
| US4.7    | T061, T066       | US4.8    | T063, T066                   | US7.2    | T083, T084             |
| US4.9    | T061             | US5.1    | T067, T070, T073             | US7.3    | T083, T087             |
| US7.4    | T083             | —        | —                            | —        | —                      |

### Матрица «Брони» (`docs/permissions.md`)

T — разрешено, F — отказ или отсутствие данных.

| Действие                       | Владелец            | Управляющий      | Получатель    | Член семьи    | admin                              | Гость            |
| ------------------------------ | ------------------- | ---------------- | ------------- | ------------- | ---------------------------------- | ---------------- |
| Видеть «занято»                | F: T034, T035, T068 | T: T068          | T: T022       | F: T022       | T: T067; F: T067                   | T: T044          |
| Видеть, кто забронировал       | F: T034, T068       | T: T068          | F: T022, T067 | F: T022       | T: T067; F своё: T034, T067        | F: T044          |
| Забронировать                  | F: T023, T035       | T: T023; F: T023 | T: T023       | F: T023       | T: T023; F без доступа: T023       | T: T045; F: T045 |
| Видеть и отменить свою бронь   | —                   | T: T061, T068    | T: T024, T061 | T: T024, T061 | T: T024, T061                      | T: T047, T075    |
| Отменить чужую гостевую бронь  | F: T035, T074       | T: T074          | F: T074       | F: T074       | T: T074; F своё, без доступа: T074 | F: T075          |
| Отменить чужую бронь участника | F: T035, T074       | F: T074          | F: T024, T074 | F: T074       | F: T074                            | F: T047, T075    |

### Инварианты, находки, обязательства

| Инвариант | Задачи                 | Инвариант | Задачи                       |
| --------- | ---------------------- | --------- | ---------------------------- |
| D-01      | T008, T010, T038       | D-20      | T083                         |
| D-03      | T008, T010, T025       | D-22      | T036                         |
| D-04      | T008, T010, T045       | D-24      | T083                         |
| D-05, I-3 | T012, T023, T035, T074 | D-25      | T068                         |
| D-08      | T008, T045             | D-40, I-4 | T023, T029, T045             |
| D-09      | T008, T036, T061       | D-41      | T008, T024, T036, T061, T068 |
| D-10      | T095 либо F14          | D-42      | T008, T010, T083             |
| D-14      | T036                   | D-43, I-5 | T047, T074, T075             |

| Находка ревью плана                   | Задачи                                   |
| ------------------------------------- | ---------------------------------------- |
| S-1, смена пользователя               | T016, T017, T039, T041, T043             |
| S-2, вошедший в браузере гостя        | T052, T059, T060                         |
| S-3, `aria-label` в Sentry            | T018, T019, T053                         |
| S-4, повтор прежнего токена           | T045, T049, T052, T077                   |
| S-5, гостевой кэш                     | T050, T052, T059, T076, T080             |
| S-6, отзыв после `resolveGuest`, D-05 | T029, T044, T045, T056, T074, T078       |
| S-7, `createRateLimit`                | T046, T055                               |
| S-8, порядок текста                   | T028, T054, T059, T063, T070, T076, T077 |
| S-9, второй аккаунт admin             | T067, T104 (РК-13, описание PR)          |

| Обязательство прежней фичи                    | Задачи                       |
| --------------------------------------------- | ---------------------------- |
| F2: FR-023, FR-025, FR-031                    | T034, T036, T061             |
| F3: FR-041; R-25, ADR-008                     | T034, T039, T042, T063, T066 |
| F4: FR-027, FR-044                            | T034, T036, T061             |
| F5: FR-035, FR-040, SC-008; R-13 (S-13), R-25 | T034, T036, T044–T046        |
| F7: FR-037, SC-008; R-14                      | T034, T083, T084             |
| F8: FR-035, SC-008; R-20 (S-6), R-19 (RK-4)   | T034, T068, T104 (РК-3)      |
| F15: AC-15, FR-030, SC-007; замечание F-1     | T037; T016, T017             |

### Действующие тесты, которые меняются (R-15)

| Файл                                                                                          | Задачи                             |
| --------------------------------------------------------------------------------------------- | ---------------------------------- |
| `authz/policy.test.ts`                                                                        | T012                               |
| `auth/schemas.test.ts`, `errors.test.ts`, `error-message.test.ts`                             | T004                               |
| `public/session-skip.test.ts`                                                                 | T048, T075                         |
| `public/guest-column.test.ts`                                                                 | T026, T062, T069                   |
| `reminders/privacy.test.ts`                                                                   | T037                               |
| `logging.test.ts`; `performance.test.ts`                                                      | T026, T048, T062, T069, T075; T090 |
| `path-param-length.test.ts`                                                                   | T026, T069                         |
| `SharedWishRow.test.tsx`                                                                      | T028                               |
| `SharedWishlistPage.test.tsx`; `SharedListPage.test.tsx`                                      | T028, T039; T063                   |
| `GuestWishlistPage.test.tsx`; `WishlistPage.test.tsx`                                         | T052, T077; T039, T070, T077       |
| `RequireAuth.test.tsx`, тесты отправителей R-13; `App.test.tsx`                               | T016; T016, T028, T063, T070, T076 |
| `Layout.test.tsx`, `ProfileRoute.test.tsx`, `SettingsPage.test.tsx` — порядок заполнения кэша | T016                               |
| `scrub.test.ts`                                                                               | T018                               |
| `e2e/access.spec.ts`                                                                          | T033, T060                         |
