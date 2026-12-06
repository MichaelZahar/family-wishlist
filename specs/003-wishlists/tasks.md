---
description: 'Task list for F4 · Вишлисты'
---

# Tasks: F4 · Вишлисты

**Input**: Design documents from `/specs/003-wishlists/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/api.md, quickstart.md

**Tests**: обязательны. Конституция, принцип III: тест пишется первым и сначала падает.

**Organization**: задачи сгруппированы по user stories спеки. Обозначения: `L-n`, `EV-n` — роуты из `contracts/api.md`; `W-n` — роуты F2; `R-n` — решения из `research.md`; `I-n` — инварианты из `data-model.md`; `AC-n` — acceptance criteria брифа `docs/briefs/F4-wishlists.md`.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: можно выполнять параллельно (другие файлы, нет зависимости от незавершённых задач)
- **[Story]**: user story спеки (US1…US6)
- Тесты лежат рядом с кодом: `*.test.ts`, `*.test.tsx`; e2e — в `e2e/`
- Выполненная задача отмечается `[x]` в нижнем регистре (C23)

## Правила выполнения

- Перед завершением каждой фазы: `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1).
- Тест раньше реализации (конституция III): в задаче теста ошибка `tsc` от ещё не созданного модуля, экспорта или типа считается падением теста. `test-engineer` завершает задачу теста, когда `pnpm lint` и `pnpm typecheck` дают ошибки только от ещё не созданных модулей и экспортов, а `pnpm test` — падения только новых тестов задачи. Код 0 по C1 — в задаче реализации (решение человека 2026-12-05, F2).
- Если hook `check.mjs` блокирует остановку агента из-за ошибок `tsc` от ещё не созданных модулей и экспортов — заглушки НЕ создаются: агент перечисляет ожидаемые ошибки в отчёте и останавливается повторно (hook повторно не блокирует).
- Тест к уже работающему коду (US2, часть US3) ДОЛЖЕН подтвердить падение временной поломкой продукта; результат — в отчёте `test-engineer` (конституция III, P-8).
- Права проверяются только через `apps/api/src/authz/policy.ts` (C12). Обработчик: `requireActor` (`apps/api/src/auth/session.ts`) → `assertCan` → `ownProfile(actor)` → формат параметров пути (`isUuid`, `apps/api/src/db/uuid.ts`, иначе `404`) → репозиторий → проверки дат (`400`) и лимитов (`409`) (C19, R-2).
- Каждый метод `apps/api/src/modules/wishlists/repository.ts` и `apps/api/src/modules/events/repository.ts` принимает `ProfileScope` первым аргументом и фильтрует по `family_id` и владельцу (C5, I-2). Фильтр доступа в обработчике ЗАПРЕЩЁН.
- Ответы сериализуются схемами контракта; желание — `wishSchema` F2. Полей брони, `familyId`, `profileId`, `ownerProfileId`, `position` в ответе нет (C13, N-PRV-01, R-17).
- `auth.api.*` вызывается через свойство в момент вызова (C21); в F4 Better Auth вызывают только существующие механизмы сессии F1.
- Роут с параметром пути, его запись в `ISOLATION_COVERED_ROUTES` (`apps/api/src/test/isolation.ts`) и вызов `expectIsolated` в названном файле — в задаче роута: иначе падает `apps/api/src/modules/route-coverage.test.ts`. Таблица записей — `contracts/api.md`, «Изоляция».
- Маршруты F4 в `apps/web/src/App.tsx` — внутри `SessionLayout`, под `RequireAuth`, рядом с маршрутами F1 и F2.
- Каждая строка UI — ключ i18n в `ru.json` и `en.json` одновременно (C15); совпадение наборов ключей проверяет `apps/web/src/i18n/index.test.ts`.
- e2e: F4 не тратит E-1 и E-10 (`quickstart.md`); каждый файл и блок указывает «Расход лимитов: 0 × E-1, 0 × E-10». Вишлисты и события admin общей семьи сценарий удаляет в конце: лимит 50 (D-15, D-17). Выход из общей сессии admin (`SHARED_ADMIN_STATE`) ЗАПРЕЩЁН.
- Email, пароли, токены и cookie не попадают в логи и снимки тестов (C14).
- Контракт в `packages/shared` меняют только задачи T002–T007; расхождение с `contracts/api.md` — стоп и вопрос человеку (C3, конституция IV).
- Тесты API в одном worktree запускает один агент (`CLAUDE.md`, «Тесты»); БД — `wishlist_003_wishlists_test` (C4).
- Волны P-7 (`docs/plan.md`, 4.1): в истории P2 и ниже — волна тестов, затем реализация (`backend-dev` и `frontend-dev` параллельно), затем e2e; один агент на зону за волну.

## Исполнители

Оркестратор — главная сессия. Задачу выполняет агент-владелец зоны (конституция VII, `.claude/agents`).

| Задачи                                                                                                                                                                                                    | Агент                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Контракт и его тесты, документы: T002–T007, T081, T082; отметка статуса `Implemented` в T085                                                                                                              | `architect`                     |
| Тесты и тестовые помощники: T008, T012, T014, T016, T017, T019, T021, T023–T032, T040–T042, T045–T049, T053–T055, T059–T065, T071, T072, T076–T078, все `e2e/` (T038, T044, T052, T058, T070, T075, T079) | `test-engineer`                 |
| Остальные задачи с путями `apps/api/**`, миграция                                                                                                                                                         | `backend-dev`                   |
| Остальные задачи с путями `apps/web/**`                                                                                                                                                                   | `frontend-dev`                  |
| T039                                                                                                                                                                                                      | `security-reviewer`             |
| T083                                                                                                                                                                                                      | `security-reviewer`, `reviewer` |
| T001, T080, T084, T085 (кроме отметки статуса), T086                                                                                                                                                      | оркестратор                     |

Запись роута в `ISOLATION_COVERED_ROUTES` вносит `backend-dev` в задаче роута, как T033 F2.

---

## Phase 1: Setup

**Purpose**: исходное состояние ветки

Новых зависимостей и переменных окружения нет: P-1, P-2, P-4 не применяются (`research.md`, «Новые зависимости»).

- [x] T001 Проверить исходное состояние ветки `003-wishlists`: `.env.local` worktree указывает на `wishlist_003_wishlists`, `wishlist_003_wishlists_test`, порты 3010 и 5183 (ADR-006, C4); `pnpm install`, `pnpm db:up`, `pnpm db:migrate`; `pnpm lint && pnpm typecheck && pnpm test` — код 0 до первых изменений. Красный прогон — стоп и разбор до T002

---

## Phase 2: Foundational

**Purpose**: контракт, таблицы, права, коды ошибок, курсор, правило дат, основа web — для всех user stories

**⚠️ CRITICAL**: user stories не начинаются, пока фаза не завершена

### Контракт

- [x] T002 [P] Написать тест `packages/shared/src/events/schemas.test.ts` по `contracts/api.md`, «Типы» (FR-031, R-8, R-9): `type` — `birthday`, `anniversary`, `custom` принимаются, `holiday` и `""` → `invalid_value`; `title` — обрезка, `"   "` → `too_small`, 200 / 201 символ, U+0000 и U+007F → `invalid_format`; `date` — `"2028-02-29"` принимается, `"2027-02-29"`, `"2027-13-01"`, `"27-01-01"` → `invalid_format`, `"1900-01-01"` и `"2100-12-31"` принимаются, `"1899-12-31"` → `too_small`, `"2101-01-01"` → `too_big`; `yearly` отсутствует → `invalid_type`; прошедшая дата схемой не отклоняется (R-8, правило — в API); `eventSchema` — ключи ровно `id`, `type`, `title`, `date`, `yearly`, `createdAt`, `.encode` отбрасывает `familyId`, `profileId`; `defaultYearly('birthday') === true`, `defaultYearly('anniversary') === true`, `defaultYearly('custom') === false` (FR-049); `EVENT_LIMIT === 50`; примеры EV-2 таблицы «Примеры ошибок валидации» контракта, кроме строки «вчера в UTC−12», дают ровно указанные `fields`. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T003 [P] Написать тест `packages/shared/src/wishlists/schemas.test.ts` по `contracts/api.md`, «Типы» (FR-005, R-10, R-6): `title` — обрезка, `"   "` → `too_small`, 200 / 201, U+0000 → `invalid_format`; `eventId` — UUID, `null` и отсутствие принимаются, не-UUID → `invalid_format`; `eventId` и `newEvent` вместе → `{ path: "newEvent", code: "custom" }`; ошибка в `newEvent.title` — путь `newEvent.title`; `addWishesInputSchema` — `[]` → `too_small`, 51 UUID → `too_big`, `"not-a-uuid"` → `{ path: "wishIds.0", code: "invalid_format" }`, повтор UUID принимается; `wishlistSchema` — ключи ровно `id`, `title`, `event`, `createdAt`, `event` — `Event` или `null`, `.encode` отбрасывает `familyId`, `ownerProfileId`; `wishlistsResponseSchema` — ≤ `WISHLIST_LIMIT`; `wishlistWishesQuerySchema` — `cursor` 1…32; `wishlistWishesResponseSchema` — элементы `wishSchema` F2, ≤ 50; `wishlistPoolResponseSchema` — элемент `wishSchema` + `inWishlist: boolean`; `wishWishlistsResponseSchema` — `wishlistIds: uuid[]` ≤ 50; `WISHLIST_LIMIT === 50`, `WISHLIST_WISHES_PAGE_SIZE === 50`; примеры L-2 и L-7 таблицы «Примеры ошибок валидации» дают ровно указанные `fields`. Тест падает
- [x] T004 [P] Дополнить тест `packages/shared/src/auth/schemas.test.ts`: `contractCodes` — 15 кодов, включая `WISHLIST_LIMIT_REACHED` и `EVENT_LIMIT_REACHED` (`contracts/api.md`, «Общие правила»; R-3). Тест падает
- [x] T005 Создать `packages/shared/src/events/schemas.ts` строго по `contracts/api.md`, «Схемы `packages/shared`»: `EVENT_TYPES`, `eventTypeSchema`, `EVENT_LIMIT`, `EVENT_DATE_MIN`, `EVENT_DATE_MAX`, `eventTitleSchema` (правила `wishTitleSchema` F2), `eventDateSchema` (`z.iso.date()` и границы), `eventInputSchema`, `eventSchema` и `eventsResponseSchema` без `.transform()`, `defaultYearly`, типы. Тест T002 зелёный
- [x] T006 Создать `packages/shared/src/wishlists/schemas.ts` строго по `contracts/api.md`: `WISHLIST_LIMIT`, `WISHLIST_WISHES_PAGE_SIZE`, `wishlistTitleSchema`, `wishlistInputSchema` (входной тип — `z.input`), `wishlistSchema`, `wishlistsResponseSchema`, `wishlistWishesQuerySchema`, `wishlistWishesResponseSchema`, `wishlistPoolResponseSchema`, `addWishesInputSchema`, `wishWishlistsResponseSchema` и типы. Реэкспорт `events` и `wishlists` из `packages/shared/src/index.ts`. Тест T003 зелёный
- [x] T007 Добавить `WISHLIST_LIMIT_REACHED`, `EVENT_LIMIT_REACHED` в `ERROR_CODES` `packages/shared/src/auth/errors.ts`. `pnpm vitest run --project shared` — код 0

