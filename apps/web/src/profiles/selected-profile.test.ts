import type { QueryKey } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';

import { createQueryClient } from '../api/query-client';
import {
  childProfilesQueryKey,
  eventQueryKey,
  eventsQueryKey,
  familyMembersQueryKey,
  profileQueryKey,
  profileRootQueryKey,
  wishesQueryKey,
  wishlistAccessQueryKey,
  wishlistPoolQueryKey,
  wishlistQueryKey,
  wishlistsQueryKey,
  wishlistWishesQueryKey,
  wishQueryKey,
  wishWishlistsQueryKey,
} from '../api/query-keys';
import { endSession, removePreviousSessionCache } from '../auth/session-cache';
import { meQueryKey } from '../auth/use-me';
import { makeMe } from '../test/render';
import { profilePath } from './selected-profile';

// F8 T031 · адрес и ключи кэша выбранного профиля (specs/007-child-profiles/research.md, R-11;
// contracts/api.md, «Страницы web»; spec.md FR-011, FR-041). Данные вымышленные (C14).
//
// Интерфейс (реализует T034):
//   `apps/web/src/profiles/selected-profile.ts`:
//     profilePath(profileId: string | undefined, path: string): string
//       — `undefined` (свой профиль) — `path` как есть; иначе `/profiles/<profileId><path>`.
//         `path` — адрес своего профиля F2–F4, начинается с `/`.
//     useSelectedProfile(): { profileId: string | undefined; profilePath: (path: string) => string }
//       — контекст `ProfileRoute`; вне него — свой профиль (`profileId` = `undefined`).
//   `apps/web/src/api/query-keys.ts` — ключи W-, L-, EV- вида `['profile', profileId ?? 'own', …]`:
//     profileRootQueryKey = ['profile']
//     profileQueryKey(profileId) = ['profile', profileId ?? 'own']
//     wishesQueryKey(profileId), wishQueryKey(profileId, wishId),
//     wishWishlistsQueryKey(profileId, wishId), wishlistsQueryKey(profileId),
//     wishlistQueryKey(profileId, wishlistId), wishlistWishesQueryKey(profileId, wishlistId),
//     wishlistPoolQueryKey(profileId, wishlistId), wishlistAccessQueryKey(profileId, wishlistId),
//     eventsQueryKey(profileId), eventQueryKey(profileId, eventId)
//   Вложенность ключей F2–F5 сохраняется: инвалидация списка задевает его записи, как до F8.

const CHILD_ID = '00000000-0000-4000-8000-000000000a01';
const OTHER_CHILD_ID = '00000000-0000-4000-8000-000000000a02';
const WISH_ID = '00000000-0000-4000-8000-000000000b01';
const WISHLIST_ID = '00000000-0000-4000-8000-000000000b02';
const EVENT_ID = '00000000-0000-4000-8000-000000000b03';

const OWN_PATHS = [
  '/wishes',
  '/wishes/new',
  `/wishes/${WISH_ID}`,
  `/wishes/${WISH_ID}/edit`,
  '/wishlists',
  '/wishlists/new',
  `/wishlists/${WISHLIST_ID}`,
  `/wishlists/${WISHLIST_ID}/add`,
  `/wishlists/${WISHLIST_ID}/edit`,
  '/events',
  '/events/new',
  `/events/${EVENT_ID}/edit`,
];

function startsWith(key: QueryKey, prefix: QueryKey): boolean {
  return prefix.every((part, index) => key[index] === part);
}

// Все ключи W-, L-, EV- профиля `profileId`.
function scopedKeys(profileId: string | undefined): QueryKey[] {
  return [
    wishesQueryKey(profileId),
    wishQueryKey(profileId, WISH_ID),
    wishWishlistsQueryKey(profileId, WISH_ID),
    wishlistsQueryKey(profileId),
    wishlistQueryKey(profileId, WISHLIST_ID),
    wishlistWishesQueryKey(profileId, WISHLIST_ID),
    wishlistPoolQueryKey(profileId, WISHLIST_ID),
    wishlistAccessQueryKey(profileId, WISHLIST_ID),
    eventsQueryKey(profileId),
    eventQueryKey(profileId, EVENT_ID),
  ];
}

describe('F8 T031 profilePath (R-11, FR-011, FR-041)', () => {
  it.each(OWN_PATHS)('F8 T031 FR-011: свой профиль — %s без префикса', (path) => {
    expect(profilePath(undefined, path)).toBe(path);
  });

  it.each(OWN_PATHS)(
    'F8 T031 FR-041: выбранный ребёнок — префикс /profiles/:profileId сохраняется: %s',
    (path) => {
      expect(profilePath(CHILD_ID, path)).toBe(`/profiles/${CHILD_ID}${path}`);
    },
  );

  it('F8 T031 FR-041: разные дети — разные адреса одной страницы', () => {
    expect(profilePath(CHILD_ID, '/wishes')).not.toBe(profilePath(OTHER_CHILD_ID, '/wishes'));
  });
});

