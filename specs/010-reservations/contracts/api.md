# API Contract: F6 · Бронирование

Источники: `spec.md`, `research.md` (R-1…R-18), `data-model.md`. Префикс — `/api`.

## Общие правила

- SH-3, L-16, RS-1…RS-3 требуют сессию; гостевые токены её не заменяют — `401` (FR-050).
- G-2…G-5 — `session: 'skip'`, `credentials: 'omit'` в web, `X-Robots-Tag: noindex`, `GET` без `HEAD` (ADR-009). Сессия прав не добавляет (FR-028).
- Изменяющие роуты требуют `Origin` приложения: `403 ORIGIN_NOT_ALLOWED`.
- Ошибки — конверт F1. Новый код — `WISH_ALREADY_RESERVED` (`409`). `Cache-Control: no-store` — по умолчанию.
- Токены — не в пути и не в query (FR-031).
- Схемы и ответы W-, L-1…L-15, EV-, CH-, SH-1, SH-2, G-1, RM- не меняются (R-5).

## Типы

```ts
// SH-3, admin и member. Желания нет в списке — оно свободно.
type SharedReservation =
  | { wishId: string; state: 'mine'; reservationId: string }
  | { wishId: string; state: 'taken' } // только member
  | { wishId: string; state: 'takenByMember'; reserverName: string } // только admin
  | { wishId: string; state: 'takenByGuest'; reserverName: string; reservationId: string }; // только admin

// L-16: управляющий детским профилем.
type NamedReservation = Exclude<SharedReservation, { state: 'taken' }>;

type SharedReservationsResponse = { reservations: SharedReservation[] };
type WishlistReservationsResponse = { reservations: NamedReservation[] };

type CreateReservationInput = { wishId: string };

// Одно правило показа для «Мои брони» и личной ссылки (R-11).
type ReservationView =
  | {
      status: 'available';
      changed: boolean;
      title: string; // текущее
      price: string | null;
      currency: string | null;
      store: string | null;
      url: string | null;
      ownerDisplayName: string;
      reservedAt: string; // ISO 8601, UTC
    }
  | {
      status: 'unavailable' | 'deleted';
      title: string; // на момент брони
      ownerDisplayName: string;
      reservedAt: string;
    };

type MyReservation = ReservationView & { id: string };
type MyReservationsResponse = { reservations: MyReservation[]; nextCursor: string | null };

type ReservedWishesResponse = { wishIds: string[] };

type CreateGuestReservationInput = {
  wishId: string;
  guestName: string; // 1…50 после очистки
  reservationToken: string; // ^[A-Za-z0-9_-]{43}$, создаёт браузер
};
```

Типы `price`, `currency`, `store`, `url` повторяют поля `sharedWishSchema`.

## Роуты

