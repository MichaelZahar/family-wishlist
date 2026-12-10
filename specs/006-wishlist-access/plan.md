# Implementation Plan: F5 · Доступ к вишлисту

**Branch**: `006-wishlist-access` | **Date**: 2026-12-07 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/006-wishlist-access/spec.md`

**Note**: This template is filled in by the `/speckit-plan` command; its definition describes the execution workflow.

## Summary

Владелец открывает вишлист участникам семьи и по ссылке, отзывает доступ; получатель видит вишлист на странице «Открытые мне», гость — по ссылке без входа (FR-001…FR-048, R-LST-03…05). Названия, магазин и отображаемое имя очищаются от невидимых символов (FR-043…FR-046).

Подход: таблицы `wishlist_share` и `share_link` с `family_id` и составными FK; ≤ 1 активной ссылки — частичный уникальный индекс и блокировка строки вишлиста. 8 роутов: L-11…L-15 владельца, SH-1, SH-2 получателя, G-1 гостя. Ссылка — `/s#<token>`, токен — в заголовке `Authorization` запроса `GET /api/public/wishlist` (ADR-009). `authz` получает субъект «гость», три действия и две области. Новых зависимостей и переменных окружения нет.

| Решение                                                                                                                                                              | Запись                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| SH-2 и G-1 — один ответ «заголовок + страница желаний»; G-1 — один роут                                                                                              | `research.md`, R-1         |
| Субъект `Guest`, действия `wishlistAccess.view`, `wishlistShare.edit`, `shareLink.edit`; области `recipientOf`, `guestWishlist`                                      | R-2                        |
| Новых кодов ошибок нет; действия владельца у получателя и недопустимый получатель — `404`                                                                            | R-3, R-8                   |
| Токен — `Authorization: Bearer`, разбор в обработчике; любой недействительный — один `404`                                                                           | R-4                        |
| G-1: `session: 'skip'`; проверка `Origin` без исключений                                                                                                             | R-5                        |
| Признак входа на `/s` — E-2 `GET /api/me`                                                                                                                            | R-6                        |
| Составные FK на `wishlist` и `profile`; отозванная ссылка хранится                                                                                                   | R-7                        |
| L-14 — отзыв + выпуск под блокировкой строки вишлиста; L-15 идемпотентен                                                                                             | R-9                        |
| `isOpen` в `Wishlist` F4                                                                                                                                             | R-10                       |
| Лимит G-1 — общий обработчик `app.rateLimit(GUEST_LIMIT)`, `limitByIp(60, '1 minute')`, в `preHandler` плагина `/api/public`; без своего `config.rateLimit` и `HEAD` | R-13                       |
| `X-Robots-Tag` на `/api/public/*` и `/s`; `no-store` для `/s`                                                                                                        | R-14                       |
| `stripInvisible` в `packages/shared`, `.overwrite()` в схемах входа; F3 — тот же набор                                                                               | R-16                       |
| Картинки у получателя и гостя — принятый риск ✅ Q-61                                                                                                                | R-18                       |
| Глоссарий PRD: «Получатель» без гостя, строка «Гость»                                                                                                                | R-19                       |
| e2e: 0 × E-1, 1 × E-10; владелец — новый участник общей семьи                                                                                                        | R-20                       |
| Правки по ревью безопасности плана (S-1…S-13) и `/speckit-analyze`; лимит L-14 — 30 / час на пользователя (✅ S-8)                                                   | «Ревью безопасности плана» |

## Technical Context

**Language/Version**: TypeScript 6.0 (ESM), Node.js 26

**Primary Dependencies**: без новых. Fastify 5 + `fastify-type-provider-zod` 7, zod 4.6.7, `@fastify/rate-limit` 11.2.2, `drizzle-orm` 0.45.4 + drizzle-kit; React 19, React Router, TanStack Query 5, i18next; e2e — Playwright + `@axe-core/playwright`. Поведение `@fastify/rate-limit` (хранилище на роут) и zod (порядок `overwrite`, проверки при сериализации) сверено по исходникам установленных версий

