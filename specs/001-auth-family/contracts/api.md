# API Contract: F1 · Auth и семья

Контракт фиксируется на шаге plan (конституция IV). Реализация — zod-схемы в `packages/shared`, вносит `architect`.
Базовый путь — `/api`. Тела — JSON. Сессия — cookie Better Auth.

## Общие правила

- Ошибка собственных роутов: `{ "error": { "code": "<CODE>", "message": "<текст для разработчика>" } }`. Текст для пользователя берётся из i18n по `code`.
- `error.message` ошибки без своего текста — код ошибки строкой: `"message": "NOT_FOUND"`.
- Ошибка валидации: `400 VALIDATION_ERROR`, дополнительно `error.fields: [{ "path": "password", "code": "too_small" }]`.
- `fields[].code` — `issue.code` из zod 4 (`too_small`, `too_big`, `invalid_format`, `invalid_type`…).
- `fields[].path` — путь к полю через точку без ведущего разделителя: `password`, `profile.displayName`.
- Ошибка клиента от самого Fastify — `statusCode` 400…499 без кода контракта (невалидный JSON, неподдерживаемый `Content-Type`, тело больше лимита): `400 VALIDATION_ERROR`, `fields: []`. Действует и на `/api/auth/*`.
- Тело запроса `/api/auth/*` — ≤ 16 КБ; больше — та же `400 VALIDATION_ERROR`, `fields: []` (`research.md`, R-7).
- Ошибка маршрутизатора — параметр пути длиннее 100 символов или некорректно закодированный URL: `400 VALIDATION_ERROR`, `fields: []`. Путь запроса в ответ не попадает.
- Ошибка маршрутизатора формируется до проверки `Origin` и до чтения сессии.
- Ответ уровня сокета — некорректный HTTP, `408`, `431` — вне конверта: он формируется до маршрутизации, обработчик ошибок его не получает.
- Ответы приложения несут заголовок `Cache-Control: no-store` по умолчанию на любом пути, кроме статики web; включая `/api/auth/*`, `404` и ошибки маршрутизатора. Значение роута и Better Auth перезаписывается (`research.md`, R-23).
- Пути вне `/api` отдают web и в контракт API не входят (`docs/adr.md`, ADR-002, «Последствия: деплой»).
- Прочая ошибка: `500 INTERNAL_ERROR`. Тело — только конверт: без текста исходной ошибки и стека.
- Роуты `/api/auth/*` отвечают в двух форматах: конверт собственных роутов и формат Better Auth `{ "code": "<CODE>", "message": "…" }` без обёртки `error`. Разделение — в «Роуты Better Auth», «Форматы ошибок».
- Запрос `POST`, `PUT`, `PATCH`, `DELETE` с `Origin` ≠ `APP_URL` или без `Origin`: `403 ORIGIN_NOT_ALLOWED` (FR-033). `GET`, `HEAD`, `OPTIONS` не проверяются.
- Проверка `Origin` действует на все роуты `/api`, включая `/api/auth/*` (R-9).
- Сравнение `Origin` с `APP_URL` — строгое равенство строк. `APP_URL` нормализуется в конфигурации до origin (схема, хост, порт) без завершающего слэша.
- Превышение лимита: `429 RATE_LIMITED`, заголовок `Retry-After` (FR-019, FR-020).
- Роут с пометкой «сессия» без сессии: `401 UNAUTHENTICATED` (FR-017).
- Ресурс другой семьи: `404 NOT_FOUND` (FR-031).
- Любой ответ `/api` на запрос с cookie сессии может содержать `Set-Cookie` продлённой сессии (FR-015; `research.md`, R-8). Web отдельно B-3 не опрашивает.
- `GET /api/health` не зависит от сессии: запрос с cookie при недоступной БД — `503`, cookie не продлевается (N-AVL-02).
- Вне матрицы прав (`docs/permissions.md`, раздел 3): предусловие «запрос без актора» — E-1, E-9, E-10; «свой `Me`» — E-2, E-3. Эти роуты вызывают только `requireActor` или проверку отсутствия актора, без `assertCan`; нарушением C12 и N-SEC-01 это не считается.

## Типы

