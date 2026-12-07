import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';

import { useSharedWishlist } from '../api/shared';
import { mergePages } from '../api/wishlists';
import { SharedWishlistView } from '../components/SharedWishlistView';
import { errorMessageKey } from '../i18n/error-message';

// User Story 1, SH-2 `GET /api/shared-wishlists/:wishlistId`
// (specs/006-wishlist-access/contracts/api.md, «Страницы web»; research.md, R-17; FR-010…FR-015).
// Ошибка, в том числе следующей страницы, скрывает загруженные желания.
export function SharedWishlistPage() {
  const { t } = useTranslation();
  const { wishlistId = '' } = useParams();
  const query = useSharedWishlist(wishlistId);

  if (query.status === 'pending') {
    return (
      <main className="page">
        <p role="status">{t('app.loading')}</p>
      </main>
    );
  }

  const header = query.data?.pages[0]?.wishlist;
  if (query.status === 'error' || query.isFetchNextPageError || !header) {
    return (
      <main className="page">
        <p role="alert" className="form-error">
          {t(errorMessageKey(query.error))}
        </p>
        <p className="form-footer">
          <Link to="/shared">{t('shared.view.backToList')}</Link>
        </p>
      </main>
    );
  }

  return (
    <main className="page">
      <SharedWishlistView
        wishlist={header}
        wishes={mergePages(query.data.pages)}
        hasNextPage={query.hasNextPage}
        loadingMore={query.isFetchingNextPage}
        onLoadMore={() => {
          void query.fetchNextPage();
        }}
      />
    </main>
  );
}