| #    | Метод и путь                                     | `assertCan`           | Вход                                        | Успех                              | Ошибки                            | Требования                                            |
| ---- | ------------------------------------------------ | --------------------- | ------------------------------------------- | ---------------------------------- | --------------------------------- | ----------------------------------------------------- |
| SH-3 | `GET /shared-wishlists/:wishlistId/reservations` | `reservation.view`    | —                                           | `200 SharedReservationsResponse`   | `401`, `403`, `404`               | FR-005, FR-006, FR-010, FR-012, FR-017, FR-019…FR-021 |
| L-16 | `GET /wishlists/:wishlistId/reservations`        | `reservation.view`    | `X-Profile-Id` детского профиля             | `200 WishlistReservationsResponse` | `401`, `403`, `404`               | FR-005, FR-006, FR-012, FR-018, FR-020, FR-021        |
| RS-1 | `POST /reservations`                             | `reservation.create`  | `CreateReservationInput`                    | `204`                              | `400`, `401`, `403`, `404`, `409` | FR-001…FR-004, FR-009…FR-011, FR-013, FR-049, FR-050  |
| RS-2 | `GET /reservations?cursor`                       | `reservation.viewOwn` | query `{ cursor? }`                         | `200 MyReservationsResponse`       | `400`, `401`, `403`               | FR-038…FR-044                                         |
| RS-3 | `DELETE /reservations/:reservationId`            | `reservation.cancel`  | —                                           | `204`                              | `401`, `403`, `404`               | FR-007, FR-008, FR-013, FR-035…FR-037, FR-043, FR-049 |
| G-2  | `GET /public/wishlist/reserved`                  | `reservation.view`    | `Authorization`: токен ссылки               | `200 ReservedWishesResponse`       | `404`, `429`                      | FR-005, FR-019, FR-023, FR-024                        |
| G-3  | `POST /public/reservations`                      | `reservation.create`  | токен ссылки, `CreateGuestReservationInput` | `204`                              | `400`, `403`, `404`, `409`, `429` | FR-003, FR-004, FR-010, FR-022, FR-026…FR-028, FR-030 |
| G-4  | `GET /public/reservation`                        | `reservation.viewOwn` | `Authorization`: токен брони                | `200 ReservationView`              | `404`, `429`                      | FR-029, FR-030, FR-033, FR-034, FR-040…FR-044         |
| G-5  | `DELETE /public/reservation`                     | `reservation.cancel`  | `Authorization`: токен брони                | `204`                              | `403`, `404`, `429`               | FR-008, FR-032, FR-034, FR-037                        |

Порядок отказов:

| Роут | Порядок                                                                                                                                               |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| SH-3 | `401` → `403 FORBIDDEN` → формат `:wishlistId` и доступ (`404`)                                                                                       |
| L-16 | Как L-6: `401` → `403 FORBIDDEN` → выбранный профиль (`404`) → свой профиль (`404`) → вишлист (`404`)                                                 |
| RS-1 | `403 ORIGIN_NOT_ALLOWED` → `400` → `401` → `403 FORBIDDEN` → желание видно (`404`) → занято (`409`)                                                   |
| RS-2 | `400` → `401` → `403 FORBIDDEN`                                                                                                                       |
| RS-3 | `403 ORIGIN_NOT_ALLOWED` → `401` → `403 FORBIDDEN` → формат `:reservationId` и право (`404`)                                                          |
| G-2  | `429` → токен ссылки (`404`) → `403 FORBIDDEN`                                                                                                        |
| G-3  | `403 ORIGIN_NOT_ALLOWED` → `400` → `429` (60 в минуту) → токен ссылки (`404`) → `403 FORBIDDEN` → `429` (10 в час) → желание (`404`) → занято (`409`) |
| G-4  | `429` → токен брони (`404`) → `403 FORBIDDEN`                                                                                                         |
| G-5  | `403 ORIGIN_NOT_ALLOWED` → `429` → токен брони (`404`) → `403 FORBIDDEN`                                                                              |

## Уточнения

