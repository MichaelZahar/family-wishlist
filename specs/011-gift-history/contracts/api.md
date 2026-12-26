# API Contract: F9 · История подарков

Источники: `spec.md`, `research.md` (R-1…R-17), `data-model.md`. Префикс — `/api`. Правила ошибок, `Origin`, сессии и `Cache-Control` — прежние (`specs/010-reservations/contracts/api.md`, «Общие правила»).

## Общие правила

- Каждый запрос к `/api/` с сессией и каждый запрос гостя с действующим токеном сначала выполняет переход своей семьи (R-3). Ответ — уже после перехода (FR-004). Исключение — роуты `/api/auth/*`.
- Переход не удался — `500 INTERNAL_ERROR`. E-1…E-11, E-13, CH-1…CH-3, W-6 отвечают как обычно.
- «Сегодня» — дата в UTC−12; изменения берут её после блокировки владельца, а не при приходе запроса (R-6). Все даты — `YYYY-MM-DD`.
- «Просрочен» — день архива наступил, переход ещё не выполнен. Для изменений и броней такой вишлист — архивный; W-5 и EV-5 срок не проверяют (R-6).
- Приём запроса ограничен 30 с: `408` без конверта. Проверка — раз в 30 с, обрыв — не позже 60 с (R-6).
- Новые коды: `WISHLIST_ARCHIVED` (`409`), `WISH_GIFTED` (`409`).
- Ответы владельцу содержат о брони только `gifted`. Его источник — `gifted_wish` (R-8).

## Типы

```ts
// W-1…W-4, L-6, L-9: новое поле. SH-2 и G-1 его не содержат.
type Wish = {
  /* поля F2, F3 */
  gifted: boolean; // «Подарено» (FR-016)
};

// L-1…L-4, L-17: новые поля.
type Wishlist = {
  id: string;
  title: string;
  event: Event | null; // у архивного — null
  createdAt: string;
  isOpen: boolean; // у архивного — есть получатели
  archivesOn: string | null; // день архива активного вишлиста с событием (FR-006)
  archive: { eventTitle: string; eventDate: string } | null; // задан ⇔ вишлист в архиве (FR-009)
};

type ArchivedWishlistsResponse = { wishlists: Wishlist[]; nextCursor: string | null };

// SH-2: новое поле заголовка. G-1 его не содержит.
type RecipientWishlistHeader = SharedWishlistHeader & { archived: boolean };

// SH-3, L-16: новое поле у каждого варианта; L-16 получает вариант `taken`.
type SharedReservation =
  | { wishId: string; state: 'mine'; reservationId: string; gifted: boolean }
  | { wishId: string; state: 'taken'; gifted: boolean } // member; admin и L-16 — только обезличенная
  | { wishId: string; state: 'takenByMember'; reserverName: string; gifted: boolean }
  | {
      wishId: string;
      state: 'takenByGuest';
      reserverName: string;
      reservationId: string;
      gifted: boolean;
    };

// RS-2, RS-4, G-4: новое поле у обоих вариантов. У подаренной `changed` — всегда false.
type ReservationView = {
  /* поля F6 */
  gifted: boolean;
};
```

У архивного вишлиста `event` в SH-2 и SH-4 — `{ title, date: <наступление>, yearly: false }`.

## Новые роуты

| #    | Метод и путь                           | `assertCan`           | Вход                          | Успех                           | Ошибки                     | Требования             |
| ---- | -------------------------------------- | --------------------- | ----------------------------- | ------------------------------- | -------------------------- | ---------------------- |
| L-17 | `GET /wishlists/archive?cursor`        | `wishlist.view`       | `X-Profile-Id`, `{ cursor? }` | `200 ArchivedWishlistsResponse` | `400`, `401`, `403`, `404` | FR-009, FR-026, FR-044 |
| SH-4 | `GET /shared-wishlists/archive?cursor` | `wishlist.view`       | `{ cursor? }`                 | `200 SharedWishlistsResponse`   | `400`, `401`, `403`        | FR-026, FR-044         |
| RS-4 | `GET /reservations/gifted?cursor`      | `reservation.viewOwn` | `{ cursor? }`                 | `200 MyReservationsResponse`    | `400`, `401`, `403`        | FR-036, FR-037, FR-044 |

