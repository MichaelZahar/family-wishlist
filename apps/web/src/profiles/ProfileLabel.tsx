import { stripInvisible } from '@family-wishlist/shared';
import { useTranslation } from 'react-i18next';

import { useManagedProfiles } from './managed-profiles';
import { useSelectedProfile } from './selected-profile';

// Разделитель шаблона: в переводах и отображаемых именах его нет.
const SLOT = '\u0000';

// Метка профиля под заголовком страниц пула, желания, вишлистов и событий (F8,
// specs/007-child-profiles/research.md, R-11, R-17; FR-009). Показывается, пока у вошедшего есть
// детские профили под его управлением (решение владельца 2026-12-22): на странице ребёнка — имя
// ребёнка, на своей — имя вошедшего. Не заголовок; имя — после `stripInvisible`, в `<bdi>`.
export function ProfileLabel() {
  const { t } = useTranslation();
  const { profileId } = useSelectedProfile();
  const { me, managed } = useManagedProfiles();

  if (!me || !managed || managed.length === 0) return null;
  const name =
    profileId === undefined
      ? me.profile.displayName
      : managed.find((child) => child.id === profileId)?.displayName;
  if (name === undefined) return null;

  const [before = '', after = ''] = t('profiles.label', { name: SLOT }).split(SLOT);
  return (
    <p className="profile-label">
      {before}
      <bdi>{stripInvisible(name)}</bdi>
      {after}
    </p>
  );
}