### Таблицы

- [x] T008 Написать тесты `apps/api/src/db/schema/event.test.ts` и `apps/api/src/db/schema/wishlist.test.ts` по `data-model.md`, «Ограничения» (прямые вставки Drizzle, как `wish.test.ts` F2): БД отклоняет нарушения `event_type_check` — `type IN ('birthday', 'anniversary', 'custom')` (`holiday`); `event_title_check` и `wishlist_title_check` — `char_length(title) BETWEEN 1 AND 200 AND title = btrim(title)` (пустое, 201 символ, пробел по краям); `event_date_check` — `date BETWEEN '1900-01-01' AND '2100-12-31'` (`1899-12-31`, `2101-01-01`); `wishlist_item_position_check` — `position > 0` (`0`); `wishlist_item_position_uidx` — `UNIQUE (wishlist_id, position)` (код `23505`); PK `(wishlist_id, wish_id)` — повтор желания `23505`; `yearly` без значения → `23502`; строка без `family_id` в каждой из трёх таблиц → `23502`; `id` и `created_at` задаёт БД, `created_at` — с точностью до миллисекунды; удаление вишлиста удаляет `wishlist_item` (`ON DELETE CASCADE`, D-14); удаление события обнуляет `wishlist.event_id` (`ON DELETE SET NULL`, D-14); удаление профиля и семьи удаляет события, вишлисты, состав. Тест падает
- [x] T009 Создать `apps/api/src/db/schema/event.ts` по `data-model.md`, «`event`»: столбцы, `date`—`mode: 'string'`, `created_at`—`timestamptz(3)` `DEFAULT now()`, `event_type_check`, `event_title_check`, `event_date_check`, FK с `ON DELETE CASCADE`, индекс `event_owner_idx` `(family_id, profile_id, created_at DESC, id DESC)`
- [x] T010 Создать `apps/api/src/db/schema/wishlist.ts` по `data-model.md`: `wishlist` (`event_id` → `event.id` `ON DELETE SET NULL`, `wishlist_title_check`, `wishlist_owner_idx` `(family_id, owner_profile_id, created_at DESC, id DESC)`, `wishlist_event_idx` `(event_id) WHERE event_id IS NOT NULL`) и `wishlist_item` (PK `(wishlist_id, wish_id)`, `family_id`, `position integer`, `wishlist_item_position_check`, `wishlist_item_position_uidx`, `wishlist_item_wish_idx` `(wish_id)`, FK с `ON DELETE CASCADE`). Экспорт обеих схем из `apps/api/src/db/schema/index.ts`
- [x] T011 Сгенерировать миграцию `pnpm db:generate` в `apps/api/drizzle/0002_*.sql`; проверить SQL: только `CREATE TABLE event`, `wishlist`, `wishlist_item`, все ограничения и индексы `data-model.md`, `ON DELETE SET NULL` у `wishlist.event_id`; `wish` и `profile` не меняются (N-BAK-03). Применить `pnpm db:migrate`. Тест T008 зелёный

### Права и ошибки

- [x] T012 [P] Дополнить тест `apps/api/src/authz/policy.test.ts` по `docs/permissions.md`, «Вишлисты», «События и напоминания» (R-1, R-22, N-SEC-01): столбец «Владелец» ✅ — `wishlist.view`, `wishlist.edit`, `event.view`, `event.edit` для `member` и `admin`, название теста ссылается на «Владелец» и R-1; `ownProfile(actor)` возвращает `{ familyId: actor.familyId, profileId: actor.profileId }`; объектный литерал не присваивается `ProfileScope` (`// @ts-expect-error`). Ячейки «Член семьи» ❌ и «admin» ❌ — в `expectIsolated` историй. Тест падает
- [x] T013 Добавить в `apps/api/src/authz/policy.ts` действия `wishlist.view`, `wishlist.edit`, `event.view`, `event.edit` строками таблицы прав и `ownProfile(actor): ProfileScope` с брендированным типом (R-1). Тест T012 зелёный
- [x] T014 [P] Дополнить тест `apps/api/src/plugins/errors.test.ts` (R-3): `new AppError('VALIDATION_ERROR', 'VALIDATION_ERROR', [{ path: 'date', code: 'custom' }])` из обработчика → `400`, конверт с `fields`; без `fields` — конверт без ключа `fields`, как раньше; `WISHLIST_LIMIT_REACHED`, `EVENT_LIMIT_REACHED` → `409`. Тест падает
- [x] T015 Добавить необязательный аргумент `fields` в `AppError` и его передачу в конверт, статусы `409` для новых кодов в `ERROR_STATUS` — `apps/api/src/plugins/errors.ts`. Тест T014 зелёный

### Тестовые помощники, курсор, даты

- [x] T016 Добавить в `apps/api/src/test/factories.ts` фабрики `createEvent(ctx, { family, profileId, ...поля })`, `createWishlist(ctx, { family, profileId, eventId?, title?, createdAt? })`, `addToWishlist(ctx, { wishlistId, wishId, familyId, position? })` — прямые вставки; без переопределений — валидные строки. Тест фабрик — `apps/api/src/test/factories.test.ts`. Тест и реализация помощника в одной задаче — исключение: помощник не код продукта
- [x] T017 [P] Написать тест `apps/api/src/modules/wishlists/cursor.test.ts` (R-5): `encodePositionCursor(n)` — base64url десятичной строки, длина ≤ 32; `decodePositionCursor(encodePositionCursor(n)) === n`; не base64url, `"0"`, `"-1"`, `"1.5"`, `"01"`, `"abc"`, пустая строка, число больше `2147483647` → результат «невалиден», а не исключение. Тест падает
- [x] T018 Реализовать `apps/api/src/modules/wishlists/cursor.ts`: `encodePositionCursor`, `decodePositionCursor` (R-5). Тест T017 зелёный
- [x] T019 [P] Написать тест `apps/api/src/modules/events/dates.test.ts` (R-8, ✅ Q-45, D-16, D-18): `todayUtcMinus12(new Date('2026-12-06T11:59:59.999Z')) === '2026-12-05'`, `'2026-12-06T12:00:00.000Z'` → `'2026-12-06'`; `isPastOneTime({ yearly: false, date }, now)` — дата, равная «сегодня», не прошла, предыдущая — прошла; `yearly: true` — никогда не прошла; правило EV-4 `rejectsEventDate(previous, next, now)` — неизменённая прошедшая дата разового события принимается, изменённая на прошедшую отклоняется, ежегодное → разовое с прошедшей датой отклоняется. Тест падает
- [x] T020 Реализовать `apps/api/src/modules/events/dates.ts`: `todayUtcMinus12`, `isPastOneTime`, `rejectsEventDate` (R-8). Тест T019 зелёный

### Основа web

- [x] T021 [P] Дополнить тест `apps/web/src/i18n/error-message.test.ts`: `WISHLIST_LIMIT_REACHED` → `errors.wishlistLimitReached`, `EVENT_LIMIT_REACHED` → `errors.eventLimitReached` (`contracts/api.md`, «Коды ошибок конверта»). Тест падает
- [x] T022 Добавить коды в `apps/web/src/i18n/error-message.ts`; ключи `errors.wishlistLimitReached`, `errors.eventLimitReached` в `apps/web/src/i18n/locales/ru.json` и `en.json`; ключи кэша R-19 в `apps/web/src/api/query-keys.ts`. Тест T021 зелёный

**Checkpoint**: миграция `0002` применена; `pnpm vitest run --project shared` и `pnpm test` зелёные

---

## Phase 3: User Story 1 - Вишлист из желаний пула (Priority: P1) 🎯 MVP

