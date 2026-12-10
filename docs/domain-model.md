# Family Wishlist — доменная модель

Статус: черновик · 2026-12-08. Основа: `docs/prd.md` (R-…), ADR-003, ADR-004.

## 1. Сущности

Таблицы Better Auth (`user`, `session`, `account`, `verification`, `organization`, `member`) не дублируем. Семья = `organization`, роль = `member.role`. Таблица `invitation` плагина не используется: приглашения — FamilyInvitation (ADR-007).

| Сущность | Назначение | Ключевые поля |
| --- | --- | --- |
| **Family** | Семья (= organization Better Auth) | `id`, `name` |
| **Profile** | Член семьи, владелец пула | `id`, `family_id`, `user_id?`, `managed_by_profile_id?`, `display_name`, `language?` (ru/en), `avatar_url?` |
| **FamilyInvitation** | Приглашение взрослого в семью (ADR-007) | `id`, `family_id`, `token_hash`, `created_by_profile_id?`, `created_at`, `expires_at`, `used_at?`, `used_by_profile_id?`, `revoked_at?`; ссылки на профиль пусты, если автор или вступивший удалён (Q-51) |
| **Wish** | Желание | `id`, `family_id`, `owner_profile_id`, `title`, `description?`, `url?`, `price?`, `currency?`, `created_at`, `deleted_at?`; с F3: `image_url?`, `store?`, `parse_status` (not_parsed/success/partial/failed) (Q-25; `specs/004-link-parsing/data-model.md`) |
| **Wishlist** | Подборка | `id`, `family_id`, `owner_profile_id`, `title`, `event_id?`, `created_at`; с F9: `status` (active/archived); описания нет (Q-39) |
| **WishlistItem** | Желание в вишлисте | `wishlist_id`, `wish_id`, `family_id`, `position` — порядок добавления (Q-37) |
| **WishlistShare** | Доступ пользователю | `wishlist_id`, `recipient_profile_id`, `family_id`, `created_at` |
| **ShareLink** | Доступ по ссылке | `id`, `wishlist_id`, `family_id`, `token_hash`, `created_at`, `revoked_at?`; срока нет (Q-65) |
| **Reservation** | Бронь | `id`, `family_id`, `wish_id`, `reserver_profile_id?`, `guest_name?`, `guest_token_hash?`, `share_link_id?`, `status` (active/cancelled/gifted), `created_at` |
| **Event** | Повод профиля | `id`, `family_id`, `profile_id`, `type` (birthday/anniversary/custom; holiday — с Holiday, Q-31), `title`, `date`, `yearly`, `created_at`; с F15: `holiday_id?` |
| **Holiday** | Системный каталог праздников (без `family_id`, исключение из D-01); не в F4 (Q-31) | `id`, `title`, `date_rule`, `region?` |
| **Reminder** | Напоминание получателю | `id`, `event_id`, `occurrence_date`, `recipient_profile_id`, `offset_days` (14/3), `seen_at?` |
| **FeedEntry** | Запись ленты | `id`, `family_id`, `wishlist_id`, `wish_id`, `type` (wish_added/wish_updated/wish_removed), `created_at` |

## 2. Связи

| Связь | Кардинальность |
| --- | --- |
| Family → Profile | 1 : N |
| User → Profile | 1 : 0..1 в рамках семьи |
| Family → FamilyInvitation | 1 : N |
| Profile (взрослый) → Profile (детский) | 1 : N через `managed_by_profile_id` |
| Profile → Wish | 1 : N |
| Profile → Wishlist | 1 : N |
| Wishlist ↔ Wish | N : M через WishlistItem (R-LST-02) |
| Wishlist → WishlistShare | 1 : N |
| Wishlist → ShareLink | 1 : N, активна ≤ 1 (D-21) |
| Wish → Reservation | 1 : N, активна ≤ 1 (R-RES-06) |
| Profile → Event | 1 : N |
| Holiday → Event | 1 : N (профиль добавляет праздник из каталога себе) |
| Event → Wishlist | 1 : N |

