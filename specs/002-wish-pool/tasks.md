---
description: 'Task list for F2 · Пул желаний'
---

# Tasks: F2 · Пул желаний

**Input**: Design documents from `/specs/002-wish-pool/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/api.md, quickstart.md

**Tests**: обязательны. Конституция, принцип III: тест пишется первым и сначала падает.

**Organization**: задачи сгруппированы по user stories спеки. Обозначения: `W-n` — роуты из `contracts/api.md`; `R-n` — решения из `research.md`; `I-n` — инварианты из `data-model.md`; `AC-n` — acceptance criteria брифа `docs/briefs/F2-wish-pool.md`.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: можно выполнять параллельно (другие файлы, нет зависимости от незавершённых задач)
- **[Story]**: user story спеки (US1…US5)
- Тесты лежат рядом с кодом: `*.test.ts`, `*.test.tsx`; e2e — в `e2e/`
- Выполненная задача отмечается `[x]` в нижнем регистре (C23)

## Правила выполнения

- Перед завершением каждой фазы: `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1).
- Тест раньше реализации (конституция III): в задаче теста ошибка `tsc` от ещё не созданного модуля, экспорта или типа считается падением теста. `test-engineer` завершает задачу теста, когда `pnpm lint` и `pnpm typecheck` дают ошибки только от ещё не созданных модулей и экспортов, а `pnpm test` — падения только новых тестов задачи. Код 0 по C1 — в задаче реализации. Решение человека 2026-12-05.
- Права проверяются только через `apps/api/src/authz/policy.ts` (C12). Обработчик W-1…W-5: `requireActor` (`apps/api/src/auth/session.ts`) → `assertCan` → `ownPool(actor)` → для W-3…W-5 формат `wishId` (`isUuid`, `apps/api/src/db/uuid.ts`, иначе `404`) → запрос в репозиторий (C19, R-2).
- Каждый метод `apps/api/src/modules/wishes/repository.ts` принимает `WishScope` первым аргументом и фильтрует по `family_id` и `owner_profile_id` (C5, I-2). Фильтр доступа в обработчике ЗАПРЕЩЁН.
- Ответы сериализуются схемами контракта: W-1 — `wishPoolResponseSchema`, W-2…W-4 — `wishSchema`. Полей брони, `familyId`, `ownerProfileId`, `deletedAt` в ответе нет (C13, N-PRV-01, R-13).
- Модуль желаний не обращается по `url` желания: HTTP-клиента в `apps/api/src/modules/wishes` нет (FR-003); проверяет статический тест импортов T016 (R-8).
- Маршруты F2 в `apps/web/src/App.tsx` — внутри `SessionLayout`, под `RequireAuth`, рядом с маршрутами F1.
- e2e: лимиты E-1 и E-10 — 10 в час на IP (R-7 F1); F1 тратит 5 из 10 каждого за прогон. Каждый файл и блок e2e F2 указывает расход в комментарии «Расход лимитов», как F1. Итог прогона после F2 — 7 × E-1, 6 × E-10. Выход из общей сессии admin (`SHARED_ADMIN_STATE`) ЗАПРЕЩЁН.
- Каждая строка UI — ключ i18n в `ru.json` и `en.json` одновременно (C15); совпадение наборов ключей проверяет `apps/web/src/i18n/index.test.ts`.
- Email, пароли, токены и cookie не попадают в логи и снимки тестов (C14).
- Контракт в `packages/shared` меняют только задачи T002–T005; расхождение с `contracts/api.md` — стоп и вопрос человеку (C3, конституция IV).
- Тесты API в одном worktree запускает один агент (`CLAUDE.md`, «Тесты»).

## Исполнители

Оркестратор — главная сессия. Задачу выполняет агент-владелец зоны (конституция VII, `.claude/agents`).

| Задачи                                                                                                                                       | Агент                           |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Контракт и его тесты, документы: T002–T005, T056, T057; отметка статуса `Implemented` в T060                                                 | `architect`                     |
| Тесты и тестовые помощники: T006, T009, T011, T012, T014, T016–T021, T028, T030–T032, T035–T037, T040–T042, T045–T047, T050–T054, все `e2e/` | `test-engineer`                 |
| Остальные задачи с путями `apps/api/**`, миграция                                                                                            | `backend-dev`                   |
| Остальные задачи с путями `apps/web/**`                                                                                                      | `frontend-dev`                  |
| T029                                                                                                                                         | `security-reviewer`             |
| T058                                                                                                                                         | `security-reviewer`, `reviewer` |
| T001, T059, T060 (кроме отметки статуса), T061                                                                                               | оркестратор                     |

Запись роута в `ISOLATION_COVERED_ROUTES` (`apps/api/src/test/isolation.ts`) вносит `backend-dev` в задаче роута, как T053 F1: без записи падает `apps/api/src/modules/route-coverage.test.ts` (plan, «Порядок реализации»).

---

## Phase 1: Setup

**Purpose**: исходное состояние ветки

Новых зависимостей и переменных окружения нет: P-1, P-2, P-4 конституции 1.1.0 не применяются (`research.md`, «Новые зависимости», «Переменные окружения»).

- [x] T001 Проверить исходное состояние ветки `002-wish-pool`: `.env.local` worktree указывает на свою БД и порты (ADR-006, C4); `pnpm install`, `pnpm db:up`, `pnpm db:migrate`; `pnpm lint && pnpm typecheck && pnpm test` — код 0 до первых изменений. Красный прогон — стоп и разбор до T002

---

## Phase 2: Foundational

**Purpose**: контракт, таблица `wish`, права, курсор, основа web — для всех user stories

**⚠️ CRITICAL**: user stories не начинаются, пока фаза не завершена

### Контракт

