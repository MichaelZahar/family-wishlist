// Ключи кэша запросов, общие для нескольких страниц.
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

// Открытые вишлисты (F5, R-17): `['shared']` — список «Открытые мне»; `['shared', wishlistId]` —
// открытый вишлист. Без профиля: страницы без выбранного профиля — свои (FR-010).
export const sharedWishlistsQueryKey = ['shared'] as const;
export const sharedWishlistQueryKey = (wishlistId: string) => ['shared', wishlistId] as const;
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
// Детские профили семьи (F8 CH-1, specs/007-child-profiles/research.md, R-11).
export const childProfilesQueryKey = ['family', 'children'] as const;
