# API Contract: F3 · Разбор ссылок

Контракт фиксируется на шаге plan (конституция IV). Реализация — zod-схемы в `packages/shared/src/wishes/`; внесены `architect` первой задачей после контрактного теста библиотек (`tasks.md`).
Базовый путь — `/api`. Тела — JSON. Сессия — cookie Better Auth.

## Общие правила

Действуют «Общие правила» F1 (`specs/001-auth-family/contracts/api.md`) и F2 (`specs/002-wish-pool/contracts/api.md`). Ниже — только дополнения F3.

- Новых кодов ошибок нет: перечисление `ERROR_CODES` из 13 кодов не меняется. Сбой разбора — не ошибка API: `200` с `{ "status": "failed" }` (`research.md`, R-4).
- Новый лимит частоты: W-6 — 30 / мин на пользователя, `429 RATE_LIMITED` с `Retry-After` (`research.md`, R-3).
- W-6 проверяет действие `wishPool.edit` через `assertCan` до любого исходящего запроса и DNS-запроса (C12, C19, FR-038, FR-039).
- W-6 не читает и не пишет БД; результат разбора не хранится (FR-008).
- W-2 и W-4 по-прежнему не обращаются по `url` и `imageUrl` (FR-010, FR-003 F2).
- Ответы W-6 и ответы с желанием не содержат данных о бронях (FR-041, C13, N-PRV-01).
- Внешние страницы загружает только SSRF-клиент `apps/api/src/outbound/safe-fetch.ts` (конституция V; `research.md`, R-6…R-12).

## Типы

Типы F2 (`CurrencyCode`, `WishTitle`, `WishDescription`, `WishUrl`, `WishPrice`) не меняются.

| Тип                | Поля и правила                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ParseStatus`      | `"not_parsed"` \| `"success"` \| `"partial"` \| `"failed"` (`research.md`, R-5)                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `ParseOutcome`     | `"success"` \| `"partial"` \| `"failed"` — исход W-6 (R-4)                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `WishImageUrl`     | Строка ≤ 2048; без пробелов по краям и управляющих символов ASCII; начинается с `https://` без учёта регистра; разбирается `new URL()`; схема `https:`; без имени пользователя и пароля; порт пуст; хост — по `URL.hostname` после приведения WHATWG: правила имени `research.md`, R-6, целиком (без завершающей точки, есть точка, не `localhost`, не `*.localhost`, `*.local`, `*.internal`) и не адрес IPv4/IPv6. Нарушение — `invalid_format`, длина — `too_big`; значение не меняется (R-17) |
| `WishStore`        | Строка; обрезка пробелов по краям; 1…100 (R-16); без управляющих символов ASCII, иначе `invalid_format`                                                                                                                                                                                                                                                                                                                                                                                           |
| `WishInput`        | `{ title, description?, url?, price?, currency?, imageUrl?, store?, parseStatus? }`                                                                                                                                                                                                                                                                                                                                                                                                               |
| `Wish`             | `{ id, title, description, url, price, currency, imageUrl, store, parseStatus, createdAt }`                                                                                                                                                                                                                                                                                                                                                                                                       |
| `LinkParseRequest` | `{ url }` — `url` по правилам `WishUrl`, обязателен и не пуст                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `LinkParseResult`  | `LinkParseFound` \| `LinkParseFailed`                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `LinkParseFound`   | `{ status: "success" \| "partial", title, price, currency, imageUrl, store }`                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `LinkParseFailed`  | `{ status: "failed" }` — других полей нет                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

`WishInput`, дополнения F3:

- `imageUrl`, `store`: значение типа, `null`, пустая строка или поле отсутствует. Три последних варианта — «значения нет» (F2, R-9).
- `store`: строка из одних пробелов после обрезки — `null`, как описание F2 (F2 R-9). Сама `wishStoreSchema` такую строку отклоняет: `"   "` → `too_small`.
- `parseStatus`: значение типа, `null` или поле отсутствует; два последних — `not_parsed`. Пустая строка и значение вне типа — `invalid_value`.
- Нарушены оба правила `parseStatus` таблицы ниже — одна ошибка `custom` на `parseStatus`.
- Согласованность — ошибка `custom` на поле с лишним значением (`research.md`, R-18):

| Условие                                                     | `fields[].path` |
| ----------------------------------------------------------- | --------------- |
| `url` пуст, `imageUrl` задан                                | `imageUrl`      |
| `url` пуст, `store` задан                                   | `store`         |
| `url` пуст, `parseStatus` ≠ `not_parsed`                    | `parseStatus`   |
| `imageUrl` задан, `parseStatus` не `success` и не `partial` | `parseStatus`   |

