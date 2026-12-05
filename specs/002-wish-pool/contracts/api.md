# API Contract: F2 · Пул желаний

Контракт фиксируется на шаге plan (конституция IV). Реализация — zod-схемы в `packages/shared/src/wishes/`, вносит `architect`.
Базовый путь — `/api`. Тела — JSON. Сессия — cookie Better Auth.

## Общие правила

Действуют «Общие правила» F1 (`specs/001-auth-family/contracts/api.md`): конверт ошибок, `400 VALIDATION_ERROR` с `fields`, `403 ORIGIN_NOT_ALLOWED`, `401 UNAUTHENTICATED`, `Cache-Control: no-store`, продление сессии, `500 INTERNAL_ERROR`. Ниже — только дополнения F2.

- Новых кодов ошибок нет: перечисление `ERROR_CODES` из 13 кодов не меняется.
- Лимитов частоты нет (`spec.md`, Assumptions); принятый риск — `research.md`, R-19.
- Все роуты — с сессией. Действие проверяет `assertCan`; поиск ограничен пулом актора `ownPool(actor)` (`research.md`, R-1).
- `404 NOT_FOUND` — один ответ для несуществующего, удалённого, чужого в семье, чужой семьи желания и `wishId` не в формате UUID (FR-029). Тело — только конверт: `{ "error": { "code": "NOT_FOUND", "message": "NOT_FOUND" } }`.
- Порядок отказов: `403 ORIGIN_NOT_ALLOWED` → `400` по телу и query-строке → `401` → `403 FORBIDDEN` → `404` (`research.md`, R-2).
- `403 FORBIDDEN` — отказ `assertCan`. В F2 обе роли имеют оба действия: ответ проверяется тестом с подменой `assertCan` (C19).
- `familyId`, `ownerProfileId` и прочие поля вне схемы в теле игнорируются: семья и владелец — только из актора.
- Ответы с желанием не содержат данных о бронях (FR-031, N-PRV-01; `research.md`, R-13).
- Система не обращается по `url` желания (FR-003).

## Типы

| Тип                | Поля и правила                                                                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `CurrencyCode`     | Код из `CURRENCY_CODES` — ISO 4217 List One без `XTS` и `XXX` (`research.md`, R-6)                                                        |
| `WishTitle`        | Строка; обрезка пробелов по краям; 1…200 (FR-006); без управляющих символов ASCII, иначе `invalid_format` (R-20)                          |
| `WishDescription`  | Строка; обрезка пробелов по краям; ≤ 2000 (FR-007); без управляющих символов ASCII, кроме `\t`, `\n`, `\r`, иначе `invalid_format` (R-20) |
| `WishUrl`          | Строка ≤ 2048; схема `http`/`https` с `://`; без пробелов по краям и управляющих символов ASCII; не меняется (FR-008; R-8)                |
| `WishPrice`        | Строка `^(0\|[1-9][0-9]*)(\.[0-9]{1,2})?$`, иначе `invalid_format`; затем значение ≤ 999 999 999, иначе `too_big` (FR-009; R-5)           |
| `WishInput`        | `{ title, description?, url?, price?, currency? }`                                                                                        |
| `Wish`             | `{ id, title, description, url, price, currency, createdAt }`                                                                             |
| `WishPoolResponse` | `{ wishes: Wish[], nextCursor }`                                                                                                          |

`WishInput`:

- `description`, `url`, `price`, `currency`: значение типа, `null`, пустая строка или поле отсутствует. Три последних варианта — «значения нет» (`research.md`, R-9).
- Пара: `price` и `currency` заданы вместе или обе пусты (FR-010).
- Нарушение пары — ошибка на пустом поле: `{ "path": "currency", "code": "custom" }` или `{ "path": "price", "code": "custom" }`.

`Wish`:

- `id` — UUID; `createdAt` — ISO 8601, UTC, с миллисекундами и `Z`.
- `description`, `url`, `price`, `currency` — значение или `null`; пустых строк нет.
- `price` — строка ровно с двумя знаками после точки: `"1500.00"`.
- Других полей нет: `ownerProfileId`, `familyId`, `deletedAt`, данных о бронях в ответе нет.

`WishPoolResponse`:

- `wishes` — ≤ 50 желаний (`WISH_POOL_PAGE_SIZE`), `createdAt` по убыванию, при равенстве — `id` по убыванию.
- `nextCursor` — непрозрачная строка ≤ 128 символов или `null`, если следующей страницы нет.

## Роуты

| #   | Метод и путь             | Действие `assertCan` | Тело или query      | Успех                  | Ошибки                     | Требования                     |
| --- | ------------------------ | -------------------- | ------------------- | ---------------------- | -------------------------- | ------------------------------ |
| W-1 | `GET /wishes`            | `wishPool.view`      | query `{ cursor? }` | `200 WishPoolResponse` | `400`, `401`, `403`        | FR-013, FR-014, FR-016, FR-017 |
| W-2 | `POST /wishes`           | `wishPool.edit`      | `WishInput`         | `201 Wish`             | `400`, `401`, `403`        | FR-001…FR-012, FR-033          |
| W-3 | `GET /wishes/:wishId`    | `wishPool.view`      | —                   | `200 Wish`             | `400`, `401`, `403`, `404` | FR-015, FR-027…FR-029          |
| W-4 | `PUT /wishes/:wishId`    | `wishPool.edit`      | `WishInput`         | `200 Wish`             | `400`, `401`, `403`, `404` | FR-020, FR-021, FR-025, FR-033 |
| W-5 | `DELETE /wishes/:wishId` | `wishPool.edit`      | —                   | `204`                  | `400`, `401`, `403`, `404` | FR-022…FR-025, FR-033          |