**Storage**: PostgreSQL 17; новые таблицы `wishlist_share`, `share_link`; `UNIQUE (id, family_id)` на `profile`; две миграции — `UNIQUE` на `profile` и таблицы, номера — после rebase на `main` с F7 (`data-model.md`; `research.md`, R-21)

**Testing**: Vitest — `shared` (схемы F5, `stripInvisible`), `api` (`app.inject()`, `expectIsolated`, одновременные L-14, журнал и Sentry с токеном, лимит), `web` (Testing Library + jsdom, очистка Sentry web); e2e — Playwright, `e2e/access.spec.ts`; производительность — `RUN_PERF=1`

**Target Platform**: Linux-сервер (Railway, один сервис, ADR-002); браузеры N-UX-03 — фрагмент адреса, `fetch` с `credentials: 'omit'`, `referrerpolicy`, `loading="lazy"`

**Project Type**: web-application — монорепо `apps/api`, `apps/web`, `packages/shared`

**Performance Goals**: p95 ≤ 300 мс чтение (SH-1, SH-2, G-1, L-1, L-11), ≤ 500 мс запись (L-12…L-15) при 3 000 вишлистах, 15 000 доступах, 9 000 ссылках и 50 одновременных запросах (SC-012, N-PERF-01; `research.md`, R-23); страница ≤ 50 (N-PERF-04)

**Constraints**: `family_id` в каждой таблице и запросе (C5); права только в `authz` (C12), до поиска и проверки параметров пути (C19); полей брони нет (C13); токен вне адресов, журнала и Sentry (FR-030, C14); лимит 60 / мин на IP для G-1 и 30 / час на пользователя для L-14 (N-SEC-07; R-13); `Origin` на L-12…L-15 (N-SEC-13); ≤ 1 активной ссылки при одновременных запросах (D-21); от 360 px (N-UX-01); `ru` и `en` (C15); expand-миграция (N-BAK-03)

**Scale/Scope**: ≤ 300 профилей × 50 вишлистов; 8 новых роутов, 4 изменённых ответа F4 (`isOpen`), 3 изменённые схемы входа на 5 полей (FR-043); 2 таблицы, 1 ограничение `profile`; 3 новые страницы, блок «Доступ»; 3 действия `authz`, 1 субъект; 0 кодов ошибок; 1 новый ADR (ADR-009)

Неизвестных в Technical Context нет: стек — ADR-001, `CLAUDE.md`. Вопросы, переданные спекой на plan, закрыты в `research.md` (раздел «Вопросы спеки к plan»).

## Constitution Check

_GATE: Must pass before Phase 0 research. Re-check after Phase 1 design._

**До Phase 0**:

| Принцип или правило                         | Статус                   | Как выполняется                                                                                                                                                               |
| ------------------------------------------- | ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I. Спека раньше кода                        | ✅                       | Спека из утверждённого брифа, Clarifications 2026-12-07; код — после tasks                                                                                                    |
| I. Противоречия PRD, ADR, NFR               | ⚠️ Закрывается в Phase 0 | Глоссарий PRD включает гостя в «Получатель» — расхождение с `permissions.md` (R-19); ADR-005 задаёт `/s/<token>`, спека — `/s#<token>` (✅ Q-55): нужен уточняющий ADR (бриф) |
| II. Трассируемость                          | ✅                       | FR спеки ссылаются на R-, D-, N-, ADR-, ✅ Q-                                                                                                                                 |
| III. Тесты раньше реализации                | ✅                       | Порядок задач: тест по AC, ячейке матрицы и инварианту → реализация                                                                                                           |
| III, P-1. Контрактный тест новой библиотеки | ✅ Не применяется        | Новых библиотек не ожидается (бриф)                                                                                                                                           |
| IV. Контракт первым                         | ✅                       | Контракт фиксируется в Phase 1                                                                                                                                                |
| V. Права только в `authz`                   | ✅                       | Субъект «гость» и действия доступа — в `authz` (ADR-005)                                                                                                                      |
| V. Фильтр по `family_id`                    | ✅                       | WishlistShare и ShareLink с `family_id` (`domain-model.md`, C5)                                                                                                               |
| V. Брони — на уровне сериализации           | ✅                       | Броней в F5 нет; DTO без полей брони                                                                                                                                          |
| V. Секреты, токены вне логов                | ✅                       | Требование FR-030; механизм — Phase 0                                                                                                                                         |
| VI. Простота                                | ✅                       | Решения — под масштаб `docs/nfr.md`, раздел 1                                                                                                                                 |
| VI. Архитектурное изменение — через ADR     | ⚠️ Закрывается в Phase 0 | Уточнение ADR-005 — новый ADR (C2; бриф, «Следующим этапом»)                                                                                                                  |
| VII. Границы модулей                        | ✅                       | Зоны — по агентам                                                                                                                                                             |
| VIII. Интерфейс                             | ✅                       | i18n, 360 px                                                                                                                                                                  |
| IX. Документация                            | ✅                       | По `docs/style-guide.md`                                                                                                                                                      |

