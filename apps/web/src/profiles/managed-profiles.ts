import type { ChildProfile, Me } from '@family-wishlist/shared';

import { useChildProfiles } from '../api/children';
import { useMe } from '../auth/use-me';

// Детские профили под управлением вошедшего (F8, specs/007-child-profiles/research.md, R-11;
// FR-008): из CH-1 — те, у кого `manager.profileId` = `Me.profile.id`, в порядке CH-1. CH-1
// запрашивается только при сессии.
export interface ManagedProfiles {
  me: Me | null | undefined;
  // `undefined` — CH-1 ещё не получен или сессии нет.
  managed: ChildProfile[] | undefined;
  isError: boolean;
  // Ошибка CH-1; `null` — ошибки нет.
  error: Error | null;
}

export function useManagedProfiles(): ManagedProfiles {
  const { data: me } = useMe();
  const children = useChildProfiles({ enabled: Boolean(me) });
  const managed =
    me && children.data
      ? children.data.children.filter((child) => child.manager.profileId === me.profile.id)
      : undefined;
  return { me, managed, isError: children.isError, error: children.error };
}
