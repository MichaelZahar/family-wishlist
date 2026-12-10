# API Contract: F5 · Доступ к вишлисту

Контракт фиксируется на шаге plan (конституция IV). Реализация — zod-схемы в `packages/shared/src/wishlists/`, `packages/shared/src/text/` и правки `auth/schemas.ts`, `wishes/schemas.ts`; вносит `architect`.
Базовый путь — `/api`. Тела — JSON. Сессия — cookie Better Auth; гостевой просмотр — токен ссылки в заголовке (ADR-009).

## Общие правила

Действуют «Общие правила» F1 (`specs/001-auth-family/contracts/api.md`), F2 (`specs/002-wish-pool/contracts/api.md`) и F4 (`specs/003-wishlists/contracts/api.md`). Ниже — только дополнения F5.

- Новых кодов ошибок нет: `ERROR_CODES` — 15 (`research.md`, R-3).
- L-11…L-15, SH-1, SH-2 — с сессией. G-1 — без сессии: `config.session = 'skip'`, cookie не читается, `Set-Cookie` нет (FR-025; R-5).
- Действие проверяет `assertCan`; поиск ограничен областью из `authz`: `ownProfile` (L-11…L-15), `recipientOf` (SH-1, SH-2), `guestWishlist` (G-1) (R-2).
- `404 NOT_FOUND` — один ответ для несуществующего, удалённого, неоткрытого, чужого в семье и чужой семьи вишлиста, недопустимого получателя и параметра пути не в формате UUID (FR-038, FR-039). Тело — только конверт.
- Действия владельца, отправленные получателем, — `404`: роуты владельца ищут в `ownProfile` (AC-8, FR-014).
- Порядок отказов — `research.md`, R-3.
- `403 FORBIDDEN` — отказ `assertCan`. В F5 действия разрешены всем ролям и гостю по таблице R-2: ответ проверяется тестом с подменой `assertCan` (C19).
- `familyId`, `ownerProfileId`, `wishlistId`, `createdAt` и прочие поля вне схемы в теле игнорируются.
- Ответы не содержат данных о бронях (FR-040, N-PRV-01; R-12).
- Изменяющие роуты L-12…L-15 закрыты проверкой `Origin` F1 (FR-041, N-SEC-13).

## Гостевой просмотр

- Ссылка — `${APP_URL}/s#<token>`; токен — 43 символа base64url (ADR-009; R-4).
- Токен передаётся только заголовком `Authorization: Bearer <token>` запроса G-1. В пути, query и теле токена нет (FR-018).
- Заголовок разбирает обработчик, не схема роута. Схема `Bearer` — без учёта регистра (RFC 9110, 11.1), между схемой и токеном — один пробел (`research.md`, R-4). Нет заголовка, другая схема, токен не 43 символа `[A-Za-z0-9_-]`, токен не найден или отозван — `404 NOT_FOUND`, ответ одинаков побайтно (FR-024, SC-005).
- При побайтном сравнении ответов исключаются `Date`, `X-RateLimit-Remaining`, `X-RateLimit-Reset` и значение `Retry-After`: они зависят от времени и порядка запросов в счётчике лимита, а не от токена (`research.md`, R-22).
- Лимит G-1 — 60 запросов в минуту на адрес клиента, до проверки токена: `429 RATE_LIMITED` с `Retry-After` одинаков для действительной и недействительной ссылки (FR-029; R-13).
- Заголовки каждого ответа G-1, включая ошибки: `Referrer-Policy: no-referrer`, `Cache-Control: no-store`, `X-Robots-Tag: noindex` (FR-028; R-14).
- Страница `/s` в проде (`index.html` из SPA-fallback): те же три заголовка (R-14).
- Ответ не содержит идентификатора вишлиста (FR-026).

## Типы

