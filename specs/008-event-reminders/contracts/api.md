# API Contract: F15 · Напоминания

Источники: `spec.md`, `research.md` (R-1…R-16), `data-model.md`. Префикс — `/api`.

## Общие правила

- Нужна сессия; гостевой токен её не заменяет — `401` (FR-032).
- Ошибки — конверт F1. Новых кодов нет. `Cache-Control: no-store` — по умолчанию.
- RM-2 требует `Origin` приложения (FR-033). Лимит RM-2 — 60 в минуту на пользователя: `429 RATE_LIMITED` с `Retry-After`; RM-1 без лимита (R-8).
- `X-Profile-Id` F8 игнорируется: ответ всегда вошедшего взрослого (R-6).
- Ответы не содержат данных о бронях, других получателях, ссылке, неоткрытых вишлистах и управляющем (FR-028…FR-031).

## Типы

```ts
type LocalDate = string; // YYYY-MM-DD

type ReminderWishlist = { id: string; title: string };

type Reminder = {
  eventId: string;
  eventTitle: string;
  yearly: boolean;
  occurrenceDate: LocalDate; // дата наступления, не дата события
  daysLeft: number; // целое, 0…14; 0 — сегодня
  ownerDisplayName: string;
  wishlists: ReminderWishlist[]; // ≥ 1, открытые последними первыми
};

type RemindersResponse = { reminders: Reminder[] };

type HideReminderInput = {
  today: LocalDate; // дата, с которой получен показанный список
  occurrenceDate: LocalDate; // из показанного напоминания
};
```

`eventId` нужен для RM-2; роуты EV- по нему получателю отвечают `404`.

## Роуты

| #    | Метод и путь                    | `assertCan`     | Вход                      | Успех                   | Ошибки                            | Требования                    |
| ---- | ------------------------------- | --------------- | ------------------------- | ----------------------- | --------------------------------- | ----------------------------- |
| RM-1 | `GET /reminders?today=<дата>`   | `reminder.view` | query `today`, обязателен | `200 RemindersResponse` | `400`, `401`, `403`               | FR-001…FR-018, FR-025…FR-032  |
| RM-2 | `POST /reminders/:eventId/hide` | `reminder.hide` | тело `HideReminderInput`  | `204`                   | `400`, `401`, `403`, `404`, `429` | FR-019…FR-025, FR-027, FR-033 |

Порядок отказов:

| Роут | Порядок                                                                                                                                                      |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| RM-1 | `400` → `401` → `403 FORBIDDEN`                                                                                                                              |
| RM-2 | `403 ORIGIN_NOT_ALLOWED` → `400` по телу → `429` → `401` → `403 FORBIDDEN` → формат `:eventId` (`404`) → основание (`404`) → действующее напоминание (`404`) |

## Уточнения

- RM-1: порядок — `occurrenceDate`, затем `eventId` по возрастанию. Нет напоминаний — `{ "reminders": [] }`. Страниц нет (R-7).
- RM-1: число элементов — значение счётчика (FR-017, SC-006).
- RM-1: скрытые напоминания в ответ не входят и не упоминаются.
- RM-2: сервер вычисляет срок по `today` и скрывает только его (R-5).
- RM-2: повтор и одновременные запросы в пределах лимита — `204`, одна строка (FR-022).
- RM-2: 61-й запрос за минуту — `429`, скрытие не создаётся. Запросы с `400` лимит не расходуют.
- RM-2: блокировка не получена за 5 с — `500 INTERNAL_ERROR`, скрытие не создаётся (R-5).
- RM-2: `404 NOT_FOUND` с одинаковым телом — чужое, другой семьи, несуществующее, неверный формат `:eventId`, нет основания, вне срока, `occurrenceDate` не равна вычисленной (FR-027).
- `today` и `occurrenceDate`: 1900-01-01…2100-12-31; `occurrenceDate` вне границ не принимается.

## Ошибки валидации

