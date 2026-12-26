import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';

import { mergePages, useAddWishes, useWishlist, useWishlistPool } from '../api/wishlists';
import { WishlistArchived } from '../components/WishlistArchived';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';
import { WishlistNotAvailable } from './WishlistPage';
import { ProfileLabel } from '../profiles/ProfileLabel';
import { useSelectedProfile } from '../profiles/selected-profile';

// L-7 принимает 1…50 `wishIds` (specs/003-wishlists/contracts/api.md, «Типы», `AddWishesInput`).
const SELECTION_LIMIT = 50;

// User Story 1, L-9 `GET /api/wishlists/:wishlistId/pool`, L-7 `POST /api/wishlists/:wishlistId/wishes`
// (contracts/api.md, «Страницы web»: «Пул для выбора»; FR-008, FR-020; R-19). Выбранные флажки
// уходят одним L-7; после него — переход на вишлист. F9: у подаренного флажок недоступен (FR-020), в архивный
// вишлист желания не добавляются (FR-028).
export function WishlistAddPage() {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  const navigate = useNavigate();
  const { wishlistId = '' } = useParams();
  const wishlist = useWishlist(wishlistId);
  const pool = useWishlistPool(wishlistId);
  const addWishes = useAddWishes(wishlistId);
  const wishes = mergePages(pool.data?.pages);
  const wishlistPath = profilePath(`/wishlists/${encodeURIComponent(wishlistId)}`);

  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [submitError, setSubmitError] = useState<ErrorMessageKey | null>(null);
  // Защита от повторной отправки до перерисовки.
  const inFlight = useRef(false);

  // Выбор — среди загруженных желаний, ещё не входящих в вишлист и не подаренных; порядок — порядок пула.
  const wishIds = wishes
    .filter((wish) => !wish.inWishlist && !wish.gifted && selected.has(wish.id))
    .map((wish) => wish.id);
  const limitReached = wishIds.length >= SELECTION_LIMIT;

  function toggle(wishId: string, checked: boolean) {
    setSelected((current) => {
      if (checked && current.has(wishId)) return current;
      if (!checked && !current.has(wishId)) return current;
      if (checked && wishIds.length >= SELECTION_LIMIT) return current;
      const next = new Set(current);
      if (checked) next.add(wishId);
      else next.delete(wishId);
      return next;
    });
  }

  async function handleSubmit() {
    if (inFlight.current || wishIds.length === 0) return;
    inFlight.current = true;
    setSubmitError(null);
    try {
      await addWishes.mutateAsync(wishIds.slice(0, SELECTION_LIMIT));
    } catch (error) {
      setSubmitError(errorMessageKey(error));
      return;
    } finally {
      inFlight.current = false;
    }
    await navigate(wishlistPath);
  }

  if (wishlist.status === 'error') {
    return <WishlistNotAvailable messageKey={errorMessageKey(wishlist.error)} />;
  }

  if (wishlist.data?.archive) {
    return (
      <main className="page">
        <h1>{t('wishlists.add.title')}</h1>
        <ProfileLabel />
        <p className="item-line">{wishlist.data.title}</p>
        <WishlistArchived wishlistId={wishlistId} />
      </main>
    );
  }

  const submitUnavailable = wishIds.length === 0 || addWishes.isPending;

  return (
    <main className="page">
      <h1>{t('wishlists.add.title')}</h1>
      <ProfileLabel />
      {wishlist.status === 'success' && <p className="item-line">{wishlist.data.title}</p>}
      {pool.status === 'pending' && <p role="status">{t('app.loading')}</p>}
      {pool.status === 'error' && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(pool.error))}
        </p>
      )}
      {pool.status === 'success' && wishes.length === 0 && <p>{t('wishes.pool.empty')}</p>}
      <p role="status" className="selection-note">
        {limitReached ? t('wishlists.add.selectionLimit') : ''}
      </p>
      {wishes.length > 0 && (
        <ul className="item-list">
          {wishes.map((wish) => {
            const id = `wishlist-add-${wish.id}`;
            const giftedId = `${id}-gifted`;
            const unavailable = wish.inWishlist || wish.gifted;
            const checked = !unavailable && selected.has(wish.id);
            return (
              <li key={wish.id} className="item-row">
                <div className="choice">
                  <input
                    id={id}
                    type="checkbox"
                    checked={checked}
                    disabled={unavailable || (limitReached && !checked)}
                    aria-describedby={wish.gifted ? giftedId : undefined}
                    onChange={(event) => {
                      toggle(wish.id, event.target.checked);
                    }}
                  />
                  <label htmlFor={id}>{wish.title}</label>
                </div>
                {wish.gifted && (
                  <span id={giftedId} className="item-line">
                    {t('history.gifted')}
                  </span>
                )}
                {wish.inWishlist && (
                  <span className="item-line">{t('wishlists.add.inWishlist')}</span>
                )}
              </li>
            );
          })}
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
      <div className="button-row">
        <button
          type="button"
          className="button-primary"
          disabled={submitUnavailable}
          onClick={() => {
            void handleSubmit();
          }}
        >
          {t('wishlists.add.submit')}
        </button>
        <Link to={wishlistPath}>{t('wishlists.add.backToWishlist')}</Link>
      </div>
      {submitError && (
        <p role="alert" className="form-error">
          {t(submitError)}
        </p>
      )}
    </main>
  );
}