Нарушений нет; две позиции ⚠️ — работа Phase 0, а не нарушение.

**После Phase 1**:

| Принцип или правило                         | Статус            | Как выполняется                                                                                                                                                                                                                            |
| ------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| I. Спека раньше кода                        | ✅                | Спека не меняется: решения plan укладываются в FR, Clarifications и Assumptions. Толкование FR-031 «локаль браузера» для дат и цен гостя — R-17                                                                                            |
| I. Противоречия PRD, ADR, NFR               | ✅                | Глоссарий PRD приведён к `permissions.md` (R-19; правила PRD не меняются). ADR-009 уточняет ADR-005: ✅ принят 2026-12-07                                                                                                                  |
| II. Трассируемость                          | ✅                | L-11…L-15, SH-1, SH-2, G-1 ссылаются на FR; R-1…R-25 — на FR, D-, N-, ADR-, ✅ Q-                                                                                                                                                          |
| III. Тесты раньше реализации                | ✅                | Ячейки «Получатель», «Гость», «admin», «Член семьи»; D-07, D-21, D-22; FR-024, FR-029 — тесты по `research.md`, R-22                                                                                                                       |
| III, P-1. Контрактный тест новой библиотеки | ✅ Не применяется | Новых библиотек нет (`research.md`, «Новые зависимости»). Поведение `@fastify/rate-limit` и zod, на которое опирается план, закрепляют тесты R-13 и R-16                                                                                   |
| IV. Контракт первым                         | ✅                | `contracts/api.md` фиксируется здесь; `packages/shared` вносит `architect` первой задачей implement                                                                                                                                        |
| V. Права только в `authz`                   | ✅                | `assertCan` + области `ownProfile`, `recipientOf`, `guestWishlist` из `authz`; обработчик фильтр доступа не собирает (R-2). C19 для G-1 — R-3                                                                                              |
| V. Фильтр по `family_id`                    | ✅                | Обе таблицы с `family_id`; составные FK на `wishlist` и `profile` (R-7, I-1)                                                                                                                                                               |
| V. Брони — на уровне сериализации           | ✅                | Схемы F5 без полей брони (R-12, I-8). Тест N-PRV-01 с бронью — F6                                                                                                                                                                          |
| V. Собственная криптография                 | ✅                | Токен — `crypto.randomBytes` и SHA-256 стандартной библиотеки, механизм ADR-007 (R-4)                                                                                                                                                      |
| V. Секреты, токены вне логов                | ✅                | Токен вне адресов; `redact` `authorization`; Sentry API без заголовков, Sentry web без фрагмента; тесты на каждый канал (R-15)                                                                                                             |
| V, P-2. Логгер сторонней библиотеки         | ✅ Не применяется | Новых библиотек нет                                                                                                                                                                                                                        |
| VI. Простота                                | ✅                | 2 таблицы, 0 зависимостей, 0 кодов ошибок; существующие механизмы: `session: 'skip'`, `limitByIp`, `registerNoStore`, курсоры F2 и F4, `generateToken`. Составной FK на `profile` — второй рубеж D-07 по образцу S-1 F4                    |
| VI. Архитектурное изменение — через ADR     | ✅                | ADR-009 принят (`docs/adr.md`); модель данных повторяет `docs/domain-model.md` — без нового ADR                                                                                                                                            |
| VII. Границы модулей                        | ✅                | Контракт, PRD, ADR — `architect`; API, миграция — `backend-dev`; web — `frontend-dev`; тесты `apps/**` и e2e — `test-engineer`                                                                                                             |
| VIII. Интерфейс                             | ✅                | Ключи `nav.shared`, `wishlists.access.*`, `shared.*`, `guest.*` в `ru` и `en`; 360 px и геометрия строки (P-18)                                                                                                                            |
| IX. Документация                            | ✅                | Артефакты по `docs/style-guide.md`                                                                                                                                                                                                         |
| Гейт 3, P-3. `security-reviewer`            | ✅                | ✅ Ревью плана `security-reviewer` (2026-12-07): S-1…S-13, critical и high нет; правки — `research.md`, «Ревью безопасности плана». Запланированы: после User Story 1 (`authz`, L-11…L-13, SH-1, SH-2), после User Story 3 (G-1), перед PR |
| DoD, P-4. Переменные окружения              | ✅ Не применяется | Новых переменных нет                                                                                                                                                                                                                       |
| DoD, P-5. Принятый риск                     | ✅                | `research.md`, R-18 (картинки, ✅ Q-61) и R-25 записаны с условиями пересмотра; ✅ приняты человеком 2026-12-07; называются в описании PR. Находка S-8 закрыта лимитом L-14, не риском: ✅ решение человека 2026-12-07                     |
| DoD. Миграции обратно совместимы            | ✅                | Только добавление таблиц и ограничения `UNIQUE` (`data-model.md`, «Миграция»)                                                                                                                                                              |

