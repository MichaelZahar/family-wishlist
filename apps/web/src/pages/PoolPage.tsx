import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useWishPool } from '../api/wishes';
import { Price } from '../components/Price';
import { WishUrl } from '../components/WishUrl';
import { errorMessageKey } from '../i18n/error-message';

// User Story 1, 5, W-1 `GET /api/wishes` (contracts/api.md, «Страницы web»; FR-013, FR-014,
// FR-016, FR-019). «Показать ещё» — пока у последней страницы есть `nextCursor` (R-15).
export function PoolPage() {
  const { t } = useTranslation();
  const pool = useWishPool();
  const wishes = pool.data?.pages.flatMap((page) => page.wishes) ?? [];

  return (
    <main className="page">
      <h1>{t('wishes.pool.title')}</h1>
      <p className="form-footer">
        <Link to="/wishes/new">{t('wishes.pool.create')}</Link>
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
            <li key={wish.id} className="item-row">
              <div className="wish-info">
                <Link to={`/wishes/${wish.id}`} className="wish-title">
                  {wish.title}
                </Link>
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
