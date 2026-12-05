import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';

import { useDeleteWish, useWish } from '../api/wishes';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { Price } from '../components/Price';
import { WishUrl } from '../components/WishUrl';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';

// User Story 2, W-3 `GET /api/wishes/:wishId` (contracts/api.md, «Страницы web»; FR-015, FR-029,
// FR-030). Чужое, удалённое и несуществующее желание — один отказ без данных желания.
// «Изменить» — User Story 3; «Удалить» с подтверждением — User Story 4, W-5 (FR-022…FR-024).
export function WishPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { wishId = '' } = useParams();
  const query = useWish(wishId);
  const deleteWish = useDeleteWish();
  const [confirming, setConfirming] = useState(false);
  const [deleteError, setDeleteError] = useState<ErrorMessageKey | null>(null);

  async function handleDelete() {
    if (deleteWish.isPending) return;
    setDeleteError(null);
    try {
      await deleteWish.mutateAsync(wishId);
    } catch (error) {
      setConfirming(false);
      setDeleteError(errorMessageKey(error));
      return;
    }
    await navigate('/wishes');
  }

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
      <div className="button-row">
        <Link to={`/wishes/${encodeURIComponent(wish.id)}/edit`}>{t('wishes.view.edit')}</Link>
        <button
          type="button"
          className="button-danger"
          onClick={() => {
            setDeleteError(null);
            setConfirming(true);
          }}
        >
          {t('wishes.view.delete')}
        </button>
      </div>
      {deleteError && (
        <p role="alert" className="form-error">
          {t(deleteError)}
        </p>
      )}
      <p className="form-footer">
        <Link to="/wishes">{t('wishes.view.backToPool')}</Link>
      </p>
      {confirming && (
        <ConfirmDialog
          title={t('wishes.delete.confirmTitle')}
          confirmLabel={t('wishes.delete.confirm')}
          cancelLabel={t('wishes.delete.cancel')}
          busy={deleteWish.isPending}
          onConfirm={() => {
            void handleDelete();
          }}
          onCancel={() => {
            setConfirming(false);
          }}
        >
          <p>{t('wishes.delete.confirmText')}</p>
        </ConfirmDialog>
      )}
    </main>
  );
}
