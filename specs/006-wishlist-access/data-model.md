# Data Model: F5 · Доступ к вишлисту

Основа: `docs/domain-model.md` (WishlistShare, ShareLink; D-01, D-07, D-08, D-21, D-22), `research.md`, R-7…R-10. Источник истины — Drizzle-схема `apps/api/src/db/schema/wishlist-access.ts` и миграции F5 (номера — R-21).
Идентификаторы — `uuid`. Время — `timestamptz(3)`.

## `wishlist_share`

Доступ пользователю: вишлист открыт профилю семьи.

| Поле                   | Тип                          | Правила                                                                                                       |
| ---------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `wishlist_id`          | uuid                         | NOT NULL; FK `(wishlist_id, family_id)` → `wishlist (id, family_id)` `ON DELETE CASCADE` (D-22)               |
| `recipient_profile_id` | uuid                         | NOT NULL; FK `(recipient_profile_id, family_id)` → `profile (id, family_id)` `ON DELETE CASCADE` (D-07, D-22) |
| `family_id`            | uuid, FK → `organization.id` | NOT NULL (D-01, C5); `ON DELETE CASCADE`                                                                      |
| `created_at`           | timestamptz(3)               | NOT NULL, `DEFAULT now()`; время открытия — порядок «Открытые мне» (✅ Q-58)                                  |

- PK — `(wishlist_id, recipient_profile_id)`: один доступ профиля к вишлисту (FR-004).
- Отзыв удаляет строку (FR-006). Повторное открытие — новая строка с новым `created_at` (Clarifications).
- Получатель — взрослый профиль, не владелец (D-07): держит путь записи L-12 (R-8). Та же семья — составной FK.

## `share_link`

Доступ гостя по ссылке.

| Поле          | Тип                          | Правила                                                                                                                 |
| ------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `id`          | uuid, PK                     | `DEFAULT gen_random_uuid()`; `shareLinkId` субъекта «гость»; F6 — `reservation.share_link_id`                           |
| `wishlist_id` | uuid                         | NOT NULL; FK `(wishlist_id, family_id)` → `wishlist (id, family_id)` `ON DELETE CASCADE` (D-22)                         |
| `family_id`   | uuid, FK → `organization.id` | NOT NULL (D-01, C5); `ON DELETE CASCADE`                                                                                |
| `token_hash`  | text                         | NOT NULL; SHA-256 токена, hex (D-08, N-SEC-05); токен не хранится                                                       |
| `created_at`  | timestamptz(3)               | NOT NULL, `DEFAULT now()`                                                                                               |
| `revoked_at`  | timestamptz(3), NULL         | Задан — ссылка отозвана: L-15 или L-14 («Новая ссылка»); значение — `GREATEST(statement_timestamp(), created_at)` (R-9) |

Срока действия нет (✅ Q-65). Архив и автоматический отзыв — F9.

## `profile` (F1)

- Новое ограничение `profile_id_family_uidx UNIQUE (id, family_id)` — цель составного FK `wishlist_share`. Столбцы не меняются.

## Ограничения

Второй рубеж после zod-схем `packages/shared` и пути записи:

| Ограничение                          | Условие                                                                                              | Требование      |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------- | --------------- |
| `wishlist_share_pkey`                | `PRIMARY KEY (wishlist_id, recipient_profile_id)`                                                    | FR-004          |
| `wishlist_share_wishlist_family_fk`  | `FOREIGN KEY (wishlist_id, family_id) REFERENCES wishlist (id, family_id) ON DELETE CASCADE`         | D-01, D-22      |
| `wishlist_share_recipient_family_fk` | `FOREIGN KEY (recipient_profile_id, family_id) REFERENCES profile (id, family_id) ON DELETE CASCADE` | D-07, D-22      |
| `profile_id_family_uidx`             | `UNIQUE (id, family_id)` на `profile`                                                                | Цель FK выше    |
| `share_link_wishlist_family_fk`      | `FOREIGN KEY (wishlist_id, family_id) REFERENCES wishlist (id, family_id) ON DELETE CASCADE`         | D-01, D-22      |
| `share_link_token_hash_uidx`         | `UNIQUE (token_hash)`                                                                                | FR-016, ADR-005 |
| `share_link_token_hash_check`        | `token_hash ~ '^[0-9a-f]{64}$'`                                                                      | D-08            |
| `share_link_active_uidx`             | `UNIQUE (wishlist_id) WHERE revoked_at IS NULL`                                                      | D-21, FR-019    |
| `share_link_revoked_check`           | `revoked_at IS NULL OR revoked_at >= created_at`                                                     | —               |

- Цель FK на `wishlist` — существующее `wishlist_id_family_uidx` (F4, S-1).
- Получатель ≠ владелец и получатель взрослый в БД не проверяются: условие ссылается на `wishlist.owner_profile_id` и `profile.user_id` другой таблицы (R-7).
- Одна активная ссылка при одновременных L-14 — блокировка строки вишлиста; индекс — второй рубеж (R-9).
- `share_link_revoked_check` при одновременных L-14: `revoked_at` — не `now()`, а `GREATEST(statement_timestamp(), created_at)`. `now()` — время начала транзакции: транзакция, ждавшая блокировку, получила бы `revoked_at` раньше `created_at` чужой ссылки и `23514` (R-9, S-2).
- L-14 и L-15 берут блокировку `FOR NO KEY UPDATE` строки вишлиста: L-15 не пропускает ссылку, выпущенную одновременным L-14 (R-9, S-3).

