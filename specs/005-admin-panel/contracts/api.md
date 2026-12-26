# API Contract: F7 · Админ-панель

Контракт фиксируется на шаге plan (конституция IV). Реализация — zod-схемы в `packages/shared/src/auth/`; вносит `architect` первой задачей после контрактного теста Better Auth (`research.md`, R-3).
Базовый путь — `/api`. Тела — JSON. Сессия — cookie Better Auth.

## Общие правила

Действуют «Общие правила» F1 (`specs/001-auth-family/contracts/api.md`) и F2 (`specs/002-wish-pool/contracts/api.md`). Ниже — только дополнения F7.

- Новый код ошибки `LAST_ADMIN` — `409`. `ERROR_CODES`: 15 → 16 (`research.md`, R-5).
- Лимитов частоты нет (`spec.md`, Assumptions).
- Все роуты — с сессией и только для admin. Действие проверяет `assertCan` до проверки формата параметра пути и до поиска (C19): member получает `403 FORBIDDEN` для своего, чужого и несуществующего идентификатора (FR-032).
- `404 NOT_FOUND` — один ответ для участника другой семьи, детского профиля, несуществующего и удалённого участника и `:profileId` не в формате UUID (FR-033). Тело — только конверт.
- Порядок отказов E-11, E-12: `403 ORIGIN_NOT_ALLOWED` → `400` по телу → `401` → `403 FORBIDDEN` → `404` (формат) → `401` или `403` (актор перечитан под блокировкой) → `404` (участник) → `409 LAST_ADMIN` (R-4, R-5). Источник порядка — этот пункт; `research.md`, `plan.md` и `tasks.md` на него ссылаются.
- Семья — только из актора. `familyId`, `profileId`, `userId` и прочие поля вне схемы в теле игнорируются.
- E-11, E-12, E-13 ждут блокировку строки семьи не дольше 5 с, в том числе в очереди ожидающих (`lock_timeout` и `statement_timeout` запроса блокировки, `research.md`, R-4, R-7). Истечение — `500 INTERNAL_ERROR`, ничего не изменено; отдельного кода нет.
- Ответы не содержат email, токенов, ссылок приглашений и данных о бронях (FR-024, FR-037, FR-039).

## Типы

F7 не меняет типы F1 `Role`, `FamilyName`, `Member`; после F5 `DisplayName` содержит `.overwrite`, `Member.displayName` — `DisplayNameValue`. С 2026-12-10 `DisplayName` отклоняет управляющие символы (FR-044; `research.md`, R-19). `DisplayNameValue` — поле ответов F5 (`displayNameValueSchema`: 1…80 без обрезки и удаления; F5 `research.md`, R-16); имена в ответах F7 — на нём (`research.md`, R-18).

