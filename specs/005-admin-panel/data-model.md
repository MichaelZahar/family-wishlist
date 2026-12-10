# Data Model: F7 · Админ-панель

Основа: `docs/domain-model.md` (D-01, D-08, D-19, D-20), `specs/001-auth-family/data-model.md`, `research.md`. Источник истины — Drizzle-схема `apps/api/src/db/schema/` и миграция `apps/api/drizzle/0007_next_forge.sql`.
Новых таблиц и столбцов нет. Меняется только `family_invitation` (R-9).

## `family_invitation`: изменения

Остальные поля — `specs/001-auth-family/data-model.md`, «family_invitation».

| Поле                    | Было (F1)                      | Стало (F7)                                         | Требование                  |
| ----------------------- | ------------------------------ | -------------------------------------------------- | --------------------------- |
| `created_by_profile_id` | uuid, NOT NULL, FK без каскада | uuid, NULL, FK → `profile.id` `ON DELETE SET NULL` | FR-015, D-20, ✅ Q-51       |
| `used_by_profile_id`    | uuid, NULL, FK без каскада     | uuid, NULL, FK → `profile.id` `ON DELETE SET NULL` | FR-015, D-20, ✅ Q-51       |
| `created_at`            | timestamptz, `DEFAULT now()`   | timestamptz(3), `DEFAULT now()`                    | FR-022 (`research.md`, R-8) |

- `NULL` в `created_by_profile_id` — автор удалён; новые строки E-7 пишут автора всегда.
- `NULL` в `used_by_profile_id` при `used_at IS NOT NULL` — вступивший удалён (или окно F-26 F1, `research.md`, RK-2).
- Индексы не меняются: история читается по `family_invitation_family_id_created_at_idx` `(family_id, created_at)`.

## Каскад удаления участника

Удаление строки `user` (E-12, R-2) — одна транзакция под блокировкой семьи:

```text
verification                         ← DELETE явно, до user:
                                       цель admin — value ∈ user_id участников семьи (FR-042);
                                       цель member — value = user.id
family_invitation (автор — цель, действует) ← UPDATE revoked_at = now(), до user (FR-017)
user
├── session, account                 CASCADE
├── member                           CASCADE
├── invitation (плагин, пуста)       CASCADE
└── profile                          CASCADE
    ├── wish ── wishlist_item        CASCADE
    ├── wishlist                     CASCADE
    │   ├── wishlist_item            CASCADE
    │   ├── wishlist_share           CASCADE (F5: получатели его вишлистов, D-22)
    │   └── share_link               CASCADE (F5: ссылки его вишлистов, в том числе отозванные, D-22)
    ├── wishlist_share (получатель — цель) CASCADE (F5, FR-034: составной FK (recipient_profile_id, family_id), D-22)
    ├── event                        CASCADE (wishlist.event_id других профилей не ссылается: F4, I-4)
    ├── family_invitation.created_by_profile_id   SET NULL
    ├── family_invitation.used_by_profile_id      SET NULL
    └── profile.managed_by_profile_id             без каскада — F8 (research.md, R-14)
```

`organization` не удаляется: в семье остаётся ≥ 1 admin (D-19).

## Переходы

**Роль участника** (`member.role`):

| Из       | В        | Событие                 | Условие                                                                                 | Отказ            |
| -------- | -------- | ----------------------- | --------------------------------------------------------------------------------------- | ---------------- |
| `member` | `admin`  | E-11 `{ role: admin }`  | Актор — admin                                                                           | —                |
| `admin`  | `member` | E-11 `{ role: member }` | Актор — admin; в семье есть другой admin. Ссылки сброса пароля семьи удаляются (FR-042) | `409 LAST_ADMIN` |
| `admin`  | `admin`  | E-11 `{ role: admin }`  | Без записи                                                                              | —                |
| `member` | `member` | E-11 `{ role: member }` | Без записи                                                                              | —                |

**Участник** (`docs/domain-model.md`, раздел 4):

| Из       | В      | Событие | Условие                                                                                                                     | Отказ            |
| -------- | ------ | ------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Участник | Удалён | E-12    | Актор — admin; цель — member или admin при другом admin в семье. Цель admin — ссылки сброса пароля семьи удаляются (FR-042) | `409 LAST_ADMIN` |

**Приглашение**: переходы F1, плюс:

| Из        | В         | Событие                    | Условие                                                                        |
| --------- | --------- | -------------------------- | ------------------------------------------------------------------------------ |
| Действует | Отозвано  | E-12 автора                | `revoked_at = now()` в транзакции E-12 (FR-017; пересмотр ✅ Q-51, 2026-12-08) |
| Действует | Действует | E-11 автора admin → member | Без изменений (FR-017; `research.md`, R-15, RK-5)                              |

Удаление вступившего и автора использованного, отозванного или истёкшего приглашения состояние не меняет.

**Состояние приглашения** — вычисляется в SQL по часам БД; таблица F1 дополнена именами `status` ответа E-6:

| `status`  | Условие                                                         |
| --------- | --------------------------------------------------------------- |
| `active`  | `used_at IS NULL AND revoked_at IS NULL AND expires_at > now()` |
| `used`    | `used_at IS NOT NULL`                                           |
| `revoked` | `revoked_at IS NOT NULL`                                        |
| `expired` | Остальное                                                       |

## Инварианты фичи

- **I-1.** В семье ≥ 1 строки `member` с `role = 'admin'` и профилем в семье (D-19, FR-005). Держит транзакция E-11 и E-12 с блокировкой `organization` `FOR NO KEY UPDATE` (`research.md`, R-4). Ограничения в БД нет.
- **I-2.** E-11, E-12 и E-13 одной семьи выполняются по очереди; актор E-11, E-12, E-13 и цель E-11, E-12 читаются под блокировкой (актор E-13 — ревью T062, S-1, 2026-12-08). Ожидание блокировки — ≤ 5 с: `lock_timeout` и `statement_timeout` запроса блокировки, в том числе в очереди ожидающих (R-4, R-7).
- **I-3.** После E-12 нет строк `user`, `session`, `account`, `member`, `profile`, `wish`, `wishlist`, `wishlist_item`, `event`, `verification` удалённого (D-20, SC-003). Частичного удаления нет: одна транзакция. Исключение: строка `verification` остаётся, если E-5 для удаляемого выполняется одновременно с E-12 и вставляет ссылку после фиксации E-12. Токен нерабочий: `POST /api/auth/reset-password` — `400 USER_NOT_FOUND` (ревью плана, S-5); строка истекает через 24 ч.
- **I-4.** Приглашения удалённого сохраняются; ссылки на его профиль — `NULL` (D-20, FR-015). Его действующие на момент E-12 приглашения — `revoked_at` задан (FR-017).
- **I-5.** Роль и участие читаются из БД на каждом запросе; изменение E-11 и E-12 действует со следующего запроса (FR-003, FR-012; F1 `session.ts`).
- **I-6.** Каждый запрос F7 к `member`, `profile`, `family_invitation`, `organization` фильтруется по `family_id` актора (C5, D-01, FR-033).
- **I-7.** Ответ E-6 не содержит `token_hash`, токена и ссылки (D-08, FR-024).
- **I-8.** Ответы F7 не содержат данных о бронях (C13, FR-037).
- **I-9.** После E-11 admin → member и E-12 admin в семье нет строк `verification` с `value` = `user_id` её участников (FR-042). Исключение — RK-1 (R-15): запрос E-5, начатый до фиксации, вставляет ссылку после неё.

## Миграция

`apps/api/drizzle/0007_next_forge.sql` — генерирует `backend-dev` (`pnpm db:generate`) после rebase на `main` и сверки номера (P-17). До merge `main` с F5 — `0005_handy_lizard.sql`; пересоздана после `0005_next_amazoness`, `0006_fine_scourge` F5, SQL не изменился (`research.md`, R-18). Ожидаемый состав:

| Оператор                                                                             | Обратная совместимость (N-BAK-03)                                                     |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `ALTER COLUMN created_by_profile_id DROP NOT NULL`                                   | Код F4 пишет автора всегда, столбец не читает                                         |
| `DROP CONSTRAINT` + `ADD CONSTRAINT … REFERENCES profile(id) ON DELETE SET NULL` × 2 | Код F4 профили с приглашениями не удаляет                                             |
| `ALTER COLUMN created_at SET DATA TYPE timestamp (3) with time zone`                 | E-7 F1 пишет `Date` с миллисекундами                                                  |
| `ALTER COLUMN created_at SET DEFAULT now()`                                          | Drizzle повторяет прежнее значение по умолчанию при смене типа; поведение не меняется |

- Миграция не удаляет данных и столбцов; откат кода на F4 без отката миграции работает.
- Проверка: тест схемы `apps/api/src/db/schema/family-invitation.test.ts` — удаление профиля автора и вступившего обнуляет ссылки, строка приглашения остаётся.
