import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useSelectedProfile } from '../profiles/selected-profile';

// Вместо формы изменения и выбора желаний архивного вишлиста — сообщение и ссылка на вишлист
// (specs/011-gift-history/contracts/api.md, «Страницы web»; FR-028).
export function WishlistArchived({ wishlistId }: { wishlistId: string }) {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  return (
    <>
      <p role="alert" className="form-error">
        {t('errors.wishlistArchived')}
      </p>
      <p className="form-footer">
        <Link to={profilePath(`/wishlists/${encodeURIComponent(wishlistId)}`)}>
          {t('wishlists.add.backToWishlist')}
        </Link>
      </p>
    </>
  );
}
