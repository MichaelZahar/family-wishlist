import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';

import { isNotFoundError } from '../api/client';
import {
  mergePages,
  useDeleteWishlist,
  useRemoveWish,
  useWishlist,
  useWishlistWishes,
} from '../api/wishlists';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EventDate } from '../components/EventDate';
import { Price } from '../components/Price';
import { WishlistAccess } from '../components/WishlistAccess';
import { WishImage } from '../components/WishImage';
import { WishUrl } from '../components/WishUrl';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';
import { ProfileLabel } from '../profiles/ProfileLabel';
import { useSelectedProfile } from '../profiles/selected-profile';

// User Story 1, L-3 `GET /api/wishlists/:wishlistId`, L-6 `GET /api/wishlists/:wishlistId/wishes`
// (specs/003-wishlists/contracts/api.md, «Страницы web»; FR-013, FR-017…FR-019, FR-021).
// «Показать ещё» — пока у последней страницы есть `nextCursor` (R-5). «Исключить» — User Story 3,
// L-8 без подтверждения (FR-016); «Изменить» и «Удалить» с подтверждением — User Story 4, L-5
// (FR-022, FR-024).
// F3, User Story 3: миниатюра 64 × 64 или заглушка и магазин — как в строке пула
// (specs/004-link-parsing/spec.md FR-049; research.md R-29, R-22).
export function WishlistPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { profilePath } = useSelectedProfile();
  const { wishlistId = '' } = useParams();
  const wishlist = useWishlist(wishlistId);
  const wishesQuery = useWishlistWishes(wishlistId);
  const removeWish = useRemoveWish(wishlistId);
  const deleteWishlist = useDeleteWishlist();
  const wishes = mergePages(wishesQuery.data?.pages);
  const basePath = profilePath(`/wishlists/${encodeURIComponent(wishlistId)}`);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<ErrorMessageKey | null>(null);
  const [confirming, setConfirming] = useState(false);

  // `404` — желание уже исключено в другой вкладке: состав перезапрошен, ошибки нет.
  async function handleRemove(wishId: string) {
    if (removingId !== null) return;
    setRemovingId(wishId);
    setActionError(null);
    try {
      await removeWish.mutateAsync(wishId);
    } catch (error) {
      if (!isNotFoundError(error)) setActionError(errorMessageKey(error));
    } finally {
      setRemovingId(null);
    }
  }

  // `404` — вишлист уже удалён в другой вкладке: результат тот же, переход на список.
  async function handleDelete() {
    if (deleteWishlist.isPending) return;
    setActionError(null);
    try {
      await deleteWishlist.mutateAsync(wishlistId);
    } catch (error) {
      if (!isNotFoundError(error)) {
        setConfirming(false);
        setActionError(errorMessageKey(error));
        return;
      }
    }
    await navigate(profilePath('/wishlists'));
  }

  if (wishlist.status === 'pending') {
    return (
      <main className="page">
        <p role="status">{t('app.loading')}</p>
      </main>
    );
  }

  if (wishlist.status === 'error') {
    return <WishlistNotAvailable messageKey={errorMessageKey(wishlist.error)} />;
  }

  return (
    <main className="page">
      <h1>{wishlist.data.title}</h1>
      <ProfileLabel />
      {/* Событие вишлиста: название и дата (FR-003, FR-038). */}
      {wishlist.data.event && (
        <p className="item-line">
          {wishlist.data.event.title} ·{' '}
          <EventDate date={wishlist.data.event.date} yearly={wishlist.data.event.yearly} />
        </p>
      )}
      <div className="button-row">
        <Link to={`${basePath}/add`}>{t('wishlists.view.addWishes')}</Link>
        <Link to={`${basePath}/edit`}>{t('wishlists.view.edit')}</Link>
        <button
          type="button"
          className="button-danger"
          onClick={() => {
            setActionError(null);
            setConfirming(true);
          }}
        >
          {t('wishlists.view.delete')}
        </button>
      </div>
      {actionError && (
        <p role="alert" className="form-error">
          {t(actionError)}
        </p>
      )}
      {wishesQuery.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {wishesQuery.status === 'error' && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(wishesQuery.error))}
        </p>
      )}
      {wishesQuery.status === 'success' && wishes.length === 0 && (
        <p>{t('wishlists.view.empty')}</p>
      )}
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
              <button
                type="button"
                disabled={removingId !== null}
                onClick={() => {
                  void handleRemove(wish.id);
                }}
              >
                {t('wishlists.view.removeWish')}
              </button>
            </li>
          ))}
        </ul>
      )}
      {wishesQuery.hasNextPage && (
        <p className="form-footer">
          <button
            type="button"
            disabled={wishesQuery.isFetchingNextPage}
            onClick={() => {
              if (wishesQuery.isFetchingNextPage) return;
              void wishesQuery.fetchNextPage();
            }}
          >
            {t('wishlists.view.loadMore')}
          </button>
        </p>
      )}
      {/* F5: блок «Доступ» — получатели и открытие участникам (specs/006-wishlist-access). */}
      <WishlistAccess wishlistId={wishlistId} />
      <p className="form-footer">
        <Link to={profilePath('/wishlists')}>{t('wishlists.view.backToList')}</Link>
      </p>
      {confirming && (
        <ConfirmDialog
          title={t('wishlists.delete.confirmTitle')}
          confirmLabel={t('wishlists.delete.confirm')}
          cancelLabel={t('wishlists.delete.cancel')}
          busy={deleteWishlist.isPending}
          onConfirm={() => {
            void handleDelete();
          }}
          onCancel={() => {
            setConfirming(false);
          }}
        >
          <p>{t('wishlists.delete.confirmText')}</p>
        </ConfirmDialog>
      )}
    </main>
  );
}

// Отказ L-3 без данных вишлиста и действий над ним (FR-040…FR-042).
export function WishlistNotAvailable({ messageKey }: { messageKey: ErrorMessageKey }) {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  return (
    <main className="page">
      <p role="alert" className="form-error">
        {t(messageKey)}
      </p>
      <p className="form-footer">
        <Link to={profilePath('/wishlists')}>{t('wishlists.view.backToList')}</Link>
      </p>
    </main>
  );
}