## 3. Инварианты

- **D-01.** Каждая доменная таблица содержит `family_id`; запросы фильтруются по активной семье (ADR-004).
- **D-02.** В WishlistItem владелец желания = владелец вишлиста.
- **D-03.** У желания ≤ 1 брони со `status = active`. Реализация: частичный уникальный индекс (R-RES-06).
- **D-04.** У брони задан ровно один из `reserver_profile_id` или `guest_name`.
- **D-05.** `reserver_profile_id` ≠ владелец желания.
- **D-06.** Детский профиль: `user_id IS NULL` ⇔ `managed_by_profile_id IS NOT NULL`.
- **D-07.** WishlistShare: получатель — взрослый профиль той же семьи, не владелец.
- **D-08.** Токены ссылок, приглашений и гостевых броней хранятся только как хеш.
- **D-09.** Желание удаляется мягко (`deleted_at`): брони сохраняются (R-RES-07).
- **D-10.** FeedEntry не содержит данных о бронях (R-FEED-01).
- **D-11.** У взрослого профиля задан `language`; у детского — нет (R-AUTH-09).
- **D-12.** Приглашение действует, пока `used_at` и `revoked_at` пусты и `expires_at` не наступил; принять его можно один раз (R-AUTH-02, R-AUTH-04).
- **D-13.** Событие вишлиста принадлежит владельцу вишлиста: `event.profile_id = wishlist.owner_profile_id` (Q-07, Q-42).
- **D-14.** Вишлист удаляется физически вместе с WishlistItem; желания и брони не меняются (Q-35). Удаление события обнуляет `event_id` вишлистов (Q-34).
- **D-15.** У профиля ≤ 50 вишлистов (Q-38).
- **D-16.** Разовое событие (`yearly = false`) не получает дату раньше сегодняшней даты в UTC−12; у ежегодного дата любая (Q-33, Q-45).
- **D-17.** У профиля ≤ 50 событий (Q-43).
- **D-18.** Новая привязка вишлиста к разовому событию с датой раньше сегодняшней (по D-16) отклоняется; привязка, сделанная раньше, сохраняется (Q-44).
- **D-19.** В семье ≥ 1 участника с ролью admin (R-FAM-02, Q-48).
- **D-20.** Удаление взрослого участника физическое: аккаунт, участие, профиль, желания, вишлисты, события стираются; `created_by_profile_id` и `used_by_profile_id` его приглашений обнуляются; его действующие приглашения отзываются; WishlistShare и ShareLink его вишлистов и WishlistShare, где он получатель, стираются (D-22) (R-FAM-03, R-FAM-04, Q-47, Q-51).
- **D-21.** У вишлиста ≤ 1 ShareLink с пустым `revoked_at` (ADR-005).
- **D-22.** WishlistShare и ShareLink удаляются физически вместе с вишлистом (D-14); WishlistShare — вместе с профилем получателя (`briefs/F5-wishlist-access.md`).

## 4. Жизненный цикл

**Желание**

| Состояние | Условие | Переход |
| --- | --- | --- |
| Свободно | Нет активной брони | → Занято: бронь создана |
| Занято | Есть активная бронь | → Свободно: бронь отменена. → Подарено: событие прошло (R-HIS-01) |
| Подарено | `reservation.status = gifted` | Конечное |
| Удалено | `deleted_at` задан | Конечное; бронь видна дарящему с пометкой (R-RES-07) |

«Свободно / Занято» не хранится, а вычисляется из Reservation. Владелец видит желание всегда как «Свободно» (R-RES-01).

Вид желания не хранится: `url` задан ⇔ конкретное, иначе абстрактное (глоссарий PRD, Q-23). Поля состояния у Wish нет (Q-26).

**Взрослый профиль**

| Состояние | Условие | Переход |
| --- | --- | --- |
| Участник | Есть участие (`member`) | → Удалён: admin удаляет участника (R-FAM-03); последнего admin удалить нельзя (D-19) |
| Удалён | Строк нет | Конечное; email свободен для нового приглашения (Q-47) |

