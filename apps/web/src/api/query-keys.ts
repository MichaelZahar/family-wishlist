// Ключи кэша запросов, общие для нескольких страниц.
export const familyMembersQueryKey = ['family', 'members'] as const;
export const invitationsQueryKey = ['invitations'] as const;
// История приглашений F7 (E-6, specs/005-admin-panel/research.md, R-10): под `invitationsQueryKey`.
export const invitationHistoryQueryKey = [...invitationsQueryKey, 'history'] as const;
// Пул желаний и одно желание (F2, R-15).
export const wishesQueryKey = ['wishes'] as const;
export const wishQueryKey = (wishId: string) => ['wishes', wishId] as const;
// Вишлисты и события (F4, R-19).
export const wishlistsQueryKey = ['wishlists'] as const;
export const wishlistQueryKey = (wishlistId: string) => ['wishlists', wishlistId] as const;
export const wishlistWishesQueryKey = (wishlistId: string) =>
  ['wishlists', wishlistId, 'wishes'] as const;
export const wishlistPoolQueryKey = (wishlistId: string) =>
  ['wishlists', wishlistId, 'pool'] as const;
export const wishWishlistsQueryKey = (wishId: string) => ['wishes', wishId, 'wishlists'] as const;
export const eventsQueryKey = ['events'] as const;
export const eventQueryKey = (eventId: string) => ['events', eventId] as const;
// Доступ к вишлисту и открытые вишлисты (F5, R-17). `['shared']` — список «Открытые мне»;
// `['shared', wishlistId]` — открытый вишлист.
export const wishlistAccessQueryKey = (wishlistId: string) =>
  ['wishlists', wishlistId, 'access'] as const;
export const sharedWishlistsQueryKey = ['shared'] as const;
export const sharedWishlistQueryKey = (wishlistId: string) => ['shared', wishlistId] as const;
// Гостевой просмотр G-1 (F5, R-17): ключ без токена — токен не попадает в кэш запросов (R-15).
export const publicWishlistQueryKey = ['public-wishlist'] as const;
// Детские профили семьи (F8 CH-1, specs/007-child-profiles/research.md, R-11).
export const childProfilesQueryKey = ['family', 'children'] as const;