`Wish`, дополнения F3:

- `imageUrl`, `store` — значение или `null`; пустых строк нет. `parseStatus` — всегда задан.
- Желание F2 после миграции: `imageUrl: null`, `store: null`, `parseStatus: "not_parsed"` (FR-020).
- Других полей нет: данных о бронях в ответе нет (FR-041).

`LinkParseFound`:

- `title` — `WishTitle` или `null`; ≤ 200 символов после санитизации (FR-022, FR-023).
- `price`, `currency` — оба заданы или оба `null` (FR-024). `price` — в формате `WishPrice` F2 без нормализации к двум знакам: `"1999"`, `"1999.9"`.
- `imageUrl` — `WishImageUrl` или `null` (FR-025).
- `store` — `WishStore`, задан всегда (FR-013, R-16).
- `status: "success"` — `title` и `imageUrl` заданы; `"partial"` — иначе, но задано хотя бы одно из `title`, пары `price` + `currency`, `imageUrl` (R-4).
- Значения — только текст: без тегов HTML, управляющих символов и символов направления текста (FR-022, R-15).

## Роуты

| #   | Метод и путь             | Действие `assertCan` | Тело или query      | Успех                  | Ошибки                     | Требования                              |
| --- | ------------------------ | -------------------- | ------------------- | ---------------------- | -------------------------- | --------------------------------------- |
| W-1 | `GET /wishes`            | `wishPool.view`      | query `{ cursor? }` | `200 WishPoolResponse` | Как F2                     | F2; `Wish` с полями F3 (FR-016, FR-020) |
| W-2 | `POST /wishes`           | `wishPool.edit`      | `WishInput`         | `201 Wish`             | Как F2                     | F2; FR-009…FR-012, FR-015               |
| W-3 | `GET /wishes/:wishId`    | `wishPool.view`      | —                   | `200 Wish`             | Как F2                     | F2; FR-016, FR-020                      |
| W-4 | `PUT /wishes/:wishId`    | `wishPool.edit`      | `WishInput`         | `200 Wish`             | Как F2                     | F2; FR-002, FR-011…FR-015               |
| W-5 | `DELETE /wishes/:wishId` | `wishPool.edit`      | —                   | `204`                  | Как F2                     | F2, без изменений                       |
| W-6 | `POST /wishes/parse`     | `wishPool.edit`      | `LinkParseRequest`  | `200 LinkParseResult`  | `400`, `401`, `403`, `429` | FR-001, FR-021…FR-040, FR-043…FR-045    |

Уточнения:

- W-6: порядок отказов — `403 ORIGIN_NOT_ALLOWED` → `400` по телу → `429 RATE_LIMITED` → `401 UNAUTHENTICATED` → `403 FORBIDDEN` (`research.md`, R-2). До прохождения всех проверок отказа исходящих и DNS-запросов нет; разбор сверх предела одновременных разборов (FR-045) — тоже без них.
- W-6: `403` — отказ `assertCan` (`FORBIDDEN`) или `Origin` (`ORIGIN_NOT_ALLOWED`). В F3 обе роли имеют `wishPool.edit`: ответ `FORBIDDEN` проверяется тестом с подменой `assertCan` (C19).
- W-6: параметра пути нет — записи в `ISOLATION_COVERED_ROUTES` нет. Роут не читает данных семьи (R-2).
- W-6: тело больше 8 КБ — `400 VALIDATION_ERROR`, `fields: []`. `url`: пустая строка — `too_small`; нет поля или не строка — `invalid_type`; нарушает `WishUrl` — `invalid_format` или `too_big`. Ответ — `400`, `fields: [{ "path": "url", … }]`; разбора нет (Edge Cases спеки).
- W-6: ссылка проходит `WishUrl`, но не загружается (порт вне 80/443, `user:pass@`, запрещённый адрес) — `200 { "status": "failed" }`, не `400` (FR-027…FR-029).
- W-6: правило `status` варианта `LinkParseFound` проверяет `linkParseResultSchema` (`superRefine`, ошибка `custom` на поле `status`): `success` — заданы `title` и `imageUrl`; `partial` — задано хотя бы одно из `title`, пары `price` + `currency`, `imageUrl`, но не `title` и `imageUrl` вместе. Схема общая для API и web: web отклоняет несогласованный ответ как сбой разбора (`research.md`, R-4).
- W-6: ответ на любой сбой — ровно `{ "status": "failed" }`; тело одинаково для заблокированного адреса, таймаута, не-HTML, страницы > 2 МБ и страницы без метаданных (FR-027, SC-004). Причина — только в журнале (FR-043).
- W-6: ответ — не позже 6 с от приёма запроса, включая сбой, с запасным разбором — не позже 26 с (FR-037, FR-050). Формат ответа тот же. Разбор сверх предела одновременных разборов процесса — сразу `{ "status": "failed" }` (`research.md`, R-3).
- W-6: `429` счётчик увеличивают все запросы, прошедшие проверку тела, включая `401` и `403`; ключ — пользователь, без сессии — адрес клиента (R-3).
- W-6: ответ — `Cache-Control: no-store` (F1, «Общие правила»).
- W-6: заголовок `Accept-Language` запроса передаётся странице по правилу R-11; cookie и прочие заголовки — нет (FR-036).
- W-6: поля тела вне схемы игнорируются.
- W-2, W-4: значения `imageUrl`, `store`, `parseStatus` присылает клиент; происхождение из W-6 API не проверяет (✅ Q-34; `research.md`, R-5, R-17).
- W-4: полная замена (F2 R-10): отсутствующие `imageUrl`, `store` очищаются, `parseStatus` становится `not_parsed`.
- W-2, W-4: значение `imageUrl` хранится и отдаётся как пришло.
- `WishImageUrl`: префикс `https://` без учёта регистра обязателен — согласовано с `wish_image_url_check` (`data-model.md`). `https:img.test/a` и `https:\img.test/a` `new URL()` принимает, браузер разрешает их иначе — `invalid_format`.
- Роуты F4 L-6 `GET /wishlists/:wishlistId/wishes` и L-9 `GET /wishlists/:wishlistId/pool` (`specs/003-wishlists/contracts/api.md`) отдают желания по `wishSchema` с полями `imageUrl`, `store`, `parseStatus`: `wishlistWishesResponseSchema` и `wishlistPoolWishSchema` построены на `wishSchema`. Схемы `packages/shared` не меняются (FR-049; `research.md`, R-29).
- `isAllowedHostName` проверяет только правила имени R-6; адрес IP отклоняют SSRF-клиент (R-7) и `isAllowedImageUrl` (R-17).

Примеры ошибок валидации:

| Тело                                                                                                                  | Роут | `fields`                                                                                  |
| --------------------------------------------------------------------------------------------------------------------- | ---- | ----------------------------------------------------------------------------------------- |
| `{ "url": "" }`                                                                                                       | W-6  | `[{ "path": "url", "code": "too_small" }]`                                                |
| `{ "url": "ftp://example.test" }`                                                                                     | W-6  | `[{ "path": "url", "code": "invalid_format" }]`                                           |
| `{ "title": "A", "url": "https://shop.test/1", "imageUrl": "http://img.test/a.png", "parseStatus": "success" }`       | W-2  | `[{ "path": "imageUrl", "code": "invalid_format" }]`                                      |
| `{ "title": "A", "url": "https://shop.test/1", "imageUrl": "https://10.0.0.1/a.png", "parseStatus": "success" }`      | W-2  | `[{ "path": "imageUrl", "code": "invalid_format" }]`                                      |
| `{ "title": "A", "url": "https://shop.test/1", "imageUrl": "https://0x7f000001/a.png", "parseStatus": "success" }`    | W-2  | `[{ "path": "imageUrl", "code": "invalid_format" }]`                                      |
| `{ "title": "A", "url": "https://shop.test/1", "imageUrl": "https://localhost./a.png", "parseStatus": "success" }`    | W-2  | `[{ "path": "imageUrl", "code": "invalid_format" }]`                                      |
| `{ "title": "A", "url": "https://shop.test/1", "imageUrl": "https://router.local./a.png", "parseStatus": "success" }` | W-2  | `[{ "path": "imageUrl", "code": "invalid_format" }]`                                      |
| `{ "title": "A", "imageUrl": "https://img.test/a.png", "parseStatus": "success" }`                                    | W-2  | `[{ "path": "imageUrl", "code": "custom" }, { "path": "parseStatus", "code": "custom" }]` |
| `{ "title": "A", "store": "Shop" }`                                                                                   | W-2  | `[{ "path": "store", "code": "custom" }]`                                                 |
| `{ "title": "A", "url": "https://shop.test/1", "imageUrl": "https://img.test/a.png" }`                                | W-2  | `[{ "path": "parseStatus", "code": "custom" }]`                                           |
| `{ "title": "A", "url": "https://shop.test/1", "parseStatus": "ok" }`                                                 | W-2  | `[{ "path": "parseStatus", "code": "invalid_value" }]`                                    |
| `{ "title": "A", "url": "https://shop.test/1", "store": "<101 символ>" }`                                             | W-2  | `[{ "path": "store", "code": "too_big" }]`                                                |

