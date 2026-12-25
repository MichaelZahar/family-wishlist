# Data Model: F8 · Детские профили

Основа: `docs/domain-model.md` (Profile; D-01, D-06, D-07, D-11, D-14, D-22…D-25), `research.md`, R-5…R-7. Источник истины — Drizzle-схема `apps/api/src/db/schema/profile.ts` и миграция F8 (номер — R-15).
Новых таблиц нет. Идентификаторы — `uuid`.

## `profile` (F1)

Детский профиль — строка `profile` без аккаунта (D-06). Столбцы F1 не меняются:

| Поле                    | Тип                          | Детский профиль                                                                                                              |
| ----------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `id`                    | uuid, PK                     | `DEFAULT gen_random_uuid()`                                                                                                  |
| `family_id`             | uuid, FK → `organization.id` | NOT NULL (D-01, C5); семья актора CH-2                                                                                       |
| `user_id`               | uuid, NULL                   | `NULL` (D-06)                                                                                                                |
| `managed_by_profile_id` | uuid, NULL                   | NOT NULL у детского (D-06); FK `(managed_by_profile_id, family_id)` → `profile (id, family_id)` `ON DELETE NO ACTION` (D-23) |
| `display_name`          | text                         | NOT NULL; 1…80 после удаления символов FR-043 и обрезки — схема входа (FR-006)                                               |
| `language`              | text, NULL                   | `NULL`: язык интерфейса — язык управляющего (D-11, FR-040)                                                                   |
| `avatar_url`            | text, NULL                   | `NULL`: аватаров нет (бриф, «Не входит»)                                                                                     |
| `created_at`            | timestamptz                  | NOT NULL, `DEFAULT now()`; порядок CH-1                                                                                      |

## Ограничения

| Ограничение                                   | Условие                                                                                                 | Статус    | Требование                             |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------- | --------- | -------------------------------------- |
| `profile_managed_by_profile_id_profile_id_fk` | `FOREIGN KEY (managed_by_profile_id) REFERENCES profile (id)`                                           | Снимается | F1                                     |
| `profile_managed_by_family_fk`                | `FOREIGN KEY (managed_by_profile_id, family_id) REFERENCES profile (id, family_id) ON DELETE NO ACTION` | Новое     | D-23, D-01                             |
| `profile_not_self_managed_check`              | `managed_by_profile_id <> id`                                                                           | Новое     | D-23, R-CHD-04                         |
| `profile_adult_xor_managed_check`             | `(user_id IS NULL) = (managed_by_profile_id IS NOT NULL)`                                               | F1        | D-06                                   |
| `profile_adult_language_check`                | `user_id IS NULL OR language IS NOT NULL`                                                               | F1        | D-11                                   |
| `profile_id_family_uidx`                      | `UNIQUE (id, family_id)`                                                                                | F5        | Цель FK `profile_managed_by_family_fk` |

- Управляющий — той же семьи: составной FK. Профиль другой семьи как управляющий — `23503` (второй рубеж после пути записи CH-2, CH-4).
- Управляющий взрослый (`user_id IS NOT NULL`) — путь записи CH-2, CH-4 под блокировкой семьи; в БД не проверяется (`research.md`, R-5; RK-3).
- `ON DELETE NO ACTION`: удаление профиля управляющего, пока он управляет, — `23503`. E-12 проверяет это раньше и отвечает `409 MANAGES_CHILD_PROFILE` (R-CHD-06; `research.md`, R-6).
- `MATCH SIMPLE`: у взрослого `managed_by_profile_id IS NULL` — FK не проверяется.
- ≤ 20 детских профилей в семье — путь записи CH-2 под блокировкой семьи (R-CHD-07); `CHECK` счёт строк не выражает.

## `wishlist_share` (F5)

Схема не меняется. Правила записи F8:

- Получатель вишлиста детского профиля — не его управляющий (D-25): L-12 исключает управляющего из кандидатов; управление сверяет `lockSelectedProfile` (`authz`) под блокировкой `FOR SHARE` строки детского профиля (`research.md`, R-7). С F14 L-12 берёт строку ребёнка `FOR NO KEY UPDATE` через `lockOwnerProfile`; `specs/009-updates-feed/research.md`, R-3.
- CH-4 удаляет строки нового управляющего на вишлисты детского профиля в транзакции смены (FR-021).
- Получатель — не детский профиль: условие F5 `user_id IS NOT NULL` (D-07).

## Каскад удаления детского профиля (D-24)

`DELETE FROM profile` детского профиля (CH-5) удаляет каскадом:

| Таблица          | Связь                                   | Действие                                     |
| ---------------- | --------------------------------------- | -------------------------------------------- |
| `wish`           | `owner_profile_id` → `profile.id`       | `CASCADE` (F2)                               |
| `wishlist`       | `owner_profile_id` → `profile.id`       | `CASCADE` (F4)                               |
| `event`          | `profile_id` → `profile.id`             | `CASCADE` (F4)                               |
| `wishlist_item`  | `wishlist_id`, `wish_id`                | `CASCADE` (F4)                               |
| `wishlist_share` | `(wishlist_id, family_id)` → `wishlist` | `CASCADE` (F5, D-22)                         |
| `share_link`     | `(wishlist_id, family_id)` → `wishlist` | `CASCADE` (F5, D-22), в том числе отозванные |

- Детский профиль не получатель и не автор приглашений: строк `wishlist_share` с ним как получателем и `family_invitation` с его `created_by_profile_id` нет.
- Перечня таблиц в коде нет: новая таблица с `CASCADE` на `profile` или `wishlist` удаляется без правки F8.

## Индексы

Новых нет (`research.md`, R-16): CH-1, счёт CH-2 и проверка FK при удалении профиля читают `profile` семьи — ≤ 30 строк (`docs/nfr.md`, раздел 1). `resolveSelectedProfile` ищет по PK.

## Состояния

**Детский профиль** (`domain-model.md`, раздел 4):

| Из          | В                  | Событие | Гарантия                                                             |
| ----------- | ------------------ | ------- | -------------------------------------------------------------------- |
| —           | Управляется        | CH-2    | Управляющий — взрослый участник семьи; в семье ≤ 20 (D-23, R-CHD-07) |
| Управляется | Управляется        | CH-3    | Меняется только `display_name`                                       |
| Управляется | Управляется другим | CH-4    | Доступы нового управляющего к вишлистам ребёнка удалены (D-25)       |
| Управляется | Строк нет          | CH-5    | Профиль и данные удалены каскадом (D-24)                             |

**Управляющий** (взрослый участник):

| Состояние    | Условие                                                     | E-12                        |
| ------------ | ----------------------------------------------------------- | --------------------------- |
| Управляет    | Есть `profile` с `managed_by_profile_id` = его `id` в семье | `409 MANAGES_CHILD_PROFILE` |
| Не управляет | Таких строк нет                                             | Правила F7                  |

## Связи

| Связь                                             | Кардинальность                                          |
| ------------------------------------------------- | ------------------------------------------------------- |
| `profile` (взрослый) → `profile` (детский)        | 1 : N через `managed_by_profile_id`; та же семья (D-23) |
| `profile` (детский) → `wish`, `wishlist`, `event` | 1 : N; владелец — ребёнок (FR-013)                      |
| `organization` → `profile` (детский)              | 1 : 0…20 (R-CHD-07)                                     |

## Инварианты фичи

- **I-1.** У детского профиля ровно один управляющий — взрослый участник той же семьи (D-06, D-23, ✅ Q-67).
- **I-2.** Участник, который управляет хотя бы одним детским профилем, не удаляется (R-CHD-06).
- **I-3.** В семье ≤ 20 детских профилей, в том числе при одновременных CH-2 (R-CHD-07).
- **I-4.** Получатель вишлиста детского профиля — взрослый участник семьи, не управляющий (D-07, D-25).
- **I-5.** Владелец желаний, вишлистов и событий, созданных управляющим от имени ребёнка, — ребёнок; `family_id` — семья ребёнка (FR-013, D-01).
- **I-6.** Вишлист детского профиля содержит только его желания и привязан только к его событию (D-02, D-13).
- **I-7.** Удаление детского профиля не оставляет строк его желаний, вишлистов, событий, доступов и ссылок (D-24).
- **I-8.** Ответы F8 не содержат языка детского профиля, email и полей брони (FR-035).

## Миграция

- Генерирует `pnpm db:generate` из `apps/api/src/db/schema/profile.ts` после merge F7 и rebase на свежий `main`; номер — после `0007_next_forge` F7 (`research.md`, R-15; P-17).
- Содержание: `DROP CONSTRAINT profile_managed_by_profile_id_profile_id_fk`, `ADD CONSTRAINT profile_managed_by_family_fk`, `ADD CONSTRAINT profile_not_self_managed_check`. Порядок — снятие до добавления.
- Обратная совместимость (N-BAK-03): код F7 `managed_by_profile_id` не пишет; детских профилей в проде нет. Существующие строки ограничениям удовлетворяют.
- Откат — `ALTER TABLE profile DROP CONSTRAINT profile_managed_by_family_fk, DROP CONSTRAINT profile_not_self_managed_check, ADD CONSTRAINT profile_managed_by_profile_id_profile_id_fk FOREIGN KEY (managed_by_profile_id) REFERENCES profile (id)` вручную.

## Изменения в документах

- `docs/domain-model.md`, D-23: способ проверки в БД — составной FK и `CHECK`; взрослость — путь записи (этот коммит).
- `docs/permissions.md`, раздел 2: столбец «Управляющий» — область выбранного профиля (этот коммит).
