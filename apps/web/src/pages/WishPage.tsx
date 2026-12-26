import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';

import { isNotFoundError } from '../api/client';
import { useDeleteWish, useWish } from '../api/wishes';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { GiftedMark } from '../components/GiftedMark';
import { Price } from '../components/Price';
import { WishImage } from '../components/WishImage';
import { WishUrl } from '../components/WishUrl';
import { WishWishlists } from '../components/WishWishlists';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';
import { ProfileLabel } from '../profiles/ProfileLabel';
import { useSelectedProfile } from '../profiles/selected-profile';

// User Story 2, W-3 `GET /api/wishes/:wishId` (contracts/api.md, «Страницы web»; FR-015, FR-029,
// FR-030). Чужое, удалённое и несуществующее желание — один отказ без данных желания.
// «Изменить» — User Story 3; «Удалить» с подтверждением — User Story 4, W-5 (FR-022…FR-024).
// F3, User Story 3: картинка до 240 px и магазин с подписью; без картинки заглушки нет
// (specs/004-link-parsing/research.md, R-22).
export function WishPage() {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  const navigate = useNavigate();
  const { wishId = '' } = useParams();
  const query = useWish(wishId);
  const deleteWish = useDeleteWish();
  const [confirming, setConfirming] = useState(false);
  const [deleteError, setDeleteError] = useState<ErrorMessageKey | null>(null);
  // `404` на W-5: желание удалено в другой вкладке; страница — как при `404` на W-3 (R-5).
  const [gone, setGone] = useState(false);
  const giftedMarkId = useId();

  async function handleDelete() {
    if (deleteWish.isPending) return;
    setDeleteError(null);
    try {
      await deleteWish.mutateAsync(wishId);
    } catch (error) {
      setConfirming(false);
      if (isNotFoundError(error)) setGone(true);
      else setDeleteError(errorMessageKey(error));
      return;
    }
    await navigate(profilePath('/wishes'));
  }

  if (gone) return <WishNotAvailable messageKey="errors.notFound" />;

  if (query.status === 'pending') {
    return (
      <main className="page">
        <p role="status">{t('app.loading')}</p>
      </main>
    );
  }

  if (query.status === 'error') {
    return <WishNotAvailable messageKey={errorMessageKey(query.error)} />;
  }

  const wish = query.data;
  return (
    <main className="page">
      <h1>{wish.title}</h1>
      <ProfileLabel />
      {wish.gifted && <GiftedMark id={giftedMarkId} />}
      {wish.imageUrl !== null && (
        <WishImage
          src={wish.imageUrl}
          width={240}
          height={180}
          loading="eager"
          className="wish-image-page"
        />
      )}
      {wish.store !== null && (
        <dl className="wish-meta">
          <dt>{t('wishes.view.store')}</dt>
          <dd>{wish.store}</dd>
        </dl>
      )}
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
        <Link to={profilePath(`/wishes/${encodeURIComponent(wish.id)}/edit`)}>
          {t('wishes.view.edit')}
        </Link>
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
      {/* F4: блок «Вишлисты» (specs/003-wishlists/contracts/api.md, «Страницы web»). */}
      <WishWishlists wishId={wish.id} giftedMarkId={wish.gifted ? giftedMarkId : undefined} />
      <p className="form-footer">
        <Link to={profilePath('/wishes')}>{t('wishes.view.backToPool')}</Link>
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

// Отказ W-3 или W-5 без данных желания и действий над ним (FR-029).
function WishNotAvailable({ messageKey }: { messageKey: ErrorMessageKey }) {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  return (
    <main className="page">
      <p role="alert" className="form-error">
        {t(messageKey)}
      </p>
      <p className="form-footer">
        <Link to={profilePath('/wishes')}>{t('wishes.view.backToPool')}</Link>
      </p>
    </main>
  );
}