Пример ответа W-6:

```json
{
  "status": "success",
  "title": "Наушники Sony WH-1000XM6",
  "price": "34990",
  "currency": "RUB",
  "imageUrl": "https://cdn.shop.test/img/wh1000xm6.jpg",
  "store": "Shop"
}
```

## Схемы `packages/shared`

Находятся в `packages/shared/src/wishes/`; реэкспорт — `packages/shared/src/index.ts`. Внесены `architect` первой задачей после контрактного теста библиотек.

| Экспорт                                              | Назначение                                                                                                                                                |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PARSE_STATUSES`, `parseStatusSchema`, `ParseStatus` | Состояние разбора желания (`schemas.ts`)                                                                                                                  |
| `WISH_STORE_MAX_LENGTH`                              | `100`                                                                                                                                                     |
| `wishImageUrlSchema`, `wishStoreSchema`              | Поля `WishInput` и `LinkParseFound`                                                                                                                       |
| `isAllowedHostName`, `isAllowedImageUrl`             | Правила имени R-6 и проверка `WishImageUrl` без zod: их вызывают SSRF-клиент и разбор API (R-6, R-15) и web; без модулей Node (`node:net` в браузере нет) |
| `wishInputSchema`, `WishInput`                       | Тело W-2, W-4 с полями F3 и правилами согласованности                                                                                                     |
| `wishSchema`, `Wish`                                 | Ответ W-1…W-4 с полями F3; без `.transform()` (F2 R-13)                                                                                                   |
| `linkParseRequestSchema`, `LinkParseRequest`         | Тело W-6 (`link-parse.ts`)                                                                                                                                |
| `linkParseResultSchema`, `LinkParseResult`           | Ответ W-6: `z.discriminatedUnion('status', …)`; без `.transform()`                                                                                        |

- Разбор страницы, список запрещённых адресов и проверка адреса ссылки — в API (`apps/api/src/outbound/`, `apps/api/src/modules/link-parse/`): для клиента это не контракт.
- Изменение `wishSchema` — изменение контракта F2: тесты `packages/shared` и API, проверяющие набор полей `Wish`, обновляются в той же задаче.

## Страницы web

Пути F2 и F4 не меняются. Изменения:

| Компонент или путь                                   | Изменение                                                                                                                                                                           | Сценарий спеки     |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `WishForm` (`/wishes/new`, `/wishes/:wishId/edit`)   | Разбор при фиксации ссылки (R-21); индикатор и сообщение; миниатюра и «Убрать картинку»; поле «Магазин»; ссылка — первое поле; порядок валют (R-27); дополнение схемы ссылки (R-26) | User Story 1, 3, 4 |
| `/wishes` (`PoolPage`)                               | Миниатюра 64 × 64 или заглушка, магазин; ленивая загрузка картинок                                                                                                                  | User Story 3       |
| `/wishes/:wishId` (`WishPage`)                       | Картинка до 240 px, магазин                                                                                                                                                         | User Story 3       |
| `/wishlists/:wishlistId` (`WishlistPage`, F4)        | Как строка пула `/wishes`: миниатюра 64 × 64 или заглушка, магазин под названием; ленивая загрузка картинок (FR-049, R-29)                                                          | User Story 3       |
| `/wishlists/:wishlistId/add` (`WishlistAddPage`, F4) | Без изменений: флажок и название, без картинки и магазина (FR-049, R-29)                                                                                                            | User Story 3       |

- Картинка — компонент `WishImage`: `alt=""`, `referrerpolicy="no-referrer"`, `decoding="async"`, `width`/`height`; в пуле и на странице вишлиста — `loading="lazy"`. Ошибка загрузки — заглушка (FR-017…FR-019, FR-049; `research.md`, R-22).
- `WishlistPage`: строка желания — `WishImage` с теми же параметрами и классом миниатюры, что в `PoolPage`, магазин — тем же классом строки; стили пула переиспользуются. Кнопка «Исключить» F4 остаётся в строке, на 360 px — под сведениями (ADR-018; FR-049; `research.md`, R-29).
- `WishForm`:
  - Порядок полей — `url`, `title`, `description`, `price`, `currency`, `store`; область `role="status"` и миниатюра — сразу после `url`. Фокус на первое поле с ошибкой — по этому порядку (FR-047, N-UX-02). Изменение F2: там `title`, `description`, `url`, `price`, `currency` (`research.md`, R-27).
  - Список `currency` — пустой пункт (выбран по умолчанию), `EUR`, `USD`, затем остальные коды `CURRENCY_CODES` по алфавиту; каждый код — один пункт; подпись пункта — по F2 (FR-048). Изменение F2: там порядок `CURRENCY_CODES` (`research.md`, R-27).
  - Поле «Магазин» — `store`, `maxLength` 100; недоступно при пустой ссылке (FR-012, FR-015).
  - Поля адреса картинки нет (✅ Q-34). Найденная картинка — миниатюрой; кнопка «Убрать картинку» очищает `imageUrl`, `parseStatus` не меняет; после неё фокус — на поле `title` (FR-011; `research.md`, R-22).
  - Фиксация ссылки — при вставке, потере фокуса полем ссылки и отправке формы (R-21).
  - Дополнение схемы при фиксации (FR-046; `research.md`, R-26): пробелы по краям обрезаются, обрезанное значение пишется в поле при каждой фиксации. Значение без схемы дополняется `https://`, начинающееся с `//` — `https:`; дополненное значение пишется в поле, отправляется в W-6 и W-2/W-4. Не дополняются: пустое значение; значение со схемой `^[a-z][a-z0-9+-]*:/i`, включая `localhost:3000/x`, `shop:8080/x`; значение с ведущим `/` или `\`, кроме `//` и третьего символа не `/` и не `\`; значение с `@` до первого `/`, `?`, `#` после ведущих `//`; значение, у которого дополненный URL по WHATWG URL не разбирается или содержит имя пользователя или пароль. Недополненное значение проверяется по FR-008 F2 как есть. Длина 2048 (FR-008 F2) проверяется после дополнения. API ссылку не дополняет.
  - Индикатор разбора и сообщение о сбое — одна область `role="status"`; поля и кнопка сохранения доступны во время разбора (FR-005, SC-012).
  - Ответ W-6 после успешного сохранения (W-2/W-4), после следующей фиксации ссылки или после ухода со страницы отбрасывается; запрос отменяется (FR-006). Неудачная отправка (ошибка проверки, `400`, сетевой сбой) разбор не отменяет: его ответ заполняет пустые поля (R-21).
  - `429`, `401`, сетевой сбой W-6 — то же сообщение о сбое (FR-040).
  - Форма изменения отправляет `imageUrl`, `store`, `parseStatus` текущего состояния; без смены ссылки — значения желания (✅ Q-32).