- [x] T002 [P] Написать тест `packages/shared/src/wishes/currencies.test.ts` (R-6, FR-011): каждый код `CURRENCY_CODES` — `^[A-Z]{3}$`; список по алфавиту и без повторов; содержит `EUR`, `RUB`, `USD`, `XAU`, `XDR`; не содержит `RUR`, `XTS`, `XXX`; `currencyCodeSchema` принимает `USD`, отклоняет `usd`, `XTS`, `ABC`, пустую строку с кодом `invalid_value`. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения», тест раньше реализации
- [x] T003 [P] Написать тест `packages/shared/src/wishes/schemas.test.ts` по `contracts/api.md`, «Типы» и Edge Cases спеки (FR-006…FR-012, R-5, R-8, R-9): `title` — обрезка пробелов, `"   "` → `too_small`, 200 символов после обрезки принимается, 201 → `too_big`; `description` — 2000 / 2001, `""` и `"  "` → `null`; `url` — 2048 / 2049 (`too_big`), `http://localhost:3000` и `https://example.test/a?b=1#c` принимаются и не меняются посимвольно (регистр, `%20`, завершающий слэш), `ftp://`, `javascript:`, `mailto:`, без схемы, `https:example.com`, пробел по краям, `\t`, `\n`, `\r`, U+0000, U+007F внутри → `invalid_format`, `""` → `null`; `price` — `"0"`, `"1500.5"`, `"999999999"` принимаются; `"999999999.01"`, `"1000000000"`, `"9999999999"` → ровно одна ошибка `too_big`, не `invalid_format` (R-5); `"-1"`, `"1.005"`, `"1,5"`, `"1e3"`, `"01"`, `"1 000"` → ровно одна ошибка `invalid_format`; `""` → `null`; пара — цена без валюты → `{ path: "currency", code: "custom" }`, валюта без цены → `{ path: "price", code: "custom" }`; все шесть примеров таблицы «Примеры ошибок валидации» контракта дают ровно указанные `fields`; `wishSchema` — ключи ровно `id`, `title`, `description`, `url`, `price`, `currency`, `createdAt`, `.encode` объекта с лишними полями `familyId`, `ownerProfileId`, `deletedAt` их отбрасывает (R-13); `wishPoolQuerySchema` — `cursor` 1…128, содержимое курсора не проверяет (R-3); `WISH_POOL_PAGE_SIZE === 50`. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения», тест раньше реализации
- [x] T004 Создать `packages/shared/src/wishes/currencies.ts` (R-6): `CURRENCY_CODES` — буквенные коды ISO 4217 List One без `XTS` и `XXX`, по алфавиту; в комментарии — источник (SIX Group) и дата редакции List One; `currencyCodeSchema = z.enum(CURRENCY_CODES)`, тип `CurrencyCode`
- [x] T005 Создать `packages/shared/src/wishes/schemas.ts` строго по `contracts/api.md`, «Схемы `packages/shared`»: `WISH_POOL_PAGE_SIZE`, `wishTitleSchema`, `wishDescriptionSchema`, `wishUrlSchema`, `wishPriceSchema`, `wishInputSchema` (входной тип — `z.input`, результат — `z.output`), `wishSchema` без `.transform()`, `wishPoolQuerySchema`, `wishPoolResponseSchema` и типы. Реэкспорт из `packages/shared/src/index.ts`. `pnpm vitest run --project shared` — код 0

### Таблица `wish`

- [x] T006 Написать тест `apps/api/src/db/schema/wish.test.ts` по `data-model.md` (I-1, I-4, D-09): БД отклоняет нарушения `wish_title_check` (пустое, 201 символ, пробел по краям), `wish_description_check` (`""`, 2001), `wish_url_check` (`ftp://…`, 2049), `wish_price_check` (`-1`, `999999999.5`); отдельный случай — `1000000000` отклоняется переполнением `numeric(11, 2)`, код `22003` (R-5), `wish_price_currency_check` (одно из двух), `wish_currency_check` (`usd`); строка без `family_id` или `owner_profile_id` отклоняется; `id` и `created_at` задаёт БД; `created_at` хранится с точностью до миллисекунды (R-4); удаление семьи и профиля удаляет желания (`ON DELETE CASCADE`). Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения», тест раньше реализации
- [x] T007 Создать `apps/api/src/db/schema/wish.ts` по `data-model.md`: столбцы, `created_at` — `timestamptz(3)` `DEFAULT now()`, шесть CHECK, FK с `ON DELETE CASCADE`, частичный индекс `wish_pool_idx` `(family_id, owner_profile_id, created_at DESC, id DESC) WHERE deleted_at IS NULL`. Экспорт из `apps/api/src/db/schema/index.ts`
- [x] T008 Сгенерировать миграцию `pnpm db:generate` в `apps/api/drizzle/0001_*.sql`; проверить SQL: только `CREATE TABLE wish`, шесть CHECK, два FK с `ON DELETE CASCADE`, `timestamptz(3)`, индекс с `DESC` и `WHERE deleted_at IS NULL`; существующие таблицы не меняются (N-BAK-03). Применить `pnpm db:migrate`. Тест T006 зелёный

### Права

- [x] T009 [P] Дополнить тест `apps/api/src/authz/policy.test.ts` по блоку «Пул желаний» `docs/permissions.md` (R-1, R-18, N-SEC-01): столбец «Владелец» ✅ — по одному случаю на роль и действие: `wishPool.view` (member, admin), `wishPool.edit` (member, admin); название каждого теста ссылается на столбец «Владелец» и R-1. Ячейки «Член семьи» ❌ и «admin» ❌ здесь не проверяются: перенесены в `expectIsolated` T030, T036, T041 (R-1, «Перенос столбцов матрицы»). `ownPool(actor)` возвращает `{ familyId: actor.familyId, ownerProfileId: actor.profileId }`; объектный литерал не присваивается типу `WishScope` (`// @ts-expect-error`, брендированный тип). Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения», тест раньше реализации
- [x] T010 Добавить в `apps/api/src/authz/policy.ts` действия `wishPool.view`, `wishPool.edit` строками таблицы прав и функцию `ownPool(actor): WishScope` с брендированным типом `WishScope` (R-1). Значение `WishScope` создаёт только `authz`

### Тестовые помощники и курсор

- [x] T011 Добавить в `apps/api/src/test/factories.ts` фабрику `createWish(ctx, { family, profileId, ...поля })`: прямая вставка в `wish` с переопределяемыми `title`, `description`, `url`, `price`, `currency`, `createdAt`, `deletedAt`; без переопределений — валидное абстрактное желание. Тест фабрики — в `apps/api/src/test/factories.test.ts`. Тест и реализация помощника в одной задаче — допустимое исключение из «тест раньше реализации»: помощник не код продукта
- [x] T012 [P] Написать тест `apps/api/src/modules/wishes/cursor.test.ts` (R-3, R-4): `encodeCursor({ createdAt, id })` — base64url строки `<ISO 8601 с миллисекундами и Z>|<uuid>`, длина ≤ 128; `decodeCursor(encodeCursor(x))` равен `x` с точностью до миллисекунды; не base64url, без `|`, с невалидной датой, с невалидным UUID, пустая строка → результат «невалиден», а не исключение. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения», тест раньше реализации
- [x] T013 Реализовать `apps/api/src/modules/wishes/cursor.ts`: `encodeCursor`, `decodeCursor` (R-3)

