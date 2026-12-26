---
description: 'Task list for F9 · История подарков'
---

# Tasks: F9 · История подарков

**Input**: Design documents from `/specs/011-gift-history/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/api.md, quickstart.md; утверждены владельцем 2026-12-25

**Tests**: обязательны. Конституция, принцип III: тест пишется первым и сначала падает.

**Organization**: фазы — по plan.md, «Порядок реализации». User Story 1–3 выполняются вместе: вишлист, ушедший в архив без перевода броней, исправить нельзя (I-1, D-44). Обозначения: `R-n` — `research.md`; `S-n` — находки ревью плана; `I-n` — инварианты `data-model.md`; `РК-n` — принятые риски; `USn.m` — сценарий спеки; роуты — `contracts/api.md`.

## Format: `[ID] [P?] [Story] Агент · Description`

- **[P]**: другие файлы, нет зависимости от незавершённых задач
- **[Story]**: user story спеки (US1…US7); у фаз 1, 2, 4, 7 метки нет
- Выполненная задача отмечается `[x]` в нижнем регистре (C23)

## Правила выполнения

**Проверки**:

- `lint` и `typecheck` зелёные в точках А, Б, В, Г. Между ними допустимы только ошибки от ещё не созданных модулей и полей (P-26). Коммит оркестратора — в точке и после волн 8, 9, 10, 14, где `lint` и `typecheck` тоже зелёные.
- В каждой точке — C1: `pnpm lint && pnpm typecheck`, `pnpm test:api:sharded 3` без соседних проверок, `pnpm vitest run --project web --project shared --project scripts` (P-39, P-46).
- Задача теста завершена, когда падают только её новые тесты. Прогон, который подтверждает падение, — с `--no-fsModuleCache` (P-42).
- Тест, который ждёт `404` или отсутствие данных, рядом показывает успех того же запроса у субъекта с правом.
- Тест зелёный до реализации — падение подтверждает временная поломка: делает и откатывает владелец зоны, `git diff` после отката пуст (P-10). Задачи поломок — T036, T037, T054.
- Прежний тест меняется только по `research.md`, R-15; новое ожидание точное, не слабее прежнего (C11).
- Тест двух одинаковых миров задаёт `createdAt` явно (P-49). Время — `vi.useFakeTimers({ toFake: ['Date'] })`, cookie — после сдвига (R-15).

**Код**:

- `wishlist.status` и `gifted` меняет только `apps/api/src/modules/archive`; `reservation` читают только `modules/reservations` и `modules/public`; запросы владельца — `gifted_wish` (ADR-012, I-1, I-5, C13).
- Права — только `authz`, новых действий нет (C12, R-10). Запросы — с `family_id` (C5). Имён, токенов, email в журнале нет (C14).
- Контракт меняет только T011 (C3). Миграции — только `pnpm db:generate` после сверки с `origin/main` (P-17).
- Ключи i18n добавляет T016 — все сразу, `ru` и `en` (C15).

**Запуски**:

- В волне один агент на зону. Проект `api`, `pnpm test:api:sharded` и `pnpm e2e` запускает один агент за раз (C4, P-39).
- Окружение готовит `./scripts/cloud-setup.sh`. Hooks не работают: агент сам запускает Prettier по своим файлам, `pnpm lint`, `pnpm typecheck`.
- e2e: новых аккаунтов нет; бюджет — R-16. Порты свободны до запуска (P-19).

---

## Phase 1: Setup

- [x] T001 оркестратор · Подготовить окружение: `./scripts/cloud-setup.sh`, `git fetch origin`; `main` ушёл вперёд — merge `origin/main`; C1 на исходном коде — код 0
- [x] T002 architect · Сверить план с `origin/main`, итог — в `specs/011-gift-history/research.md`, раздел «Сверка с `main`» (P-17, P-40): последняя миграция `apps/api/drizzle` (ожидается `0013_perfect_blockbuster`), ADR-012 не занят, 19 кодов в `packages/shared/src/auth/errors.ts`, 26 роутов в `PROFILE_SCOPED_ROUTES`, 29 действий `authz`; поиск P-15 и P-21 по тестам изменяемых страниц (`/wishlists`, `/shared`, `/reservations`): счёт ссылок, `first()`, порядок `Tab`

---

## Phase 2: Foundational

**Purpose**: контракт и два кода (P-30), схема БД, поля ответов, `archiveDay`, блокировки R-5, `requestTimeout`, `headersTimeout`, ключи i18n, фабрики

**⚠️ CRITICAL**: user stories не начинаются до точки А

### Тесты

- [x] T003 [P] test-engineer · Дополнить `packages/shared/src/wishes/schemas.test.ts`, `packages/shared/src/wishlists/schemas.test.ts`, `packages/shared/src/wishlists/shared.test.ts`, `packages/shared/src/reservations/schemas.test.ts`, `packages/shared/src/auth/schemas.test.ts` по `contracts/api.md`, «Типы» и «Схемы `packages/shared`» (FR-006, FR-009, FR-016…FR-018): `gifted`, `archivesOn`, `archive`, `archived` обязательны; курсор 128 принят, 129 — нет; `taken` в L-16; `.encode` отбрасывает имя, время брони и дату перевода у `Wish`; `sharedWishSchema`, SH-1 и G-1 без `gifted`, `archived`, `archivesOn`; кодов 21
- [x] T004 [P] test-engineer · Дополнить `apps/api/src/plugins/errors.test.ts` (`409` у `WISHLIST_ARCHIVED` и `WISH_GIFTED`) и `apps/web/src/i18n/error-message.test.ts`; создать `apps/web/src/i18n/history.test.ts` — каждый ключ таблицы «Ключи i18n» контракта в `ru` и `en` с её текстом (FR-047, FR-021, N-UX-04, P-30)
- [x] T005 [P] test-engineer · Дополнить `apps/api/src/db/schema/wishlist.test.ts` и `apps/api/src/db/schema/reservation.test.ts` по `data-model.md` (D-04, D-44, D-46; I-2, I-7): `status` вне списка отклонён; `archived` без `archive_on`, `archived_event_title` или `archived_event_date` отклонён; `active` без дарящего или с двумя отклонён, `gifted` без дарящего принят; вторая строка на желание отклонена при любом статусе; `gifted_wish` — ровно `wish_id`, `family_id` и только `gifted`; вставка без новых столбцов получает `active` и «сегодня» UTC−12 (N-BAK-03)
- [x] T006 [P] test-engineer · Дополнить `apps/api/src/test/factories.ts` и `apps/api/src/test/factories.test.ts` (R-15): `createWishlist` — `countFrom`, `archiveOn`, `archived`; `addToWishlist` — `addedOn`; `createReservation`, `createGuestReservation` — `status`, обезличенная; `shareWishlist`, `createShareLink` — `createdAt`. `count_from` и `added_on` фабрика берёт из `Date`, а не из часов БД: иначе прежние тесты со сдвигом `Date` получат лишний архив
- [x] T007 [P] test-engineer · Написать `apps/api/src/modules/archive/day.test.ts` (FR-002, D-48, ✅ Q-82; US1.1–US1.4, US1.9): вся таблица R-1; привязка в день наступления — плюс 7 дней; разовое в будущем и в прошлом
- [x] T008 [P] test-engineer · Тесты полей ответов на строках фабрики: `apps/api/src/modules/wishes/gifted.test.ts` — `gifted` в W-1, W-3, W-4, L-6, L-9, W-2 — `false`, активная бронь — `false`, строка другой семьи не влияет, порядок списков прежний (FR-016, FR-023; R-8); `apps/api/src/modules/reservations/view.test.ts` — у подаренной `changed` всегда `false`, гостю — `unavailable` и название на момент брони, участнику — пометки F6 (FR-037; S-3). Обновить точные наборы ключей и заготовки прежних тестов `apps/api/src/**` с `isOpen` и `parseStatus` (R-15)
- [x] T009 [P] test-engineer · Написать `apps/api/src/modules/archive/locks.test.ts` (R-5, S-9): L-2, L-4, L-14, L-15, EV-2, EV-4, EV-5 первым ждут строку профиля владельца; управляющий сменился за время ожидания — `404`; дольше 5 с — `500`, данные прежние; RS-1, RS-3, G-3, G-5 ждут метку семьи, чужая семья не ждёт. `app.server.requestTimeout` = 30 000, незавершённое тело на сокете обрывается (S-2) — `apps/api/src/app.test.ts`. Сверить точки паузы прежних тестов гонок этих роутов (R-15, P-15)
- [x] T010 [P] test-engineer · Добавить новые обязательные поля в заготовки web: `apps/web/src/test/reservations.ts`, `apps/web/src/test/guest-reservations.ts` и тесты `apps/web/src/**/*.test.tsx` с `isOpen` или `parseStatus`; ожидания прежние (R-15, C11)

### Реализация

- [x] T011 architect · Внести схемы таблицы «Схемы `packages/shared`» в `packages/shared/src/wishes/schemas.ts`, `packages/shared/src/wishlists/schemas.ts`, `packages/shared/src/wishlists/shared.ts`, `packages/shared/src/reservations/schemas.ts`, оба кода — в `packages/shared/src/auth/errors.ts`, экспорт — `packages/shared/src/index.ts` (конституция IV, FR-019, FR-020, FR-028). T003 зелёный
- [x] T012 backend-dev · Изменить `apps/api/src/db/schema/wishlist.ts`, `apps/api/src/db/schema/reservation.ts` дословно по `data-model.md`, «Изменения таблиц»: столбцы, `CHECK`, два частичных индекса, представление `gifted_wish`; миграция — `pnpm db:generate`, порядок — R-13. Проверить SQL: столбцы не удаляются, данные не переносятся. T005, T006 зелёные
- [x] T013 backend-dev · Два кода → `409` в `apps/api/src/plugins/errors.ts` (P-30). Поля ответов: `gifted` через `gifted_wish` по `wish_id` и `family_id` в `apps/api/src/modules/wishes/repository.ts`, `archivesOn` и `archive` в `apps/api/src/modules/wishlists/repository.ts`, `archived` в `apps/api/src/modules/shared-wishlists/page.ts`, `gifted` в `apps/api/src/modules/reservations/repository.ts` и `view.ts` (R-8, R-11). T008 зелёный
- [x] T014 [P] backend-dev · Создать `apps/api/src/modules/archive/day.ts`: `archiveDay` поверх `nextOccurrence` и `addDays` (R-1; F15 R-3). T007 зелёный
- [x] T015 backend-dev · Блокировки R-5: `lockOwnerProfile` и `lockBudget` в `apps/api/src/modules/wishlists/repository.ts`, `apps/api/src/modules/events/repository.ts`, `apps/api/src/modules/wishlist-access/repository.ts`, `lockProfile` удалить; метка броней разделяемо — в `apps/api/src/modules/reservations/repository.ts`; `requestTimeout: 30_000` и `app.server.headersTimeout = 30_000` — в `apps/api/src/app.ts`: тело обрывается по большему из пределов (R-6; S-2, S-9). T009 и прежние тесты гонок зелёные
- [x] T016 [P] frontend-dev · Добавить оба кода в `apps/web/src/i18n/error-message.ts` и все ключи `history.*`, `errors.wishlistArchived`, `errors.wishGifted` в `apps/web/src/i18n/locales/ru.json`, `apps/web/src/i18n/locales/en.json` (FR-047). T004 в `web` зелёный

**Точка А**: миграция применена; `lint`, `typecheck` и C1 — код 0. Поведение для пользователя прежнее

---

## Phase 3: User Story 1–3 - Архив, «Подарено», тайна брони (Priority: P1) 🎯 MVP

**Goal**: вишлист уходит в архив через 7 дней после события, видимые дарящему брони становятся «Подарено», владелец не узнаёт о непереведённой брони

**Independent Test**: US1 — вишлист без броней за день до архива активен, в день архива — в «Архиве», правки отклонены. US2 — из двух желаний одно забронировано, после архива отмечено только оно. US3 — два одинаковых желания, одно забронировано: ответы владельца отличаются только данными желаний

### Тесты API

- [x] T017 [P] [US1] test-engineer · Написать `apps/api/src/modules/archive/settle.test.ts` (FR-001, FR-004, FR-005, FR-007, FR-009, FR-010, FR-013; US1.1–US1.3; AC-1, AC-2; R-4; I-3, I-4; SC-001): день до и день архива; снимок названия и даты, `event_id` пуст; ссылка отозвана, доступы остались; вишлист без события через год активен; несколько просроченных дней за один переход и по одному — итог одинаков; повтор ничего не меняет; пустой и неверный `archive_on` пересчитан (S-6); ссылка с `created_at` позже начала транзакции (S-8); события в области владельца нет — вишлист без события (S-1); с бронями и доступами и без них — тот же день и результат
- [x] T018 [P] [US2] test-engineer · Написать `apps/api/src/modules/archive/gift.test.ts` — таблица условий R-7 (FR-012…FR-015; US2.1–US2.5, US2.9, US2.10; AC-1, AC-4; D-45, ✅ Q-114): получатель, управляющий, гость с заменённой и отозванной ссылкой; второй вишлист раньше, в тот же день, позже, без события, дарящему не виден; исключение, удаление желания, вишлиста, события, отзыв доступа брони не переводят; `added_on` и открытие за 6 и 7 дней; повторное добавление и открытие — срок заново, повторный L-12 — нет; управляющему срок открытия не проверяется, `added_on` за 6 дней — бронь активна (S-7); прежний управляющий — активна; бронь после события, до архива — переведена
- [x] T019 [P] [US1] test-engineer · Написать `apps/api/src/modules/archive/coverage.test.ts` и `apps/api/src/modules/archive/failure.test.ts` (FR-001, FR-004, FR-045, FR-046; R-3): каждый роут `listRoutes` под `/api/` выполняет переход; перечень `config.session` с причинами и перечень `optional` — точные, новый роут роняет тест (S-9); без сессии и с чужим `Origin` БД прежняя; G-1…G-5 с токеном. Сбой: `/`, статика, SPA — `200`, `optional` — прежний ответ и запись в Sentry, остальные — `500`, в журнале и Sentry нет имён и токенов (S-1); переход одной семьи остановлен, 20 её запросов — другая семья отвечает (S-5)
- [x] T020 [P] [US1] test-engineer · Дополнить `apps/api/src/modules/wishlists/event-binding.test.ts`, `apps/api/src/modules/events/update.test.ts`, `apps/api/src/modules/events/delete.test.ts`, `apps/api/src/modules/wishlists/create.test.ts`; создать `apps/api/src/modules/archive/release.test.ts` (FR-002, FR-003, FR-006, FR-008, FR-009, FR-011; US1.4, US1.5, US1.8, US1.9; AC-3, AC-9, AC-12; D-15, D-44, D-48): вся таблица «Кто меняет начало отсчёта»; отвязка и повторная привязка — отсчёт заново; `archivesOn` в L-1…L-4, нет в SH-1, SH-2, G-1; 50 активных — отказ, 49 активных и 5 архивных — успех; прежние строки — не раньше дня миграции + 7
- [x] T021 [P] [US1] test-engineer · Написать `apps/api/src/modules/wishlists/archive.test.ts` и `apps/api/src/modules/wishlists/archived-changes.test.ts` (FR-024, FR-026…FR-029, FR-044; US1.6, US1.7, US3.6; AC-9; SC-009): L-17 — порядок, 51-й вишлист, курсор, ребёнок; L-1 и L-10 — только активные; L-3, L-6, L-9, L-11 читают архив, `isOpen` архивного — по получателям, W-4 и W-5 видны в составе; L-4, L-7, L-8, L-12, L-14 — `409 WISHLIST_ARCHIVED` владельцу и управляющему, одинаково для свободного, занятого, подаренного и чужого желания; L-15 — `204`; L-5, L-13 — успех, брони, желания и отметки прежние. Получатель, admin и член семьи изменить, удалить и отозвать доступ не могут — `404`. L-17 — в `PROFILE_SCOPED_ROUTES` (`apps/api/src/test/selected-profile.ts`), счёт 27 в `apps/api/src/modules/selected-profile-coverage.test.ts` и `apps/api/src/modules/children/rights.test.ts`, `apps/api/src/modules/wishlists/forbidden.test.ts`; две семьи
- [x] T022 [P] [US2] test-engineer · Написать `apps/api/src/modules/wishlists/gifted.test.ts` и `apps/api/src/modules/archive/reserve.test.ts` (FR-010, FR-019, FR-020, FR-030; US2.6, US2.7, US4.2, US4.3; AC-5, AC-8; D-46; SC-004): L-7 с подаренным среди новых — `409 WISH_GIFTED`, состав прежний; подаренное уже в вишлисте — успех; порядок отказов L-7. RS-1 и G-3 подаренного — `409 WISH_ALREADY_RESERVED` без имени, в том числе своё, управляющему, admin и с прежним токеном; RS-1 через архив — `404`, через второй активный — `204`; первый запрос G-1…G-3 после дня архива — как по отозванной ссылке, в том числе при пустом `revoked_at` (S-4)
- [x] T023 [P] [US2] test-engineer · Написать `apps/api/src/modules/archive/race.test.ts` на PostgreSQL 17 (FR-004, FR-005; SC-004; R-5, R-6): каждая строка таблицы «Гонка с переходом» в обоих порядках, L-4 против EV-4, два процесса (два `createTestApp`), взаимных блокировок нет; дата сдвинута между хуком и блокировкой — L-4, L-7, L-8, L-12, L-14, EV-4 — `409`, RS-1, G-3 — `404` (S-2); `created_at` ссылки L-14 — после ожидания блокировки
- [x] T024 [P] [US3] test-engineer · Дополнить `apps/api/src/modules/reservations/owner-privacy.test.ts`, `apps/api/src/modules/reservations/owner-refusals.test.ts`, `apps/api/src/modules/reservations/isolation.test.ts`, `apps/api/src/logging.test.ts`; создать `apps/api/src/modules/archive/privacy.test.ts` (FR-005, FR-016, FR-022…FR-025, FR-044, FR-046; US3.1, US3.2, US3.4–US3.6; AC-7, AC-8, AC-13; N-PRV-01, N-PRV-02; SC-002, SC-003): прогоны «за 4 дня до архива» и «после, бронь не переведена» — ответы, коды, порядок и запросы без `"reservation"` одинаковы; L-17 — в `COMPARED_ROUTES` и `steps`; после перевода отличие — ровно `gifted`; admin-владелец без имени; RS-1 и RS-3 владельца одинаковы при четырёх состояниях, отметка цела. Запросы сравниваются после перехода: сам переход `reservation` читает

### Реализация API

- [x] T025 [US1] backend-dev · Создать `apps/api/src/modules/archive/settle.ts`: `settle(familyId)`, проверка, один `Promise` на семью, транзакция из пяти шагов R-4 (FR-001, FR-004, FR-005; S-1, S-5, S-6, S-8); `giftOnArchive` по R-7 — в `apps/api/src/modules/reservations/repository.ts` (FR-012…FR-015). T017, T018 зелёные
- [x] T026 [US1] backend-dev · Создать `apps/api/src/modules/archive/hook.ts` и подключить после `registerSession` в `apps/api/src/app.ts`; `settle` — в `apps/api/src/modules/public/guest.ts` и `apps/api/src/modules/public/reservation-guest.ts`; `config.archive = 'optional'` — у роутов таблицы R-3 (E-1…E-11, E-13, CH-1…CH-3, W-6) в их `routes.ts` (S-1, S-9). T019 зелёный
- [x] T027 [US1] backend-dev · Отсчёт, предел 50, L-17, фильтры и отказы архива и просроченного — в `apps/api/src/modules/wishlists/repository.ts`, `apps/api/src/modules/wishlists/routes.ts`, `apps/api/src/modules/events/repository.ts`, `apps/api/src/modules/wishlist-access/repository.ts` (FR-002, FR-003, FR-006, FR-011, FR-026, FR-028, FR-029; R-6, R-10). «Сегодня» — после блокировки владельца; L-7 пишет `added_on`, L-14 — `created_at` явно. T020, T021 зелёные
- [x] T028 [US2] backend-dev · `WISH_GIFTED` в L-7; только активный непросроченный вишлист в RS-1 и G-3; `status = 'active'` в `resolveGuest`, `guestAccess`, `activeLink`, `findForGuest` (S-4) — `apps/api/src/modules/wishlists/repository.ts`, `apps/api/src/modules/reservations/repository.ts`, `apps/api/src/modules/public/guest.ts`, `apps/api/src/modules/shared-wishlists/page.ts` (FR-010, FR-019, FR-020, FR-030). T022–T024 зелёные

### Web

- [x] T029 [P] [US1] test-engineer · Написать `apps/web/src/pages/WishlistArchivePage.test.tsx`; дополнить `WishlistsPage`, `WishlistPage`, `WishlistAddPage`, `WishlistEditPage` (`apps/web/src/pages/*.test.tsx`), `apps/web/src/components/WishlistAccess.test.tsx`, `apps/web/src/App.test.tsx` (FR-006, FR-026…FR-029; US1.6, US1.7, US1.10, US3.3): строки таблицы «Страницы web» для владельца; пусто, «Показать ещё», `/profiles/:id/…`; `409 WISHLIST_ARCHIVED` в открытой вкладке — сообщение и перечитывание; тексты подтверждений прежние
- [x] T030 [US2] test-engineer · Дополнить `apps/web/src/pages/PoolPage.test.tsx`, `WishPage.test.tsx`, `WishlistPage.test.tsx`, `WishlistAddPage.test.tsx` в том же каталоге, `apps/web/src/components/WishReservation.test.tsx`, `ReservationItem.test.tsx`, `GuestReservationForm.test.tsx` в том же каталоге, `apps/web/src/pages/GuestReservationPage.test.tsx` (FR-016, FR-020, FR-021, FR-047; US2.1, US2.7, US2.8; AC-5): «Подарено» текстом, без имени; флажок подаренного недоступен, `aria-describedby`; `history.ownerNotice` — четыре места, один текст, до подтверждения; `409 WISH_GIFTED`
- [x] T031 [US1] frontend-dev · Создать `apps/web/src/pages/WishlistArchivePage.tsx`, роуты — `apps/web/src/App.tsx`, L-17 — `apps/web/src/api/wishlists.ts`, `apps/web/src/api/query-keys.ts`; изменить `WishlistsPage.tsx`, `WishlistPage.tsx`, `WishlistAddPage.tsx`, `WishlistEditPage.tsx` в `apps/web/src/pages` и `apps/web/src/components/WishlistAccess.tsx` (FR-006, FR-026, FR-028, FR-029; R-14). Даты по локали, 360 px. T029 зелёный
- [x] T032 [US2] frontend-dev · «Подарено» в `apps/web/src/pages/PoolPage.tsx`, `WishPage.tsx`, `WishlistPage.tsx`, `WishlistAddPage.tsx` в том же каталоге; предупреждение FR-021 в `apps/web/src/components/WishReservation.tsx`, `ReservationItem.tsx`, `GuestReservationForm.tsx` в том же каталоге, `apps/web/src/pages/GuestReservationPage.tsx` (FR-016, FR-020, FR-021). T030 зелёный

**Точка Б**: `lint`, `typecheck` и C1 — код 0

### e2e и подтверждение падения

- [x] T033 [P] [US1] test-engineer · Написать `scripts/e2e/age-wishlist.test.ts` (R-15, S-9): отказ при чужом хосте `DATABASE_URL`, `NODE_ENV=production`, `RAILWAY_ENVIRONMENT_ID`, нецелом числе дней; расчёт сдвига дат. Тест падает
- [x] T034 [US1] backend-dev · Создать `scripts/e2e/age-wishlist.ts`: `count_from`, `archive_on`, дата события, `added_on`, `created_at` доступов и ссылок — на N дней назад одной транзакцией. T033 зелёный
- [x] T035 [US1] test-engineer · Добавить проект `history` в `playwright.config.ts` (после `reservations`, исключён из `chromium`) и создать `e2e/history.spec.ts`: событие «сегодня» + 30, бронь `parseMember1`, сдвиг 36 — у `accessOwner` ни слова о брони; сдвиг 1 — «Архив», «Подарено» без имени в пуле и вишлисте, правок нет, флажок недоступен (US1.1, US1.10, US2.1, US2.7, US3.1; FR-016, FR-022, FR-026; AC-1, AC-13; SC-011). Здесь же 360 px, клавиатура, axe, `ru` и `en` для «Архива» владельца (P-48). Очистка — в `finally`; комментарий «Расход лимитов» (R-16)
- [x] T036 [US3] backend-dev · По запросу `test-engineer` временно сломать `apps/api`: `gifted` по активной брони (T008, T024); `reservation` в запросе L-6; `409` владельцу в RS-1 до проверки видимости; `EXISTS` брони в проверке перехода и порядке L-17 (T017, T024); снять `family_id` в L-17 (T021); убрать условие `added_on` у управляющего (T018). Тесты падают; откат, `git diff` пуст (P-10)
- [x] T037 [US3] frontend-dev · По запросу `test-engineer` временно добавить слова о брони в подтверждения `apps/web/src/pages/WishPage.tsx`, `WishlistPage.tsx`, `EventsPage.tsx`, `EventEditPage.tsx` в том же каталоге. Проверки US3.3 падают (недостающую дописывает `test-engineer`); откат, `git diff` пуст

**Checkpoint**: MVP — US1–US3, в `main` отдельно не выпускается (plan.md, «Порядок реализации»)

---

## Phase 4: Гейт 3 после User Story 1–3

- [x] T038 security-reviewer · Ревью диффа против `origin/main` (P-9, P-27): `apps/api/src/modules/archive`, `gifted_wish`, `giftOnArchive`, `apps/api/src/modules/public`, блокировки R-5, миграция, `scripts/e2e/age-wishlist.ts`; S-1…S-9, C13. Находки critical и high закрывают владельцы зон до фазы 5, каждая — с тестом

---

## Phase 5: User Story 4 и 5 - Архив у получателя, «Не подарил(а)» (Priority: P2)

**Goal**: получатель читает архив и видит подаренное, гость — недействительную ссылку; дарящий снимает отметку

**Independent Test**: US4 — после архива Б и admin читают вишлист, имя видит только admin. US5 — получатель и гость снимают отметку, гость — после отзыва ссылки архивом; желания свободны

US4.2 и US4.3 в части API проверяет T022.

- [x] T039 [P] [US4] test-engineer · Написать `apps/api/src/modules/shared-wishlists/archive.test.ts`; дополнить `apps/api/src/modules/reservations/shared.test.ts`, `named.test.ts`, `child.test.ts` в том же каталоге, `apps/api/src/modules/public/reserved.test.ts` (FR-017, FR-018, FR-026, FR-027, FR-031, FR-044; US4.1, US4.2, US4.4–US4.6; AC-8; SC-005): SH-4 — порядок, страницы, без `archivesOn`, без доступа и у другой семьи нет; SH-1 — только активные; SH-2 — `archived`, событие с датой наступления и `yearly: false`; SH-3 и L-16 по субъектам, имя — admin и управляющий; обезличенная — `taken`; активная бронь в архиве видна; G-2 подаренного = занятого
- [x] T040 [P] [US5] test-engineer · Дополнить `apps/api/src/modules/reservations/list.test.ts`, `cancel.test.ts`, `cancel-guest.test.ts` в том же каталоге, `apps/api/src/modules/public/reservation.test.ts`, `apps/api/src/modules/public/cancel.test.ts` (FR-031…FR-037; US5.1–US5.6; AC-6; D-43, D-47; SC-006): RS-2 — только активные; RS-4 — порядок по дате брони, страницы, четыре состояния желания, без доступа — название на момент брони; RS-3 — своя, гостевая admin и управляющим, чужая участника, гостевая для member и обезличенная — `404`, повтор — `404`; после снятия L-7 и RS-1 проходят, у владельца отметки нет; активная бронь в архиве отменяется; G-4 после архива не меняется от правки и удаления желания (S-3); G-5 после отзыва, строки нет
- [x] T041 [P] [US5] test-engineer · Пополнить общие тесты SH-4 и RS-4: `apps/api/src/modules/reservations/owner-privacy.test.ts` (SH-4 — `COMPARED_ROUTES` и `steps`, RS-4 — `EXCLUDED_ROUTES` и свой случай), `forbidden.test.ts` и `isolation.test.ts` в том же каталоге, `apps/api/src/modules/shared-wishlists/forbidden.test.ts`, `apps/api/src/modules/public/guest-column.test.ts`, `apps/api/src/logging.test.ts` (FR-022, FR-044…FR-046; C19)
- [x] T042 [US4] backend-dev · SH-4, SH-1, событие в SH-2 — `apps/api/src/modules/shared-wishlists/repository.ts`, `routes.ts`, `page.ts`; обезличенная в `selectNamed` — `apps/api/src/modules/reservations/repository.ts` (FR-017, FR-026, FR-031; R-9, R-11). T039 зелёный
- [x] T043 [US5] backend-dev · RS-4 и RS-2, условие `guest_token_hash IS NOT NULL` в RS-3, G-4 после архива — `apps/api/src/modules/reservations/repository.ts`, `routes.ts`, `apps/api/src/modules/public/routes.ts` (FR-032…FR-037; R-9, R-11, S-3). T040, T041 зелёные
- [x] T044 [P] [US4] test-engineer · Написать `apps/web/src/pages/SharedArchivePage.test.tsx`; дополнить `apps/web/src/pages/SharedListPage.test.tsx`, `SharedWishlistPage.test.tsx`, `WishlistPage.test.tsx` в том же каталоге, `apps/web/src/components/SharedWishRow.test.tsx`, `WishReservation.test.tsx` в том же каталоге (FR-017, FR-026, FR-030, FR-031, FR-047; US4.1, US4.4, US4.5): ссылка «Архив», пусто, «Показать ещё»; нет «Забронировать»; «Вы подарили», «Подарено», «Подарено:» с именем в `<bdi>`; активную бронь можно отменить
- [x] T045 [P] [US5] test-engineer · Дополнить `apps/web/src/pages/MyReservationsPage.test.tsx` (заглушка RS-4), `GuestReservationPage.test.tsx`, `GuestWishlistPage.test.tsx` в том же каталоге, `apps/web/src/components/ReservationItem.test.tsx`, `apps/web/src/api/reservations.test.tsx`, `apps/web/src/api/public.test.ts` (FR-032…FR-037, FR-047; US5.1–US5.3, US5.6): раздел «Подаренные», пусто, без `<img>`; «Не подарил(а): {название}» с подтверждением, итог и фокус — F6; `404` — перечитывание; кэш не пишется (F6 R-13); гостю — без «недоступно», цены, магазина и ссылки
- [x] T046 [US4] frontend-dev · Создать `apps/web/src/pages/SharedArchivePage.tsx`, роут — `apps/web/src/App.tsx`, SH-4 — `apps/web/src/api/shared.ts`, `query-keys.ts`; изменить `SharedListPage.tsx`, `SharedWishlistPage.tsx`, `apps/web/src/components/SharedWishRow.tsx`, `WishReservation.tsx` (FR-017, FR-026, FR-030). T044 зелёный
- [x] T047 [US5] frontend-dev · RS-4 — `apps/web/src/api/reservations.ts`; изменить `apps/web/src/pages/MyReservationsPage.tsx`, `GuestReservationPage.tsx`, `apps/web/src/components/ReservationItem.tsx`, `CancelReservationDialog.tsx`, `CancelGuestReservation.tsx`, `BrowserReservations.tsx` (FR-032, FR-033, FR-036, FR-037; R-14). T045 зелёный

---

## Phase 6: User Story 6 и 7 - Лента, напоминания, удаление дарящего (Priority: P2)

**Goal**: архив не создаёт новостей; удаление участника стирает активные брони и обезличивает подаренные

**Independent Test**: US6 — архив, правка желания и следующий год не добавляют записей и напоминаний. US7 — у удалённого одна активная и одна подаренная бронь: первое желание свободно, второе — «Подарено» без имени

- [x] T048 [P] [US6] test-engineer · Дополнить `apps/api/src/modules/feed/privacy.test.ts`, `apps/api/src/modules/feed/changes.test.ts`, `apps/api/src/modules/reminders/privacy.test.ts`, `apps/api/src/modules/reminders/multiple-wishlists.test.ts` (FR-038…FR-040; US6.1–US6.3; AC-10; D-10, D-27, D-29; SC-007): переход, «Не подарил(а)» и чтение архива — строки ленты и `feed_mark` побайтно прежние, запись ведёт в архив; W-4 и W-5 — только по активным, запись с архивной строкой в окне 24 часа не дополняется, создаётся новая; RM-1 через год пуст, новый вишлист события напоминание даёт
- [x] T049 [P] [US7] test-engineer · Дополнить `apps/api/src/modules/family/remove.test.ts`, `apps/api/src/modules/family/remove-race.test.ts`, `apps/api/src/modules/reservations/deletion.test.ts` (FR-034, FR-035, FR-041…FR-043; US7.1–US7.3, US5.5; AC-11; D-42, D-47; N-PRV-06; SC-008): активная стёрта, подаренная — без профиля; «Подарено» без имени у admin и управляющего, снять её некому; ответы и отказы E-12 и CH-5 одинаковы при трёх состояниях; удалён владелец или ребёнок — подаренных на его желания нет; гонка E-12 с переходом. Удаление дарящего ждёт строку семьи (R-5)
- [x] T050 [US6] backend-dev · `wishlist.status = 'active'` в `lockShares` и правило дополнения записи — `apps/api/src/modules/feed/record.ts`; условие в `selectGrounds` — `apps/api/src/modules/reminders/repository.ts` (FR-039, FR-040; R-12). T048 зелёный
- [x] T051 [US7] backend-dev · `anonymizeGifted` — `apps/api/src/modules/reservations/repository.ts`, вызов до `DELETE "user"` — `apps/api/src/modules/family/membership.ts` (FR-041, FR-042; R-9). T049 зелёный

**Точка В**: `lint`, `typecheck` и C1 — код 0

Сценариев e2e у US6 и US7 нет: удаление участника требует последнего E-10 (R-16), а ленту и напоминания через год проверяет API (T048, T049). Экран удаления не меняется: диалоги и запросы закреплены в `apps/web/src/pages/FamilyPage.test.tsx` (F6, T084; FR-042).

### e2e и подтверждение падения для фаз 5 и 6

- [x] T052 [US4] test-engineer · Дополнить `e2e/history.spec.ts` сценарием US4: `parseMember1` — «Архив» и «Вы подарили», admin — имя, управляющий `accessOwner` — архив `accessOwnerChild` с именами; гость по ссылке — страница недействительной ссылки (US4.1, US4.3–US4.5; FR-010, FR-017; AC-8; SC-005). Вишлист, ссылка и бронь гостя — общие с T053: 1 × L-14, 1 × G-3. 360 px, axe, `ru` и `en` для `/shared/archive` и архивного вишлиста (P-48, SC-011)
- [x] T053 [US5] test-engineer · Дополнить `e2e/history.spec.ts` сценарием US5: «Подаренные» и «Не подарил(а)» участника, желание снова добавляется в вишлист; гость по личной ссылке после архива — «Вы подарили», снятие, повтор (US5.1–US5.3; FR-032, FR-033, FR-036; AC-6). 360 px, клавиатура, axe, `ru` и `en` для `/reservations` и `/s/reservation`. За весь файл ≤ 10 × G-1…G-5, 1 × L-14, ≤ 5 × L-12; пустые состояния — `emptyPoolMember`, только чтение (R-16)
- [x] T054 [US6] backend-dev · По запросу `test-engineer` временно сломать `apps/api`: `event_id` архивного сохранён и условие `status` в `selectGrounds` снято, запись ленты в переходе (T048); число броней в ответе E-12, `CASCADE` брони желания снят в тестовой БД (T049); текущее название в G-4 (T040). Тесты падают; откат, тестовая БД пересоздана, `git diff` пуст (P-10)

**Checkpoint**: все user stories работают

---

## Phase 7: Polish & Cross-Cutting Concerns

- [x] T055 test-engineer · Дополнить `apps/api/src/performance.test.ts` и запустить `RUN_PERF=1 pnpm vitest run --project api performance` на тихой машине (SC-010, N-PERF-01, P-35; R-17): p95 L-17, SH-4, RS-4 ≤ 300 мс, RS-3 ≤ 500 мс; переход 50 вишлистов по 500 желаний с 500 бронями ≤ 500 мс; первый запрос семьи после выпуска. Прежние роуты — сравнение с `main` на той же машине (P-47)
- [x] T056 test-engineer · Замерить пачку одновременных запросов (P-44; S-5) в `apps/api/src/performance.test.ts`: 30 запросов одной семьи в момент перехода и 30 другой — все ответили, переход один, пул не исчерпан. Числа — в отчёт; дефект — вопрос оркестратору до T063
- [x] T057 [P] frontend-dev · `pnpm build`, бандл `apps/web/dist` ≤ 250 КБ gzip, сейчас 221 (N-PERF-03). Больше — причина и предложение оркестратору
- [x] T058 [P] architect · Обновить `CLAUDE.md` («Структура», «Тесты», «Состояние», проект `history`, бюджеты R-16: G- ≤ 56; счёт 27; правила ADR-012, «Последствия»), `docs/domain-model.md` (поля Wishlist, WishlistItem, Reservation; D-45 — исключение управляющего) и `docs/plan.md`, 5.1 (проверка ленты с «подарено» выполнена); сверить `docs/permissions.md` с кодом
- [x] T059 оркестратор · `git fetch origin`; `main` ушёл вперёд — merge. Новые миграции `main` — `backend-dev` создаёт миграцию F9 в `apps/api/drizzle` заново и чистит `__drizzle_migrations` (P-17, P-28); `test-engineer` повторяет поиск P-15 и P-21 (P-40)
- [x] T060 оркестратор · C1 и C1a — код 0: `pnpm format:check && pnpm build && pnpm e2e`; порты свободны (P-19); расход лимитов сверен с R-16

**Точка Г**: C1 и C1a — код 0

- [x] T061 оркестратор · Пройти `specs/011-gift-history/quickstart.md` целиком, включая «Проверка выпуска» и «Проверка сбоя перехода», до ревью (P-14, P-36, P-41; N-BAK-03; S-1, S-4). Изменение поведения — правка спеки и новая задача
- [x] T062 security-reviewer · Финальное ревью диффа против `origin/main` после T056 и T061 (гейт 3): тайна брони, изоляция, гость, журналы, миграция; critical и high закрыты
- [x] T063 reviewer · Ревью диффа против `origin/main` после T056 и T061: спека, `contracts/api.md`, ADR-012, `CLAUDE.md`; находки закрыты
- [ ] T064 оркестратор · `/verify-spec` по `specs/011-gift-history/spec.md` после T062, T063 (гейт 2); код менялся после T060 — повторить C1 и C1a
- [x] T065 architect · Записать F9 в `docs/process-log.md`; Status `Implemented` в `specs/011-gift-history/spec.md`; обновить `docs/README.md`, `docs/plan.md`, 5.1
- [ ] T066 оркестратор · Подготовить описание PR по `.claude/skills/release/SKILL.md`: риски спеки, РК-1…РК-4 и T038-2…T038-4 с условиями пересмотра (P-5). Перед созданием — `git fetch origin main` (P-29). PR — только по явной команде владельца (C26)

---

## Dependencies & Execution Order

| Фаза            | Зависит от | Порядок внутри                                                                                              |
| --------------- | ---------- | ----------------------------------------------------------------------------------------------------------- |
| 1. Setup        | —          | T001 → T002                                                                                                 |
| 2. Foundational | 1          | T003–T010 → T011 → T012 → T013 → T015; T014 и T016 — после T011                                             |
| 3. US1–US3 (P1) | 2          | T017–T024 → T025 → T026 → T027 → T028; T029 → T030 → T031 → T032; точка Б → T033 → T034 → T035 → T036, T037 |
| 4. Гейт 3       | 3          | T038                                                                                                        |
| 5. US4, US5     | 4          | T039–T041 → T042 → T043; T044, T045 → T046 → T047                                                           |
| 6. US6, US7     | 4          | T048, T049 → T050 → T051; точка В → T052 → T053 → T054                                                      |
| 7. Polish       | 5, 6       | T055 → T056; T057, T058 → T059 → T060 → T061 → T062, T063 → T064 → T065 → T066                              |

- Фазы 5 и 6 идут одной волной «тесты → реализация → e2e», один агент на зону (P-7).
- `apps/api/src/modules/reservations/repository.ts` меняют T013, T015, T025, T028, T042, T043, T051: только последовательно.

## Волны запуска

| Волна | Запуски (в одной строке через `·` — параллельно)                                              | Итог               |
| ----- | --------------------------------------------------------------------------------------------- | ------------------ |
| 1     | оркестратор T001, затем `architect` T002                                                      | —                  |
| 2     | `test-engineer` T003–T010                                                                     | Падают новые тесты |
| 3     | `architect` T011                                                                              | —                  |
| 4     | `backend-dev` T012–T015 · `frontend-dev` T016                                                 | Точка А            |
| 5     | `test-engineer` T017–T024                                                                     | Падают новые тесты |
| 6     | `backend-dev` T025–T028 · `test-engineer` T029, T030 (только проект `web`)                    | API зелёный        |
| 7     | `frontend-dev` T031, T032                                                                     | Точка Б            |
| 8     | `test-engineer` T033, затем `backend-dev` T034, затем `test-engineer` T035                    | e2e US1–US3        |
| 9     | `test-engineer` ведёт подтверждение: `backend-dev` T036, затем `frontend-dev` T037            | Поломки откачены   |
| 10    | `security-reviewer` T038                                                                      | Гейт 3             |
| 11    | `test-engineer` T039–T041, T048, T049                                                         | Падают новые тесты |
| 12    | `backend-dev` T042, T043, T050, T051 · `test-engineer` T044, T045 (только проект `web`)       | API зелёный        |
| 13    | `frontend-dev` T046, T047                                                                     | Точка В            |
| 14    | `test-engineer` T052, T053; затем `backend-dev` T054                                          | Все истории        |
| 15    | `test-engineer` T055, T056 — без соседей (P-35); затем `frontend-dev` T057 · `architect` T058 | —                  |
| 16    | оркестратор T059, T060, T061                                                                  | Точка Г            |
| 17    | `security-reviewer` T062 · `reviewer` T063 — только чтение                                    | Гейт 3             |
| 18    | оркестратор T064; `architect` T065; оркестратор T066                                          | PR ждёт команды    |

## Implementation Strategy

- MVP — фазы 1–4: T001–T038. Отдельно в `main` не выпускается: без T050 и T051 архив пишет ленту, а удаление участника стирает «подарено» (plan.md).
- Далее — фазы 5 и 6 общей волной, затем Polish. PR один на фичу.

## Покрытие требований

| Требование | Задачи                             | Требование | Задачи                                               |
| ---------- | ---------------------------------- | ---------- | ---------------------------------------------------- |
| FR-001     | T017, T019, T025                   | FR-025     | T024                                                 |
| FR-002     | T007, T020, T027                   | FR-026     | T021, T027, T029, T031, T035, T039, T042, T044, T046 |
| FR-003     | T020, T027                         | FR-027     | T021, T029, T039                                     |
| FR-004     | T017, T019, T023, T025             | FR-028     | T011, T021, T027, T029, T031                         |
| FR-005     | T017, T023, T024, T025             | FR-029     | T021, T027, T029, T031                               |
| FR-006     | T003, T020, T027, T029, T031       | FR-030     | T022, T028, T044, T046                               |
| FR-007     | T017                               | FR-031     | T039, T040, T042, T044                               |
| FR-008     | T020                               | FR-032     | T040, T043, T045, T047, T053                         |
| FR-009     | T003, T017, T020                   | FR-033     | T040, T043, T045, T047, T053                         |
| FR-010     | T017, T022, T028, T052             | FR-034     | T040, T043, T045, T049                               |
| FR-011     | T020, T027                         | FR-035     | T040, T043, T045, T049                               |
| FR-012     | T018, T025                         | FR-036     | T040, T043, T045, T047, T053                         |
| FR-013     | T017, T018, T025                   | FR-037     | T008, T040, T043, T045, T047                         |
| FR-014     | T018, T025                         | FR-038     | T048                                                 |
| FR-015     | T018, T025                         | FR-039     | T048, T050                                           |
| FR-016     | T003, T008, T024, T030, T032, T035 | FR-040     | T048, T050                                           |
| FR-017     | T003, T039, T042, T044, T046, T052 | FR-041     | T049, T051                                           |
| FR-018     | T003, T039                         | FR-042     | T049, T051                                           |
| FR-019     | T011, T022, T028                   | FR-043     | T049                                                 |
| FR-020     | T011, T022, T028, T030, T032       | FR-044     | T021, T024, T039, T041                               |
| FR-021     | T004, T030, T032                   | FR-045     | T019, T041                                           |
| FR-022     | T024, T035, T041                   | FR-046     | T019, T024, T041                                     |
| FR-023     | T008, T024                         | FR-047     | T004, T016, T030, T044, T045                         |
| FR-024     | T021, T024                         | —          | —                                                    |

### Критерии, acceptance criteria, находки ревью плана

| ID     | Задачи     | ID    | Задачи                 | ID    | Задачи                                                                       |
| ------ | ---------- | ----- | ---------------------- | ----- | ---------------------------------------------------------------------------- |
| SC-001 | T017       | AC-1  | T017, T018, T035       | AC-12 | T020                                                                         |
| SC-002 | T024       | AC-2  | T017                   | AC-13 | T024, T035                                                                   |
| SC-003 | T024       | AC-3  | T020                   | S-1   | T009, T017, T019, T022, T023, T024, T025, T026, T028, T036, T038, T040, T061 |
| SC-004 | T022, T023 | AC-4  | T018                   | S-2   | T009, T015, T023, T038, T040, T043                                           |
| SC-005 | T039, T052 | AC-5  | T022, T030             | S-3   | T008, T009, T024, T038, T040, T043, T055                                     |
| SC-006 | T040       | AC-6  | T040, T053             | S-4   | T022, T028, T038, T040, T041, T043, T045, T047, T055, T061                   |
| SC-007 | T048       | AC-7  | T024                   | S-5   | T019, T025, T038, T056                                                       |
| SC-008 | T049       | AC-8  | T022, T024, T039, T052 | S-6   | T017, T025, T038                                                             |
| SC-009 | T021       | AC-9  | T020, T021             | S-7   | T018, T038                                                                   |
| SC-010 | T055       | AC-10 | T048                   | S-8   | T017, T025, T038                                                             |
| SC-011 | T035, T052 | AC-11 | T049                   | S-9   | T009, T015, T019, T026, T033, T038                                           |

### Сценарии

| Сценарий | Задачи           | Сценарий | Задачи           | Сценарий | Задачи           |
| -------- | ---------------- | -------- | ---------------- | -------- | ---------------- |
| US1.1    | T007, T017, T035 | US2.6    | T022             | US4.5    | T039, T044, T052 |
| US1.2    | T007, T017       | US2.7    | T022, T030, T035 | US4.6    | T039             |
| US1.3    | T007, T017       | US2.8    | T030             | US5.1    | T040, T045, T053 |
| US1.4    | T007, T020       | US2.9    | T018             | US5.2    | T040, T045, T053 |
| US1.5    | T020             | US2.10   | T018             | US5.3    | T040, T045, T053 |
| US1.6    | T021, T029       | US3.1    | T024, T035       | US5.4    | T040             |
| US1.7    | T021, T029       | US3.2    | T024             | US5.5    | T040, T049       |
| US1.8    | T020             | US3.3    | T029, T037       | US5.6    | T040, T045       |
| US1.9    | T007, T020       | US3.4    | T024             | US6.1    | T048             |
| US1.10   | T029, T035       | US3.5    | T024             | US6.2    | T048             |
| US2.1    | T018, T030, T035 | US3.6    | T021, T024       | US6.3    | T048             |
| US2.2    | T018             | US4.1    | T039, T044, T052 | US7.1    | T049             |
| US2.3    | T018             | US4.2    | T022, T039       | US7.2    | T049             |
| US2.4    | T018             | US4.3    | T022, T052       | US7.3    | T049             |
| US2.5    | T018             | US4.4    | T039, T044, T052 | —        | —                |

### Матрица прав F9 (`docs/permissions.md`), инварианты

T — разрешено, F — отказ или отсутствие данных.

| Действие                          | Владелец | Управляющий | Получатель | Член семьи | admin                        | Гость   |
| --------------------------------- | -------- | ----------- | ---------- | ---------- | ---------------------------- | ------- |
| Видеть архивный вишлист           | T: T021  | T: T021     | T: T039    | F: T039    | T: T039; F без доступа: T039 | F: T022 |
| Удалить архивный, отозвать доступ | T: T021  | T: T021     | F: T021    | F: T021    | F: T021                      | F: T041 |
| Менять архивный вишлист           | F: T021  | F: T021     | F: T021    | F: T021    | F: T021                      | F: T041 |
| Видеть «Подарено»                 | T: T008  | T: T039     | T: T039    | F: T039    | T: T039; своё: T024          | F: T039 |
| «Не подарил(а)» у своей брони     | —        | T: T040     | T: T040    | T: T040    | T: T040                      | T: T040 |
| Снять чужую гостевую отметку      | F: T024  | T: T040     | F: T040    | F: T040    | T: T040; F своё: T024        | F: T040 |
| Бронь в архиве и подаренного      | F: T024  | F: T022     | F: T022    | F: T022    | F: T022                      | F: T022 |

| Инвариант       | Задачи     | Инвариант | Задачи                 |
| --------------- | ---------- | --------- | ---------------------- |
| D-03, D-46, I-2 | T005, T022 | D-44, I-3 | T005, T017, T020, T021 |
| D-04, I-7       | T005, T049 | D-45, I-1 | T017, T018             |
| D-10, D-29      | T048       | D-47      | T040, T049             |
| D-15, I-6       | T020       | D-48      | T007, T020             |
| D-27            | T048       | I-4       | T017, T022             |
| D-42, D-43      | T040, T049 | I-5       | T008, T024             |

### Прежние тесты (R-15)

| Правка                                                                    | Задачи                       |
| ------------------------------------------------------------------------- | ---------------------------- |
| `selected-profile-coverage.test.ts`, `children/rights.test.ts`            | T021                         |
| `reservations/owner-privacy.test.ts`                                      | T024, T041                   |
| `ISOLATION_COVERED_ROUTES` без изменений; тест двух семей                 | T021, T041                   |
| Заготовки `Wish`, `Wishlist`, SH-3, L-16, RS-2, G-4                       | T003, T008 (API), T010 (web) |
| `MyReservationsPage.test.tsx`                                             | T045                         |
| Тесты гонок L-2, L-14, L-15, EV-2, EV-4, EV-5, RS-1, RS-3                 | T009                         |
| Коды ошибок: `schemas.test.ts`, `errors.test.ts`, `error-message.test.ts` | T003, T004                   |