| Запрос                                                  | Ответ                                                           |
| ------------------------------------------------------- | --------------------------------------------------------------- |
| RM-1 без `today`                                        | `400`, `[{ "path": "today", "code": "invalid_type" }]`          |
| RM-1 `?today=2027-02-29`                                | `400`, `[{ "path": "today", "code": "invalid_format" }]`        |
| RM-1 `?today=2101-01-01`                                | `400`, `[{ "path": "today", "code": "too_big" }]`               |
| RM-2 `{ "today": "2027-02-14" }`                        | `400`, `[{ "path": "occurrenceDate", "code": "invalid_type" }]` |
| RM-2 `{ "today": "x", "occurrenceDate": "2027-02-28" }` | `400`, `[{ "path": "today", "code": "invalid_format" }]`        |

## Пример

`GET /api/reminders?today=2027-02-14`

```json
{
  "reminders": [
    {
      "eventId": "3f0c1a52-6b0e-4a55-9d0f-0d8f3f1f7a10",
      "eventTitle": "День рождения",
      "yearly": true,
      "occurrenceDate": "2027-02-28",
      "daysLeft": 14,
      "ownerDisplayName": "Анна",
      "wishlists": [{ "id": "9b8a7c11-2a40-4a0e-8a53-5d8f0c1b2e33", "title": "Книги" }]
    }
  ]
}
```

## Изоляция

- RM-2 — запись в `ISOLATION_COVERED_ROUTES` и `expectIsolated` (N-SEC-02).
- RM-1 параметра пути не имеет: изоляцию семей проверяет отдельный тест (AC-14).

## Схемы `packages/shared`

Файл `src/reminders/schemas.ts`; вносит `architect` в начале implement.

| Схема                     | Состав                                                                                       |
| ------------------------- | -------------------------------------------------------------------------------------------- |
| `remindersQuerySchema`    | `{ today: eventDateSchema }`                                                                 |
| `reminderSchema`          | Тип `Reminder`; `eventTitle` и `yearly` — поля `eventSchema`, имя — `displayNameValueSchema` |
| `remindersResponseSchema` | `{ reminders: reminderSchema[] }`                                                            |
| `hideReminderInputSchema` | `{ today, occurrenceDate }`, обе — `eventDateSchema`                                         |

`occurrenceDate` ответа — `z.iso.date()` без границ: наступление после 2100-12-31 не ломает сериализацию. Схемы ответа — без преобразований: сериализатор отбрасывает поля вне схемы (F2 R-13).

## Страницы web

| Место              | Изменение                                                                                                                                                      |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Навигация `Layout` | Счётчик у «Открытые мне» при числе > 0 на всех страницах с сессией                                                                                             |
| `/shared`          | Блок `RemindersBlock` между `h1` и списком: название события, дата, дни, имя владельца, ссылки `/shared/:wishlistId`, «Скрыть». Пусто или загрузка — блока нет |

- RM-2: `204` или `404` — напоминания обновляются без сообщения; другая ошибка, в том числе `429` (`errors.rateLimited`), — `role="alert"`, напоминание остаётся (R-9).
- Ошибка RM-1: счётчика нет, на `/shared` — сообщение, список работает.
- Гостевая `/s` RM-1 не вызывает.

## Ключи i18n

| Ключ                                      | ru                                                              | en                                                     |
| ----------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------ |
| `reminders.title`                         | Напоминания                                                     | Reminders                                              |
| `reminders.today`                         | сегодня                                                         | today                                                  |
| `reminders.daysLeft_{one,few,many,other}` | через {{count}} день / дня / дней / дня                         | in {{count}} day / days / days / days                  |
| `reminders.count_{one,few,many,other}`    | {{count}} напоминание / напоминания / напоминаний / напоминания | {{count}} reminder / reminders / reminders / reminders |
| `reminders.hide`                          | Скрыть                                                          | Hide                                                   |
| `reminders.hideLabel`                     | Скрыть: {{title}}                                               | Hide: {{title}}                                        |

Набор ключей в локалях одинаков: этого требует `i18n/index.test.ts` (R-11).
