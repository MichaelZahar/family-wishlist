# Data Model: F4 · Вишлисты

Основа: `docs/domain-model.md` (Wishlist, WishlistItem, Event; D-01, D-02, D-09, D-13…D-18), `research.md`. Источник истины — Drizzle-схемы `apps/api/src/db/schema/wishlist.ts`, `event.ts` и миграция `apps/api/drizzle/0002_*.sql`.
Идентификаторы — `uuid`. Время — `timestamptz(3)`. Дата события — `date`.

## `event`

| Поле         | Тип                          | Правила                                                             |
| ------------ | ---------------------------- | ------------------------------------------------------------------- |
| `id`         | uuid, PK                     | `DEFAULT gen_random_uuid()`                                         |
| `family_id`  | uuid, FK → `organization.id` | NOT NULL (D-01, C5); `ON DELETE CASCADE`                            |
| `profile_id` | uuid, FK → `profile.id`      | NOT NULL; владелец события (✅ Q-07); `ON DELETE CASCADE`           |
| `type`       | text                         | NOT NULL; `birthday`, `anniversary`, `custom` (✅ Q-31; R-9)        |
| `title`      | text                         | NOT NULL; 1…200 после обрезки (FR-031)                              |
| `date`       | date                         | NOT NULL; 1900-01-01…2100-12-31 (R-8); в Drizzle — `mode: 'string'` |
| `yearly`     | boolean                      | NOT NULL; без значения по умолчанию в БД (✅ Q-46)                  |
| `created_at` | timestamptz(3)               | NOT NULL, `DEFAULT now()`; порядок списка (✅ Q-43)                 |

Полей `holiday_id` и типа `holiday` нет: F15 или после решения о каталоге (✅ Q-31). `updated_at` нет: требования нет.

## `wishlist`

| Поле               | Тип                          | Правила                                                        |
| ------------------ | ---------------------------- | -------------------------------------------------------------- |
| `id`               | uuid, PK                     | `DEFAULT gen_random_uuid()`                                    |
| `family_id`        | uuid, FK → `organization.id` | NOT NULL (D-01, C5); `ON DELETE CASCADE`                       |
| `owner_profile_id` | uuid, FK → `profile.id`      | NOT NULL; `ON DELETE CASCADE`                                  |
| `title`            | text                         | NOT NULL; 1…200 после обрезки (FR-005, ✅ Q-39)                |
| `event_id`         | uuid, NULL, FK → `event.id`  | Событие владельца (D-13); `ON DELETE SET NULL` (✅ Q-34, D-14) |
| `created_at`       | timestamptz(3)               | NOT NULL, `DEFAULT now()`; порядок списка (✅ Q-38)            |

Поля `status` нет: в F4 все вишлисты активны, архив — F9 (R-HIS-01). F9 добавляет `status` expand-миграцией со значением по умолчанию `active` (N-BAK-03). Описания нет (✅ Q-39).

## `wishlist_item`

| Поле          | Тип                          | Правила                                                          |
| ------------- | ---------------------------- | ---------------------------------------------------------------- |
| `wishlist_id` | uuid, FK → `wishlist.id`     | NOT NULL; `ON DELETE CASCADE` (✅ Q-35, D-14)                    |
| `wish_id`     | uuid, FK → `wish.id`         | NOT NULL; `ON DELETE CASCADE`                                    |
| `family_id`   | uuid, FK → `organization.id` | NOT NULL (D-01, C5); = `wishlist.family_id`; `ON DELETE CASCADE` |
| `position`    | integer                      | NOT NULL, > 0; порядок добавления (✅ Q-37; R-6)                 |

PK — `(wishlist_id, wish_id)`: желание входит в вишлист не больше одного раза (FR-012).
`wish` удаляется мягко (D-09): каскад по `wish_id` срабатывает только при удалении профиля или семьи.

## Ограничения

Второй рубеж после zod-схем `packages/shared`:

| Ограничение                        | Условие                                                                                      | Требование     |
| ---------------------------------- | -------------------------------------------------------------------------------------------- | -------------- |
| `event_type_check`                 | `type IN ('birthday', 'anniversary', 'custom')`                                              | FR-031         |
| `event_title_check`                | `char_length(title) BETWEEN 1 AND 200 AND title = btrim(title)`                              | FR-031         |
| `event_date_check`                 | `date BETWEEN '1900-01-01' AND '2100-12-31'`                                                 | R-8            |
| `wishlist_title_check`             | `char_length(title) BETWEEN 1 AND 200 AND title = btrim(title)`                              | FR-005         |
| `wishlist_item_position_check`     | `position > 0`                                                                               | R-6            |
| `wishlist_item_position_uidx`      | `UNIQUE (wishlist_id, position)`                                                             | FR-013, FR-019 |
| `wishlist_id_family_uidx`          | `UNIQUE (id, family_id)` на `wishlist` — цель составного FK                                  | S-1, R-13      |
| `wishlist_item_wishlist_family_fk` | `FOREIGN KEY (wishlist_id, family_id) REFERENCES wishlist (id, family_id) ON DELETE CASCADE` | S-1, R-13      |

- Правило «разовое событие не в прошлом» (D-16, D-18) в БД не проверяется: `CHECK` не может зависеть от текущей даты. Проверка — API (R-8).
- D-02 и D-13 держит путь записи (R-13). Равенство `wishlist_item.family_id` = `wishlist.family_id` держит составной FK `wishlist_item_wishlist_family_fk` (S-1, миграция `0003`).
- Лимиты D-15, D-17 держит транзакция с блокировкой строки профиля (R-7); ограничения БД нет.

