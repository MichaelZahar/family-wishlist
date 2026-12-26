// Ключи кэша запросов, общие для нескольких страниц.
// Семьи аккаунта, FM-1 (F12).
export const familiesQueryKey = ['families'] as const;
export const familyMembersQueryKey = ['family', 'members'] as const;
export const invitationsQueryKey = ['invitations'] as const;
// История приглашений F7 (E-6, specs/005-admin-panel/research.md, R-10): под `invitationsQueryKey`.
export const invitationHistoryQueryKey = [...invitationsQueryKey, 'history'] as const;

// Данные выбранного профиля (F8, specs/007-child-profiles/research.md, R-11): ключи W-, L-, EV-
// начинаются с `['profile', profileId ?? 'own']` — кэш профилей не смешивается; выход, смена
// сессии и `profiles.unavailable` удаляют записи по префиксу (S-5). `undefined` — свой профиль.
export const profileRootQueryKey = ['profile'] as const;
export const profileQueryKey = (profileId: string | undefined) =>
  [...profileRootQueryKey, profileId ?? 'own'] as const;

// Пул желаний и одно желание (F2, R-15): ключ желания вложен в ключ пула.
export const wishesQueryKey = (profileId: string | undefined) =>
  [...profileQueryKey(profileId), 'wishes'] as const;
export const wishQueryKey = (profileId: string | undefined, wishId: string) =>
  [...wishesQueryKey(profileId), wishId] as const;
export const wishWishlistsQueryKey = (profileId: string | undefined, wishId: string) =>
  [...wishQueryKey(profileId, wishId), 'wishlists'] as const;
// Вишлисты и события (F4, R-19): ключ вишлиста вложен в список.
export const wishlistsQueryKey = (profileId: string | undefined) =>
  [...profileQueryKey(profileId), 'wishlists'] as const;
export const wishlistQueryKey = (profileId: string | undefined, wishlistId: string) =>
  [...wishlistsQueryKey(profileId), wishlistId] as const;
// Архив владельца, L-17 (F9, specs/011-gift-history/research.md, R-14): под списком вишлистов —
// устаревает вместе с ним. `list` отделяет ключ от `wishlistQueryKey(profileId, 'archive')`.
export const wishlistArchiveQueryKey = (profileId: string | undefined) =>
  [...wishlistsQueryKey(profileId), 'archive', 'list'] as const;
export const wishlistWishesQueryKey = (profileId: string | undefined, wishlistId: string) =>
  [...wishlistQueryKey(profileId, wishlistId), 'wishes'] as const;
export const wishlistPoolQueryKey = (profileId: string | undefined, wishlistId: string) =>
  [...wishlistQueryKey(profileId, wishlistId), 'pool'] as const;
export const eventsQueryKey = (profileId: string | undefined) =>
  [...profileQueryKey(profileId), 'events'] as const;
export const eventQueryKey = (profileId: string | undefined, eventId: string) =>
  [...eventsQueryKey(profileId), eventId] as const;
// Доступ к вишлисту (F5, R-17): вложен в ключ вишлиста.
export const wishlistAccessQueryKey = (profileId: string | undefined, wishlistId: string) =>
  [...wishlistQueryKey(profileId, wishlistId), 'access'] as const;
// Состояния броней вишлиста детского профиля, L-16 (F6, specs/010-reservations/research.md, R-12).
export const wishlistReservationsQueryKey = (profileId: string | undefined, wishlistId: string) =>
  [...wishlistQueryKey(profileId, wishlistId), 'reservations'] as const;

// Открытые вишлисты (F5, R-17): `['shared']` — список «Открытые мне»; `['shared', wishlistId]` —
// открытый вишлист. Без профиля: страницы без выбранного профиля — свои (FR-010).
export const sharedWishlistsQueryKey = ['shared'] as const;
// Архив получателя, SH-4 (F9, specs/011-gift-history/research.md, R-14): под `['shared']`. `list`
// отделяет ключ от `sharedWishlistQueryKey('archive')`.
export const sharedArchiveQueryKey = [...sharedWishlistsQueryKey, 'archive', 'list'] as const;
export const sharedWishlistQueryKey = (wishlistId: string) => ['shared', wishlistId] as const;
// Состояния броней открытого вишлиста, SH-3 (F6, specs/010-reservations/research.md, R-12): под
// `['shared']` — инвалидируются вместе с желаниями.
export const sharedReservationsQueryKey = (wishlistId: string) =>
  [...sharedWishlistQueryKey(wishlistId), 'reservations'] as const;
// «Мои брони», RS-2 (F6, R-12).
export const reservationsQueryKey = ['reservations'] as const;
// «Подаренные», RS-4 (F9, R-14): под RS-2 — инвалидируются вместе.
export const giftedReservationsQueryKey = [...reservationsQueryKey, 'gifted'] as const;
// Напоминания RM-1 (F15, specs/008-event-reminders/research.md, R-9): всегда вошедшего взрослого —
// отдельно от `['shared']` и вне префикса профиля.
export const remindersQueryKey = ['reminders'] as const;
// Лента обновлений FD-1 и счётчик FD-2 (F14, specs/009-updates-feed/research.md, R-14): всегда
// вошедшего взрослого — вне префикса профиля. `profileId` — `me.profile.id`: при смене
// пользователя в другой вкладке ключ другой, данные прежнего не показываются (SR-3). `undefined` —
// `me` не загружен, запрос выключен.
export const feedRootQueryKey = ['feed'] as const;
export const feedListQueryKey = (profileId: string | undefined) =>
  [...feedRootQueryKey, profileId, 'list'] as const;
export const feedCountQueryKey = (profileId: string | undefined) =>
  [...feedRootQueryKey, profileId, 'count'] as const;
// Гостевой просмотр G-1 (F5, R-17): ключ без токена — токен не попадает в кэш запросов (R-15).
export const publicWishlistQueryKey = ['public-wishlist'] as const;
// Гостевые брони (F6, specs/010-reservations/research.md, R-12, S-5): префикс отдельно от G-1,
// токенов в ключах нет; смена фрагмента удаляет весь префикс.
export const guestReservationsQueryKey = ['guest-reservations'] as const;
export const reservedWishesQueryKey = [...guestReservationsQueryKey, 'reserved'] as const;
export const guestReservationQueryKey = (wishId: string) =>
  [...guestReservationsQueryKey, 'own', wishId] as const;
// Бронь личной ссылки `/s/reservation`.
export const guestReservationLinkQueryKey = [...guestReservationsQueryKey, 'link'] as const;
// Согласие на письма (F10, EM-1).
export const emailSettingsQueryKey = ['email-settings'] as const;
// Вход через Google (F13, GO-1).
export const googleStatusQueryKey = ['google'] as const;
// Детские профили семьи (F8 CH-1, specs/007-child-profiles/research.md, R-11).
export const childProfilesQueryKey = ['family', 'children'] as const;
// Идеи подарков (F16, specs/016-gift-notes/contracts/api.md): всегда вошедшего взрослого — вне
// префикса профиля. Изменение идеи или имени инвалидирует весь префикс.
export const giftNotesQueryKey = ['gift-notes'] as const;
export const giftNoteListQueryKey = [...giftNotesQueryKey, 'list'] as const;
export const giftNoteRecipientsQueryKey = [...giftNotesQueryKey, 'recipients'] as const;
export const wishlistGiftNotesQueryKey = (wishlistId: string) =>
  [...giftNotesQueryKey, 'wishlist', wishlistId] as const;