- L-17, SH-4: порядок — день архива, затем `id`, по убыванию. RS-4: `reservedAt`, затем `id`, по убыванию. Страница ≤ 50.
- Порядок отказов: L-17 — как L-6: `400` → `401` → `403` → профиль (`404`). SH-4 — как SH-1, RS-4 — как RS-2.
- `archive` и `gifted` — не UUID: пути не пересекаются с `:wishlistId` и `:reservationId`.
- SH-4 и RS-4 `X-Profile-Id` не читают.

## Изменения действующих роутов

| Роут                | Изменение                                                                                                                                                  | Требования                 |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- |
| L-1                 | Только активные                                                                                                                                            | FR-026                     |
| L-2                 | Предел 50 — по активным; отсчёт от «сегодня»                                                                                                               | FR-011, FR-003             |
| L-3, L-6, L-9, L-11 | Архивный вишлист читается; L-11: `link.active` — `false`                                                                                                   | FR-026, FR-027             |
| L-4                 | Архивный — `409 WISHLIST_ARCHIVED`. Другое событие — отсчёт заново                                                                                         | FR-003, FR-028             |
| L-5, L-13           | Работают и в архиве                                                                                                                                        | FR-029                     |
| L-7                 | Архивный — `409 WISHLIST_ARCHIVED`; новое для вишлиста подаренное желание — `409 WISH_GIFTED`, состав не изменён                                           | FR-020, FR-024, FR-028     |
| L-8, L-12, L-14     | Архивный — `409 WISHLIST_ARCHIVED`                                                                                                                         | FR-024, FR-028             |
| L-10                | Только активные вишлисты                                                                                                                                   | FR-020                     |
| L-15                | Архивный — `204`, активной ссылки нет                                                                                                                      | FR-010                     |
| EV-4                | Смена `date` или `yearly` — отсчёт заново у активных вишлистов события; архивные не меняются. Есть просроченный — `409 WISHLIST_ARCHIVED`, событие прежнее | FR-003, FR-004, FR-009     |
| EV-5                | Архивные вишлисты не меняются. Просроченный удалению не мешает: `409` нет, вишлист остаётся без события и в архив не уходит (R-6)                          | FR-007, FR-009             |
| SH-1                | Только активные                                                                                                                                            | FR-026                     |
| SH-2                | Поле `archived`; архивный вишлист читается                                                                                                                 | FR-026, FR-030             |
| SH-3, L-16          | Поле `gifted`; работают в архиве; обезличенная — `taken`                                                                                                   | FR-017, FR-031, FR-041     |
| RS-1                | Желание видно только через активный вишлист, иначе `404`. Подаренное — `409 WISH_ALREADY_RESERVED`, в том числе своё                                       | FR-019, FR-030             |
| RS-2                | Только активные брони                                                                                                                                      | FR-036                     |
| RS-3                | Снимает и подаренную бронь: свою или чужую гостевую. Чужая участника и обезличенная — `404`                                                                | FR-032, FR-034, FR-035     |
| G-1, G-2            | Вишлист в архиве — `404`, как по отозванной ссылке, независимо от `revoked_at`. G-2: подаренное — в `wishIds`                                              | FR-010, FR-018             |
| G-3                 | Вишлист в архиве или просрочен — `404`. Подаренное — `409 WISH_ALREADY_RESERVED`                                                                           | FR-010, FR-019             |
| G-4                 | Поле `gifted`. После архива — без текущих данных желания: активная — как в F6 после отзыва, подаренная — всегда `unavailable`                              | FR-037, спека, Assumptions |
| G-5                 | Снимает и подаренную бронь                                                                                                                                 | FR-033                     |
| E-12                | Подаренные брони обезличиваются; ответ и отказы прежние                                                                                                    | FR-041, FR-042             |
| W-4, W-5            | Лента — только по активным вишлистам; ответы, кроме `gifted`, прежние                                                                                      | FR-039                     |
| RM-1, RM-2          | Архивный вишлист — не основание                                                                                                                            | FR-040                     |

