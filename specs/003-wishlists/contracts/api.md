# API Contract: F4 · Вишлисты

Контракт фиксируется на шаге plan (конституция IV). Реализация — zod-схемы в `packages/shared/src/wishlists/` и `packages/shared/src/events/`, вносит `architect`.
Базовый путь — `/api`. Тела — JSON. Сессия — cookie Better Auth.

## Общие правила

Действуют «Общие правила» F1 (`specs/001-auth-family/contracts/api.md`) и F2 (`specs/002-wish-pool/contracts/api.md`). Ниже — только дополнения F4.

- Новые коды ошибок: `WISHLIST_LIMIT_REACHED` и `EVENT_LIMIT_REACHED`, оба `409`. `ERROR_CODES`: 13 → 15 (`research.md`, R-3).
- `AppError` принимает `fields`: `400 VALIDATION_ERROR` из обработчика несёт `fields`, как ошибка схемы (R-3).
- Лимитов частоты нет; принятый риск — `research.md`, R-23.
- Все роуты — с сессией. Действие проверяет `assertCan`; поиск ограничен профилем актора `ownProfile(actor)` (R-1).
- `404 NOT_FOUND` — один ответ для несуществующего, удалённого, чужого в семье, чужой семьи вишлиста, события, желания и параметра пути не в формате UUID (FR-040…FR-042). Тело — только конверт.
- Порядок отказов: `403 ORIGIN_NOT_ALLOWED` → `400` по телу и query → `401` → `403 FORBIDDEN` → `404` → `400` по дате и привязке → `409` по лимиту (R-2).
- `403 FORBIDDEN` — отказ `assertCan`. В F4 обе роли имеют все действия: ответ проверяется тестом с подменой `assertCan` (C19).
- `familyId`, `ownerProfileId`, `profileId`, `position` и прочие поля вне схемы в теле игнорируются.
- Ответы не содержат данных о бронях (FR-044, N-PRV-01; R-17).
- «Сегодня» — дата в UTC−12 (✅ Q-45; R-8).

## Типы

| Тип                           | Поля и правила                                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `EventType`                   | `birthday` \| `anniversary` \| `custom` (✅ Q-31)                                                                                     |
| `EventTitle`, `WishlistTitle` | Строка; обрезка пробелов по краям; 1…200; без управляющих символов ASCII, иначе `invalid_format` (F2, R-20)                           |
| `EventDate`                   | Строка `YYYY-MM-DD`, календарная дата (`z.iso.date()`), 1900-01-01…2100-12-31; иначе `invalid_format` или `too_small`/`too_big` (R-8) |
| `EventInput`                  | `{ type: EventType, title: EventTitle, date: EventDate, yearly: boolean }` — все поля обязательны (FR-031)                            |
| `Event`                       | `{ id, type, title, date, yearly, createdAt }`                                                                                        |
| `WishlistInput`               | `{ title: WishlistTitle, eventId?: uuid \| null, newEvent?: EventInput }`                                                             |
| `Wishlist`                    | `{ id, title, event: Event \| null, createdAt }`                                                                                      |
| `WishlistsResponse`           | `{ wishlists: Wishlist[] }` — ≤ 50                                                                                                    |
| `EventsResponse`              | `{ events: Event[] }` — ≤ 50                                                                                                          |
| `WishlistWishesResponse`      | `{ wishes: Wish[], nextCursor }` — `Wish` F2                                                                                          |
| `WishlistPoolWish`            | `Wish` F2 + `inWishlist: boolean`                                                                                                     |
| `WishlistPoolResponse`        | `{ wishes: WishlistPoolWish[], nextCursor }`                                                                                          |
| `AddWishesInput`              | `{ wishIds: uuid[] }` — 1…50 элементов; повтор — одно желание                                                                         |
| `WishWishlistsResponse`       | `{ wishlistIds: uuid[] }` — ≤ 50                                                                                                      |

`WishlistInput`:

- `eventId` — `null`, отсутствует или UUID события профиля актора. `null` и отсутствие — «без события».
- `newEvent` — событие создаётся и привязывается в той же транзакции (FR-030; R-10).
- `eventId` и `newEvent` вместе — `400`, `fields: [{ "path": "newEvent", "code": "custom" }]`.
- Ошибки полей `newEvent` — путь с префиксом: `newEvent.title`, `newEvent.date`.

`Event`, `Wishlist`:

- `id` — UUID; `createdAt` — ISO 8601, UTC, с миллисекундами и `Z`; `date` — `YYYY-MM-DD`.
- Полей `familyId`, `profileId`, `ownerProfileId`, `status`, данных о бронях нет.

`WishlistsResponse`, `EventsResponse` — `createdAt` по убыванию, при равенстве — `id` по убыванию (✅ Q-38, ✅ Q-43).

`WishlistWishesResponse` — ≤ 50 желаний (`WISHLIST_WISHES_PAGE_SIZE`) в порядке добавления; `nextCursor` — непрозрачная строка ≤ 32 символов или `null` (R-5).

`WishlistPoolResponse` — порядок, размер страницы и курсор W-1 F2 (`WISH_POOL_PAGE_SIZE`, ≤ 128 символов; F2, R-3).

## Роуты

| #    | Метод и путь                                   | `assertCan`                                     | Тело или query      | Успех                        | Ошибки                            | Требования                                    |
| ---- | ---------------------------------------------- | ----------------------------------------------- | ------------------- | ---------------------------- | --------------------------------- | --------------------------------------------- |
| L-1  | `GET /wishlists`                               | `wishlist.view`                                 | —                   | `200 WishlistsResponse`      | `401`, `403`                      | FR-002, FR-003, FR-007                        |
| L-2  | `POST /wishlists`                              | `wishlist.edit` (+ `event.edit` при `newEvent`) | `WishlistInput`     | `201 Wishlist`               | `400`, `401`, `403`, `404`, `409` | FR-001, FR-004…FR-006, FR-030, FR-035, FR-047 |
| L-3  | `GET /wishlists/:wishlistId`                   | `wishlist.view`                                 | —                   | `200 Wishlist`               | `400`, `401`, `403`, `404`        | FR-003, FR-040…FR-042                         |
| L-4  | `PUT /wishlists/:wishlistId`                   | `wishlist.edit` (+ `event.edit` при `newEvent`) | `WishlistInput`     | `200 Wishlist`               | `400`, `401`, `403`, `404`, `409` | FR-022, FR-023, FR-030, FR-034…FR-036, FR-047 |
| L-5  | `DELETE /wishlists/:wishlistId`                | `wishlist.edit`                                 | —                   | `204`                        | `400`, `401`, `403`, `404`        | FR-024…FR-027                                 |
| L-6  | `GET /wishlists/:wishlistId/wishes`            | `wishlist.view`                                 | query `{ cursor? }` | `200 WishlistWishesResponse` | `400`, `401`, `403`, `404`        | FR-013, FR-017…FR-019, FR-021                 |
| L-7  | `POST /wishlists/:wishlistId/wishes`           | `wishlist.edit`                                 | `AddWishesInput`    | `204`                        | `400`, `401`, `403`, `404`        | FR-008…FR-012, FR-014                         |
| L-8  | `DELETE /wishlists/:wishlistId/wishes/:wishId` | `wishlist.edit`                                 | —                   | `204`                        | `400`, `401`, `403`, `404`        | FR-009, FR-016, FR-027                        |
| L-9  | `GET /wishlists/:wishlistId/pool`              | `wishlist.view`, `wishPool.view`                | query `{ cursor? }` | `200 WishlistPoolResponse`   | `400`, `401`, `403`, `404`        | FR-020                                        |
| L-10 | `GET /wishes/:wishId/wishlists`                | `wishlist.view`, `wishPool.view`                | —                   | `200 WishWishlistsResponse`  | `400`, `401`, `403`, `404`        | FR-009                                        |
| EV-1 | `GET /events`                                  | `event.view`                                    | —                   | `200 EventsResponse`         | `401`, `403`                      | FR-028, FR-029                                |
| EV-2 | `POST /events`                                 | `event.edit`                                    | `EventInput`        | `201 Event`                  | `400`, `401`, `403`, `409`        | FR-028, FR-029, FR-031…FR-033                 |
| EV-3 | `GET /events/:eventId`                         | `event.view`                                    | —                   | `200 Event`                  | `400`, `401`, `403`, `404`        | FR-028, FR-040…FR-042                         |
| EV-4 | `PUT /events/:eventId`                         | `event.edit`                                    | `EventInput`        | `200 Event`                  | `400`, `401`, `403`, `404`        | FR-028, FR-031…FR-033                         |
| EV-5 | `DELETE /events/:eventId`                      | `event.edit`                                    | —                   | `204`                        | `400`, `401`, `403`, `404`        | FR-028, FR-037                                |