| Тип                 | Поля                                                                                          |
| ------------------- | --------------------------------------------------------------------------------------------- |
| `Language`          | `"ru"` \| `"en"`                                                                              |
| `Role`              | `"admin"` \| `"member"`                                                                       |
| `Email`             | строка, формат email, ≤ 254 символа                                                           |
| `Password`          | строка, 10…128 символов (FR-004)                                                              |
| `DisplayName`       | строка, 1…80 символов после обрезки пробелов                                                  |
| `FamilyName`        | строка, 1…80 символов после обрезки пробелов                                                  |
| `Me`                | `{ user: { id, email }, profile: { id, displayName, language }, family: { id, name }, role }` |
| `Member`            | `{ profileId, displayName, role }`                                                            |
| `Invitation`        | `{ id, createdAt, expiresAt }` — без токена и ссылки (FR-038)                                 |
| `InvitationCreated` | `Invitation` + `{ url }`; `url` = `<APP_URL>/invite#<token>`                                  |
| `PasswordResetLink` | `{ url, expiresAt }`; `url` = `<APP_URL>/reset-password#<token>`                              |

- Идентификаторы (`id`, `profileId`) — UUID.
- Даты — ISO 8601, UTC, с суффиксом `Z`.
- `url` в `InvitationCreated` и `PasswordResetLink` — валидный URL.
- `token` в E-9 и E-10 — непустая строка, ≤ 128 символов.
- `Email` обрезается по краям и приводится к нижнему регистру (FR-005). Действует в собственных роутах; B-1 — в «Роуты Better Auth».
- `fields[].code` в схеме контракта — произвольная строка: клиент обязан принять неизвестный код.

## Собственные роуты

| #    | Метод и путь                                     | Доступ     | Тело запроса                                             | Успех                                                                                                                                  | Ошибки                                                                             | Требования             |
| ---- | ------------------------------------------------ | ---------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ---------------------- |
| E-1  | `POST /register`                                 | Без сессии | `{ email, password, displayName, familyName, language }` | `201 Me` + cookie сессии                                                                                                               | `400`, `409 EMAIL_TAKEN`, `409 ALREADY_IN_FAMILY`, `429`                           | FR-001…005, FR-035     |
| E-2  | `GET /me`                                        | Сессия     | —                                                        | `200 Me`                                                                                                                               | `401`                                                                              | FR-017                 |
| E-3  | `PATCH /me`                                      | Сессия     | `{ displayName?, language? }`, хотя бы одно поле         | `200 Me`                                                                                                                               | `400`, `401`                                                                       | FR-027, FR-028         |
| E-4  | `GET /family/members`                            | Сессия     | —                                                        | `200 { members: Member[] }`                                                                                                            | `401`                                                                              | FR-030                 |
| E-5  | `POST /family/members/:profileId/password-reset` | admin      | —                                                        | `201 PasswordResetLink`                                                                                                                | `401`, `403 FORBIDDEN`, `404`, `429`                                               | FR-021, FR-023, FR-024 |
| E-6  | `GET /invitations`                               | admin      | —                                                        | `200 { invitations: Invitation[] }` — только действующие, новые первыми. С F7 — история, `specs/005-admin-panel/contracts/api.md`, E-6 | `401`, `403`                                                                       | FR-036, FR-037         |
| E-7  | `POST /invitations`                              | admin      | —                                                        | `201 InvitationCreated`                                                                                                                | `401`, `403`, `429`                                                                | FR-006, FR-012, FR-038 |
| E-8  | `DELETE /invitations/:id`                        | admin      | —                                                        | `204`                                                                                                                                  | `401`, `403`, `404`, `409 INVITATION_NOT_ACTIVE`                                   | FR-011, FR-012         |
| E-9  | `POST /invitations/lookup`                       | Любой      | `{ token }`                                              | `200 { familyName }`                                                                                                                   | `400`, `409 ALREADY_IN_FAMILY`, `410 INVITATION_INVALID`, `429`                    | FR-009, FR-010         |
| E-10 | `POST /invitations/accept`                       | Без сессии | `{ token, email, password, displayName, language }`      | `201 Me` + cookie сессии                                                                                                               | `400`, `409 EMAIL_TAKEN`, `409 ALREADY_IN_FAMILY`, `410 INVITATION_INVALID`, `429` | FR-007…010, FR-035     |

Уточнения:

- E-1, E-10: запрос с действующей сессией — `409 ALREADY_IN_FAMILY`.
- E-1: `email` аккаунта без участия или без профиля (остаток сбоя, `data-model.md`, I-3). Аккаунт старше 10 минут удаляется, ответ — `201`; моложе — `409 EMAIL_TAKEN` (`research.md`, R-4).
- E-10: то же правило остатка сбоя; очистка выполняется после `claim` приглашения. При `409 EMAIL_TAKEN` приглашение возвращается в «Действует».
- E-10: компенсация сбоя атомарна — возврат приглашения в «Действует» и удаление созданного аккаунта идут в одной транзакции (`data-model.md`, I-3).
- E-1: параллельные запросы с одним `email` — ровно один `201`, остальные `409 EMAIL_TAKEN`.
- E-1, E-10: пароль короче 10 или длиннее 128 символов — `400 VALIDATION_ERROR`, `fields[].code` = `too_small` или `too_big`. Проверяет схема `Password` до вызова Better Auth.
- E-5: `:profileId` чужой семьи или детский профиль — `404`. admin может указать свой профиль.
- E-5: после выпуска у участника ровно одна строка `verification`; параллельные выпуски для одного участника сериализуются, действует ссылка последнего (FR-024). Сериализация — в пределах одного процесса API (`research.md`, R-6).
- E-8: приглашение использовано, отозвано или истекло — `409 INVITATION_NOT_ACTIVE`; чужой семьи или не существует — `404`.
- E-9, E-10: `410 INVITATION_INVALID` — один код для истёкшего, использованного, отозванного и несуществующего токена (FR-009).
- E-10 при `EMAIL_TAKEN` или `VALIDATION_ERROR` оставляет приглашение действующим.
- Проверка прав — до поиска ресурса: member получает `403` и для чужого, и для своего идентификатора.

## Роуты Better Auth

Наружу открыты только эти четыре (R-5); остальные пути `/api/auth/*` — `404 NOT_FOUND`.

| #   | Метод и путь                | Тело запроса             | Успех                   | Ошибки                                                                                                                   | Требования                     |
| --- | --------------------------- | ------------------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| B-1 | `POST /auth/sign-in/email`  | `{ email, password }`    | `200` + cookie сессии   | `400 INVALID_EMAIL`; `401 INVALID_EMAIL_OR_PASSWORD` — одинаково для неверного пароля и неизвестного email; `403`; `429` | FR-014, FR-018, FR-019, FR-033 |
| B-2 | `POST /auth/sign-out`       | —                        | `200`, cookie очищена   | `403`                                                                                                                    | FR-016, FR-033                 |
| B-3 | `GET /auth/get-session`     | —                        | `200` сессия или `null` | —                                                                                                                        | клиент Better Auth             |
| B-4 | `POST /auth/reset-password` | `{ token, newPassword }` | `200 { status: true }`  | `400 INVALID_TOKEN`; `400 PASSWORD_TOO_SHORT`; `400 PASSWORD_TOO_LONG`; `403`                                            | FR-022, FR-025, FR-033         |

Сопоставление с разрешённым списком:

- Метод и путь сравниваются точно, с учётом регистра.
- `HEAD /auth/get-session` закрыт: `404 NOT_FOUND`. B-3 открыт только для `GET`.
- Вариант разрешённого пути закрыт, `404 NOT_FOUND`: завершающий слэш (`/auth/sign-out/`), другой регистр (`/auth/Sign-Out`), двойной слэш (`/auth//sign-out`).
- Query-строка передаётся в Better Auth только для B-3. В B-1, B-2, B-4 она отбрасывается (R-5).

Форматы ошибок:

| Источник ответа        | Тело                                 | Ответы                                                |
| ---------------------- | ------------------------------------ | ----------------------------------------------------- |
| Слой Fastify           | `{ "error": { "code", "message" } }` | Таблица ниже                                          |
| Библиотека Better Auth | `{ "code", "message" }`              | Коды из столбца «Ошибки» B-1…B-4, кроме `403` и `429` |

| Ответ слоя Fastify       | Условие                                                           | Источник |
| ------------------------ | ----------------------------------------------------------------- | -------- |
| `403 ORIGIN_NOT_ALLOWED` | `POST` без `Origin` или с `Origin` ≠ `APP_URL`                    | R-9      |
| `404 NOT_FOUND`          | Путь или метод вне разрешённого списка                            | R-5      |
| `429 RATE_LIMITED`       | Превышен лимит B-1; заголовок `Retry-After`                       | R-7      |
| `400 VALIDATION_ERROR`   | Ошибка клиента от Fastify, пример — невалидный JSON; `fields: []` | R-16     |