### Основа web

- [x] T014 [P] Дополнить тест `apps/web/src/api/client.test.ts`: `apiFetch(path, { method: "PUT", body })` отправляет `PUT` с JSON-телом и `credentials: "include"`; ответ `204` без тела разбирается без ошибки. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения», тест раньше реализации
- [x] T015 Добавить метод `PUT` в `ApiFetchInit` в `apps/web/src/api/client.ts`; ключи `['wishes']` и `['wishes', wishId]` в `apps/web/src/api/query-keys.ts` (R-15)

**Checkpoint**: миграция `0001` применена; `pnpm vitest run --project shared` и `pnpm test` зелёные

---

## Phase 3: User Story 1 - Создание желания и пул (Priority: P1) 🎯 MVP

**Goal**: пользователь создаёт абстрактное желание и желание со ссылкой и видит их в своём пуле (FR-001…FR-014, FR-018, FR-019, FR-033 для W-2)

**Independent Test**: войти, создать абстрактное желание и желание со ссылкой, открыть пул — оба желания в нём, цена показана в валюте желания

### Tests for User Story 1

> Сначала тесты, они падают

- [x] T016 [P] [US1] Тест `apps/api/src/modules/wishes/create.test.ts` для W-2: AC-1 — `201`, тело `Wish`, ключи ровно как в `wishSchema` (C13, R-13), `price: "1500.50"` для `"1500.5"`, `createdAt` — ISO 8601 с миллисекундами и `Z`; строка в `wish` с `family_id` и `owner_profile_id` актора (FR-005, I-1); AC-2 — `url` `https://Example.test/A%20b/?q=1#x` сохранён и возвращён посимвольно (FR-002); FR-003, SC-004 — при создании со ссылкой заглушка `globalThis.fetch` вызвана 0 раз; отдельный тест `apps/api/src/modules/wishes/no-outbound.test.ts` читает исходники `apps/api/src/modules/wishes/*.ts`, кроме `*.test.ts`: нет импортов `node:http`, `node:https`, `node:net`, `node:tls`, `http`, `https`, `undici` и вызова `fetch` (R-8); AC-6 — каждый пример таблицы «Примеры ошибок валидации» `contracts/api.md` даёт `400 VALIDATION_ERROR` с указанными `fields`, строк в `wish` не добавлено (FR-012, SC-005); границы Edge Cases: 200 / 201 символ названия, 2000 / 2001 описания, 2048 / 2049 ссылки, цена `"0"` и `"999999999"` принимаются, `"1000000000"` → `{ path: "price", code: "too_big" }`, `"-1"`, `"1.005"` → `invalid_format`; валюта без цены → `{ path: "price", code: "custom" }` (FR-010); ссылка с пробелом по краям → `400` (R-8); `""` в `description`, `url`, `price`, `currency` → `null` в ответе (R-9); `familyId` и `ownerProfileId` другой семьи в теле игнорируются; без сессии → `401 UNAUTHENTICATED`; невалидное тело без сессии → `400` (R-2); FR-033 — без `Origin` и с чужим `Origin` → `403 ORIGIN_NOT_ALLOWED`, строк в `wish` не добавлено (N-SEC-13, R-12); ответ с `Cache-Control: no-store`; NUL (U+0000) в `title` и в `description` → `400 VALIDATION_ERROR` с `{ path: "title" | "description", code: "invalid_format" }`, не `500`; строк в `wish` не добавлено (S-1, R-20)
- [x] T017 [P] [US1] Тест `apps/api/src/modules/wishes/pool.test.ts` для W-1, первая страница: пустой пул → `200 { wishes: [], nextCursor: null }` (FR-019); желания по `createdAt` убыванию, новое — первое (✅ Q-29, FR-013); при равном `createdAt` — по `id` убыванию, порядок одинаков в двух запросах (Edge Cases); у каждого желания ключи ровно как в `wishSchema` (FR-014, C13); желание без цены и валюты — `price: null`, `currency: null`; удалённое фабрикой желание (`deletedAt`) не показывается (I-3); без сессии → `401`
- [x] T018 [P] [US1] Тест `apps/web/src/components/Price.test.tsx` (R-7, FR-018, N-UX-05): `en` — `"15.00" USD` → `$15.00`, `"1500.50" JPY` → `¥1,500.5`, `"1.00" KWD` → `KWD 1.00`; `ru` — разделители и символ валюты по локали; значение не округляется; без цены компонент ничего не выводит
- [x] T019 [P] [US1] Тест `apps/web/src/components/WishForm.test.tsx` (FR-006…FR-012, «Страницы web» контракта): у каждого поля подпись (`label`); список валют из `CURRENCY_CODES`, первый пункт пустой и выбран, подпись пункта `<код> — <название Intl.DisplayNames>`; пробелы по краям всех полей, включая `url`, обрезаются до проверки и запроса; цена `"1 500,50"` уходит как `"1500.50"`; ошибки `wishInputSchema` показываются под полем без запроса; ошибки сервера `fields` → ключи по таблице «Ошибки полей формы» контракта, по одному случаю на строку таблицы
- [x] T020 [P] [US1] Тест `apps/web/src/pages/PoolPage.test.tsx` (FR-013, FR-014, FR-019, SC-002): пустой пул — текст `wishes.pool.empty` и действие «Создать желание» на `/wishes/new`; элемент пула — название ссылкой на `/wishes/:wishId`, цена через `Price`, ссылка желания `<a target="_blank" rel="noopener noreferrer">`; `href` только для `http:`/`https:` (R-8); при `nextCursor: null` кнопки «Показать ещё» нет
- [x] T021 [P] [US1] Тест `apps/web/src/pages/WishCreatePage.test.tsx` и дополнение `apps/web/src/pages/Layout.test.tsx`: успешное создание ведёт на `/wishes` и инвалидирует `['wishes']` (R-15); `400 VALIDATION_ERROR` с `fields` показывает ошибку под полем; в навигации `Layout` ссылка `nav.wishes` на `/wishes` — первая после бренда