**Goal**: пользователь создаёт вишлист и добавляет в него желания из пула со страницы вишлиста (FR-001…FR-008, FR-010…FR-014, FR-017, FR-018, FR-020, FR-021; L-1, L-2 без события, L-3, L-6 первая страница, L-7, L-9 первая страница)

**Independent Test**: войти, создать в пуле три желания, создать вишлист, добавить в него два желания со страницы вишлиста — вишлист первым в списке, в нём два желания, в пуле — все три

Роуты с параметром пути L-3, L-6, L-7, L-9 появляются здесь: их `expectIsolated` и записи `ISOLATION_COVERED_ROUTES` — в этой истории, а не в US2 (`route-coverage.test.ts`). US2 проверяет остальную приватность.

### Tests for User Story 1

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек: ожидаемые ошибки — в отчёте, повторная остановка («Правила выполнения»).

- [x] T023 [P] [US1] Тесты `apps/api/src/modules/wishlists/create.test.ts` и `apps/api/src/modules/wishlists/list.test.ts` для L-2 без события и L-1: AC-1 — `201 Wishlist`, ключи ровно как в `wishlistSchema`, `event: null`; строка с `family_id` и `owner_profile_id` актора (I-1); L-1 — пустой список `{ wishlists: [] }`, новые первыми, при равном `createdAt` — по `id` убыванию (✅ Q-38, FR-002); AC-15 — `"   "`, 201 символ, U+0000 → `400` с `fields` контракта, строк нет; AC-16 — при 50 вишлистах → `409 WISHLIST_LIMIT_REACHED`, строк 50 (FR-004); D-15, SC-005 — 49 вишлистов и 10 одновременных L-2 → ровно одно `201` и девять `409`, строк 50; после удаления фабрикой одного из 50 — создание проходит (Edge Cases); без сессии → `401`; невалидное тело без сессии → `400` (R-2); FR-045 — без `Origin` и с чужим → `403 ORIGIN_NOT_ALLOWED`, строк нет; `Cache-Control: no-store`
- [x] T024 [P] [US1] Тест `apps/api/src/modules/wishlists/get.test.ts` для L-3: владелец → `200 Wishlist`; `expectIsolated` — member на вишлист admin, admin на вишлист member той же семьи (AC-13, ✅ Q-41), актор другой семьи (AC-14, N-SEC-02); рядом — тот же запрос под владельцем даёт `200`; несуществующий UUID и не-UUID → тот же `404` (FR-042); параметр длиннее 100 символов → `400`, `fields: []`; без сессии → `401`, в том числе для не-UUID (C19)
- [x] T025 [P] [US1] Тест `apps/api/src/modules/wishlists/wishes.test.ts` для L-6, первая страница: пустой вишлист → `{ wishes: [], nextCursor: null }`; желания по `position` возрастанию (FR-013); элемент — ключи ровно как в `wishSchema` F2 (FR-017, C13); желание, удалённое фабрикой (`deletedAt`), не показывается (D-09, FR-018, R-12); изменённое фабрикой название видно (FR-010); `expectIsolated` — актор той же семьи и другой семьи; без сессии → `401`; рядом — тот же запрос под владельцем даёт успех; несуществующий UUID и не-UUID → тот же `404` (FR-042)
- [x] T026 [P] [US1] Тест `apps/api/src/modules/wishlists/add-wishes.test.ts` для L-7: AC-2 — `204`; два желания встают после ранее добавленных в порядке пула (`createdAt` убывает, FR-014); в пуле желаний столько же (FR-016); повтор `wishId` в теле и уже входящее желание — без изменений, позиции прежние (FR-012); удалённое фабрикой и несуществующее желание в пакете → `404`, вишлист не изменён (R-6, Edge Cases); `wishIds: []`, 51 элемент, не-UUID → `400` по контракту; одно желание в двух вишлистах (R-LST-02); два одновременных L-7 в один вишлист → позиции уникальны и без повторов желаний (R-6); `expectIsolated` по `wishlistId` — актор той же семьи и другой семьи, БД без изменений; без сессии → `401`; FR-045 — без `Origin` и с чужим → `403`, БД без изменений; рядом — тот же запрос под владельцем даёт успех; несуществующий UUID и не-UUID → тот же `404` (FR-042); подзапросы к `wishlist_item` с `family_id` области: строка состава с тем же `wishlist_id`, вставленная фабрикой с `family_id` другой семьи, не влияет на `max(position)` (D2, R-6)
- [x] T027 [P] [US1] Тест `apps/api/src/modules/wishlists/pool.test.ts` для L-9, первая страница: порядок и размер как W-1 F2; `inWishlist: true` у желаний вишлиста, `false` у остальных (FR-020); удалённые желания не показываются; элемент — ключи `wishSchema` + `inWishlist`; `expectIsolated` — актор той же семьи и другой семьи; без сессии → `401`; рядом — тот же запрос под владельцем даёт успех; несуществующий UUID и не-UUID → тот же `404` (FR-042); строка `wishlist_item` с чужим `family_id` не даёт `inWishlist: true` (R-15)
- [x] T028 [P] [US1] Тест `apps/web/src/components/WishlistForm.test.tsx` (FR-005, FR-006): поле «Название» с подписью; пробелы по краям обрезаются до запроса; ошибки `wishlistInputSchema` — под полем без запроса; ошибки сервера `fields` → ключи по таблице «Ошибки полей формы» контракта; `409 WISHLIST_LIMIT_REACHED` → `errors.wishlistLimitReached` над формой. Поля события — US5 (T065)
- [x] T029 [P] [US1] Тест `apps/web/src/pages/WishlistsPage.test.tsx` и дополнение `apps/web/src/pages/Layout.test.tsx`: пустой список — `wishlists.list.empty` и действие «Создать вишлист» на `/wishlists/new` (FR-007); элемент — название ссылкой на `/wishlists/:wishlistId`; в навигации ссылка `nav.wishlists` на `/wishlists` после `nav.wishes`
- [x] T030 [P] [US1] Тест `apps/web/src/pages/WishlistCreatePage.test.tsx`: успешное создание ведёт на `/wishlists/:wishlistId` и инвалидирует `['wishlists']` (R-19); `400` с `fields` — ошибка под полем
- [x] T031 [P] [US1] Тест `apps/web/src/pages/WishlistPage.test.tsx`: пустой вишлист — `wishlists.view.empty` и действие «Добавить желания из пула» на `/wishlists/:wishlistId/add` (FR-021); желание — название ссылкой на `/wishes/:wishId`, цена через `Price`, ссылка через `WishUrl` (FR-017); при `nextCursor: null` кнопки «Показать ещё» нет
- [x] T032 [P] [US1] Тест `apps/web/src/pages/WishlistAddPage.test.tsx` (FR-008, FR-020): желания пула с флажками и подписью; `inWishlist: true` — отметка `wishlists.add.inWishlist`, флажок неактивен; «Добавить» отправляет один `POST /api/wishlists/:id/wishes` с выбранными `wishIds`, инвалидирует `['wishlists', id, 'wishes']` и `['wishlists', id, 'pool']`, ведёт на вишлист; без выбора кнопка недоступна; выбрано 50 желаний — остальные флажки неактивны, сообщение `wishlists.add.selectionLimit`, в L-7 уходит ≤ 50 `wishIds` (контракт, «Страницы web»)

### Implementation for User Story 1