describe('F8 T031 ключи кэша W-, L-, EV- с профилем (R-11, S-5)', () => {
  it('F8 T031 R-11: корень ключей профиля — [profile]; ключ профиля — [profile, id] и [profile, own]', () => {
    expect(profileRootQueryKey).toEqual(['profile']);
    expect(profileQueryKey(CHILD_ID)).toEqual(['profile', CHILD_ID]);
    expect(profileQueryKey(undefined)).toEqual(['profile', 'own']);
  });

  it('F8 T031 R-11: каждый ключ W-, L-, EV- начинается с [profile, profileId ?? own]', () => {
    for (const key of scopedKeys(CHILD_ID)) {
      expect(startsWith(key, ['profile', CHILD_ID]), JSON.stringify(key)).toBe(true);
    }
    for (const key of scopedKeys(undefined)) {
      expect(startsWith(key, ['profile', 'own']), JSON.stringify(key)).toBe(true);
    }
  });

  it('F8 T031 FR-041: ключи разных профилей не пересекаются, ключи одного профиля различны', () => {
    const own = scopedKeys(undefined).map((key) => JSON.stringify(key));
    const child = scopedKeys(CHILD_ID).map((key) => JSON.stringify(key));
    const other = scopedKeys(OTHER_CHILD_ID).map((key) => JSON.stringify(key));

    expect(new Set([...own, ...child, ...other]).size).toBe(own.length * 3);
  });

  it('F8 T031 R-11: вложенность ключей F2–F5 сохраняется внутри профиля', () => {
    for (const profileId of [undefined, CHILD_ID]) {
      expect(startsWith(wishQueryKey(profileId, WISH_ID), wishesQueryKey(profileId))).toBe(true);
      expect(
        startsWith(wishWishlistsQueryKey(profileId, WISH_ID), wishQueryKey(profileId, WISH_ID)),
      ).toBe(true);
      expect(
        startsWith(wishlistQueryKey(profileId, WISHLIST_ID), wishlistsQueryKey(profileId)),
      ).toBe(true);
      for (const key of [
        wishlistWishesQueryKey(profileId, WISHLIST_ID),
        wishlistPoolQueryKey(profileId, WISHLIST_ID),
        wishlistAccessQueryKey(profileId, WISHLIST_ID),
      ]) {
        expect(startsWith(key, wishlistQueryKey(profileId, WISHLIST_ID))).toBe(true);
      }
      expect(startsWith(eventQueryKey(profileId, EVENT_ID), eventsQueryKey(profileId))).toBe(true);
    }
  });

  it('F8 T031 FR-010: ключи страниц без выбранного профиля — без [profile]', () => {
    for (const key of [meQueryKey, familyMembersQueryKey, childProfilesQueryKey]) {
      expect(key[0], JSON.stringify(key)).not.toBe('profile');
    }
  });
});

describe('F8 T031 выход и смена сессии удаляют ключи profile (R-11, S-5)', () => {
  function seed() {
    const queryClient = createQueryClient();
    queryClient.setQueryData(meQueryKey, makeMe());
    for (const profileId of [undefined, CHILD_ID]) {
      queryClient.setQueryData(wishesQueryKey(profileId), { pages: [], pageParams: [] });
      queryClient.setQueryData(wishlistsQueryKey(profileId), { wishlists: [] });
      queryClient.setQueryData(eventsQueryKey(profileId), { events: [] });
    }
    return queryClient;
  }

  function profileQueries(queryClient: ReturnType<typeof createQueryClient>) {
    return queryClient.getQueryCache().findAll({ queryKey: profileRootQueryKey });
  }

  it('F8 T031 R-11: выход (endSession) удаляет записи [profile, …] своего и детского профиля', async () => {
    const queryClient = seed();
    expect(profileQueries(queryClient).length).toBe(6);

    await endSession(queryClient);

    expect(profileQueries(queryClient)).toEqual([]);
    expect(queryClient.getQueryData(wishesQueryKey(CHILD_ID))).toBeUndefined();
    expect(queryClient.getQueryData(wishesQueryKey(undefined))).toBeUndefined();
    expect(queryClient.getQueryData(meQueryKey)).toBeNull();
  });

  it('F8 T031 FR-031 F1: смена сессии (removePreviousSessionCache) удаляет записи [profile, …]', () => {
    const queryClient = seed();

    removePreviousSessionCache(queryClient);

    expect(profileQueries(queryClient)).toEqual([]);
    expect(queryClient.getQueryData(meQueryKey)).toBeDefined();
  });
});