| Тип                         | Поля и правила                                                                                                                                                                    |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RoleInput`                 | `{ role: Role }` — `admin` \| `member`; иное, в том числе `owner`, — `invalid_value` (FR-002)                                                                                     |
| `FamilyNameInput`           | Вход E-1 F1 и E-13: удаление символов FR-043 F5 → обрезка → 1…80 → управляющие символы ASCII U+0000…U+001F, U+007F — `invalid_format` (FR-028, FR-043; `research.md`, R-17, R-19) |
| `DisplayName`               | Вход E-1, E-3, E-10 F1: удаление символов FR-043 F5 → обрезка → 1…80 → управляющие символы ASCII U+0000…U+001F, U+007F — `invalid_format` (FR-044; `research.md`, R-19)           |
| `FamilyRenameInput`         | `{ name: FamilyNameInput }` — удаление символов FR-043 F5, обрезка, 1…80, без управляющих символов (FR-028, FR-043)                                                               |
| `Family`                    | `{ id, name }` — как `Me.family`                                                                                                                                                  |
| `InvitationStatus`          | `active` \| `used` \| `revoked` \| `expired`                                                                                                                                      |
| `InvitationHistoryItem`     | Объединение по `status`, общие поля `{ id, createdAt, expiresAt, createdByName }`; см. ниже                                                                                       |
| `InvitationHistoryResponse` | `{ invitations: InvitationHistoryItem[], nextCursor }`                                                                                                                            |
| `InvitationHistoryQuery`    | `{ cursor?: string 1…128 }`                                                                                                                                                       |

`InvitationHistoryItem`:

| `status`  | `usedAt` | `revokedAt` | `usedByName`                 |
| --------- | -------- | ----------- | ---------------------------- |
| `active`  | `null`   | `null`      | `null`                       |
| `used`    | дата     | `null`      | `DisplayNameValue` \| `null` |
| `revoked` | `null`   | дата        | `null`                       |
| `expired` | `null`   | `null`      | `null`                       |

- `createdByName` — `DisplayNameValue` автора на момент запроса или `null`: автор удалён (FR-019, FR-023).
- `usedByName` = `null` при `used` — вступивший удалён (FR-023).
- `id` — UUID; даты — ISO 8601, UTC, с миллисекундами и `Z`.
- Полей `token`, `tokenHash`, `url`, `familyId`, `createdByProfileId`, `usedByProfileId`, email нет (FR-024).
- `invitations` — ≤ 50 (`INVITATION_HISTORY_PAGE_SIZE`), `createdAt` по убыванию, при равенстве — `id` по убыванию (FR-022).
- `nextCursor` — непрозрачная строка ≤ 128 символов или `null`: следующей страницы нет. Ровно 50 приглашений — одна страница, `nextCursor: null`.

## Роуты

| #    | Метод и путь                          | `assertCan`         | Тело или query                 | Успех                           | Ошибки                            | Требования                                           |
| ---- | ------------------------------------- | ------------------- | ------------------------------ | ------------------------------- | --------------------------------- | ---------------------------------------------------- |
| E-6  | `GET /invitations`                    | `invitation.list`   | query `InvitationHistoryQuery` | `200 InvitationHistoryResponse` | `400`, `401`, `403`               | FR-020…FR-024, FR-041, FR-032                        |
| E-11 | `PUT /family/members/:profileId/role` | `member.changeRole` | `RoleInput`                    | `200 Member`                    | `400`, `401`, `403`, `404`, `409` | FR-001…FR-003, FR-005…FR-007, FR-032, FR-033         |
| E-12 | `DELETE /family/members/:profileId`   | `member.remove`     | —                              | `204`                           | `400`, `401`, `403`, `404`, `409` | FR-005…FR-007, FR-009, FR-011…FR-016, FR-032, FR-033 |
| E-13 | `PATCH /family`                       | `family.rename`     | `FamilyRenameInput`            | `200 Family`                    | `400`, `401`, `403`               | FR-028…FR-030, FR-032                                |

E-6 заменяет одноимённый роут F1: прежний ответ `{ invitations: Invitation[] }` с действующими приглашениями (FR-036 F1) больше не возвращается (FR-041; `research.md`, R-10). E-7, E-8 не меняются.

Уточнения:

- E-6: невалидный `cursor` — `400 VALIDATION_ERROR`, `fields: [{ "path": "cursor", "code": "invalid_format" }]`; длиннее 128 — `too_big`. Курсор проверяет схема query до обработчика, как W-1 F2: невалидный курсор — `400` и без сессии.
- E-6: следующая страница продолжает после приглашения, от которого выдан курсор, без пропусков и повторов при новых выпусках (FR-022).
- E-6: `status` вычисляется по часам БД в момент запроса (FR-021).
- E-11: повтор роли — `200 Member` без записи и без проверки последнего admin (Edge Cases).
- E-11: снятие роли с единственного admin семьи, в том числе с себя, — `409 LAST_ADMIN`; роль не меняется (FR-006).
- E-11: новая роль действует со следующего запроса участника без повторного входа (FR-003).
- E-11 admin → member: в той же транзакции перестают действовать все ссылки сброса пароля участников семьи (FR-042; `research.md`, R-4, шаг 5). member → admin и повтор роли ссылки не затрагивают.
- E-12: удаляются аккаунт, сессии, участие, профиль, желания, вишлисты, события и ссылки сброса пароля участника; с вишлистами — их доступы и ссылки F5, доступы участника как получателя — тоже (F5 FR-034, D-22; `research.md`, R-18); приглашения остаются с `createdByName`/`usedByName` = `null` (FR-011, FR-015; `research.md`, R-2). С F12 — аккаунт остаётся, если есть другая семья (`specs/015-multiple-families`).
- E-12 admin: в той же транзакции перестают действовать все ссылки сброса пароля участников семьи, в том числе выпущенные оставшимися admin (FR-042). E-12 member — только ссылки удаляемого.
- E-12: действующие приглашения удаляемого отзываются в той же транзакции: в E-6 — `revoked` с `revokedAt` и `createdByName: null`; E-9, E-10 по их токенам — `410 INVITATION_INVALID` (FR-017; пересмотр ✅ Q-51). Использованные, отозванные и истёкшие не меняются.
- E-12: удаление единственного admin, в том числе себя, — `409 LAST_ADMIN`; ничего не удалено (FR-006).
- E-12: удаление себя при другом admin — `204`; cookie ответом не очищается, следующий запрос с ней — `401` (FR-012; R-15, RK-4).
- E-12: ответ одинаков при наличии и отсутствии данных участника (FR-037, N-PRV-02).
- E-11, E-12: одновременные запросы одной семьи выполняются по очереди; после каждого в семье ≥ 1 admin (FR-007; R-4).
- E-11, E-12: актор, удалённый или снятый с роли до получения блокировки, — `401 UNAUTHENTICATED` или `403 FORBIDDEN`; ничего не изменено (R-4).
- E-11, E-12: второй запрос гонки двух admin получает `409 LAST_ADMIN`, если его актор остался admin, `403 FORBIDDEN`, если актор снят с роли, `401 UNAUTHENTICATED`, если актор удалён (AC-6, FR-007).
- E-13: тот же `name` — `200`, название не меняется. Одновременные запросы — действует последний (Edge Cases).
- E-13 берёт ту же блокировку строки семьи, что E-11 и E-12: ждёт их и задерживает их (`research.md`, R-7); ожидание — по общему правилу, не дольше 5 с.
- E-13: актор, удалённый или снятый с роли до получения блокировки, — `401 UNAUTHENTICATED` или `403 FORBIDDEN`; название не меняется (`research.md`, R-7; ревью T062, S-1, 2026-12-08).
- E-13: `familyId` в теле игнорируется; переименовывается только семья актора (R-7; ✅ Q-F7-1).
- E-13: новое название возвращают E-2 (`Me.family.name`) и E-9 (`familyName`) со следующего запроса (FR-030).
- Роуты с параметром пути: параметр длиннее 100 символов — `400 VALIDATION_ERROR`, `fields: []` (ошибка маршрутизатора F1); не UUID — `404` после `assertCan`.
- `HEAD /invitations` создаёт Fastify; поведение — как у `GET` без тела.

Примеры ошибок валидации:

| Запрос                                      | Ответ                                                          |
| ------------------------------------------- | -------------------------------------------------------------- |
| E-11 `{ "role": "owner" }`                  | `400`, `[{ "path": "role", "code": "invalid_value" }]`         |
| E-11 `{}`                                   | `400`, `[{ "path": "role", "code": "invalid_type" }]`          |
| E-13 `{ "name": "   " }`                    | `400`, `[{ "path": "name", "code": "too_small" }]`             |
| E-13 `{ "name": "<81 символ>" }`            | `400`, `[{ "path": "name", "code": "too_big" }]`               |
| E-13 `{ "name": "a\u0000b" }`               | `400`, `[{ "path": "name", "code": "invalid_format" }]`        |
| E-13 `{ "name": "\u200B\u2060 " }`          | `400`, `[{ "path": "name", "code": "too_small" }]`             |
| E-13 `{ "name": "\u200B\u0000" }`           | `400`, `[{ "path": "name", "code": "invalid_format" }]`        |
| E-1 `{ …, "familyName": "\uFEFF\u200B" }`   | `400`, `[{ "path": "familyName", "code": "too_small" }]`       |
| E-1 `{ …, "displayName": "a\u0000b" }`      | `400`, `[{ "path": "displayName", "code": "invalid_format" }]` |
| E-3 `{ "displayName": "Имя\u001B[31m" }`    | `400`, `[{ "path": "displayName", "code": "invalid_format" }]` |
| E-10 `{ …, "displayName": "Имя\nФамилия" }` | `400`, `[{ "path": "displayName", "code": "invalid_format" }]` |
| E-6 `?cursor=%%%`                           | `400`, `[{ "path": "cursor", "code": "invalid_format" }]`      |

## Имена на входе

Правка 2026-12-10 по ревью безопасности после merge `main` с F5, находки L-2, L-3 (`research.md`, R-19). Роуты E-1, E-3, E-10 — F1 (`specs/001-auth-family/contracts/api.md`); их коды и тела не меняются, кроме отказов ниже.

| Поле                 | Роуты          | Схема                   | Порядок                                                                                  |
| -------------------- | -------------- | ----------------------- | ---------------------------------------------------------------------------------------- |
| `familyName`; `name` | E-1; E-13      | `familyNameInputSchema` | `stripInvisible` → `trim` → `min(1)` → `max(80)` → `rejectPattern(CONTROL_CHAR_PATTERN)` |
| `displayName`        | E-1, E-3, E-10 | `displayNameSchema`     | `stripInvisible` → `trim` → `min(1)` → `max(80)` → `rejectPattern(CONTROL_CHAR_PATTERN)` |

- Все проверки — по значению после удаления символов FR-043 F5 и обрезки; порядок и коды — как у `wishTitleSchema` F2, F5 (F2 R-20, F5 R-16).
- Проверки zod выполняются все: значение > 80 символов с управляющим символом — `too_big` и `invalid_format`. Пустое после удаления и обрезки — только `too_small`.
- Невидимые символы и управляющий символ: `"\u200B\u0000"` → `"\u0000"` — `invalid_format`; `"\u200B\n"` → `""` (`trim` убирает `\t`, `\n`, `\r`, `\v`, `\f` по краям) — `too_small`.
- `\t`, `\n`, `\r` внутри значения — `invalid_format`; по краям обрезаются.
- Тело запроса и запись в БД — значение после удаления и обрезки.
- Схемы ответов не меняются: `familyNameSchema` (E-2 `Me.family.name`, E-9 `familyName`, E-13 `Family.name`) и `displayNameValueSchema` (`Me.profile.displayName`, `Member.displayName`, E-6). Строки, сохранённые до правки, отдаются как есть; ответа `500` на них нет.
- Ключи i18n не добавляются: `invalid_format`, `too_small`, `too_big` — `fieldErrorKey(code)` F1 (`errors.validation.*`, есть в `ru.json` и `en.json`); E-13 `too_small` — `family.rename.errors.nameRequired` («Ошибки полей формы»).
- Web проверяет формы теми же схемами до запроса: `RegisterPage` — `registerBodySchema`, `InvitePage` — `invitationAcceptBodySchema`, `SettingsPage` — `displayNameSchema`, `FamilyRenameForm` — `familyRenameInputSchema`. Нарушение — ошибка под полем, запрос не отправляется; правка `apps/web` не нужна.

## Коды ошибок

| Код          | HTTP | Ключ i18n          |
| ------------ | ---- | ------------------ |
| `LAST_ADMIN` | 409  | `errors.lastAdmin` |

## Изоляция

Записи `ISOLATION_COVERED_ROUTES` (`apps/api/src/test/isolation.ts`) — роуты с параметром пути и файлы с вызовом `expectIsolated`:

| Роут                                      | Файл теста                      |
| ----------------------------------------- | ------------------------------- |
| `PUT /api/family/members/:profileId/role` | `modules/family/role.test.ts`   |
| `DELETE /api/family/members/:profileId`   | `modules/family/remove.test.ts` |

- Запись и вызов `expectIsolated` — в той же задаче, что роут: иначе падает `route-coverage.test.ts`.
- E-6 и E-13 без параметра пути; изоляция — отдельными тестами: E-6 admin семьи А не видит приглашений семьи Б; E-13 с `familyId` семьи Б в теле меняет только семью А (AC-19).
- E-11 и E-12 с детским профилем своей семьи — `404`, как чужой семьи (FR-033). Детский профиль вставляется в тесте напрямую с `managedByProfileId`, как в `modules/family/password-reset.test.ts`.

## Схемы `packages/shared`

Появятся в `packages/shared/src/auth/`; реэкспорт — `packages/shared/src/index.ts`. Вносит `architect` первой задачей implement.

| Экспорт                                                             | Назначение                                                                                                                                                                                                                  |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ERROR_CODES` (`auth/errors.ts`)                                    | + `LAST_ADMIN`                                                                                                                                                                                                              |
| `roleInputSchema`, `RoleInput`                                      | Тело E-11 (`schemas.ts`)                                                                                                                                                                                                    |
| `familyNameInputSchema`, `FamilyNameInput`                          | `z.string().overwrite(stripInvisible).trim().min(1).max(80).superRefine(rejectPattern(CONTROL_CHAR_PATTERN))`; также поле `familyName` в `registerBodySchema` (E-1 F1). `familyNameSchema` ответов не меняется (R-17, R-19) |
| `displayNameSchema`, `DisplayName` (F1, F5)                         | + `.superRefine(rejectPattern(CONTROL_CHAR_PATTERN))` после `.max(80)`; поля E-1, E-3, E-10. `displayNameValueSchema` ответов не меняется (R-19)                                                                            |
| `familyRenameInputSchema`, `FamilyRenameInput`                      | Тело E-13 на `familyNameInputSchema`                                                                                                                                                                                        |
| `familySchema`, `Family`                                            | Ответ E-13; `meSchema.family` использует его без изменения формы                                                                                                                                                            |
| `INVITATION_STATUSES`, `invitationStatusSchema`, `InvitationStatus` | Состояния истории                                                                                                                                                                                                           |
| `INVITATION_HISTORY_PAGE_SIZE`                                      | `50`                                                                                                                                                                                                                        |
| `invitationHistoryItemSchema`, `InvitationHistoryItem`              | `z.discriminatedUnion('status', …)`; без `.transform()` и `.overwrite()`; имена — `displayNameValueSchema` (R-18)                                                                                                           |
| `invitationHistoryQuerySchema`, `InvitationHistoryQuery`            | Query E-6: `{ cursor?: string 1…128 }`; содержимое курсора не проверяет                                                                                                                                                     |
| `invitationHistoryResponseSchema`, `InvitationHistoryResponse`      | Ответ E-6                                                                                                                                                                                                                   |
| `invitationsResponseSchema`, `InvitationsResponse`                  | Удаляются отдельной задачей после перехода API и web на историю (R-10)                                                                                                                                                      |