## Индексы

| Индекс                        | Столбцы                                                   | Условие                | Назначение                                       |
| ----------------------------- | --------------------------------------------------------- | ---------------------- | ------------------------------------------------ |
| `event_owner_idx`             | `(family_id, profile_id, created_at DESC, id DESC)`       | —                      | EV-1; поиск и счёт в области (R-4, R-7)          |
| `wishlist_owner_idx`          | `(family_id, owner_profile_id, created_at DESC, id DESC)` | —                      | L-1; поиск и счёт в области (R-4, R-7)           |
| `wishlist_event_idx`          | `(event_id)`                                              | `event_id IS NOT NULL` | `ON DELETE SET NULL` при EV-5                    |
| `wishlist_item_position_uidx` | `(wishlist_id, position)`                                 | —                      | L-6 страницы; `max(position)` в L-7 (R-5, R-6)   |
| `wishlist_id_family_uidx`     | `(id, family_id)`                                         | —                      | Цель FK `wishlist_item_wishlist_family_fk` (S-1) |
| `wishlist_item_wish_idx`      | `(wish_id)`                                               | —                      | L-10, `inWishlist` в L-9; каскад от `wish`       |

PK `(wishlist_id, wish_id)` обслуживает проверку «уже в вишлисте» (FR-012) и L-8.

## Состояния

**Вишлист** — в F4 одно хранимое состояние: существует. Удаление физическое (✅ Q-35). «Личный» и «Открыт» вычисляются с F5 (`docs/domain-model.md`, раздел 4); в F4 вишлист всегда личный.

**Привязка к событию:**

| Из          | В           | Событие                                                      | Гарантия                                                           |
| ----------- | ----------- | ------------------------------------------------------------ | ------------------------------------------------------------------ |
| Без события | С событием  | L-2, L-4 с `eventId` или `newEvent`                          | Событие в области `ownProfile` (D-13); не прошедшее разовое (D-18) |
| С событием  | Без события | L-4 без `eventId`; EV-5 удаляет событие                      | `ON DELETE SET NULL` (✅ Q-34)                                     |
| С событием  | С событием  | L-4 с другим `eventId`; тот же `eventId` — без проверки даты | Прежняя привязка сохраняется после даты события (✅ Q-44)          |

**Желание в вишлисте:**

| Состояние | Условие                                                            |
| --------- | ------------------------------------------------------------------ |
| Видно     | Строка `wishlist_item` есть, `wish.deleted_at IS NULL`             |
| Скрыто    | Строка есть, `wish.deleted_at IS NOT NULL` (D-09, FR-018; R-12)    |
| Не входит | Строки нет: не добавлено, исключено (L-8) или вишлист удалён (L-5) |

## Связи

| Связь                  | Кардинальность                                      |
| ---------------------- | --------------------------------------------------- |
| `profile` → `event`    | 1 : N, ≤ 50 (D-17)                                  |
| `profile` → `wishlist` | 1 : N, ≤ 50 (D-15)                                  |
| `event` → `wishlist`   | 1 : N; тот же владелец (D-13)                       |
| `wishlist` ↔ `wish`    | N : M через `wishlist_item`; тот же владелец (D-02) |

## Инварианты фичи

- **I-1.** `family_id` и владелец всех строк F4 берутся из `ownProfile(actor)`, не из тела запроса (D-01, R-1).
- **I-2.** Каждый запрос к `event`, `wishlist`, `wishlist_item` фильтруется по `family_id` и владельцу области (C5, ✅ Q-41).
- **I-3.** В `wishlist_item` попадают только неудалённые желания владельца вишлиста (D-02, R-6, R-13).
- **I-4.** `wishlist.event_id` указывает на событие владельца вишлиста (D-13, R-13).
- **I-5.** У профиля ≤ 50 строк `wishlist` и ≤ 50 строк `event`, в том числе при одновременных запросах (D-15, D-17, R-7).
- **I-6.** `position` в вишлисте уникален и растёт с каждым добавлением (✅ Q-37, R-6).
- **I-7.** `created_at` задаёт БД при вставке и не меняется (FR-023).

## Миграция

- `0002_*.sql` генерирует `pnpm db:generate` из `event.ts` и `wishlist.ts`: `CREATE TABLE event`, `wishlist`, `wishlist_item`, ограничения, индексы.
- Только добавление: таблицы новые, `wish`, `profile` не меняются. Обратная совместимость с кодом F2 (N-BAK-03).
- Номер может совпасть с миграцией F3 или F7 (волна 1): вторая ветка делает rebase на `main` и `pnpm db:generate` заново (`docs/plan.md`, 5.2).
- Откат — `DROP TABLE wishlist_item, wishlist, event` вручную.
- `0003_*.sql` (S-1, решение человека 2026-12-06): `UNIQUE (id, family_id)` на `wishlist` и составной FK `wishlist_item (wishlist_id, family_id)` → `wishlist (id, family_id) ON DELETE CASCADE`. Только добавление ограничений; существующие строки удовлетворяют им по пути записи (N-BAK-03).

## Изменения в документах

- `docs/domain-model.md`: у WishlistItem — `family_id` (D-01, C5); у Wishlist — `created_at`, `status` с F9; у Event — `created_at`, `holiday_id` с F15.
- `docs/permissions.md`, «События и напоминания»: строка «Видеть события» (R-22).