Уточнения:

- W-1: без `cursor` — первая страница. `cursor` не декодируется или содержит невалидные дату и UUID — `400 VALIDATION_ERROR`, `fields: [{ "path": "cursor", "code": "invalid_format" }]`; `cursor` длиннее 128 символов — `fields: [{ "path": "cursor", "code": "too_big" }]`.
- W-1: курсор проверяет схема query роута до обработчика (`research.md`, R-3): невалидный `cursor` — `400` и без сессии.
- W-1: следующая страница продолжает после желания, от которого выдан курсор, даже если оно удалено или после выдачи создавались другие желания (FR-017).
- W-1: прочие параметры query-строки игнорируются.
- W-2: новое желание — в пуле профиля актора; `createdAt` задаёт сервер (FR-005, ✅ Q-28).
- W-4: полная замена полей: отсутствующее необязательное поле очищается. `createdAt` и место в пуле не меняются (FR-021; `research.md`, R-10).
- W-4, W-5: удалённое желание — `404`; восстановления нет (FR-024).
- W-5: строка остаётся в БД с `deleted_at` (D-09, FR-023). Подтверждение — на стороне web («Страницы web»).
- W-4, W-5: условий о бронях нет (FR-025).
- W-3, W-4, W-5: `400` — `wishId` длиннее 100 символов (ошибка маршрутизатора F1: `VALIDATION_ERROR`, `fields: []`) или, для W-4, невалидное тело. `wishId` не в формате UUID — `404`.
- W-1…W-5: `403` — отказ `assertCan` (`FORBIDDEN`), для W-2, W-4, W-5 также `ORIGIN_NOT_ALLOWED`.
- `HEAD /wishes` и `HEAD /wishes/:wishId` создаёт Fastify для `GET`; поведение — как у `GET` без тела.

Примеры ошибок валидации:

| Тело W-2                                                     | `fields`                                            |
| ------------------------------------------------------------ | --------------------------------------------------- |
| `{ "title": "   " }`                                         | `[{ "path": "title", "code": "too_small" }]`        |
| `{ "title": "A", "url": "ftp://example.test" }`              | `[{ "path": "url", "code": "invalid_format" }]`     |
| `{ "title": "A\u0000" }`                                     | `[{ "path": "title", "code": "invalid_format" }]`   |
| `{ "title": "A", "price": "10" }`                            | `[{ "path": "currency", "code": "custom" }]`        |
| `{ "title": "A", "price": "10", "currency": "usd" }`         | `[{ "path": "currency", "code": "invalid_value" }]` |
| `{ "title": "A", "price": "1.005", "currency": "USD" }`      | `[{ "path": "price", "code": "invalid_format" }]`   |
| `{ "title": "A", "price": "1000000000", "currency": "USD" }` | `[{ "path": "price", "code": "too_big" }]`          |

## Схемы `packages/shared`

Появятся в `packages/shared/src/wishes/`; реэкспорт — `packages/shared/src/index.ts`. Вносит `architect` первой задачей implement.

| Экспорт                                                                        | Назначение                                                              |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| `CURRENCY_CODES`, `currencyCodeSchema`, `CurrencyCode`                         | Список ISO 4217 и схема `CurrencyCode` (`currencies.ts`)                |
| `WISH_POOL_PAGE_SIZE`                                                          | `50`                                                                    |
| `wishTitleSchema`, `wishDescriptionSchema`, `wishUrlSchema`, `wishPriceSchema` | Поля `WishInput`                                                        |
| `wishInputSchema`, `WishInput`                                                 | Тело W-2, W-4; входной тип — `z.input`, результат — `z.output`          |
| `wishSchema`, `Wish`                                                           | Ответ W-2…W-4; без `.transform()` (`research.md`, R-13)                 |
| `wishPoolQuerySchema`, `WishPoolQuery`                                         | Query W-1: `{ cursor?: string 1…128 }`; содержимое курсора не проверяет |
| `wishPoolResponseSchema`, `WishPoolResponse`                                   | Ответ W-1                                                               |

Принятая практика F1 (E-5, E-8): часть проверок входа — в API, а не в `packages/shared`.

- Схема параметра `wishId` — в API: `z.string()`, формат проверяется после прав (C19).
- Разбор курсора — в API (`apps/api/src/modules/wishes/cursor.ts`): для клиента курсор непрозрачен. Схема query роута — `wishPoolQuerySchema` с проверкой `decodeCursor` на поле `cursor` (`research.md`, R-3).

## Страницы web

