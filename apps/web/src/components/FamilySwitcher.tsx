import { stripInvisible } from '@family-wishlist/shared';
import { useEffect, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';

import { useFamilies, useOpenFamily } from '../api/families';
import { useMe } from '../auth/use-me';
import { errorMessageKey } from '../i18n/error-message';
import { focusHeading } from '../profiles/focus-heading';

// F12 (R-FAM-10): семья в шапке — только у участника нескольких семей. Выбор открывает «Семья»
// новой семьи: страниц прежней в ней нет. Страницы пересоздаются, поэтому фокус на заголовок
// переводит уже новый экземпляр, по состоянию перехода.
export function FamilySwitcher() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { data: me } = useMe();
  const families = useFamilies({ enabled: Boolean(me) });
  const open = useOpenFamily();
  const selectId = useId();

  const opened =
    typeof location.state === 'object' &&
    location.state !== null &&
    'familyOpened' in location.state;
  useEffect(() => {
    if (opened) focusHeading();
  }, [opened, location.key]);

  if (!me || !families.data || families.data.length < 2) return null;

  function select(familyId: string) {
    open.mutateAsync({ familyId }).then(
      () => navigate('/', { state: { familyOpened: true } }),
      () => undefined,
    );
  }

  return (
    <div className="profile-switcher">
      <label htmlFor={selectId}>{t('families.switcher')}</label>
      <select
        id={selectId}
        value={open.isPending ? open.variables.familyId : me.family.id}
        disabled={open.isPending}
        onChange={(event) => {
          select(event.target.value);
        }}
      >
        {families.data.map(({ id, name }) => (
          <option key={id} value={id}>
            {stripInvisible(name)}
          </option>
        ))}
      </select>
      {open.error && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(open.error))}
        </p>
      )}
    </div>
  );
}