### Implementation for User Story 1

- [x] T022 [US1] Создать `apps/api/src/modules/wishes/repository.ts`: `createWish(scope, input)` — `family_id` и `owner_profile_id` только из `scope` (I-1); `listPage(scope)` — 51 строка, `deleted_at IS NULL`, порядок `created_at DESC, id DESC`, `nextCursor` через `encodeCursor` от 50-й строки при наличии 51-й (R-3). Цена из `numeric` — строка с двумя знаками, `createdAt` — ISO с миллисекундами
- [x] T023 [US1] Реализовать W-1 (первая страница) и W-2 в `apps/api/src/modules/wishes/routes.ts`: схемы тела, query и ответа из `@family-wishlist/shared`; `requireActor` → `assertCan(actor, "wishPool.view" | "wishPool.edit")` → `ownPool(actor)` → репозиторий; W-2 → `201`. Зарегистрировать `wishRoutes` в `apps/api/src/app.ts`. Тесты T016, T017 зелёные
- [x] T024 [P] [US1] Реализовать `apps/web/src/components/Price.tsx` (R-7): `Intl.NumberFormat(<язык i18n>, { style: "currency", currency, minimumFractionDigits: min(<знаки валюты>, 2), maximumFractionDigits: 2 })`, `format` получает строку
- [x] T025 [US1] Создать `apps/web/src/api/wishes.ts`: `useWishPool()` — `useInfiniteQuery` с ключом `['wishes']` и `getNextPageParam` по `nextCursor`; `useCreateWish()` — W-2 с инвалидацией `['wishes']` (R-15)
- [x] T026 [US1] Реализовать `apps/web/src/components/WishForm.tsx` на `FormField`: поля, обработка значений и таблица ошибок полей по `contracts/api.md`, «Страницы web»; ключи `wishes.form.*` и `wishes.form.errors.*` в `apps/web/src/i18n/locales/ru.json` и `en.json`
- [x] T027 [US1] Реализовать `apps/web/src/pages/PoolPage.tsx` и `apps/web/src/pages/WishCreatePage.tsx`; маршруты `/wishes` и `/wishes/new` внутри `SessionLayout` под `RequireAuth` в `apps/web/src/App.tsx`; ссылка `nav.wishes` первой после бренда в `apps/web/src/pages/Layout.tsx`; ключи `nav.wishes`, `wishes.pool.title`, `wishes.pool.create`, `wishes.pool.empty`, `wishes.new.title` в `ru.json` и `en.json`. От 360 px (N-UX-01)
- [x] T028 [US1] Добавить e2e `e2e/wishes.spec.ts`, блок US1 — шаги 1–4 `quickstart.md` на новом профиле (регистрация E-1): пустое состояние; абстрактное желание с ценой `1 500,50` `AED` первое в пуле, цена по локали (AC-1); желание со ссылкой первое, ссылка совпадает посимвольно (AC-2); название из пробелов, `ftp://example.test`, цена без валюты — ошибка под полем, желание не создано (AC-6). Правила данных e2e — `quickstart.md`, «Автоматическая проверка». Расход лимитов: 1 × E-1, 0 × E-10
- [x] T029 [US1] Ревью безопасности US1 (P-3, гейт 3): агент `security-reviewer` по диффу `main...HEAD` — `apps/api/src/authz/policy.ts`, `apps/api/src/modules/wishes/**`, `apps/api/src/db/schema/wish.ts`, миграция `0001`, `packages/shared/src/wishes/**`. Находки HIGH и MEDIUM: тест (`test-engineer`) и исправление (владелец зоны) до начала Phase 4; находки записываются в `docs/process-log.md`, F2, «Находки ревью»

**Checkpoint**: AC-1, AC-2, AC-6 проходят в API-тестах и e2e; ревью US1 закрыто

---

## Phase 4: User Story 2 - Приватность пула (Priority: P1)

**Goal**: пул и желания видит только владелец; admin, другой член семьи и другая семья получают «не найдено» (FR-026…FR-030, SC-003)

**Independent Test**: два взрослых в одной семье и третий в другой; каждый из двух других запрашивает желание владельца по идентификатору — `404`, желание не раскрыто

Изменение и удаление чужого желания (сценарии 1–3) проверяются в задачах роутов W-4 (T036, US3) и W-5 (T041, US4): роутов до этих историй нет.

### Tests for User Story 2

- [x] T030 [P] [US2] Тест `apps/api/src/modules/wishes/get.test.ts` для W-3: владелец → `200 Wish` со всеми полями (FR-015), ключи ровно как в `wishSchema` (C13); `expectIsolated` (`apps/api/src/test/isolation.ts`) — member на желание admin, admin на желание member той же семьи (AC-7, FR-027), актор другой семьи (AC-8, FR-028, N-SEC-02); рядом — тот же запрос под владельцем даёт `200`; несуществующий UUID и `wishId` не в формате UUID → тот же `404` (FR-029): тела всех четырёх отказов равны; `wishId` длиннее 100 символов → `400 VALIDATION_ERROR` с `fields: []`; без сессии → `401`, в том числе для `wishId` не в формате UUID (C19). Отдельный файл `apps/api/src/modules/wishes/forbidden.test.ts` (R-18): частичный мок `vi.mock('../../authz/policy.js', async (importOriginal) => ({ ...(await importOriginal()), assertCan: vi.fn() }))`, отказ — `mockImplementation`, бросающий `AppError('FORBIDDEN')`; W-3 → `403 FORBIDDEN` одинаково для своего, чужого и невалидного `wishId`: права проверяются до формата и поиска (C19, R-2). В `get.test.ts` (`ISOLATION_COVERED_ROUTES`) мока нет
- [x] T031 [P] [US2] Дополнить тест `apps/api/src/modules/wishes/pool.test.ts` для W-1 и W-2: в семье два взрослых с желаниями — каждый в W-1 видит только свои (✅ Q-28, сценарий 5); желания другой семьи в W-1 отсутствуют (N-SEC-02); W-2 с `familyId` и `ownerProfileId` чужого профиля в теле создаёт желание в пуле актора (I-1, контракт «Общие правила»)
- [x] T032 [P] [US2] Тест `apps/web/src/pages/WishPage.test.tsx` (просмотр) и дополнение `apps/web/src/App.test.tsx`: страница показывает название, описание, ссылку, цену через `Price`; `404` → текст `errors.notFound` и ссылка `wishes.view.backToPool` на `/wishes`, данных желания нет; без сессии `/wishes`, `/wishes/new`, `/wishes/:wishId` ведут на `/login` (FR-030, сценарий 4)