| Путь                   | Доступ | Назначение                                                       | Сценарий спеки  |
| ---------------------- | ------ | ---------------------------------------------------------------- | --------------- |
| `/wishes`              | Сессия | Пул: список, «Создать желание», «Показать ещё», пустое состояние | User Story 1, 5 |
| `/wishes/new`          | Сессия | Создание желания                                                 | User Story 1    |
| `/wishes/:wishId`      | Сессия | Все поля желания; «Изменить», «Удалить» с подтверждением         | User Story 3, 4 |
| `/wishes/:wishId/edit` | Сессия | Изменение желания                                                | User Story 3    |

- В навигации `Layout` — ссылка «Мои желания» на `/wishes`, первой. Страница `/` F1 не меняется.
- Элемент пула: название — ссылка на `/wishes/:wishId`; цена с валютой и ссылка — если заданы (FR-014). Изменение и удаление — 2 действия из пула (SC-002).
- Желание `404` на `/wishes/:wishId` и `/wishes/:wishId/edit` — текст `errors.notFound` и ссылка на пул.
- Удаление — через `ConfirmDialog`; отмена не отправляет W-5 (FR-022). После удаления — переход на `/wishes`.
- Форма создания и изменения (`WishForm`): поля `title`, `description`, `url`, `price`, `currency`.
  - `currency` — список из `CURRENCY_CODES`, первый пункт пустой и выбран по умолчанию (FR-011, ✅ Q-24). Подпись пункта — `<код> — <название из Intl.DisplayNames>`.
  - `price`: до проверки и запроса удаляются пробелы, запятая заменяется точкой.
  - Во всех полях до проверки и запроса обрезаются пробелы по краям, включая `url`: вставленная ссылка с пробелом не даёт ошибки. API ссылку с пробелами по краям отклоняет (`research.md`, R-8).
  - Проверка формы — `wishInputSchema` до запроса; ошибки сервера — по `fields` конверта.
- Цена в пуле и на странице желания — компонент `Price` (`research.md`, R-7).
- Ссылка желания — `<a href target="_blank" rel="noopener noreferrer">`; `href` — только для схемы `http:`/`https:` (`research.md`, R-8).

Ошибки полей формы:

| `fields[].path` | `fields[].code`  | Ключ i18n                             |
| --------------- | ---------------- | ------------------------------------- |
| `title`         | `too_small`      | `wishes.form.errors.titleRequired`    |
| `title`         | `too_big`        | `errors.validation.too_big`           |
| `title`         | `invalid_format` | `errors.validation.invalid_format`    |
| `description`   | `too_big`        | `errors.validation.too_big`           |
| `description`   | `invalid_format` | `errors.validation.invalid_format`    |
| `url`           | `invalid_format` | `wishes.form.errors.urlInvalid`       |
| `url`           | `too_big`        | `errors.validation.too_big`           |
| `price`         | `invalid_format` | `wishes.form.errors.priceInvalid`     |
| `price`         | `too_big`        | `wishes.form.errors.priceTooBig`      |
| `price`         | `custom`         | `wishes.form.errors.priceRequired`    |
| `currency`      | `custom`         | `wishes.form.errors.currencyRequired` |
| `currency`      | `invalid_value`  | `wishes.form.errors.currencyInvalid`  |
| Прочее          | Прочее           | `fieldErrorKey(code)` F1              |

## Ключи i18n

Новые ключи — в `ru.json` и `en.json` одновременно (C15, FR-032).

| Ключ                         | Назначение                                  |
| ---------------------------- | ------------------------------------------- |
| `nav.wishes`                 | Ссылка «Мои желания»                        |
| `wishes.pool.title`          | Заголовок `/wishes`                         |
| `wishes.pool.create`         | Действие «Создать желание»                  |
| `wishes.pool.empty`          | Текст пустого состояния                     |
| `wishes.pool.loadMore`       | «Показать ещё»                              |
| `wishes.new.title`           | Заголовок `/wishes/new`                     |
| `wishes.edit.title`          | Заголовок `/wishes/:wishId/edit`            |
| `wishes.view.edit`           | Действие «Изменить»                         |
| `wishes.view.delete`         | Действие «Удалить»                          |
| `wishes.view.backToPool`     | Ссылка на пул                               |
| `wishes.delete.confirmTitle` | Заголовок диалога удаления                  |
| `wishes.delete.confirmText`  | Текст диалога: восстановления нет           |
| `wishes.delete.confirm`      | Кнопка подтверждения                        |
| `wishes.delete.cancel`       | Кнопка отмены                               |
| `wishes.form.title`          | Поле «Название»                             |
| `wishes.form.description`    | Поле «Описание»                             |
| `wishes.form.url`            | Поле «Ссылка»                               |
| `wishes.form.price`          | Поле «Цена»                                 |
| `wishes.form.currency`       | Поле «Валюта»                               |
| `wishes.form.currencyNone`   | Пустой пункт списка валют                   |
| `wishes.form.save`           | Кнопка сохранения                           |
| `wishes.form.errors.*`       | Ошибки полей — таблица «Ошибки полей формы» |

Таблица — минимальный состав. Ключ сверх неё добавляется в обе локали; изменение таблицы — через `architect`.