**Повторная проверка после Phase 1** (2026-12-07): нарушений конституции нет. Решения человека 2026-12-07: ADR-009 принят, риски R-18 и R-25 приняты.

**Повторная проверка после ревью плана и `/speckit-analyze`** (2026-12-07): нарушений конституции нет. Правки S-1…S-13 и находок analyze не меняют стек, ADR и спеку, кроме одной строки Assumptions (A3). Новых зависимостей, переменных окружения и кодов ошибок нет. S-8 закрыта решением человека 2026-12-07: лимит L-14 и строка `docs/nfr.md` (R-13).

## Вопросы спеки к plan

| #   | Вопрос (спека, Assumptions; задание plan)                              | Решение                              |
| --- | ---------------------------------------------------------------------- | ------------------------------------ |
| 1   | ADR, уточняющий ADR-005: `/s#<token>`, токен вне пути, событие у гостя | ADR-009, принят (`docs/adr.md`)      |
| 2   | Гостевой API, хук сессии, `Origin`, CSRF, CORS, N-SEC-13               | R-5                                  |
| 3   | Признак входа на `/s` без токена в запросах приложения                 | R-6                                  |
| 4   | Субъект «гость», тесты «Получатель» и «Гость», C19, изоляция           | R-2, R-3, R-22; контракт, «Изоляция» |
| 5   | Коды ответов и схемы контракта                                         | R-3; `contracts/api.md`              |
| 6   | Модель данных, D-21, D-22, курсоры                                     | R-7, R-11; `data-model.md`           |
| 7   | Лимит 60 / мин, одинаковый ответ                                       | R-13, R-4                            |
| 8   | Общая функция невидимых символов, разбор F3                            | R-16                                 |
| 9   | Токен в журналах и Sentry; заголовки                                   | R-14, R-15                           |
| 10  | Принятый риск картинок (✅ Q-61)                                       | R-18                                 |
| 11  | Термин «получатель» в глоссарии PRD                                    | R-19; `docs/prd.md`, раздел 3        |
| 12  | Бюджет E-1, E-10; семьи e2e; номер миграции                            | R-20, R-21                           |

## Project Structure

### Documentation (this feature)

