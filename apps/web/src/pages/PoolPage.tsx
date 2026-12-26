import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useWishPool } from '../api/wishes';
import { GiftedMark } from '../components/GiftedMark';
import { Price } from '../components/Price';
import { WishImage } from '../components/WishImage';
import { WishUrl } from '../components/WishUrl';
import { errorMessageKey } from '../i18n/error-message';
import { ProfileLabel } from '../profiles/ProfileLabel';
import { useSelectedProfile } from '../profiles/selected-profile';

// User Story 1, 5, W-1 `GET /api/wishes` (contracts/api.md, «Страницы web»; FR-013, FR-014,
// FR-016, FR-019). «Показать ещё» — пока у последней страницы есть `nextCursor` (R-15).
// F3, User Story 3: миниатюра 64 × 64 или заглушка у каждого желания, магазин под названием
// (specs/004-link-parsing/research.md, R-22; решение M3).
export function PoolPage() {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  const pool = useWishPool();
  const wishes = pool.data?.pages.flatMap((page) => page.wishes) ?? [];

  return (
    <main className="page">
      <h1>{t('wishes.pool.title')}</h1>
      <ProfileLabel />
      <p className="form-footer">
        <Link to={profilePath('/wishes/new')} className="button-primary">
          {t('wishes.pool.create')}
        </Link>
      </p>
      {pool.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {pool.status === 'error' && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(pool.error))}
        </p>
      )}
      {pool.status === 'success' && wishes.length === 0 && <p>{t('wishes.pool.empty')}</p>}
      {wishes.length > 0 && (
        <ul className="item-list">
          {wishes.map((wish) => (
            <li key={wish.id} className="item-row wish-row">
              <WishImage
                src={wish.imageUrl}
                width={64}
                height={64}
                loading="lazy"
                className="wish-image-thumbnail"
              />
              <div className="wish-info">
                <Link
                  to={profilePath(`/wishes/${encodeURIComponent(wish.id)}`)}
                  className="wish-title"
                >
                  {wish.title}
                </Link>
                {wish.gifted && <GiftedMark />}
                {wish.store !== null && <p className="item-line wish-store">{wish.store}</p>}
                {wish.price !== null && (
                  <p className="item-line">
                    <Price price={wish.price} currency={wish.currency} />
                  </p>
                )}
                {wish.url !== null && (
                  <p className="item-line">
                    <WishUrl url={wish.url} />
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {pool.hasNextPage && (
        <p className="form-footer">
          <button
            type="button"
            disabled={pool.isFetchingNextPage}
            onClick={() => {
              if (pool.isFetchingNextPage) return;
              void pool.fetchNextPage();
            }}
          >
            {t('wishes.pool.loadMore')}
          </button>
        </p>
      )}
    </main>
  );
}