- [x] T033 [US1] Создать `apps/api/src/modules/wishlists/repository.ts` (R-1, R-4, R-6, R-7, R-12, R-15): `listWishlists(scope)`; `createWishlist(scope, input)` — транзакция: `SELECT … FROM profile … FOR NO KEY UPDATE`, `count(*)`, `≥ 50` → `WISHLIST_LIMIT_REACHED`, вставка; `findWishlist(scope, id)`; `listWishes(scope, wishlistId)` — 51 строка, `JOIN wish … deleted_at IS NULL`, `ORDER BY position`; `addWishes(scope, wishlistId, wishIds)` — транзакция R-6: блокировка вишлиста `FOR NO KEY UPDATE`, все `wishIds` в области и не удалены, иначе «не найдено», вставка `max(position) + row_number() OVER (ORDER BY created_at DESC, id DESC)` для новых; `poolPage(scope, wishlistId, after?)` — запрос W-1 F2 с `inWishlist` через `EXISTS (… wishlist_item.family_id = scope.familyId AND wishlist_id AND wish_id)`. Все подзапросы к `wishlist_item`, включая `max(position)` и «уже входит», фильтруют `wishlist_item.family_id = scope.familyId` (C5, R-6, R-15). `family_id` и владелец — только из `scope` (I-1)
- [x] T034 [US1] Реализовать L-1, L-2 (без `eventId` и `newEvent`; их обработка — T067), L-3, L-6 (первая страница), L-7, L-9 (первая страница) в `apps/api/src/modules/wishlists/routes.ts`: порядок проверок «Правила выполнения»; L-9 — `assertCan` `wishlist.view` и `wishPool.view`; L-2 → `201`, L-7 → `204`. Зарегистрировать `wishlistRoutes` в `apps/api/src/app.ts`. Записи `GET /api/wishlists/:wishlistId`, `GET /api/wishlists/:wishlistId/wishes`, `POST /api/wishlists/:wishlistId/wishes`, `GET /api/wishlists/:wishlistId/pool` в `ISOLATION_COVERED_ROUTES`. Тесты T023–T027 и `route-coverage.test.ts` зелёные
- [x] T035 [P] [US1] Создать `apps/web/src/api/wishlists.ts`: `useWishlists()`, `useWishlist(id)`, `useWishlistWishes(id)` и `useWishlistPool(id)` (`useInfiniteQuery`), `useCreateWishlist()`, `useAddWishes(id)` с инвалидацией R-19
- [x] T036 [US1] Реализовать `apps/web/src/components/WishlistForm.tsx` на `FormField` (поле названия; блок события — T069); ключи `wishlists.form.title`, `wishlists.form.save`, `wishlists.form.errors.*` в `ru.json` и `en.json`
- [x] T037 [US1] Реализовать `apps/web/src/pages/WishlistsPage.tsx`, `WishlistCreatePage.tsx`, `WishlistPage.tsx` (просмотр, пустое состояние, ссылка на добавление), `WishlistAddPage.tsx`; маршруты `/wishlists`, `/wishlists/new`, `/wishlists/:wishlistId`, `/wishlists/:wishlistId/add` в `apps/web/src/App.tsx`; ссылка `nav.wishlists` в `apps/web/src/pages/Layout.tsx`; ключи `nav.wishlists`, `wishlists.list.*`, `wishlists.new.title`, `wishlists.view.empty`, `wishlists.view.addWishes`, `wishlists.view.backToList`, `wishlists.add.*` в `ru.json` и `en.json`. От 360 px (N-UX-01). Тесты T028–T032 зелёные; ограничение 50 отметок на `WishlistAddPage` и ключ `wishlists.add.selectionLimit` в `ru.json` и `en.json`; порядок навигации — «Мои желания», «Мои вишлисты», затем «События» (T069) (контракт, «Страницы web»)
- [x] T038 [US1] Создать помощник `e2e/support/wishlists.ts` (создание вишлистов и событий через L-2, EV-2 из контекста страницы с `Origin`; удаление созданных в конце сценария) и e2e `e2e/wishlists.spec.ts`, блок US1 — шаги 1–4 `quickstart.md`: пустое состояние — профиль `SHARED_EMPTY_POOL_STATE`; вишлист и добавление 5 желаний — admin общей семьи (`SHARED_ADMIN_STATE`), желания создаются через W-2 (`e2e/support/wishes.ts`) (AC-1, AC-2); повторное открытие пула для выбора — 5 отмечены «уже в вишлисте»; вишлист с названием из пробелов — ошибка под полем, вишлист не создан (AC-15). AC-16 — только тесты API (T023). Расход лимитов: 0 × E-1, 0 × E-10
- [x] T039 [US1] Ревью безопасности US1 (P-3, гейт 3): агент `security-reviewer` по диффу `origin/main...HEAD` — `apps/api/src/authz/policy.ts`, `apps/api/src/plugins/errors.ts`, `apps/api/src/modules/wishlists/**`, `apps/api/src/db/schema/event.ts`, `wishlist.ts`, миграция `0002`, `packages/shared/src/events/**`, `packages/shared/src/wishlists/**`. Находки HIGH и MEDIUM: тест (`test-engineer`) и исправление (владелец зоны) до начала Phase 4; запись — `docs/process-log.md`, F4, «Находки ревью»

Исправление S-1 ревью T039 (решение человека 2026-12-06; `research.md`, R-13): тест — `test-engineer` в `apps/api/src/db/schema/wishlist.test.ts` (вставка `wishlist_item` с `family_id`, отличным от `family_id` вишлиста, → `23503`); схема `apps/api/src/db/schema/wishlist.ts` и миграция `apps/api/drizzle/0003_*.sql` — `backend-dev`. Новой задачи нет.

**Checkpoint**: AC-1, AC-2, AC-15 проходят в API-тестах и e2e; AC-16 — только тесты API; ревью US1 закрыто

---

## Phase 4: User Story 2 - Приватность вишлистов и событий (Priority: P1)

**Goal**: вишлисты и их состав видит и меняет только владелец; чужие желания не попадают в вишлист (FR-039…FR-043, SC-003, D-02)

**Independent Test**: два взрослых в одной семье и третий в другой; каждый из двух других читает вишлист владельца, добавляет в свой вишлист желание владельца — `404`, данные не изменены

События (сценарии 1, 3, 6) проверяются в US5 (T059–T061): роутов событий до US5 нет. Изменение и удаление чужого вишлиста — в US4 (T053, T054). Код US1 уже ограничен областью: падение новых тестов подтверждается временной поломкой (P-8).

### Tests for User Story 2

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек: ожидаемые ошибки — в отчёте, повторная остановка («Правила выполнения»).

- [x] T040 [P] [US2] Тест `apps/api/src/modules/wishlists/forbidden.test.ts` (C19, R-22): частичный мок `vi.mock('../../authz/policy.js', async (importOriginal) => ({ ...(await importOriginal()), assertCan: vi.fn() }))`, отказ — `mockImplementation`, бросающий `AppError('FORBIDDEN')`; L-1, L-2, L-3, L-6, L-7, L-9 → `403 FORBIDDEN` одинаково для своего, чужого и не-UUID `wishlistId`; БД без изменений. В файлах из `ISOLATION_COVERED_ROUTES` мока нет
- [x] T041 [P] [US2] Тест `apps/api/src/modules/wishlists/privacy.test.ts` (AC-12, AC-14, D-02, ✅ Q-40): member и admin одной семьи — каждый в L-1 видит только свои вишлисты, вишлисты другой семьи отсутствуют (сценарий 6); L-2 с `familyId` и `ownerProfileId` чужого профиля в теле создаёт вишлист актора (I-1); L-7 с желанием другого профиля той же семьи и с желанием другой семьи → `404`, снимок `dbSnapshot` без изменений (сценарий 2); пакет «своё + чужое» → `404`, своё не добавлено; L-9 не показывает чужих желаний; подтверждение падения — временное снятие условия владельца в выборке желаний L-7 (P-8)
- [x] T042 [P] [US2] Дополнить тесты `apps/web/src/pages/WishlistPage.test.tsx` и `apps/web/src/App.test.tsx`: `404` вишлиста → `errors.notFound` и ссылка `wishlists.view.backToList` на `/wishlists`, данных нет; без сессии `/wishlists`, `/wishlists/new`, `/wishlists/:id`, `/wishlists/:id/add` ведут на `/login` (FR-043, сценарий 5)

### Implementation for User Story 2

- [x] T043 [US2] Реализовать в `apps/web/src/pages/WishlistPage.tsx` состояние `404`: текст `errors.notFound` и ссылка `wishlists.view.backToList` на `/wishlists`; ключ `wishlists.view.backToList` в `ru.json` и `en.json` (`frontend-dev`). Падения T040, T041 после восстановления продукта — только при расхождении кода US1 с тестом: правку вносит `backend-dev` в задаче T034. Тест T042 зелёный
- [x] T044 [US2] Дополнить e2e `e2e/wishlists.spec.ts`, блок US2 — шаги 15–16 (вишлист), 20 `quickstart.md`: два контекста (`openContext`) — admin общей семьи и участник общей семьи (`readSharedFamily().member`); member открывает адрес вишлиста admin — «не найдено» без данных (AC-13); каждый видит в списке только свои вишлисты; выход — только в контексте member, после выхода `/wishlists` ведёт на `/login`. Расход лимитов: 0 × E-1, 0 × E-10; входов member — 1

**Checkpoint**: AC-12…AC-14 для L-1…L-3, L-6, L-7, L-9 проходят; `route-coverage.test.ts` зелёный

---

## Phase 5: User Story 3 - Желание в нескольких вишлистах (Priority: P2)

**Goal**: отметка вишлистов на странице желания, исключение желания из вишлиста, удалённое и изменённое желание в вишлистах (FR-009, FR-010, FR-015, FR-016, FR-018; L-8, L-10)

**Independent Test**: создать два вишлиста и желание, на странице желания отметить оба вишлиста — желание в обоих; исключить его из одного — оно во втором и в пуле

### Tests for User Story 3

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек: ожидаемые ошибки — в отчёте, повторная остановка («Правила выполнения»).