- Клиент API: `ApiFetchInit` получает `signal` — отмена W-6 (`apps/web/src/api/client.ts`).

Ошибки полей формы, дополнения к таблице F2:

| `fields[].path` | `fields[].code`  | Ключ i18n                          |
| --------------- | ---------------- | ---------------------------------- |
| `store`         | `too_big`        | `errors.validation.too_big`        |
| `store`         | `invalid_format` | `errors.validation.invalid_format` |
| `store`         | `custom`         | `errors.generic`                   |
| `imageUrl`      | Любой            | `errors.generic`                   |
| `parseStatus`   | Любой            | `errors.generic`                   |

`imageUrl` и `parseStatus` пользователь не вводит: ошибка по ним — ошибка формы, а не поля.

## Ключи i18n

Новые ключи — в `ru.json` и `en.json` одновременно (C15, FR-042).

| Ключ                      | Назначение                           |
| ------------------------- | ------------------------------------ |
| `wishes.form.store`       | Поле «Магазин»                       |
| `wishes.form.image`       | Подпись миниатюры в форме            |
| `wishes.form.removeImage` | Кнопка «Убрать картинку»             |
| `wishes.form.parsing`     | Индикатор «Заполняем по ссылке…»     |
| `wishes.form.parseFailed` | Сбой разбора: заполните поля вручную |
| `wishes.view.store`       | Подпись магазина на странице желания |

Таблица — минимальный состав. Ключ сверх неё добавляется в обе локали; изменение таблицы — через `architect`.