```text
specs/006-wishlist-access/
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
├── index.ts                     # + реэкспорт text/invisible, wishlists/access, wishlists/shared
├── text/
│   ├── invisible.ts             # INVISIBLE_CHARS, stripInvisible (R-16)
│   └── invisible.test.ts        # каждый символ FR-043; U+200C, U+200D, U+00AD, эмодзи сохраняются
├── auth/schemas.ts              # displayNameSchema + overwrite; displayNameValueSchema в meSchema, memberSchema
├── wishes/schemas.ts            # wishTitleSchema, store в wishInputSchema + overwrite
└── wishlists/
    ├── schemas.ts               # wishlistSchema + isOpen
    ├── access.ts                # L-11…L-15: shareWishlistInputSchema, wishlistAccessSchema, shareLinkCreatedSchema
    ├── shared.ts                # SH-1, SH-2, G-1: sharedWishlistPageSchema, sharedWishlistsResponseSchema, …
    └── *.test.ts                # границы profileIds, состав DTO без лишних полей, AC-18 в схемах

apps/api/
├── drizzle/<NNNN>_*.sql         # wishlist_share, share_link, UNIQUE (id, family_id) на profile (R-21)
└── src/
    ├── app.ts                   # + wishlistAccessRoutes, sharedWishlistRoutes, publicRoutes
    ├── authz/policy.ts          # + Guest, Subject, isGuest; 3 действия; 'guest' в wishlist.view; recipientOf, guestWishlist (R-2)
    ├── db/schema/
    │   ├── wishlist-access.ts   # таблицы wishlist_share, share_link
    │   ├── profile.ts           # + profile_id_family_uidx
    │   └── index.ts             # + export
    ├── plugins/static.ts        # setHeaders: /s — без keepCacheControl (no-store), X-Robots-Tag (R-14)
    ├── modules/wishlists/
    │   └── repository.ts        # + isOpen в L-1…L-4 (R-10)
    ├── modules/wishlist-access/
    │   ├── routes.ts            # L-11…L-15
    │   └── repository.ts        # открытие (R-8), ссылка под блокировкой (R-9); generateToken, hashToken из invitations/token.ts
    ├── modules/shared-wishlists/
    │   ├── routes.ts            # SH-1, SH-2
    │   ├── repository.ts        # область recipientOf; курсор SH-1 — modules/wishes/cursor.ts
    │   └── page.ts              # SharedWishlistPage: заголовок + страница желаний; общий для SH-2 и G-1 (R-12)
    ├── modules/public/
    │   ├── routes.ts            # G-1: session skip, preHandler app.rateLimit(GUEST_LIMIT) — limitByIp(60), без config.rateLimit; exposeHeadRoute: false, onSend X-Robots-Tag
    │   └── guest.ts             # Authorization → Guest | null (R-4)
    ├── modules/link-parse/sanitize.ts   # шаг 3: stripInvisible вместо \p{Cf} (R-16, FR-046)
    ├── test/
    │   ├── factories.ts         # + shareWishlist, createShareLink (токен и хеш)
    │   └── isolation.ts         # + 6 записей (contracts/api.md, «Изоляция»)
    ├── logging.test.ts          # + токен G-1 вне журнала (R-15)
    ├── static.test.ts           # + заголовки /s
    ├── observability/scrub.test.ts      # + Authorization с токеном
    └── performance.test.ts      # + замер F5 (R-23)

apps/web/src/
├── App.tsx                      # + /shared, /shared/:wishlistId (SessionLayout), /s (без обёрток)
├── api/
│   ├── query-keys.ts            # + ключи R-17
│   ├── wishlist-access.ts       # L-11…L-15
│   ├── shared.ts                # SH-1, SH-2
│   └── public.ts                # G-1: fetch с Authorization, credentials: 'omit'
├── components/
│   ├── WishlistAccess.tsx       # блок «Доступ»: получатели, выбор, ссылка, ConfirmDialog, SecretLinkPanel
│   ├── SharedWishRow.tsx        # строка желания получателя и гостя (FR-011)
│   ├── SharedWishlistView.tsx   # заголовок, событие, желания, «Показать ещё»: /shared/:id и /s
│   ├── Price.tsx                # + необязательный проп locale (R-17)
│   └── EventDate.tsx            # + необязательный проп locale (R-17)
├── pages/
│   ├── Layout.tsx               # + nav.shared
│   ├── WishlistsPage.tsx        # + пометка «Открыт»
│   ├── WishlistPage.tsx         # + WishlistAccess
│   ├── SharedListPage.tsx       # /shared
│   ├── SharedWishlistPage.tsx   # /shared/:wishlistId
│   └── GuestWishlistPage.tsx    # /s
├── observability/scrub.test.ts  # + /s#<token> в URL, тексте, breadcrumbs
└── i18n/locales/                # ru.json, en.json: ключи контракта

e2e/
├── access.spec.ts               # US1…US6 по R-20; «Расход лимитов» в комментарии
├── shared-family.setup.ts       # + участник accessOwner (1 × E-10)
├── support/shared-family.ts     # + SHARED_ACCESS_OWNER_STATE
├── a11y.spec.ts                 # + страницы F5 (R-24)
└── mobile.spec.ts               # + страницы F5 при 360 px, геометрия строки (P-18)
```