- [x] T045 [P] [US3] Тест `apps/api/src/modules/wishlists/remove-wish.test.ts` для L-8: AC-4 — `204`; желание в пуле и во втором вишлисте (FR-016); строка `wishlist_item` удалена, строка `wish` не изменилась; повторное исключение, желание не в вишлисте, удалённое желание → `404`; `expectIsolated` — чужой `wishlistId` (актор той же семьи и другой семьи) и чужой `wishId` в своём вишлисте; без сессии → `401`; FR-045 — без `Origin` и с чужим → `403`, строка на месте; дополнить `forbidden.test.ts` (T040): L-8 → `403` для своих, чужих и не-UUID параметров (C19); рядом — тот же запрос под владельцем даёт `204`; несуществующий UUID и не-UUID в каждом параметре → тот же `404`; после удаления вишлиста (L-5, T056) L-8 → `404` (перенесено из T054); строка состава с чужим `family_id` не удаляется (D2)
- [x] T046 [P] [US3] Тест `apps/api/src/modules/wishlists/wish-wishlists.test.ts` для L-10: `{ wishlistIds }` — ровно вишлисты актора с этим желанием; удалённое желание → `404`; `expectIsolated` — желание admin под member, желание member под admin, актор другой семьи; без сессии → `401`; дополнить `forbidden.test.ts`: L-10 → `403` (C19); рядом — тот же запрос под владельцем даёт `200`; несуществующий UUID и не-UUID → тот же `404`; строка состава с чужим `family_id` не попадает в `wishlistIds` (D2)
- [x] T047 [P] [US3] Дополнить тест `apps/api/src/modules/wishlists/add-wishes.test.ts` (✅ Q-37, FR-015, FR-018): исключённое и снова добавленное желание — последнее (сценарий 6); W-4 F2 меняет желание — его `position` и место в L-6 прежние, новое название видно в двух вишлистах (сценарий 2); W-5 F2 удаляет желание — L-6 его не показывает, L-7 с ним → `404`, L-8 → `404` (сценарий 4)
- [x] T048 [P] [US3] Тест `apps/web/src/components/WishWishlists.test.tsx` и дополнения `apps/web/src/pages/WishPage.test.tsx`, `WishEditPage.test.tsx` (R-14, R-19, FR-009, SC-002): блок «Вишлисты» — флажок с подписью на каждый вишлист L-1, отмечены вишлисты из L-10; отметка отправляет L-7 с `wishIds: [wishId]`, снятие — L-8; нет вишлистов — ссылка «Создать вишлист»; после W-4 и W-5 инвалидируется `['wishlists']`
- [x] T049 [P] [US3] Дополнить тест `apps/web/src/pages/WishlistPage.test.tsx`: «Исключить» отправляет `DELETE /api/wishlists/:id/wishes/:wishId` без диалога, инвалидирует `['wishlists', id, 'wishes']` и `['wishes', wishId, 'wishlists']`

### Implementation for User Story 3

- [x] T050 [US3] Добавить `removeWish(scope, wishlistId, wishId)` и `wishlistIdsOfWish(scope, wishId)` в `apps/api/src/modules/wishlists/repository.ts` (условный `DELETE … RETURNING`; `JOIN wish … deleted_at IS NULL`, R-12) и роуты L-8, L-10 в `routes.ts` (L-10 — `assertCan` `wishlist.view` и `wishPool.view`). Записи `DELETE /api/wishlists/:wishlistId/wishes/:wishId`, `GET /api/wishes/:wishId/wishlists` в `ISOLATION_COVERED_ROUTES`. Тесты T045–T047 и `route-coverage.test.ts` зелёные
- [x] T051 [US3] Реализовать `apps/web/src/components/WishWishlists.tsx` и подключить в `apps/web/src/pages/WishPage.tsx`; `useWishWishlists`, `useRemoveWish` в `apps/web/src/api/wishlists.ts`; «Исключить» в `apps/web/src/pages/WishlistPage.tsx`; инвалидация `['wishlists']` после W-4 и W-5 в хуках `useUpdateWish`, `useDeleteWish` (`apps/web/src/api/wishes.ts`); ключи `wishlists.wishBlock.*`, `wishlists.view.removeWish` в `ru.json` и `en.json`. Тесты T048, T049 зелёные
- [x] T052 [US3] Дополнить e2e `e2e/wishlists.spec.ts`, блок US3 — шаги 5–7 и 13 `quickstart.md`, admin общей семьи: отметка двух вишлистов на странице желания за ≤ 3 действия (AC-3, SC-002); изменённое название видно в обоих; исключение из одного (AC-4); удалённое из пула желание пропадает из вишлиста (AC-7). Расход лимитов: 0 × E-1, 0 × E-10

**Checkpoint**: AC-3, AC-4, AC-7 проходят; L-8, L-10 в `ISOLATION_COVERED_ROUTES`

---

## Phase 6: User Story 4 - Редактирование и удаление вишлиста (Priority: P2)

**Goal**: владелец меняет название и удаляет вишлист с подтверждением; желания остаются (FR-022…FR-027; L-4 без события, L-5)

**Independent Test**: создать вишлист с двумя желаниями, изменить название — новое название в списке; удалить с подтверждением — вишлиста нет, обращение к нему — `404`, желания в пуле

### Tests for User Story 4

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек: ожидаемые ошибки — в отчёте, повторная остановка («Правила выполнения»).

- [x] T053 [P] [US4] Тест `apps/api/src/modules/wishlists/update.test.ts` для L-4 без события: AC-5 — `200 Wishlist` с новым названием; `createdAt` и место в L-1 прежние (FR-023, I-7); нарушения FR-005 → `400` с `fields`, строка не изменилась (AC-15); невалидное тело без сессии → `400`; `expectIsolated` — member на вишлист admin, admin на вишлист member, актор другой семьи (AC-13, AC-14), рядом — под владельцем `200`; несуществующий и не-UUID → тот же `404`; без сессии → `401`; FR-045 — без `Origin` и с чужим → `403`, строка не изменилась; дополнить `forbidden.test.ts`: L-4 → `403` (C19)
- [x] T054 [P] [US4] Тест `apps/api/src/modules/wishlists/delete.test.ts` для L-5: AC-6 — `204`; строки `wishlist` и `wishlist_item` удалены, строки `wish` не изменились, желания в другом вишлисте на месте (✅ Q-35, D-14, FR-025, SC-007); после удаления L-3, L-4, L-6, L-7, повторный L-5 → `404` (FR-026; L-8 — T045); несуществующий UUID и не-UUID → тот же `404`; при 50 вишлистах удаление одного позволяет создать новый (Edge Cases); `expectIsolated` — актор той же семьи и другой семьи, рядом — под владельцем `204`; без сессии → `401`; FR-045 — `403`, строки на месте; дополнить `forbidden.test.ts`: L-5 → `403` (C19)
- [x] T055 [P] [US4] Тест `apps/web/src/pages/WishlistEditPage.test.tsx` и дополнение `apps/web/src/pages/WishlistPage.test.tsx`: «Изменить» ведёт на `/wishlists/:id/edit`, форма заполнена; сохранение отправляет `PUT`, инвалидирует `['wishlists']`, ведёт на вишлист; «Удалить» открывает `ConfirmDialog` с `wishlists.delete.confirmText`; «Отмена» — без запроса, фокус на «Удалить» (SC-011); подтверждение — `DELETE`, переход на `/wishlists`

### Implementation for User Story 4

- [x] T056 [US4] Добавить `updateWishlist(scope, id, input)` (условный `UPDATE … RETURNING`, `created_at` не меняется) и `deleteWishlist(scope, id)` (условный `DELETE … RETURNING`, R-11) в `apps/api/src/modules/wishlists/repository.ts`; L-4 (только название; событие — T067) и L-5 в `routes.ts`. Записи `PUT /api/wishlists/:wishlistId`, `DELETE /api/wishlists/:wishlistId` в `ISOLATION_COVERED_ROUTES`. Тесты T053, T054 и `route-coverage.test.ts` зелёные
- [x] T057 [US4] Реализовать `apps/web/src/pages/WishlistEditPage.tsx` на `WishlistForm`; «Изменить» и «Удалить» через `ConfirmDialog` в `WishlistPage.tsx`; `useUpdateWishlist`, `useDeleteWishlist` в `apps/web/src/api/wishlists.ts`; маршрут `/wishlists/:wishlistId/edit` в `App.tsx`; ключи `wishlists.edit.title`, `wishlists.view.edit`, `wishlists.view.delete`, `wishlists.delete.*` в `ru.json` и `en.json`. Тест T055 зелёный
- [x] T058 [US4] Дополнить e2e `e2e/wishlists.spec.ts`, блок US4 — шаг 14 `quickstart.md` и изменение названия, admin общей семьи: «Удалить» → «Отмена» — вишлист на месте; подтверждение — вишлиста нет, адрес — «не найдено», желания в пуле (AC-5, AC-6); помощник `deleteWishlistsViaApi` через L-5 в `e2e/support/wishlists.ts` и очистка созданных вишлистов в конце сценариев US1 и US4 в `e2e/wishlists.spec.ts` (T038: L-5 до US4 нет). Расход лимитов: 0 × E-1, 0 × E-10

**Checkpoint**: AC-5, AC-6 проходят; L-4, L-5 в `ISOLATION_COVERED_ROUTES`

---

## Phase 7: User Story 5 - Повод и дата (Priority: P2)

**Goal**: события профиля на странице «События», привязка вишлиста к событию, событие из формы вишлиста, правила дат (FR-028…FR-038, FR-047…FR-049; EV-1…EV-5, `eventId` и `newEvent` в L-2, L-4)

**Independent Test**: создать событие «День рождения» на странице «События», привязать к нему вишлист — в списке вишлистов и на странице вишлиста показаны название и дата события; удалить событие — вишлист без события

Даты в тестах API — подмена только `Date`: `vi.useFakeTimers({ toFake: ['Date'] })`, `vi.setSystemTime(...)` (R-8).

### Tests for User Story 5

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек: ожидаемые ошибки — в отчёте, повторная остановка («Правила выполнения»).

