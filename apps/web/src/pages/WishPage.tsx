import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';

import { useWish } from '../api/wishes';
import { Price } from '../components/Price';
import { WishUrl } from '../components/WishUrl';
import { errorMessageKey } from '../i18n/error-message';

// User Story 2, W-3 `GET /api/wishes/:wishId` (contracts/api.md, «Страницы web»; FR-015, FR-029,
// FR-030). Чужое, удалённое и несуществующее желание — один отказ без данных желания.
export function WishPage() {
  const { t } = useTranslation();
  const { wishId = '' } = useParams();
  const query = useWish(wishId);

  if (query.status === 'pending') {
    return (
      <main className="page">
        <p role="status">{t('app.loading')}</p>
      </main>
    );
  }

  if (query.status === 'error') {
    return (
      <main className="page">
        <p role="alert" className="form-error">
          {t(errorMessageKey(query.error))}
        </p>
        <p className="form-footer">
          <Link to="/wishes">{t('wishes.view.backToPool')}</Link>
        </p>
      </main>
    );
  }

  const wish = query.data;
  return (
    <main className="page">
      <h1>{wish.title}</h1>
      {wish.description !== null && <p className="wish-description">{wish.description}</p>}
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
      <p className="form-footer">
        <Link to="/wishes">{t('wishes.view.backToPool')}</Link>
      </p>
    </main>
  );
}