Тесты лежат рядом с кодом: `*.test.ts`, `*.test.tsx`.

**Structure Decision**: существующее монорепо из ADR-001. Новые каталоги — `packages/shared/src/text`, `apps/api/src/modules/wishlist-access`, `apps/api/src/modules/shared-wishlists`, `apps/api/src/modules/public`. Модуль `public` импортирует `page.ts` из `shared-wishlists` — импорт в одну сторону, как F4 R-24. Переиспользуются без изменений: `registerOriginCheck`, `registerSession` с `session: 'skip'`, `limitByIp`, `registerNoStore`, `requireActor`, `isUuid`, курсоры F2 и F4, `generateToken`/`hashToken`, `expectIsolated`, `SecretLinkPanel`, `ConfirmDialog`, `WishImage`, `WishUrl`. Меняются: `wishlistSchema` (`isOpen`), схемы входа FR-043, `meSchema`, `memberSchema`, `setHeaders` статики, шаг 3 `toPlainText` F3, `Price`, `EventDate` (проп `locale`).

## Порядок реализации

| Шаг | Содержание                                                                                                                                                                                                                     | Зависит от |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| 0   | ✅ Решения человека: ADR-009, риски R-18 и R-25; ✅ ревью плана `security-reviewer` (2026-12-07); ✅ `/speckit-analyze`; ✅ решение S-8 (2026-12-07)                                                                           | —          |
| 1   | Rebase на `main` (F7, если смержена): номера миграций и правки `policy.ts`, `permissions.md` (P-17)                                                                                                                            | 0          |
| 2   | Контракт в `packages/shared`: схемы F5, `isOpen` в `wishlistSchema`, `stripInvisible` и схемы входа FR-043, `displayNameValueSchema`, с тестами                                                                                | 1          |
| 3   | Таблицы и миграция; `authz` — субъект «гость», действия, области с тестами матрицы; фабрики; `isOpen` в ответах L-1…L-4                                                                                                        | 2          |
| 4   | User Story 1: L-11, L-12, L-13, SH-1, SH-2 с `expectIsolated`, записями `ISOLATION_COVERED_ROUTES` и C19 (`forbidden.test.ts`) до реализации; блок «Доступ» (получатели), «Открытые мне», открытый вишлист, навигация; e2e US1 | 3          |
| 5   | `security-reviewer` по US1 (гейт 3, P-3)                                                                                                                                                                                       | 4          |
| 6   | User Story 2: столбцы «Получатель» (с «Пул желаний» и «События»), «admin», «Член семьи», изоляция семей, `401` и вход в web; e2e US2                                                                                           | 4          |
| 7   | User Story 3: L-14, L-15 (D-21 при одновременных L-14, S-2, S-3 — тесты до реализации), G-1 (токен, `session: 'skip'`, лимит, заголовки, журнал и Sentry), `/s`, блок ссылки; столбец «Гость»; e2e US3                         | 5          |
| 8   | `security-reviewer` по US3: публичный API (гейт 3)                                                                                                                                                                             | 7          |
| 9   | User Story 4: отзыв доступа и ссылки, «Новая ссылка» со следующего запроса; e2e US4                                                                                                                                            | 7          |
| 10  | User Story 5: актуальность, каскады D-22 при L-5 и удалении профиля; e2e US5                                                                                                                                                   | 7          |
| 11  | User Story 6: FR-043…FR-046 — схемы входа, разбор F3; e2e US6                                                                                                                                                                  | 2          |
| 12  | User Story 7: страницы SH-1, SH-2, G-1 > 50; «Показать ещё» в web                                                                                                                                                              | 4, 7       |
| 13  | Polish: a11y, 360 px, производительность, `CLAUDE.md`; ручной проход `quickstart.md` владельцем (P-14); финальное ревью `security-reviewer`, затем `reviewer`; `/verify-spec`; `docs/process-log.md`; PR                       | 9–12       |