## Уточнения

- L-7: порядок — вишлист (`404`) → `WISHLIST_ARCHIVED` → желания (`404`) → `WISH_GIFTED`. Подаренное, которое уже в вишлисте, отказа не даёт.
- EV-4: порядок — событие (`404`) → дата (`400`) → `WISHLIST_ARCHIVED`.
- L-8 архивного вишлиста — `409` до поиска желания: ответ один для любого желания (FR-024).
- `WISH_GIFTED` не называет желания, дарящего и времени.
- Желание с непереведённой бронью для владельца не отличается от свободного: `gifted: false`, L-7 — успех (FR-022).
- RS-3 и G-5 не различают «Отменить» и «Не подарил(а)»: запрос из открытой вкладки после перехода снимает отметку.
- G-4 подаренной брони: `status: 'unavailable'`, `gifted: true`, `title` на момент брони, `ownerDisplayName`, `reservedAt` — и у удалённого желания. Пометку «недоступно» гостевые экраны у неё не показывают; RS-4 показывает пометки по F6.
- RS-1 и G-3 ждут переход своей семьи; не дождались 5 с — `500`, брони нет.
- G-2 и `409` гостю слова «подарено» не содержат (FR-018).
- `archivesOn` нет в SH-1, SH-2, SH-4, G-1.

## Изоляция

- L-17 — в `PROFILE_SCOPED_ROUTES` (27 роутов) с `expectProfileIsolated`.
- L-17, SH-4 — в `COMPARED_ROUTES`; RS-4 — в `EXCLUDED_ROUTES` с причиной RS-2 и отдельным сравнением.
- Параметра пути у новых роутов нет: `ISOLATION_COVERED_ROUTES` не меняется; тест двух семей — на L-17, SH-4, RS-4 (AC-13).

## Схемы `packages/shared`

Вносит `architect` первой задачей implement.

| Файл                      | Схема                                                                                                                        |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `wishes/schemas.ts`       | `wishSchema` + `gifted`                                                                                                      |
| `wishlists/schemas.ts`    | `wishlistSchema` + `archivesOn`, `archive`; `archivedWishlistsResponseSchema`, `archivedWishlistsQuerySchema` (курсор ≤ 128) |
| `wishlists/shared.ts`     | `recipientWishlistPageSchema` для SH-2; `sharedWishlistPageSchema` G-1 не меняется                                           |
| `reservations/schemas.ts` | `gifted` у вариантов SH-3, L-16 и `ReservationView`; `taken` в L-16                                                          |
| `auth/errors.ts`          | `ERROR_CODES` + `WISHLIST_ARCHIVED`, `WISH_GIFTED` — в одной фазе с `errors.ts`, `error-message.ts`, `ru`, `en` (P-30)       |

## Страницы web