| Тип                       | Поля и правила                                                                                        |
| ------------------------- | ----------------------------------------------------------------------------------------------------- |
| `Wishlist` (F4)           | + `isOpen: boolean` — есть получатель или активная ссылка (FR-007; R-10)                              |
| `ShareWishlistInput`      | `{ profileIds: uuid[] }` — 1…50 элементов; повтор — один профиль                                      |
| `WishlistRecipient`       | `{ profileId: uuid, displayName: string }`                                                            |
| `WishlistAccess`          | `{ recipients: WishlistRecipient[], link: { active: boolean } }`                                      |
| `ShareLinkCreated`        | `{ url: string }` — `${APP_URL}/s#<token>`                                                            |
| `SharedEvent`             | `{ title, date: "YYYY-MM-DD", yearly: boolean }`                                                      |
| `SharedWish`              | `{ id, title, description, url, price, currency, imageUrl, store }` — поля и правила `Wish` F2, F3    |
| `SharedWishlistHeader`    | `{ title, ownerDisplayName, event: SharedEvent \| null }`                                             |
| `SharedWishlistPage`      | `{ wishlist: SharedWishlistHeader, wishes: SharedWish[], nextCursor: string \| null }` — ≤ 50 желаний |
| `SharedWishlistSummary`   | `{ id, title, ownerDisplayName, event: SharedEvent \| null }`                                         |
| `SharedWishlistsResponse` | `{ wishlists: SharedWishlistSummary[], nextCursor: string \| null }` — ≤ 50                           |

- `WishlistAccess.recipients` — порядок открытия: `created_at`, при равенстве `profileId`. Отображаемое имя — текущее (FR-002).
- `SharedWish`: полей `parseStatus`, `createdAt`, данных о бронях нет. `SharedEvent`: полей `id`, `type`, `createdAt` нет (✅ Q-59, R-12).
- `SharedWishlistHeader`: полей `id`, `isOpen`, получателей и ссылки нет (FR-013, FR-026, ✅ Q-64).
- `SharedWishlistsResponse` — `created_at` доступа по убыванию, при равенстве `wishlistId` по убыванию (✅ Q-58); `nextCursor` ≤ 128 символов (R-11).
- `SharedWishlistPage.wishes` — порядок `position` вишлиста; удалённые желания не показываются (D-09); `nextCursor` ≤ 32 символов, курсор L-6 F4 (R-11).

## Роуты

| #    | Метод и путь                                      | `assertCan`           | Тело или query       | Успех                         | Ошибки                            | Требования                    |
| ---- | ------------------------------------------------- | --------------------- | -------------------- | ----------------------------- | --------------------------------- | ----------------------------- |
| L-11 | `GET /wishlists/:wishlistId/access`               | `wishlistAccess.view` | —                    | `200 WishlistAccess`          | `400`, `401`, `403`, `404`        | FR-002, FR-017, FR-037        |
| L-12 | `POST /wishlists/:wishlistId/shares`              | `wishlistShare.edit`  | `ShareWishlistInput` | `204`                         | `400`, `401`, `403`, `404`        | FR-001, FR-003…FR-005, FR-037 |
| L-13 | `DELETE /wishlists/:wishlistId/shares/:profileId` | `wishlistShare.edit`  | —                    | `204`                         | `400`, `401`, `403`, `404`        | FR-006, FR-035, FR-037        |
| L-14 | `POST /wishlists/:wishlistId/link`                | `shareLink.edit`      | —                    | `201 ShareLinkCreated`        | `400`, `401`, `403`, `404`, `429` | FR-016…FR-020, FR-037         |
| L-15 | `DELETE /wishlists/:wishlistId/link`              | `shareLink.edit`      | —                    | `204`                         | `400`, `401`, `403`, `404`        | FR-021, FR-035, FR-037        |
| SH-1 | `GET /shared-wishlists`                           | `wishlist.view`       | query `{ cursor? }`  | `200 SharedWishlistsResponse` | `400`, `401`, `403`               | FR-008, FR-009, FR-036        |
| SH-2 | `GET /shared-wishlists/:wishlistId`               | `wishlist.view`       | query `{ cursor? }`  | `200 SharedWishlistPage`      | `400`, `401`, `403`, `404`        | FR-010…FR-015, FR-032, FR-036 |
| G-1  | `GET /public/wishlist`                            | `wishlist.view`       | query `{ cursor? }`  | `200 SharedWishlistPage`      | `400`, `403`, `404`, `429`        | FR-018, FR-023…FR-029, FR-036 |

Изменения роутов F4: L-1…L-4 отдают `Wishlist` с `isOpen` (FR-007). L-5 удаляет доступы и ссылки вишлиста каскадом (FR-033).

Уточнения:

- L-11: только владелец; получатель, член семьи, admin без владения — `404` (✅ Q-64).
- L-12: каждый `profileId` ДОЛЖЕН быть взрослым профилем семьи актора, не владельцем; иначе `404`, ни один доступ не создан (FR-005, AC-9; R-8). Уже открытым профилям доступ не меняется (FR-004).
- L-13: профиль не получатель этого вишлиста, профиль другой семьи или не-UUID — `404`. Подтверждения нет (Clarifications).
- L-14: лимит — 30 запросов в час на пользователя (`docs/nfr.md`, раздел 2; `research.md`, R-13); 31-й — `429 RATE_LIMITED` с `Retry-After`, ссылка не выпускается и не отзывается. Порядок — как у W-6 F3: `403 ORIGIN_NOT_ALLOWED` → `400` → `429` → `401` → `403 FORBIDDEN` → `404`; без сессии ключ лимита — адрес клиента.
- L-14: активная ссылка отзывается, выпускается новая; ответ показывается один раз и не повторяется (FR-017, FR-020). Одновременные L-14 — одна активная ссылка, последней транзакции (D-21; R-9).
- L-15: активной ссылки нет — `204`, состояние не меняется (Edge Cases).
- SH-1: вишлисты, открытые профилю актора в его активной семье. Пусто — `{ wishlists: [], nextCursor: null }` (FR-009).
- SH-2: вишлист, открытый профилю актора; владелец своего вишлиста здесь получает `404` — его вишлист на L-3.
- G-1: вишлист активной ссылки из заголовка. Путь и query идентификатора вишлиста не принимают (FR-039; AC-16).
- SH-1, SH-2, G-1: курсор не декодируется — `400`, `fields: [{ "path": "cursor", "code": "invalid_format" }]`; длиннее предела — `too_big`. Курсор проверяет схема query.
- Идентификаторы: в пути — не-UUID даёт `404` (C19); в теле (`profileIds`) — не-UUID даёт `400 VALIDATION_ERROR` схемы, недопустимый — `404`.
- Роуты с параметром пути: `400` — параметр длиннее 100 символов (F1) или невалидное тело и query.
- `HEAD` для `GET`-роутов L-11, SH-1, SH-2 создаёт Fastify; поведение — как у `GET` без тела. У G-1 `HEAD` нет (`exposeHeadRoute: false`): `HEAD /api/public/wishlist` — `404` (R-13).

Примеры ошибок валидации:

| Запрос                                  | Ответ                                                           |
| --------------------------------------- | --------------------------------------------------------------- |
| L-12 `{ "profileIds": [] }`             | `400`, `[{ "path": "profileIds", "code": "too_small" }]`        |
| L-12 `{ "profileIds": ["not-a-uuid"] }` | `400`, `[{ "path": "profileIds.0", "code": "invalid_format" }]` |
| L-12 51 элемент                         | `400`, `[{ "path": "profileIds", "code": "too_big" }]`          |
| SH-1 `?cursor=%%%`                      | `400`, `[{ "path": "cursor", "code": "invalid_format" }]`       |
| W-2 `{ "title": "​‮" }` (FR-045)        | `400`, `[{ "path": "title", "code": "too_small" }]`             |
| E-3 `{ "displayName": "﻿ " }` (FR-045)  | `400`, `[{ "path": "displayName", "code": "too_small" }]`       |

## Невидимые символы

Правило FR-043…FR-046 действует в схемах входа (`research.md`, R-16):

| Поле                       | Роуты                             | До F5                                 | С F5                                                                  |
| -------------------------- | --------------------------------- | ------------------------------------- | --------------------------------------------------------------------- |
| `title` желания            | W-2, W-4                          | Обрезка, 1…200, без управляющих ASCII | Удаление символов FR-043 → обрезка → 1…200, без управляющих ASCII     |
| `store` желания            | W-2, W-4                          | Обрезка, ≤ 100, пусто → `null`        | Удаление → обрезка → ≤ 100, пусто → `null`                            |
| `title` вишлиста           | L-2, L-4                          | Как `title` желания                   | Как `title` желания                                                   |
| `title` события            | EV-2, EV-4; `newEvent` в L-2, L-4 | Как `title` желания                   | Как `title` желания                                                   |
| `displayName`              | E-1, E-3, E-10                    | Обрезка, 1…80                         | Удаление → обрезка → 1…80                                             |
| Название и магазин разбора | W-6                               | Удаление класса `\p{Cf}` (F3 R-15)    | Удаление символов FR-043; U+200C, U+200D, U+00AD сохраняются (FR-046) |