## Индексы

| Индекс                         | Столбцы                                                                | Условие              | Назначение                                         |
| ------------------------------ | ---------------------------------------------------------------------- | -------------------- | -------------------------------------------------- |
| `wishlist_share_pkey`          | `(wishlist_id, recipient_profile_id)`                                  | —                    | L-11, L-13; `isOpen` (R-10); проверка доступа SH-2 |
| `wishlist_share_recipient_idx` | `(family_id, recipient_profile_id, created_at DESC, wishlist_id DESC)` | —                    | SH-1 страницы (R-11); каскад от `profile`          |
| `share_link_token_hash_uidx`   | `(token_hash)`                                                         | —                    | G-1: поиск по хешу (R-4)                           |
| `share_link_active_uidx`       | `(wishlist_id)`                                                        | `revoked_at IS NULL` | D-21; `isOpen`, L-11 `link.active`, L-14, L-15     |
| `share_link_wishlist_idx`      | `(wishlist_id, family_id)`                                             | —                    | Каскад от `wishlist`; F6                           |
| `profile_id_family_uidx`       | `(id, family_id)`                                                      | —                    | Цель FK `wishlist_share_recipient_family_fk`       |

## Состояния

**Вишлист** (`domain-model.md`, раздел 4) — вычисляется, не хранится:

| Состояние | Условие                                                                 | `isOpen` |
| --------- | ----------------------------------------------------------------------- | -------- |
| Личный    | Нет строк `wishlist_share` и строки `share_link` с `revoked_at IS NULL` | `false`  |
| Открыт    | Есть строка `wishlist_share` или активная `share_link`                  | `true`   |

**Доступ пользователю:**

| Из   | В    | Событие                                     | Гарантия                                       |
| ---- | ---- | ------------------------------------------- | ---------------------------------------------- |
| Нет  | Есть | L-12                                        | Профиль в области допустимых получателей (R-8) |
| Есть | Есть | L-12 повторно                               | `created_at` не меняется (FR-004)              |
| Есть | Нет  | L-13; L-5; удаление профиля получателя (F7) | Строка удалена (FR-006, D-22)                  |

**Ссылка:**

| Из       | В          | Событие                     | Гарантия                                              |
| -------- | ---------- | --------------------------- | ----------------------------------------------------- |
| —        | Активна    | L-14                        | Прежняя активная отозвана в той же транзакции (D-21)  |
| Активна  | Отозвана   | L-15; L-14 («Новая ссылка») | `revoked_at` задан; G-1 — `404` со следующего запроса |
| Отозвана | —          | —                           | Конечное: строка не возвращается в «Активна»          |
| Любое    | Строки нет | L-5; удаление владельца     | Каскад (D-22)                                         |

## Связи

| Связь                         | Кардинальность                                  |
| ----------------------------- | ----------------------------------------------- |
| `wishlist` → `wishlist_share` | 1 : N; получатели — профили той же семьи (D-07) |
| `profile` → `wishlist_share`  | 1 : N (вишлисты, открытые профилю)              |
| `wishlist` → `share_link`     | 1 : N; активна ≤ 1 (D-21)                       |

## Инварианты фичи

- **I-1.** `family_id` строк F5 = `family_id` вишлиста; задаёт область `ownProfile`, не тело запроса (D-01).
- **I-2.** Получатель — взрослый профиль той же семьи, не владелец (D-07, R-8).
- **I-3.** У вишлиста ≤ 1 строки `share_link` с `revoked_at IS NULL`, в том числе при одновременных L-14 (D-21).
- **I-4.** Токен ссылки в БД не хранится; хранится SHA-256 (D-08).
- **I-5.** Удаление вишлиста удаляет его `wishlist_share` и `share_link`; удаление профиля — его `wishlist_share` (D-22).
- **I-6.** `wishlist_share.created_at` задаёт БД при вставке; повторное открытие его не меняет (FR-004).
- **I-7.** Ни один роут не очищает `revoked_at`: отозванная ссылка не становится активной.
- **I-8.** Ответы F5 получателю и гостю не содержат получателей, ссылок, `parseStatus`, `createdAt` желаний и полей брони (FR-013, FR-040; R-12).

## Миграция

- Генерирует `pnpm db:generate` из `apps/api/src/db/schema/wishlist-access.ts` и `profile.ts` — после rebase на `main` с F7 (R-21, P-17).
- Только добавление: две новые таблицы и ограничение `UNIQUE` на `profile`. Существующие строки `profile` ему удовлетворяют: `id` — PK. Обратная совместимость с кодом F4 (N-BAK-03).
- Откат — `DROP TABLE share_link, wishlist_share; ALTER TABLE profile DROP CONSTRAINT profile_id_family_uidx` вручную.

## Изменения в документах

- `docs/domain-model.md` не меняется: WishlistShare, ShareLink, D-21, D-22 внесены при утверждении брифа.
- `docs/prd.md`, раздел 3: «Получатель», «Гость» (R-19).