- [x] T059 [P] [US5] Тесты `apps/api/src/modules/events/create.test.ts` и `apps/api/src/modules/events/list.test.ts` для EV-2 и EV-1: AC-10 — `201 Event`, ключи ровно как в `eventSchema`; строка с `family_id` и `profile_id` актора, `familyId`, `profileId` в теле игнорируются (I-1); EV-1 — новые первыми, только события актора: member и admin одной семьи и другая семья (✅ Q-40, сценарий 6 US2); AC-17 — примеры EV-2 контракта; разовое с датой, равной «сегодня» в UTC−12, принимается, с предыдущей → `400` `{ path: "date", code: "custom" }` (✅ Q-45, D-16); ежегодное с прошедшей датой → `201` (✅ Q-33); `yearly` сохраняется как прислан для каждого типа — сервер его не выводит (✅ Q-46); ✅ Q-43 — при 50 → `409 EVENT_LIMIT_REACHED`; 49 событий и 10 одновременных EV-2 → одно `201`, девять `409` (D-17, SC-005); без сессии → `401`; невалидное тело без сессии → `400`; FR-045 — `403`, строк нет; ✅ Q-43 — после удаления одного из 50 событий создание проходит (Edge Cases)
- [x] T060 [P] [US5] Тесты `apps/api/src/modules/events/get.test.ts`, `update.test.ts`, `delete.test.ts` для EV-3…EV-5 и `apps/api/src/modules/events/forbidden.test.ts`: EV-3 → `200 Event`; EV-4 — изменение названия и даты видно в L-3 привязанного вишлиста (сценарий 4); разовое событие с прошедшей датой: смена названия без смены даты → `200`, смена даты на другую прошедшую → `400` `date`, ежегодное → разовое с прошедшей датой → `400` (Edge Cases, R-8); EV-5 — `204`, у двух привязанных вишлистов `event: null`, вишлисты и их состав на месте (AC-11, ✅ Q-34, D-14, SC-007); повторный EV-5 → `404`; `expectIsolated` для EV-3, EV-4, EV-5 — member на событие admin, admin на событие member, актор другой семьи, рядом — под владельцем успех; не-UUID → тот же `404`; без сессии → `401`; FR-045 для EV-4, EV-5 — `403`; `forbidden.test.ts` — EV-1…EV-5 → `403 FORBIDDEN` для своего, чужого и не-UUID `eventId` (C19)
- [x] T061 [P] [US5] Тест `apps/api/src/modules/wishlists/event-binding.test.ts` для L-2, L-4 с событием: `eventId` своего события → `Wishlist.event` — объект `Event` в L-1, L-3 (FR-003); `eventId` события другого профиля семьи и другой семьи → `404`, снимок БД без изменений (AC-13, D-13, ✅ Q-42); разовое событие с прошедшей датой в L-2 и как новая привязка в L-4 → `400` `{ path: "eventId", code: "custom" }` (FR-047, D-18); L-4 с текущей привязкой к событию, дата которого прошла, и новым названием → `200`, привязка сохранена (✅ Q-44); L-4 без `eventId` отвязывает (FR-036); смена на другое своё событие (FR-036); `newEvent` → событие создано и привязано в одном запросе (FR-030); `newEvent` с прошедшей датой → `400` `newEvent.date`, событий и вишлистов не добавлено; `eventId` и `newEvent` вместе → `400` `newEvent`; `newEvent` при 50 событиях → `409 EVENT_LIMIT_REACHED`, вишлист не создан и не изменён; L-2 с `newEvent` при 50 вишлистах → `409 WISHLIST_LIMIT_REACHED`, событие не создано (R-7, R-10); к одному событию привязаны два вишлиста (FR-034); `eventId` несуществующего и удалённого (EV-5) события → `404`, вишлист не создан и не изменён; L-4 меняет название и событие — ответ и L-3 показывают новые значения (FR-022)
- [x] T062 [P] [US5] Тест `apps/web/src/components/EventForm.test.tsx` (поля `EventFields`, FR-031, FR-032, FR-049): поля тип, название, дата (`<input type="date">`), «ежегодное» с подписями; «ежегодное» по умолчанию включено для «День рождения» и «Годовщина», выключено для «Другое»; смена типа меняет признак, пока пользователь его не менял; после ручного изменения — не меняет; разовое событие с датой раньше сегодняшней по локальному календарю — ошибка `events.form.errors.datePast` без запроса; ошибки сервера по таблице «Ошибки полей формы»; `409 EVENT_LIMIT_REACHED` → `errors.eventLimitReached`
- [x] T063 [P] [US5] Тест `apps/web/src/components/EventDate.test.tsx` (FR-038, R-18): разовое `2027-03-01` — полная дата по `ru` и `en`; ежегодное — день и месяц и `events.yearly`; при часовом поясе процесса западнее UTC (`TZ`, например `America/Los_Angeles`, через `Intl` с `timeZone: 'UTC'`) дата не сдвигается на сутки
- [x] T064 [P] [US5] Тесты `apps/web/src/pages/EventsPage.test.tsx`, `EventCreatePage.test.tsx`, `EventEditPage.test.tsx` и дополнение `apps/web/src/pages/Layout.test.tsx`: пустой список — `events.list.empty` и «Создать событие»; элемент — тип, название, `EventDate`, «Изменить», «Удалить»; удаление через `ConfirmDialog` с `events.delete.confirmText`, отмена без запроса; создание и изменение ведут на `/events` и инвалидируют `['events']`, `['wishlists']`; `404` → `errors.notFound`; ссылка `nav.events` на `/events`; без сессии `/events` ведёт на `/login`
- [x] T065 [P] [US5] Дополнить тест `apps/web/src/components/WishlistForm.test.tsx` и `apps/web/src/pages/WishlistsPage.test.tsx`, `WishlistPage.test.tsx` (FR-003, FR-030, FR-048): выбор события — «Без события» и события из EV-1; разовые события с датой раньше сегодняшней скрыты, кроме текущей привязки; «Новое событие» раскрывает `EventFields` и отправляет `newEvent` без `eventId`; ошибка `eventId` `custom` → `wishlists.form.errors.eventPast`; ошибки `newEvent.*` — под полями события; список и страница вишлиста показывают название события и `EventDate`; `409 EVENT_LIMIT_REACHED` при `newEvent` → `errors.eventLimitReached` над формой вишлиста; порядок навигации — «Мои желания», «Мои вишлисты», «События»

### Implementation for User Story 5

- [x] T066 [US5] Создать `apps/api/src/modules/events/repository.ts` (`listEvents`, `createEvent` с блокировкой профиля и лимитом R-7, `findEvent`, `updateEvent`, `deleteEvent`) и `apps/api/src/modules/events/routes.ts` — EV-1…EV-5 с правилами `dates.ts` (R-8) и `AppError` с `fields`; зарегистрировать `eventRoutes` в `apps/api/src/app.ts`. Записи `GET /api/events/:eventId`, `PUT /api/events/:eventId`, `DELETE /api/events/:eventId` в `ISOLATION_COVERED_ROUTES`. Тесты T059, T060 и `route-coverage.test.ts` зелёные
- [x] T067 [US5] Добавить в L-2 и L-4 (`apps/api/src/modules/wishlists/routes.ts`, `repository.ts`) обработку `eventId` и `newEvent` (R-8, R-10, R-13): `assertCan(actor, 'event.edit')` при `newEvent`; поиск события в области `ownProfile`, иначе `404`; правило D-18 с исключением текущей привязки; `newEvent` — в той же транзакции под блокировкой профиля, лимиты событий и вишлистов; ответы L-1…L-4 с вложенным `event`. Тест T061 зелёный
- [x] T068 [P] [US5] Создать `apps/web/src/api/events.ts` (EV-1…EV-5, инвалидация R-19) и компоненты `apps/web/src/components/EventFields.tsx`, `EventForm.tsx` (`defaultYearly`, локальная проверка даты), `EventDate.tsx` (R-18). Тесты T062, T063 зелёные
- [x] T069 [US5] Реализовать `apps/web/src/pages/EventsPage.tsx`, `EventCreatePage.tsx`, `EventEditPage.tsx`; маршруты `/events`, `/events/new`, `/events/:eventId/edit` в `App.tsx`; ссылка `nav.events` в `Layout.tsx`; выбор события и «Новое событие» в `apps/web/src/components/WishlistForm.tsx`; событие в `WishlistsPage.tsx` и `WishlistPage.tsx`; ключи `nav.events`, `events.*`, `wishlists.form.event`, `wishlists.form.noEvent`, `wishlists.form.newEvent`, `wishlists.form.errors.eventPast` в `ru.json` и `en.json`. Тесты T064, T065 зелёные
- [x] T070 [US5] Дополнить e2e `e2e/wishlists.spec.ts`, блок US5 — шаги 8–12 `quickstart.md`, admin общей семьи: событие «День рождения» — «ежегодное» включено, дата — день и месяц (AC-10); «Другое» с датой вчера — ошибка, не создано (AC-17); привязка к вишлисту — название и дата в списке и на странице (AC-8); «Новое событие» из формы вишлиста; удаление события — вишлист без события (AC-11); созданные события удаляются в конце. Даты — правило `quickstart.md`, «Автоматическая проверка»: будущая — через год от сегодняшней, прошедшая — вчера по локальному календарю; помощники `createEventViaApi` (EV-2) и `deleteEventsViaApi` (EV-5) в `e2e/support/wishlists.ts`. Расход лимитов: 0 × E-1, 0 × E-10

**Checkpoint**: AC-8, AC-10, AC-11, AC-13 (события), AC-17 проходят; EV-3…EV-5 в `ISOLATION_COVERED_ROUTES`

---

## Phase 8: User Story 6 - Большой вишлист (Priority: P3)

**Goal**: желания вишлиста и пул для выбора отдаются страницами по курсору без пропусков и повторов (FR-019, FR-020, SC-006, N-PERF-04)

**Independent Test**: добавить в вишлист 120 желаний, открыть его и запросить следующие страницы — 50, 50 и 20 желаний, каждое ровно один раз, в порядке добавления

### Tests for User Story 6

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек: ожидаемые ошибки — в отчёте, повторная остановка («Правила выполнения»).