**Вишлист**

| Состояние | Условие |
| --- | --- |
| Личный | Нет WishlistShare и активной ShareLink (R-LST-03) |
| Открыт | Есть ≥ 1 WishlistShare или активная ShareLink |
| В архиве | Дата события прошла (R-HIS-01) |

## 5. Вопросы

- ✅ Q-07 → А: событие принадлежит одному профилю; годовщину каждый создаёт себе.
- ✅ Q-08 → Б + свои: системный каталог праздников (Holiday) и пользовательские события `type = custom`. Состав каталога и регион — TBD.
- ✅ Q-09 → А: напоминания получают только пользователи, которым открыт вишлист, привязанный к событию. Нет привязанного вишлиста — нет напоминаний.
- ✅ Q-10 → А: у каждого желания своя валюта (`price` + `currency`), без конвертации. Бюджет абстрактного желания — так же.
- ✅ Q-11 → В: приоритета у желания нет.
- ✅ Q-23 → А: поля `kind` нет; вид вычисляется по `url` (`briefs/F2-wish-pool.md`).
- ✅ Q-25 → А: `image_url`, `store`, `parse_status` вводятся в F3 (`briefs/F2-wish-pool.md`).
- ✅ Q-26 → А: поля `status` у Wish нет; состояние — раздел 4 (`briefs/F2-wish-pool.md`).
- ✅ Q-29 → А: пул упорядочен по `Wish.created_at`, новые первыми (`briefs/F2-wish-pool.md`; `specs/002-wish-pool/data-model.md`).
- ✅ Q-31 → Б: Event без каталога: типы `birthday`, `anniversary`, `custom`; Holiday и тип `holiday` — с F15 или после решения о каталоге (`briefs/F4-wishlists.md`).
- ✅ Q-33 → А: разовое событие с прошедшей датой отклоняется (D-16).
- ✅ Q-34 → А: удаление события оставляет вишлисты без события (D-14).
- ✅ Q-35 → А: удаление вишлиста физическое (D-14).
- ✅ Q-37 → А: желания в вишлисте — по `position`, порядок добавления; ручной перестановки нет.
- ✅ Q-38 → Б: список вишлистов — по `Wishlist.created_at`, новые первыми; ≤ 50 на профиль (D-15).
- ✅ Q-39 → А: у вишлиста только `title` 1…200 символов после обрезки; описания нет.
- ✅ Q-42 → А: вишлист — только к событию своего владельца (D-13).
- ✅ Q-43 → А: список событий — по `Event.created_at`, новые первыми; ≤ 50 на профиль (D-17).
- ✅ Q-44 → новая привязка к прошедшему разовому событию отклоняется, прежняя сохраняется (D-18).
- ✅ Q-45 → «сегодня» для проверки даты — дата в UTC−12 (D-16).
- ✅ Q-46 → признак `yearly` задаёт пользователь; форма предлагает его по типу, сервер из типа не выводит.
- ✅ Q-47 → А: удаление участника = удаление аккаунта по N-PRV-06 (D-20, `briefs/F7-admin-panel.md`).
- ✅ Q-51 → А: приглашения удалённого участника сохраняются, ссылки на его профиль обнуляются (D-20).
  - Пересмотр 2026-12-08 (ревью плана F7 `security-reviewer`, S-2): действующие приглашения удалённого отзываются при удалении; снятого с роли admin — остаются в силе (`specs/005-admin-panel/research.md`, R-15, RK-5).
- ✅ Q-56 → А: ссылка показывается владельцу один раз при выпуске; в БД только хеш (D-08, `briefs/F5-wishlist-access.md`).
- ✅ Q-57 → А: WishlistShare — только явно выбранным взрослым; новый участник доступа не получает.
- ✅ Q-65 → А: у ShareLink нет срока; действует до отзыва, удаления вишлиста или архива (ADR-005).
- ✅ Q-66 → А: получатель не скрывает и не отклоняет WishlistShare; поля для этого нет.