- Символы FR-043: U+061C, U+200B, U+200E, U+200F, U+202A…U+202E, U+2060…U+2064, U+2066…U+2069, U+FEFF, U+E0000…U+E007F.
- W-6 — не схема входа: название и магазин разбора очищает API (`sanitize.ts`, T062); см. «Схемы `packages/shared`».
- `description` желания и название семьи — без изменений (✅ Q-63).
- Ответы отдают сохранённое значение как есть: строки до F5 не меняются (✅ Q-63).

## Изоляция

Записи `ISOLATION_COVERED_ROUTES` (`apps/api/src/test/isolation.ts`) — роуты с параметром пути и файлы с вызовом `expectIsolated`:

| Роут                                                  | Файл теста                                    |
| ----------------------------------------------------- | --------------------------------------------- |
| `GET /api/wishlists/:wishlistId/access`               | `modules/wishlist-access/access.test.ts`      |
| `POST /api/wishlists/:wishlistId/shares`              | `modules/wishlist-access/share.test.ts`       |
| `DELETE /api/wishlists/:wishlistId/shares/:profileId` | `modules/wishlist-access/unshare.test.ts`     |
| `POST /api/wishlists/:wishlistId/link`                | `modules/wishlist-access/link-issue.test.ts`  |
| `DELETE /api/wishlists/:wishlistId/link`              | `modules/wishlist-access/link-revoke.test.ts` |
| `GET /api/shared-wishlists/:wishlistId`               | `modules/shared-wishlists/get.test.ts`        |

- Запись и вызов `expectIsolated` — в той же задаче, что роут: иначе падает `route-coverage.test.ts`.
- `expectIsolated` для роутов владельца — под получателем, членом семьи без доступа, admin и актором другой семьи; для SH-2 — под владельцем, членом семьи без доступа, admin без доступа и актором другой семьи.
- L-13 проверяется с чужим `wishlistId` и с `profileId` не получателя, профилем другой семьи.
- Без параметра пути — отдельные тесты: SH-1 не показывает вишлисты, открытые профилю другой семьи и другим профилям; G-1 с токеном вишлиста А отдаёт только вишлист А; L-12 с `profileIds` другой семьи — `404`.

## Схемы `packages/shared`

Вносит `architect` первой задачей implement; реэкспорт — `packages/shared/src/index.ts`.

| Экспорт                                                                                   | Файл                   | Назначение                                                            |
| ----------------------------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------- |
| `INVISIBLE_CHARS`, `stripInvisible`                                                       | `text/invisible.ts`    | Набор FR-043 и удаление (R-16)                                        |
| `wishTitleSchema` (изменён)                                                               | `wishes/schemas.ts`    | `.overwrite(stripInvisible)` перед `.trim()`                          |
| `wishInputSchema.store` (изменён)                                                         | `wishes/schemas.ts`    | То же для `store`                                                     |
| `displayNameSchema` (изменён)                                                             | `auth/schemas.ts`      | То же; только тела E-1, E-3, E-10                                     |
| `displayNameValueSchema`                                                                  | `auth/schemas.ts`      | `z.string().min(1).max(80)` — поле ответов `meSchema`, `memberSchema` |
| `wishlistSchema` (изменён)                                                                | `wishlists/schemas.ts` | + `isOpen`                                                            |
| `SHARE_PROFILES_MAX`                                                                      | `wishlists/access.ts`  | `50`                                                                  |
| `shareWishlistInputSchema`, `ShareWishlistInput`                                          | `wishlists/access.ts`  | Тело L-12                                                             |
| `wishlistRecipientSchema`, `wishlistAccessSchema`, `WishlistAccess`                       | `wishlists/access.ts`  | Ответ L-11                                                            |
| `shareLinkCreatedSchema`, `ShareLinkCreated`                                              | `wishlists/access.ts`  | Ответ L-14                                                            |
| `SHARED_WISHLISTS_PAGE_SIZE`                                                              | `wishlists/shared.ts`  | `50`                                                                  |
| `sharedEventSchema`, `sharedWishSchema`                                                   | `wishlists/shared.ts`  | Части DTO получателя и гостя                                          |
| `sharedWishlistHeaderSchema`, `sharedWishlistPageSchema`, `SharedWishlistPage`            | `wishlists/shared.ts`  | Ответ SH-2, G-1; query — `wishlistWishesQuerySchema` F4               |
| `sharedWishlistSummarySchema`, `sharedWishlistsResponseSchema`, `SharedWishlistsResponse` | `wishlists/shared.ts`  | Ответ SH-1                                                            |
| `sharedWishlistsQuerySchema`                                                              | `wishlists/shared.ts`  | Query SH-1: `{ cursor?: string 1…128 }`                               |

