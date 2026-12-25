import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { mergePages, useWishlistArchive } from '../api/wishlists';
import { EventDate } from '../components/EventDate';
import { errorMessageKey } from '../i18n/error-message';
import { ProfileLabel } from '../profiles/ProfileLabel';
import { useSelectedProfile } from '../profiles/selected-profile';

// F9 US1, L-17 `GET /api/wishlists/archive` (specs/011-gift-history/contracts/api.md, «Страницы
// web»; research.md, R-14; FR-009, FR-026). Порядок — порядок ответа. Событие — снимок: название и
// дата наступления. Действий нет: удаление и отзыв доступа — на странице вишлиста (FR-029).
export function WishlistArchivePage() {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  const archive = useWishlistArchive();
  const wishlists = mergePages(archive.data?.pages.map((page) => ({ wishes: page.wishlists })));

  return (
    <main className="page">
      <h1>{t('history.archive.title')}</h1>
      <ProfileLabel />
      {archive.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {archive.status === 'error' && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(archive.error))}
        </p>
      )}
      {archive.status === 'success' && wishlists.length === 0 && (
        <p>{t('history.archive.empty')}</p>
      )}
      {wishlists.length > 0 && (
        <ul className="item-list">
          {wishlists.map((wishlist) => (
            <li key={wishlist.id} className="item-row">
              <div className="wish-info">
                <Link
                  to={profilePath(`/wishlists/${encodeURIComponent(wishlist.id)}`)}
                  className="wish-title"
                >
                  {wishlist.title}
                </Link>
                {wishlist.archive && (
                  <p className="item-line">
                    {wishlist.archive.eventTitle} ·{' '}
                    <EventDate date={wishlist.archive.eventDate} yearly={false} />
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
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
        <Link to={profilePath('/wishlists')}>{t('wishlists.view.backToList')}</Link>
      </p>
    </main>
  );
}