### Implementation for User Story 2

- [x] T033 [US2] Добавить `findWish(scope, wishId)` в `apps/api/src/modules/wishes/repository.ts` (`deleted_at IS NULL`) и W-3 в `apps/api/src/modules/wishes/routes.ts`: параметр `wishId` — `z.string()`; `requireActor` → `assertCan(actor, "wishPool.view")` → `ownPool` → `isUuid`, иначе `404` → поиск, иначе `404` (R-2). Добавить запись `{ route: "GET /api/wishes/:wishId", test: "modules/wishes/get.test.ts" }` в `ISOLATION_COVERED_ROUTES` `apps/api/src/test/isolation.ts`. Тесты T030, T031 и `route-coverage.test.ts` зелёные
- [x] T034 [US2] Добавить `useWish(wishId)` (ключ `['wishes', wishId]`) в `apps/web/src/api/wishes.ts`; реализовать просмотр в `apps/web/src/pages/WishPage.tsx`; маршрут `/wishes/:wishId` внутри `SessionLayout` под `RequireAuth` в `apps/web/src/App.tsx`; ключ `wishes.view.backToPool` в `ru.json` и `en.json`
- [x] T035 [US2] Дополнить e2e `e2e/wishes.spec.ts`, блок US2 — шаги 10, 11, 15 `quickstart.md`: два контекста (`openContext`): admin общей семьи (`SHARED_ADMIN_STATE`) и участник общей семьи (`readSharedFamily().member`, вход в новом контексте); каждый создаёт желание; member открывает `/wishes/<id>` желания admin — «не найдено» без данных желания (AC-7); каждый видит в пуле только свои желания; выход — только в контексте member, после выхода `/wishes` ведёт на `/login`. Расход лимитов: 0 × E-1, 0 × E-10; входов member — 1

**Checkpoint**: AC-7, AC-8 для W-1…W-3 проходят; `route-coverage.test.ts` зелёный

---

## Phase 5: User Story 3 - Редактирование желания (Priority: P2)

**Goal**: владелец меняет поля своего желания; место в пуле не меняется (FR-020, FR-021, FR-025, FR-033 для W-4)

**Independent Test**: создать желание, изменить название и цену, открыть пул — видны новые значения на прежнем месте

### Tests for User Story 3

- [x] T036 [P] [US3] Тест `apps/api/src/modules/wishes/update.test.ts` для W-4: AC-4 — `200 Wish` с новыми значениями, ключи ровно как в `wishSchema` (C13); полная замена: отсутствующее необязательное поле очищается (R-10); убрать `url` → `url: null` (✅ Q-23, сценарий 3); добавить `url` — заглушка `globalThis.fetch` вызвана 0 раз (FR-003, SC-004; статический тест T016 покрывает весь модуль); `createdAt` не изменился, место в W-1 среди трёх желаний прежнее (FR-021, I-4); AC-6 — примеры ошибок контракта, цена без валюты (Edge Cases) и валюта без цены → `400` с `fields` по контракту, строка в БД не изменилась (SC-005); невалидное тело W-4 без сессии → `400`, не `401` (R-2); удалённое фабрикой желание → `404`, строка не изменилась (FR-024, Edge Cases «две вкладки»); `expectIsolated` — member на желание admin, admin на желание member, актор другой семьи (AC-7, AC-8, SC-003), рядом — тот же запрос под владельцем даёт `200`; несуществующий и невалидный `wishId` → тот же `404` (FR-029); без сессии → `401`; FR-033 — без `Origin` и с чужим `Origin` → `403 ORIGIN_NOT_ALLOWED`, строка не изменилась (N-SEC-13); дополнить `apps/api/src/modules/wishes/forbidden.test.ts` (T030): W-4 → `403 FORBIDDEN` для своего, чужого и невалидного `wishId`, строка не изменилась (C19)
- [x] T037 [P] [US3] Тест `apps/web/src/pages/WishEditPage.test.tsx` и дополнение `apps/web/src/pages/WishPage.test.tsx`: на странице желания действие «Изменить» ведёт на `/wishes/:wishId/edit` — изменение открывается за 2 действия из пула (SC-002); форма заполнена всеми полями желания (FR-015); сохранение отправляет `PUT` со всеми полями, инвалидирует `['wishes']` и `['wishes', wishId]`, ведёт на `/wishes/:wishId`; ошибка поля сервера — под полем; `404` → `errors.notFound` и ссылка на пул

### Implementation for User Story 3

- [x] T038 [US3] Добавить `updateWish(scope, wishId, input)` в `apps/api/src/modules/wishes/repository.ts` — один условный `UPDATE … WHERE id AND family_id AND owner_profile_id AND deleted_at IS NULL RETURNING`, `created_at` не меняется (R-2, I-4); W-4 в `apps/api/src/modules/wishes/routes.ts` с порядком проверок R-2. Добавить `{ route: "PUT /api/wishes/:wishId", test: "modules/wishes/update.test.ts" }` в `ISOLATION_COVERED_ROUTES` `apps/api/src/test/isolation.ts`. Тест T036 и `route-coverage.test.ts` зелёные
- [x] T039 [US3] Добавить `useUpdateWish()` в `apps/web/src/api/wishes.ts`; реализовать `apps/web/src/pages/WishEditPage.tsx` на `WishForm`; действие «Изменить» в `apps/web/src/pages/WishPage.tsx`; маршрут `/wishes/:wishId/edit` внутри `SessionLayout` под `RequireAuth` в `apps/web/src/App.tsx`; ключи `wishes.edit.title`, `wishes.view.edit` в `ru.json` и `en.json`
- [x] T040 [US3] Дополнить e2e `e2e/wishes.spec.ts`, блок US3 — шаги 5–7 `quickstart.md`: admin общей семьи (`SHARED_ADMIN_STATE`); изменение открывается за ≤ 2 действия из пула (SC-002); новые название и цена видны в пуле, место желания относительно других желаний сценария прежнее (AC-4); после удаления ссылки желание без ссылки (✅ Q-23). Расход лимитов: 0 × E-1, 0 × E-10