Уточнения:

- L-2: новый вишлист — в профиле актора; `createdAt` задаёт сервер (FR-001). При 50 вишлистах — `409 WISHLIST_LIMIT_REACHED`; при `newEvent` и 50 событиях — `409 EVENT_LIMIT_REACHED`. Отказ — ничего не создано (R-7, R-10).
- L-2, L-4: `eventId` вне профиля актора — `404`; вишлист не создан и не изменён (D-13, AC-13).
- L-2, L-4: разовое событие с датой раньше «сегодня» — `400`, `fields: [{ "path": "eventId", "code": "custom" }]`. В L-4 текущая привязка вишлиста этой проверки не проходит: изменение вишлиста с прошедшим событием принимается (FR-047; R-8).
- L-2, L-4, EV-2: `newEvent` или событие разовое с датой раньше «сегодня» — `400`, `fields: [{ "path": "newEvent.date" | "date", "code": "custom" }]` (FR-032).
- EV-4: дата разового события раньше «сегодня» отклоняется, только если дата изменилась или событие было ежегодным; иначе изменение принимается (Edge Cases; R-8).
- L-4: полная замена: без `eventId` и `newEvent` вишлист отвязывается от события. `createdAt` и место в списке не меняются (FR-023).
- L-5: вишлист и его состав удаляются; желания остаются (✅ Q-35). Подтверждение — на стороне web.
- EV-5: событие удаляется; у его вишлистов `event` становится `null` (✅ Q-34).
- L-6: желания, удалённые из пула, не показываются (FR-018). Курсор не декодируется или не целое > 0 — `400`, `fields: [{ "path": "cursor", "code": "invalid_format" }]`; длиннее 32 символов — `too_big`. Курсор проверяет схема query до обработчика.
- L-7: все `wishIds` ДОЛЖНЫ быть неудалёнными желаниями профиля актора; иначе `404`, вишлист не изменён (D-02, AC-12). Уже входящие — без изменений (FR-012). Новые — в конце, в порядке пула (FR-014; R-6).
- L-8: желание не в вишлисте, удалено или чужое — `404`.
- L-9: курсор и ошибки курсора — как W-1 F2. `inWishlist` — желание входит в этот вишлист (FR-020).
- L-10: `wishlistIds` — вишлисты актора, в которые входит неудалённое желание. Порядок не задан.
- Идентификаторы: в пути — не-UUID даёт `404` (C19); в теле (`wishIds`, `eventId`) — не-UUID даёт `400 VALIDATION_ERROR` схемы, несуществующий или чужой — `404` (`research.md`, R-2).
- Роуты с параметром пути: `400` — параметр длиннее 100 символов (ошибка маршрутизатора F1, `fields: []`) или невалидное тело и query; параметр не в формате UUID — `404`.
- `HEAD` для `GET`-роутов создаёт Fastify; поведение — как у `GET` без тела.

Примеры ошибок валидации:

| Запрос                                                                            | Ответ                                                        |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| L-2 `{ "title": "   " }`                                                          | `400`, `[{ "path": "title", "code": "too_small" }]`          |
| L-2 `{ "title": "A", "eventId": "<uuid>", "newEvent": { … } }`                    | `400`, `[{ "path": "newEvent", "code": "custom" }]`          |
| EV-2 `{ "type": "holiday", "title": "A", "date": "2027-01-01", "yearly": false }` | `400`, `[{ "path": "type", "code": "invalid_value" }]`       |
| EV-2 `{ "type": "custom", "title": "A", "date": "2027-02-29", "yearly": false }`  | `400`, `[{ "path": "date", "code": "invalid_format" }]`      |
| EV-2 `{ "type": "custom", "title": "A", "date": "2027-01-01" }`                   | `400`, `[{ "path": "yearly", "code": "invalid_type" }]`      |
| EV-2 разовое, `date` вчера в UTC−12                                               | `400`, `[{ "path": "date", "code": "custom" }]`              |
| L-7 `{ "wishIds": [] }`                                                           | `400`, `[{ "path": "wishIds", "code": "too_small" }]`        |
| L-7 `{ "wishIds": ["not-a-uuid"] }`                                               | `400`, `[{ "path": "wishIds.0", "code": "invalid_format" }]` |