- [x] T071 [P] [US6] Тест `apps/api/src/modules/wishlists/pagination.test.ts` для L-6 и L-9 с `cursor` (R-5, R-15): L-6 — 120 желаний → 50, 50, 20, каждое один раз, `position` растёт (AC-9); ровно 50 → одна страница, `nextCursor: null`; между запросами страниц добавлено желание — оно на последней странице, исключено и удалено желание — пропусков и повторов нет (FR-019); 500 желаний — все страницы ≤ 50, каждое желание один раз (SC-006); `cursor` не base64url, `0`, `-1`, `1.5` → `400` `{ path: "cursor", code: "invalid_format" }`, тот же `400` без сессии (R-2); `cursor` длиннее 32 → `too_big`; курсор другого вишлиста только сдвигает позицию в своём — чужих желаний нет; L-9 — 120 желаний пула → 50, 50, 20 с верным `inWishlist` на каждой странице; невалидный курсор L-9 — ответы W-1 F2; желание исключено и снова добавлено между запросами страниц — следующая страница содержит его на новом месте (✅ Q-37, FR-019)
- [x] T072 [P] [US6] Дополнить тесты `apps/web/src/pages/WishlistPage.test.tsx` и `WishlistAddPage.test.tsx`: при `nextCursor` есть кнопка `wishlists.view.loadMore`; нажатие запрашивает следующую страницу с `cursor` и добавляет элементы под загруженными; при `nextCursor: null` кнопки нет; во время загрузки кнопка недоступна; на странице выбора отмеченные флажки сохраняются после загрузки следующей страницы; склейка страниц: желание, пришедшее повторно с новой страницей, показывается один раз — на последнем месте (FR-019); на странице выбора лимит 50 отметок действует по всем загруженным страницам (контракт, «Страницы web»)

### Implementation for User Story 6

- [x] T073 [US6] Дополнить `listWishes` (`position > <курсор>`) и `poolPage` (курсор W-1 F2, `modules/wishes/cursor.ts`) в `apps/api/src/modules/wishlists/repository.ts`; схемы query L-6 (`wishlistWishesQuerySchema` с `superRefine` через `decodePositionCursor`) и L-9 (`wishPoolQuerySchema` с проверкой F2) в `routes.ts`: невалидный курсор отклоняет схема до обработчика и без сессии. Значения курсора — только параметры Drizzle, без `sql.raw`. Тест T071 зелёный
- [x] T074 [US6] Добавить «Показать ещё» (`fetchNextPage`) в `apps/web/src/pages/WishlistPage.tsx` и `WishlistAddPage.tsx`; ключ `wishlists.view.loadMore` в `ru.json` и `en.json`. Тест T072 зелёный; при склейке страниц — удаление повторов по `id` с сохранением последнего вхождения в `WishlistPage.tsx` и `WishlistAddPage.tsx`; лимит 50 отметок — по всем загруженным страницам
- [x] T075 [US6] Дополнить e2e `e2e/wishlists.spec.ts`, блок US6, новая семья (`registerFamily`: пул admin общей семьи делят параллельные файлы, R-1 ревью): 120 желаний через W-2 и новый вишлист; добавление тремя L-7 по ≤ 50; вишлист показывает 50, «Показать ещё» — 100, ещё раз — 120, кнопки больше нет, повторов нет, порядок — порядок добавления по контракту L-7 (AC-9). Расход лимитов: 1 × E-1, 0 × E-10

**Checkpoint**: AC-9, SC-006 проходят; все user stories работают

---

## Phase 9: Polish & Cross-Cutting Concerns

**Purpose**: проверки, затрагивающие несколько user stories; ревью, документы, гейты

- [x] T076 [P] Дополнить тест `apps/api/src/logging.test.ts` (N-PRV-03, C14): прогнать L-1…L-10 и EV-1…EV-5 с перехватом вывода логгера, включая `console`; в логах нет email, значений cookie и токенов сессии
- [x] T077 [P] Дополнить тест `apps/api/src/performance.test.ts` (R-21, SC-009, N-PERF-01, N-PERF-04): масштаб, утверждённый человеком 2026-12-06 — 300 профилей × (500 желаний, 10 вишлистов по 50 желаний, 10 событий), у одного профиля 50 вишлистов и вишлист из 500 желаний; заполнение пачками многострочных `INSERT` вне замера; по 50 одновременных запросов через `app.inject`; p95 L-1, L-3, L-10, EV-1, EV-3, L-6 и L-9 (первая и десятая страница) ≤ 300 мс; L-2, L-4, L-5, L-7 (50 желаний), L-8, EV-2, EV-4, EV-5 ≤ 500 мс; метод ближайшего ранга. Запуск `RUN_PERF=1 pnpm vitest run --project api performance`; результат — оркестратору для `docs/process-log.md`
- [x] T078 [P] Дополнить e2e `e2e/a11y.spec.ts` (R-20, SC-011, N-UX-02): axe, WCAG 2.1 A/AA, отказ на `serious` и `critical` — `/wishlists` пустой (`SHARED_EMPTY_POOL_STATE`) и с вишлистами, `/wishlists/new` с ошибкой поля и раскрытым «Новое событие», `/wishlists/:id`, `/wishlists/:id/add`, `/wishes/:wishId` с блоком «Вишлисты», `/events` пустой и с событиями, `/events/new`, открытые диалоги удаления вишлиста и события. Расход лимитов: 0 × E-1, 0 × E-10
- [x] T079 Дополнить e2e `e2e/mobile.spec.ts` после T078 (SC-010, N-UX-01): страницы T078 при ширине 360 px без горизонтальной прокрутки. Расход лимитов: 0 × E-1, 0 × E-10
- [x] T080 Проверить размер первой загрузки: `pnpm build`, суммарный gzip JS из `apps/web/dist/assets` ≤ 250 КБ (N-PERF-03); при превышении — ленивые маршруты F4 в `apps/web/src/App.tsx` (задача `frontend-dev`)
- [x] T081 Обновить `CLAUDE.md`: «Структура» — `packages/shared/src/events`, `src/wishlists`, модули `wishlists`, `events`, компоненты и страницы F4; «Состояние» — таблицы `event`, `wishlist`, `wishlist_item`, F4 реализована
- [ ] T082 Дополнить `docs/process-log.md`, раздел F4: «Время» — даты этапов и запуски субагентов по типам, строки implement по историям или волнам (P-7); находки ревью T039 и T083; итерации; результат T077; «Что сработало» и выводы для ретро. Обновить статус F4 в `docs/README.md`. Дополняется после T083–T085
- [ ] T083 Финальное ревью (гейт 3): агент `security-reviewer`, затем `reviewer` по диффу `origin/main...HEAD` (P-9). Блокеры, HIGH и MEDIUM: тест (`test-engineer`) и исправление (владелец зоны); остальное — в `docs/process-log.md`. Повторное ревью после исправлений. Статическая проверка: `as ProfileScope` встречается только в `apps/api/src/authz/`; в ответах F4 нет полей брони (C13)
- [ ] T084 Запустить `/verify-spec specs/003-wishlists` (гейт 2): нет ни одного ❌; иначе вернуть находки владельцам зон и повторить
- [ ] T085 Финальная проверка (C1, C1a): `pnpm lint && pnpm typecheck && pnpm test && pnpm format:check && pnpm build && pnpm e2e` — код 0; ручной проход `specs/003-wishlists/quickstart.md`, шаги 1–20, включая клавиатурный шаг 19 (SC-011), время шагов 2–3 (SC-001) и проверку логов `pnpm dev` (N-PRV-03). Затем агент `architect` отмечает в `specs/003-wishlists/spec.md` статус `Implemented`
- [ ] T086 Описание PR `003-wishlists` → `main` по `docs/style-guide.md`: состав F4, ссылки на спеку и задачи; ⚠️ принятый риск R-23 — нет лимитов частоты и предела размера вишлиста; условие пересмотра — пул профиля > 500 желаний в проде или `position` > 1 000 000 (P-5, DoD); результаты гейтов 2 и 3

---

## Dependencies & Execution Order

### Phase Dependencies

| Фаза                       | Зависит от | Блокирует |
| -------------------------- | ---------- | --------- |
| 1. Setup                   | —          | 2         |
| 2. Foundational            | 1          | 3–8       |
| 3. US1 Вишлист из пула     | 2          | 4–8       |
| 4. US2 Приватность         | 3          | 5, 6      |
| 5. US3 Несколько вишлистов | 4          | —         |
| 6. US4 Изменение, удаление | 4          | 7         |
| 7. US5 Повод и дата        | 6          | —         |
| 8. US6 Большой вишлист     | 4          | —         |
| 9. Polish                  | 3–8        | —         |

### User Story Dependencies

- **US1** — без зависимостей от историй: таблицы, создание, состав, пул для выбора.
- **US2** зависит от US1: проверяет приватность роутов US1; ревью T039 — до её начала.
- **US3** и **US4** зависят от US2; друг от друга не зависят.
- **US5** зависит от US4: привязка события меняет L-4 (T067 расширяет обработчик T056).
- **US6** по коду зависит только от US1 (курсоры L-6, L-9, «Показать ещё»); стартует после US2 вместе с US3 и US4 — общей волной (P-7) и после ревью T039.

### Within Each User Story

1. Тесты пишутся и падают (волна `test-engineer`).
2. Репозиторий → роут → запись в `ISOLATION_COVERED_ROUTES` → регистрация в `app.ts` (`backend-dev`); параллельно запросы web, компоненты, страницы и ключи i18n (`frontend-dev`).
3. e2e (`test-engineer`).

