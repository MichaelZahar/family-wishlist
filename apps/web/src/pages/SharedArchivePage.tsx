import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { mergeSharedWishlists, useSharedArchive } from '../api/shared';
import { SharedWishlistItems } from '../components/SharedWishlistItems';
import { errorMessageKey } from '../i18n/error-message';

// F9 US4, SH-4 `GET /api/shared-wishlists/archive` (specs/011-gift-history/contracts/api.md,
// «Страницы web»; research.md, R-11, R-14; FR-026). Событие — разовое, с датой наступления.
export function SharedArchivePage() {
  const { t } = useTranslation();
  const archive = useSharedArchive();
  const wishlists = mergeSharedWishlists(archive.data?.pages);

  return (
    <main className="page">
      <h1>{t('history.archive.title')}</h1>
      {archive.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {archive.status === 'error' && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(archive.error))}
        </p>
      )}
      {archive.status === 'success' && wishlists.length === 0 && (
        <p>{t('history.archive.empty')}</p>
      )}
      {wishlists.length > 0 && <SharedWishlistItems wishlists={wishlists} />}
      {archive.hasNextPage && (
        <p className="form-footer">
          <button
            type="button"
            disabled={archive.isFetchingNextPage}
            onClick={() => {
              if (archive.isFetchingNextPage) return;
              void archive.fetchNextPage();
            }}
          >
            {t('history.archive.loadMore')}
          </button>
        </p>
      )}
      <p className="form-footer">
        <Link to="/shared">{t('shared.view.backToList')}</Link>
      </p>
    </main>
  );
}
