import type { WishInput } from '@family-wishlist/shared';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';

import { useUpdateWish, useWish } from '../api/wishes';
import { WishForm } from '../components/WishForm';
import { errorMessageKey } from '../i18n/error-message';
import { ProfileLabel } from '../profiles/ProfileLabel';
import { useSelectedProfile } from '../profiles/selected-profile';

// User Story 3, W-3 `GET` и W-4 `PUT /api/wishes/:wishId` (contracts/api.md, «Страницы web»;
// FR-015, FR-020, FR-021; R-15). После сохранения — страница желания.
export function WishEditPage() {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  const navigate = useNavigate();
  const { wishId = '' } = useParams();
  const query = useWish(wishId);
  const updateWish = useUpdateWish();

  // Отказ API возвращается в форму: ошибки полей — под полями.
  async function handleSubmit(input: WishInput) {
    await updateWish.mutateAsync({ wishId, input });
    await navigate(profilePath(`/wishes/${encodeURIComponent(wishId)}`));
  }

  return (
    <main className="page">
      <h1>{t('wishes.edit.title')}</h1>
      <ProfileLabel />
      {query.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {query.status === 'error' && (
        <>
          <p role="alert" className="form-error">
            {t(errorMessageKey(query.error))}
          </p>
          <p className="form-footer">
            <Link to={profilePath('/wishes')}>{t('wishes.view.backToPool')}</Link>
          </p>
        </>
      )}
      {query.status === 'success' && (
        // `key`: форма заполняется данными загруженного желания один раз.
        <WishForm key={query.data.id} initial={query.data} onSubmit={handleSubmit} />
      )}
    </main>
  );
}
