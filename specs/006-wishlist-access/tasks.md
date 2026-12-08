---
description: 'Task list for F5 · Доступ к вишлисту'
---

# Tasks: F5 · Доступ к вишлисту

**Input**: Design documents from `/specs/006-wishlist-access/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/api.md, quickstart.md

**Tests**: обязательны. Конституция, принцип III: тест пишется первым и сначала падает.

**Organization**: задачи сгруппированы по user stories спеки. Обозначения: `L-n`, `SH-n`, `G-1` — роуты из `contracts/api.md`; `L-1…L-10`, `EV-n` — роуты F4; `W-n` — роуты F2 и F3; `E-n` — роуты F1; `R-n` — решения из `research.md`; `I-n` — инварианты из `data-model.md`; `AC-n` — acceptance criteria брифа `docs/briefs/F5-wishlist-access.md`.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: можно выполнять параллельно (другие файлы, нет зависимости от незавершённых задач)
- **[Story]**: user story спеки (US1…US7)
- Тесты лежат рядом с кодом: `*.test.ts`, `*.test.tsx`; e2e — в `e2e/`
- Выполненная задача отмечается `[x]` в нижнем регистре (C23)

## Правила выполнения

- Перед завершением каждой фазы: `pnpm lint && pnpm typecheck && pnpm test` — код 0 (C1).
- Тест раньше реализации (конституция III): в задаче теста ошибка `tsc` от ещё не созданного модуля, экспорта или типа считается падением теста. `test-engineer` завершает задачу теста, когда `pnpm lint` и `pnpm typecheck` дают ошибки только от ещё не созданных модулей и экспортов, а `pnpm test` — падения только новых тестов задачи. Код 0 по C1 — в задаче реализации (решение человека 2026-12-05, F2).
- Если hook `check.mjs` блокирует остановку агента из-за ошибок `tsc` от ещё не созданных модулей и экспортов — заглушки НЕ создаются: агент перечисляет ожидаемые ошибки в отчёте и останавливается повторно.
- Реализация уже есть — падение теста до реализации подтверждается временной поломкой продукта (конституция III, P-8). Поломку делает и откатывает владелец зоны по запросу `test-engineer` (P-10): `backend-dev` — `apps/api`, `frontend-dev` — `apps/web`, `architect` — `packages/shared`; после отката `git diff` зоны пуст. Результат — в отчёте `test-engineer`. Задачи с таким тестом помечены «P-8».
- Права проверяются только через `apps/api/src/authz/policy.ts` (C12). Порядок проверок (R-3, C19):
  - L-12…L-15: `403 ORIGIN_NOT_ALLOWED` → `400` по телу → лимит L-14 (`429`, только L-14; общий `preHandler`, без сессии ключ — адрес клиента) → `requireActor` (`401`) → `assertCan` (`403 FORBIDDEN`) → `ownProfile(actor)` → формат параметров пути (`isUuid`, иначе `404`) → репозиторий → `404`;
  - L-11, SH-1, SH-2: `400` по query → `401` → `403 FORBIDDEN` → формат параметра пути (иначе `404`) → поиск в области → `404`;
  - G-1: `400` по query → `429` → субъект «гость» из заголовка `Authorization` (иначе `404`) → `assertCan(guest, 'wishlist.view')` → поиск в `guestWishlist` → `404`.
- Каждый метод репозиториев `apps/api/src/modules/wishlist-access/`, `shared-wishlists/` и `public/` принимает область из `authz` (`ProfileScope`, `recipientOf`, `guestWishlist`) первым аргументом и фильтрует по `family_id` (C5, I-1). Фильтр доступа в обработчике ЗАПРЕЩЁН (R-2).
- Ответы сериализуются схемами контракта. Получатель и гость — только `sharedWishlistPageSchema` и `sharedWishlistsResponseSchema`: без получателей, ссылки, `isOpen`, `parseStatus`, `createdAt` желаний, идентификатора вишлиста у гостя и полей брони (C13, FR-013, FR-026, FR-040, I-8).
- Роут с параметром пути, его запись в `ISOLATION_COVERED_ROUTES` (`apps/api/src/test/isolation.ts`) и вызов `expectIsolated` в названном файле — в задаче роута: иначе падает `apps/api/src/modules/route-coverage.test.ts`. Таблица записей — `contracts/api.md`, «Изоляция». SH-1 и G-1 без параметра пути: записей нет.
- Токен ссылки и его хеш не попадают в адреса запросов, журнал, события Sentry, ключи кэша web, `localStorage`, `sessionStorage` и снимки тестов (FR-030, C14, R-15). Email, пароли, cookie — тоже.
- Web отправляет G-1 только из `apps/web/src/api/public.ts`: `fetch` с `Authorization: Bearer <token>`, `credentials: 'omit'`, `cache: 'no-store'`; `apiFetch` для G-1 ЗАПРЕЩЁН (R-5, R-17).
- Маршруты `/shared`, `/shared/:wishlistId` в `apps/web/src/App.tsx` — внутри `SessionLayout` под `RequireAuth`; `/s` — вне `RequireAuth`, `RequireGuest` и `SessionLayout` (R-6, R-17).
- Каждая строка UI — ключ i18n в `ru.json` и `en.json` одновременно (C15, FR-047); минимальный состав — `contracts/api.md`, «Ключи i18n»; совпадение наборов ключей проверяет `apps/web/src/i18n/index.test.ts`.
- e2e (R-20): владелец вишлистов — `accessOwner` (`SHARED_ACCESS_OWNER_STATE`), получатель — `parseMember1` (`SHARED_PARSE_MEMBER_1_STATE`), член семьи без доступа — `parseMember2`, пустое «Открытые мне» — `emptyPoolMember`, гость — контекст `openContext` без `storageState`. Вишлисты admin и `member` сценарии F5 не создают; каждый сценарий удаляет свои вишлисты (L-5). Выход из общих сессий (`SHARED_ADMIN_STATE`, `SHARED_PARSE_MEMBER_*_STATE`, `SHARED_ACCESS_OWNER_STATE`) ЗАПРЕЩЁН. Расход за прогон: 0 × E-1, 1 × E-10; L-14 — ≤ 6 у `accessOwner` (30 / час на пользователя, счётчик в памяти процесса: локально при повторном использовании `pnpm dev` прогоны суммируются, R-20); G-1 — ≤ 15 запросов: T051 ≤ 5, T056 ≤ 5, T058 ≤ 3, T070 ≤ 1, T071 ≤ 1 (R-20). Каждый блок указывает «Расход лимитов» в комментарии. 61-й запрос G-1, гонки L-14, каскады, изоляция семей, токен в журнале, > 50 элементов — только тесты API.
- Контракт в `packages/shared` меняют только задачи T003–T008; расхождение с `contracts/api.md` — стоп и вопрос человеку (C3, конституция IV).
- Тесты API в одном worktree запускает один агент (`CLAUDE.md`, «Тесты»); БД — `wishlist_006_wishlist_access_test` (C4).
- Волны P-7 (`docs/plan.md`, 4.1): истории P2 и ниже с общими файлами — волна тестов, затем реализация (`backend-dev` и `frontend-dev` параллельно), затем e2e; один агент на зону за волну.

## Исполнители

Оркестратор — главная сессия. Задачу выполняет агент-владелец зоны (конституция VII, `.claude/agents`).

| Задачи                                                                                                                                                                                   | Агент                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Контракт и его тесты, документы: T003–T008, T073, T079; отметка статуса `Implemented` в T078; временная поломка `packages/shared` по P-10 (T059, T061)                                   | `architect`                     |
| Тесты и тестовые помощники: T009, T012, T014, T015, T017–T024, T031–T033, T036–T046, T053, T054, T057, T059–T061, T064, T065, T068–T071; все `e2e/` (T029, T035, T051, T056, T058, T063) | `test-engineer`                 |
| Остальные задачи с путями `apps/api/**`, миграция: T010, T011, T013, T016, T025, T026, T047, T048, T062, T066; пересоздание миграции в T074                                              | `backend-dev`                   |
| Остальные задачи с путями `apps/web/**`: T027, T028, T034, T049, T050, T055, T067; ленивые маршруты в T072 при превышении                                                                | `frontend-dev`                  |
| T030, T052                                                                                                                                                                               | `security-reviewer`             |
| T076                                                                                                                                                                                     | `security-reviewer`, `reviewer` |
| T001, T002, T072, T074, T075 (с человеком), T077, T078 (кроме отметки статуса), T080                                                                                                     | оркестратор                     |

Запись роута в `ISOLATION_COVERED_ROUTES` вносит `backend-dev` в задаче роута, как T034 F4.

---

## Phase 1: Setup

**Purpose**: исходное состояние ветки, сверка с `main` (P-17)

Новых зависимостей и переменных окружения нет: P-1, P-2, P-4 не применяются (`research.md`, «Новые зависимости»).

- [x] T001 Проверить исходное состояние ветки `006-wishlist-access`: `.env.local` worktree указывает на `wishlist_006_wishlist_access`, `wishlist_006_wishlist_access_test`, порты 3020 и 5193 (ADR-006, C4); `pnpm install`, `pnpm db:up`, `pnpm db:migrate`; `pnpm lint && pnpm typecheck && pnpm test` — код 0 до первых изменений. Шаг 0 `plan.md`, «Порядок реализации»: решения человека ✅, ревью плана `security-reviewer` и `/speckit-analyze` выполнены, находки закрыты в `specs/006-wishlist-access/`. Красный прогон или незакрытый шаг 0 — стоп и разбор до T002
- [x] T002 Сверить ветку с `main` (`plan.md`, шаг 1; `research.md`, R-21; P-17): `git fetch`; сравнить `apps/api/drizzle/` и `apps/api/drizzle/meta/` с `origin/main`. Если F7 (`005-admin-panel`) смержена — rebase на `origin/main`, разрешить конфликты в `apps/api/src/authz/policy.ts`, `docs/permissions.md`, `apps/api/src/db/schema/profile.ts`, затем T001 повторно. Если F7 не смержена — работа продолжается на текущем `main` (последняя миграция `0004_mushy_havok`); F7 пересоздаёт свою миграцию после мержа F5 (R-21). Решение и номер последней миграции `main` — в отчёте оркестратора для `docs/process-log.md`

---

## Phase 2: Foundational

**Purpose**: контракт F5 и правило FR-043 в `packages/shared`, таблицы и миграция, права «гостя» и области, фабрики, поле `isOpen` — для всех user stories

**⚠️ CRITICAL**: user stories не начинаются, пока фаза не завершена

### Контракт

- [x] T003 [P] Написать тест `packages/shared/src/text/invisible.test.ts` по `contracts/api.md`, «Невидимые символы» (R-16; FR-043, FR-044; AC-18): `stripInvisible` удаляет каждый символ набора FR-043 — U+061C, U+200B, U+200E, U+200F, U+202A…U+202E, U+2060…U+2064, U+2066…U+2069, U+FEFF, U+E0000…U+E007F (каждый одиночный символ и границы каждого диапазона); `"А‮Б​В"` → `"АБВ"`; U+200C, U+200D, U+00AD и эмодзи 👨‍👩‍👧 (U+200D внутри) сохраняются без изменений; соседние символы вне набора (U+200A, U+2010, U+2029, U+202F, U+205F, U+206A, U+FEFE, U+E0080) сохраняются; управляющие символы ASCII функция не удаляет; повторный вызов не меняет результат; `INVISIBLE_CHARS` — регулярное выражение с флагом `u`. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T004 [P] Дополнить тесты схем входа по `contracts/api.md`, «Невидимые символы» (R-16; FR-043…FR-045; AC-18): `packages/shared/src/wishes/schemas.test.ts` — `wishTitleSchema`: «Удаление символов FR-043 → обрезка → 1…200, без управляющих ASCII»: `"А‮Б​В"` → `"АБВ"`; `"​ a"` → `"a"`; 200 видимых символов с U+200B внутри принимаются (длина — после удаления, FR-045); 201 видимый → `too_big`; `"​‮"` и `"﻿ "` → `too_small`; U+0000 и U+007F → `invalid_format` (Edge Cases); U+200C, U+200D, U+00AD, 👨‍👩‍👧 сохраняются; `wishInputSchema.store` — «Удаление → обрезка → ≤ 100, пусто → `null`»: U+FEFF удаляется, значение из одних символов FR-043 → `null`; `description` с символами FR-043 не меняется (✅ Q-63); пример W-2 `{ "title": "​‮" }` → `[{ "path": "title", "code": "too_small" }]`; `packages/shared/src/wishlists/schemas.test.ts` — `wishlistInputSchema.title` и `newEvent.title` по тем же правилам; `packages/shared/src/events/schemas.test.ts` — `eventInputSchema.title`; `packages/shared/src/auth/schemas.test.ts` — `displayNameSchema`: «Удаление → обрезка → 1…80» в `registerBodySchema` (E-1), `updateMeBodySchema` (E-3), `invitationAcceptBodySchema` (E-10); пример E-3 `{ "displayName": "﻿ " }` → `[{ "path": "displayName", "code": "too_small" }]`; `displayNameValueSchema` — `z.string().min(1).max(80)` без обрезки и удаления; `meSchema.profile.displayName` и `memberSchema.displayName` — `displayNameValueSchema`: `.encode` имени `"​"` (строка до F5) проходит и не меняет значение (R-16); `linkParseFoundSchema` принимает очищенные значения без изменений. Тест падает
- [x] T005 [P] Написать тесты `packages/shared/src/wishlists/access.test.ts` и `packages/shared/src/wishlists/shared.test.ts`, дополнить `packages/shared/src/wishlists/schemas.test.ts` по `contracts/api.md`, «Типы», «Схемы `packages/shared`» (R-10…R-12): `SHARE_PROFILES_MAX === 50`; `shareWishlistInputSchema` — «`{ profileIds: uuid[] }` — 1…50 элементов; повтор — один профиль»: примеры L-12 таблицы «Примеры ошибок валидации» дают ровно указанные `fields` (`[]` → `too_small`, `["not-a-uuid"]` → `profileIds.0` `invalid_format`, 51 → `too_big`), повтор UUID принимается, поля вне схемы отбрасываются; `wishlistAccessSchema` — ключи ровно `recipients`, `link`; `WishlistRecipient` — `profileId`, `displayName`; `link` — ровно `active`; `shareLinkCreatedSchema` — ключи ровно `url`; `SHARED_WISHLISTS_PAGE_SIZE === 50`; `sharedEventSchema` — ключи ровно `title`, `date` (`"YYYY-MM-DD"`), `yearly`, `.encode` отбрасывает `id`, `type`, `createdAt`; `sharedWishSchema` — ключи ровно `id`, `title`, `description`, `url`, `price`, `currency`, `imageUrl`, `store`, `.encode` отбрасывает `parseStatus`, `createdAt`, `familyId`, поле брони; `sharedWishlistHeaderSchema` — ключи ровно `title`, `ownerDisplayName`, `event` (`SharedEvent` или `null`), `.encode` отбрасывает `id`, `isOpen`, получателей, ссылку; `sharedWishlistPageSchema` — `wishes` ≤ 50, `nextCursor` — строка ≤ 32 или `null`; `sharedWishlistSummarySchema` — ключи ровно `id`, `title`, `ownerDisplayName`, `event`; `sharedWishlistsResponseSchema` — ≤ 50, `nextCursor` ≤ 128 или `null`; `sharedWishlistsQuerySchema` — `cursor` 1…128; `ownerDisplayName` из одних символов FR-043 (строка до F5) сериализуется без ошибки; схемы ответа не меняют значения при `.encode` (нет `.transform()` и `.overwrite()`); `wishlistSchema` — ключи ровно `id`, `title`, `event`, `createdAt`, `isOpen` (`boolean`). Тест падает
- [x] T006 Создать `packages/shared/src/text/invisible.ts`: `INVISIBLE_CHARS`, `stripInvisible` по `contracts/api.md`, «Схемы `packages/shared`» (R-16); реэкспорт из `packages/shared/src/index.ts`. Тест T003 зелёный
- [x] T007 Изменить схемы входа строго по `contracts/api.md`, «Схемы `packages/shared`»: `.overwrite(stripInvisible)` перед `.trim()` в `wishTitleSchema` и схеме `store` `wishInputSchema` (`packages/shared/src/wishes/schemas.ts`), в `displayNameSchema` (`packages/shared/src/auth/schemas.ts`); новая `displayNameValueSchema = z.string().min(1).max(80)` — в `meSchema.profile.displayName` и `memberSchema.displayName`. `wishSchema`, `wishlistSchema`, `eventSchema` ответов, `wishStoreSchema` и `CONTROL_CHAR_PATTERN` не меняются. Тест T004 зелёный
- [x] T008 Создать `packages/shared/src/wishlists/access.ts` (`SHARE_PROFILES_MAX`, `shareWishlistInputSchema`, `wishlistRecipientSchema`, `wishlistAccessSchema`, `shareLinkCreatedSchema` и типы) и `packages/shared/src/wishlists/shared.ts` (`SHARED_WISHLISTS_PAGE_SIZE`, `sharedEventSchema`, `sharedWishSchema` через `.pick()` из `wishSchema`, `sharedWishlistHeaderSchema`, `sharedWishlistPageSchema`, `sharedWishlistSummarySchema`, `sharedWishlistsResponseSchema`, `sharedWishlistsQuerySchema` и типы); добавить `isOpen: z.boolean()` в `wishlistSchema` (`packages/shared/src/wishlists/schemas.ts`); реэкспорт из `packages/shared/src/index.ts`. Схемы ответа — без `.transform()` и `.overwrite()`. Тест T005 зелёный; `pnpm vitest run --project shared` — код 0. После T008 тесты F4 в `apps/api` и `apps/web`, которые ждут `Wishlist` без `isOpen`, падают до T015, T016: это ожидаемо, C1 — на checkpoint фазы

### Таблицы

- [x] T009 Написать тест `apps/api/src/db/schema/wishlist-access.test.ts` по `data-model.md`, «Ограничения», «Индексы» (прямые вставки Drizzle, как `wishlist.test.ts` F4): `wishlist_share_pkey` — «`PRIMARY KEY (wishlist_id, recipient_profile_id)`»: повтор → `23505`; `wishlist_share_wishlist_family_fk` — «`FOREIGN KEY (wishlist_id, family_id) REFERENCES wishlist (id, family_id) ON DELETE CASCADE`»: `family_id`, отличный от `family_id` вишлиста, → `23503`; `wishlist_share_recipient_family_fk` — «`FOREIGN KEY (recipient_profile_id, family_id) REFERENCES profile (id, family_id) ON DELETE CASCADE`»: профиль другой семьи → `23503`; `profile_id_family_uidx` — «`UNIQUE (id, family_id)` на `profile`» существует; `share_link_wishlist_family_fk` — «`FOREIGN KEY (wishlist_id, family_id) REFERENCES wishlist (id, family_id) ON DELETE CASCADE`»: чужой `family_id` → `23503`; `share_link_token_hash_uidx` — «`UNIQUE (token_hash)`»: повтор → `23505`; `share_link_token_hash_check` — «`token_hash ~ '^[0-9a-f]{64}$'`»: 63 символа, верхний регистр, не hex → `23514`; `share_link_active_uidx` — «`UNIQUE (wishlist_id) WHERE revoked_at IS NULL`»: вторая строка с `revoked_at IS NULL` того же вишлиста → `23505`, отозванная и активная вместе принимаются (D-21, I-3); `share_link_revoked_check` — «`revoked_at IS NULL OR revoked_at >= created_at`»: `revoked_at` раньше `created_at` → `23514`; строка без `family_id` в каждой таблице → `23502`; `wishlist_share.created_at`, `share_link.id`, `share_link.created_at` задаёт БД, время — с точностью до миллисекунды (`timestamptz(3)`); каскады D-22, I-5: удаление вишлиста удаляет его `wishlist_share` и `share_link`, удаление профиля получателя — его `wishlist_share`, удаление профиля владельца и семьи — все строки F5. Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T010 Создать `apps/api/src/db/schema/wishlist-access.ts` по `data-model.md`: таблица `wishlist_share` — `wishlist_id` uuid «NOT NULL; FK `(wishlist_id, family_id)` → `wishlist (id, family_id)` `ON DELETE CASCADE` (D-22)», `recipient_profile_id` uuid «NOT NULL; FK `(recipient_profile_id, family_id)` → `profile (id, family_id)` `ON DELETE CASCADE` (D-07, D-22)», `family_id` uuid, FK → `organization.id` «NOT NULL (D-01, C5); `ON DELETE CASCADE`», `created_at` timestamptz(3) «NOT NULL, `DEFAULT now()`»; PK `(wishlist_id, recipient_profile_id)`; индекс `wishlist_share_recipient_idx` `(family_id, recipient_profile_id, created_at DESC, wishlist_id DESC)`. Таблица `share_link` — `id` uuid, PK «`DEFAULT gen_random_uuid()`», `wishlist_id` uuid «NOT NULL; FK `(wishlist_id, family_id)` → `wishlist (id, family_id)` `ON DELETE CASCADE` (D-22)», `family_id` uuid, FK → `organization.id` «NOT NULL (D-01, C5); `ON DELETE CASCADE`», `token_hash` text «NOT NULL; SHA-256 токена, hex (D-08, N-SEC-05); токен не хранится», `created_at` timestamptz(3) «NOT NULL, `DEFAULT now()`», `revoked_at` timestamptz(3), NULL; ограничения `share_link_token_hash_uidx`, `share_link_token_hash_check`, `share_link_active_uidx`, `share_link_revoked_check`, индекс `share_link_wishlist_idx` `(wishlist_id, family_id)` — условия из таблиц «Ограничения» и «Индексы» дословно. В `apps/api/src/db/schema/profile.ts` — `profile_id_family_uidx UNIQUE (id, family_id)`; столбцы `profile` не меняются. Экспорт из `apps/api/src/db/schema/index.ts`
- [x] T011 Сгенерировать миграцию после T002 (R-21, P-17): `git fetch`; если в `origin/main` после T002 появились миграции — сначала rebase и T002 повторно. `pnpm db:generate` → две миграции по R-21 (правка 2026-12-08): `apps/api/drizzle/0005_next_amazoness.sql` — `ALTER TABLE profile ADD CONSTRAINT profile_id_family_uidx UNIQUE (id, family_id)`, `apps/api/drizzle/0006_fine_scourge.sql` — `CREATE TABLE wishlist_share`, `share_link`, их ограничения и индексы `data-model.md`; номера — следующие за последней миграцией `main`. Проверить SQL: `DROP` и `ALTER COLUMN` нет; таблицы F1–F4 — только расширение: UNIQUE `profile(id, family_id)` (expand, N-BAK-03). Миграцию вручную не править (`.claude/hooks/guard-files.mjs`). Применить `pnpm db:migrate` к БД своего worktree (C4). Тест T009 зелёный

### Права

- [x] T012 [P] Дополнить тест `apps/api/src/authz/policy.test.ts` по `docs/permissions.md`, «Вишлисты», «Пул желаний» (R-2, R-22, N-SEC-01; названия тестов ссылаются на столбец и R-2): `can` для `member`, `admin`, `guest` × `wishlist.view` ✅ ✅ ✅, `wishlistAccess.view` ✅ ✅ ❌, `wishlistShare.edit` ✅ ✅ ❌, `shareLink.edit` ✅ ✅ ❌; гость × каждое действие F1–F5, кроме `wishlist.view`, — `false` (перебор всех ключей `Action`); `assertCan(guest, 'shareLink.edit')` бросает `AppError('FORBIDDEN')`; `isGuest` — `true` только для `{ kind: 'guest', … }`, `Actor` без поля `kind` — `false`; `recipientOf(actor)` возвращает `{ familyId: actor.familyId, profileId: actor.profileId }`; `guestWishlist(guest)` — `{ familyId, wishlistId, shareLinkId }` гостя; объектные литералы не присваиваются типам областей и литерал `{ kind: 'guest', … }` не присваивается `Guest` (`// @ts-expect-error`; S-5). Тест падает; ожидаемые ошибки `tsc` — «Правила выполнения»
- [x] T013 Добавить в `apps/api/src/authz/policy.ts` (R-2): брендированный тип `Guest = { kind: 'guest', shareLinkId, wishlistId, familyId }` — единственный конструктор вне тестов `resolveGuest` (T048; S-5), `Subject = Actor | Guest`, `isGuest`; значения `PERMISSIONS` — роли и `'guest'`; `can(subject, action)` берёт ключ `'guest'` для гостя, иначе `actor.role`; действия `wishlistAccess.view`, `wishlistShare.edit`, `shareLink.edit`; `'guest'` в строке `wishlist.view`; брендированные области `recipientOf(actor)` и `guestWishlist(guest)`. `Actor` не меняется. Тест T012 зелёный

### Тестовые помощники

- [x] T014 Добавить в `apps/api/src/test/factories.ts` фабрики `shareWishlist(ctx, { family, wishlistId, profileId, createdAt? })` и `createShareLink(ctx, { family, wishlistId, createdAt?, revokedAt? })` — прямые вставки; `createShareLink` возвращает `{ id, token }`, в БД — `hashToken(token)` из `apps/api/src/modules/invitations/token.ts`. Тест фабрик — `apps/api/src/test/factories.test.ts`. Тест и реализация помощника в одной задаче — исключение: помощник не код продукта

### Поле `isOpen`

`isOpen` входит в `wishlistSchema` контракта (T008): без значения в ответах L-1…L-4 сериализация F4 падает. Поэтому поле реализуется в основе (`plan.md`, шаги 2 и 3).

- [x] T015 [P] Написать тест `apps/api/src/modules/wishlists/is-open.test.ts` (R-10, FR-007; `data-model.md`, «Состояния»): L-1, L-3, L-4 — `isOpen: false` без доступов и ссылок; `true` при строке `wishlist_share`; `true` при активной `share_link`; `false` при одной отозванной ссылке; `false` после удаления доступа фабрикой; L-2 → `isOpen: false`. Дополнить строгие `toEqual` ответов `Wishlist` в тестах API F4 полем `isOpen: false` — `apps/api/src/modules/wishlists/create.test.ts` (около строки 111), `get.test.ts` (около строки 95), `update.test.ts` (около строки 116): проверка усиливается, не ослабляется (C11); списки `WISHLIST_KEYS` строятся из `wishlistSchema` и правки не требуют. Дополнить фикстуры `Wishlist` тестов web F4 полем `isOpen: false` без изменения проверок: `apps/web/src/pages/WishlistsPage.test.tsx`, `WishlistCreatePage.test.tsx`, `WishlistPage.test.tsx`, `WishlistEditPage.test.tsx`, `WishlistAddPage.test.tsx`, `WishPage.test.tsx`, `apps/web/src/components/WishWishlists.test.tsx` (C11: тест не ослабляется). Тест API падает
- [x] T016 Добавить `isOpen` в ответы L-1…L-4 в `apps/api/src/modules/wishlists/repository.ts` (R-10): `EXISTS` строки `wishlist_share` или строки `share_link` с `revoked_at IS NULL`; подзапросы фильтруют `family_id = scope.familyId` (C5) и используют `wishlist_share_pkey`, `share_link_active_uidx`; L-2 — `false`. Тесты `backend-dev` не правит: правки тестов F4 — в T015. Тест T015 и все тесты F4 зелёные

**Checkpoint**: миграция F5 применена; `pnpm vitest run --project shared` и `pnpm lint && pnpm typecheck && pnpm test` зелёные

---

## Phase 3: User Story 1 - Вишлист, открытый пользователю семьи (Priority: P1) 🎯 MVP

**Goal**: владелец открывает вишлист участникам семьи в блоке «Доступ»; получатель видит его на странице «Открытые мне» и открывает (FR-001…FR-004, FR-007…FR-012, FR-015; L-11, L-12, L-13, SH-1 и SH-2 первая страница)

**Independent Test**: две учётные записи одной семьи; владелец создаёт вишлист с тремя желаниями и событием, открывает его второму участнику — у владельца вишлист помечен «Открыт»; второй участник видит вишлист на странице «Открытые мне» с именем владельца и событием, на странице вишлиста — три желания со всеми полями

Роуты с параметром пути L-11, L-12, L-13, SH-2 появляются здесь: их `expectIsolated` и записи `ISOLATION_COVERED_ROUTES` — в этой истории (`route-coverage.test.ts`). L-13 входит в US1 по `plan.md`, шаг 4; кнопка «Отозвать доступ» в web — US4.

### Tests for User Story 1

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек («Правила выполнения»).

- [x] T017 [P] [US1] Тест `apps/api/src/modules/wishlist-access/access.test.ts` для L-11 (FR-002, FR-037, ✅ Q-64): владелец → `200 WishlistAccess`, ключи ровно как в `wishlistAccessSchema`; получатели — в порядке `created_at`, при равенстве `profileId`; `displayName` — текущее имя профиля; `link.active` — `false` без ссылки, `true` с активной, `false` при одной отозванной; `expectIsolated` — под получателем, членом семьи без доступа, admin и актором другой семьи, рядом — тот же запрос под владельцем даёт `200`; несуществующий UUID и не-UUID → тот же `404`; параметр длиннее 100 символов → `400`, `fields: []`; без сессии → `401`, в том числе для не-UUID (C19); `Cache-Control: no-store`; ответ без полей брони (FR-040)
- [x] T018 [P] [US1] Тест `apps/api/src/modules/wishlist-access/share.test.ts` для L-12 (R-8; FR-001, FR-003…FR-005; AC-1, AC-9): `204`; строка `wishlist_share` с `family_id` вишлиста (I-1); несколько профилей одним запросом; повтор `profileId` в теле — одна строка; FR-004 — повторный L-12 тому же профилю: одна строка, `created_at` не изменился (I-6); `familyId`, `ownerProfileId`, `createdAt` в теле игнорируются; получатель-admin принимается (✅ Q-12); AC-9 — сам владелец, профиль другой семьи, несуществующий UUID → `404`, строк нет; профиль с `user_id` без строки `member` в семье (строка удалена в тесте напрямую) → `404`, строк нет (S-9, R-8); пакет «допустимый + недопустимый» → `404`, ни одна строка не создана; ✅ Q-57 — участник, созданный фабрикой после L-12, доступа не получает; примеры L-12 таблицы «Примеры ошибок валидации» → `400` с указанными `fields`, строк нет; невалидное тело без сессии → `400`; без сессии → `401`; FR-041 — без `Origin` и с чужим → `403 ORIGIN_NOT_ALLOWED`, строк нет; `expectIsolated` по `wishlistId` — получатель, член семьи без доступа, admin, актор другой семьи, `dbSnapshot` без изменений; рядом — под владельцем `204`; несуществующий UUID и не-UUID → тот же `404`; L-12 и L-5 одного вишлиста одновременно — `204` или `404`, не `500` (R-8, блокировка `FOR KEY SHARE`)
- [x] T019 [P] [US1] Тест `apps/api/src/modules/wishlist-access/unshare.test.ts` для L-13 (FR-006, R-8): `204`, строка удалена; профиль не получатель этого вишлиста, профиль другой семьи → `404`; не-UUID в каждом параметре → `404`; `expectIsolated` — чужой `wishlistId` под получателем, членом семьи без доступа, admin, актором другой семьи; рядом — под владельцем `204`; без сессии → `401`; FR-041 — без `Origin` и с чужим → `403`, строка на месте
- [x] T020 [P] [US1] Тест `apps/api/src/modules/shared-wishlists/list.test.ts` для SH-1, первая страница (FR-008, FR-009, R-11, R-12, ✅ Q-58): пусто → `{ wishlists: [], nextCursor: null }`; элемент — ключи ровно как в `sharedWishlistSummarySchema`: `id`, `title`, `ownerDisplayName`, `event` (`title`, `date`, `yearly` или `null`); порядок — `created_at` доступа по убыванию, при равенстве `wishlist_id` по убыванию; только вишлисты, открытые профилю актора; вишлисты, открытые другим профилям, и свои вишлисты не видны; повторный L-12 место не меняет (US1 сценарий 8); без сессии → `401`; `Cache-Control: no-store`
- [x] T021 [P] [US1] Тест `apps/api/src/modules/shared-wishlists/get.test.ts` для SH-2, первая страница (FR-010, FR-011, FR-013, FR-015, R-12; ✅ Q-59, ✅ Q-60, ✅ Q-64): получатель → `200 SharedWishlistPage`; `wishlist` — ключи ровно как в `sharedWishlistHeaderSchema`; `event` — `title`, `date`, `yearly` или `null`; желания — ключи ровно как в `sharedWishSchema`, в порядке `position`; желание, удалённое фабрикой, не показывается (D-09); пустой вишлист → `wishes: []`, `nextCursor: null`; при вишлисте, открытом получателю Б, получателю В и по ссылке, ответ Б не содержит `profileId` и имени В, хеша и `id` ссылки, других событий владельца (US2 сценарий 6); admin с доступом → `200` (✅ Q-12); `expectIsolated` — под владельцем, членом семьи без доступа, admin без доступа, актором другой семьи; рядом — тот же запрос под получателем `200`; несуществующий UUID и не-UUID → тот же `404`; параметр длиннее 100 → `400`; без сессии → `401`; `Cache-Control: no-store`
- [x] T022 [P] [US1] Тест `apps/web/src/components/WishlistAccess.test.tsx` (часть получателей) и дополнения `apps/web/src/pages/WishlistPage.test.tsx`, `WishlistsPage.test.tsx`, `Layout.test.tsx` (FR-001, FR-002, FR-007; контракт, «Страницы web»): блок «Доступ» на странице вишлиста — заголовок `wishlists.access.title`; получатели из L-11 — отображаемые имена; нет получателей — `wishlists.access.noRecipients`; флажки с подписью — участники E-4 без владельца и текущих получателей; нет кандидатов — `wishlists.access.noCandidates`; «Открыть» (`wishlists.access.open`) отправляет один `POST /api/wishlists/:id/shares` с отмеченными `profileIds`, затем инвалидирует `['wishlists']` и `['wishlists', id, 'access']` (R-17); `isOpen: true` в списке — пометка `wishlists.list.open`, `false` — без пометки; навигация — `nav.shared` на `/shared` сразу после `nav.wishlists`; S-10 — отображаемое имя получателя с U+202E в `WishlistAccess` не меняет порядок окружающего текста (элемент `<bdi>` или `unicode-bidi: isolate`)
- [x] T023 [P] [US1] Тесты `apps/web/src/pages/SharedListPage.test.tsx`, `apps/web/src/pages/SharedWishlistPage.test.tsx`, `apps/web/src/components/SharedWishRow.test.tsx` (FR-008…FR-012, FR-015; R-17): «Открытые мне» — заголовок `shared.list.title`, элемент — название ссылкой на `/shared/:wishlistId`, `shared.owner` с именем владельца, событие через `EventDate` (ежегодное — с пометкой, Edge Cases); пусто — `shared.list.empty`; открытый вишлист — название, имя владельца, событие, строки `SharedWishRow` в порядке ответа; пусто — `shared.view.empty`, действий изменения нет; `SharedWishRow` — `WishImage` с `loading="lazy"`, `referrerpolicy="no-referrer"`, заглушка без картинки (FR-012), название, магазин, `Price`, `WishUrl`, описание свёрнуто, кнопка с `aria-expanded` и подписями `shared.wish.showDescription` / `shared.wish.hideDescription` раскрывает его на месте; ссылки на `/wishes/:wishId`, кнопок «Изменить», «Удалить», «Исключить» нет; при `nextCursor: null` кнопки «Показать ещё» нет; S-10 — имя владельца и название с U+202E в `SharedWishRow` и `SharedWishlistView` не меняют порядок окружающего текста (элемент `<bdi>` или `unicode-bidi: isolate`)
- [x] T024 [P] [US1] Тесты `apps/api/src/modules/wishlist-access/forbidden.test.ts` и `apps/api/src/modules/shared-wishlists/forbidden.test.ts` (C19, R-22): частичный мок `vi.mock('../../authz/policy.js', async (importOriginal) => ({ ...(await importOriginal()), assertCan: vi.fn() }))`, отказ — `mockImplementation`, бросающий `AppError('FORBIDDEN')`; L-11, L-12, L-13, SH-1, SH-2 → `403 FORBIDDEN` одинаково для своего, чужого и не-UUID параметра пути; `assertCan` вызван с действием строки R-2 (`wishlistAccess.view`, `wishlistShare.edit`, `wishlist.view`); БД без изменений. В файлах из `ISOLATION_COVERED_ROUTES` мока нет. Тест пишется до T025, T026 и падает (ожидаемые ошибки `tsc` — «Правила выполнения»); P-8 не нужна

### Implementation for User Story 1

- [x] T025 [US1] Создать `apps/api/src/modules/wishlist-access/repository.ts` (R-8) и `routes.ts` — L-11, L-12, L-13: порядок проверок «Правила выполнения»; L-12 — одна транзакция: `SELECT id FROM wishlist WHERE id AND <ownProfile> FOR KEY SHARE` (нет — `404`), `SELECT id FROM profile WHERE family_id = <familyId> AND id IN (…) AND id <> <owner> AND user_id IS NOT NULL AND EXISTS (SELECT 1 FROM member WHERE member.user_id = profile.user_id AND member.organization_id = profile.family_id) FOR KEY SHARE` (найдено меньше различных `profileIds` — `404`; S-9), `INSERT … ON CONFLICT (wishlist_id, recipient_profile_id) DO NOTHING`; L-13 — условный `DELETE … RETURNING` в области `ownProfile`, пусто — `404`; L-11 — получатели с текущим `display_name` и `link.active`. Зарегистрировать `wishlistAccessRoutes` в `apps/api/src/app.ts`. Записи `GET /api/wishlists/:wishlistId/access`, `POST /api/wishlists/:wishlistId/shares`, `DELETE /api/wishlists/:wishlistId/shares/:profileId` в `ISOLATION_COVERED_ROUTES`. Тесты T017–T019, T024 (L-11…L-13) и `route-coverage.test.ts` зелёные
- [x] T026 [US1] Создать `apps/api/src/modules/shared-wishlists/repository.ts` (область `recipientOf`: `wishlist_share.family_id`, `recipient_profile_id`, join `wishlist` по `(wishlist_id, family_id)`), `page.ts` (`SharedWishlistPage`: заголовок — `title`, `display_name` владельца на момент запроса, событие; страница желаний — запрос L-6 F4 с `deleted_at IS NULL`; общий для SH-2 и G-1, R-12). Экспортируемые функции `page.ts` принимают только брендированную область: `recipientOf(actor)` вместе с `wishlistId` либо `guestWishlist(guest)`; параметров области типа `string` нет. Условие доступа — в SQL заголовка и SQL желаний: для получателя `EXISTS wishlist_share` по `(wishlist_id, family_id, recipient_profile_id)`, для гостя — `share_link.id = shareLinkId AND revoked_at IS NULL` (S-4) и `routes.ts` — SH-1 и SH-2, первая страница (≤ 50); ответы — `sharedWishlistsResponseSchema`, `sharedWishlistPageSchema`. Зарегистрировать `sharedWishlistRoutes` в `apps/api/src/app.ts`. Запись `GET /api/shared-wishlists/:wishlistId` в `ISOLATION_COVERED_ROUTES`. Тесты T020, T021, T024 (SH-1, SH-2) и `route-coverage.test.ts` зелёные
- [x] T027 [P] [US1] Создать `apps/web/src/api/wishlist-access.ts` (`useWishlistAccess(id)`, `useShareWishlist(id)`) и `apps/web/src/api/shared.ts` (`useSharedWishlists()`, `useSharedWishlist(id)` — `useInfiniteQuery`); ключи `['shared']`, `['shared', wishlistId]`, `['wishlists', wishlistId, 'access']` в `apps/web/src/api/query-keys.ts`; инвалидация после L-12 — `['wishlists']` и `['wishlists', wishlistId, 'access']` (R-17)
- [x] T028 [US1] Реализовать `apps/web/src/components/WishlistAccess.tsx` (получатели и выбор участников из E-4), `SharedWishRow.tsx` (описание переносится `overflow-wrap: anywhere`, R-17), `SharedWishlistView.tsx` (заголовок, событие, желания; общий для `/shared/:wishlistId` и `/s`); `ownerDisplayName`, названия и описание в `SharedWishRow`, `SharedWishlistView`, имена получателей в `WishlistAccess` — в `<bdi>` или с `unicode-bidi: isolate`: строки до F5 могут содержать U+202E (S-10); страницы `apps/web/src/pages/SharedListPage.tsx`, `SharedWishlistPage.tsx`; блок «Доступ» в `WishlistPage.tsx`; пометка «Открыт» в `WishlistsPage.tsx`; пункт `nav.shared` в `Layout.tsx` после «Мои вишлисты»; маршруты `/shared`, `/shared/:wishlistId` в `apps/web/src/App.tsx` под `RequireAuth`, `SessionLayout`; ключи `nav.shared`, `wishlists.list.open`, `wishlists.access.title`, `wishlists.access.recipients`, `wishlists.access.noRecipients`, `wishlists.access.candidates`, `wishlists.access.noCandidates`, `wishlists.access.open`, `shared.list.title`, `shared.list.empty`, `shared.owner`, `shared.view.empty`, `shared.wish.showDescription`, `shared.wish.hideDescription` в `ru.json` и `en.json`. От 360 px (N-UX-01). Тесты T022, T023 зелёные, включая S-10
- [x] T029 [US1] Подготовить e2e F5 и блок US1 (R-20): участник `accessOwner` в `e2e/shared-family.setup.ts` (1 × E-10), константа `SHARED_ACCESS_OWNER_STATE` и поле в `SharedFamily` в `e2e/support/shared-family.ts`; помощник открытия вишлиста через L-12 из контекста страницы с `Origin` в `e2e/support/wishlists.ts`. Файл `e2e/access.spec.ts`, блок US1 — шаги 1–4 `quickstart.md`: `accessOwner` создаёт вишлист с событием и 3 желаниями (`e2e/support/wishes.ts`, `e2e/support/wishlists.ts`) — пометки «Открыт» нет; `emptyPoolMember` — «Открытые мне» пусто; `accessOwner` открывает вишлист `parseMember1` в блоке «Доступ» за ≤ 3 действия — `parseMember1` среди получателей, в списке — «Открыт» (AC-1, SC-001); `parseMember1` открывает «Открытые мне» → вишлист за ≤ 2 действия: имя владельца, событие, 3 желания со всеми полями, действий изменения нет (SC-002); созданные вишлисты удаляются в конце (L-5). Утверждение R-20 «сценарии F2 и F4 не зависят от вишлистов `accessOwner`» подтвердить поиском по `e2e/` (`first()`, сравнения массивов имён; P-15). Расход лимитов: 0 × E-1, 1 × E-10 (в `setup`), 0 × G-1, 0 × L-14
- [x] T030 [US1] Ревью безопасности US1 (`plan.md`, шаг 5; P-3, гейт 3): агент `security-reviewer` по диффу `origin/main...HEAD` — `apps/api/src/authz/policy.ts`, `apps/api/src/db/schema/wishlist-access.ts`, `profile.ts`, миграция F5, `apps/api/src/modules/wishlist-access/**`, `apps/api/src/modules/shared-wishlists/**`, `apps/api/src/modules/wishlists/repository.ts` (`isOpen`), `packages/shared/src/wishlists/**`, `packages/shared/src/text/**`, `packages/shared/src/auth/schemas.ts`, `packages/shared/src/wishes/schemas.ts`. Проверить C19 по тестам T024 и закрытие находок S-4, S-9, S-10 по таблице «Покрытие находок ревью безопасности плана». Находки HIGH и MEDIUM: тест (`test-engineer`) и исправление (владелец зоны) до начала Phase 5; запись — `docs/process-log.md`, F5, «Находки ревью»

**Checkpoint**: AC-1 проходит в API-тестах и e2e; L-11, L-12, L-13, SH-2 в `ISOLATION_COVERED_ROUTES`; C19 для L-11…L-13, SH-1, SH-2 (T024); ревью US1 закрыто

---

## Phase 4: User Story 2 - Приватность и права доступа (Priority: P1)

**Goal**: неоткрытый вишлист видит только владелец; получатель только читает; действия с доступом — только владельцу; изоляция семей (FR-013, FR-014, FR-037…FR-040, FR-042; AC-2, AC-3, AC-8, AC-9, AC-16, AC-17)

**Independent Test**: три взрослых в семье А и один в семье Б; вишлист открыт одному из семьи А; второй из семьи А и пользователь семьи Б читают вишлист, получатель меняет вишлист, его состав и доступ через API — ответ «не найдено» или отказ, данные не раскрыты и не изменены

Код US1 уже ограничен областями: падение новых тестов API подтверждается временной поломкой (P-8, P-10). C19 для L-11…L-13, SH-1, SH-2 — в US1 (T024). Действия со ссылкой у получателя, гостя и другой семьи — в US3 (T042, T043): роутов L-14, L-15, G-1 до US3 нет. Тест N-PRV-01 с бронью — F6 (спека, Assumptions).

### Tests for User Story 2

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек («Правила выполнения»).

- [x] T031 [P] [US2] Тест `apps/api/src/modules/wishlist-access/recipient.test.ts` — столбец «Получатель» (R-22; AC-8, FR-014, ✅ Q-64): получатель Б вишлиста владельца — SH-1 и SH-2 → `200`; L-3, L-4, L-5, L-6, L-7, L-8, L-9, L-11, L-12 (открыть вишлист участнику В), L-13 (отозвать доступ В) с вишлистом владельца → `404`, `dbSnapshot` без изменений; admin с доступом — те же ответы (✅ Q-12); смена роли получателя admin ↔ member фабрикой доступ не меняет (Edge Cases). Столбец «Получатель» в строках «Пул желаний» и «События и напоминания» (D1): с `id` желаний владельца из ответа SH-2 и `id` события владельца из фабрики (в SH-2 его нет, R-12) — W-3, W-4, W-5, L-10, EV-3, EV-4, EV-5 → `404`, `dbSnapshot` без изменений; L-7 и L-8 по своему вишлисту получателя с `wishId` желания владельца → `404`, состав не изменился; W-1, L-1, EV-1 получателя не содержат желаний, вишлистов и событий владельца. Тест называет ячейки `permissions.md`, «Пул желаний», «Вишлисты», «События и напоминания». P-8: поломка — `backend-dev`, поиск L-12 в области «владелец или получатель»; для строк «Пул желаний» — `wishInScope` (`apps/api/src/modules/wishlists/repository.ts`) фильтрует только по `family_id`
- [x] T032 [P] [US2] Тест `apps/api/src/modules/shared-wishlists/privacy.test.ts` (AC-2, AC-3, AC-16, D-01, N-SEC-02, ✅ Q-41): вишлист никому не открыт — member и admin семьи получают `404` на SH-2, L-3, L-6, вишлиста нет в их SH-1 (AC-2); вишлист открыт Б — член семьи В получает `404` на SH-2, Б — `200` (AC-3); две семьи: вишлист семьи А открыт пользователю семьи А — пользователь семьи Б: SH-2, L-11 → `404`, L-12 со своим `profileId` → `404`, строк не создано, SH-1 не содержит вишлистов семьи А (AC-16); профиль удалён фабрикой и создан заново в той же семье — новый профиль доступа не имеет (✅ Q-57, Edge Cases); ответы SH-1, SH-2, L-11 не содержат полей брони (FR-040, AC-17). P-8: поломка — `backend-dev`, снятие условия `recipient_profile_id` в `recipientOf`
- [x] T033 [P] [US2] Дополнить тесты `apps/web/src/pages/SharedWishlistPage.test.tsx` и `apps/web/src/App.test.tsx` (FR-042, R-17; Edge Cases): `404` SH-2 → `shared.view.unavailable` и ссылка `shared.view.backToList` на `/shared`, данных вишлиста нет, кэш `['shared']` инвалидирован; без сессии `/shared` и `/shared/:wishlistId` ведут на `/login` (US2 сценарий 10)

### Implementation for User Story 2

- [x] T034 [US2] Реализовать в `apps/web/src/pages/SharedWishlistPage.tsx` состояние `404`: текст `shared.view.unavailable`, ссылка `shared.view.backToList` на `/shared`, инвалидация `['shared']`; ключи в `ru.json` и `en.json`. Падения T031, T032 после отката поломки — только при расхождении кода US1 с тестом: правку вносит `backend-dev` в задачах T025, T026. Тест T033 зелёный
- [x] T035 [US2] Дополнить e2e `e2e/access.spec.ts`, блок US2 — шаги 6 и 22 `quickstart.md`: вишлист `accessOwner` открыт `parseMember1`; `parseMember2` открывает `/shared/<id>` — «Вишлист недоступен», `/wishlists/<id>` — «не найдено», данных нет (AC-3); `parseMember1` на странице вишлиста не видит действий изменения и блока «Доступ»; новый контекст без `storageState` (`openContext`) открывает `/shared` — переход на `/login` (FR-042; выход из общих сессий запрещён, «Правила выполнения»); вишлисты удаляются в конце. Расход лимитов: 0 × E-1, 0 × E-10, 0 × G-1, 0 × L-14

**Checkpoint**: AC-2, AC-3, AC-8 (действия владельца у получателя), AC-9, AC-16 (без ссылки) проходят; столбец «Получатель» — строки «Пул желаний», «Вишлисты», «События и напоминания»

---

## Phase 5: User Story 3 - Ссылка для гостя (Priority: P2)

**Goal**: владелец выпускает, заменяет и отзывает ссылку; гость и вошедший пользователь видят вишлист по ссылке без сессии; заголовки, лимит, токен вне журналов и Sentry (FR-016…FR-031; L-14, L-15, G-1 первая страница; ADR-009)

**Independent Test**: владелец выпускает ссылку на вишлист с двумя желаниями и событием, копирует её; в браузере без входа ссылка показывает название вишлиста, имя владельца, событие и два желания; ответы несут заголовки защиты токена; 61-й запрос за минуту с одного адреса отклоняется

Ревью US1 (T030) закрыто до начала фазы (`plan.md`, шаг 7). Блок ссылки в web — целиком здесь: «Выпустить ссылку», «Новая ссылка», «Отозвать ссылку» (US3 сценарий 2); поведение после отзыва и замены — US4.

### Tests for User Story 3

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек («Правила выполнения»).

- [x] T036 [P] [US3] Тест `apps/api/src/modules/public/guest.test.ts` (R-4): разбор заголовка `Authorization` — `Bearer <43 символа [A-Za-z0-9_-]>` даёт токен; схема без учёта регистра: `bearer <токен>` и `BEARER <токен>` дают тот же субъект, что `Bearer <токен>` (A1; RFC 9110, 11.1); нет заголовка, схема `Basic`, пустой токен, 42 и 44 символа, `=`, `+`, `/`, пробел внутри токена, два пробела после схемы → нет субъекта без запроса к БД; пробел в конце значения не проверяется: HTTP-парсер Node удаляет пробелы по краям значения заголовка, `app.inject` этого не повторяет (A2, R-4); действующий токен → `Guest` с `shareLinkId`, `wishlistId`, `familyId` активной ссылки; отозванный и несуществующий → нет субъекта; поиск — по `hashToken(token)` и `revoked_at IS NULL` при каждом вызове, без кэша (FR-025); субъект создаёт только `resolveGuest(db, authorization)` (S-5). Тест падает
- [x] T037 [P] [US3] Тест `apps/api/src/modules/wishlist-access/link-issue.test.ts` для L-14 (R-4, R-9; FR-016, FR-017, FR-019, FR-020): `201 ShareLinkCreated`, ключи ровно `url`, `url` — `${APP_URL}/s#<43 символа base64url>`; строка `share_link` с `token_hash` = SHA-256 hex токена, токена в БД нет (I-4); второй L-14 — прежняя строка `revoked_at` задан, новая активна, активная одна (D-21, I-3); D-21 — 10 одновременных L-14 одного вишлиста: каждый `201`, строка с `revoked_at IS NULL` одна, G-1 даёт `200` ровно для токена одного ответа, остальные девять токенов → `404` (Edge Cases); проверка через G-1 пишется сразу и падает до T048 (F3); S-2 — две транзакции на двух соединениях: транзакция A начата, затем L-14 B выпускает ссылку и фиксируется, затем A выполняет шаги L-14 — `201`, а не `500` (`23514` по `share_link_revoked_check`), `revoked_at` ссылки B ≥ её `created_at`; `isOpen: true` в L-1 после выпуска; тело запроса игнорируется; `expectIsolated` — получатель, член семьи без доступа, admin, актор другой семьи (US2 сценарии 3, 7, 8), рядом — под владельцем `201`; несуществующий UUID и не-UUID → тот же `404`; без сессии → `401`; FR-041 — без `Origin` и с чужим → `403`, строк нет; лимит (✅ S-8, R-13) — 30 запросов L-14 одного пользователя за час — не `429`, 31-й → `429 RATE_LIMITED` с `Retry-After`, новых строк `share_link` нет, активная ссылка не отозвана; другой пользователь — свой счётчик; порядок как у W-6 F3: `403 ORIGIN_NOT_ALLOWED` и `400` — до `429`, `429` — до `401`; 31-й запрос без сессии с одного `clientIp` → `429` (ключ — адрес клиента; F1, решение человека 2026-12-07); при исчерпанном лимите тело с `Content-Type: application/json` и неразборным JSON → `400`, не `429` (N-2: у L-14 нет схемы тела, `400` даёт только разбор JSON); хранилище счётчиков L-14 — `config.rateLimit.cache` роута ≥ 100 000 (N-1; проверка конфигурации: вытеснение воспроизводится только сотнями тысяч запросов)
- [x] T038 [P] [US3] Тест `apps/api/src/modules/wishlist-access/link-revoke.test.ts` для L-15 (R-9; FR-021): `204`, `revoked_at` задан, строка сохранена (R-7); активной ссылки нет → `204`, состояние не меняется (Edge Cases); отозванная ссылка не становится активной ни одним роутом (I-7); S-3 — L-14 держит блокировку строки вишлиста, L-15 того же вишлиста идёт параллельно: после обоих активной ссылки нет, `revoked_at` ≥ `created_at` у каждой строки; `expectIsolated` — получатель, член семьи без доступа, admin, актор другой семьи, рядом — под владельцем `204`; несуществующий UUID и не-UUID → тот же `404`; без сессии → `401`; FR-041 — `403`, `revoked_at` не задан
- [x] T039 [P] [US3] Тест `apps/api/src/modules/public/wishlist.test.ts` для G-1, первая страница (R-4, R-5, R-12, R-14; FR-023…FR-026, FR-028; AC-5, AC-14, AC-15, AC-16): действующий токен → `200 SharedWishlistPage` той же схемы, что SH-2; в теле нет идентификатора вишлиста (FR-026), получателей, факта других ссылок, желаний пула вне вишлиста («Видеть весь пул» ❌); FR-024, SC-005 — ответы на отозванный, несуществующий, повреждённый токен (42 символа, схема `Basic`) и запрос без заголовка совпадают побайтно: статус `404`, заголовки, тело; исключаются `date`, `x-ratelimit-remaining`, `x-ratelimit-reset` — они зависят от времени и порядка запросов в счётчике, а не от токена (S-7; контракт, «Гостевой просмотр»); AC-16 — токен вишлиста А отдаёт только вишлист А, query с `wishlistId` вишлиста Б ответ не меняет; запрос с cookie сессии владельца, admin или получателя даёт тот же ответ, что без cookie (FR-026, ADR-005); FR-028 — `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex` при `200`, `404` и `400` (невалидный курсор); `HEAD /api/public/wishlist` → `404` (R-13). Тест падает
- [x] T040 [P] [US3] Тест `apps/api/src/modules/public/limit.test.ts` (R-13; FR-029; AC-19; SC-005, SC-011): 60 запросов G-1 с одного `clientIp` — не `429`; 61-й с действующим и с недействительным токеном — одинаковый `429 RATE_LIMITED` с `Retry-After` (статус, тело, заголовки; исключаются `date`, `x-ratelimit-reset` и значение `retry-after` — наличие `retry-after` проверяется; S-7); запросы с действующим, отозванным, повреждённым токеном и без заголовка считаются одним счётчиком; `400` по query счётчик не увеличивает; другой `clientIp` — свой счётчик; ответ `429` несёт заголовки FR-028. Тест падает
- [x] T041 [P] [US3] Тест `apps/api/src/modules/public/session-skip.test.ts` (R-5; FR-025): каждый роут под `/api/public/` из `listRoutes` (`apps/api/src/test/routes.ts`) имеет `config.session === 'skip'` и общий обработчик лимита G-1 (R-13: один счётчик на все `/api/public/*`; S-13); G-1 с действующей cookie сессии не возвращает `Set-Cookie` и не продлевает сессию (срок сессии в БД не изменился). Тест падает
- [x] T042 [P] [US3] Тест `apps/api/src/modules/public/forbidden.test.ts` и дополнение `apps/api/src/modules/wishlist-access/forbidden.test.ts` (C19, R-3): частичный мок `assertCan` (как T024); G-1 с действующим токеном → `403 FORBIDDEN`; `assertCan` вызван с субъектом «гость» и `'wishlist.view'` до чтения вишлиста и желаний (репозиторий страницы не вызван); G-1 с недействительным токеном → `404` (субъект не установлен); L-14, L-15 → `403` для своего, чужого и не-UUID `wishlistId`, БД без изменений. Тест падает
- [x] T043 [P] [US3] Тест `apps/api/src/modules/public/guest-column.test.ts` и дополнения `apps/api/src/modules/wishlist-access/recipient.test.ts`, `apps/api/src/modules/shared-wishlists/privacy.test.ts` (R-22; AC-8, FR-027, FR-014, AC-16): столбец «Гость» — обход `listRoutes` (`apps/api/src/test/routes.ts`): каждый роут, кроме `/api/public/*`, E-1, E-9, E-10, `GET /api/health` и `/api/auth/*`, с заголовком `Authorization: Bearer <действующий токен>` без cookie и с `Origin` = `APP_URL` → строго `401 UNAUTHENTICATED`, `dbSnapshot` без изменений: `Origin` своего источника не даёт ответу остановиться на `403 ORIGIN_NOT_ALLOWED` до проверки сессии (F4); обход включает W-1, W-6, L-1, EV-1…EV-5 (D1, S-1); `GET /api/auth/get-session` с тем же заголовком — сессии нет; новый роут без сессии попадает в обход без правки теста; столбец «Получатель» — L-14, L-15 с вишлистом владельца → `404`, ссылок не создано и не отозвано (US2 сценарий 3); получатель не узнаёт факт ссылки: ответы L-11 → `404`, SH-2 без признака ссылки (US2 сценарий 5); пользователь семьи Б: L-14 на вишлист семьи А → `404`, строк нет (US2 сценарий 7). Тест падает по роутам F5; часть обхода по роутам F1–F4 — P-8: поломка — `backend-dev`, `requireActor` снят в L-7
- [x] T044 [P] [US3] Дополнить тесты `apps/api/src/static.test.ts`, `apps/api/src/logging.test.ts`, `apps/api/src/observability/scrub.test.ts` (R-14, R-15; FR-028, FR-030; AC-15; SC-007): статика из `WEB_DIST_DIR` — `/s`, `/s/x` и `/%73` отдают `index.html` с `Cache-Control: no-store`, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer`; `/S` — `no-cache` без `X-Robots-Tag`, как прочие пути SPA: маршрут web `/s` чувствителен к регистру (S-6); прочие пути SPA — `no-cache` без `X-Robots-Tag` (ADR-002); журнал — G-1 с токеном при `200`, `404`, `429` и `500` (подмена репозитория, ошибка БД при поиске ссылки): токена и его хеша нет в выводе логгера и `console`; Sentry API — `scrubEvent` события с `Authorization: Bearer <token>` удаляет заголовки, токена нет в событии. Часть Sentry — P-8: реализация есть, поломка — `backend-dev`
- [x] T045 [P] [US3] Тесты `apps/web/src/api/public.test.ts` и `apps/web/src/pages/GuestWishlistPage.test.tsx` (R-5, R-6, R-15, R-17; FR-018, FR-024, FR-026, FR-031): G-1 — `fetch('/api/public/wishlist', …)` с `Authorization: Bearer <token>`, `credentials: 'omit'`, `cache: 'no-store'`, токена нет в адресе запроса; ошибка — `ApiError` по конверту F1; страница `/s#<token>` — токен из фрагмента, ключ кэша `['public-wishlist']` без токена, токена нет в `localStorage`, `sessionStorage` и кэше запросов; смена `useLocation().hash` удаляет кэш ключа, в том числе при переходе внутри приложения без события `hashchange` (S-12); `refetchOnWindowFocus: false`, повторов при ошибке нет; `404` → `guest.invalid.title`, `guest.invalid.text`; фрагмент не `^[A-Za-z0-9_-]{43}$` — `/s`, `/s#`, `/s#abc` — та же страница «ссылка недействительна», `fetch` G-1 не вызван (U2, как `InvitePage`); `/S#<токен>` — не гостевая страница, G-1 нет (S-6); токен не входит в тексты ошибок страницы и в исключение при разборе фрагмента (S-11); `429` → `errors.rateLimited`; `GET /api/me` вернул `Me` → подсказка `guest.openInApp` ссылкой на `/shared`; `401` → подсказки нет; навигации приложения и ссылок на данные семьи нет; переадресации на `/login` нет; `navigator.languages` `['de-DE']` → интерфейс `en`, `['ru-RU']` → `ru`. Тест падает
- [x] T046 [P] [US3] Дополнить тесты `apps/web/src/components/Price.test.tsx`, `EventDate.test.tsx`, `WishlistAccess.test.tsx` и `apps/web/src/observability/scrub.test.ts` (R-9, R-15, R-17; FR-017, FR-020, FR-021, FR-031; ✅ Q-56): `Price` и `EventDate` с пропом `locale="de-DE"` форматируют по `de-DE`, без пропа — по языку интерфейса, как F2 и F4; блок ссылки — без ссылки текст `wishlists.access.link.none` и «Выпустить ссылку» без подтверждения → `POST /api/wishlists/:id/link` → `SecretLinkPanel` со ссылкой и «Копировать»; закрытие панели — ссылка больше не показывается, адреса нет в `QueryCache` и `MutationCache` (S-11); ссылка активна — `wishlists.access.link.active`, «Новая ссылка» и «Отозвать ссылку» открывают `ConfirmDialog`; «Отмена» — без запроса, фокус на кнопке; подтверждение «Новой ссылки» — `POST`, новая панель; подтверждение отзыва — `DELETE /api/wishlists/:id/link`; `429` L-14 — текст `errors.rateLimited` в блоке «Доступ», панели ссылки нет, состояние «Ссылка активна» не меняется (✅ S-8); после L-14, L-15 инвалидируются `['wishlists']` и `['wishlists', id, 'access']`; Sentry web — `/s#<token>` в `request.url`, тексте ошибки, `from`/`to` breadcrumbs навигации и адресе breadcrumb `fetch` удаляется до отправки. Часть Sentry web — P-8: реализация есть, поломка — `frontend-dev`

### Implementation for User Story 3

- [x] T047 [US3] Добавить L-14 и L-15 в `apps/api/src/modules/wishlist-access/repository.ts` и `routes.ts` (R-4, R-9): L-14 — одна транзакция: `SELECT id FROM wishlist WHERE id AND <ownProfile> FOR NO KEY UPDATE` (нет — `404`), `UPDATE share_link SET revoked_at = GREATEST(statement_timestamp(), created_at) WHERE wishlist_id AND family_id AND revoked_at IS NULL` (S-2: не `now()` — время начала транзакции), `INSERT INTO share_link (wishlist_id, family_id, token_hash)`; токен — `generateToken()`, хеш — `hashToken()` из `apps/api/src/modules/invitations/token.ts`, копии нет; ответ `201` с `url` = `${config.appUrl}/s#<token>` (R-4); `config.rateLimit` у L-14 — `limitByUser(30, '1 hour')` с `cache` = 100 000: константа рядом с `SIGN_IN_STORE_SIZE` в `apps/api/src/plugins/rate-limit.ts`, по её образцу (✅ S-8, N-1, R-13); L-15 — одна транзакция: `SELECT id FROM wishlist WHERE id AND <ownProfile> FOR NO KEY UPDATE` (нет — `404`), затем `UPDATE share_link SET revoked_at = GREATEST(statement_timestamp(), created_at) WHERE … AND revoked_at IS NULL`; `204` и без активной ссылки (S-3). Записи`POST /api/wishlists/:wishlistId/link`, `DELETE /api/wishlists/:wishlistId/link`в`ISOLATION_COVERED_ROUTES`. Тесты T037 (кроме проверки D-21 через G-1), T038, T042 (L-14, L-15), T043 (L-14, L-15) и `route-coverage.test.ts` зелёные
- [x] T048 [US3] Создать `apps/api/src/modules/public/guest.ts` (`resolveGuest(db, authorization)` — единственный конструктор брендированного `Guest` вне тестов: разбор `Authorization` в обработчике, схема без учёта регистра, поиск по хешу, `Guest | null`; S-5, A1) и `routes.ts` — G-1 `GET /api/public/wishlist`: `config: { session: 'skip' }` и общий обработчик лимита G-1 `limitByIp(60, '1 minute')` — одна константа модуля, которой пользуется каждый роут `/api/public/*` (R-13, S-13), `exposeHeadRoute: false`, query — `wishlistWishesQuerySchema` F4, ответ — `sharedWishlistPageSchema` через `apps/api/src/modules/shared-wishlists/page.ts` (импорт в одну сторону); хук `onSend` плагина роутов `/api/public/*` ставит `X-Robots-Tag: noindex` на все статусы; порядок «Правила выполнения». Зарегистрировать `publicRoutes` в `apps/api/src/app.ts`. В `apps/api/src/plugins/static.ts` — условие в `setHeaders` по `reply.request.url`: `@fastify/static` 11.0.0 вызывает `setHeaders` и для `reply.sendFile` из `spaFallback`; для `/s` и путей под ним (раскодированный путь, `isUnderPath`) — без `keepCacheControl` и с `X-Robots-Tag: noindex` (R-14, S-6). Тесты T036, T037 (D-21 через G-1), T039–T044 зелёные
- [x] T049 [US3] Создать `apps/web/src/api/public.ts` (R-17) и `apps/web/src/pages/GuestWishlistPage.tsx` на `SharedWishlistView`: свой каркас без навигации, фрагмент не `^[A-Za-z0-9_-]{43}$` — страница «ссылка недействительна» без запроса G-1 (U2, как `InvitePage`); `useInfiniteQuery` с ключом `['public-wishlist']`, `refetchOnWindowFocus: false`, удаление кэша при смене `useLocation().hash` (S-12); токен не попадает в тексты ошибок (S-11); подсказка по `useMe` (R-6); даты и цены — `locale` из `navigator.languages[0]`, иначе язык интерфейса; маршрут `/s` в `apps/web/src/App.tsx` с `caseSensitive` вне `RequireAuth`, `RequireGuest`, `SessionLayout` (S-6); необязательный проп `locale` в `apps/web/src/components/Price.tsx` и `EventDate.tsx`; ключи `guest.openInApp`, `guest.invalid.title`, `guest.invalid.text` в `ru.json` и `en.json`. Тесты T045, T046 (`Price`, `EventDate`, Sentry web) зелёные
- [x] T050 [US3] Добавить блок ссылки в `apps/web/src/components/WishlistAccess.tsx`: «Выпустить ссылку», «Ссылка активна», «Новая ссылка» и «Отозвать ссылку» через `ConfirmDialog`, `SecretLinkPanel` после L-14 (FR-017); `useIssueLink(id)`, `useRevokeLink(id)` в `apps/web/src/api/wishlist-access.ts` — ответ L-14 в кэш запросов не попадает: `mutation.reset()` при закрытии `SecretLinkPanel` или `gcTime: 0` у мутации (S-11), инвалидация R-17; `429` L-14 — `errors.rateLimited` (✅ S-8); ключи `wishlists.access.link.*` по `contracts/api.md`, «Ключи i18n» в `ru.json` и `en.json`. От 360 px. Тест T046 (`WishlistAccess`) зелёный
- [x] T051 [US3] Дополнить e2e `e2e/access.spec.ts`, блок US3 — шаги 7, 8, 10, 16, 19 `quickstart.md` (без мессенджера; заголовки документа `/s` — только тест API T044, dev-сервер Vite их не ставит, R-14): `accessOwner` выпускает ссылку за ≤ 2 действия до копирования (SC-001), закрывает панель, после обновления — «Ссылка активна» без ссылки (FR-017); гость (`openContext` без `storageState`) открывает ссылку — название, имя владельца, событие, желания, навигации приложения нет (AC-5); `page.on('request')` — токена нет ни в одном адресе запроса, ответ G-1 несёт `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`, `Cache-Control: no-store` (AC-15); `parseMember1` открывает ту же ссылку — гостевой интерфейс и `guest.openInApp` → `/shared` (AC-14); `/s`, `/s#`, `/s#<укороченный токен>` — «ссылка недействительна» без запроса G-1 (U2); контекст с `locale: 'de-DE'` — интерфейс на английском, даты и цены по `de` (FR-031). Вишлисты удаляются в конце. Расход лимитов: 0 × E-1, 0 × E-10, ≤ 5 × G-1, ≤ 1 × L-14
- [x] T052 [US3] Ревью безопасности US3 — публичный API (`plan.md`, шаг 8; гейт 3): агент `security-reviewer` по диффу `origin/main...HEAD` — `apps/api/src/modules/public/**`, `apps/api/src/modules/wishlist-access/**`, `apps/api/src/plugins/static.ts`, `apps/api/src/authz/policy.ts`, `apps/web/src/api/public.ts`, `apps/web/src/pages/GuestWishlistPage.tsx`, `apps/web/src/components/WishlistAccess.tsx`, `SharedWishRow.tsx`. Проверить закрытие находок S-2, S-3, S-5…S-7, S-11…S-13 и A1 по таблице «Покрытие находок ревью безопасности плана»; R-4 (одинаковый `404`), R-5 (`session: 'skip'`, `credentials: 'omit'`), R-13 (один счётчик, без `HEAD`), R-14, R-15 (токен вне адресов, журнала, Sentry, кэша) и канал картинок R-18 (ADR-008, C24). Находки HIGH и MEDIUM: тест (`test-engineer`) и исправление (владелец зоны) до начала Phase 6; запись — `docs/process-log.md`, F5, «Находки ревью»

**Checkpoint**: AC-5, AC-14, AC-15, AC-16 (гость), AC-19 проходят; L-14, L-15 в `ISOLATION_COVERED_ROUTES`; ревью US3 закрыто

---

## Phase 6: User Story 4 - Отзыв доступа (Priority: P2)

**Goal**: отзыв доступа получателя, отзыв ссылки и «Новая ссылка» действуют со следующего запроса; ≤ 1 активной ссылки при одновременных запросах (FR-006, FR-019…FR-022; AC-4, AC-6, AC-7; D-21)

**Independent Test**: вишлист открыт участнику и по ссылке; владелец отзывает доступ участника — следующий запрос участника получает «не найдено» без повторного входа; владелец выпускает новую ссылку — прежняя показывает «ссылка недействительна», новая работает; владелец отзывает ссылку — не работает и новая

US4, US5, US7 выполняются волнами «тесты → реализация → e2e», один агент на зону (P-7). API отзыва реализован в US1 (L-13) и US3 (L-14, L-15): падение тестов API подтверждается временной поломкой (P-8, P-10).

### Tests for User Story 4

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек («Правила выполнения»).

- [x] T053 [P] [US4] Тест `apps/api/src/modules/wishlist-access/revocation.test.ts` (R-8, R-9; FR-006, FR-020…FR-022; AC-4, AC-6, AC-7; N-SEC-06; SC-004, SC-006): AC-4 — после L-13 следующий SH-2 получателя с той же cookie → `404`, SH-1 его не содержит, следующая страница SH-2 по курсору → `404` (Edge Cases); AC-6 — после L-15 G-1 с прежним токеном → `404`, побайтно равный ответу на несуществующий токен; AC-7 — после второго L-14 прежний токен → `404`, новый → `200`, активная ссылка одна; US4 сценарий 4 — после L-13 и L-15 у вишлиста `isOpen: false`; US4 сценарий 5 — после отзыва Б получатель В → `200`; US4 сценарий 6 — повторный L-12 после отзыва создаёт строку с новым `created_at`, вишлист первым в SH-1 Б (Clarifications); D-21 при одновременных L-14 — тест T037 (до реализации); FR-035 — L-13, L-14, L-15 без условий о бронях (полная проверка — F6). P-8: поломка — `backend-dev`, снятие условия `revoked_at IS NULL` в поиске гостя
- [x] T054 [P] [US4] Дополнить тест `apps/web/src/components/WishlistAccess.test.tsx` (FR-006, Clarifications): у каждого получателя кнопка `wishlists.access.revoke`; нажатие без диалога отправляет `DELETE /api/wishlists/:id/shares/:profileId`, инвалидирует `['wishlists']` и `['wishlists', id, 'access']`; получатель возвращается в список кандидатов. Тест падает

### Implementation for User Story 4

- [x] T055 [US4] Добавить «Отозвать доступ» в `apps/web/src/components/WishlistAccess.tsx` и `useUnshareWishlist(id)` в `apps/web/src/api/wishlist-access.ts`; ключ `wishlists.access.revoke` в `ru.json` и `en.json`. От 360 px. Падения T053 после отката поломки — правка `backend-dev` в T025, T047. Тест T054 зелёный
- [x] T056 [US4] Дополнить e2e `e2e/access.spec.ts`, блок US4 — шаги 12–15 `quickstart.md`: «Новая ссылка» → «Отмена» — ссылка прежняя; подтверждение — прежняя ссылка у гостя «ссылка недействительна», новая работает (AC-7); «Отозвать доступ» у `parseMember1` — после обновления «Вишлист недоступен» без повторного входа, на «Открытые мне» вишлиста нет (AC-4); повторное открытие — вишлист первым на «Открытые мне» `parseMember1`; «Отозвать ссылку» → подтвердить — гость видит «ссылка недействительна», вид как у `/s#abc` (AC-6; `/s#abc` — без запроса G-1, U2). Вишлисты удаляются в конце. Расход лимитов: 0 × E-1, 0 × E-10, ≤ 5 × G-1, ≤ 2 × L-14

**Checkpoint**: AC-4, AC-6, AC-7, D-21 проходят

---

## Phase 7: User Story 5 - Актуальность и удаление (Priority: P2)

**Goal**: получатель и гость видят текущее состояние вишлиста; удаление вишлиста и профиля удаляет доступы и ссылки (FR-032…FR-034; AC-10…AC-12; D-09, D-14, D-22)

**Independent Test**: вишлист открыт участнику и по ссылке; владелец добавляет, изменяет, исключает и удаляет из пула по желанию — оба видят текущий состав; владелец удаляет вишлист — участник получает «не найдено», ссылка недействительна, доступов вишлиста система не хранит

Реализация есть: SH-2 и G-1 читают текущие данные (T026, T048), каскады — FK миграции F5 (T010, T011). Новых задач реализации нет; падение тестов подтверждается временной поломкой (P-8, P-10).

### Tests for User Story 5

- [x] T057 [P] [US5] Тест `apps/api/src/modules/shared-wishlists/freshness.test.ts` (FR-032…FR-034; AC-10…AC-12; D-09, D-14, D-22; I-5): AC-10 — вишлист открыт Б и по ссылке; L-7 добавляет желание, W-4 меняет второе, L-8 исключает третье, W-5 удаляет четвёртое — SH-2 и G-1 на следующем запросе показывают текущий состав без исключённого и удалённого; US5 сценарий 2 — L-4 меняет название и событие, E-3 меняет имя владельца — SH-1, SH-2, G-1 показывают новые значения; US5 сценарий 5 — L-4 отвязывает событие и EV-5 удаляет событие — `event: null`; AC-11 — L-5: SH-2 Б → `404`, G-1 → `404`, строк `wishlist_share` и `share_link` вишлиста нет; AC-12 — удаление строки `profile` получателя (до мержа F7 — на уровне данных; после мержа — роутом удаления участника F7, спека, Assumptions): строк `wishlist_share` профиля нет, L-11 его не показывает; удаление профиля владельца — вишлисты, доступы и ссылки удалены, G-1 → `404` (Edge Cases); желание в двух вишлистах, открытых Б, — в SH-2 обоих (Edge Cases); прошедшее разовое событие показывается в SH-2 и G-1 (Edge Cases). P-8: поломка — `backend-dev`, заголовок и состав из устаревшего источника в `page.ts`; каскады D-22 закреплены на уровне БД тестом T009 до миграции
- [x] T058 [US5] Дополнить e2e `e2e/access.spec.ts`, блок US5 — шаги 11 и 20 `quickstart.md`: `accessOwner` исключает желание, меняет название другого, удаляет третье из пула, переименовывает вишлист — `parseMember1` и гость после обновления видят текущий состав и новое название (AC-10); удаление вишлиста с подтверждением — `parseMember1` «Вишлист недоступен», гость «ссылка недействительна» (AC-11). Расход лимитов: 0 × E-1, 0 × E-10, ≤ 3 × G-1, ≤ 1 × L-14

**Checkpoint**: AC-10, AC-11, AC-12 (на уровне данных до мержа F7) проходят

---

## Phase 8: User Story 6 - Невидимые символы в названиях и имени (Priority: P2)

**Goal**: символы FR-043 удаляются из названий желания, вишлиста, события, магазина и отображаемого имени; разбор F3 удаляет тот же набор (FR-043…FR-046; AC-18; ✅ Q-63)

**Independent Test**: создать желание с названием `"А‮Б​В"` и магазином с U+FEFF, второе — с эмодзи 👨‍👩‍👧 в названии: первое название — `"АБВ"`, магазин без U+FEFF, эмодзи без изменений; так же — название вишлиста, события и отображаемое имя

История зависит только от Phase 2 (`plan.md`, шаг 11) и может идти параллельно с US1…US5. Схемы входа изменены в T007: тесты API и web по схемам — P-8, временную поломку `packages/shared` делает `architect` (P-10).

### Tests for User Story 6

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек («Правила выполнения»).

- [x] T059 [P] [US6] Дополнить тесты API по `contracts/api.md`, «Невидимые символы» (R-16; FR-043…FR-045; AC-18): `apps/api/src/modules/wishes/create.test.ts`, `update.test.ts` — W-2, W-4: название `"А‮Б​В"` сохранено и возвращено как `"АБВ"`, магазин без U+FEFF; 👨‍👩‍👧, U+200C, U+00AD сохранены; название из одних символов FR-043 → `400` `[{ "path": "title", "code": "too_small" }]`, строк нет (FR-045); описание с символами FR-043 сохранено без изменений; U+0000 в названии — по-прежнему `invalid_format`; `apps/api/src/modules/wishlists/create.test.ts`, `update.test.ts` — L-2, L-4 и `newEvent.title`; `apps/api/src/modules/events/create.test.ts`, `update.test.ts` — EV-2, EV-4; `apps/api/src/modules/registration/routes.test.ts` (E-1), `apps/api/src/modules/me/update.test.ts` (E-3, пример `{ "displayName": "﻿ " }` → `too_small`), `apps/api/src/modules/invitations/public-routes.test.ts` (E-10) — отображаемое имя без символов FR-043; `apps/api/src/modules/me/routes.test.ts` и `apps/api/src/modules/family/routes.test.ts` — имя `"​"`, записанное фабрикой (строка до F5), E-2 и E-4 отдают `200` с этим значением, не `500` (R-16, ✅ Q-63). P-8: поломка — `architect`, `.overwrite(stripInvisible)` убран из схем входа
- [x] T060 [P] [US6] Изменить тест `apps/api/src/modules/link-parse/sanitize.test.ts` (FR-046, R-16; US6 сценарий 4): символы набора FR-043 в названии и магазине удаляются; U+200C, U+200D, U+00AD сохраняются — ожидание F3 «U+200C, U+200D удаляются» заменяется по решению спеки F5 FR-046, тест не ослабляется (C11, C16); символы `Cf` вне набора (U+0600, U+180E, U+FFF9) больше не удаляются; управляющие символы C0 и C1 удаляются, как в F3. Тест падает
- [x] T061 [P] [US6] Дополнить тесты форм web (FR-045; R-16): `apps/web/src/components/WishForm.test.tsx`, `WishlistForm.test.tsx`, `EventForm.test.tsx`, `apps/web/src/pages/SettingsPage.test.tsx`, `RegisterPage.test.tsx`, `InvitePage.test.tsx` — значение поля из одних символов FR-043 → ошибка под полем до запроса; `"А‮Б​В"` уходит в тело запроса как `"АБВ"`; описание желания уходит без изменений. P-8: поломка — `architect`, `.overwrite(stripInvisible)` убран из схем входа

### Implementation for User Story 6

- [x] T062 [US6] Изменить шаг 3 `toPlainText` в `apps/api/src/modules/link-parse/sanitize.ts` (R-16, FR-046): удаление управляющих символов C0 и C1, затем `stripInvisible` из `@family-wishlist/shared` вместо `\p{Cf}`; комментарий шага — ссылка на F5 FR-046. Падения T059, T061 после отката поломки — правка `architect` в T007. Тест T060 зелёный
- [x] T063 [US6] Дополнить e2e `e2e/access.spec.ts`, блок US6 — шаги 17 и 18 `quickstart.md`: `accessOwner` создаёт желание с названием `А‮Б​В` и магазином с U+FEFF и второе — с 👨‍👩‍👧 (AC-18); на странице желания название `АБВ`, эмодзи без изменений; `accessOwner` меняет имя на `‮Анна` в `/settings` — на «Открытые мне» `parseMember1` имя владельца `Анна`; исходное имя `accessOwner` восстанавливается в конце сценария, желания и вишлисты удаляются. Расход лимитов: 0 × E-1, 0 × E-10, 0 × G-1, 0 × L-14

**Checkpoint**: AC-18 проходит; FR-046 закреплён тестом разбора

---

## Phase 9: User Story 7 - Большие списки (Priority: P3)

**Goal**: «Открытые мне», открытый вишлист и гостевой просмотр отдаются страницами по курсору без пропусков и повторов (FR-008, FR-010, FR-023, FR-036; AC-13; SC-009; N-PERF-04)

**Independent Test**: вишлист из 120 желаний открыт участнику и по ссылке; участник и гость запрашивают страницы — 50, 50 и 20 желаний, каждое ровно один раз, в порядке вишлиста

e2e нет: > 50 элементов требуют отдельной семьи (1 × E-1); проверка — тесты API и web (R-20).

### Tests for User Story 7

> Волна тестов: тесты падают. Блокировка остановки hook `check.mjs` из-за ошибок `tsc` от ещё не созданных модулей — без заглушек («Правила выполнения»).

- [x] T064 [P] [US7] Тест `apps/api/src/modules/shared-wishlists/pagination.test.ts` для SH-1, SH-2 и G-1 с `cursor` (R-11; FR-036; AC-13; SC-009): SH-1 — 120 вишлистов, открытых Б → 50, 50, 20, каждый один раз, порядок ✅ Q-58; ровно 50 → одна страница, `nextCursor: null`; новое открытие между запросами не появляется на следующих страницах; отозванный вишлист выпадает без пропусков и повторов; повторно открытый — первым на новой первой странице (Clarifications); `cursor` не декодируется → `400` `[{ "path": "cursor", "code": "invalid_format" }]`, тот же `400` без сессии (R-3); длиннее 128 → `too_big`; SH-2 и G-1 — 120 желаний → 50, 50, 20 в порядке `position`; 500 желаний — каждая страница ≤ 50, каждое желание один раз; желание, добавленное между запросами, — на последней странице; исключённое и снова добавленное — на новом месте (FR-019 F4); `cursor` SH-2 и G-1 длиннее 32 → `too_big`, невалидный → `invalid_format`; `400` G-1 несёт заголовки FR-028 и не увеличивает счётчик лимита. Тест падает
- [x] T065 [P] [US7] Дополнить тесты `apps/web/src/pages/SharedListPage.test.tsx`, `SharedWishlistPage.test.tsx`, `GuestWishlistPage.test.tsx` (FR-036; контракт, «Страницы web»): при `nextCursor` — кнопка `shared.list.loadMore` или `shared.view.loadMore`; нажатие запрашивает следующую страницу с `cursor` и добавляет элементы под загруженными; во время загрузки кнопка недоступна; при `nextCursor: null` кнопки нет; желание, пришедшее повторно, показывается один раз — на последнем месте (F4 R-5); `404` следующей страницы SH-2 — `shared.view.unavailable`, G-1 — `guest.invalid.*`, загруженные желания скрыты (C1, R-17). Тест падает

### Implementation for User Story 7

- [x] T066 [US7] Добавить курсоры в `apps/api/src/modules/shared-wishlists/repository.ts` и `page.ts` (R-11): SH-1 — формат W-1 F2 (`apps/api/src/modules/wishes/cursor.ts`), условие `(created_at, wishlist_id) < (курсор)`; SH-2 и G-1 — `position > <курсор>` (`apps/api/src/modules/wishlists/cursor.ts`); схемы query SH-1 (`sharedWishlistsQuerySchema` с проверкой декодирования) и SH-2, G-1 (`wishlistWishesQuerySchema` F4) в `apps/api/src/modules/shared-wishlists/routes.ts`, `apps/api/src/modules/public/routes.ts`: невалидный курсор отклоняет схема до обработчика. Значения курсора — только параметры Drizzle, без `sql.raw`. Тест T064 зелёный
- [x] T067 [US7] Добавить «Показать ещё» (`fetchNextPage`) в `apps/web/src/pages/SharedListPage.tsx` и `apps/web/src/components/SharedWishlistView.tsx` (для `/shared/:wishlistId` и `/s`); удаление повторов по `id` с сохранением последнего вхождения; ключи `shared.list.loadMore`, `shared.view.loadMore` в `ru.json` и `en.json`. Тест T065 зелёный

**Checkpoint**: AC-13, SC-009 проходят; все user stories работают

---

## Phase 10: Polish & Cross-Cutting Concerns

**Purpose**: проверки, затрагивающие несколько user stories; ручной проход, ревью, документы, гейты

Порядок: T068–T073 параллельно (T071 — после T070); затем T074 → T075 → T076 → T077 → T078 → T079 → T080. Ручной проход T075 — до финального ревью и `/verify-spec` (P-14).

- [x] T068 [P] Дополнить тест `apps/api/src/logging.test.ts` (N-PRV-03, C14, FR-030, SC-007): прогнать L-11…L-15, SH-1, SH-2 и L-1…L-4 с `isOpen` с перехватом вывода логгера, включая `console`; в логах нет email, значений cookie, токенов сессии, адреса и токена ссылки из ответа L-14
- [x] T069 [P] Дополнить тест `apps/api/src/performance.test.ts` (R-23, SC-012, N-PERF-01, N-PERF-04): данные замера F4 R-21 плюс 15 000 строк `wishlist_share` (каждый вишлист открыт 5 участникам), 9 000 строк `share_link` (1 активная и 2 отозванные на вишлист), 120 вишлистов, открытых одному профилю, вишлист из 500 желаний, открытый ему и по ссылке; заполнение вне замера; по 50 одновременных запросов через `app.inject`; p95 SH-1 (первая и третья страница), SH-2 и G-1 (первая и десятая страница), L-1 с `isOpen`, L-11 ≤ 300 мс; L-12 (5 профилей), L-13, L-14, L-15 ≤ 500 мс; G-1 — разные `clientIp`; L-14 — от ≥ 50 разных владельцев или отдельный экземпляр приложения на серию: лимит 30 / час на пользователя (R-13, R-23). Запуск `RUN_PERF=1 pnpm vitest run --project api performance`; результат — оркестратору для `docs/process-log.md`
- [x] T070 [P] Дополнить e2e `e2e/a11y.spec.ts` (R-24, SC-014, N-UX-02): axe, WCAG 2.1 A/AA, отказ на `serious` и `critical` — блок «Доступ» с получателями и панелью ссылки, диалоги «Новая ссылка» и «Отозвать ссылку», «Открытые мне» пустая (`emptyPoolMember`) и с вишлистами, открытый вишлист с раскрытым описанием, `/s`, страница «ссылка недействительна» по адресу `/s#abc` (без G-1, U2). Расход лимитов: 0 × E-1, 0 × E-10, ≤ 1 × G-1, ≤ 1 × L-14
- [x] T071 Дополнить e2e `e2e/mobile.spec.ts` после T070 (SC-013, N-UX-01, P-18): страницы T070 при ширине 360 px без горизонтальной прокрутки, описание из 2000 символов раскрыто; геометрия строк — кнопки «Отозвать доступ», «Новая ссылка», «Отозвать ссылку», раскрытия описания не уже ширины по содержимому, подпись в одну строку; на `ru` и `en`. Расход лимитов: 0 × E-1, 0 × E-10, ≤ 1 × G-1, ≤ 1 × L-14
- [x] T072 Проверить размер первой загрузки: `pnpm build`, суммарный gzip JS из `apps/web/dist/assets` ≤ 250 КБ (N-PERF-03); при превышении — ленивые маршруты F5 в `apps/web/src/App.tsx` (задача `frontend-dev`)
- [x] T073 [P] Обновить `CLAUDE.md`: «Структура» — `packages/shared/src/text`, `packages/shared/src/wishlists` (`access.ts`, `shared.ts`), модули `wishlist-access`, `shared-wishlists`, `public` в списке роутов, компоненты `WishlistAccess`, `SharedWishRow`, `SharedWishlistView`, страницы `SharedListPage`, `SharedWishlistPage`, `GuestWishlistPage`, `apps/web/src/api/public.ts`; «Тесты» — фабрики `shareWishlist`, `createShareLink`, участник `accessOwner` и `SHARED_ACCESS_OWNER_STATE`, расход E-10 полного `pnpm e2e` — 9 из 10, бюджет G-1 — ≤ 15 запросов за прогон (R-20); «Правила», C19 — уточнение для гостя: установление субъекта «гость» по хешу токена — до `assertCan`, как чтение сессии, а не поиск ресурса (I4; `docs/permissions.md`, раздел 3); «Состояние» — таблицы `wishlist_share`, `share_link`, номер миграции F5, F5 реализована. Утверждения о независимости тестов — с поиском по коду (P-15)
- [x] T074 Повторная сверка миграций перед ревью (R-21, P-17): `git fetch`; если F7 смержена после T011 — rebase на `origin/main`, удалить обе миграции F5 (`0005_next_amazoness`, `0006_fine_scourge`) и их записи в `apps/api/drizzle/meta/`, сгенерировать заново `pnpm db:generate` (`backend-dev`) с тем же разбиением по R-21: UNIQUE `profile(id, family_id)` — отдельной миграцией перед таблицами F5; проверить SQL по T011, `pnpm db:migrate`, `pnpm lint && pnpm typecheck && pnpm test` — код 0; тест AC-12 (T057) перевести на роут удаления участника E-12 F7 — делает `test-engineer` (U3). Если F7 не смержена — без изменений; перевод AC-12 на E-12 — задача F7 после rebase на `main` с F5 (T079, T080)
- [x] T075 Ручной проход `specs/006-wishlist-access/quickstart.md` владельцем (P-14) до T076 и T077: шаги 1–22, включая шаг 8 со ссылкой в реальном мессенджере (Telegram или WhatsApp) и превью, шаги 8, 9 (документ `/s`) и 19 — на образе прода (`docker build`, ADR-002), клавиатурный шаг 21 (SC-014), время шагов 3, 4, 7 (SC-001, SC-002) и проверку журнала `pnpm dev` (N-PRV-03). Изменение поведения по итогам — новые задачи «тест → реализация → ревью» с решением человека и правкой спеки (C16)
- [ ] T076 Финальное ревью (гейт 3): агент `security-reviewer`, затем `reviewer` по диффу `origin/main...HEAD` (P-9). Проверить закрытие находок ревью плана (таблица «Покрытие находок ревью безопасности плана»), T030, T052; канал картинок R-18 (ADR-008, C24); статически: `as ProfileScope` и создание областей `recipientOf`, `guestWishlist` — только в `apps/api/src/authz/`; литерал `kind: 'guest'` и `as Guest` — только в `apps/api/src/modules/public/guest.ts` и тестах (S-5); `apps/api/src/modules/shared-wishlists/page.ts` не экспортирует функций с параметрами области типа `string` (S-4); в схемах и ответах F5 нет полей брони (C13); токен не передаётся вне `Authorization` G-1. Блокеры, HIGH и MEDIUM: тест (`test-engineer`) и исправление (владелец зоны); остальное — в `docs/process-log.md`. Повторное ревью после исправлений
- [ ] T077 Запустить `/verify-spec specs/006-wishlist-access` (гейт 2): нет ни одного ❌; иначе вернуть находки владельцам зон и повторить
- [ ] T078 Финальная проверка (C1, C1a): `pnpm lint && pnpm typecheck && pnpm test && pnpm format:check && pnpm build && pnpm e2e` — код 0; `RUN_PERF=1 pnpm vitest run --project api performance` — пороги R-23. Затем агент `architect` отмечает в `specs/006-wishlist-access/spec.md` статус `Implemented`
- [ ] T079 Дополнить `docs/process-log.md`, раздел F5: «Время» — даты этапов и запуски субагентов по типам, строки implement по историям или волнам (P-7); решение T002 и T074 о миграции и F7; если F5 смержена раньше F7 — запись «AC-12 через E-12 — задача F7 после rebase» (U3); находки ревью плана (`research.md`, «Ревью безопасности плана»), T030, T052, T076; результаты T069, T075, T077, T078; итерации и сбои; расход лимитов e2e; «Что сработало» и выводы для ретро. Обновить статус F5 в `docs/README.md`
- [ ] T080 Описание PR `006-wishlist-access` → `main` по `docs/style-guide.md`: состав F5, ссылки на спеку и задачи, ADR-009; ⚠️ принятые риски `research.md`, R-18 (картинки у получателя и гостя, ✅ Q-61) и R-25 — все строки с условиями пересмотра (P-5, DoD); изменение поведения разбора F3 (FR-046); номер миграции F5 и порядок относительно F7 (R-21); если F7 не смержена — «AC-12 через E-12 — задача F7 после rebase» (U3); расход E-10 полного `pnpm e2e` — 9 из 10; результаты гейтов 2 и 3

---

## Dependencies & Execution Order

### Phase Dependencies

| Фаза                         | Зависит от | Блокирует |
| ---------------------------- | ---------- | --------- |
| 1. Setup                     | —          | 2         |
| 2. Foundational              | 1          | 3–9       |
| 3. US1 Открытие пользователю | 2          | 4, 5      |
| 4. US2 Приватность           | 3          | —         |
| 5. US3 Ссылка для гостя      | 3 (T030)   | 6, 7, 9   |
| 6. US4 Отзыв доступа         | 5          | —         |
| 7. US5 Актуальность          | 5          | —         |
| 8. US6 Невидимые символы     | 2          | —         |
| 9. US7 Большие списки        | 3, 5       | —         |
| 10. Polish                   | 3–9        | —         |

### User Story Dependencies

- **US1** — без зависимостей от историй: L-11…L-13, SH-1, SH-2, блок «Доступ» (получатели), «Открытые мне».
- **US2** зависит от US1: проверяет приватность роутов US1 (`plan.md`, шаг 6).
- **US3** зависит от US1 и ревью T030 (`plan.md`, шаг 7): `page.ts` SH-2 переиспользует G-1; `authz` проверен до публичного API.
- **US4** и **US5** зависят от US1 и US3: отзыв и актуальность проверяются у получателя и гостя; друг от друга не зависят.
- **US6** зависит только от Phase 2 (`plan.md`, шаг 11): меняет схемы входа и разбор F3, а не роуты доступа.
- **US7** зависит от US1 и US3: курсоры SH-1, SH-2, G-1.

### Within Each User Story

1. Тесты пишутся и падают (волна `test-engineer`); для уже работающего кода — временная поломка владельцем зоны (P-8, P-10).
2. Репозиторий → роут → запись в `ISOLATION_COVERED_ROUTES` → регистрация в `app.ts` (`backend-dev`); параллельно запросы web, компоненты, страницы и ключи i18n (`frontend-dev`).
3. e2e (`test-engineer`).
4. После US1 и US3 — ревью `security-reviewer` (T030, T052).

### Parallel Opportunities

- Фаза 2: T003, T004, T005 (тесты контракта, `architect`) и T009, T012 (тесты таблиц и прав, `test-engineer`) — разные файлы; T006 → T007 → T008; T010 → T011; T013 после T012; T014 после T011; T015 после T008, T016 после T011 и T015.
- Внутри истории тесты с [P] пишутся одновременно; тесты API и web — разные файлы.
- После тестов истории `backend-dev` и `frontend-dev` работают параллельно: web проверяется на заглушках `fetch`.
- US6 — параллельно с US1…US5 после Phase 2: файлы US6 другие истории F5 не меняют; тесты API по-прежнему запускает один агент.
- После Phase 5: US4, US5, US7 — общими волнами (P-7). Общие файлы: `apps/api/src/modules/wishlist-access/repository.ts`, `routes.ts`, `apps/api/src/modules/shared-wishlists/**`, `apps/api/src/modules/public/routes.ts`, `apps/api/src/test/isolation.ts`, `apps/web/src/components/WishlistAccess.tsx`, `WishlistAccess.test.tsx`, `SharedWishlistView.tsx`, `apps/web/src/api/wishlist-access.ts`, `App.tsx`, `ru.json`, `en.json`, `e2e/access.spec.ts`: один агент на зону за волну.
- Тесты API в одном worktree запускает один агент: параллельно идут пары «API + web», а не две API-задачи.
- Фаза 10: T068, T069, T070, T072, T073 параллельно; T071 — после T070; T074 → T080 последовательно.

## Parallel Example: User Story 1

```text
Task: "Тест apps/api/src/modules/wishlist-access/access.test.ts"
Task: "Тест apps/api/src/modules/wishlist-access/share.test.ts"
Task: "Тест apps/api/src/modules/wishlist-access/unshare.test.ts"
Task: "Тест apps/api/src/modules/shared-wishlists/list.test.ts"
Task: "Тест apps/api/src/modules/shared-wishlists/get.test.ts"
Task: "Тест apps/web/src/components/WishlistAccess.test.tsx, WishlistPage.test.tsx, WishlistsPage.test.tsx, Layout.test.tsx"
Task: "Тесты apps/web/src/pages/SharedListPage.test.tsx, SharedWishlistPage.test.tsx, apps/web/src/components/SharedWishRow.test.tsx"
Task: "Тесты apps/api/src/modules/wishlist-access/forbidden.test.ts, apps/api/src/modules/shared-wishlists/forbidden.test.ts (C19)"
```

Реализация: T025, T026 (`backend-dev`) и T027, T028 (`frontend-dev`) параллельно; T029 — после всех четырёх.

## Parallel Example: User Story 2

```text
Task: "Тест apps/api/src/modules/wishlist-access/recipient.test.ts"
Task: "Тест apps/api/src/modules/shared-wishlists/privacy.test.ts"
Task: "Тесты apps/web/src/pages/SharedWishlistPage.test.tsx (404), apps/web/src/App.test.tsx"
```

## Parallel Example: User Story 3

```text
Task: "Тест apps/api/src/modules/public/guest.test.ts"
Task: "Тест apps/api/src/modules/wishlist-access/link-issue.test.ts"
Task: "Тест apps/api/src/modules/wishlist-access/link-revoke.test.ts"
Task: "Тест apps/api/src/modules/public/wishlist.test.ts"
Task: "Тест apps/api/src/modules/public/limit.test.ts"
Task: "Тест apps/api/src/modules/public/session-skip.test.ts"
Task: "Тесты apps/web/src/api/public.test.ts, apps/web/src/pages/GuestWishlistPage.test.tsx"
Task: "Тесты apps/web/src/components/Price.test.tsx, EventDate.test.tsx, WishlistAccess.test.tsx, apps/web/src/observability/scrub.test.ts"
```

T042, T043, T044 дополняют файлы других задач и общие тесты API: файлы разные, но тесты API запускает один агент. Реализация: T047 → T048 (`backend-dev`) и T049, T050 (`frontend-dev`) параллельно; T051 — после всех.

## Parallel Example: User Story 4, 5, 7 (общая волна P-7)

```text
Task: "Тест apps/api/src/modules/wishlist-access/revocation.test.ts"
Task: "Тест apps/api/src/modules/shared-wishlists/freshness.test.ts"
Task: "Тест apps/api/src/modules/shared-wishlists/pagination.test.ts"
Task: "Тест apps/web/src/components/WishlistAccess.test.tsx (Отозвать доступ)"
Task: "Тесты apps/web/src/pages/SharedListPage.test.tsx, SharedWishlistPage.test.tsx, GuestWishlistPage.test.tsx (Показать ещё)"
```

## Parallel Example: User Story 6

```text
Task: "Тесты API apps/api/src/modules/wishes/*, wishlists/*, events/*, registration/*, me/*, invitations/*, family/* (FR-043)"
Task: "Тест apps/api/src/modules/link-parse/sanitize.test.ts (FR-046)"
Task: "Тесты форм web: WishForm, WishlistForm, EventForm, SettingsPage, RegisterPage, InvitePage"
```

## Implementation Strategy

### MVP First

1. Фазы 1–2: сверка с `main`, контракт, FR-043 в схемах, таблицы и миграция, `authz`, фабрики, `isOpen`.
2. Фаза 3 (US1) + фаза 4 (US2): открытие участнику семьи, «Открытые мне», открытый вишлист, приватность — минимальный проверяемый результат. Обе истории — P1: открытие без приватности не выпускается (R-LST-03, конституция V).
3. Ревью US1 (T030) — до фазы 5.
4. Остановка и проверка: AC-1…AC-3, AC-8, AC-9, AC-16 для L-11…L-13, SH-1, SH-2.
5. PR не создаётся без US3…US7: спека F5 — один выпуск (FR-001…FR-048).

### Incremental Delivery

| Шаг | Истории           | Проверяется                                                                    |
| --- | ----------------- | ------------------------------------------------------------------------------ |
| 1   | US1 + US2         | AC-1…AC-3, AC-8, AC-9, AC-16; гейт 3 после US1                                 |
| 2   | US6 (параллельно) | AC-18; FR-046                                                                  |
| 3   | US3               | AC-5, AC-14…AC-16, AC-19; гейт 3 после US3                                     |
| 4   | US4, US5, US7     | AC-4, AC-6, AC-7, AC-10…AC-13; D-21, D-22; SC-009                              |
| 5   | Polish            | SC-001, SC-002, SC-012…SC-014, N-PRV-03, N-PERF-03; ручной проход; гейты 2 и 3 |

Исполнение — субагенты под оркестратором. Внутри истории: `test-engineer` → `backend-dev` и `frontend-dev` параллельно → e2e (`test-engineer`). US4, US5, US7 — общими волнами (P-7).

## Покрытие требований

| Требования                                                                        | Задачи                                               |
| --------------------------------------------------------------------------------- | ---------------------------------------------------- |
| FR-001, FR-003, FR-004, FR-005, D-07, I-2, I-6                                    | T018, T022, T025, T028, T029                         |
| FR-002                                                                            | T017, T022, T025, T028                               |
| FR-006                                                                            | T019, T025, T053, T054, T055, T056                   |
| FR-007, R-10                                                                      | T005, T008, T015, T016, T022, T028, T037, T053       |
| FR-008, FR-009                                                                    | T020, T023, T026, T028, T029, T064                   |
| FR-010, FR-011, FR-012, FR-015                                                    | T021, T023, T026, T028, T029                         |
| FR-013, I-8                                                                       | T005, T021, T039, T043                               |
| FR-014, FR-027                                                                    | T031, T043                                           |
| FR-016…FR-021, D-21, I-3, I-4, I-7                                                | T009, T037, T038, T046, T047, T050, T051, T053, T056 |
| FR-022                                                                            | T053, T057                                           |
| FR-023, FR-024, FR-026                                                            | T036, T039, T045, T048, T049, T051                   |
| FR-025, R-5                                                                       | T036, T039, T041, T048                               |
| FR-028, R-14                                                                      | T039, T040, T044, T048, T051                         |
| FR-029, R-13                                                                      | T040, T048                                           |
| FR-030, R-15, SC-007                                                              | T044, T045, T046, T068, T075                         |
| FR-031, R-17                                                                      | T045, T046, T049, T051                               |
| FR-032                                                                            | T057, T058                                           |
| FR-033, FR-034, D-22, I-5                                                         | T009, T057, T058, T074                               |
| FR-035, FR-040, N-PRV-01                                                          | T017, T032, T053, T076 (тест с бронью — F6)          |
| FR-036                                                                            | T064, T065, T066, T067                               |
| FR-037, FR-038, FR-039, D-01, N-SEC-02                                            | T012, T013, T017–T021, T031, T032, T037–T039, T043   |
| FR-041, N-SEC-13                                                                  | T018, T019, T037, T038                               |
| FR-042                                                                            | T017–T021, T033, T035                                |
| FR-043…FR-045                                                                     | T003, T004, T006, T007, T059, T061, T063             |
| FR-046                                                                            | T060, T062                                           |
| FR-048 (лимит L-14, ✅ S-8)                                                       | T037, T046, T047, T050                               |
| FR-047                                                                            | каждая задача web, `apps/web/src/i18n/index.test.ts` |
| `permissions.md`, «Вишлисты», «Пул желаний»                                       | T012, T013, T031, T043, `expectIsolated` историй     |
| `permissions.md`, «Получатель» и «Гость» × «Пул желаний», «События и напоминания» | T031, T043                                           |
| C19                                                                               | T017–T021, T024, T042                                |
| `ISOLATION_COVERED_ROUTES`                                                        | T025, T026, T047                                     |
| SC-001, SC-002                                                                    | T029, T051, T075                                     |
| SC-003                                                                            | T017–T021, T031, T032, T043                          |
| SC-004                                                                            | T053, T057                                           |
| SC-005, SC-011                                                                    | T039, T040                                           |
| SC-006                                                                            | T053                                                 |
| SC-008                                                                            | T005, T039, T076                                     |
| SC-009                                                                            | T064                                                 |
| SC-010                                                                            | T003, T004, T059, T060                               |
| SC-012                                                                            | T069                                                 |
| SC-013                                                                            | T071, T075                                           |
| SC-014                                                                            | T070, T075                                           |
| N-BAK-03, P-17                                                                    | T002, T011, T074                                     |
| N-PERF-03                                                                         | T072                                                 |
| Гейты конституции 2 и 3                                                           | T030, T052, T076, T077                               |
| Принятые риски R-18, R-25 (P-5)                                                   | T052, T076, T080                                     |
| Находки ревью безопасности плана                                                  | Таблица «Покрытие находок ревью безопасности плана»  |

## Покрытие находок ревью безопасности плана

Ревью `security-reviewer` и `/speckit-analyze`, 2026-12-07; решения — `research.md`, «Ревью безопасности плана». Находки critical и high нет.

| Находка | Уровень | R              | Тесты             | Реализация |
| ------- | ------- | -------------- | ----------------- | ---------- |
| S-1     | Medium  | R-22           | T031, T043        | T076       |
| S-2     | Medium  | R-9            | T037              | T047       |
| S-3     | Medium  | R-9            | T038              | T047       |
| S-4     | Medium  | R-12           | T076 (статически) | T026       |
| S-5     | Low     | R-2, R-3, R-4  | T036              | T048, T076 |
| S-6     | Low     | R-14, R-17     | T044, T045        | T048, T049 |
| S-7     | Low     | R-22; контракт | T039, T040        | —          |
| S-8     | Low     | R-13, R-20     | T037, T046        | T047, T050 |
| S-9     | Low     | R-8            | T018              | T025       |
| S-10    | Low     | R-17; контракт | T022, T023        | T028       |
| S-11    | Low     | R-15, R-17     | T045, T046        | T049, T050 |
| S-12    | Low     | R-17; контракт | T045              | T049       |
| S-13    | Low     | R-13, R-25     | T041              | T048       |

Находки `/speckit-analyze`:

| Находка | Закрыта                                                                         |
| ------- | ------------------------------------------------------------------------------- |
| D1, D3  | R-22; T031, T043; строка `permissions.md` в «Покрытие требований»               |
| D2      | D-21 — T037 до T047; C19 — T024 в US1 до T025, T026; `plan.md`, шаги 4, 6, 7, 9 |
| G1      | `research.md`, «Ревью безопасности плана»; эта таблица; `plan.md`, шаг 0        |
| U1      | T015, T016                                                                      |
| U2      | Контракт, «Страницы web»; R-17; T045, T049, T051                                |
| I1      | `plan.md`, шаги 2–4; «Поле `isOpen`»                                            |
| C1      | T065                                                                            |
| U3      | T074, T079, T080                                                                |
| I2      | R-20; «Правила выполнения»; T051, T056, T070, T071, T073; `quickstart.md`       |
| A1, A2  | R-4; контракт, «Гостевой просмотр»; T036, T048                                  |
| I3      | Контракт, «Схемы `packages/shared`»                                             |
| I4      | `docs/permissions.md`, раздел 3; R-3; T073                                      |
| T1      | R-16                                                                            |
| A3      | `spec.md`, Assumptions; R-13                                                    |