**Checkpoint**: AC-4 и изоляция W-4 проходят

---

## Phase 6: User Story 4 - Удаление желания (Priority: P2)

**Goal**: владелец удаляет желание с подтверждением; желание скрыто, но хранится (FR-022…FR-025, FR-033 для W-5, D-09)

**Independent Test**: создать желание, удалить с подтверждением — желания нет в пуле, обращение к нему даёт `404`

### Tests for User Story 4

- [x] T041 [P] [US4] Тест `apps/api/src/modules/wishes/delete.test.ts` для W-5: AC-5 — `204` без тела; строка в `wish` осталась с `deleted_at` (D-09, FR-023, SC-007); после удаления W-1 его не показывает, W-3, W-4, повторный W-5 → `404` (FR-024, I-3); `expectIsolated` — member на желание admin, admin на желание member, актор другой семьи (AC-7, AC-8, SC-003), рядом — тот же запрос под владельцем даёт `204`; несуществующий и невалидный `wishId` → тот же `404` (FR-029); без сессии → `401`; FR-033 — без `Origin` и с чужим `Origin` → `403 ORIGIN_NOT_ALLOWED`, `deleted_at` остался `NULL` (N-SEC-13); дополнить `apps/api/src/modules/wishes/forbidden.test.ts` (T030): W-5 → `403 FORBIDDEN` для своего, чужого и невалидного `wishId`, `deleted_at` остался `NULL` (C19)
- [x] T042 [P] [US4] Дополнить тест `apps/web/src/pages/WishPage.test.tsx`, удаление (FR-022, ✅ Q-27): «Удалить» открывает `ConfirmDialog` с текстом `wishes.delete.confirmText`; «Отмена» закрывает диалог без запроса `DELETE` (заглушка `fetch` не вызвана), фокус возвращается на «Удалить» (SC-011); подтверждение отправляет `DELETE`, инвалидирует `['wishes']` и ведёт на `/wishes`; `404` при удалении → `errors.notFound`

### Implementation for User Story 4

- [x] T043 [US4] Добавить `deleteWish(scope, wishId)` в `apps/api/src/modules/wishes/repository.ts` — условный `UPDATE … SET deleted_at = now() WHERE <область> AND deleted_at IS NULL RETURNING id` (R-11); W-5 в `apps/api/src/modules/wishes/routes.ts` с порядком проверок R-2, ответ `204`. Добавить `{ route: "DELETE /api/wishes/:wishId", test: "modules/wishes/delete.test.ts" }` в `ISOLATION_COVERED_ROUTES` `apps/api/src/test/isolation.ts`. Тест T041 и `route-coverage.test.ts` зелёные
- [x] T044 [US4] Добавить `useDeleteWish()` в `apps/web/src/api/wishes.ts`; удаление через `ConfirmDialog` в `apps/web/src/pages/WishPage.tsx`; ключи `wishes.view.delete`, `wishes.delete.confirmTitle`, `wishes.delete.confirmText`, `wishes.delete.confirm`, `wishes.delete.cancel` в `ru.json` и `en.json`
- [x] T045 [US4] Дополнить e2e `e2e/wishes.spec.ts`, блок US4 — шаги 8–9 `quickstart.md`: admin общей семьи (`SHARED_ADMIN_STATE`), желание сценария; «Удалить» → «Отмена» — желание на месте; подтверждение — желания нет в пуле, `/wishes/<id>` показывает «не найдено» (AC-5). Расход лимитов: 0 × E-1, 0 × E-10

**Checkpoint**: AC-5 и изоляция W-5 проходят; все роуты W-3…W-5 в `ISOLATION_COVERED_ROUTES`

---

## Phase 7: User Story 5 - Большой пул (Priority: P3)

**Goal**: пул больше 50 желаний отдаётся страницами по курсору без пропусков и повторов (FR-016, FR-017, SC-006, N-PERF-04)

**Independent Test**: создать 120 желаний, открыть пул и запросить следующие страницы — 50, 50 и 20 желаний, каждое ровно один раз, новые первыми

### Tests for User Story 5

- [x] T046 [P] [US5] Тест `apps/api/src/modules/wishes/pagination.test.ts` для W-1 с `cursor` (R-3, ✅ Q-29): 120 желаний → страницы 50, 50, 20, каждое желание ровно один раз, порядок `createdAt` убывает (AC-3); ровно 50 → одна страница, `nextCursor: null` (сценарий 3); 51 → 50 и 1; между запросами страниц создано новое желание — его нет на следующих страницах, пропусков и повторов нет (сценарий 2, FR-017); удалено желание, от которого выдан курсор, и желание следующей страницы — пропусков и повторов нет (Edge Cases); 60 желаний с одинаковым `createdAt` — граница страниц по `id`, каждое ровно один раз (R-4); 500 желаний — каждая страница ≤ 50, все 500 ровно один раз (SC-006); `cursor` не base64url, с невалидной датой, с невалидным UUID → `400 VALIDATION_ERROR`, `fields: [{ path: "cursor", code: "invalid_format" }]`; тот же битый `cursor` без сессии → тот же `400`, не `401` (R-2, R-3); `cursor` длиннее 128 → `400` с `{ path: "cursor", code: "too_big" }`; курсор от пула другого профиля и другой семьи сдвигает только позицию в своём пуле — чужих желаний нет (R-3, N-SEC-02); прочие параметры query-строки игнорируются; S-3: курсор с расширенным годом (`+275760-…`) и с датой, дающей `Invalid Date`, → `400`, не `500`; курсор с `id` желания другого профиля или семьи и курсор с несуществующим `id` дают ответы, не различимые по статусу и телу
- [x] T047 [P] [US5] Дополнить тест `apps/web/src/pages/PoolPage.test.tsx` (FR-016, R-15): при `nextCursor` есть кнопка `wishes.pool.loadMore`; нажатие запрашивает `GET /api/wishes?cursor=<nextCursor>` и добавляет желания под загруженными; после страницы с `nextCursor: null` кнопки нет; во время загрузки кнопка недоступна

### Implementation for User Story 5