- SH-3, L-16, G-2: занятые желания всего вишлиста, без страниц; удалённых и исключённых желаний нет. Порядок не определён. Нет занятых — пустой массив.
- SH-3: `takenByMember` и `takenByGuest` получает только admin, `taken` — только member (R-6). Времени брони нет.
- L-16: свой вишлист и вишлист другого профиля — одинаковый `404` (S-6 F8).
- SH-3, RS-1…RS-3: `X-Profile-Id` игнорируется; дарящий — вошедший взрослый (FR-002, ✅ Q-68).
- RS-1: бронь уже своего желания — `204`, строка одна (FR-009).
- RS-1: `404` с одинаковым телом — своё желание, чужое без доступа, удалённое, другой семьи, желание ребёнка вне его вишлистов. Наличие брони ответ не меняет (FR-010, FR-013).
- RS-1, G-3: `409` имени и времени не содержит.
- RS-2: порядок — `reservedAt`, затем `id`, по убыванию; ≤ 50 на страницу. Испорченный курсор — `400`, поле `cursor`.
- RS-3: `204` — своя бронь в любом состоянии; гостевая бронь желания, видимого admin в чужом вишлисте или управляющему в вишлисте ребёнка. Остальное — одинаковый `404` (FR-036).
- G-3: повтор с тем же `wishId` и `reservationToken` — `204`; имя первой брони не меняется (R-3). Тот же токен для другого желания — `409`.
- G-3: 11-й запрос за час с одной ссылки и IP — `429` с `Retry-After`, брони нет. `400` лимит 10 в час не расходует.
- G-2…G-5 и G-1 делят 60 запросов в минуту на IP.
- G-3: лимит 10 в час считается по ссылке из `Authorization` и IP; 10-й запрос проходит. `x-ratelimit-*` в ответе — только общего лимита 60 в минуту.
- G-2, G-3: ссылка отозвана после установления субъекта — тот же `404`: условие ссылки проверяет и запрос данных (R-4).
- G-4: ни `id`, ни имени гостя, ни `wishId` в ответе нет.
- G-2, G-4, G-5: `404` с одинаковым телом — нет заголовка, неверный формат, токен не найден, ссылка отозвана, бронь отменена или стёрта (FR-034).
- Блокировка не получена за 5 с — `500 INTERNAL_ERROR`, данные не меняются (R-4).

## Ошибки валидации

| Запрос                                                      | Ответ                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------------- |
| RS-1 `{ "wishId": "x" }`                                    | `400`, `[{ "path": "wishId", "code": "invalid_format" }]`           |
| G-3, `guestName` пустое, из пробелов или символов FR-043 F5 | `400`, `[{ "path": "guestName", "code": "too_small" }]`             |
| G-3, `guestName` из 51 символа                              | `400`, `[{ "path": "guestName", "code": "too_big" }]`               |
| G-3, управляющий символ ASCII внутри `guestName`            | `400`, `[{ "path": "guestName", "code": "invalid_format" }]`        |
| G-3, `reservationToken` не 43 символа base64url             | `400`, `[{ "path": "reservationToken", "code": "invalid_format" }]` |

## Пример

`GET /api/shared-wishlists/9b8a7c11-2a40-4a0e-8a53-5d8f0c1b2e33/reservations`, admin:

```json
{
  "reservations": [
    {
      "wishId": "3f0c1a52-6b0e-4a55-9d0f-0d8f3f1f7a10",
      "state": "takenByMember",
      "reserverName": "Борис"
    }
  ]
}
```

## Изоляция

- SH-3, L-16, RS-3 — запись в `ISOLATION_COVERED_ROUTES` и `expectIsolated` (N-SEC-02).
- L-16 — запись в `PROFILE_SCOPED_ROUTES` и `expectProfileIsolated`.
- RS-1, RS-2, G-2…G-5 параметра пути не имеют: отдельный тест двух семей (AC-18).

## Схемы `packages/shared`

Файл `src/reservations/schemas.ts`; вносит `architect` первой задачей implement.

| Схема                                | Состав                                                        |
| ------------------------------------ | ------------------------------------------------------------- |
| `sharedReservationsResponseSchema`   | `discriminatedUnion('state')`, четыре варианта                |
| `wishlistReservationsResponseSchema` | Три варианта, без `taken`                                     |
| `createReservationInputSchema`       | `{ wishId: z.uuid() }`                                        |
| `myReservationsQuerySchema`          | `{ cursor? }`, как у W-1                                      |
| `reservationViewSchema`              | Объединение по `status`; поля желания — из `sharedWishSchema` |
| `myReservationsResponseSchema`       | `{ reservations, nextCursor }`                                |
| `reservedWishesResponseSchema`       | `{ wishIds: z.uuid()[] }`                                     |
| `guestNameSchema`                    | Как `displayNameSchema`, предел 50                            |
| `reservationTokenSchema`             | `^[A-Za-z0-9_-]{43}$`                                         |
| `createGuestReservationInputSchema`  | `{ wishId, guestName, reservationToken }`                     |

