# Data Model: F1 · Auth и семья

Основа: `docs/domain-model.md`, `research.md`. Источник истины — Drizzle-схема `apps/api/src/db/schema/` и миграция `apps/api/drizzle/0000_perpetual_magus.sql`.
Идентификаторы — `uuid`. Время: `timestamptz` в собственных таблицах, `timestamp` без часового пояса в таблицах Better Auth.

## Таблицы Better Auth (генерируются, R-13)

| Таблица        | Роль в F1            | Заметки                                                                                                                        |
| -------------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `user`         | Аккаунт              | `email` уникален, в нижнем регистре; `name` — копия `profile.display_name`                                                     |
| `account`      | Учётные данные       | Хеш пароля; провайдер `credential`                                                                                             |
| `session`      | Сессия               | `expires_at`; `active_organization_id` — `text` без FK                                                                         |
| `verification` | Токены сброса пароля | `identifier` — SHA-256 от `reset-password:<token>` (R-6); `value` = `user.id`; срок 24 ч; после E-5 — одна строка на участника |
| `organization` | Family               | `name`; `slug` генерируется сервером                                                                                           |
| `member`       | Участие              | `user_id`, `organization_id`, `role`: `admin` \| `member`; уникальности на `user_id` нет                                       |
| `invitation`   | Не используется      | Создаётся генератором, остаётся пустой (R-1)                                                                                   |

Строки этих таблиц создаёт и меняет Better Auth. Исключения: `user.name` (R-11), удаление строк `verification` (R-6), удаление `user` и `organization` компенсацией и очисткой E-1 (I-3).

- Внешние ключи на `user.id` и `organization.id` — `ON DELETE CASCADE`.
- Значения `timestamp` Better Auth записывает в UTC.
- Целостность `session.active_organization_id` БД не проверяет: значение выставляет сервер — хук создания сессии и роуты E-1, E-10 (R-4, R-18).

## `profile`

| Поле                    | Тип                           | Правила                                                                                             |
| ----------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------- |
| `id`                    | uuid, PK                      | —                                                                                                   |
| `family_id`             | uuid, FK → `organization.id`  | NOT NULL (D-01); `ON DELETE CASCADE`                                                                |
| `user_id`               | uuid, FK → `user.id`, NULL    | Уникален: один профиль на аккаунт (FR-026). С F12 уникальна пара с `family_id`; `ON DELETE CASCADE` |
| `managed_by_profile_id` | uuid, FK → `profile.id`, NULL | В F1 всегда NULL                                                                                    |
| `display_name`          | text                          | NOT NULL, 1…80 символов после обрезки пробелов (FR-027)                                             |
| `language`              | text, NULL                    | `ru` \| `en`; NOT NULL для взрослого профиля (FR-028)                                               |
| `avatar_url`            | text, NULL                    | В F1 не заполняется                                                                                 |
| `created_at`            | timestamptz                   | NOT NULL, `DEFAULT now()`                                                                           |

- CHECK `profile_adult_xor_managed_check` (D-06): `(user_id IS NULL) = (managed_by_profile_id IS NOT NULL)`.
- CHECK `profile_adult_language_check` (D-11): `user_id IS NULL OR language IS NOT NULL`.
- CHECK `profile_language_check`: `language IN ('ru', 'en')`.
- Уникальный индекс `profile_user_id_uidx` на `user_id`.
- `managed_by_profile_id` — без каскада.
- Создаётся в `organizationHooks.afterAddMember` — и для создателя семьи, и для вступившего по приглашению.
- Имя и язык хук получает из контекста вызывающего роута (`AsyncLocalStorage`). Если контекста нет, то хук ДОЛЖЕН бросить ошибку: умолчаний `en` и `user.name` нет.
- Хук выполняется после создания участия и не атомарен с ним: сбой хука оставляет аккаунт и участие без профиля (I-3).

## `family_invitation`

| Поле                    | Тип                           | Правила                                        |
| ----------------------- | ----------------------------- | ---------------------------------------------- |
| `id`                    | uuid, PK                      | Публичный идентификатор для списка и отзыва    |
| `family_id`             | uuid, FK → `organization.id`  | NOT NULL (D-01); `ON DELETE CASCADE`           |
| `token_hash`            | text                          | NOT NULL, уникален; SHA-256 токена (D-08, R-2) |
| `created_by_profile_id` | uuid, FK → `profile.id`       | NOT NULL                                       |
| `created_at`            | timestamptz                   | NOT NULL, `DEFAULT now()`                      |
| `expires_at`            | timestamptz                   | NOT NULL; `created_at` + 7 дней (R-AUTH-02)    |
| `used_at`               | timestamptz, NULL             | Момент принятия                                |
| `used_by_profile_id`    | uuid, FK → `profile.id`, NULL | Кто вступил                                    |
| `revoked_at`            | timestamptz, NULL             | Момент отзыва                                  |