| Место                                         | Изменение                                                                                                                                                                |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/wishlists`, `/wishlists/:id`                | Строка «Уйдёт в архив …» при `archivesOn`; ссылка «Архив» — только на `/wishlists`                                                                                       |
| `/wishlists/archive`, `/profiles/:id/…`       | Список архива: название, событие, дата наступления; «Показать ещё»; пустое состояние                                                                                     |
| `/wishlists/:id` в архиве                     | Метка «В архиве»; нет «Добавить», «Изменить», «Исключить», открытия доступа и ссылки; есть «Удалить» и «Отозвать»; удаление ведёт в «Архив»                              |
| `/wishlists/:id/add`, `/edit` в архиве        | Сообщение `errors.wishlistArchived` и ссылка на вишлист вместо формы                                                                                                     |
| `/wishes`, `/wishes/:id`, строки вишлиста     | «Подарено» текстом                                                                                                                                                       |
| `/wishlists/:id/add`                          | У подаренного флажок недоступен, рядом «Подарено»                                                                                                                        |
| `/wishes/:id`, блок «Вишлисты»                | У подаренного недоступны флажки вишлистов, в которые оно не входит; снять отметку там, где входит, можно. `409 WISH_GIFTED` — сообщение и перечитывание желания (FR-020) |
| `/shared`, `/shared/archive`, `/shared/:id`   | Ссылка «Архив» — только на `/shared`; список архива; `/shared/:id` в архиве — метка «В архиве», нет «Забронировать»                                                      |
| Строка желания, SH-3 и L-16                   | «Вы подарили» · «Подарено» · «Подарено:» с именем; «Не подарил(а)» — при `reservationId`                                                                                 |
| `/reservations`                               | Раздел «Подаренные» (`h2`) со своим «Показать ещё»                                                                                                                       |
| `/s/reservation`, «Мои брони в этом браузере» | «Вы подарили», «Не подарил(а)»; без пометки «недоступно», цены, магазина и ссылки на товар                                                                               |
| `/s`, строка желания                          | Подарено этим гостем через другой вишлист — «Вы подарили», «Не подарил(а)» и личная ссылка; данные — G-4 по токену браузера                                              |

- Итог «Не подарил(а)»: `role="status"` — `history.notGifted.done`, фокус — по таблице F6 «Итог действия и фокус» для RS-3 и G-5; `404` — перечитывание без ошибки.
- В архивной строке не осталось ни действия, ни состояния — фокус на `h1`.
- Предупреждение `history.ownerNotice` (FR-021): у «Забронировать», в форме гостя; у активной брони доступного желания — в «Мои брони», «Мои брони в этом браузере» и на `/s/reservation`.
- Подтверждения удаления желания, события, вишлиста и участника не меняются и о бронях не говорят (US3.3, FR-042). У смены даты подтверждения нет: `/events/:id/edit` сразу отправляет EV-4, форма и сообщения о бронях не говорят.

## Ключи i18n

| Ключ                       | ru                                                            | en                                                                           |
| -------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `history.archive.link`     | Архив                                                         | Archive                                                                      |
| `history.archive.title`    | Архив вишлистов                                               | Archived wishlists                                                           |
| `history.archive.empty`    | В архиве пусто.                                               | The archive is empty.                                                        |
| `history.archive.loadMore` | Показать ещё                                                  | Show more                                                                    |
| `history.archive.mark`     | В архиве, изменить нельзя                                     | Archived, read-only                                                          |
| `history.archive.on`       | Уйдёт в архив {{date}}                                        | Moves to the archive on {{date}}                                             |
| `history.gifted`           | Подарено                                                      | Given                                                                        |
| `history.giftedBy`         | Подарено:                                                     | Given by:                                                                    |
| `history.giftedByYou`      | Вы подарили                                                   | You gave this                                                                |
| `history.ownerNotice`      | После события владелец увидит «Подарено» — без имени.         | After the event the owner will see “Given”, without a name.                  |
| `history.my.title`         | Подаренные                                                    | Given gifts                                                                  |
| `history.my.empty`         | Подаренных пока нет.                                          | No given gifts yet.                                                          |
| `history.notGifted.action` | Не подарил(а)                                                 | Not given                                                                    |
| `history.notGifted.label`  | Не подарил(а): {{title}}                                      | Not given: {{title}}                                                         |
| `history.notGifted.title`  | Снять отметку «Подарено»?                                     | Remove the “Given” mark?                                                     |
| `history.notGifted.text`   | Желание снова станет свободным. Отметка у владельца исчезнет. | The wish will become available again. The owner will no longer see the mark. |
| `history.notGifted.submit` | Снять отметку                                                 | Remove mark                                                                  |
| `history.notGifted.back`   | Не снимать                                                    | Keep it                                                                      |
| `history.notGifted.done`   | Отметка снята.                                                | Mark removed.                                                                |
| `errors.wishlistArchived`  | Вишлист в архиве, изменить его нельзя.                        | This wishlist is archived and can’t be changed.                              |
| `errors.wishGifted`        | Среди выбранных есть подаренное желание. Обновите список.     | One of the selected wishes has already been given. Refresh the list.         |
