import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';

import { useToggleWishInWishlist, useWishlists, useWishWishlists } from '../api/wishlists';
import { errorMessageKey, type ErrorMessageKey } from '../i18n/error-message';
import { useSelectedProfile } from '../profiles/selected-profile';

// Блок «Вишлисты» на странице желания (specs/003-wishlists/contracts/api.md, «Страницы web»;
// FR-009, SC-002; research.md, R-14): флажок на каждый вишлист L-1, отмечены вишлисты из L-10.
// Отметка — L-7 с одним желанием, снятие — L-8. F9 (FR-020): `giftedMarkId` — `id` отметки
// «Подарено» на странице, задан только у подаренного желания: добавить его нельзя, исключить можно.
export function WishWishlists({
  wishId,
  giftedMarkId,
}: {
  wishId: string;
  giftedMarkId?: string | undefined;
}) {
  const { t } = useTranslation();
  const { profilePath } = useSelectedProfile();
  const wishlists = useWishlists();
  const membership = useWishWishlists(wishId);
  const toggle = useToggleWishInWishlist(wishId);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<ErrorMessageKey | null>(null);

  const included = new Set(membership.data?.wishlistIds ?? []);
  const list = wishlists.data?.wishlists ?? [];
  const loadError = wishlists.error ?? membership.error;
  const ready = wishlists.status === 'success' && membership.status === 'success';

  async function handleChange(wishlistId: string, include: boolean) {
    if (pendingId !== null) return;
    setPendingId(wishlistId);
    setError(null);
    try {
      await toggle.mutateAsync({ wishlistId, include });
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setPendingId(null);
    }
  }

  return (
    <section className="settings-section" aria-labelledby="wish-wishlists-title">
      <h2 id="wish-wishlists-title">{t('wishlists.wishBlock.title')}</h2>
      {!ready && !loadError && <p role="status">{t('app.loading')}</p>}
      {loadError && (
        <p role="alert" className="form-error">
          {t(errorMessageKey(loadError))}
        </p>
      )}
      {ready && list.length === 0 && (
        <>
          <p>{t('wishlists.wishBlock.empty')}</p>
          <p className="form-footer">
            <Link to={profilePath('/wishlists/new')} className="button-primary">
              {t('wishlists.list.create')}
            </Link>
          </p>
        </>
      )}
      {ready && list.length > 0 && (
        <ul className="item-list">
          {list.map((wishlist) => {
            const id = `wish-wishlist-${wishlist.id}`;
            const checked = included.has(wishlist.id);
            const blockedAsGifted = giftedMarkId !== undefined && !checked;
            return (
              <li key={wishlist.id} className="item-row">
                <div className="choice">
                  <input
                    id={id}
                    type="checkbox"
                    checked={checked}
                    disabled={pendingId !== null || blockedAsGifted}
                    aria-describedby={blockedAsGifted ? giftedMarkId : undefined}
                    onChange={(event) => {
                      void handleChange(wishlist.id, event.target.checked);
                    }}
                  />
                  <label htmlFor={id}>{wishlist.title}</label>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {error && (
        <p role="alert" className="form-error">
          {t(error)}
        </p>
      )}
    </section>
  );
}