- `ERROR_CODES` + `WISH_ALREADY_RESERVED` — в одной фазе с `errors.ts`, `error-message.ts`, `ru`, `en` (P-30).
- Схемы ответа — без преобразований; поля вне схемы сериализатор отбрасывает (F2 R-13).

## Страницы web

| Место                                 | Изменение                                                                                                                     |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `/shared`                             | Ссылка «Мои брони» под `h1`, всегда                                                                                           |
| `/shared/:wishlistId`                 | Состояние и действие в строке желания; admin — имя, метка «гость», «Отменить» у гостевой брони                                |
| `/profiles/:id/wishlists/:wishlistId` | То же по L-16; у своего вишлиста запроса и элементов нет                                                                      |
| `/reservations`                       | «Мои брони»: список, пометка, «Отменить», «Показать ещё»                                                                      |
| `/s#<токен>`                          | «Показать занятые» с предупреждением при ≥ 1 желании; форма брони; личная ссылка; кнопка «Мои брони в этом браузере» — всегда |
| `/s/reservation#<токен>`              | Одна бронь; «Отменить»; нет брони — одно сообщение                                                                            |

- Отмена — через `ConfirmDialog`; бронь — без подтверждения (FR-007).
- `409` — сообщение в строке, состояние перечитывается. `404` RS-1 и G-3 — «Желание недоступно», список перечитывается.
- `404` RS-3 и G-5 — состояние перечитывается без ошибки: брони уже нет.
- Состояние — текст в строке, не только цвет; итог действия — `role="status"`, фокус — по таблице «Итог действия и фокус» (FR-052).
- Имя дарящего и название желания — в `<bdi>`, метка «гость» — отдельным элементом; в диалоге отмены — в теле, не в заголовке (S-8).
- Имени гостя в атрибутах элементов нет (R-14).
- `/s`: «Вы забронировали» без действия — только при `401` E-2. Вошёл, загрузка или другая ошибка E-2 — после «Показать занятые»; до него G-4 не отправляется (R-12).
- «Мои брони в этом браузере» — кнопка раскрытия, есть на `/s` всегда, в том числе без записей и при недействительной ссылке; рядом `reservations.guest.ownerWarning`. G-4 — после раскрытия.
- G-2 — только после «Показать занятые»; смена фрагмента сбрасывает показ и гостевой кэш. `/s/reservation` — с учётом регистра.
- Смена пользователя в любой вкладке убирает данные прежнего со всех открытых страниц (R-13).
- Ссылка желания в «Мои брони» — `WishUrl`; картинки нет.
- Даты и цены на `/s` и `/s/reservation` — по первой локали браузера, на остальных страницах — по языку интерфейса (R-12).

### Итог действия и фокус

| Событие                                  | `role="status"`          | Фокус после                                                           |
| ---------------------------------------- | ------------------------ | --------------------------------------------------------------------- |
| RS-1 — `204`                             | `reservations.mine`      | «Отменить» той же строки                                              |
| G-3 — `204`                              | `reservations.mine`      | Поле личной ссылки: `SecretLinkPanel` открыта в той же строке         |
| RS-3 или G-5 — `204`, строка желания     | `reservations.cancelled` | «Забронировать» той же строки                                         |
| RS-3 — `204`, `/reservations`            | `reservations.cancelled` | `h1` страницы, `tabIndex={-1}`                                        |
| G-5 — `204`, «Мои брони в этом браузере» | `reservations.cancelled` | Кнопка раскрытия блока                                                |
| G-5 — `204`, `/s/reservation`            | `reservations.cancelled` | `h1` страницы, `tabIndex={-1}`                                        |
| RS-3 или G-5 — `404`                     | —                        | Как при `204`; строка без действия — текст состояния, `tabIndex={-1}` |
| RS-1 или G-3 — `409`, `404`              | —                        | Кнопка действия строки; её нет — текст состояния, `tabIndex={-1}`     |
| «Показать личную ссылку»                 | —                        | Поле личной ссылки                                                    |
| «Скрыть ссылку»                          | —                        | «Показать личную ссылку»                                              |