Проверки входа в API, а не в `packages/shared` (практика F1, F2):

- Параметр пути — `z.string()`, формат после прав (C19).
- Разбор курсора — `apps/api/src/modules/wishes/cursor.ts` F2; схема query E-6 — `invitationHistoryQuerySchema` с проверкой `decodeCursor` на поле `cursor`.
- Проверка последнего admin — сервис API под блокировкой (R-4).

## Страницы web

| Путь           | Доступ | Назначение                                                                                                                 | Сценарий спеки        |
| -------------- | ------ | -------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `/`            | Сессия | + для admin: «Назначить администратором» / «Снять роль администратора», «Удалить» в строке участника; переименование семьи | User Story 1, 2, 3, 6 |
| `/invitations` | admin  | Создание F1; история вместо списка действующих: состояние, автор, вступивший, даты, «Отозвать», «Показать ещё»             | User Story 5          |
| `/settings`    | Сессия | + блок «Удаление аккаунта»: процедура через admin, без действия                                                            | User Story 7          |

- Действия строки участника видит только admin (FR-034). У себя единственный admin их не видит: число admin — по ответу E-4, свой профиль — `Me.profile.id` (FR-008).
- «Удалить» — `ConfirmDialog` с именем участника и составом удаляемого; для себя — заголовок `family.remove.confirmSelfTitle`. Отмена запроса не отправляет (FR-010).
- Смена роли — без подтверждения. После `200` — перезапрос E-4; своей роли — также E-2: действия admin и пункт навигации «Приглашения» скрываются без перезагрузки (FR-004).
- После E-12 для себя — как выход F1: кэш очищается, `me` = `null`, язык браузера, `/login` (AC-9).
- `401 UNAUTHENTICATED` любого запроса — кэш очищается, `me` = `null`, переход на `/login` (FR-012; R-11).
- `404` на E-11, E-12 — `errors.notFound`, перезапрос E-4. `409 LAST_ADMIN` — `errors.lastAdmin` над списком.
- `403 FORBIDDEN` на E-11, E-12 (актор снят с роли другим admin или в другой вкладке) — `errors.forbidden` над списком, перезапрос E-2 и E-4: действия admin и пункт «Приглашения» скрываются без перезагрузки.
- Переименование: поле «Название семьи» с текущим названием, «Сохранить»; ошибка поля — под полем; после `200` — перезапрос E-2 (FR-030).
- История: даты — `DateTime` (FR-026); автор или вступивший `null` — `invitations.history.deletedMember`; «Отозвать» — только у `active`, `ConfirmDialog` F1; склейка страниц убирает повтор по `id`. Пусто — `invitations.history.empty` и «Создать приглашение» (FR-027).