## Изоляция

Записи `ISOLATION_COVERED_ROUTES` (`apps/api/src/test/isolation.ts`) — роуты с параметром пути и файлы с вызовом `expectIsolated`:

| Роут                                               | Файл теста                                 |
| -------------------------------------------------- | ------------------------------------------ |
| `GET /api/wishlists/:wishlistId`                   | `modules/wishlists/get.test.ts`            |
| `PUT /api/wishlists/:wishlistId`                   | `modules/wishlists/update.test.ts`         |
| `DELETE /api/wishlists/:wishlistId`                | `modules/wishlists/delete.test.ts`         |
| `GET /api/wishlists/:wishlistId/wishes`            | `modules/wishlists/wishes.test.ts`         |
| `POST /api/wishlists/:wishlistId/wishes`           | `modules/wishlists/add-wishes.test.ts`     |
| `DELETE /api/wishlists/:wishlistId/wishes/:wishId` | `modules/wishlists/remove-wish.test.ts`    |
| `GET /api/wishlists/:wishlistId/pool`              | `modules/wishlists/pool.test.ts`           |
| `GET /api/wishes/:wishId/wishlists`                | `modules/wishlists/wish-wishlists.test.ts` |
| `GET /api/events/:eventId`                         | `modules/events/get.test.ts`               |
| `PUT /api/events/:eventId`                         | `modules/events/update.test.ts`            |
| `DELETE /api/events/:eventId`                      | `modules/events/delete.test.ts`            |

- Запись и вызов `expectIsolated` — в той же задаче, что роут: иначе падает `route-coverage.test.ts`.
- L-8 проверяется с чужим `wishlistId` и с чужим `wishId` в своём вишлисте.
- Идентификаторы в теле — отдельными тестами: L-7 с чужим `wishId`, L-2 и L-4 с чужим `eventId` (R-22).

## Схемы `packages/shared`

Появятся в `packages/shared/src/events/` и `packages/shared/src/wishlists/`; реэкспорт — `packages/shared/src/index.ts`. Вносит `architect` первой задачей implement.

| Экспорт                                                                      | Назначение                                                |
| ---------------------------------------------------------------------------- | --------------------------------------------------------- |
| `EVENT_TYPES`, `eventTypeSchema`, `EventType`                                | Типы события (`events/schemas.ts`)                        |
| `EVENT_LIMIT`, `WISHLIST_LIMIT`                                              | `50`, `50` (D-17, D-15)                                   |
| `EVENT_DATE_MIN`, `EVENT_DATE_MAX`                                           | `'1900-01-01'`, `'2100-12-31'`                            |
| `eventTitleSchema`, `eventDateSchema`                                        | Поля `EventInput`                                         |
| `eventInputSchema`, `EventInput`                                             | Тело EV-2, EV-4; `newEvent` в L-2, L-4                    |
| `eventSchema`, `Event`, `eventsResponseSchema`, `EventsResponse`             | Ответы EV-1…EV-4; без `.transform()` (F2, R-13)           |
| `defaultYearly(type)`                                                        | Значение «ежегодное» по умолчанию для формы (FR-049; R-9) |
| `WISHLIST_WISHES_PAGE_SIZE`                                                  | `50`                                                      |
| `wishlistTitleSchema`, `wishlistInputSchema`, `WishlistInput`                | Тело L-2, L-4                                             |
| `wishlistSchema`, `Wishlist`, `wishlistsResponseSchema`, `WishlistsResponse` | Ответы L-1…L-4                                            |
| `wishlistWishesQuerySchema`, `wishlistWishesResponseSchema`                  | L-6: query `{ cursor?: string 1…32 }`, ответ              |
| `wishlistPoolResponseSchema`, `WishlistPoolResponse`                         | L-9; query — `wishPoolQuerySchema` F2                     |
| `addWishesInputSchema`, `AddWishesInput`                                     | Тело L-7                                                  |
| `wishWishlistsResponseSchema`, `WishWishlistsResponse`                       | L-10                                                      |
| `ERROR_CODES` (`auth/errors.ts`)                                             | + `WISHLIST_LIMIT_REACHED`, `EVENT_LIMIT_REACHED`         |

Проверки входа в API, а не в `packages/shared` (практика F1, F2):

