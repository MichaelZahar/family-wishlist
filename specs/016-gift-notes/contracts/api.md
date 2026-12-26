# API Contract: F16 · Идеи подарков

Префикс `/api`. Общие правила — прежние. Новый код: `GIFT_NOTE_LIMIT_REACHED`, `409`.

```ts
type GiftNoteRecipientInput = { profileId: uuid } | { name: DisplayName };
type GiftNoteInput = {
  title: WishTitle;
  description?: WishDescription | null;
  url?: WishUrl | null;
  imageUrl?: WishImageUrl | null; // только вместе с url
  recipients: GiftNoteRecipientInput[]; // 1…20
};
type GiftNoteRecipient = { profileId: uuid | null; name: string }; // null — введённое имя
type GiftNote = {
  id: uuid;
  title: string;
  description: string | null;
  url: string | null;
  imageUrl: string | null;
  recipients: GiftNoteRecipient[]; // 0 — получателя больше нет в семье
  createdAt: datetime;
};
type GiftNotesResponse = { notes: GiftNote[] }; // новые первыми, ≤ 200
type GiftNoteRecipientsResponse = {
  members: { profileId: uuid; displayName: string }[]; // без актора; взрослые, затем детские профили
  names: { id: uuid; name: string }[]; // недавние первыми, ≤ 200
};
```

| ID   | Роут                                       | Ответ                            | Ошибки                                      |
| ---- | ------------------------------------------ | -------------------------------- | ------------------------------------------- |
| GN-1 | `GET /gift-notes`                          | `200 GiftNotesResponse`          | `401`                                       |
| GN-2 | `POST /gift-notes`                         | `201 GiftNote`                   | `400`, `401`, `409 GIFT_NOTE_LIMIT_REACHED` |
| GN-3 | `PUT /gift-notes/:noteId`                  | `200 GiftNote`, полная замена    | `400`, `401`, `404`                         |
| GN-4 | `DELETE /gift-notes/:noteId`               | `204`                            | `401`, `404`                                |
| GN-5 | `GET /gift-notes/recipients`               | `200 GiftNoteRecipientsResponse` | `401`                                       |
| GN-6 | `DELETE /gift-notes/names/:nameId`         | `204`                            | `401`, `404`                                |
| GN-7 | `GET /gift-notes/for-wishlist/:wishlistId` | `200 GiftNotesResponse`          | `401`, `404` — нет доступа, свой вишлист    |

- Получатель не из семьи, сам актор — `400 VALIDATION_ERROR`, `fields: [{ path: 'recipients', code: 'custom' }]`.
- GN-7: вишлист открыт актору или принадлежит ребёнку под его управлением.
- `imageUrl` без `url` — `400 VALIDATION_ERROR`, `fields: [{ path: 'imageUrl', code: 'custom' }]`.
- Название и картинка по ссылке — прежний W-6.

## Страницы web

| Страница                    | Содержание                                                                   |
| --------------------------- | ---------------------------------------------------------------------------- |
| Шапка                       | «Идеи подарков» — после «Обновления»; уже 640 px — под «Меню»                |
| `/gift-notes`               | Список, «Записать идею», «Изменить», «Удалить», запомненные имена с «Забыть» |
| `/gift-notes/new`           | Форма: ссылка, картинка, название, описание, «Кому»                          |
| `/gift-notes/:noteId/edit`  | Та же форма; идея — из GN-1                                                  |
| `/shared/:wishlistId`       | Блок «Ваши идеи» перед желаниями: ряд с прокруткой                           |
| `/profiles/:id/wishlists/…` | Блок «Ваши идеи» у вишлиста ребёнка                                          |