Ошибки полей формы:

| `fields[].path` | `fields[].code` | Ключ i18n                           |
| --------------- | --------------- | ----------------------------------- |
| `name`          | `too_small`     | `family.rename.errors.nameRequired` |
| `name`          | `too_big`       | `errors.validation.too_big`         |
| Прочее          | Прочее          | `fieldErrorKey(code)` F1            |

## Ключи i18n

Новые ключи — в `ru.json` и `en.json` одновременно (C15, FR-040).

| Ключ                                                                                                                            | Назначение                                                           |
| ------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `family.actions.makeAdmin`                                                                                                      | «Назначить администратором»                                          |
| `family.actions.removeAdmin`                                                                                                    | «Снять роль администратора»                                          |
| `family.actions.remove`                                                                                                         | «Удалить»                                                            |
| `family.remove.confirmTitle`                                                                                                    | «Удалить участника {{name}}?»                                        |
| `family.remove.confirmSelfTitle`                                                                                                | «Удалить ваш аккаунт?»                                               |
| `family.remove.confirmText`                                                                                                     | Удаляются аккаунт, желания, вишлисты и события; восстановить нельзя  |
| `family.remove.confirm`, `family.remove.cancel`                                                                                 | Кнопки диалога: «Удалить» / en «Delete», «Отмена» / en «Cancel»      |
| `family.rename.label`                                                                                                           | «Название семьи»                                                     |
| `family.rename.save`                                                                                                            | «Сохранить название»                                                 |
| `family.rename.saved`                                                                                                           | «Название сохранено.»                                                |
| `family.rename.errors.nameRequired`                                                                                             | «Введите название семьи.» / en «Enter a family name.»                |
| `invitations.history.title`                                                                                                     | «История приглашений»                                                |
| `invitations.history.empty`                                                                                                     | «Приглашений пока нет.» / en «No invitations yet.»                   |
| `invitations.history.status.active`, `.used`, `.revoked`, `.expired`                                                            | Состояния                                                            |
| `invitations.history.createdBy`, `invitations.history.usedBy`                                                                   | «Выпустил:», «Вступил:»                                              |
| `invitations.history.createdAt`, `invitations.history.expiresAt`, `invitations.history.usedAt`, `invitations.history.revokedAt` | Подписи дат                                                          |
| `invitations.history.deletedMember`                                                                                             | «Удалённый участник»                                                 |
| `invitations.history.loadMore`                                                                                                  | «Показать ещё»                                                       |
| `settings.deleteAccount.title`                                                                                                  | «Удаление аккаунта»                                                  |
| `settings.deleteAccount.text`                                                                                                   | Процедура: запрос к администратору семьи; удаляются аккаунт и данные |
| `errors.lastAdmin`                                                                                                              | В семье должен остаться администратор                                |

- Удаляются из обеих локалей: `invitations.listTitle`, `invitations.empty`, `invitations.createdAt`, `invitations.expiresAt` — заменены ключами `invitations.history.*` (R-10).
- Таблица — минимальный состав. Ключ сверх неё добавляется в обе локали; изменение таблицы — через `architect`.