- [x] T048 [US5] Дополнить `listPage(scope, after?)` в `apps/api/src/modules/wishes/repository.ts` условием `(created_at, id) < (<курсор>)`. W-1 в `apps/api/src/modules/wishes/routes.ts`: схема query роута — `wishPoolQuerySchema` с `superRefine` на поле `cursor` через `decodeCursor`; результат «невалиден» — issue `invalid_format` (R-3). Ошибка схемы даёт `400 VALIDATION_ERROR` с `fields: [{ path: "cursor", code: "invalid_format" }]` до обработчика и без сессии; `AppError` в обработчике не применяется: `fields` у него нет. Обработчик получает разобранный курсор из схемы или повторным `decodeCursor`. Тест T046 зелёный. S-3: курсор только сужает выборку — `inScope(scope)` и `deleted_at IS NULL` остаются в WHERE; значения курсора передаются только параметрами Drizzle, без `sql.raw`; невалидный курсор, включая расширенный год `+275760-…` и `Invalid Date`, отклоняет схема (`400`), а не БД (`500`)
- [x] T049 [US5] Добавить кнопку «Показать ещё» (`fetchNextPage` из `useWishPool`) в `apps/web/src/pages/PoolPage.tsx`; ключ `wishes.pool.loadMore` в `ru.json` и `en.json`
- [x] T050 [US5] Дополнить e2e `e2e/wishes.spec.ts`, блок US5, на новом профиле (регистрация E-1): 120 желаний через W-2 из контекста страницы с заголовком `Origin`; пул показывает 50, «Показать ещё» — 100, ещё раз — 120, кнопки больше нет, повторов нет (AC-3). Расход лимитов: 1 × E-1, 0 × E-10

**Checkpoint**: AC-3, SC-006 проходят; все user stories работают

---

## Phase 8: Polish & Cross-Cutting Concerns

**Purpose**: проверки, затрагивающие несколько user stories; ревью и документы

- [x] T051 [P] Дополнить тест `apps/api/src/logging.test.ts` (N-PRV-03, C14): прогнать W-1…W-5 с перехватом вывода логгера, включая `console`; в логах нет email, значений cookie и токенов сессии
- [x] T052 [P] Дополнить тест `apps/api/src/performance.test.ts` (R-17, SC-009, N-PERF-01, N-PERF-04): масштаб `docs/nfr.md`, раздел 1 — 10 семей × 30 профилей × 500 желаний, 150 000 строк `wish`, заполнение пачками многострочных `INSERT` вне замера; по 50 одновременных запросов через `app.inject`; p95 W-1 (первая и десятая страница) и W-3 ≤ 300 мс, W-2, W-4, W-5 ≤ 500 мс; метод ближайшего ранга. Тест вне `pnpm test`, запуск `RUN_PERF=1 pnpm vitest run --project api performance`; результат — оркестратору для `docs/process-log.md`
- [x] T053 [P] Дополнить e2e `e2e/a11y.spec.ts` (R-16, SC-011, N-UX-02): `@axe-core/playwright`, теги WCAG 2.1 A/AA, отказ на `serious` и `critical` — пул пустой и с желаниями, `/wishes/new` с ошибками полей, `/wishes/:wishId`, `/wishes/:wishId/edit`, открытый диалог удаления. Пустой пул — новый участник общей семьи по приглашению, создаётся один раз в `e2e/shared-family.setup.ts`; `storageState` — константа `SHARED_EMPTY_POOL_STATE` в `e2e/support/shared-family.ts`; профиль желаний не создаёт и переиспользуется в T054. Пул с желаниями — admin общей семьи. Расход лимитов: 0 × E-1, 1 × E-10 (в `setup`)
- [x] T054 Дополнить e2e `e2e/mobile.spec.ts` после T053 (SC-010, N-UX-01): `/wishes` пустой (`SHARED_EMPTY_POOL_STATE`, T053) и с желаниями (admin общей семьи), `/wishes/new` с ошибками полей, `/wishes/:wishId` с открытым диалогом удаления, `/wishes/:wishId/edit` при ширине 360 px без горизонтальной прокрутки. Расход лимитов: 0 × E-1, 0 × E-10
- [x] T055 Проверить размер первой загрузки: `pnpm build`, суммарный gzip JS из `apps/web/dist/assets` ≤ 250 КБ (N-PERF-03); при превышении — ленивые маршруты F2 в `apps/web/src/App.tsx`
- [x] T056 Обновить `CLAUDE.md`: «Структура» — `packages/shared/src/wishes`, `apps/api/src/modules/wishes` в списке модулей, компоненты `WishForm`, `Price`, страницы F2; «Состояние» — таблица `wish` в схеме, F2 реализована, следующая фича
- [x] T057 Дополнить `docs/process-log.md`, раздел F2: «Время» — даты этапов и число запусков субагентов по типам, строки implement по одной на user story; находки ревью US1 (T029) и финального ревью (T058); итерации; результат T052; итоги тестов; «Что сработало» и выводы для ретро. Обновить статус F2 в `docs/README.md`. Дополняется после T058–T060
- [x] T058 Финальное ревью (гейт 3): агент `security-reviewer`, затем агент `reviewer` по диффу `main...HEAD`. Блокеры и находки HIGH и MEDIUM: тест (`test-engineer`) и исправление (владелец зоны); остальные записываются в `docs/process-log.md`. Повторное ревью после исправлений. S-2: статическая проверка — `as WishScope` встречается только в `apps/api/src/authz/`
- [x] T059 Запустить `/verify-spec specs/002-wish-pool` (гейт 2): нет ни одного ❌; иначе вернуть находки владельцам зон и повторить
- [ ] T060 Финальная проверка (C1, C1a): `pnpm lint && pnpm typecheck && pnpm test && pnpm format:check && pnpm build && pnpm e2e` — код 0; ручной проход `specs/002-wish-pool/quickstart.md`, шаги 1–15, включая клавиатурный проход шага 14 (SC-011) и проверку логов `pnpm dev` (N-PRV-03). Затем агент `architect` отмечает в `specs/002-wish-pool/spec.md` статус `Implemented`
- [ ] T061 Описание PR `002-wish-pool` → `main` по `docs/style-guide.md`: состав F2, ссылки на спеку и задачи; ⚠️ принятый риск R-19 — нет лимитов частоты и предела числа желаний на профиль, с условием пересмотра из `research.md`, R-19 (P-5, DoD); результаты гейтов 2 и 3

