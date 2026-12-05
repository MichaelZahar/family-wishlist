# Data Model: F2 · Пул желаний

Основа: `docs/domain-model.md` (Wish, D-01, D-09; ✅ Q-23, Q-25, Q-26), `research.md`. Источник истины — Drizzle-схема `apps/api/src/db/schema/wish.ts` и миграция `apps/api/drizzle/0001_*.sql`.
Идентификаторы — `uuid`. Время — `timestamptz`.

## `wish`

| Поле               | Тип                          | Правила                                                                   |
| ------------------ | ---------------------------- | ------------------------------------------------------------------------- |
| `id`               | uuid, PK                     | `DEFAULT gen_random_uuid()`                                               |
| `family_id`        | uuid, FK → `organization.id` | NOT NULL (D-01, C5); `ON DELETE CASCADE`                                  |
| `owner_profile_id` | uuid, FK → `profile.id`      | NOT NULL; владелец пула; `ON DELETE CASCADE`                              |
| `title`            | text                         | NOT NULL; 1…200 после обрезки пробелов (FR-006)                           |
| `description`      | text, NULL                   | ≤ 2000 (FR-007); пустое значение хранится как NULL                        |
| `url`              | text, NULL                   | `http`/`https`, ≤ 2048 (FR-008); хранится как пришло (`research.md`, R-8) |
| `price`            | numeric(11, 2), NULL         | 0…999 999 999 (FR-009)                                                    |
| `currency`         | text, NULL                   | Код ISO 4217 из `CURRENCY_CODES` (FR-011)                                 |
| `created_at`       | timestamptz(3)               | NOT NULL, `DEFAULT now()`; порядок пула (✅ Q-29, `research.md`, R-4)     |
| `deleted_at`       | timestamptz, NULL            | Момент удаления (D-09)                                                    |

Полей `kind` (✅ Q-23), `status` (✅ Q-26), `image_url`, `store`, `parse_status` (✅ Q-25), приоритета (✅ Q-11) нет. `updated_at` нет: требования нет.

Ограничения БД — второй рубеж после zod-схемы `packages/shared`:

| Ограничение                 | Условие                                                              | Требование |
| --------------------------- | -------------------------------------------------------------------- | ---------- |
| `wish_title_check`          | `char_length(title) BETWEEN 1 AND 200 AND title = btrim(title)`      | FR-006     |
| `wish_description_check`    | `description IS NULL OR char_length(description) BETWEEN 1 AND 2000` | FR-007     |
| `wish_url_check`            | `url IS NULL OR (char_length(url) <= 2048 AND url ~* '^https?://')`  | FR-008     |
| `wish_price_check`          | `price IS NULL OR price BETWEEN 0 AND 999999999`                     | FR-009     |
| `wish_price_currency_check` | `(price IS NULL) = (currency IS NULL)`                               | FR-010     |
| `wish_currency_check`       | `currency IS NULL OR currency ~ '^[A-Z]{3}$'`                        | FR-011     |

- `char_length` считает кодовые точки, zod — единицы UTF-16. Для любой строки число кодовых точек ≤ числа единиц UTF-16: ограничение БД не отклоняет значение, принятое схемой.
- Полный список валют БД не проверяет: список меняется правкой `packages/shared` без миграции (`research.md`, R-6).
- `btrim` обрезает только пробел U+0020; полную обрезку выполняет zod.
- `numeric(11, 2)` хранит не больше `999999999.99`: значение ≥ 1 000 000 000 отклоняется переполнением `22003` до CHECK. `wish_price_check` срабатывает на `999999999.01`…`999999999.99` (`research.md`, R-5).

Индекс:

| Индекс          | Столбцы                                                   | Условие              | Назначение                                      |
| --------------- | --------------------------------------------------------- | -------------------- | ----------------------------------------------- |
| `wish_pool_idx` | `(family_id, owner_profile_id, created_at DESC, id DESC)` | `deleted_at IS NULL` | Страницы пула; поиск в области `ownPool` (R-11) |

## Состояния

В F2 хранится только признак удаления. «Свободно», «Занято», «Подарено» — F6, F9; вычисляются из Reservation (`docs/domain-model.md`, раздел 4).

| Состояние | Условие               |
| --------- | --------------------- |
| В пуле    | `deleted_at IS NULL`  |
| Удалено   | `deleted_at NOT NULL` |

| Из     | В       | Событие                        | Гарантия                                                                                                |
| ------ | ------- | ------------------------------ | ------------------------------------------------------------------------------------------------------- |
| —      | В пуле  | Создание, W-2                  | `family_id`, `owner_profile_id` — из `ownPool(actor)`, не из тела запроса                               |
| В пуле | В пуле  | Изменение, W-4                 | Условный `UPDATE … WHERE <область> AND deleted_at IS NULL RETURNING`; `created_at` не меняется (FR-021) |
| В пуле | Удалено | Удаление с подтверждением, W-5 | Тот же условный `UPDATE` с `deleted_at = now()`; строка остаётся (FR-023)                               |

Переходов из «Удалено» нет: восстановления нет (✅ Q-27).

**Вид желания** — вычисляется, не хранится (✅ Q-23):

| Вид         | Условие           |
| ----------- | ----------------- |
| Конкретное  | `url IS NOT NULL` |
| Абстрактное | `url IS NULL`     |

## Связи

| Связь                   | Кардинальность |
| ----------------------- | -------------- |
| `organization` → `wish` | 1 : N          |
| `profile` → `wish`      | 1 : N          |

С F4 желание входит в вишлисты (WishlistItem), с F6 — в брони (Reservation). F2 этих таблиц не создаёт.

## Инварианты фичи

- **I-1.** `wish.family_id` = `profile.family_id` владельца (D-01). Держит путь создания: оба значения берутся из одного актора (`research.md`, R-1). Составного внешнего ключа нет.
- **I-2.** Каждый запрос к `wish` фильтруется по `family_id` и `owner_profile_id` области `ownPool(actor)` (C5, ✅ Q-30).
- **I-3.** Удалённое желание не возвращается и не меняется ни одним роутом F2 (FR-024) и не стирается (D-09, FR-023).
- **I-4.** `created_at` задаёт БД при вставке и не меняется (FR-021).

## Миграция

- `0001_*.sql` генерирует `pnpm db:generate` из `wish.ts`: `CREATE TABLE wish`, ограничения, индекс.
- Только добавление: таблица новая, существующие не меняются. Обратная совместимость с кодом F1 (N-BAK-03).
- Откат — `DROP TABLE wish` вручную; автоматических down-миграций у drizzle-kit нет.

## Изменения в документах

- ✅ `docs/domain-model.md`: у Wish добавлено поле `created_at` — порядок пула (✅ Q-29).
- ✅ `docs/permissions.md`, раздел 4: ✅ Q-28 и ✅ Q-30.