Индексы: `family_invitation_token_hash_uidx` — уникальный на `token_hash`; `family_invitation_family_id_created_at_idx` — `(family_id, created_at)`.
Внешние ключи на `profile.id` — без каскада.

**Состояние** — вычисляется, не хранится:

| Состояние    | Условие                                                         |
| ------------ | --------------------------------------------------------------- |
| Действует    | `used_at IS NULL AND revoked_at IS NULL AND expires_at > now()` |
| Использовано | `used_at IS NOT NULL`                                           |
| Отозвано     | `revoked_at IS NOT NULL`                                        |
| Истекло      | остальное                                                       |

**Переходы:**

| Из           | В            | Событие                                                    | Гарантия                                                                                  |
| ------------ | ------------ | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Действует    | Использовано | Принятие (FR-007, FR-008)                                  | Один `UPDATE … WHERE <действует> RETURNING`: из двух одновременных запросов проходит один |
| Действует    | Отозвано     | Отзыв admin (FR-011)                                       | Тот же условный `UPDATE`                                                                  |
| Действует    | Истекло      | Время                                                      | —                                                                                         |
| Использовано | Действует    | Откат при сбое создания аккаунта (например, `EMAIL_TAKEN`) | `used_at = NULL` и удаление созданного аккаунта — одна транзакция (FR-035, I-3)           |

Других переходов нет.

## Связи

| Связь                                                     | Кардинальность                       |
| --------------------------------------------------------- | ------------------------------------ |
| `organization` → `member`                                 | 1 : N                                |
| `user` → `member`                                         | 1 : 1 в F1 (R-AUTH-05); в БД — 1 : N |
| `user` → `profile`                                        | 1 : 1 в F1                           |
| `organization` → `profile`                                | 1 : N                                |
| `organization` → `family_invitation`                      | 1 : N                                |
| `profile` → `family_invitation` (`created_by`, `used_by`) | 1 : N                                |

## Инварианты фичи

- **I-1.** У аккаунта ровно одно участие и один профиль (R-AUTH-05, FR-026). В БД инвариант держит только `profile_user_id_uidx`: второе участие создаёт второй профиль и отклоняется индексом. С F12 — одно участие и один профиль на семью, индекс `profile_user_id_family_uidx` (D-62).
- **I-2.** `profile.family_id` = `member.organization_id` того же аккаунта.
- **I-3.** Аккаунт без участия или без профиля не существует дольше одного запроса (FR-002, FR-003). Если после создания аккаунта сбой — включая сбой `afterAddMember`, — то роуты E-1 и E-10 ДОЛЖНЫ удалить созданное: аккаунт, участие, в E-1 — семью; E-10 возвращает приглашение в «Действует».
  - Компенсация E-10 атомарна: возврат приглашения в «Действует» и удаление аккаунта — одна транзакция. Сбой не оставляет использованное приглашение без участника.
  - Остаток сбоя компенсации — аккаунт без участия или с участием без профиля. E-1 и E-10 удаляют его при запросе с тем же email, если `user.created_at` старше 10 минут; моложе — `409 EMAIL_TAKEN`.
  - В E-10 очистка остатка идёт после `claim` приглашения; при `409 EMAIL_TAKEN` приглашение возвращается в «Действует».
  - Аккаунт с участием без профиля удаляется вместе с семьёй, если в ней нет других участников; иначе семья остаётся.
  - Параллельные E-1 с одним email: ровно один `201`, остальные `409 EMAIL_TAKEN`; сбой уникального индекса `user.email` → перепроверка email (`research.md`, R-4).
- **I-4.** Токен приглашения в открытом виде не хранится и не логируется (D-08, FR-032).
- **I-5.** Каждый запрос к `profile` и `family_invitation` фильтруется по `family_id` активной семьи (D-01, FR-031).

## Изменения в документах

- ✅ `docs/domain-model.md`: сущность FamilyInvitation, поле `Profile.language`, D-11, D-12.
- ✅ `docs/permissions.md`: строки из `research.md`, R-12.
- ✅ Сверка с миграцией `0000_perpetual_magus.sql` (`research.md`, R-17).
- ✅ `docs/permissions.md`, раздел 3, и `docs/nfr.md` (N-SEC-07, N-PERF-01): правки по финальному ревью (`research.md`, R-23).