- Исполнители — субагенты `.claude/agents` по зонам конституции VII.
- Шаги 9, 10, 12 — волной «тесты → реализация → e2e», один агент на зону (P-7).
- Шаг 11 зависит только от шага 2: он меняет схемы входа и разбор F3, а не `authz` и роуты доступа.
- Тесты API в одном worktree запускает один агент (`CLAUDE.md`, «Тесты»).
- Роут с параметром пути, запись в `ISOLATION_COVERED_ROUTES` и вызов `expectIsolated` — в одной задаче.
- F7 параллельна: правки `policy.ts`, `permissions.md`, `profile` и миграций — конфликт при rebase; шаг 1 и P-17.

## Риски

| Риск                                                              | Митигация                                                                                                                                       |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Получатель или гость получает данные сверх вишлиста               | Отдельные DTO без полей владельца; сериализатор отбрасывает поля вне схемы; тесты состава ответа (R-12, I-8)                                    |
| Ответ различает отозванный, несуществующий и повреждённый токен   | Разбор заголовка в обработчике, не в схеме; один `404`; побайтное сравнение ответов в тесте (R-4, R-22)                                         |
| Лимит гостя обходится вторым роутом или `HEAD`                    | Один роут G-1, `exposeHeadRoute: false`; правило для F6 — R-13                                                                                  |
| Гостевой запрос читает или продлевает сессию                      | `session: 'skip'`; тест на все роуты `/api/public/*` (R-5)                                                                                      |
| Токен в журнале, Sentry, кэше web                                 | Токен вне адреса; тесты на каждый канал (R-15)                                                                                                  |
| Две активные ссылки при одновременных «Новая ссылка»              | Блокировка строки вишлиста в L-14 и L-15; `revoked_at` по `statement_timestamp()`; частичный уникальный индекс; тесты гонок до реализации (R-9) |
| Строка до F5 из невидимых символов ломает ответ                   | `.overwrite()` только в схемах входа; `displayNameValueSchema` в ответах; тест сериализации (R-16)                                              |
| Сценарии e2e F5 меняют данные, которые проверяют сценарии F2 и F4 | Владелец — новый участник `accessOwner`; поиск `first()` по коду (R-20)                                                                         |
| Конфликт миграций и `policy.ts` с F7                              | Rebase и `pnpm db:generate` на свежем `main` (R-21, P-17)                                                                                       |
| ✅ Принятые риски R-18, R-25                                      | Условия пересмотра — `research.md`                                                                                                              |

## Решения человека

Решения 2026-12-07:

- ✅ ADR-009 (`docs/adr.md`) принят.
- ✅ Риски `research.md`, R-18 и R-25, приняты все.
- ✅ Правка глоссария PRD (R-19) остаётся.
- ✅ Даты и цены `/s` — по локали браузера, FR-031 без правки (R-17).
- ✅ Находка U2 / S-12 (1): `/s` с фрагментом не в формате токена — «ссылка недействительна» без запроса G-1, как `InvitePage` (R-17).

- ✅ Находка S-8 → А (2026-12-07): L-14 — `limitByUser(30, '1 hour')`, строка `docs/nfr.md` «Выпуск ссылки на вишлист — 30 / час на пользователя» (`research.md`, R-13).

- ✅ Порядок отказов L-14 (2026-12-07): как у W-6 F3 — `403 ORIGIN_NOT_ALLOWED` → `400` → `429` → `401` → `403 FORBIDDEN` → `404` (`research.md`, R-3, R-13).

Открытых решений нет.

## Complexity Tracking

Нарушений конституции нет; раздел не заполняется.
