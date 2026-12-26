import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useWishlists } from '../api/wishlists';
import { ArchivesOn } from '../components/ArchivesOn';
import { EventDate } from '../components/EventDate';
import { errorMessageKey } from '../i18n/error-message';
import { ProfileLabel } from '../profiles/ProfileLabel';
import { useSelectedProfile } from '../profiles/selected-profile';

// User Story 1, L-1 `GET /api/wishlists` (specs/003-wishlists/contracts/api.md, «Страницы web»;
// FR-002, FR-003, FR-007). Порядок — порядок ответа: новые первыми. Событие — название и дата
// (FR-003, FR-038). F9: день архива и ссылка «Архив» вне списка (FR-006, FR-026).
export function WishlistsPage() {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  const query = useWishlists();
  const wishlists = query.data?.wishlists ?? [];

  return (
    <main className="page">
      <h1>{t('wishlists.list.title')}</h1>
      <ProfileLabel />
      <p className="form-footer">
        <Link to={profilePath('/wishlists/new')} className="button-primary">
          {t('wishlists.list.create')}
        </Link>
      </p>
      {query.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {query.status === 'error' && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(query.error))}
        </p>
      )}
      {query.status === 'success' && wishlists.length === 0 && <p>{t('wishlists.list.empty')}</p>}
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
                {wishlist.event && (
                  <p className="item-line">
                    {wishlist.event.title} ·{' '}
                    <EventDate date={wishlist.event.date} yearly={wishlist.event.yearly} />
                  </p>
                )}
                {wishlist.archivesOn !== null && <ArchivesOn date={wishlist.archivesOn} />}
                {/* F5: есть получатель или активная ссылка (FR-007; R-10). */}
                {wishlist.isOpen && (
                  <p className="item-line wishlist-open-mark">{t('wishlists.list.open')}</p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="form-footer">
        <Link to={profilePath('/wishlists/archive')}>{t('history.archive.link')}</Link>
      </p>
    </main>
  );
}