### Parallel Opportunities

- Фаза 2: T002, T003, T004 (тесты контракта); T012, T014, T017, T019, T021 (тесты прав, ошибок, курсора, дат, web) — разные файлы.
- Внутри истории тесты с [P] пишутся одновременно; тесты API и web — разные файлы.
- После тестов истории `backend-dev` и `frontend-dev` работают параллельно: web проверяется на заглушках `fetch`.
- После Phase 4: US3, US4, US6 параллельно; US5 — после US4. Общие файлы историй — `apps/api/src/modules/wishlists/repository.ts`, `routes.ts`, `apps/api/src/test/isolation.ts`, `apps/web/src/api/wishlists.ts`, `WishlistPage.tsx`, `App.tsx`, `ru.json`, `en.json`, `e2e/wishlists.spec.ts`: при параллельных историях — один агент на зону за волну (P-7).
- Тесты API в одном worktree запускает один агент: параллельно идут пары «API + web», а не две API-задачи.
- Фаза 9: T076–T078 параллельно; T079 — после T078.

## Parallel Example: User Story 1

```text
Task: "Тесты apps/api/src/modules/wishlists/create.test.ts и list.test.ts"
Task: "Тест apps/api/src/modules/wishlists/get.test.ts"
Task: "Тест apps/api/src/modules/wishlists/wishes.test.ts"
Task: "Тест apps/api/src/modules/wishlists/add-wishes.test.ts"
Task: "Тест apps/api/src/modules/wishlists/pool.test.ts"
Task: "Тест apps/web/src/components/WishlistForm.test.tsx"
Task: "Тест apps/web/src/pages/WishlistsPage.test.tsx и Layout.test.tsx"
Task: "Тест apps/web/src/pages/WishlistCreatePage.test.tsx"
Task: "Тест apps/web/src/pages/WishlistPage.test.tsx"
Task: "Тест apps/web/src/pages/WishlistAddPage.test.tsx"
```

## Parallel Example: User Story 2

```text
Task: "Тест apps/api/src/modules/wishlists/forbidden.test.ts"
Task: "Тест apps/api/src/modules/wishlists/privacy.test.ts"
Task: "Тесты apps/web/src/pages/WishlistPage.test.tsx (404) и App.test.tsx"
```

## Parallel Example: User Story 3

```text
Task: "Тест apps/api/src/modules/wishlists/remove-wish.test.ts"
Task: "Тест apps/api/src/modules/wishlists/wish-wishlists.test.ts"
Task: "Тест apps/web/src/components/WishWishlists.test.tsx, WishPage.test.tsx, WishEditPage.test.tsx"
```

Тест T047 дополняет `add-wishes.test.ts` и T049 — `WishlistPage.test.tsx`: файлы разные с остальными задачами волны, но тесты API запускает один агент.

## Parallel Example: User Story 4

```text
Task: "Тест apps/api/src/modules/wishlists/update.test.ts"
Task: "Тест apps/api/src/modules/wishlists/delete.test.ts"
Task: "Тест apps/web/src/pages/WishlistEditPage.test.tsx и WishlistPage.test.tsx"
```

## Parallel Example: User Story 5

```text
Task: "Тесты apps/api/src/modules/events/create.test.ts и list.test.ts"
Task: "Тесты apps/api/src/modules/events/get.test.ts, update.test.ts, delete.test.ts, forbidden.test.ts"
Task: "Тест apps/api/src/modules/wishlists/event-binding.test.ts"
Task: "Тест apps/web/src/components/EventForm.test.tsx"
Task: "Тест apps/web/src/components/EventDate.test.tsx"
Task: "Тесты apps/web/src/pages/EventsPage.test.tsx, EventCreatePage.test.tsx, EventEditPage.test.tsx"
Task: "Тест apps/web/src/components/WishlistForm.test.tsx (событие)"
```

Реализация: T066 (`backend-dev`, модуль `events`) и T068 (`frontend-dev`) параллельно; T067 — после T066; T069 — после T068.

## Parallel Example: User Story 6

```text
Task: "Тест apps/api/src/modules/wishlists/pagination.test.ts"
Task: "Тесты apps/web/src/pages/WishlistPage.test.tsx и WishlistAddPage.test.tsx (Показать ещё)"
```

## Implementation Strategy

### MVP First

1. Фазы 1–2: контракт, таблицы, права, коды ошибок, курсор, даты.
2. Фаза 3 (US1) + фаза 4 (US2): создание вишлиста, состав из пула, приватность — минимальный проверяемый результат. Обе истории — P1 в спеке: вишлист без приватности не выпускается (конституция V; R-LST-03 — каждый вишлист F4 личный).
3. Ревью US1 (T039) между фазами 3 и 4.
4. Остановка и проверка: AC-1, AC-2, AC-12…AC-16 для L-1…L-3, L-6, L-7, L-9.

### Incremental Delivery

| Шаг | Истории   | Проверяется                                  |
| --- | --------- | -------------------------------------------- |
| 1   | US1 + US2 | AC-1, AC-2, AC-12…AC-16                      |
| 2   | US3       | AC-3, AC-4, AC-7; L-8, L-10                  |
| 3   | US4       | AC-5, AC-6, D-14 для вишлиста                |
| 4   | US5       | AC-8, AC-10, AC-11, AC-17; D-13, D-16…D-18   |
| 5   | US6       | AC-9, SC-006                                 |
| 6   | Polish    | SC-001, SC-009…SC-011, N-PRV-03, гейты 2 и 3 |

Исполнение — субагенты под оркестратором. Внутри истории: `test-engineer` → `backend-dev` и `frontend-dev` параллельно → e2e (`test-engineer`). US3, US4, US6 — общими волнами (P-7).

## Покрытие требований

| Требования                              | Задачи                                                                                       |
| --------------------------------------- | -------------------------------------------------------------------------------------------- |
| FR-001, FR-002, FR-007                  | T023, T029, T033, T034, T037                                                                 |
| FR-003                                  | T061, T065, T067, T069                                                                       |
| FR-004, D-15, D-17, SC-005              | T023, T033, T059, T061, T066                                                                 |
| FR-005, FR-006                          | T003, T006, T008, T023, T028, T053                                                           |
| FR-008, FR-011, FR-012, FR-014, D-02    | T026, T032, T033, T041                                                                       |
| FR-009                                  | T046, T048, T050, T051                                                                       |
| FR-010, FR-015                          | T025, T047                                                                                   |
| FR-013, FR-019                          | T025, T071, T073                                                                             |
| FR-016                                  | T045, T049, T050                                                                             |
| FR-017, FR-021                          | T025, T031                                                                                   |
| FR-018, D-09                            | T025, T047                                                                                   |
| FR-020                                  | T027, T032, T071                                                                             |
| FR-022, FR-023                          | T053, T055, T056, T061, T067                                                                 |
| FR-024…FR-026, D-14                     | T008, T054, T055, T056                                                                       |
| FR-027, FR-044, C13, N-PRV-01           | T003, T025, T045, T054, T083 (тест N-PRV-01 — F6)                                            |
| FR-028, FR-029, D-17                    | T059, T060, T064, T066                                                                       |
| FR-030                                  | T061, T065, T067                                                                             |
| FR-031, FR-033                          | T002, T005, T008, T059, T062                                                                 |
| FR-032, D-16, ✅ Q-45                   | T019, T020, T059, T060, T062                                                                 |
| FR-034…FR-036, D-13                     | T061, T067                                                                                   |
| FR-037                                  | T060, T064                                                                                   |
| FR-038                                  | T063, T068                                                                                   |
| FR-039…FR-042, ✅ Q-40, ✅ Q-41         | T012, T013, T024…T027, T040, T041, T045, T046, T053, T054, T059, T060                        |
| FR-043                                  | T023, T042, T044, T064                                                                       |
| FR-045, N-SEC-13                        | T023, T026, T045, T053, T054, T059, T060                                                     |
| FR-046                                  | каждая задача web, `apps/web/src/i18n/index.test.ts`                                         |
| FR-047, FR-048, D-18                    | T019, T061, T065, T067                                                                       |
| FR-049                                  | T002, T059, T062                                                                             |
| `permissions.md`, «Вишлисты», «События» | T012, T013, `expectIsolated` историй                                                         |
| C19                                     | T024, T040, T045, T046, T053, T054, T060 (`forbidden.test.ts`)                               |
| `ISOLATION_COVERED_ROUTES`              | T034, T050, T056, T066                                                                       |
| SC-001, SC-002                          | T048, T052, T085                                                                             |
| SC-004                                  | T023, T041, T053, T059, T061 (100% нарушений FR-005, FR-031, FR-032, FR-047 — `400` с полем) |
| SC-003                                  | T024, T041, T053, T054, T060                                                                 |
| SC-006                                  | T071                                                                                         |
| SC-007                                  | T054, T060                                                                                   |
| SC-008                                  | T083                                                                                         |
| SC-009                                  | T077                                                                                         |
| SC-010                                  | T079, T085                                                                                   |
| SC-011                                  | T055, T078, T085                                                                             |
| N-PERF-03                               | T080                                                                                         |
| N-PRV-03                                | T076, T085                                                                                   |
| Гейты конституции 2 и 3                 | T039, T083, T084                                                                             |
| Принятый риск R-23 (P-5)                | T086                                                                                         |