- Схемы ответа без `.transform()` и `.overwrite()` (F2 R-13, R-16). Исключение — поле `title` `linkParseFoundSchema` (ответ W-6): строится из `wishTitleSchema` и получает `.overwrite(stripInvisible)`; значение уже очищено разбором, повтор удаления его не меняет (`research.md`, R-16).
- Поле `store` `linkParseFoundSchema` строится из `wishStoreSchema` без `.overwrite()`: `wishStoreSchema` в F5 не меняется (T007). Символы FR-043 из имени сайта удаляет разбор API — `toPlainText` в `apps/api/src/modules/link-parse/sanitize.ts` (T062, FR-046); без имени сайта магазин — домен из `URL.hostname` (`domainOf`).
- `sharedWishSchema` строится из `wishSchema` F2 через `.pick()`: правила полей — одни.

Проверки входа в API, а не в `packages/shared` (практика F1–F4):

- Параметры пути — `z.string()`, формат после прав (C19).
- Заголовок `Authorization` G-1 — разбор в обработчике (R-4): ошибка схемы дала бы ответ, отличный от `404`.
- Разбор курсоров — `modules/wishes/cursor.ts` (SH-1), `modules/wishlists/cursor.ts` (SH-2, G-1).

## Страницы web

| Путь                     | Доступ    | Назначение                                                                                                                                  | Сценарий спеки     |
| ------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `/wishlists`             | Сессия    | + пометка «Открыт» у вишлиста с `isOpen`                                                                                                    | User Story 1, 4    |
| `/wishlists/:wishlistId` | Сессия    | + блок «Доступ»: получатели, «Отозвать доступ», выбор участников и «Открыть»; ссылка: «Выпустить ссылку», «Новая ссылка», «Отозвать ссылку» | User Story 1, 3, 4 |
| `/shared`                | Сессия    | «Открытые мне»: название, имя владельца, событие; «Показать ещё»; пустое состояние                                                          | User Story 1, 7    |
| `/shared/:wishlistId`    | Сессия    | Открытый вишлист: название, имя владельца, событие, желания; «Показать ещё»; пустое состояние                                               | User Story 1, 5, 7 |
| `/s`                     | Без входа | Гостевой просмотр: как `/shared/:wishlistId`; вошедшему — подсказка «открыть в приложении» → `/shared`                                      | User Story 3       |

- Навигация `Layout`: «Открытые мне» (`/shared`) — после «Мои вишлисты» (✅ Q-58).
- Блок «Доступ» (только владелец, L-11):
  - Получатели — отображаемые имена; у каждого «Отозвать доступ» без подтверждения (L-13).
  - Выбор — флажки участников из E-4 без владельца и текущих получателей; «Открыть» отправляет один L-12 с отмеченными. Нет кандидатов — текст `wishlists.access.noCandidates`.
  - Ссылки нет — «Выпустить ссылку» без подтверждения (L-14). Ссылка активна — текст «Ссылка активна», «Новая ссылка» и «Отозвать ссылку»: обе через `ConfirmDialog`, отмена запрос не отправляет (Clarifications).
  - После L-14 — `SecretLinkPanel` с действием «копировать»; закрытие панели ссылку не сохраняет (FR-017).
  - После L-12…L-15 — данные блока и пометка `isOpen` обновляются.