- Элемент `role="status"` есть на странице до действия и не исчезает вместе со строкой брони.
- `reservations.cancelled` — только при `204`: `404` не означает, что бронь отменена.
- Строка исчезла после перечитывания (желание удалено или исключено): фокус — `h1` страницы, `tabIndex={-1}`. RS-1 — `404`: текст «Желание недоступно.» остаётся в `role="status"` страницы.
- Фокус переводится после перечитывания состояния. Фокус, который пользователь за время запроса перевёл на другой элемент, не перехватывается, как в F15 (R-11).
- SH-3 упал при перечитывании: прежние состояния остаются, рядом — `reservations.loadError` и «Повторить».
- То же после `204` RS-1: в `role="status"` — `reservations.mine`, в строке до «Повторить» — прежнее действие. Повтор RS-1 безопасен (FR-009).
- G-3 — `204`, а пользователь за время запроса перевёл фокус: панель не открывается, в строке — «Показать личную ссылку».
- «Мои брони в этом браузере» раскрыт в момент G-3 `204`: новая бронь читается одним G-4 и появляется в блоке.
- «Показать занятые» остаётся на странице, фокус не переводится; повторное нажатие перечитывает G-2. Отказ G-2 — `role="alert"` с текстом по коду, `404` — экран недействительной ссылки, фокус не переводится. G-2 упал при перечитывании — прежние состояния остаются, как у SH-3.
- «Показать личную ссылку» связана с названием желания через `aria-describedby`.
- `/s/reservation` после G-5 `204`: только «Бронь отменена.», без `reservations.link.notFound`; после `404` — `reservations.link.notFound`.
- Отказ G-5, кроме `404`, — `role="alert"` там, где нажата «Отменить»: в строке, в блоке или на странице личной ссылки.
- G-5 `204` и `404` на `/s/reservation` удаляют запись этого браузера с тем же токеном (R-12).
- RS-3 чужой гостевой брони — только для видимого желания (R-7): удалённое или исключённое желание — `404`, такую бронь снимает гость.
- «Повторить» исчезла после успешного перечитывания: фокус — `h1`.
- `role="status"` и сообщения строки — после перечитывания SH-2 и SH-3.
- SH-2 при перечитывании ответил отказом или ошибкой (в том числе доступ отозван): страницу заменяет экран F5, фокус не переводится — принятое ограничение, как в F5.
- «Скопировать ссылку» объявляет `reservations.guest.linkCopied` в `role="status"` панели; буфер недоступен — ссылка выделена.

## Ключи i18n