- Запрос, отклонённый слоем Fastify, до Better Auth не доходит.
- Клиент ДОЛЖЕН разбирать оба формата (требование к web — «Страницы web»).
- B-1: сессия после входа имеет активную семью участника (`research.md`, R-18).
- B-1: аккаунт без участия получает тот же `401 INVALID_EMAIL_OR_PASSWORD`; сессия не создаётся, cookie не выставляется (FR-018, R-18).
- B-1: ключ лимита — адрес + SHA-256 `email` после обрезки и приведения к нижнему регистру; `email` длиннее 254 символов в ключ не входит (R-7).
- B-1: Better Auth приводит `email` к нижнему регистру и не обрезает пробелы. `email` с пробелом по краям — `400 INVALID_EMAIL`.
- B-1: FR-005 на API гарантируется только по регистру. Обрезку выполняет web до запроса («Страницы web»).
- `INVALID_EMAIL` в перечисление «Коды ошибок» не входит; web показывает `errors.generic`.
- B-4 при успехе завершает все сессии аккаунта и гасит токен.
- B-4, `INVALID_TOKEN` — один код для токена истёкшего, использованного, заменённого, несуществующего и не переданного.
- B-4, `PASSWORD_TOO_SHORT` — `newPassword` короче 10 символов; `PASSWORD_TOO_LONG` — длиннее 128 (FR-004).
- B-4: длина пароля проверяется раньше токена. Негодный токен с паролем вне 10…128 даёт код длины; такой запрос токен не расходует.
- B-4: web ДОЛЖЕН проверить `newPassword` по типу `Password` до запроса и ДОЛЖЕН обработать все три кода:

| Код B-4              | Ключ i18n                     |
| -------------------- | ----------------------------- |
| `INVALID_TOKEN`      | `errors.resetLinkInvalid`     |
| `PASSWORD_TOO_SHORT` | `errors.validation.too_small` |
| `PASSWORD_TOO_LONG`  | `errors.validation.too_big`   |

- `PASSWORD_TOO_SHORT` и `PASSWORD_TOO_LONG` в перечисление «Коды ошибок» не входят: в конверте собственных роутов они не встречаются.
- Коды B-4 сверены с Better Auth 1.7.23 (`research.md`, R-6).

## Коды ошибок

| Код                         | HTTP | Ключ i18n                                |
| --------------------------- | ---- | ---------------------------------------- |
| `VALIDATION_ERROR`          | 400  | `errors.validation.*` по `fields[].code` |
| `UNAUTHENTICATED`           | 401  | `errors.unauthenticated`                 |
| `INVALID_EMAIL_OR_PASSWORD` | 401  | `errors.invalidCredentials`              |
| `FORBIDDEN`                 | 403  | `errors.forbidden`                       |
| `ORIGIN_NOT_ALLOWED`        | 403  | `errors.generic`                         |
| `NOT_FOUND`                 | 404  | `errors.notFound`                        |
| `EMAIL_TAKEN`               | 409  | `errors.emailTaken`                      |
| `ALREADY_IN_FAMILY`         | 409  | `errors.alreadyInFamily`                 |
| `INVITATION_NOT_ACTIVE`     | 409  | `errors.invitationNotActive`             |
| `INVITATION_INVALID`        | 410  | `errors.invitationInvalid`               |
| `INVALID_TOKEN`             | 400  | `errors.resetLinkInvalid`                |
| `RATE_LIMITED`              | 429  | `errors.rateLimited`                     |
| `INTERNAL_ERROR`            | 500  | `errors.generic`                         |

## Страницы web

| Путь                      | Доступ     | Назначение                                                        | Сценарий спеки       |
| ------------------------- | ---------- | ----------------------------------------------------------------- | -------------------- |
| `/register`               | Без сессии | Создание семьи                                                    | User Story 1         |
| `/login`                  | Без сессии | Вход                                                              | User Story 2         |
| `/invite#<token>`         | Любой      | Принятие приглашения или отказ                                    | User Story 3         |
| `/reset-password#<token>` | Любой      | Новый пароль                                                      | User Story 4         |
| `/`                       | Сессия     | Семья: список участников; для admin — ссылка сброса               | User Story 4, FR-030 |
| `/invitations`            | admin      | Создание, список, отзыв. С F7 — история вместо списка (FR-041 F7) | User Story 3         |
| `/settings`               | Сессия     | Имя и язык, выход                                                 | User Story 5         |

Защищённый путь без сессии перенаправляет на `/login`.

Требования к запросам B-1, B-2, B-4:

- Вход, выход и сброс пароля идут через `authClient` (клиент Better Auth), не через `apiFetch`.
- Web ДОЛЖЕН брать код ошибки `authClient` из `error.code`, при его отсутствии — из `error.error.code` (конверт слоя Fastify).
- Действует на `/login`, `/reset-password#<token>` и действие выхода.
- Код → ключ i18n: таблицы «Коды ошибок» и «Код B-4»; неизвестный код — `errors.generic`.
- `/login`: web ДОЛЖЕН привести `email` к типу `Email` (обрезка, нижний регистр) до запроса B-1.
