import type { WishlistInput } from '@family-wishlist/shared';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';

import { useUpdateWishlist, useWishlist } from '../api/wishlists';
import { WishlistArchived } from '../components/WishlistArchived';
import { WishlistForm } from '../components/WishlistForm';
import { errorMessageKey } from '../i18n/error-message';
import { ProfileLabel } from '../profiles/ProfileLabel';
import { useSelectedProfile } from '../profiles/selected-profile';

// User Story 4, L-3 `GET` и L-4 `PUT /api/wishlists/:wishlistId` (specs/003-wishlists/contracts/api.md,
// «Страницы web»; FR-022, FR-023; R-19). После сохранения — страница вишлиста.
// F9: архивный вишлист не меняется, в том числе ушедший в архив при открытой форме (FR-028).
export function WishlistEditPage() {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  const navigate = useNavigate();
  const { wishlistId = '' } = useParams();
  const query = useWishlist(wishlistId);
  const updateWishlist = useUpdateWishlist();

  // Отказ API возвращается в форму: ошибки полей — под полями, прочее — над формой.
  async function handleSubmit(input: WishlistInput) {
    await updateWishlist.mutateAsync({ wishlistId, input });
    await navigate(profilePath(`/wishlists/${encodeURIComponent(wishlistId)}`));
  }

  return (
    <main className="page">
      <h1>{t('wishlists.edit.title')}</h1>
      <ProfileLabel />
      {query.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {query.status === 'error' && (
        <>
          <p role="alert" className="form-error">
            {t(errorMessageKey(query.error))}
          </p>
          <p className="form-footer">
            <Link to={profilePath('/wishlists')}>{t('wishlists.view.backToList')}</Link>
          </p>
        </>
      )}
      {query.status === 'success' && query.data.archive !== null && (
        <WishlistArchived wishlistId={wishlistId} />
      )}
      {query.status === 'success' && query.data.archive === null && (
        // `key`: форма заполняется данными загруженного вишлиста один раз.
        <WishlistForm key={query.data.id} initial={query.data} onSubmit={handleSubmit} />
      )}
    </main>
  );
}