- Строка желания `/shared/:wishlistId` и `/s` — `SharedWishRow`: картинка (`WishImage`: `referrerpolicy="no-referrer"`, `loading="lazy"`, заглушка), название, магазин, цена (`Price`), ссылка (`WishUrl`), описание. Описание свёрнуто; кнопка с `aria-expanded` раскрывает его на месте. Страницы желания и действий изменения нет (FR-011, FR-015).
- Склейка страниц убирает повтор по `id`, оставляя последнее вхождение (FR-036; F4 R-5).
- `ownerDisplayName`, названия, описание и имена получателей — в `<bdi>` или с `unicode-bidi: isolate`: строки до F5 могут содержать U+202E (`research.md`, R-17).
- `404` SH-2 — `shared.view.unavailable` и ссылка на `/shared`; `404` следующей страницы — так же, загруженные желания скрываются.
- `/s`:
  - Токен — из фрагмента адреса; в адресной строке остаётся; в ключ кэша, `localStorage`, `sessionStorage` и тексты ошибок не попадает (R-15, R-17).
  - Фрагмент не `^[A-Za-z0-9_-]{43}$` — страница `guest.invalid.*` без запроса G-1, как `InvitePage` (R-17).
  - Смена фрагмента (`useLocation().hash`) удаляет кэш G-1 (R-17).
  - Маршрут `/s` чувствителен к регистру: `/S` — не гостевая страница (R-14).
  - Запрос G-1 — `fetch` с `Authorization: Bearer`, `credentials: 'omit'`; без `apiFetch` (R-5, R-17).
  - `404`, в том числе следующей страницы, — страница `guest.invalid.*`, загруженные желания скрываются; `429` — `errors.rateLimited`.
  - Признак входа — E-2 `GET /api/me` (R-6).
  - Язык — браузера (`ru`, `en`, иначе `en`); даты и цены — `Intl` по локали браузера (FR-031; R-17).
  - Без навигации приложения и без ссылок на данные семьи.

## Ключи i18n

Новые ключи — в `ru.json` и `en.json` одновременно (C15, FR-047).

| Ключ                                                                                                    | Назначение                                            |
| ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `nav.shared`                                                                                            | Пункт навигации «Открытые мне»                        |
| `wishlists.list.open`                                                                                   | Пометка «Открыт»                                      |
| `wishlists.access.title`                                                                                | Заголовок блока «Доступ»                              |
| `wishlists.access.recipients`, `wishlists.access.noRecipients`                                          | Получатели; получателей нет                           |
| `wishlists.access.revoke`                                                                               | «Отозвать доступ»                                     |
| `wishlists.access.candidates`, `wishlists.access.noCandidates`, `wishlists.access.open`                 | Выбор участников; кандидатов нет; «Открыть»           |
| `wishlists.access.link.title`, `wishlists.access.link.active`, `wishlists.access.link.none`             | Ссылка: заголовок, «Ссылка активна», «Ссылки нет»     |
| `wishlists.access.link.issue`, `wishlists.access.link.reissue`, `wishlists.access.link.revoke`          | «Выпустить ссылку», «Новая ссылка», «Отозвать ссылку» |
| `wishlists.access.link.reissueConfirmTitle`, `…reissueConfirmText`, `…reissueConfirm`, `…reissueCancel` | Диалог «Новая ссылка»: прежняя перестанет работать    |
| `wishlists.access.link.revokeConfirmTitle`, `…revokeConfirmText`, `…revokeConfirm`, `…revokeCancel`     | Диалог «Отозвать ссылку»                              |
| `wishlists.access.link.panelTitle`, `…panelLink`, `…panelHint`, `…copy`, `…copied`, `…close`            | `SecretLinkPanel`: ссылка показывается один раз       |
| `shared.list.title`, `shared.list.empty`, `shared.list.loadMore`                                        | «Открытые мне»                                        |
| `shared.owner`                                                                                          | Имя владельца: «{{name}}»                             |
| `shared.view.empty`, `shared.view.loadMore`, `shared.view.unavailable`, `shared.view.backToList`        | Открытый вишлист                                      |
| `shared.wish.showDescription`, `shared.wish.hideDescription`                                            | Раскрытие описания                                    |
| `guest.openInApp`                                                                                       | Подсказка «открыть в приложении»                      |
| `guest.invalid.title`, `guest.invalid.text`                                                             | Страница «ссылка недействительна»                     |

Таблица — минимальный состав. Ключ сверх неё добавляется в обе локали; изменение таблицы — через `architect`.