---

## Dependencies & Execution Order

### Phase Dependencies

| Фаза                 | Зависит от | Блокирует |
| -------------------- | ---------- | --------- |
| 1. Setup             | —          | 2         |
| 2. Foundational      | 1          | 3–7       |
| 3. US1 Создание, пул | 2          | 4–7       |
| 4. US2 Приватность   | 3          | 5, 6      |
| 5. US3 Изменение     | 4          | —         |
| 6. US4 Удаление      | 4          | —         |
| 7. US5 Большой пул   | 3          | —         |
| 8. Polish            | 3–7        | —         |

### User Story Dependencies

- **US1** — единственная история без зависимости от других: таблица, создание, пул.
- **US2** зависит от US1: W-3 и страница желания нужны US3 и US4 (действия «Изменить», «Удалить» — на `WishPage`).
- **US3, US4** зависят от US2; друг от друга не зависят.
- **US5** зависит только от US1: курсор W-1 и «Показать ещё».
- Ревью US1 (T029) — до начала Phase 4: находки в `authz` меняют основу следующих историй.

### Within Each User Story

1. Тесты пишутся и падают.
2. Репозиторий → роут → запись в `ISOLATION_COVERED_ROUTES` → регистрация в `app.ts`.
3. Запросы web, компоненты, страницы и ключи i18n.
4. e2e.

### Parallel Opportunities

- Фаза 2: T002 и T003 (тесты контракта); T009, T012, T014 (тест прав, курсора, клиента web). Web-задачи T014, T015 не зависят от задач API.
- Внутри каждой истории тесты с [P] пишутся одновременно; тесты API и web — разные файлы.
- Внутри истории `backend-dev` и `frontend-dev` работают параллельно после тестов: web проверяется на заглушках `fetch`.
- После Phase 4: US3, US4, US5 идут параллельно. Общие файлы — `apps/api/src/modules/wishes/repository.ts`, `routes.ts`, `apps/api/src/test/isolation.ts`, `apps/web/src/api/wishes.ts`, `WishPage.tsx`, `PoolPage.tsx`, `App.tsx`, `ru.json`, `en.json`, `e2e/wishes.spec.ts`.
- Тесты API в одном worktree запускает один агент: параллельно идут пары «API + web», а не две API-задачи.
- Фаза 8: T051–T053 параллельно; T054 — после T053 (`SHARED_EMPTY_POOL_STATE`).

## Parallel Example: User Story 1

```text
Task: "Тест apps/api/src/modules/wishes/create.test.ts"
Task: "Тест apps/api/src/modules/wishes/pool.test.ts"
Task: "Тест apps/web/src/components/Price.test.tsx"
Task: "Тест apps/web/src/components/WishForm.test.tsx"
Task: "Тест apps/web/src/pages/PoolPage.test.tsx"
Task: "Тест apps/web/src/pages/WishCreatePage.test.tsx и Layout.test.tsx"
```

## Implementation Strategy

### MVP First

1. Фазы 1–2: контракт, таблица `wish`, права, курсор.
2. Фаза 3 (US1) + фаза 4 (US2): создание, пул, просмотр, приватность — минимальный проверяемый результат. Пул без приватности не выпускается: US2 — P1.
3. Ревью US1 (T029) между фазами 3 и 4.
4. Остановка и проверка: AC-1, AC-2, AC-6, AC-7, AC-8 для W-1…W-3.

### Incremental Delivery

| Шаг | Истории   | Проверяется                                   |
| --- | --------- | --------------------------------------------- |
| 1   | US1 + US2 | AC-1, AC-2, AC-6, AC-7, AC-8 для W-1…W-3      |
| 2   | US3       | AC-4, изоляция W-4                            |
| 3   | US4       | AC-5, D-09, изоляция W-5                      |
| 4   | US5       | AC-3, SC-006                                  |
| 5   | Polish    | SC-009, SC-010, SC-011, N-PRV-03, гейты 2 и 3 |

Исполнение — субагенты под оркестратором. Внутри истории: `test-engineer` → `backend-dev` и `frontend-dev` параллельно → e2e (`test-engineer`).

## Покрытие требований

| Требования                      | Задачи                                                |
| ------------------------------- | ----------------------------------------------------- |
| FR-001…FR-005, FR-012           | T016, T022, T023, T028                                |
| SC-001                          | T060 (вручную, `quickstart.md`, шаг 2)                |
| FR-006…FR-011                   | T002–T005, T006, T016, T019, T036                     |
| FR-013, FR-014, FR-019          | T017, T020, T027                                      |
| FR-015                          | T030, T032, T037                                      |
| FR-016, FR-017                  | T046–T050                                             |
| FR-018                          | T018, T024                                            |
| FR-020, FR-021                  | T036–T040                                             |
| FR-022…FR-024                   | T041–T045                                             |
| FR-025                          | T036, T041 (полностью — после F6)                     |
| FR-026…FR-029                   | T009, T010, T030, T031, T036, T041                    |
| FR-030                          | T016, T017, T030, T032, T035                          |
| FR-031, C13, N-PRV-01           | T003, T016, T017, T030, T036 (тест N-PRV-01 — F6)     |
| FR-032                          | каждая задача web, `apps/web/src/i18n/index.test.ts`  |
| FR-033, N-SEC-13                | T016, T036, T041                                      |
| `permissions.md`, «Пул желаний» | T009, T010, T030, T036, T041 (R-1, перенос столбцов)  |
| C19                             | T030, T036, T041, T058 (`forbidden.test.ts`: W-1…W-5) |
| `HEAD` W-1, W-3 (контракт)      | T058 (`pool.test.ts`, `get.test.ts`)                  |
| D-09, I-3                       | T041                                                  |
| I-1, I-2, I-4                   | T006, T016, T031, T036                                |
| SC-002                          | T020, T037, T040                                      |
| SC-004                          | T016 (`no-outbound.test.ts`), T036                    |
| SC-009                          | T052                                                  |
| SC-010                          | T054, T060                                            |
| SC-011                          | T042, T053, T060                                      |
| N-PERF-03                       | T055                                                  |
| N-PRV-03                        | T051, T060                                            |
| Гейты конституции 2 и 3         | T059, T029, T058                                      |
| Принятый риск R-19 (P-5)        | T061                                                  |