- Параметры пути — `z.string()`, формат после прав (C19).
- Разбор курсора L-6 — `apps/api/src/modules/wishlists/cursor.ts`; L-9 — курсор F2.
- Правило «сегодня» в UTC−12 и правила D-16, D-18 — `apps/api/src/modules/events/dates.ts` (R-8): им нужны часы и текущая строка.

## Страницы web

| Путь                          | Доступ | Назначение                                                                                        | Сценарий спеки        |
| ----------------------------- | ------ | ------------------------------------------------------------------------------------------------- | --------------------- |
| `/wishlists`                  | Сессия | Список вишлистов с событием; «Создать вишлист»; пустое состояние                                  | User Story 1          |
| `/wishlists/new`              | Сессия | Форма вишлиста: название, выбор события, «Новое событие»                                          | User Story 1, 5       |
| `/wishlists/:wishlistId`      | Сессия | Вишлист: событие, желания, «Показать ещё», «Исключить», «Добавить желания», «Изменить», «Удалить» | User Story 1, 3, 4, 6 |
| `/wishlists/:wishlistId/edit` | Сессия | Изменение вишлиста                                                                                | User Story 4, 5       |
| `/wishlists/:wishlistId/add`  | Сессия | Пул для выбора: флажки, отметка «уже в вишлисте», «Показать ещё», «Добавить»                      | User Story 1, 6       |
| `/events`                     | Сессия | Список событий; «Создать событие», «Изменить», «Удалить»                                          | User Story 5          |
| `/events/new`                 | Сессия | Создание события                                                                                  | User Story 5          |
| `/events/:eventId/edit`       | Сессия | Изменение события                                                                                 | User Story 5          |
| `/wishes/:wishId` (F2)        | Сессия | + блок «Вишлисты»: флажок на каждый вишлист                                                       | User Story 3          |

- Навигация `Layout` по порядку: «Мои желания» (`/wishes`), «Мои вишлисты» (`/wishlists`), «События» (`/events`), затем пункты F1.
- Элемент списка вишлистов: название — ссылка на вишлист; событие — название и дата (`EventDate`, FR-003, FR-038).
- Желание в вишлисте: название — ссылка на `/wishes/:wishId`; цена (`Price`) и ссылка (`WishUrl`), если заданы (FR-017); «Исключить» без подтверждения: действие обратимо добавлением.
- Удаление вишлиста и события — `ConfirmDialog`; отмена не отправляет запрос. После удаления вишлиста — переход на `/wishlists`.
- `404` на страницах вишлиста и события — `errors.notFound` и ссылка на список.
- `409 WISHLIST_LIMIT_REACHED` и `409 EVENT_LIMIT_REACHED` — сообщение над формой (FR-004, FR-029).
- Форма вишлиста (`WishlistForm`):
  - Выбор события: «Без события», события актора из EV-1; разовые с датой раньше сегодняшней по календарю пользователя скрыты, кроме текущей привязки (FR-048).
  - «Новое событие» раскрывает поля `EventFields` внутри формы; отправляется `newEvent` (FR-030).
- Форма события (`EventForm`, поля `EventFields`): тип, название, дата (`<input type="date">`), «ежегодное».
  - «Ежегодное» по умолчанию — `defaultYearly(type)`; смена типа меняет признак, пока пользователь его не менял (FR-049).
  - Разовое событие с датой раньше сегодняшней по календарю пользователя отклоняется до запроса (FR-032).
- Пул для выбора: выбранные флажки отправляются одним L-7; отмеченные «уже в вишлисте» неактивны (FR-020). После L-7 — переход на вишлист.
  - Выбрано 50 желаний — остальные флажки неактивны, над списком сообщение `wishlists.add.selectionLimit`: L-7 принимает 1…50 `wishIds`.
- Желания вишлиста и пул для выбора: при склейке страниц интерфейс убирает повтор по `id` и оставляет последнее вхождение (FR-019; `research.md`, R-5).
- Блок «Вишлисты» на странице желания: L-1 и L-10; флажок отправляет L-7 с одним желанием или L-8 (R-14). Нет вишлистов — ссылка «Создать вишлист».

Ошибки полей формы:

| `fields[].path`           | `fields[].code`                          | Ключ i18n                                                                    |
| ------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------- |
| `title`                   | `too_small`                              | `wishlists.form.errors.titleRequired` или `events.form.errors.titleRequired` |
| `title`, `newEvent.title` | `too_big`                                | `errors.validation.too_big`                                                  |
| `title`, `newEvent.title` | `invalid_format`                         | `errors.validation.invalid_format`                                           |
| `newEvent.title`          | `too_small`                              | `events.form.errors.titleRequired`                                           |
| `date`, `newEvent.date`   | `custom`                                 | `events.form.errors.datePast`                                                |
| `date`, `newEvent.date`   | `invalid_format`, `too_small`, `too_big` | `events.form.errors.dateInvalid`                                             |
| `eventId`                 | `custom`                                 | `wishlists.form.errors.eventPast`                                            |
| Прочее                    | Прочее                                   | `fieldErrorKey(code)` F1                                                     |

Коды ошибок конверта:

| Код                      | Ключ i18n                     |
| ------------------------ | ----------------------------- |
| `WISHLIST_LIMIT_REACHED` | `errors.wishlistLimitReached` |
| `EVENT_LIMIT_REACHED`    | `errors.eventLimitReached`    |

## Ключи i18n

Новые ключи — в `ru.json` и `en.json` одновременно (C15, FR-046).

| Ключ                                                                                                                   | Назначение                                      |
| ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `nav.wishlists`, `nav.events`                                                                                          | Ссылки навигации                                |
| `wishlists.list.title`                                                                                                 | Заголовок `/wishlists`                          |
| `wishlists.list.create`                                                                                                | «Создать вишлист»                               |
| `wishlists.list.empty`                                                                                                 | Пустое состояние списка                         |
| `wishlists.new.title`, `wishlists.edit.title`                                                                          | Заголовки форм                                  |
| `wishlists.view.empty`                                                                                                 | Пустое состояние вишлиста                       |
| `wishlists.view.addWishes`                                                                                             | «Добавить желания из пула»                      |
| `wishlists.view.removeWish`                                                                                            | «Исключить»                                     |
| `wishlists.view.loadMore`                                                                                              | «Показать ещё»                                  |
| `wishlists.view.edit`, `wishlists.view.delete`, `wishlists.view.backToList`                                            | Действия страницы вишлиста                      |
| `wishlists.delete.confirmTitle`, `wishlists.delete.confirmText`, `wishlists.delete.confirm`, `wishlists.delete.cancel` | Диалог удаления                                 |
| `wishlists.add.title`                                                                                                  | Заголовок пула для выбора                       |
| `wishlists.add.inWishlist`                                                                                             | Отметка «уже в вишлисте»                        |
| `wishlists.add.submit`                                                                                                 | «Добавить»                                      |
| `wishlists.add.selectionLimit`                                                                                         | Выбрано 50 — больше за один раз нельзя          |
| `wishlists.form.title`                                                                                                 | Поле «Название»                                 |
| `wishlists.form.event`                                                                                                 | Поле «Событие»                                  |
| `wishlists.form.noEvent`                                                                                               | «Без события»                                   |
| `wishlists.form.newEvent`                                                                                              | «Новое событие»                                 |
| `wishlists.form.save`                                                                                                  | Сохранение                                      |
| `wishlists.form.errors.*`                                                                                              | Ошибки полей                                    |
| `wishlists.wishBlock.title`                                                                                            | Заголовок блока «Вишлисты» на странице желания  |
| `wishlists.wishBlock.empty`                                                                                            | Нет вишлистов: «Создать вишлист»                |
| `events.list.title`, `events.list.create`, `events.list.empty`                                                         | Страница событий                                |
| `events.new.title`, `events.edit.title`                                                                                | Заголовки форм                                  |
| `events.types.birthday`, `events.types.anniversary`, `events.types.custom`                                             | Типы события                                    |
| `events.yearly`                                                                                                        | Пометка «ежегодно» (FR-038)                     |
| `events.form.type`, `events.form.title`, `events.form.date`, `events.form.yearly`, `events.form.save`                  | Поля формы                                      |
| `events.form.errors.*`                                                                                                 | Ошибки полей                                    |
| `events.delete.confirmTitle`, `events.delete.confirmText`, `events.delete.confirm`, `events.delete.cancel`             | Диалог удаления: вишлисты останутся без события |
| `errors.wishlistLimitReached`, `errors.eventLimitReached`                                                              | Отказ по лимиту 50                              |

Таблица — минимальный состав. Ключ сверх неё добавляется в обе локали; изменение таблицы — через `architect`.