| Ключ                                  | ru                                                                                    | en                                                                                |
| ------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `reservations.reserve`                | Забронировать                                                                         | Reserve                                                                           |
| `reservations.reserveLabel`           | Забронировать: {{title}}                                                              | Reserve: {{title}}                                                                |
| `reservations.cancel`                 | Отменить                                                                              | Cancel                                                                            |
| `reservations.cancelLabel`            | Отменить бронь: {{title}}                                                             | Cancel reservation: {{title}}                                                     |
| `reservations.mine`                   | Вы забронировали                                                                      | Reserved by you                                                                   |
| `reservations.taken`                  | Занято                                                                                | Taken                                                                             |
| `reservations.takenBy`                | Занято:                                                                               | Taken:                                                                            |
| `reservations.guestLabel`             | гость                                                                                 | guest                                                                             |
| `reservations.wishUnavailable`        | Желание недоступно.                                                                   | This wish is unavailable.                                                         |
| `reservations.loadError`              | Не удалось загрузить брони.                                                           | Could not load reservations.                                                      |
| `reservations.retry`                  | Повторить                                                                             | Retry                                                                             |
| `reservations.confirm.title`          | Отменить бронь?                                                                       | Cancel the reservation?                                                           |
| `reservations.confirm.text`           | Желание снова станет свободным.                                                       | The wish will become available again.                                             |
| `reservations.confirm.guestText`      | Бронь гостя будет снята. Гость увидит, что брони больше нет.                          | The guest’s reservation will be removed. The guest will see it is gone.           |
| `reservations.confirm.submit`         | Отменить бронь                                                                        | Cancel reservation                                                                |
| `reservations.confirm.back`           | Не отменять                                                                           | Keep it                                                                           |
| `reservations.my.title`               | Мои брони                                                                             | My reservations                                                                   |
| `reservations.my.empty`               | У вас нет броней.                                                                     | You have no reservations.                                                         |
| `reservations.my.loadMore`            | Показать ещё                                                                          | Show more                                                                         |
| `reservations.reservedAt`             | Забронировано: {{date}}                                                               | Reserved: {{date}}                                                                |
| `reservations.mark.changed`           | изменено                                                                              | changed                                                                           |
| `reservations.mark.unavailable`       | недоступно                                                                            | unavailable                                                                       |
| `reservations.mark.deleted`           | удалено                                                                               | deleted                                                                           |
| `reservations.guest.showTaken`        | Показать занятые                                                                      | Show taken wishes                                                                 |
| `reservations.guest.ownerWarning`     | Если это ваш вишлист, не нажимайте: показ раскроет сюрприз.                           | If this is your wishlist, do not press: it will spoil the surprise.               |
| `reservations.guest.takenShown`       | Занятые желания отмечены.                                                             | Taken wishes are marked.                                                          |
| `reservations.guest.name`             | Ваше имя                                                                              | Your name                                                                         |
| `reservations.guest.nameNotice`       | Имя увидят администраторы семьи с доступом к вишлисту и управляющий детским профилем. | Your name is visible to family admins with access and to a child profile manager. |
| `reservations.guest.close`            | Закрыть                                                                               | Close                                                                             |
| `reservations.guest.linkLabel`        | Личная ссылка брони                                                                   | Your reservation link                                                             |
| `reservations.guest.linkHint`         | Сохраните ссылку: по ней можно отменить бронь с любого устройства.                    | Save this link: it lets you cancel from any device.                               |
| `reservations.guest.copyLink`         | Скопировать ссылку                                                                    | Copy link                                                                         |
| `reservations.guest.linkCopied`       | Ссылка скопирована.                                                                   | Link copied.                                                                      |
| `reservations.guest.hideLink`         | Скрыть ссылку                                                                         | Hide link                                                                         |
| `reservations.guest.showLink`         | Показать личную ссылку                                                                | Show reservation link                                                             |
| `reservations.guest.browserList`      | Мои брони в этом браузере                                                             | My reservations in this browser                                                   |
| `reservations.guest.browserListEmpty` | В этом браузере броней нет.                                                           | No reservations in this browser.                                                  |
| `reservations.link.title`             | Ваша бронь                                                                            | Your reservation                                                                  |
| `reservations.link.notFound`          | Брони нет. Она отменена или ссылка неверна.                                           | No reservation. It was cancelled or the link is invalid.                          |
| `reservations.cancelled`              | Бронь отменена.                                                                       | Reservation cancelled.                                                            |
| `errors.wishAlreadyReserved`          | Желание уже занято.                                                                   | This wish is already taken.                                                       |

`reservations.takenBy`: после текста — имя в `<bdi>`, у гостя затем `reservations.guestLabel`. Тело диалога отмены: название желания, у гостевой брони — имя с меткой, затем текст.

Набор ключей в локалях одинаков: этого требует `i18n/index.test.ts`.
